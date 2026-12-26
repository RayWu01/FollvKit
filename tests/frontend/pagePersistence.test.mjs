import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * 刷新后回到工作台的回归保护。
 *
 * 背景：App.tsx 用一份白名单校验 localStorage 里的 `follvkit_page`，不在名单里就回退
 * 到 dashboard。媒体库曾经漏在名单外，于是「刷新 → 回工作台」。
 *
 * 这里做静态核对：Sidebar 的 Page 联合类型有多少页，App 的持久化白名单就必须有多少页，
 * 且逐一对得上。比编译期的 Record<Page, true> 多一层保险——如果有人把白名单改回数组，
 * 编译期就抓不到了，这个测试仍然会失败。
 */

const read = (rel) => readFileSync(new URL(`../../web/frontend/src/${rel}`, import.meta.url), 'utf8');

/** 从 Sidebar.tsx 的 `export type Page = 'a' | 'b' | ...` 里取出所有页面 key。 */
function pageUnion() {
  const src = read('components/Sidebar.tsx');
  const m = src.match(/export type Page\s*=\s*([^;]+);/);
  assert.ok(m, 'Sidebar 里应存在 export type Page');
  const keys = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.ok(keys.length > 0, 'Page 联合类型不应为空');
  return keys;
}

/** 从 App.tsx 的 PERSISTED_PAGES 对象里取出所有 key。 */
function persistedPages() {
  const src = read('App.tsx');
  const block = src.match(/const PERSISTED_PAGES[^=]*=\s*\{([\s\S]*?)\};/);
  assert.ok(block, 'App.tsx 里应存在 PERSISTED_PAGES');
  // key 可能是标识符（ideas）也可能是带连字符的引号字符串（'ideas-lab'）
  return [...block[1].matchAll(/^\s*'?([a-zA-Z][\w-]*)'?\s*:\s*true/gm)].map((x) => x[1]);
}

test('每个可导航页面都能在刷新后保持', () => {
  const all = pageUnion();
  const persisted = persistedPages();

  const missing = all.filter((p) => !persisted.includes(p));
  assert.deepEqual(missing, [], `这些页面没有加入持久化白名单，刷新会掉回工作台：${missing.join(', ')}`);

  const extra = persisted.filter((p) => !all.includes(p));
  assert.deepEqual(extra, [], `白名单里有 Page 类型不存在的页面（拼写错误？）：${extra.join(', ')}`);

  assert.equal(persisted.length, all.length, '白名单条数应与 Page 联合类型一致');
});

test('白名单用 Record<Page, true> 约束，新增页面漏写会编译报错', () => {
  const src = read('App.tsx');
  assert.match(
    src,
    /const PERSISTED_PAGES:\s*Record<Page,\s*true>/,
    'PERSISTED_PAGES 应保持 Record<Page, true> 类型，换成数组会让漏写变成静默 bug',
  );
});

test('loadSavedPage 只接受白名单内的值，其余回退工作台', () => {
  const src = read('App.tsx');
  const fn = src.match(/function loadSavedPage\(\): Page \{([\s\S]*?)\n\}/);
  assert.ok(fn, '应存在 loadSavedPage');
  assert.match(fn[1], /ALL_PAGES[^\n]*includes/, '应校验保存值是否在白名单内');
  assert.match(fn[1], /return 'dashboard'/, '非法值应回退到工作台');
});
