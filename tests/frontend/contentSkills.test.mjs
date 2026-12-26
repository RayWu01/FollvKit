import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { withCssModules } from './componentHelpers.mjs';

/**
 * RI-017 二期前端专项单测：
 * 1) 纯规则辅助：阶段筛选、受管 Skill 自动出现、K 级 Token 预估、loading/error/empty 状态机、
 *    写回正文提取、合规风险等级提取与历史 skillRuns 转渲染结果；
 * 2) 通用结果渲染器（RI-022 BreakdownResultView）在内容用 Skill 与合规审核场景下的复用；
 * 3) 组件与页面静态/AST 契约：StrictMode aliveRef 安全、内容编辑页「用 Skill」四动作与历史、
 *    发布前「合规审核」只展示风险与建议、绝不自动发布。
 */

const SRC_ROOT = path.resolve(decodeURIComponent(new URL('../../web/frontend/src/', import.meta.url).pathname));
const read = (rel) => readFileSync(path.join(SRC_ROOT, rel), 'utf8');
const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function loadTs(rel, extraMocks = {}) {
  const fullPath = path.join(SRC_ROOT, rel);
  const source = readFileSync(fullPath, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const exports = {};
  const module = { exports };
  const localRequire = withCssModules((spec) => {
    if (Object.prototype.hasOwnProperty.call(extraMocks, spec)) return extraMocks[spec];
    if (spec === 'react') return React;
    if (spec === 'react/jsx-runtime') return require('react/jsx-runtime');
    if (spec.startsWith('.')) {
      const base = path.resolve(path.dirname(fullPath), spec);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        try {
          const relTarget = path.relative(SRC_ROOT, base + ext);
          readFileSync(base + ext, 'utf8');
          return loadTs(relTarget, extraMocks);
        } catch { /* try next extension */ }
      }
    }
    return require(spec);
  });
  runInNewContext(outputText, {
    exports,
    module,
    require: localRequire,
    console,
    URL,
    TextEncoder,
    TextDecoder,
  });
  return module.exports;
}

test('内容页用 Skill 状态机：严格区分 loading / error / empty / ready', () => {
  const { resolveContentSkillPhase } = loadTs('lib/contentSkills.ts');

  assert.equal(
    resolveContentSkillPhase({ loaded: false, loading: true, error: '', count: 0 }),
    'loading',
  );
  assert.equal(
    resolveContentSkillPhase({ loaded: false, loading: false, error: '', count: 0 }),
    'loading',
  );
  assert.equal(
    resolveContentSkillPhase({ loaded: false, loading: false, error: '网络超时', count: 0 }),
    'error',
  );
  assert.equal(
    resolveContentSkillPhase({ loaded: true, loading: false, error: '', count: 0 }),
    'empty',
  );
  assert.equal(
    resolveContentSkillPhase({ loaded: true, loading: false, error: '', count: 3 }),
    'ready',
  );
});

test('阶段筛选与搜索：内置与受管 Skill 共现，停用项被过滤，K 级 Token 预估格式化', () => {
  const {
    filterStageSkills,
    pickDefaultStageSkill,
    estimateContentSkillTokens,
    formatSkillOriginLabel,
  } = loadTs('lib/contentSkills.ts');

  const skills = [
    {
      name: 'text-polisher',
      displayName: '润色 / 去AI味',
      description: '七轮聚焦打磨',
      origin: 'builtin',
      enabled: true,
      stages: ['polish'],
      primaryStage: 'polish',
      isDefault: true,
      tags: ['polish'],
    },
    {
      name: 'custom-imported-writer',
      displayName: '我的受管写作法',
      description: '从 ~/.follvkit/skills/ 新导入的写作模板',
      origin: 'imported',
      enabled: true,
      stages: ['create', 'polish'],
      primaryStage: 'create',
      isDefault: false,
      tags: ['writing'],
    },
    {
      name: 'skill-compliance-review',
      displayName: '合规审核',
      description: '发布前违规风险审核',
      origin: 'builtin',
      enabled: true,
      stages: ['compliance'],
      primaryStage: 'compliance',
      isDefault: true,
      tags: ['compliance'],
    },
    {
      name: 'disabled-skill',
      displayName: '已停用技能',
      description: '不应出现',
      origin: 'imported',
      enabled: false,
      stages: ['polish'],
      primaryStage: 'polish',
    },
  ];

  const polishList = filterStageSkills(skills, 'polish', '');
  assert.deepEqual(polishList.map((s) => s.name), ['text-polisher', 'custom-imported-writer']);

  const searched = filterStageSkills(skills, 'all', '受管');
  assert.deepEqual(searched.map((s) => s.name), ['custom-imported-writer']);

  const complianceList = filterStageSkills(skills, 'compliance', '');
  assert.deepEqual(complianceList.map((s) => s.name), ['skill-compliance-review']);
  assert.equal(pickDefaultStageSkill(complianceList, '', true)?.name, 'skill-compliance-review');

  assert.equal(formatSkillOriginLabel('builtin'), '内置');
  assert.equal(formatSkillOriginLabel('imported'), '已导入');
  assert.equal(formatSkillOriginLabel('generated'), '自建');

  const est = estimateContentSkillTokens({
    title: '冬季护肤避坑指南',
    body: '这是一段用于测试 K 级 Token 预估的稿件正文内容。'.repeat(20),
  });
  assert.match(est.formatted, /^~\d+(?:\.\d)?[KM]$|^<1K$/);
  assert.ok(est.totalTokens > 0);
});

