import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 多账号 / 栏目规划的前端回归：
 * 1) 范围持久化、失效回退、摘要口径等纯函数；
 * 2) 新页面/新组件的版式与交互静态核对（避免把规范写进注释却忘在代码里）；
 * 3) 选题库的栏目筛选、批量归类与过期响应保护。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');
const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');

function loadPlanningModule() {
  const source = read('lib/planning.ts')
    // 纯函数不需要真实请求；把 import 换成桩，避免 node 去解析 ./api。
    .replace(/import \{ request \} from '\.\/api';/, 'const request = () => { throw new Error("unused"); };');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports });
  return exports;
}

const planning = loadPlanningModule();
const plain = (value) => JSON.parse(JSON.stringify(value));

const overview = {
  projects: [
    { id: 'p_a', name: 'A 科技', accounts: [
      { id: 'pa_jia', platform: '小红书', display_name: '小 R', project_id: 'p_a' },
      { id: 'pa_yi', platform: '抖音', display_name: '小 R 的抖音', project_id: 'p_a' },
    ] },
    { id: 'p_c', name: 'C 摄影', accounts: [] },
  ],
  accounts: [
    { id: 'pa_jia', platform: '小红书', display_name: '小 R', project_id: 'p_a' },
    { id: 'pa_yi', platform: '抖音', display_name: '小 R 的抖音', project_id: 'p_a' },
  ],
};

test('范围持久化：损坏或旧格式退回全部，合法值原样恢复', () => {
  assert.deepEqual(plain(planning.parseStoredScope(null)), { kind: 'all', id: null, label: '全部' });
  assert.deepEqual(plain(planning.parseStoredScope('{坏')), { kind: 'all', id: null, label: '全部' });
  assert.deepEqual(plain(planning.parseStoredScope('{"kind":"project"}')), { kind: 'all', id: null, label: '全部' });
  const scope = { kind: 'account', id: 'pa_jia', label: '小红书 · 小 R' };
  assert.deepEqual(plain(planning.parseStoredScope(planning.formatStoredScope(scope))), scope);
});

test('范围失效能被识别：项目/账号删除后必须回全部；数据未到时不误判', () => {
  assert.equal(planning.scopeExists({ kind: 'all', id: null }, overview), true);
  assert.equal(planning.scopeExists({ kind: 'project', id: 'p_a' }, overview), true);
  assert.equal(planning.scopeExists({ kind: 'project', id: 'p_deleted' }, overview), false);
  assert.equal(planning.scopeExists({ kind: 'account', id: 'pa_jia' }, overview), true);
  assert.equal(planning.scopeExists({ kind: 'account', id: 'pa_deleted' }, overview), false);
  assert.equal(planning.scopeExists({ kind: 'account', id: 'pa_deleted' }, null), true);
});

test('范围标签：账号显示平台 · 昵称，不用平台名代替身份', () => {
  assert.equal(planning.scopeLabel({ kind: 'all', id: null }, overview), '全部');
  assert.equal(planning.scopeLabel({ kind: 'project', id: 'p_a' }, overview), 'A 科技');
  assert.equal(planning.scopeLabel({ kind: 'account', id: 'pa_jia' }, overview), '小红书 · 小 R');
  assert.equal(planning.scopeLabel({ kind: 'account', id: 'pa_yi' }, overview), '抖音 · 小 R 的抖音');
  // 同一平台、同一昵称也能靠 id 分开
  const cloned = {
    ...overview,
    accounts: [
      ...overview.accounts,
      { id: 'pa_bing', platform: '小红书', display_name: '小 R', project_id: 'p_b' },
    ],
  };
  assert.equal(planning.scopeLabel({ kind: 'account', id: 'pa_bing' }, cloned), '小红书 · 小 R');
});

