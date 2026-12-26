import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 媒体库的筛选与统计。
 *
 * 重点是「未被选用」这个判断：它是清理素材的依据，算错会让人删掉还在用的图，
 * 或者永远看不到该清的垃圾。所以这里把边界情况都固定下来。
 *
 * mediaLibrary.ts 只用 `import type` 引入类型，编译后没有 require，
 * 因此可以直接在沙箱里跑，不需要任何模块桩。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const source = readFileSync(new URL('../../web/frontend/src/lib/mediaLibrary.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
runInNewContext(outputText, { exports });
const {
  EMPTY_MEDIA_FILTERS, matchesMediaFilters, summarizeUsage, sortForUsage, aspectOptionsOf,
} = exports;

/** 沙箱对象与测试上下文不同源，deepEqual 会因原型不同判不等，序列化后比较内容。 */
const plain = (value) => JSON.parse(JSON.stringify(value));

function media(overrides = {}) {
  return {
    name: 'upload-20261207-1.jpg',
    path: 'content/assets/upload-20261207-1.jpg',
    kind: 'image',
    source: 'user',
    width: 1080,
    height: 1440,
    aspect: '3:4',
    inContent: true,
    isCover: true,
    role: 'cover',
    size: 1024,
    mtime: 1,
    ...overrides,
  };
}

test('空筛选保留所有素材', () => {
  assert.equal(matchesMediaFilters(media(), EMPTY_MEDIA_FILTERS), true);
});

test('按类型、来源、画幅分别过滤', () => {
  const filters = { ...EMPTY_MEDIA_FILTERS };
  assert.equal(matchesMediaFilters(media(), { ...filters, kind: 'video' }), false);
  assert.equal(matchesMediaFilters(media({ kind: 'video' }), { ...filters, kind: 'video' }), true);

  assert.equal(matchesMediaFilters(media(), { ...filters, source: 'skills' }), false);
  assert.equal(matchesMediaFilters(media({ source: 'skills' }), { ...filters, source: 'skills' }), true);

  assert.equal(matchesMediaFilters(media(), { ...filters, aspect: '16:9' }), false);
  assert.equal(matchesMediaFilters(media(), { ...filters, aspect: '3:4' }), true);
});

test('使用情况：未被选用只留 inContent=false', () => {
  const filters = { ...EMPTY_MEDIA_FILTERS };
  assert.equal(matchesMediaFilters(media({ inContent: true }), { ...filters, usage: 'unused' }), false);
  assert.equal(matchesMediaFilters(media({ inContent: false }), { ...filters, usage: 'unused' }), true);
  assert.equal(matchesMediaFilters(media({ inContent: true }), { ...filters, usage: 'used' }), true);
  assert.equal(matchesMediaFilters(media({ inContent: false }), { ...filters, usage: 'used' }), false);
});

test('关键词命中文件名（忽略大小写与首尾空格）', () => {
  const item = media({ name: 'Cover-Final.JPG' });
  assert.equal(matchesMediaFilters(item, { ...EMPTY_MEDIA_FILTERS, query: 'cover' }), true);
  assert.equal(matchesMediaFilters(item, { ...EMPTY_MEDIA_FILTERS, query: '  FINAL  ' }), true);
  assert.equal(matchesMediaFilters(item, { ...EMPTY_MEDIA_FILTERS, query: '不存在的词' }), false);
});

test('关键词命中所属内容标题时整组保留', () => {
  // 搜「英语闯关」时，这篇内容里名字不含该词的内页图也要出现
  const item = media({ name: '02_内页.jpg' });
  assert.equal(matchesMediaFilters(item, { ...EMPTY_MEDIA_FILTERS, query: '英语闯关' }), false);
  assert.equal(matchesMediaFilters(item, { ...EMPTY_MEDIA_FILTERS, query: '英语闯关' }, true), true);
});

test('多个条件同时生效（AND）', () => {
  const filters = { ...EMPTY_MEDIA_FILTERS, source: 'user', usage: 'unused', kind: 'image' };
  assert.equal(matchesMediaFilters(media({ source: 'user', inContent: false, kind: 'image' }), filters), true);
  // 只差一个条件就不通过
  assert.equal(matchesMediaFilters(media({ source: 'skills', inContent: false, kind: 'image' }), filters), false);
  assert.equal(matchesMediaFilters(media({ source: 'user', inContent: true, kind: 'image' }), filters), false);
  assert.equal(matchesMediaFilters(media({ source: 'user', inContent: false, kind: 'video' }), filters), false);
});

test('统计只累加未被引用的素材，体积按 size 求和', () => {
  const result = summarizeUsage([
    media({ inContent: true, size: 999 }),
    media({ inContent: false, size: 100 }),
    media({ inContent: false, size: 250 }),
  ]);
  assert.deepEqual(plain(result), { total: 3, unused: 2, unusedBytes: 350 });
});

test('size 缺失或为 0 不影响计数', () => {
  const result = summarizeUsage([
    media({ inContent: false, size: 0 }),
    media({ inContent: false, size: undefined }),
  ]);
  assert.deepEqual(plain(result), { total: 2, unused: 2, unusedBytes: 0 });
});

test('空列表统计为 0', () => {
  assert.deepEqual(plain(summarizeUsage([])), { total: 0, unused: 0, unusedBytes: 0 });
});

test('清理视角按体积从大到小，且不改原数组', () => {
  const items = [media({ name: 'a', size: 10 }), media({ name: 'b', size: 300 }), media({ name: 'c', size: 50 })];
  const sorted = sortForUsage(items, 'unused');
  assert.deepEqual(plain(sorted.map((i) => i.name)), ['b', 'c', 'a']);
  assert.deepEqual(items.map((i) => i.name), ['a', 'b', 'c'], '原数组不应被就地排序');
});

test('非清理视角保持传入顺序（后端已排好）', () => {
  const items = [media({ name: 'a', size: 10 }), media({ name: 'b', size: 300 })];
  assert.deepEqual(plain(sortForUsage(items, 'all').map((i) => i.name)), ['a', 'b']);
  assert.deepEqual(plain(sortForUsage(items, 'used').map((i) => i.name)), ['a', 'b']);
});

test('画幅选项去重、按宽高比从宽到窄，并忽略未知画幅', () => {
  const options = aspectOptionsOf([
    media({ aspect: '3:4' }),
    media({ aspect: '16:9' }),
    media({ aspect: '3:4' }),
    media({ aspect: '9:16' }),
    media({ aspect: null }),
  ]);
  assert.deepEqual(plain(options), ['16:9', '3:4', '9:16']);
});

test('画幅选项在数据为空时返回空数组', () => {
  assert.deepEqual(plain(aspectOptionsOf([])), []);
});
