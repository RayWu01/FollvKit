import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 左侧栏可见性 & 地址栏路由的回归保护。
 *
 * 背景：`Page` 联合类型有 13 个页面，但侧栏长期只列 8 个；热点雷达 / 选题库 /
 * 内容日历 / 发布中心 / 爆款拆解 藏在「工作台」下的二级导航里，而那条导航只在
 * 当前页已经是这 5 页之一时才渲染 —— 从对话页或内容页根本点不到。
 *
 * 这里做静态核对：Page 联合类型里的每一页都必须出现在侧栏 NAV 里。
 */

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

/** 从 `export type Page = 'a' | 'b' | ...` 取出所有页面 key。 */
function pageUnion() {
  const src = read('components/Sidebar.tsx');
  const m = src.match(/export type Page\s*=\s*([^;]+);/);
  assert.ok(m, 'Sidebar 里应存在 export type Page');
  const keys = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.ok(keys.length > 0, 'Page 联合类型不应为空');
  return keys;
}

/** 从 Sidebar.tsx 的 NAV 数组里取出所有可点页面（含分组内的二级入口），按出现顺序。 */
function navPages() {
  const src = read('components/Sidebar.tsx');
  const block = src.match(/const NAV[^=]*=\s*\[([\s\S]*?)\n\];/);
  assert.ok(block, 'Sidebar 里应存在 NAV 数组');
  const pages = [...block[1].matchAll(/page:\s*'([^']+)'/g)].map((x) => x[1]);
  // 有些入口不放在 NAV 数组里（例如贴着底部的「模型用量」用 navButton 直接渲染），
  // 它们同样算侧栏入口，否则会被误判成「只有深链可达」。
  const loose = [...src.matchAll(/navButton\(\{\s*page:\s*'([^']+)'/g)].map((x) => x[1]);
  return [...new Set([...pages, ...loose])];
}

/**
 * 取出分组定义：`key: '...'` 后跟 `children: [ ... ]`。
 * 用正则而不是 AST 就够了——分组结构只有一层，且这里防的是「分组把页面吃掉」。
 */
function navGroups() {
  const src = read('components/Sidebar.tsx');
  const block = src.match(/const NAV[^=]*=\s*\[([\s\S]*?)\n\];/);
  assert.ok(block, 'Sidebar 里应存在 NAV 数组');
  const groups = [];
  const re = /key:\s*'([^']+)',\s*label:\s*'([^']+)',\s*Icon:[^,]+,\s*children:\s*\[([\s\S]*?)\n\s*\],/g;
  for (const m of block[1].matchAll(re)) {
    groups.push({
      key: m[1],
      label: m[2],
      children: [...m[3].matchAll(/page:\s*'([^']+)'/g)].map((x) => x[1]),
    });
  }
  return groups;
}

/** 取出顶层 7 个一级导航标签（含单页入口与分组入口），按出现顺序。 */
function topLevelNavLabels() {
  const src = read('components/Sidebar.tsx');
  const block = src.match(/const NAV[^=]*=\s*\[([\s\S]*?)\n\];/);
  assert.ok(block, 'Sidebar 里应存在 NAV 数组');
  const labels = [];
  for (const line of block[1].split('\n')) {
    const leaf = line.match(/^\s{2}\{ page: '[^']+', Icon: [^,]+, label: '([^']+)' \},$/);
    if (leaf) { labels.push(leaf[1]); continue; }
    const group = line.match(/^\s{4}label: '([^']+)',$/);
    if (group) labels.push(group[1]);
  }
  return labels;
}

/** 从 App.tsx 的 PERSISTED_PAGES 对象里取出所有 key。 */
function persistedPages() {
  const src = read('App.tsx');
  const block = src.match(/const PERSISTED_PAGES[^=]*=\s*\{([\s\S]*?)\};/);
  assert.ok(block, 'App.tsx 里应存在 PERSISTED_PAGES');
  // key 可能是标识符（ideas）也可能是带连字符的引号字符串（'ideas-lab'）
  return [...block[1].matchAll(/^\s*'?([a-zA-Z][\w-]*)'?\s*:\s*true/gm)].map((x) => x[1]);
}

test('每一页都出现在左侧栏，没有「只有深链可达」的页面', () => {
  const all = pageUnion();
  const nav = navPages();

  const missing = all.filter((p) => !nav.includes(p));
  assert.deepEqual(missing, [], `这些页面在侧栏里没有入口：${missing.join(', ')}`);

  const unknown = nav.filter((p) => !all.includes(p));
  assert.deepEqual(unknown, [], `NAV 里有 Page 类型不存在的页面（拼写错误？）：${unknown.join(', ')}`);

  assert.equal(nav.length, all.length, 'NAV 条数应与 Page 联合类型一致');
  assert.equal(new Set(nav).size, nav.length, 'NAV 里不应有重复页面');
});

test('侧栏顺序：工作台固定在第一位，主链路按 发现→选题→创作→发布→复盘 排列', () => {
  const nav = navPages();
  const at = (page) => nav.indexOf(page);

  for (const page of ['dashboard', 'trends', 'watchlist', 'breakdown', 'ideas', 'series', 'outputs', 'publish', 'calendar', 'review', 'chat', 'usage']) {
    assert.ok(at(page) >= 0, `侧栏缺少 ${page}`);
  }
  assert.equal(at('dashboard'), 0, '工作台应是侧栏最上方的一级入口');
  assert.equal(nav.filter((page) => page === 'dashboard').length, 1, '工作台只保留一个入口');
  assert.ok(at('trends') < at('ideas'), '发现应排在选题之前');
  assert.ok(at('breakdown') < at('outputs'), '爆款拆解应排在创作之前');
  assert.ok(at('ideas') < at('outputs'), '选题库应排在创作之前（先选题后制作）');
  assert.ok(at('outputs') < at('publish'), '创作应排在发布之前');
  assert.ok(at('publish') < at('review'), '发布应排在复盘之前');
  assert.ok(at('review') < at('chat'), '复盘应排在「其他 / 对话」之前');
});

test('RI-033：一级导航收拢为 7 项，模型用量收进「其他」，复盘为单入口', () => {
  assert.deepEqual(topLevelNavLabels(), ['工作台', '发现', '选题', '创作', '发布', '复盘', '其他']);
  assert.deepEqual(navGroups().map(({ label, children }) => [label, children]), [
    ['发现', ['trends', 'watchlist', 'breakdown']],
    ['选题', ['ideas', 'series']],
    ['发布', ['publish', 'calendar']],
    ['其他', ['chat', 'skills', 'accounts', 'profile', 'usage']],
  ]);
  assert.ok(navPages().includes('outputs'));
  assert.ok(navPages().includes('review'));
  assert.ok(navPages().includes('usage'));
});

test('RI-024 / RI-027 / RI-033：移除占位页与重复实验入口，复盘收拢为单页 Tab，旧深链全部兜底重定向', () => {
  const retiredPages = [
    'audienceQuestions',
    'nicheTrends',
    'templates',
    'media',
    'studioLab',
    'publishLab',
    'analytics',
    'postReview',
    'reviewNotes',
  ];
  for (const retired of retiredPages) {
    assert.ok(!pageUnion().includes(retired), `Page 联合类型不应保留 ${retired}`);
    assert.ok(!navPages().includes(retired), `侧栏不应保留 ${retired} 入口`);
    assert.ok(!persistedPages().includes(retired), `持久化白名单不应保留 ${retired}`);
  }

  assert.equal(
    existsSync(new URL('../../web/frontend/src/components/WorkflowPreview.tsx', import.meta.url)),
    false,
    'WorkflowPreview.tsx 占位组件应已移除',
  );

  const app = read('App.tsx');
  assert.doesNotMatch(app, /WorkflowPreview/, 'App 不应再引用 WorkflowPreview');
  for (const retired of retiredPages) {
    assert.doesNotMatch(app, new RegExp(`case '${retired}':`), `App 路由不应保留 ${retired} 分支`);
  }

  const shared = read('components/breakdownStudioShared.tsx');
  assert.doesNotMatch(shared, /audience_questions/, '爆款拆解转存目标下拉不应再出现 audience_questions');
  assert.doesNotMatch(shared, /templates:/, '爆款拆解转存目标下拉不应再出现已移除的 templates');

  const reviewPage = read('components/ReviewPage.tsx');
  for (const label of ['数据总览', '作品复盘', '复盘笔记', '建设中']) {
    assert.ok(reviewPage.includes(label), `ReviewPage 应包含「${label}」`);
  }

  const redirectCases = [
    ['#/audienceQuestions', { page: 'dashboard', rest: '' }],
    ['#/audienceQuestions/detail', { page: 'dashboard', rest: '' }],
    ['#/audience-questions', { page: 'dashboard', rest: '' }],
    ['#/audience_questions', { page: 'dashboard', rest: '' }],
    ['#/nicheTrends', { page: 'trends', rest: '' }],
    ['#/niche-trends/ai', { page: 'trends', rest: '' }],
    ['#/templates', { page: 'outputs', rest: '' }],
    ['#/templates/card', { page: 'outputs', rest: '' }],
    ['#/media', { page: 'outputs', rest: '' }],
    ['#/studioLab', { page: 'outputs', rest: '' }],
    ['#/studioLab/proj-1/variants/v1', { page: 'outputs', rest: '' }],
    ['#/studio-lab', { page: 'outputs', rest: '' }],
    ['#/publishLab', { page: 'publish', rest: 'workbench' }],
    ['#/publish-lab', { page: 'publish', rest: 'workbench' }],
    ['#/analytics', { page: 'review', rest: 'analytics' }],
    ['#/postReview', { page: 'review', rest: 'postReview' }],
    ['#/post-review', { page: 'review', rest: 'postReview' }],
    ['#/reviewNotes', { page: 'review', rest: 'reviewNotes' }],
    ['#/review-notes', { page: 'review', rest: 'reviewNotes' }],
  ];
  for (const [legacyHash, expected] of redirectCases) {
    assert.equal(isLegacyPageHash(legacyHash), true, `${legacyHash} 应识别为旧深链`);
    assert.deepEqual(shape(parsePageRoute(legacyHash)), expected, `${legacyHash} 应兜底重定向到 ${expected.page}`);
  }
  assert.equal(legacyPageTarget('audienceQuestions'), 'dashboard');
  assert.equal(legacyPageTarget('nicheTrends'), 'trends');
  assert.equal(legacyPageTarget('templates'), 'outputs');
  assert.equal(legacyPageTarget('media'), 'outputs');
  assert.equal(legacyPageTarget('studioLab'), 'outputs');
  assert.equal(legacyPageTarget('publishLab'), 'publish');
  assert.equal(legacyPageTarget('analytics'), 'review');
  assert.equal(legacyPageTarget('postReview'), 'review');
  assert.equal(legacyPageTarget('reviewNotes'), 'review');

  assert.deepEqual(shape(parseLegacySubroute('#/media')), { kind: 'media', rest: '' });
  assert.deepEqual(shape(parseLegacySubroute('#/studioLab/p1/variants/v2')), {
    kind: 'studioLab', rest: 'p1/variants/v2',
  });
  assert.equal(parseLegacySubroute('#/outputs/foo'), null);
});

test('分组默认展开，可点入口不会因为折叠而消失', () => {
  const src = read('components/Sidebar.tsx');
  // 未记过选择时必须默认展开：`?? true`
  assert.match(src, /groupsOpen\[group\.key\] \?\? true/,
    '分组必须默认展开，否则刷新后二级入口会藏起来（正是之前 SubNav 的老问题）');
  // 分组行本身不能吞掉当前页高亮：真实页面只由二级入口点亮
  assert.match(src, /aria-current=\{currentPage === leaf\.page \? 'page' : undefined\}/,
    '页面高亮应由二级入口承担，分组行只是展开器');
});

test('侧栏不再依赖二级导航条：App 里不再渲染 SubNav', () => {
  const src = read('App.tsx');
  assert.doesNotMatch(src, /<SubNav\b/, 'App 不应再渲染 SubNav；入口已在侧栏');
});

test('可持久化白名单覆盖 Page 联合类型的每一页', () => {
  const all = pageUnion();
  const persisted = persistedPages();

  const missing = all.filter((p) => !persisted.includes(p));
  assert.deepEqual(missing, [], `这些页面没有加入持久化白名单，刷新会掉回工作台：${missing.join(', ')}`);
  assert.equal(persisted.length, all.length, '白名单条数应与 Page 联合类型一致');
});

// ---- 地址栏解析 ----

function loadPageRoute() {
  const source = read('lib/pageRoute.ts');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports });
  return exports;
}

