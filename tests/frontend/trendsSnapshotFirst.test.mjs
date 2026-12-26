import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { passthroughStyles } from './componentHelpers.mjs';

/**
 * 「进来先给上次的，想新才点刷新」的行为回归。
 *
 * 这里给 TrendsPanel 配了一个最小 React 运行时（useState/useEffect 依赖比较/useRef），
 * 目的是真的跑一遍挂载流程，而不是断言源码文本：
 *   1. 有快照 → 直接渲染，fetchTrends 一次都不许调；
 *   2. 没快照 → 调一次（refresh=false，不要求后端重新采集）；
 *   3. 点刷新 → 带着 refresh=true 去取，旧列表在等待期间不能消失。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const source = readFileSync(new URL('../../web/frontend/src/components/TrendsPage.tsx', import.meta.url), 'utf8')
  .replace('function TrendsPanel(', 'export function TrendsPanel(');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** React 的依赖数组浅比较（undefined = 每次都跑）。 */
const sameDeps = (prev, next) => {
  if (!prev || !next) return !prev && !next;
  return prev.length === next.length && next.every((value, i) => Object.is(value, prev[i]));
};

function group(title, platform = 'weibo') {
  return {
    platform, label: platform, ok: true, status: 'fresh', stale: false,
    fetched_at: new Date().toISOString(), last_attempt_at: 0, error: null,
    items: [{ id: '1', title, url: '', published_at: null, hot: '', heat: { value: null, text: '', unit: '' } }],
  };
}

function snapshot(groups, savedAt = Date.now()) {
  return { groups, updated: 0, warnings: [], savedAt, freshMs: 300_000 };
}

/** 一个够用的 React 运行时：状态、依赖比较、ref。 */
function createRuntime() {
  const states = [];
  const effects = [];
  const deps = [];
  let cursor = 0;
  let dirty = false;

  const react = {
    Component: class { constructor(props) { this.props = props; } setState(patch) { this.state = { ...this.state, ...patch }; } },
    useState(initial) {
      const slot = cursor++;
      if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial;
      const set = (value) => {
        const next = typeof value === 'function' ? value(states[slot]) : value;
        if (!Object.is(next, states[slot])) { states[slot] = next; dirty = true; }
      };
      return [states[slot], set];
    },
    useRef(initial) {
      const slot = cursor++;
      if (!(slot in states)) states[slot] = { current: initial };
      return states[slot];
    },
    // useCallback 必须真的按依赖记忆：否则父组件每次渲染都给新函数身份，
    // 依赖它的 useEffect 就会每帧重跑（这里会变成反复请求）。
    useCallback(fn, next) {
      const slot = cursor++;
      const cache = states[slot];
      if (!cache || !sameDeps(cache.next, next)) states[slot] = { fn, next };
      return states[slot].fn;
    },
    useEffect(fn, next) {
      const slot = cursor++;
      effects.push({ slot, fn, next });
    },
  };
  return {
    react,
    reset() { cursor = 0; effects.length = 0; },
    takeEffects() { return effects.splice(0); },
    isDirty() { return dirty; },
    clearDirty() { dirty = false; },
    deps,
  };
}

function mount({ snapshotFor, requests, resolve = true }) {
  const runtime = createRuntime();
  const writes = [];
  const modules = {
    react: runtime.react,
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    '../lib/api': {
      fetchTrendSources: () => Promise.resolve({
        version: 1, warnings: [],
        sources: [{ id: 'weibo', label: '微博', type: 'python', default: true, refresh_seconds: 300 }],
      }),
      fetchTrends: (platforms, limit, refresh) => {
        requests.push({ platforms, limit, refresh });
        return resolve ? Promise.resolve({ version: 1, trends: [group('新采集的标题')], updated: 0, warnings: [] })
          : new Promise(() => {});
      },
      createIdea: () => Promise.resolve(),
    },
    '../lib/trendCache': {
      readTrendSnapshot: () => snapshotFor(),
      readLatestTrendSnapshot: () => null,
      writeTrendSnapshot: (ids, payload, freshMs) => writes.push({ ids, payload, freshMs }),
      isSnapshotFresh: (s) => Date.now() - s.savedAt < s.freshMs,
      snapshotAgeMs: (s) => Date.now() - s.savedAt,
      formatAge: () => '3 小时前',
      freshWindowMs: () => 300_000,
    },
    './icons': { IconFire: 'fire', IconRefresh: 'refresh', IconBookmark: 'bookmark', IconCheck: 'check', IconChat: 'chat' },
    './AiMark': { AiMark: 'ai-mark' },
    './TrendSourcesDialog': { __esModule: true, default: 'dialog' },
    './ContentPanel': { __esModule: true, default: 'panel' },
    './RadarLabPage': { __esModule: true, default: 'radar-lab' },
  };

  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: (name) => (name.endsWith('.module.css') ? { __esModule: true, default: passthroughStyles } : modules[name]),
    window: { setTimeout: () => 0, clearTimeout: () => {} },
    Date, Math, Set, Promise,
  });

  let tree = null;
  const render = () => {
    runtime.reset();
    runtime.clearDirty();
    tree = exports.TrendsPanel({ onUseTopic() {} });
    for (const effect of runtime.takeEffects()) {
      const prev = runtime.deps[effect.slot];
      if (sameDeps(prev, effect.next)) continue;
      runtime.deps[effect.slot] = effect.next ?? null;
      effect.fn();
    }
  };
  const pump = async (rounds = 8) => {
    for (let i = 0; i < rounds; i++) {
      render();
      await settle();
    }
    render();
    return tree;
  };
  return { pump, writes, tree: () => tree, render };
}

/** 递归收集节点上的纯文本，用来按文案找按钮。 */
function textOf(tree) {
  if (Array.isArray(tree)) return tree.map(textOf).join('');
  if (typeof tree === 'string') return tree;
  if (!tree || typeof tree !== 'object') return '';
  return textOf(tree.props?.children);
}

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}

test('有快照时直接渲染，一个请求都不发', async () => {
  const requests = [];
  const app = mount({ snapshotFor: () => snapshot([group('上次的标题')]), requests });
  const tree = await app.pump();
  const all = nodes(tree);
  assert.equal(requests.length, 0, '误点进来不该触发任何请求');
  assert.ok(all.some((n) => n.props?.title === '上次的标题'), '应当显示上次的列表');
  assert.ok(!all.some((n) => n.props?.children === '正在获取热点…'), '不该留在加载态');
});

test('没有快照时才取一次，且不要求后端重新采集', async () => {
  const requests = [];
  const app = mount({ snapshotFor: () => null, requests });
  await app.pump();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].refresh, false, '页面加载不该要求强制刷新');
  assert.equal(app.writes.length, 1, '拿到新数据后要写快照');
});

test('点刷新会带 refresh=true，且旧列表在等待期间不消失', async () => {
  const requests = [];
  const app = mount({ snapshotFor: () => snapshot([group('上次的标题')]), requests, resolve: false });
  const before = nodes(await app.pump());
  const refresh = before.find((n) => n.type === 'button' && /刷新$/.test(textOf(n)));
  assert.ok(refresh, '页头应当有刷新按钮');
  refresh.props.onClick();
  const after = nodes(await app.pump());
  assert.equal(requests.length, 1);
  assert.equal(requests[0].refresh, true, '手动刷新必须要求后端重新采集');
  assert.ok(after.some((n) => n.props?.title === '上次的标题'), '等待新的数据时旧列表要留着');
});