test('合规风险提取与历史记录转换：区分五级风险与降级待核验', () => {
  const {
    extractComplianceHighlight,
    extractWritableBody,
    resultFromSkillRun,
  } = loadTs('lib/contentSkills.ts');

  const high = extractComplianceHighlight({
    summary: '[High] 检出绝对化用语',
    markdown: '## 风险点\n- High: 出现「第一」「100%」',
  }, false);
  assert.equal(high.severity, 'High');
  assert.equal(high.tone, 'danger');

  // 降级模式即使文案里有“通过”字样也绝不误报 Pass
  const degraded = extractComplianceHighlight({
    summary: '本地规则检查通过，但未做语义审核',
    markdown: '## 风险总评\n待核验',
  }, true);
  assert.equal(degraded.severity, '待核验');
  assert.equal(degraded.degraded, true);

  const pass = extractComplianceHighlight({
    summary: 'Pass：已检查全部内容未见明显风险',
    markdown: '## 风险总评\nPass',
  }, false);
  assert.equal(pass.severity, 'Pass');
  assert.equal(pass.tone, 'success');

  const body = extractWritableBody({
    markdown: '## 改写后\n更克制的表达。',
    sections: [],
  });
  assert.equal(body, '## 改写后\n更克制的表达。');

  const restored = resultFromSkillRun({
    id: 'run-1',
    skill: 'text-polisher',
    displayName: '润色 / 去AI味',
    output: '## 润色版\n正文内容',
    summary: '完成润色',
  });
  assert.equal(restored?.sourceSkill?.name, 'text-polisher');
  assert.match(restored?.markdown || '', /润色版/);
});

test('复用 RI-022 通用结果渲染器：渲染内容 Skill 输出与合规审核降级报告', () => {
  const { default: BreakdownResultView } = loadTs('components/BreakdownResultView.tsx', {
    '../lib/sanitize': { renderMarkdown: (md) => `<p>${String(md || '')}</p>` },
    './icons': {
      IconAlert: () => React.createElement('span', null, '!'),
      IconIdea: () => React.createElement('span', null, '*'),
    },
  });

  const html = renderToStaticMarkup(React.createElement(BreakdownResultView, {
    heading: '合规审核报告',
    subtitleSuffix: '风险点与修改建议',
    compact: true,
    result: {
      version: 2,
      kind: 'markdown',
      available: true,
      title: '合规审核（小红书）',
      summary: '[High] 检出绝对化用语',
      markdown: '## 风险点与修改建议\n去掉「全网第一」',
      fallbackNotice: '无可用 Agent 运行时，已降级为本地基础规则预检。',
      sections: [
        { id: 'risks', title: '风险点与修改建议', markdown: '去掉「全网第一」', items: [], evidence: [] },
      ],
      extras: { ideas: [], sources: [] },
      missing: [],
      missingText: '',
      rawFormat: 'markdown',
      sourceSkill: { name: 'skill-compliance-review', displayName: '合规审核', origin: 'builtin' },
    },
  }));

  assert.match(html, /合规审核报告/);
  assert.match(html, /风险点与修改建议/);
  assert.match(html, /已降级为本地基础规则预检/);
  assert.match(html, /去掉「全网第一」/);
});

