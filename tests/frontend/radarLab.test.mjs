import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { passthroughStyles } from './componentHelpers.mjs';

/**
 * 实验版热点雷达：
 *   1. 响应解析要挡脏数据（坏版本、坏链接、越界分数）；
 *   2. 页面要真的能跑：机会列表、切到全网、点「做成内容」；
 *   3. 原版雷达页底部要有入口，且入口不影响原版渲染。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

function loadModule(rel, modules, globals = {}, transform = (src) => src) {
  const source = transform(readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8'));
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: (id) => (id.endsWith('.module.css') ? { __esModule: true, default: passthroughStyles } : modules[id] ?? {}),
    ...globals,
  });
  return exports;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

const sameDeps = (prev, next) => {
  if (!prev || !next) return !prev && !next;
  return prev.length === next.length && next.every((value, i) => Object.is(value, prev[i]));
};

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
      return [states[slot], (value) => {
        const next = typeof value === 'function' ? value(states[slot]) : value;
        if (!Object.is(next, states[slot])) { states[slot] = next; dirty = true; }
      }];
    },
    useRef(initial) {
      const slot = cursor++;
      if (!(slot in states)) states[slot] = { current: initial };
      return states[slot];
    },
    useMemo(fn) { cursor++; return fn(); },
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
    clearDirty() { dirty = false; },
    deps,
  };
}

/** 造一条实验版条目。 */
function entry(title, overrides = {}) {
  return {
    id: `id-${title}`,
    title,
    url: 'https://example.com/a',
    platform: 'weibo',
    platform_label: '微博',
    kind: 'hot',
    rank: 3,
    hot: '120万',
    published_at: null,
    categories: [{ id: 'ai', label: 'AI / 大模型', hits: ['AI'] }],
    custom_hits: [],
    relevance: 0.85,
    score: 72,
    tier: { key: 'a', label: '值得做' },
    rising: '↑38→12',
    rising_detail: { known: true, from: 38, to: 12, delta: 26, age_seconds: 5400, samples: 4 },
    risk: null,
    also_on: [],
    why: '命中「AI / 大模型」1 个词',
    ...overrides,
  };
}

function feed(overrides = {}) {
  return {
    version: 1,
    persona: 'AI 发现者',
    selected_categories: ['ai'],
    history: { window_hours: 6, tracked: 12, ready: true },
    counts: { opportunities: 1, vertical: 0, platforms: 1 },
    opportunities: [entry('OpenAI 发布新模型')],
    vertical: [],
    global: [{ platform: 'weibo', label: '微博', fetched_at: null, items: [entry('某条热榜')] }],
    warnings: [],
    sampled_at: 1,
    features: { queue: 1, vertical_sources: 4, categories: 13 },
    ...overrides,
  };
}

