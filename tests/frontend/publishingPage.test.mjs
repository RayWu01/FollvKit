import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { passthroughStyles } from './componentHelpers.mjs';

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');
const source = readFileSync(
  new URL('../../web/frontend/src/components/PublishingQueuePage.tsx', import.meta.url), 'utf8');
const outputText = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

const automaticPolicy = { mode: 'automated', automaticSubmission: true };
const manualPolicy = { mode: 'manual', automaticSubmission: false };

const readyRow = {
  contentId: 'c1', contentTitle: '一篇待发的稿', specId: 'xiaohongshu/image',
  platform: 'xiaohongshu', platformName: '小红书', format: 'image',
  title: '标题', body: '正文', tags: '', media: ['c1/assets/a.jpg'],
  status: 'ready', loggedIn: true, loginState: 'logged_in',
};
const loggedOutRow = {
  ...readyRow, contentId: 'c2', specId: 'douyin/video', platform: 'douyin',
  platformName: '抖音', format: 'video', status: 'draft', loggedIn: false,
  loginState: 'logged_out',
};

function setup(rows = [readyRow, loggedOutRow], policy = automaticPolicy) {
  const state = [];
  const effects = [];
  let cursor = 0;
  let pending = [];
  const createElement = (type, props) => ({ type, props });
  const modules = {
    react: {
      useRef(initial) { return { current: initial }; },
      useMemo(factory) { return factory(); },
      useCallback(fn) { return fn; },
      useState(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [state[index], value => {
          state[index] = typeof value === 'function' ? value(state[index]) : value;
        }];
      },
      useEffect(callback, dependencies) {
        const index = cursor++;
        const previous = effects[index];
        if (!previous || !dependencies
          || dependencies.some((value, position) => value !== previous.dependencies[position])) {
          pending.push(() => {
            previous?.cleanup?.();
            effects[index] = { dependencies, cleanup: callback() };
          });
        }
      },
    },
    'react/jsx-runtime': { jsx: createElement, jsxs: createElement },
    '../lib/api': {
      fetchPublishQueue: () => Promise.resolve({ rows, count: rows.length }),
      fetchPublishingPolicy: () => Promise.resolve(policy),
      publishNow: () => Promise.resolve({ ok: true, message: '发布成功' }),
      publishStatus: () => Promise.resolve({ mode: 'publish', state: 'success', message: '' }),
      submitPublishSms: () => Promise.resolve({ ok: true }),
      // 页面现在会顺带读排期给日历用；测试只关心队列，给空数组即可
      fetchSchedule: () => Promise.resolve([]),
      mediaUrl: (path) => `/api/media/${path}`,
      recordContentPublication: () => Promise.resolve({}),
      setPublishQueueExclusion: () => Promise.resolve({}),
      fetchExcludedQueue: () => Promise.resolve({ rows: [], count: 0 }),
    },
    './icons': new Proxy({}, { get: () => () => null }),
  };
  // 页面已迁到 ui/ 原语，但本测试用 runInNewContext 加载源码，沙箱里的 jsx
  // 只记录 {type, props}、不执行组件函数。所以桩必须给「标签名字符串」，
  // 给函数会让 type 变成函数，按 type === 'button' 的断言全部落空。
  const primitives = {
    './ui/Button': { __esModule: true, default: 'button' },
    './ui/Badge': { __esModule: true, default: 'span' },
    './ui/Card': { __esModule: true, default: 'section' },
    './ui/EmptyState': { __esModule: true, default: 'div' },
    './ui/Skeleton': { __esModule: true, default: 'div' },
    './PublishCalendar': { __esModule: true, default: 'section' },
    './PublishDetailDrawer': { __esModule: true, default: 'aside' },
    './PublishLab': { __esModule: true, default: 'publish-lab' },
    './ContentSkillDrawer': { __esModule: true, default: 'aside' },
  };
  Object.assign(modules, primitives);
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: name => (name.endsWith('.module.css')
      ? { __esModule: true, default: passthroughStyles }
      : modules[name]),
  });
  return {
    render(extraProps = {}) {
      cursor = 0;
      pending = [];
      const tree = exports.default({ persona: 'travel-brand', ...extraProps });
      pending.forEach(callback => callback());
      return tree;
    },
    unmount() {
      effects.forEach(effect => effect?.cleanup?.());
    },
  };
}

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('执行队列首屏先显示读取状态，再给出队列内容', async () => {
  const app = setup();
  assert.match(JSON.stringify(app.render()), /正在读取发布队列/);
  await settle();
  const tree = app.render();
  const text = JSON.stringify(tree);
  assert.match(text, /一篇待发的稿/);
  assert.match(text, /小红书/);
});