test('ContentSkillDrawer 满足 React StrictMode aliveRef 规范、四动作与合规不自动发布契约', () => {
  const src = read('components/ContentSkillDrawer.tsx');
  const parsed = ts.createSourceFile('ContentSkillDrawer.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  // 必须有 StrictMode 安全的 aliveRef.current = true 挂载恢复与 unmount cleanup
  let hasAliveMountReset = false;
  let hasAliveCleanup = false;
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'useEffect') {
      const text = node.getText(parsed);
      if (text.includes('aliveRef.current = true') && text.includes('aliveRef.current = false')) {
        hasAliveMountReset = true;
        hasAliveCleanup = true;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.ok(hasAliveMountReset && hasAliveCleanup, 'ContentSkillDrawer must reset aliveRef.current = true on mount for StrictMode');

  // 四种内容操作与历史记录
  assert.match(src, /写回正文/);
  assert.match(src, /另存为新版本/);
  assert.match(src, /复制/);
  assert.match(src, /重做/);
  assert.match(src, /执行历史/);
  // 复用 RI-022 通用渲染器
  assert.match(src, /import BreakdownResultView from '\.\/BreakdownResultView'/);
  assert.match(src, /<BreakdownResultView/);
  // K 级 Token 预估 + 显式确认
  assert.match(src, /tokenEstimate\.formatted/);
  assert.match(src, /confirm_ai:\s*true/);
  // 明确区分 loading / error / empty
  assert.match(src, /phase === 'loading'/);
  assert.match(src, /phase === 'error'/);
  assert.match(src, /phase === 'empty'/);
  // 绝不自动发布
  assert.match(src, /绝不自动发布/);
  assert.doesNotMatch(src, /publishNow\s*\(/);
  assert.doesNotMatch(src, /recordContentPublication\s*\(/);
});

test('ContentSkillDrawer 底部选中 Skill 折叠详情：默认折叠、按需拉取缓存、Markdown 与附带文件、切换自动收起', () => {
  const { formatSkillFileCategory } = loadTs('lib/contentSkills.ts');
  assert.equal(formatSkillFileCategory('script'), '脚本');
  assert.equal(formatSkillFileCategory('reference'), '参考');
  assert.equal(formatSkillFileCategory('other'), '文件');

  const src = read('components/ContentSkillDrawer.tsx');
  const css = read('components/ContentSkillDrawer.module.css');

  // 默认折叠 + 切换文案 + aria-expanded
  assert.match(src, /const \[detailOpen,\s*setDetailOpen\]\s*=\s*useState\(false\)/);
  assert.match(src, /查看 Skill 详情 \/ 逻辑/);
  assert.match(src, /收起详情/);
  assert.match(src, /aria-expanded=\{detailOpen\}/);

  // 复用 fetchSkillDetail（GET /api/skill/{name}），带轻量缓存与 loading/error/重试
  assert.match(src, /import \{ fetchSkillDetail \} from '\.\.\/lib\/api'/);
  assert.match(src, /detailCacheRef/);
  assert.match(src, /detailCacheRef\.current\.has\(skillName\)/);
  assert.match(src, /detailLoading/);
  assert.match(src, /detailError/);
  assert.match(src, /loadSkillDetail\(selectedSkill\.name,\s*true\)/);

  // 使用 renderMarkdown 渲染 SKILL.md 正文，并展示 scripts/references 附带文件清单
  assert.match(src, /import \{ renderMarkdown \} from '\.\.\/lib\/sanitize'/);
  assert.match(src, /renderMarkdown\(/);
  assert.match(src, /detailData\.files/);
  assert.match(src, /附带脚本 \/ 参考文件/);

  // 切换选中另一个 Skill 时自动收起折叠区
  assert.match(src, /setDetailOpen\(false\)[\s\S]*?\[selectedSkillName,\s*open\]/);

  // 折叠详情区限高可滚动，不撑爆底部确认栏
  assert.match(css, /\.detailPanel\s*\{[\s\S]*?max-height:\s*220px[\s\S]*?overflow-y:\s*auto/);
});

test('ContentSkillDrawer 布局占满视口高度且中间列表自然铺满滚动区，无过小 max-height', () => {
  const drawerCss = read('components/ui/Drawer.module.css');
  const skillDrawerCss = read('components/ContentSkillDrawer.module.css');
  const skillDrawerTsx = read('components/ContentSkillDrawer.tsx');

  // Drawer 容器占满视口高度，头尾 flex-shrink: 0
  assert.match(drawerCss, /height:\s*100vh/);
  assert.match(drawerCss, /flex-direction:\s*column/);
  assert.match(drawerCss, /\.header\s*\{[\s\S]*?flex-shrink:\s*0/);
  assert.match(drawerCss, /\.footer\s*\{[\s\S]*?flex-shrink:\s*0/);

  // ContentSkillDrawer 传入 bodyClassName，顶部筛选与底部确认区 flex-shrink: 0，中间 scrollArea flex: 1 + min-height: 0 + overflow-y: auto
  assert.match(skillDrawerTsx, /bodyClassName=\{styles\.drawerBody\}/);
  assert.match(skillDrawerCss, /\.topControls\s*\{[\s\S]*?flex-shrink:\s*0/);
  assert.match(skillDrawerCss, /\.bottomDock\s*\{[\s\S]*?flex-shrink:\s*0/);
  assert.match(skillDrawerCss, /\.scrollArea\s*\{[\s\S]*?flex:\s*1[\s\S]*?min-height:\s*0[\s\S]*?overflow-y:\s*auto/);

  // 禁止给 .skillGrid 设过小的固定 max-height（如 240px/300px）导致下方大片空白
  const skillGridBlock = skillDrawerCss.match(/\.skillGrid\s*\{[^}]*\}/)?.[0] || '';
  assert.ok(skillGridBlock, 'should define .skillGrid');
  assert.doesNotMatch(skillGridBlock, /max-height\s*:/, '.skillGrid must not hardcode small max-height');
  assert.doesNotMatch(skillGridBlock, /overflow-y\s*:\s*auto/, '.skillGrid should scroll via full-height .scrollArea');
});

test('内容编辑页与发布前入口接线：唯一统一入口、消除平铺重复、不破坏人工确认发布', () => {
  const studioSrc = read('pages/StoryBoardStudioPage.tsx');
  const legacyContentSrc = read('components/ContentWorkspace.tsx');
  const storyEditorSrc = read('components/ui/StoryEditor.tsx');
  const publishDrawerSrc = read('components/PublishDetailDrawer.tsx');
  const publishQueueSrc = read('components/PublishingQueuePage.tsx');

  // StoryBoardStudioPage：整个页面严格只有唯一一处「用 Skill 辅助创作」入口（正文编辑区顶部），母版区不再重复
  assert.match(studioSrc, /import ContentSkillDrawer from '\.\.\/components\/ContentSkillDrawer'/);
  assert.match(studioSrc, /className=\{styles\.skillEntryBar\}/);
  const entryBarMatches = studioSrc.match(/className=\{styles\.skillEntryBar\}/g) || [];
  assert.equal(entryBarMatches.length, 1, '内容编辑页应严格只保留唯一一处 skillEntryBar');
  const ctaButtonMatches = studioSrc.match(/<AiMark \/>\s*用 Skill 辅助创作/g) || [];
  assert.equal(ctaButtonMatches.length, 1, '内容编辑页应严格只保留唯一一处「用 Skill 辅助创作」主按钮');
  const masterActionsBlock = studioSrc.match(/className=\{styles\.masterActions\}[\s\S]*?<\/div>/)?.[0] || '';
  assert.doesNotMatch(masterActionsBlock, /用 Skill/, '母版区不得再放置第二个重复的「用 Skill」入口');
  assert.match(studioSrc, /QUICK_SKILL_STAGES/);
  assert.match(studioSrc, /openSkillDrawer\('content'/);
  assert.doesNotMatch(studioSrc, /skill-applicability\.json/, '旧硬编码平铺技能列表应移除，统一走动态 Skill 抽屉');
  assert.doesNotMatch(studioSrc, /styles\.skillBar\b/, '不应再保留旧平铺 skillBar 造成重复入口');
  assert.doesNotMatch(studioSrc, /AI 助手/, '不应再保留旧平铺 AI 助手条');
  assert.match(studioSrc, /合规审核/);
  assert.match(studioSrc, /onWriteBack=/);
  assert.match(studioSrc, /onSaveAsVersion=/);
  assert.match(studioSrc, /revision:\s*updatedDoc\.revision/);

  // 兼容旧版 ContentWorkspace 编辑器：将「用 Skill 辅助创作」放在 StoryEditor 工具栏主操作位，无重复角落按钮/死 AI 助手组
  assert.match(legacyContentSrc, /import ContentSkillDrawer from '\.\/ContentSkillDrawer'/);
  assert.match(legacyContentSrc, /label:\s*'用 Skill 辅助创作'/);
  assert.doesNotMatch(storyEditorSrc, /label:\s*'AI 助手'/, 'StoryEditor 工具栏不应再保留重复的 AI 助手组');

  // 发布详情抽屉与发布队列提供可选「合规审核」，且保留人工确认发布门槛
  assert.match(publishDrawerSrc, /import ContentSkillDrawer from '\.\/ContentSkillDrawer'/);
  assert.match(publishDrawerSrc, /mode="compliance"/);
  assert.match(publishDrawerSrc, /合规审核/);
  assert.match(publishQueueSrc, /import ContentSkillDrawer from '\.\/ContentSkillDrawer'/);
  assert.match(publishQueueSrc, /mode="compliance"/);
  assert.match(publishQueueSrc, /合规审核/);
  assert.match(publishQueueSrc, /window\.confirm/);
});
