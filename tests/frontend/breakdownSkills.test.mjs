import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { withCssModules } from './componentHelpers.mjs';

/**
 * RI-022 爆款拆解 Skill 化专项测试：
 * 1) 阶段 B 弹窗 Skill 选择逻辑（0 / 1 / 多 Skill、单选、无 Agent 降级提示）；
 * 2) 通用结果渲染器（默认 Skill 输出 + 结构不同的外部/mock Skill 输出：纯 Markdown / 自定义 JSON 分节 / extras.ideas / extras.sources / fallbackNotice）；
 * 3) 页面与路由接线（阶段 A 零 AI 抓取不变、阶段 B 弹窗先选 Skill 再确认执行、通用渲染替代硬编码四块卡片、旧版只读存档保留）。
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

const shape = (value) => JSON.parse(JSON.stringify(value));

// ---- 1. 弹窗 0 / 1 / 多 Skill 选择逻辑 -----------------------------------

test('阶段 B Skill 选择弹窗逻辑：0 个提示去技能库、1 个自动勾选、多个单选', () => {
  const {
    EMPTY_BREAKDOWN_SKILL_MESSAGE,
    resolveSkillSelection,
    selectSkillById,
    skillDisplayLabel,
    skillRequiresAgent,
    canExecuteSelectedSkill,
    skillExecutionHint,
  } = loadTs('lib/breakdownSkills.ts');

  // 0 个可用 Skill（含只有停用项的情况）
  const empty0 = resolveSkillSelection([], '');
  assert.equal(empty0.count, 0);
  assert.equal(empty0.status, 'empty');
  assert.equal(empty0.empty, true);
  assert.equal(empty0.canStart, false);
  assert.equal(empty0.selectedId, '');
  assert.equal(empty0.message, EMPTY_BREAKDOWN_SKILL_MESSAGE);
  assert.match(empty0.message, /技能库/);

  const emptyDisabled = resolveSkillSelection([
    { name: 'skill-viral-breakdown', enabled: false },
  ], 'skill-viral-breakdown');
  assert.equal(emptyDisabled.status, 'empty');
  assert.equal(emptyDisabled.canStart, false);

  // 1 个可用 Skill：默认自动勾选
  const defaultSkill = {
    name: 'skill-viral-breakdown',
    displayName: '爆款拆解',
    description: '内置默认爆款拆解 Skill',
    origin: 'builtin',
    enabled: true,
    isDefault: true,
    requiresAgent: false,
  };
  const single = resolveSkillSelection([defaultSkill], '');
  assert.equal(single.count, 1);
  assert.equal(single.status, 'single');
  assert.equal(single.autoSelected, true);
  assert.equal(single.canStart, true);
  assert.equal(single.selectedId, 'skill-viral-breakdown');
  assert.equal(skillDisplayLabel(single.selectedSkill), '爆款拆解');

  // 多个可用 Skill：单选，不自动替用户勾选，选中有效项后才可开始
  const externalSkill = {
    name: 'emotion-curve-breakdown',
    displayName: '情绪曲线拆解',
    description: '外部受管目录导入的情绪节奏拆解 Skill',
    origin: 'imported',
    enabled: true,
    isDefault: false,
    requiresAgent: true,
  };
  const multiUnselected = resolveSkillSelection([defaultSkill, externalSkill], '');
  assert.equal(multiUnselected.count, 2);
  assert.equal(multiUnselected.status, 'multiple');
  assert.equal(multiUnselected.autoSelected, false);
  assert.equal(multiUnselected.canStart, false);
  assert.equal(multiUnselected.selectedId, '');
  assert.match(multiUnselected.message, /请选择一个/);

  const picked = selectSkillById([defaultSkill, externalSkill], 'emotion-curve-breakdown');
  assert.equal(picked?.name, 'emotion-curve-breakdown');
  assert.equal(selectSkillById([defaultSkill, externalSkill], 'non-existent'), null);

  const multiSelected = resolveSkillSelection([defaultSkill, externalSkill], picked.name);
  assert.equal(multiSelected.canStart, true);
  assert.equal(multiSelected.selectedId, 'emotion-curve-breakdown');
  assert.equal(multiSelected.message, '');

  // 执行约束与无 Agent 降级提示
  assert.equal(skillRequiresAgent(defaultSkill), false);
  assert.equal(skillRequiresAgent(externalSkill), true);
  assert.equal(canExecuteSelectedSkill(defaultSkill, 'local', false), true);
  assert.equal(canExecuteSelectedSkill(externalSkill, 'local', true), false);
  assert.equal(canExecuteSelectedSkill(externalSkill, 'agent', false), false);
  assert.equal(canExecuteSelectedSkill(externalSkill, 'agent', true), true);
  assert.match(skillExecutionHint(defaultSkill, 'agent', false), /降级/);
  assert.match(skillExecutionHint(externalSkill, 'agent', false), /Agent 运行时/);
  assert.match(skillExecutionHint(externalSkill, 'local', true), /AI 分析/);
  assert.equal(skillExecutionHint(externalSkill, 'agent', true), '');
});

test('阶段 B 弹窗状态机：加载中/失败不误报 0 个去技能库，仅确认 0 个才提示去技能库', () => {
  const { resolveSkillModalPhase } = loadTs('lib/breakdownSkills.ts');
  // 初始尚未加载完 / 正在加载：loading，绝不能误导去技能库
  assert.equal(resolveSkillModalPhase({ loaded: false, loading: false, error: '', count: 0 }), 'loading');
  assert.equal(resolveSkillModalPhase({ loaded: false, loading: true, error: '', count: 0 }), 'loading');
  // 请求失败且本地无列表：error（展示重试，不误导去技能库）
  assert.equal(resolveSkillModalPhase({ loaded: false, loading: false, error: '请求失败（404）', count: 0 }), 'error');
  // 后端明确返回 0 个可用 Skill：empty
  assert.equal(resolveSkillModalPhase({ loaded: true, loading: false, error: '', count: 0 }), 'empty');
  // 已有可用 Skill（即使后台正在静默刷新或刷新失败）：ready
  assert.equal(resolveSkillModalPhase({ loaded: true, loading: true, error: '', count: 1 }), 'ready');
  assert.equal(resolveSkillModalPhase({ loaded: true, loading: false, error: '刷新失败', count: 1 }), 'ready');
});

// ---- 2. 通用结果渲染器：默认 Skill + 外部/mock 不同结构 Skill 输出 --------

test('BreakdownResultView 通用渲染：覆盖默认 Skill 输出与不同结构外部 Skill 输出', () => {
  // 提供无 DOM 依赖的简单 Markdown 渲染桩（验证结构与安全转义外的内容完整输出）
  const mockSanitize = {
    renderMarkdown: (md) => {
      const escaped = String(md || '');
      return escaped
        .split('\n\n')
        .map((block) => {
          if (block.startsWith('### ')) return `<h4>${block.slice(4)}</h4>`;
          if (block.startsWith('- ')) {
            const lis = block.split('\n').map((line) => `<li>${line.replace(/^- /, '')}</li>`).join('');
            return `<ul>${lis}</ul>`;
          }
          return `<p>${block}</p>`;
        })
        .join('');
    },
  };
  const { default: BreakdownResultView } = loadTs('components/BreakdownResultView.tsx', {
    '../lib/sanitize': mockSanitize,
  });

  // Case A: 内置默认 Skill 输出（含降级提示 + 可复用选题 + 证据来源）
  const defaultResult = {
    version: 2,
    kind: 'default',
    available: true,
    title: '营养均衡反转笔记',
    summary: '用反问标题引发评论区共鸣。',
    markdown: '## 一句话结论\n\n用反问标题引发评论区共鸣。',
    sections: [
      { id: 'summary', title: '一句话结论', markdown: '用反问标题引发评论区共鸣。' },
      { id: 'elements', title: '爆款要素拆解', markdown: '### 1. 情绪反差\n\n- **为什么有效**：先立人设再打脸' },
      { id: 'actions', title: '可复刻动作', markdown: '### 标题留白\n\n- **做法**：用省略号停顿' },
      { id: 'limitations', title: '局限说明', markdown: '- 仅基于文本材料分析' },
    ],
    extras: {
      ideas: [
        {
          id: 'idea_default_1',
          title: '我以为自己很自律，直到记下三餐',
          angle: '反差自查模板',
          audience: '上班族',
          risk: '不夸大效果',
          sourceQuote: '我感觉营养挺均衡的呀',
          evidence: [],
        },
      ],
      sources: [
        { id: 'ev_1', materialId: 'm1', kind: 'title', source: '标题', quote: '我感觉营养挺均衡的呀', start: 0, end: 10, locator: {} },
      ],
    },
    missing: [],
    missingText: '',
    rawFormat: 'default',
    sourceSkill: { name: 'skill-viral-breakdown', displayName: '爆款拆解', origin: 'builtin', isDefault: true },
    fallbackNotice: '当前没有可用的 Agent 运行时，已降级为本地规则分析（零模型、零 Token 消耗）。',
  };

  const defaultHtml = renderToStaticMarkup(
    React.createElement(BreakdownResultView, {
      result: defaultResult,
      onExportIdea: () => {},
      onFocusEvidence: () => {},
      exportedIdeaIds: [],
    }),
  );
  assert.match(defaultHtml, /由 Skill「爆款拆解」输出/);
  assert.match(defaultHtml, /已降级为本地规则分析/);
  assert.match(defaultHtml, /一句话结论/);
  assert.match(defaultHtml, /爆款要素拆解/);
  assert.match(defaultHtml, /可复用选题/);
  assert.match(defaultHtml, /我以为自己很自律，直到记下三餐/);
  assert.match(defaultHtml, /送入选题库/);
  assert.match(defaultHtml, /证据来源（1）/);
  assert.match(defaultHtml, /我感觉营养挺均衡的呀/);

  // Case B: 结构完全不同的外部/mock 拆解 Skill 输出（自定义分节 + items + summary callout + 已送入状态）
  const externalResult = {
    version: 2,
    kind: 'structured',
    available: true,
    title: '节奏与情绪拆解',
    summary: '前 3 秒制造认知冲突，结尾开放提问承接评论。',
    markdown: '## 情绪曲线\n\n先扬后抑\n\n## 镜头节奏\n\n快切对比',
    sections: [
      {
        id: 'emotion-curve',
        title: '情绪曲线',
        markdown: '先扬后抑，中段用身体反馈增强真实感。',
      },
      {
        id: 'shot-pacing',
        title: '镜头节奏',
        markdown: '### 0-3s 钩子\n\n咖啡特写配反差文案',
        items: [
          {
            id: 'shot-1',
            title: '0-3s 钩子',
            markdown: '咖啡特写配反差文案',
            fields: {},
            evidence: [
              { id: 'ev_shot_1', materialId: 'm2', kind: 'body', source: '正文', quote: '坚持两周胃疼', start: 0, end: 6, locator: {} },
            ],
          },
        ],
      },
      {
        id: 'rewrite-skeleton',
        title: '改编脚本骨架',
        markdown: '- 第一步：抛出普遍自律误区\n- 第二步：展示低门槛替代方案',
      },
    ],
    extras: {
      ideas: [
        {
          id: 'idea_ext_1',
          title: '3 个伪自律习惯避坑',
          angle: '反常识迁移到作息',
          audience: '打工人',
          risk: '避免绝对化结论',
          sourceQuote: '早起喝黑咖啡才算自律',
          evidence: [],
        },
      ],
      sources: [
        { id: 'ev_ext_1', materialId: 'm2', kind: 'body', source: '正文', quote: '早起喝黑咖啡才算自律', start: 0, end: 10, locator: {} },
      ],
    },
    missing: ['评论'],
    missingText: '材料不足，无法判断（缺：评论）；请补充缺失材料后再分析',
    rawFormat: 'json',
    sourceSkill: { name: 'emotion-curve-breakdown', displayName: '情绪曲线拆解', origin: 'imported', isDefault: false },
    engine: { id: 'direct-llm', runtime: 'direct-llm', model: 'deepseek-chat', callsModel: true },
  };

  const externalHtml = renderToStaticMarkup(
    React.createElement(BreakdownResultView, {
      result: externalResult,
      onExportIdea: () => {},
      onFocusEvidence: () => {},
      exportedIdeaIds: ['idea_ext_1'],
    }),
  );
  assert.match(externalHtml, /由 Skill「情绪曲线拆解」输出/);
  assert.match(externalHtml, /模型：deepseek-chat/);
  assert.match(externalHtml, /前 3 秒制造认知冲突，结尾开放提问承接评论/);
  assert.match(externalHtml, /情绪曲线/);
  assert.match(externalHtml, /镜头节奏/);
  assert.match(externalHtml, /改编脚本骨架/);
  assert.match(externalHtml, /已送入选题库/);
  assert.match(externalHtml, /缺失：评论/);
  // 确保 items 与合成 section.markdown 不重复渲染
  assert.equal((externalHtml.match(/咖啡特写配反差文案/g) || []).length, 1);
  // 不绑定固定四块卡片标题
  assert.doesNotMatch(externalHtml, /四块结论/);

  // Case C: 纯整段 Markdown（无 sections 时直接兜底渲染）
  const pureMdHtml = renderToStaticMarkup(
    React.createElement(BreakdownResultView, {
      result: {
        version: 2,
        kind: 'markdown',
        available: true,
        title: '纯文本输出',
        summary: '',
        markdown: '这是一段直接由外部 Skill 返回的纯 Markdown 报告。',
        sections: [],
        extras: { ideas: [], sources: [] },
        missing: [],
        missingText: '',
        rawFormat: 'markdown',
        sourceSkill: { name: 'plain-md-skill', displayName: 'plain-md-skill', origin: 'imported' },
      },
    }),
  );
  assert.match(pureMdHtml, /这是一段直接由外部 Skill 返回的纯 Markdown 报告/);
  assert.deepEqual(shape(defaultResult.missing), []);
});

// ---- 3. 页面接线：弹窗选 Skill + 通用渲染器 + 旧存档保留 ------------------

test('前端页面接线：弹窗选 Skill、展示 K 级 Token 预估、通用渲染并保留旧版只读存档', () => {
  const fresh = read('components/BreakdownStudioNew.tsx');
  assert.match(fresh, /listBreakdownSkills/);
  assert.match(fresh, /resolveSkillSelection/);
  assert.match(fresh, /selectSkillById/);
  assert.match(fresh, /选择爆款拆解 Skill/);
  assert.match(fresh, /role="radiogroup"/);
  assert.match(fresh, /前往技能库/);
  assert.match(fresh, /当前仅 1 个可用爆款拆解 Skill，已默认自动勾选/);
  assert.match(fresh, /formatTokenEstimate/);
  assert.match(fresh, /<BreakdownResultView/);
  assert.doesNotMatch(fresh, /<ConclusionCards/);

  const archive = read('components/BreakdownStudioArchive.tsx');
  assert.match(archive, /<BreakdownResultView/);
  assert.doesNotMatch(archive, /<ConclusionCards/);

  const page = read('components/BreakdownStudioPage.tsx');
  assert.match(page, /onOpenSkills/);
  assert.match(page, /<BreakdownLegacyArchive/);

  const app = read('App.tsx');
  assert.match(app, /onOpenSkills=\{\(\) => requestPage\('skills'\)\}/);

  const api = read('lib/breakdownStudioApi.ts');
  assert.match(api, /\/api\/breakdown-studio\/skills/);
  assert.match(api, /export function listBreakdownSkills/);

  // StrictMode 安全：挂载副作用必须显式复位 aliveRef.current = true，防止 StrictMode 二次挂载丢弃 Skill 列表响应
  assert.match(fresh, /useEffect\(\(\) => \{\s*aliveRef\.current = true;/);
  assert.match(archive, /useEffect\(\(\) => \{\s*aliveRef\.current = true;/);
  assert.match(fresh, /resolveSkillModalPhase/);
  assert.match(fresh, /skillModalPhase === 'loading'/);
  assert.match(fresh, /skillModalPhase === 'error'/);
  assert.match(fresh, /skillModalPhase === 'empty'/);

  // 技能库抽屉明确展示内置技能已启用状态与爆款拆解默认启用说明
  const drawer = read('components/SkillDrawer.tsx');
  assert.match(drawer, /内置 · 已启用/);
  assert.match(drawer, /skill-viral-breakdown/);
  assert.match(drawer, /默认启用/);
});