function mount({ feedData = feed(), prefs = { categories: ['ai'] }, suggest = [] } = {}) {
  const runtime = createRuntime();
  const calls = { useTopic: [], saved: [] };
  const saveCalls = [];
  const modules = {
    react: runtime.react,
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    '../lib/radarApi': {
      fetchRadarCategories: () => Promise.resolve([{ id: 'ai', label: 'AI / 大模型', hint: '', keywords: ['AI'] }]),
      fetchRadarPrefs: () => Promise.resolve({
        version: 1, categories: prefs.categories ?? [], extra_keywords: [], exclude_keywords: [],
        platforms: [], risk: 'mark', updated: 0,
      }),
      fetchRadarFeed: () => Promise.resolve(feedData),
      saveRadarPrefs: (_, payload) => {
        saveCalls.push(payload);
        return Promise.resolve({
          version: 1, categories: payload.categories ?? [], extra_keywords: [], exclude_keywords: [],
          platforms: [], risk: 'mark', updated: 1,
        });
      },
      suggestRadarCategories: () => Promise.resolve(suggest),
    },
    '../lib/api': { createIdea: (row) => { calls.saved.push(row); return Promise.resolve(); } },
    './icons': {
      IconFlask: 'flask', IconRefresh: 'refresh', IconBookmark: 'bookmark', IconCheck: 'check',
      IconChat: 'chat', IconChevron: 'chevron',
    },
    './AiMark': { AiMark: 'ai-mark' },
    './ui/Button': { __esModule: true, default: ({ children, ...props }) => ({ type: 'button', props: { ...props, children } }) },
    './ui/Badge': { __esModule: true, default: ({ children, ...props }) => ({ type: 'badge', props: { ...props, children } }) },
    './ui/Drawer': { __esModule: true, default: ({ children, ...props }) => ({ type: 'drawer', props: { ...props, children } }) },
  };
  const exports = loadModule('components/RadarLabPage.tsx', modules, {
    window: { setTimeout: () => 0, clearTimeout: () => {} },
    localStorage: { getItem: () => null, setItem: () => {} },
  }, (src) => src.replace('function RadarLabPanel(', 'export function RadarLabPanel('));

  const render = () => {
    runtime.reset();
    runtime.clearDirty();
    const tree = exports.RadarLabPanel({
      persona: 'AI 发现者',
      onUseTopic: (title) => calls.useTopic.push(title),
      onGoClassic: () => calls.goClassic = true,
    });
    for (const effect of runtime.takeEffects()) {
      if (sameDeps(runtime.deps[effect.slot], effect.next)) continue;
      runtime.deps[effect.slot] = effect.next ?? null;
      effect.fn();
    }
    return tree;
  };
  const pump = async (rounds = 8) => {
    let tree;
    for (let i = 0; i < rounds; i++) {
      tree = render();
      await settle();
    }
    return render() ?? tree;
  };
  return { pump, render, calls, saveCalls };
}

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  // 假 JSX 不会自己执行函数组件：遇到本地的卡片组件就调用它再往下走。
  if (typeof tree.type === 'function') return nodes(tree.type(tree.props ?? {}));
  return [tree, ...nodes(tree.props?.children)];
}

function textOf(tree) {
  if (Array.isArray(tree)) return tree.map(textOf).join('');
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  if (!tree || typeof tree !== 'object') return '';
  if (typeof tree.type === 'function') return textOf(tree.type(tree.props ?? {}));
  return textOf(tree.props?.children);
}

test('解析会丢掉坏链接、坏版本与越界分数', () => {
  const api = loadModule('lib/radarApi.ts', { './api': { request: () => Promise.reject(new Error('unused')) } });
  assert.throws(() => api.parseRadarFeed({ version: 2 }), /版本/);

  const parsed = api.parseRadarFeed({
    ...feed(),
    opportunities: [
      { ...entry('安全标题'), url: 'javascript:alert(1)' },
      { ...entry('带账号的链接'), url: 'https://user:pass@example.com/x' },
      { ...entry('超限分数'), score: 999 },
      { ...entry(''), score: 10 },
    ],
  });
  assert.equal(parsed.opportunities.length, 3, '空标题应当被丢掉');
  assert.equal(parsed.opportunities[0].url, '', 'javascript: 链接不能变成可点');
  assert.equal(parsed.opportunities[1].url, '', '带账号密码的链接也不能放行');
  assert.equal(parsed.opportunities[2].score, 100, '分数要被夹在 0-100');
});

test('我的机会：列出条目、显示上涨与命中垂类，点「做成内容」能触发', async () => {
  const app = mount();
  const tree = await app.pump();
  const all = nodes(tree);
  assert.ok(all.some((n) => n.props?.title === 'OpenAI 发布新模型'), '应当渲染机会条目');
  assert.ok(textOf(tree).includes('↑38→12'), '应当显示名次变化');
  assert.ok(textOf(tree).includes('AI / 大模型'), '应当显示命中的垂类');

  const use = all.find((n) => n.props?.['aria-label'] === 'AI 做成内容：OpenAI 发布新模型');
  assert.ok(use, '每条都要能做成内容');
  use.props.onClick();
  assert.deepEqual(app.calls.useTopic, ['OpenAI 发布新模型']);
});