const { parsePageRoute, parseLegacySubroute, pageHref, isLegacyPageHash, legacyPageTarget } = loadPageRoute();
/** vm 里造出来的对象原型不同，deepEqual 会误判；比较 JSON 形状即可。 */
const shape = (value) => JSON.parse(JSON.stringify(value));

test('页面写进地址栏，且能原样解析回来', () => {
  for (const page of pageUnion()) {
    assert.equal(pageHref(page), `#/${page}`);
    assert.deepEqual(shape(parsePageRoute(pageHref(page))), { page, rest: '' });
  }
});

test('产物深链解析出页面与相对路径', () => {
  assert.deepEqual(shape(parsePageRoute('#/outputs/2026-12-07-测试')), {
    page: 'outputs', rest: '2026-12-07-测试',
  });
  assert.deepEqual(shape(parsePageRoute('#/outputs/a/b/c.md')), { page: 'outputs', rest: 'a/b/c.md' });
  // linkifyOutputs 生成的是逐段 encodeURIComponent 的链接
  assert.deepEqual(shape(parsePageRoute('#/outputs/%E7%A4%BA%E4%BE%8B/%E6%8A%A5%E5%91%8A.md')), {
    page: 'outputs', rest: '示例/报告.md',
  });
});

test('非页面 hash 一律不接管', () => {
  for (const hash of ['', '#', '#/', '#/outputs', '#top', '#%E4%B8%AD', '#/123']) {
    const parsed = parsePageRoute(hash);
    if (hash === '#/outputs') {
      assert.deepEqual(shape(parsed), { page: 'outputs', rest: '' }, '`#/outputs` 是内容页本身');
      continue;
    }
    assert.equal(parsed, null, `${hash} 不应被当成页面链接`);
  }
});

