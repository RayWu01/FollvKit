import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { passthroughStyles } from './componentHelpers.mjs';

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');
const source = readFileSync(new URL('../../web/frontend/src/components/IdeasPage.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
});

const VALID_HTTPS_URL = 'https://example.com/%61?ref=one&lang=zh#section';
const VALID_HTTP_URL = 'http://example.com/path?x=1';
const settle = () => new Promise((resolve) => setImmediate(resolve));

function makeIdea(overrides = {}) {
  return {
    id: 'topic-1',
    title: '选题',
    note: '',
    source: '热点来源',
    source_url: VALID_HTTPS_URL,
    status: 'pending',
    created: 1700000000,
    updated: 1700000000,
    position: 0,
    scheduled: '',
    schedule_id: '',
    ...overrides,
  };
}

const sameDeps = (prev, next) => {
  if (!prev || !next) return !prev && !next;
  return prev.length === next.length && next.every((value, i) => Object.is(value, prev[i]));
};

function createRuntime() {
  const states = [];
  const effects = [];
  const deps = [];
  let cursor = 0;

  const react = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial;
      return [states[slot], (value) => {
        const next = typeof value === 'function' ? value(states[slot]) : value;
        if (!Object.is(next, states[slot])) states[slot] = next;
      }];
    },
    useRef(initial) {
      const slot = cursor++;
      if (!(slot in states)) states[slot] = { current: initial };
      return states[slot];
    },
    useMemo(fn) {
      cursor++;
      return fn();
    },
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
    reset() {
      cursor = 0;
      effects.length = 0;
    },
    takeEffects() {
      return effects.splice(0);
    },
    deps,
  };
}

function mount({ items = [makeIdea()], updateError = null, createError = null, scope = { kind: 'project', id: 'proj-1' } } = {}) {
  const runtime = createRuntime();
  let records = items.map((item) => ({ ...item }));
  const updateCalls = [];
  const createCalls = [];
  const modules = {
    react: runtime.react,
    'react/jsx-runtime': {
      jsx: (type, props) => ({ type, props }),
      jsxs: (type, props) => ({ type, props }),
    },
    './AiMark': { AiMark: 'ai-mark' },
    '../lib/api': {
      fetchIdeas: async () => records.map((item) => ({ ...item })),
      createIdea: async (payload) => {
        createCalls.push(payload);
        if (createError) throw new Error(createError);
        const created = makeIdea({ id: `topic-${records.length + 1}`, ...payload });
        records = [...records, created];
        return created;
      },
      updateIdea: async (id, patch) => {
        updateCalls.push({ id, patch });
        if (updateError) throw new Error(updateError);
        let updated = null;
        records = records.map((item) => {
          if (item.id !== id) return item;
          updated = { ...item, ...patch };
          return updated;
        });
        return updated;
      },
      deleteIdea: async () => ({ ok: true }),
      createSchedule: async () => ({ id: 'sched-1' }),
      updateSchedule: async () => ({ id: 'sched-1' }),
      deleteSchedule: async () => ({ ok: true }),
      fetchSchedule: async () => [],
    },
    '../lib/planning': {
      assignPlanningIdeas: async () => ({ changed: 0 }),
      fetchPlanningSeries: async () => ({ items: [] }),
    },
    './icons': {
      IconIdea: 'idea',
      IconTrash: 'trash',
      IconSearch: 'search',
      IconPlus: 'plus',
      IconCheck: 'check',
      IconX: 'x',
      IconAlert: 'alert',
      IconCalendar: 'calendar',
    },
    './ui/Drawer': {
      __esModule: true,
      default: ({ children, headerActions, footer, ...props }) => ({
        type: 'drawer',
        props: { ...props, children: [headerActions, children, footer] },
      }),
    },
    '../lib/overlayStack': {
      isTopOverlay: () => true,
      nextOverlayId: () => 1,
      popOverlay: () => {},
      pushOverlay: () => {},
    },
    './ui/Button': {
      __esModule: true,
      default: ({ children, ...props }) => ({ type: 'button', props: { ...props, children } }),
    },
  };

  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: (name) => (name.endsWith('.module.css') ? { __esModule: true, default: passthroughStyles } : modules[name]),
    window: { setTimeout: () => 0, clearTimeout: () => {} },
    document: { activeElement: null, addEventListener: () => {}, removeEventListener: () => {} },
    HTMLElement: class {},
    URL,
    Error,
    Date,
    Math,
    Map,
    Set,
    Promise,
  });

  const render = () => {
    runtime.reset();
    const tree = exports.default({
      onUseTopic() {},
      scope,
      refreshOverview() {},
      onDirtyChange() {},
    });
    for (const effect of runtime.takeEffects()) {
      if (sameDeps(runtime.deps[effect.slot], effect.next)) continue;
      runtime.deps[effect.slot] = effect.next ?? null;
      effect.fn();
    }
    return tree;
  };

  const pump = async (rounds = 6) => {
    let tree;
    for (let i = 0; i < rounds; i++) {
      tree = render();
      await settle();
    }
    return render() ?? tree;
  };

  return { render, pump, updateCalls, createCalls };
}

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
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

