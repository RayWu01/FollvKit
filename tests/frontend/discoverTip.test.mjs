import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * RI-018 发现轻提示回归：
 * 1. 状态文案与跳转目标（无对标账号 / 热点未看或陈旧 / 已有内容时的弱提示）；
 * 2. 关闭状态写入 localStorage 的键，且存储不可用时不影响页面；
 * 3. 组件只做本地提示，不发起请求。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

function loadTs(relativePath, globals = {}) {
  const source = read(relativePath);
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const exports = {};
  const context = {
    exports,
    module: { exports },
    require: (id) => { throw new Error(`测试沙箱未提供模块：${id}`); },
    ...globals,
  };
  runInNewContext(outputText, context);
  return exports;
}

const storage = memoryStorage();
const tip = loadTs('lib/discoverTip.ts', { localStorage: storage });

test('关闭提示写入固定存储键，并在下次读取时生效', () => {
  assert.equal(tip.DISCOVER_TIP_DISMISS_KEY, 'follvkit_discover_tip_dismissed');
  assert.equal(tip.isDiscoverTipDismissed(), false);
  tip.dismissDiscoverTip();
  assert.equal(storage.getItem(tip.DISCOVER_TIP_DISMISS_KEY), '1');
  assert.equal(tip.isDiscoverTipDismissed(), true);
});

test('存储不可用时不抛错：关闭提示退回本次会话，读取按未关闭/无账号处理', () => {
  const broken = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
  };
  const safe = loadTs('lib/discoverTip.ts', { localStorage: broken });
  assert.equal(safe.isDiscoverTipDismissed(), false);
  assert.doesNotThrow(() => safe.dismissDiscoverTip());
  assert.equal(safe.readWatchlistCount(), 0);
});

test('没有对标账号时优先提示去对标账号，文案与任务要求一致', () => {
  const copy = tip.buildDiscoverTip({
    watchlistCount: 0,
    hasTrendSnapshot: true,
    trendFresh: true,
  });
  assert.equal(copy.kind, 'watchlist');
  assert.equal(copy.text, '有 0 个对标账号，加几个常看账号会更清楚内容方向。');
  assert.equal(copy.actionLabel, '去看看');
  assert.equal(copy.target, 'watchlist');
  assert.equal(copy.quiet, false);
});

test('有对标账号但热点没有快照或快照陈旧时提示去热点雷达', () => {
  const missing = tip.buildDiscoverTip({
    watchlistCount: 2,
    hasTrendSnapshot: false,
    trendFresh: false,
  });
  assert.equal(missing.kind, 'trends');
  assert.equal(missing.text, '今天的热点看了吗？');
  assert.equal(missing.actionLabel, '去看看');
  assert.equal(missing.target, 'trends');
  assert.equal(missing.quiet, false);

  const stale = tip.buildDiscoverTip({
    watchlistCount: 2,
    hasTrendSnapshot: true,
    trendFresh: false,
  });
  assert.equal(stale.kind, 'trends');
  assert.equal(stale.target, 'trends');
});

test('已有账号且热点新鲜时弱化为最近更新提示，不再重复催看', () => {
  const copy = tip.buildDiscoverTip({
    watchlistCount: 3,
    hasTrendSnapshot: true,
    trendFresh: true,
    trendAgeText: '12 分钟前',
  });
  assert.equal(copy.kind, 'recent');
  assert.match(copy.text, /最近更新/);
  assert.match(copy.text, /12 分钟前/);
  assert.equal(copy.actionLabel, '查看');
  assert.equal(copy.target, 'trends');
  assert.equal(copy.quiet, true);

  const fallback = tip.buildDiscoverTip({
    watchlistCount: 3,
    hasTrendSnapshot: true,
    trendFresh: true,
  });
  assert.equal(fallback.kind, 'recent');
  assert.match(fallback.text, /最近更新/);
  assert.equal(fallback.quiet, true);
});

test('本地对标账号数量只读占位键：缺省与损坏都按 0 个处理', () => {
  assert.equal(tip.WATCHLIST_COUNT_KEY, 'follvkit_watchlist_placeholder');
  const empty = memoryStorage();
  const modEmpty = loadTs('lib/discoverTip.ts', { localStorage: empty });
  assert.equal(modEmpty.readWatchlistCount(), 0);

  const filled = memoryStorage({ [tip.WATCHLIST_COUNT_KEY]: JSON.stringify([{ id: 'a' }, { id: 'b' }]) });
  const modFilled = loadTs('lib/discoverTip.ts', { localStorage: filled });
  assert.equal(modFilled.readWatchlistCount(), 2);

  const corrupt = memoryStorage({ [tip.WATCHLIST_COUNT_KEY]: '{oops' });
  const modCorrupt = loadTs('lib/discoverTip.ts', { localStorage: corrupt });
  assert.equal(modCorrupt.readWatchlistCount(), 0);
});

test('轻提示组件接现有导航回调、关闭入口与趋势快照新鲜度，不发请求', () => {
  const component = read('components/DiscoverTip.tsx');
  assert.match(component, /onNavigate:\s*\(page:\s*Page\)\s*=>\s*void/);
  assert.match(component, /readLatestTrendSnapshot\(\)/);
  assert.match(component, /isSnapshotFresh\(snapshot\)/);
  assert.match(component, /dismissDiscoverTip\(\)/);
  assert.match(component, /isDiscoverTipDismissed\(\)/);
  assert.match(component, /aria-label="关闭发现提示"/);
  assert.match(component, /onNavigate\(tip\.target\)/);
  assert.doesNotMatch(component, /fetch\s*\(|XMLHttpRequest|\/api\//);
  assert.doesNotMatch(read('lib/discoverTip.ts'), /fetch\s*\(|XMLHttpRequest|\/api\//);
});

test('工作台顶部渲染轻提示，并通过 App 接到现有 requestPage', () => {
  const workbench = read('components/WorkbenchPage.tsx');
  assert.match(workbench, /<DiscoverTip\b/);
  assert.match(workbench, /onOpenWatchlist/);
  assert.match(workbench, /onNavigate=\{\(page\) => \(page === 'watchlist' \? onOpenWatchlist\(\) : onOpenTrends\(\)\)\}/);

  const app = read('App.tsx');
  assert.match(app, /onOpenWatchlist=\{\(\) => requestPage\('watchlist'\)\}/);
});