test('畸形的百分号编码不会抛错', () => {
  assert.deepEqual(shape(parsePageRoute('#/outputs/%E0%A4%A')), { page: 'outputs', rest: '%E0%A4%A' });
});

test('路径末尾的斜杠在解析时被收敛，不会制造两个不同 URL 的同一页', () => {
  assert.deepEqual(shape(parsePageRoute('#/outputs/a/b/')), { page: 'outputs', rest: 'a/b' });
});

test('内容编辑器把「去发布」交给上层，而不是只弹一句提示', () => {
  const workspace = read('components/ContentWorkspace.tsx');
  assert.match(workspace, /onOpenPublish\?: \(\) => void/, 'ContentWorkspace 应声明 onOpenPublish');
  assert.match(workspace, /<StoryBoardStudioPage[\s\S]*?onOpenPublish=\{onOpenPublish\}/,
    '应把 onOpenPublish 传给编辑器，否则「去发布」只会提示、不跳转');

  const app = read('App.tsx');
  assert.match(app, /<ContentWorkspace[\s\S]*?onOpenPublish=\{\(\) => setCurrentPage\('publish'\)\}/,
    'App 应把「去发布」接到发布中心');
});

test('切页时先过页面守卫，被拦下就不改地址栏', () => {
  const src = read('App.tsx');
  const fn = src.match(/const setCurrentPage = useCallback\(\(page: Page\) => \{([\s\S]*?)\n  \}, \[/);
  assert.ok(fn, '应存在 setCurrentPage');
  assert.match(fn[1], /follvkit-before-page-change/, '切页前应派发页面守卫事件');
  assert.ok(
    fn[1].indexOf('follvkit-before-page-change') < fn[1].indexOf('writeHash(page)'),
    '守卫必须发生在写地址栏之前，否则未保存稿件会把 URL 改脏',
  );
});
