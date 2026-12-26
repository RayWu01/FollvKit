import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { withCssModules } from './componentHelpers.mjs';

/**
 * RI-026 对标账号（轻量底盘 + 可插拔 Skill 分析工作流）前端回归测试：
 * 1. 保留「对标账号」命名与 App 独立路由，移除 RI-019 框架占位与写死假数据，且无评论区；
 * 2. 1–5 账号勾选对比逻辑（上限校验、取消勾选、边界提示）；
 * 3. Skill 选择弹窗状态机（loading / error / empty / ready，加载/失败绝不误导去技能库）
 *    与 0 / 1 / 多 Skill 选择规则（1 个自动勾选、多个自由单选切换）、无 Agent 明确降级提示与 K 级 Token 预估；
 * 4. WatchlistPage StrictMode aliveRef 安全、复用 BreakdownResultView、支持回看/复制/重跑/一键送选题库；
 * 5. BreakdownResultView 支持自定义标题渲染对标分析结果（含本地结构化兜底与外部 Skill 输出）；
 * 6. 版式规范：page-canvas 根、无写死页宽、无硬编码色值。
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
        } catch {
          // try next extension
        }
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
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
    fetch: (...args) => globalThis.fetch(...args),
  });
  return module.exports;
}

const wl = loadTs('lib/watchlist.ts');
const pageSource = read('components/WatchlistPage.tsx');
const libSource = read('lib/watchlist.ts');
const apiSource = read('lib/watchlistApi.ts');

// ---- 1. 命名、路由与占位移除 -----------------------------------------------

test('侧栏与 App 保持「对标账号」入口，WatchlistPage 移除占位与假数据且不做评论区', () => {
  const sidebar = read('components/Sidebar.tsx');
  assert.match(sidebar, /\{ page: 'watchlist', Icon: IconLayers, label: '对标账号' \}/);
  assert.doesNotMatch(sidebar, /账号观察/);

  const app = read('App.tsx');
  assert.match(app, /import WatchlistPage from '\.\/components\/WatchlistPage';/);
  assert.match(app, /case 'watchlist':[\s\S]*?<WatchlistPage[\s\S]*?onOpenSkills=/);
  assert.match(app, /case 'watchlist':[\s\S]*?onOpenIdeas=/);

  // 已彻底移除 RI-019 框架占位与写死示例账号
  for (const banned of ['框架预览，功能建设中', '示例账号（占位）', '示例占位', '不会采集或上传任何数据']) {
    assert.ok(!pageSource.includes(banned), `不应残留占位文案：${banned}`);
    assert.ok(!libSource.includes(banned), `lib/watchlist.ts 不应残留占位文案：${banned}`);
  }
  // 不做评论区
  assert.doesNotMatch(pageSource, /评论列表|CommentList|comments?List/);
});

// ---- 2. 勾选 1–5 个账号做对比分析 ------------------------------------------

test('勾选 1–5 个账号做对比分析：支持增删并在超过 5 个时拦截提示', () => {
  let ids = [];
  for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) {
    const res = wl.toggleCompareSelection(ids, id);
    assert.equal(res.limitReached, false);
    ids = res.selectedIds;
  }
  assert.equal(ids.length, 5);

  // 第 6 个被拦截，原数组保持 5 个不变
  const blocked = wl.toggleCompareSelection(ids, 'a6');
  assert.equal(blocked.limitReached, true);
  assert.equal(blocked.selectedIds.length, 5);
  assert.match(blocked.message, /最多选择 5 个/);

  // 取消勾选其中一个后可继续勾选
  const removed = wl.toggleCompareSelection(ids, 'a2');
  assert.equal(removed.limitReached, false);
  assert.deepEqual(Array.from(removed.selectedIds), ['a1', 'a3', 'a4', 'a5']);
});

// ---- 3. Skill 选择弹窗状态机 & 0/1/多 Skill & K 级 Token 预估 --------------

test('对标分析 Skill 弹窗状态机：严格区分 loading / error / empty / ready', () => {
  assert.equal(
    wl.resolveWatchlistSkillModalPhase({ loaded: false, loading: false, error: '', count: 0 }),
    'loading',
  );
  assert.equal(
    wl.resolveWatchlistSkillModalPhase({ loaded: false, loading: true, error: '', count: 0 }),
    'loading',
  );
  assert.equal(
    wl.resolveWatchlistSkillModalPhase({ loaded: false, loading: false, error: '网络超时', count: 0 }),
    'error',
  );
  assert.equal(
    wl.resolveWatchlistSkillModalPhase({ loaded: true, loading: false, error: '', count: 0 }),
    'empty',
  );
  assert.equal(
    wl.resolveWatchlistSkillModalPhase({ loaded: true, loading: true, error: '', count: 1 }),
    'ready',
  );
  assert.equal(
    wl.resolveWatchlistSkillModalPhase({ loaded: true, loading: false, error: '刷新失败', count: 2 }),
    'ready',
  );
});

test('对标分析 Skill 选择逻辑：0 个去技能库、1 个自动勾选、多个单选切换与无 Agent 降级提示', () => {
  const empty = wl.resolveWatchlistSkillSelection([], '');
  assert.equal(empty.status, 'empty');
  assert.equal(empty.canStart, false);
  assert.match(empty.message, /技能库/);

  const defaultSkill = {
    name: 'skill-competitor-analysis',
    displayName: '竞品分析',
    origin: 'builtin',
    enabled: true,
    isDefault: true,
    requiresAgent: false,
  };
  const single = wl.resolveWatchlistSkillSelection([defaultSkill], '');
  assert.equal(single.status, 'single');
  assert.equal(single.autoSelected, true);
  assert.equal(single.selectedId, 'skill-competitor-analysis');
  assert.equal(single.canStart, true);

  const managedSkill = {
    name: 'custom-niche-benchmark',
    displayName: '细分赛道对标',
    origin: 'imported',
    enabled: true,
    isDefault: false,
    requiresAgent: true,
  };
  const multiUnpicked = wl.resolveWatchlistSkillSelection([defaultSkill, managedSkill], '');
  assert.equal(multiUnpicked.status, 'multiple');
  assert.equal(multiUnpicked.autoSelected, false);
  assert.equal(multiUnpicked.canStart, false);

  const picked = wl.selectWatchlistSkillById([defaultSkill, managedSkill], 'custom-niche-benchmark');
  assert.equal(picked?.name, 'custom-niche-benchmark');
  const multiPicked = wl.resolveWatchlistSkillSelection([defaultSkill, managedSkill], picked.name);
  assert.equal(multiPicked.canStart, true);
  assert.equal(multiPicked.selectedId, 'custom-niche-benchmark');

  // 无 Agent 运行时约束与降级提示
  assert.equal(wl.canExecuteWatchlistSkill(defaultSkill, 'local', false), true);
  assert.equal(wl.canExecuteWatchlistSkill(managedSkill, 'local', false), false);
  assert.equal(wl.canExecuteWatchlistSkill(managedSkill, 'agent', false), false);
  assert.equal(wl.canExecuteWatchlistSkill(managedSkill, 'agent', true), true);
  assert.match(wl.watchlistSkillExecutionHint(defaultSkill, 'agent', false), /降级/);
  assert.match(wl.watchlistSkillExecutionHint(managedSkill, 'agent', false), /Agent 运行时/);

  // K 级 Token 预估
  const localEst = wl.estimateWatchlistCost(2000, 2, 'local');
  assert.equal(localEst.callsModel, false);
  assert.equal(localEst.totalTokens, 0);
  assert.equal(wl.formatWatchlistTokens(localEst.totalTokens), '0');

  const agentEst = wl.estimateWatchlistCost(2400, 3, 'agent');
  assert.equal(agentEst.callsModel, true);
  assert.ok(agentEst.totalTokens > 2000);
  assert.match(wl.formatWatchlistTokens(agentEst.totalTokens), /^~\d+(?:\.\d)?K$/);
  assert.equal(wl.formatWatchlistTokens(50), '<1K');
});

// ---- 4. WatchlistPage 接线、StrictMode 与通用结果渲染器复用 ----------------

test('WatchlistPage 避免 StrictMode aliveRef 坑，接通真实接口、通用结果渲染与回看/复制/重跑/送选题库', () => {
  // StrictMode 安全：effect 开头恢复 aliveRef.current = true
  assert.match(pageSource, /useEffect\(\(\) => \{\s*aliveRef\.current = true;/);
  // 真实 API 接线
  assert.match(apiSource, /\/api\/watchlist\/skills/);
  assert.match(apiSource, /\/api\/watchlist\/accounts/);
  assert.match(apiSource, /\/api\/watchlist\/analyses/);
  assert.match(apiSource, /\/api\/watchlist\/parse/);
  // 复用 RI-022 通用结果渲染器
  assert.match(pageSource, /import BreakdownResultView from '\.\/BreakdownResultView';/);
  assert.match(pageSource, /<BreakdownResultView[\s\S]*?heading="对标分析结果"[\s\S]*?onExportIdea=\{handleExportIdea\}/);
  // 弹窗状态机与回看/复制/重跑/一键送选题库
  assert.match(pageSource, /skillModalPhase === 'loading'/);
  assert.match(pageSource, /skillModalPhase === 'error'/);
  assert.match(pageSource, /skillModalPhase === 'empty'/);
  assert.match(pageSource, /复制报告/);
  assert.match(pageSource, /重跑/);
  assert.match(pageSource, /一键送选题库/);
});

test('BreakdownResultView 复用渲染对标分析结果（含降级提示与一键送选题库）', () => {
  const mockSanitize = {
    renderMarkdown: (md) => `<p>${String(md || '')}</p>`,
  };
  const { default: BreakdownResultView } = loadTs('components/BreakdownResultView.tsx', {
    '../lib/sanitize': mockSanitize,
  });

  const html = renderToStaticMarkup(
    React.createElement(BreakdownResultView, {
      heading: '对标分析结果',
      subtitleSuffix: '通用分节渲染，支持一键送入选题库。',
      onExportIdea: () => {},
      exportedIdeaIds: ['wi_done'],
      result: {
        version: 2,
        kind: 'local-structured',
        available: true,
        title: '账号甲 vs 账号乙 · 对标对比分析',
        summary: '已完成 2 个对标账号的本地结构化梳理。',
        markdown: '# 对标分析',
        fallbackNotice: '当前没有可用的 Agent 运行时，已明确降级为本地结构化分析兜底。',
        sourceSkill: { name: 'skill-competitor-analysis', displayName: '竞品分析' },
        sections: [
          { id: 'profiles', title: '对标账号对比总览', markdown: '账号甲 vs 账号乙' },
          { id: 'diff', title: '差异化机会与切入方向', markdown: '切入更轻的工具实操清单' },
        ],
        extras: {
          ideas: [
            { id: 'wi_done', title: '已送入的候选题', angle: '对比视角', audience: '创作者', risk: '', sourceQuote: '', evidence: [] },
            { id: 'wi_new', title: '待送入的候选题', angle: '避坑清单', audience: '新手', risk: '', sourceQuote: '', evidence: [] },
          ],
          sources: [],
        },
        missing: ['最近更新样本'],
        missingText: '',
        rawFormat: 'local-structured',
      },
    }),
  );

  assert.match(html, /对标分析结果/);
  assert.match(html, /竞品分析/);
  assert.match(html, /已明确降级为本地结构化分析兜底/);
  assert.match(html, /对标账号对比总览/);
  assert.match(html, /差异化机会与切入方向/);
  assert.match(html, /已送入选题库/);
  assert.match(html, /送入选题库/);
});

// ---- 5. 分析弹窗可随时关闭、AbortController 取消与前端超时保护 --------------

test('WatchlistPage 分析弹窗在运行中允许点击 ×/取消/Esc 立即关闭并中止请求', () => {
  // 绝不再在运行中阻止 onClose 或禁用取消按钮
  assert.doesNotMatch(pageSource, /onClose=\{\(\) => \{\s*if \(busy !== 'analyze'\)/);
  assert.doesNotMatch(pageSource, /disabled=\{busy === 'analyze'\}\s+onClick=\{[^}]*setAnalysisModalOpen\(false\)/);
  assert.match(pageSource, /onClose=\{closeAnalysisModal\}/);
  assert.match(pageSource, /<Button variant="ghost" onClick=\{closeAnalysisModal\}>/);
  // Modal 右上角 × 与 Escape 键始终直连 onClose，不被运行态锁死
  const modalSource = read('components/ui/Modal.tsx');
  assert.match(modalSource, /aria-label="关闭"\s+onClick=\{onClose\}/);
  assert.match(modalSource, /e\.key !== 'Escape'[\s\S]*?onCloseRef\.current\(\)/);
  // 关闭时中止 AbortController 并复位 busy
  assert.match(pageSource, /analysisAbortRef\.current\.abort\(\)/);
  assert.match(pageSource, /setBusy\(\(current\) => \(current === 'analyze' \? '' : current\)\)/);
  assert.match(pageSource, /setAnalysisModalOpen\(false\)/);
  assert.match(pageSource, /runWatchlistAnalysis\([\s\S]*?\{\s*signal:\s*controller\.signal\s*\}/);
});

test('watchlistApi 支持 AbortController 手动取消与超时自动中止，绝不永久卡死', async () => {
  // 1) 手动取消（模拟用户分析中点 × / 取消 / Esc）
  let receivedSignal = null;
  const hangingFetch = (_url, init) => new Promise((_resolve, reject) => {
    receivedSignal = init?.signal || null;
    init?.signal?.addEventListener('abort', () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });

  const apiMod = loadTs('lib/watchlistApi.ts');
  const prevFetch = globalThis.fetch;
  globalThis.fetch = hangingFetch;
  try {
    const controller = new AbortController();
    const promise = apiMod.runWatchlistAnalysis(
      { accountIds: ['acc_1'], engine: 'agent', authorizeExternal: true },
      { signal: controller.signal, timeoutMs: 5000 },
    );
    controller.abort();
    await assert.rejects(
      promise,
      (err) => err instanceof apiMod.WatchlistApiError && err.aborted === true && err.timedOut === false,
    );
    assert.equal(receivedSignal?.aborted, true);

    // 2) 超时自动中止（模拟后端长时间无响应）
    await assert.rejects(
      apiMod.runWatchlistAnalysis(
        { accountIds: ['acc_1'], engine: 'agent', authorizeExternal: true },
        { timeoutMs: 30 },
      ),
      (err) => err instanceof apiMod.WatchlistApiError && err.timedOut === true && err.status === 408 && /超时/.test(err.message),
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// ---- 6. 版式规范 -----------------------------------------------------------

test('对标账号页遵循版式规范：page-canvas 根、无写死页宽与硬编码色值', () => {
  assert.match(pageSource, /page-scroll page-canvas/);
  assert.doesNotMatch(pageSource, /page-wide|page-read/);

  const css = read('components/WatchlistPage.module.css');
  const cssWithoutMedia = css.replace(/@media[^{]*\{/g, '{');
  assert.doesNotMatch(cssWithoutMedia, /max-width:\s*(1100|1120|1160|1180|1320|1400)px/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
});