test('账号未登录的行不允许单独发布', async () => {
  const app = setup();
  app.render();
  await settle();
  const tree = app.render();
  const buttons = nodes(tree).filter(node => node.type === 'button'
    && String(node.props.children).includes('发这一条'));
  // 两行各一个按钮：已登录可用，未登录禁用
  assert.equal(buttons.length, 2);
  assert.equal(buttons.some(button => button.props.disabled === true), true);
  assert.equal(buttons.some(button => button.props.disabled === false), true);
});

test('人工审核模式下整页不允许一键发布', async () => {
  const app = setup([readyRow], manualPolicy);
  app.render();
  await settle();
  const tree = app.render();
  const text = JSON.stringify(tree);
  assert.match(text, /当前是人工审核模式/);
  const publish = nodes(tree).find(node => node.type === 'button'
    && String(node.props.children).startsWith('发布选中'));
  assert.equal(publish.props.disabled, true);
});

test('发布中心不再承载内容编辑：没有标题正文输入框', async () => {
  const app = setup();
  app.render();
  await settle();
  const tree = app.render();
  const editable = nodes(tree).filter(node => node.type === 'textarea'
    || (node.type === 'input' && !['checkbox'].includes(node.props.type)));
  // 唯一允许的输入是短信验证码，且只在触发风控后出现
  assert.equal(editable.length, 0);
});

test('人工审核模式下提供复制正文与官方发布页作为出口', async () => {
  const app = setup([readyRow], manualPolicy);
  app.render();
  await settle();
  const tree = app.render();
  const text = JSON.stringify(tree);
  assert.match(text, /不会自动发出去/);
  const copy = nodes(tree).find(node => node.type === 'button' && node.props.children === '复制正文');
  assert.ok(copy, 'manual mode must offer copy');
});

test('未标记待发布的行会给出提醒，不会静默跳过审核', async () => {
  const draftRow = { ...readyRow, status: 'draft' };
  const app = setup([draftRow], automaticPolicy);
  app.render();
  await settle();
  const tree = app.render();
  assert.match(JSON.stringify(tree), /未标记待发布/);
});

test('未核验的账号允许尝试发布，只有确定未登录才禁用', async () => {
  const unknownRow = { ...readyRow, contentId: 'c3', loginState: 'unknown', loggedIn: false };
  const app = setup([unknownRow], automaticPolicy);
  app.render();
  await settle();
  const tree = app.render();
  const text = JSON.stringify(tree);
  assert.match(text, /账号未核验/);
  const btn = nodes(tree).find(node => node.type === 'button'
    && String(node.props.children).includes('发这一条'));
  assert.equal(btn.props.disabled, false, '未核验应允许尝试发布');
});

test('RI-033：发布中心合并原发布工作台（实验版），页内可切工作台视图', async () => {
  const app = setup([readyRow], automaticPolicy);
  app.render();
  await settle();
  const queueTree = app.render();
  const switchBtn = nodes(queueTree).find(node => node.type === 'button'
    && String(node.props.children).includes('工作台视图'));
  assert.ok(switchBtn, '发布中心页头应提供「工作台视图」切换入口');

  const workbenchApp = setup([readyRow], automaticPolicy);
  const labTree = workbenchApp.render({ initialView: 'workbench' });
  assert.equal(labTree.type, 'publish-lab', 'initialView=workbench 应渲染合并后的发布工作台');
  assert.equal(labTree.props.embedded, true, '合并后的发布工作台应以 embedded 模式渲染');
});