test('切到「全网热榜」能看到各平台列表', async () => {
  const app = mount();
  await app.pump();
  let tree = app.render();
  const tab = nodes(tree).find((n) => n.props?.role === 'tab' && textOf(n).startsWith('全网热榜'));
  assert.ok(tab, '应当有全网热榜页签');
  tab.props.onClick();
  tree = await app.pump();
  assert.ok(textOf(tree).includes('微博'), '全网视图应当显示平台名');
  assert.ok(nodes(tree).some((n) => n.props?.['aria-label'] === '微博热榜'));
});

test('我的机会按档分组，而不是给每条排精确名次', async () => {
  const app = mount();
  const tree = await app.pump();
  const sections = nodes(tree).filter((n) => n.type === 'section' && typeof n.props?.['aria-label'] === 'string');
  const labels = sections.map((n) => n.props['aria-label']);
  assert.ok(labels.includes('值得做'), '应当有分档标题');
  const text = textOf(tree);
  assert.ok(text.includes('值得度 72'), '数值仍然保留，作为参考而不是排序依据');
});

test('没选垂类时给出提示，而不是静默当成已配置', async () => {
  const app = mount({ prefs: { categories: [] } });
  const tree = await app.pump();
  assert.ok(textOf(tree).includes('还没选垂类'), '应当提示去选垂类');
});

test('没选垂类时按画像给出建议，点「采用」才写盘', async () => {
  const app = mount({ prefs: { categories: [] }, suggest: ['ai', 'gadget'] });
  let tree = await app.pump();
  assert.ok(textOf(tree).includes('按画像建议关心'), '应当展示建议');
  assert.equal(app.saveCalls.length, 0, '只展示建议，不能偷偷写配置');

  const apply = nodes(tree).find((n) => n.type === 'button' && textOf(n).includes('采用这份建议'));
  assert.ok(apply, '应当有「采用」按钮');
  apply.props.onClick();
  await app.pump();
  assert.deepEqual(app.saveCalls[0]?.categories, ['ai', 'gadget'], '点采用才把建议写进偏好');
});

test('后端是旧进程时明确提示重启，而不是让人以为功能不行', async () => {
  const stale = mount({ feedData: feed({
    features: { queue: 0, vertical_sources: 2, categories: 12 },
    counts: { opportunities: 1, vertical: 0, platforms: 4 },
  }) });
  const tree = await stale.pump();
  const text = textOf(tree);
  assert.ok(text.includes('这个 FollvKit 进程还是旧代码'), '应当提示进程是旧代码');
  assert.ok(text.includes('垂类源只有 2 个'), '应当说清差在哪');
});

test('能力位对得上时不出现重启提示', async () => {
  const app = mount();
  const tree = await app.pump();
  assert.ok(!textOf(tree).includes('还是旧代码'));
});

test('实验版崩了要留一条回原版的路', () => {
  const tsx = readFileSync(new URL('../../web/frontend/src/components/RadarLabPage.tsx', import.meta.url), 'utf8');
  assert.match(tsx, /class LabBoundary extends Component/, '必须有错误边界');
  assert.match(tsx, /回到原版雷达/, '边界里要给出返回入口');
  assert.match(tsx, /onGoClassic: \(\) => void/, '返回要接到原版页');
});

test('原版雷达页底部有实验版入口，且是同一页内切换（不新增路由）', () => {
  const tsx = readFileSync(new URL('../../web/frontend/src/components/TrendsPage.tsx', import.meta.url), 'utf8');
  assert.match(tsx, /关于实验版热点雷达/, '页脚要有实验版入口');
  assert.match(tsx, /const \[labOpen, setLabOpen\] = useState\(false\)/, '实验版靠页内开关切换');
  assert.match(tsx, /if \(labOpen\) \{/, '打开实验版时整页让位给它');
  assert.match(tsx, /onGoClassic=\{\(\) => setLabOpen\(false\)\}/, '实验版要能一键退回原版');
  // 原版内容不能因为实验版被改动：热榜渲染仍然存在
  assert.match(tsx, /trend-grid/, '原版热榜栅格仍在');
});