test('正常 https/http 链接可点击且 href 原样保留，编辑备注与推进状态后链接不丢', async () => {
  const app = mount({
    items: [
      makeIdea({ id: 'topic-https', title: 'HTTPS 选题', source_url: VALID_HTTPS_URL }),
      makeIdea({ id: 'topic-http', title: 'HTTP 选题', source_url: VALID_HTTP_URL }),
    ],
  });
  let tree = await app.pump();

  const links = nodes(tree).filter((n) => n.type === 'a');
  assert.equal(links.length, 2);
  assert.equal(links[0].props.href, VALID_HTTPS_URL);
  assert.equal(links[0].props.target, '_blank');
  assert.match(links[0].props.rel, /noopener/);
  assert.match(links[0].props.rel, /noreferrer/);
  assert.equal(links[1].props.href, VALID_HTTP_URL);

  // 打开第一条选题的详情抽屉
  const cardBody = nodes(tree).find((n) => n.props?.role === 'button' && n.props['aria-label']?.startsWith('HTTPS 选题'));
  assert.ok(cardBody, '应当能点击选题卡片打开详情');
  cardBody.props.onClick();
  tree = app.render();

  const urlInput = nodes(tree).find((n) => n.props?.id === 'idea-detail-url');
  const urlLabel = nodes(tree).find((n) => n.type === 'label' && textOf(n).startsWith('原始来源链接'));
  assert.ok(urlInput && urlLabel);
  assert.equal(urlInput.props.type, 'url');
  assert.equal(urlInput.props.value, VALID_HTTPS_URL);
  assert.equal(urlInput.props.id, urlLabel.props.htmlFor);

  // 编辑备注后失焦保存，来源链接保持不变
  const noteInput = nodes(tree).find((n) => n.props?.id === 'idea-detail-note');
  noteInput.props.onChange({ target: { value: '补充备注' } });
  tree = app.render();
  nodes(tree).find((n) => n.props?.id === 'idea-detail-note').props.onBlur({ target: { value: '补充备注' } });
  tree = await app.pump();

  assert.equal(app.updateCalls.length, 1);
  assert.deepEqual({ ...app.updateCalls[0].patch }, { note: '补充备注' });
  assert.equal(nodes(tree).find((n) => n.props?.id === 'idea-detail-url').props.value, VALID_HTTPS_URL);
  assert.equal(nodes(tree).filter((n) => n.type === 'a')[0].props.href, VALID_HTTPS_URL);

  // 推进状态到「在做」后，卡片迁移且来源链接不丢
  const doingChip = nodes(tree).find((n) => n.type === 'button' && textOf(n) === '在做');
  assert.ok(doingChip, '详情抽屉里应当有「在做」状态按钮');
  doingChip.props.onClick();
  tree = await app.pump();

  assert.equal(app.updateCalls.length, 2);
  assert.equal(app.updateCalls[1].patch.status, 'doing');
  assert.equal(nodes(tree).find((n) => n.props?.id === 'idea-detail-url').props.value, VALID_HTTPS_URL);

  const doingSection = nodes(tree).find((n) => n.type === 'section' && n.props?.['aria-label'] === '在做');
  const doingLinks = nodes(doingSection).filter((n) => n.type === 'a');
  assert.equal(doingLinks.length, 1);
  assert.equal(doingLinks[0].props.href, VALID_HTTPS_URL);
});

