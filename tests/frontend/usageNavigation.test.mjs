import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

function loadTs(relative, imports = {}, globals = {}) {
  const source = readFileSync(new URL(`../../web/frontend/src/${relative}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    console,
    URLSearchParams,
    AbortController,
    fetch,
    ...globals,
    require: name => (name in imports ? imports[name] : require(name)),
  });
  return exports;
}

const route = loadTs('lib/pageRoute.ts');
const api = loadTs('lib/usageApi.ts');

test('用量深链解析到 task_id，且页面名仍是合法页面', () => {
  const parsed = route.parsePageRoute('#/usage/turn-abc');
  assert.equal(parsed.page, 'usage');
  assert.equal(parsed.rest, 'turn-abc');
  assert.equal(route.pageHref('usage'), '#/usage');
  assert.equal(route.parsePageRoute('#/usage').rest, '');
  assert.equal(route.parsePageRoute('#/usage/').rest, '');
  assert.equal(route.parsePageRoute('#/usage/bdlab%3Aabc').rest, 'bdlab:abc');
});

test('查询参数只在有值时拼接，并正确编码', () => {
  const query = api.buildQuery({ start: '2026-12-01T00:00:00Z', end: '2026-12-02T00:00:00Z' },
    { query: '小红书 爆款', model: 'deepseek/v4', operation: 'breakdown' });
  const params = new URLSearchParams(query);
  assert.equal(params.get('start'), '2026-12-01T00:00:00Z');
  assert.equal(params.get('query'), '小红书 爆款');
  assert.equal(params.get('model'), 'deepseek/v4');
  assert.equal(params.get('operation'), 'breakdown');
  assert.equal(params.get('provider_id'), null);
});

test('列表 URL 带 limit 与 cursor，摘要不随分页变化', () => {
  const url = api.tasksUrl({ start: 'S', end: 'E' }, { usage_status: 'partial' }, 20, 'CURSOR');
  assert.match(url, /^\/api\/usage\/v2\/tasks\?/);
  const params = new URLSearchParams(url.split('?')[1]);
  assert.equal(params.get('limit'), '20');
  assert.equal(params.get('cursor'), 'CURSOR');
  assert.equal(params.get('usage_status'), 'partial');
  assert.match(api.summaryUrl({ start: 'S', end: 'E' }), /^\/api\/usage\/v2\/summary\?/);
  assert.equal(api.taskDetailUrl('a b'), '/api/usage/v2/tasks/a%20b');
});

test('接口错误保留服务端说明，不会当成零用量', async () => {
  const failing = loadTs('lib/usageApi.ts', {}, {
    fetch: async () => ({ ok: false, status: 400, json: async () => ({ detail: '筛选取值无效：operation' }) }),
  });
  await assert.rejects(
    () => failing.fetchSummary({ start: 'S', end: 'E' }),
    /筛选取值无效/);
});

test('网络失败给可行动的说明，不把浏览器原文抛给用户', async () => {
  const offline = loadTs('lib/usageApi.ts', {}, {
    fetch: async () => { throw new TypeError('Failed to fetch'); },
  });
  await assert.rejects(
    () => offline.fetchTasks({ start: 'S', end: 'E' }),
    /无法连接本地用量服务/);
});

test('请求把 AbortSignal 传给 fetch，便于过期结果取消', async () => {
  let received = null;
  const controller = new AbortController();
  const passing = loadTs('lib/usageApi.ts', {}, {
    fetch: async (url, init) => {
      received = { url, signal: init?.signal };
      return { ok: true, status: 200, json: async () => ({ summary: { empty: true } }) };
    },
  });
  const body = await passing.fetchTasks({ start: 'S', end: 'E' }, {}, 50, '', controller.signal);
  assert.equal(received.signal, controller.signal);
  assert.match(received.url, /\/api\/usage\/v2\/tasks/);
  assert.equal(body.summary.empty, true);
});

test('用量页首屏渲染标题、说明与加载态，不会先显示 0', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const presentation = loadTs('lib/usagePresentation.ts');
  const source = readFileSync(new URL('../../web/frontend/src/components/UsagePage.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const component = { exports: {} };
  runInNewContext(outputText, {
    exports: component.exports,
    console,
    URLSearchParams,
    require: name => {
      if (name.endsWith('.module.css')) return {};
      if (name === './UsageTaskDetail') return { __esModule: true, default: () => null };
      if (name === '../lib/usageApi') return { fetchTasks: async () => ({}) };
      if (name === '../lib/usagePresentation') return presentation;
      return require(name);
    },
  });
  const rendered = renderToStaticMarkup(React.createElement(component.exports.default, { taskId: null }));
  assert.ok(rendered.includes('模型用量'));
  assert.ok(rendered.includes('查看每次任务使用的模型，以及已确认的用量'));
  assert.ok(rendered.includes('page-canvas'));
  assert.ok(rendered.includes('正在读取用量记录'));
  // 所有筛选项直接在一排里，没有「更多筛选」折叠。
  assert.ok(!rendered.includes('更多筛选'));
  for (const label of ['业务环节', '执行结果', '用量状态', '触发来源']) {
    assert.ok(rendered.includes(label), `缺少筛选项：${label}`);
  }
  assert.ok(!rendered.includes('0 tokens'));
  assert.ok(!rendered.includes('暂无法统计'), '加载中不应提前断言“暂无法统计”');
});
