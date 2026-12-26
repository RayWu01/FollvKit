import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { passthroughStyles } from './componentHelpers.mjs';

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');
const source = readFileSync(new URL('../../web/frontend/src/components/TrendsPage.tsx', import.meta.url), 'utf8')
  .replace('function TrendsPanel(', 'export function TrendsPanel(');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});
const title = '一条足够长的热点标题，应该保留完整内容供操作使用';
const item = { id: '1', title, url: 'https://example.com/%61?ref=one&lang=zh#section', hot: '100' };
const group = { platform: 'zhihu', label: '知乎', items: [item], ok: true };

function setup() {
  const values = [[{ id: 'zhihu', label: '知乎', default: true }], ['zhihu'], true, [group], false, '',
    new Set(), false, [], '', 0, false, false];
  let index = 0;
  const calls = [];
  const modules = {
    react: { Component: class {}, useState: () => [values[index++], () => {}], useEffect() {}, useCallback: fn => fn, useRef: value => ({ current: value }) },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    '../lib/api': { createIdea: data => { calls.push(data); return Promise.resolve(); }, fetchTrends: () => new Promise(() => {}) },
    '../lib/trendCache': {
      readTrendSnapshot: () => null, writeTrendSnapshot: () => {}, isSnapshotFresh: () => false,
      formatAge: () => '', freshWindowMs: () => 300_000,
    },
    './icons': { IconFire: 'fire', IconRefresh: 'refresh', IconBookmark: 'bookmark', IconCheck: 'check', IconChat: 'chat' },
    './AiMark': { AiMark: 'ai-mark' },
    './TrendSourcesDialog': { __esModule: true, default: 'dialog' },
    './ContentPanel': { __esModule: true, default: 'panel' },
    './RadarLabPage': { __esModule: true, default: 'radar-lab' },
  };
  const exports = {};
  runInNewContext(outputText, { exports, require: name => name.endsWith('.module.css') ? { __esModule: true, default: passthroughStyles } : modules[name], window: {} });
  const topics = [];
  const contexts = [];
  return {
    tree: exports.TrendsPanel({
      persona: 'tech-creator',
      onUseTopic: (value, ctx) => { topics.push(value); contexts.push(ctx); },
    }),
    calls,
    topics,
    contexts,
  };
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}

test('热点操作保留完整标题，并分别触发收藏与内容创作', async () => {
  const app = setup();
  const all = nodes(app.tree);
  const link = all.find(node => node.props?.className === 'trend-title');
  const save = all.find(node => node.props?.className === 'trend-save');
  const use = all.find(node => node.props?.className === 'trend-use');
  assert.equal(link.props.title, title);
  assert.equal(link.props.href, item.url);
  assert.equal(save.props['aria-label'], `收藏选题：${title}`);
  assert.equal(use.props['aria-label'], `AI 做成内容：${title}`);
  assert.equal(use.props.children.type, 'ai-mark');
  use.props.onClick();
  await save.props.onClick();
  assert.deepEqual(app.topics, [title]);
  assert.deepEqual(JSON.parse(JSON.stringify(app.contexts)), [{
    source: '知乎',
    sourceUrl: item.url,
    platform: 'zhihu',
    persona: 'tech-creator',
  }]);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].title, title);
  assert.equal(app.calls[0].source, '知乎');
  assert.equal(app.calls[0].source_url, item.url);
  assert.equal(app.calls[0].status, 'pending');
});