test('旧选题、无链接、非法或非 HTTP 链接不生成可点击跳转', async () => {
  const invalidUrls = [
    undefined,
    '',
    '   ',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,test',
    '/relative/path',
    '//evil.example/path',
    'ftp://example.com/file',
    'https://user:password@example.com/',
    'https://example.com:0/',
    'https://example.com/\\x',
    'https://example.com/\n',
  ];

  for (const source_url of invalidUrls) {
    const app = mount({ items: [makeIdea({ title: '旧选题', source_url })] });
    const tree = await app.pump();
    const all = nodes(tree);
    assert.equal(all.filter((n) => n.type === 'a').length, 0, `不应为 ${String(source_url)} 渲染可点击链接`);
    assert.ok(textOf(tree).includes('旧选题'), '无有效链接的选题内容仍应正常展示');
  }
});

test('详情抽屉保存链接失败时保留用户输入并展示错误，不静默丢值', async () => {
  const errorMessage = '来源链接必须是合法的 HTTP(S) 地址，且不能包含用户名或密码';
  const app = mount({
    items: [makeIdea({ source_url: VALID_HTTPS_URL })],
    updateError: errorMessage,
  });
  let tree = await app.pump();

  // 打开详情抽屉
  nodes(tree).find((n) => n.props?.role === 'button' && n.props['aria-label']?.startsWith('选题')).props.onClick();
  tree = app.render();

  // 输入非法链接并失焦触发保存
  const badInput = 'javascript:alert(1)';
  nodes(tree).find((n) => n.props?.id === 'idea-detail-url').props.onChange({ target: { value: badInput } });
  tree = app.render();
  nodes(tree).find((n) => n.props?.id === 'idea-detail-url').props.onBlur({ target: { value: badInput } });
  tree = await app.pump();

  assert.equal(app.updateCalls.length, 1);
  assert.deepEqual({ ...app.updateCalls[0].patch }, { source_url: badInput });

  // 抽屉未关闭、用户输入原样保留、展示错误提示
  const drawer = nodes(tree).find((n) => n.type === 'drawer');
  assert.ok(drawer, '保存失败时详情抽屉不能关闭');
  const urlInput = nodes(drawer).find((n) => n.props?.id === 'idea-detail-url');
  assert.equal(urlInput.props.value, badInput, '保存失败时必须保留用户输入，不能静默还原或清空');
  assert.equal(urlInput.props['aria-invalid'], true);
  const alertNode = nodes(drawer).find((n) => n.props?.role === 'alert');
  assert.ok(alertNode, '保存失败时应在抽屉内展示错误提示');
  assert.equal(textOf(alertNode), errorMessage);

  // 看板上原有合法链接仍保留，且不会渲染非法链接
  const links = nodes(tree).filter((n) => n.type === 'a');
  assert.equal(links.length, 1);
  assert.equal(links[0].props.href, VALID_HTTPS_URL);
});

test('新建选题保存链接失败时保留表单输入并展示错误提示', async () => {
  const errorMessage = '来源链接无效';
  const app = mount({ items: [], createError: errorMessage });
  let tree = await app.pump();

  const newBtn = nodes(tree).find((n) => n.type === 'button' && textOf(n).includes('新建选题'));
  assert.ok(newBtn);
  newBtn.props.onClick();
  tree = app.render();

  const dialog = () => nodes(tree).find((n) => n.props?.role === 'dialog' && n.props['aria-label'] === '新建选题');
  const titleInput = nodes(dialog()).find((n) => n.type === 'input' && n.props?.placeholder === '想做的内容 / 角度');
  titleInput.props.onChange({ target: { value: '带链接的新选题' } });
  tree = app.render();
  nodes(dialog()).find((n) => n.type === 'input' && n.props?.type === 'url')
    .props.onChange({ target: { value: 'javascript:alert(1)' } });
  tree = app.render();

  const saveBtn = nodes(dialog()).find((n) => n.type === 'button' && textOf(n) === '保存');
  await saveBtn.props.onClick();
  tree = await app.pump();

  assert.equal(app.createCalls.length, 1);
  assert.ok(dialog(), '新建失败时弹窗不能关闭');
  assert.equal(nodes(dialog()).find((n) => n.type === 'input' && n.props?.type === 'url').props.value, 'javascript:alert(1)');
  assert.equal(textOf(nodes(dialog()).find((n) => n.props?.role === 'alert')), errorMessage);
});