test('频率文案与摘要口径：暂停/归档不计入，缺口只统计运营中栏目', () => {
  assert.equal(planning.formatFrequency({ times: 2, weeks: 1 }), '每周 2 次');
  assert.equal(planning.formatFrequency({ times: 1, weeks: 1 }), '每周 1 次');
  assert.equal(planning.formatFrequency({ times: 1, weeks: 2 }), '每 2 周 1 次');
  const items = [
    { status: 'active', available: 2, gap: 3 },
    { status: 'active', available: 1, gap: 0 },
    { status: 'paused', available: 9, gap: 9 },
    { status: 'archived', available: 9, gap: 9 },
  ];
  assert.deepEqual(plain(planning.summarizeSeries(items)), { seriesActive: 2, available: 3, shortage: 1 });
});

// ---------------------------------------------------------------------------
// 静态核对
// ---------------------------------------------------------------------------

test('栏目规划页沿用统一版式骨架，且只允许一个主按钮', () => {
  const src = read('components/SeriesPage.tsx');
  assert.match(src, /page-scroll page-canvas/, '页面根必须是 page-scroll page-canvas');
  assert.match(src, /class(?:Name)?=\{[^}]*'page-head'/, '必须使用 .page-head');
  assert.match(src, /'page-title'/, '必须使用 .page-title');
  assert.match(src, /'page-subtitle'/, '必须使用 .page-subtitle');
  assert.match(src, /'page-head-actions'/, '必须使用 .page-head-actions');

  const header = src.match(/<header className=\{cx\('page-head'\)\}>[\s\S]*?<\/header>/);
  assert.ok(header, '页头结构应可识别');
  const primaries = (header[0].match(/variant="primary"/g) ?? []).length;
  assert.equal(primaries, 1, '页头最多一个 primary 主操作');

  const css = read('components/SeriesPage.module.css');
  for (const breakpoint of [1240, 900, 640]) {
    assert.match(css, new RegExp(`@media \\(max-width: ${breakpoint}px\\)`), `缺少 ${breakpoint} 断点适配`);
  }
  assert.doesNotMatch(css.replace(/@media[^{]*\{/g, '{'), /max-width:\s*(1100|1120|1160|1180|1320|1400)px/,
    '不得把页面宽度写死');
});

test('状态不只靠颜色：列表行有文字状态，缺口有数字提示', () => {
  const src = read('components/SeriesPage.tsx');
  assert.match(src, /statusLabel\(series\.status\)/, '状态必须有文字');
  assert.match(src, /差 \{series\.gap\}/, '缺口要有文字/数字提示');
  assert.match(src, /只统计当前范围运营中的栏目/, '摘要口径要有说明');
});

test('范围筛选器：三级选择、快捷入口、键盘与焦点归还，不再输出全局禁用噪音', () => {
  const src = read('components/ScopeSwitcher.tsx');
  assert.match(src, /icon|IconChevron/, '应有可识别图标');
  assert.match(src, /\{ kind: 'all'/, '提供「全部」');
  assert.match(src, /kind: 'project'/, '提供项目级选择');
  assert.match(src, /kind: 'account'/, '提供账号级选择');
  assert.doesNotMatch(src, /此页未按项目筛选/, '下沉到生效页后不应保留未支持页禁用噪音');
  for (const action of ['添加账号', '新建项目', '管理归属']) {
    assert.ok(src.includes(action), `切换器底部缺少「${action}」`);
  }
  assert.match(src, /e\.key === 'Escape'/, 'Esc 关闭浮层');
  assert.match(src, /pointerdown/, '点击外部关闭浮层');
  assert.match(src, /triggerRef\.current\?\.focus\(\)/, '关闭后焦点归还');
  assert.match(src, /project\.accounts\.length === 0/, '零账号项目也要能选');

  const css = read('components/ScopeSwitcher.module.css');
  assert.match(css, /@media \(max-width: 900px\)/, '缺少 900 断点适配');
  assert.match(css, /@media \(max-width: 640px\)/, '缺少 640 断点适配');
});

test('选题库接入范围与栏目：筛选、批量归类、过期响应保护', () => {
  const src = read('components/IdeasPage.tsx');
  assert.match(src, /fetchIdeas\(scope\)/, '选题必须按当前范围读取');
  assert.match(src, /loadSeq\.current/, '范围切换后要丢弃旧响应');
  assert.match(src, /seriesFilter/, '要有栏目筛选');
  assert.match(src, /批量归类/, '要有批量归类入口');
  assert.match(src, /未归类/, '要有未归类筛选项');
  assert.match(src, /项目共享 · 保存后影响/, '在共享栏目新建题要提示影响范围');
  assert.match(src, /全部视图新建选题前/, '全部视图新建必须先选项目');
});

test('账号页把「经营账号」与平台登录明确分开', () => {
  const src = read('components/AccountsPage.tsx');
  assert.match(src, /经营账号/);
  assert.match(src, /和下面的平台登录态相互独立/);
  assert.match(src, /account\.platform/, '必须显示平台');
  assert.match(src, /account\.display_name/, '必须显示昵称，不能用平台名代替身份');
  assert.match(src, /管理归属/);
  assert.match(src, /AddAccountDialog/);
  assert.match(src, /MoveAccountDialog/);
});

test('栏目详情：概览/储备/设置三块，停止与归档有可执行入口', () => {
  const src = read('components/SeriesPage.tsx');
  for (const tab of ['概览', '选题储备', '栏目设置']) assert.ok(src.includes(tab), `缺少 ${tab}`);
  assert.match(src, /复制配置/, '归档确认要说明保留原题');
  assert.match(src, /AI 补题/);
  assert.match(src, /确认前不会写入任何数据/);
  assert.match(src, /expected_revision/, '编辑与移动必须带版本');
  assert.match(src, /onDirtyChange/, '未保存变更要能被范围切换保护');
});

test('RI-025：侧栏移除全局范围切换器，下沉到选题库/栏目规划/账号 3 个生效页', () => {
  const sidebar = read('components/Sidebar.tsx');
  assert.doesNotMatch(sidebar, /scopeSlot|ScopeSwitcher/, '侧栏不应再渲染范围切换器');

  const app = read('App.tsx');
  assert.match(app, /<ScopeSwitcher/);
  assert.doesNotMatch(app, /scopeSupported|scopeSlot=/, 'App 不再把范围切换器挂进侧栏');
  assert.match(app, /<SeriesPage[\s\S]*?scopeControl=\{scopeControl\}/, '栏目规划页应接收页内范围筛选器');
  assert.match(app, /<IdeasPage[\s\S]*?scopeControl=\{scopeControl\}/, '选题库页应接收页内范围筛选器');
  assert.match(app, /<AccountsPage[\s\S]*?scopeControl=\{scopeControl\}/, '账号页应接收页内范围筛选器');
  assert.match(app, /parseStoredScope/);
  assert.match(app, /scopeExists\(previous, data\)/, '加载后必须校验持久化范围');
  assert.ok(app.includes('上次选择的范围已不存在'), '失效后要提示');
  assert.match(app, /放弃并切换/, '未保存表单切换范围要确认');

  for (const file of ['components/IdeasPage.tsx', 'components/SeriesPage.tsx', 'components/AccountsPage.tsx']) {
    const pageSrc = read(file);
    assert.match(pageSrc, /\{scopeControl\}/, `${file} 应在页内渲染范围筛选器`);
  }
});

test('RI-033 / RI-031：侧栏「策划」改名「选题」，选题库「做内容」直接建稿不跳对话', () => {
  const sidebar = read('components/Sidebar.tsx');
  assert.match(sidebar, /key: 'plan',\s*\n\s*label: '选题'/);
  assert.doesNotMatch(sidebar, /label: '策划'/);

  const ideas = read('components/IdeasPage.tsx');
  assert.doesNotMatch(ideas, /开新对话|开一个新对话/, '选题库「做内容」文案不应再引导开新对话');
  assert.match(ideas, /source: it\.source \|\| '选题库'/, '选题库「做内容」应把来源与上下文带入内容页');
});
