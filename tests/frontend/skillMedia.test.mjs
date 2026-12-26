import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 技能返回的素材归属。
 *
 * 背景：编辑器里的「生成封面海报」让 Agent 把图片写进磁盘，再从回复 JSON
 * 的 media 数组读取。但 Agent 会自己挑目录，也可能给出三种写法的同一个文件；
 * 稿件只认「相对 outputs」的路径（后端 _media_ok 用 OUTPUTS_DIR / rel 拼，
 * 再带 outputs/ 就变成 outputs/outputs/...）。
 *
 * 这里固定三件事：能归一化的归一化、不在本篇目录的一律不收、内容 ID 缺失时全都不收。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const source = readFileSync(new URL('../../web/frontend/src/lib/skillMedia.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
runInNewContext(outputText, { exports });
const { splitSkillMedia, normalizeSkillMediaPath, CONTENT_MEDIA_EXTS } = exports;

/** 沙箱里创建的对象与测试上下文不同源，序列化一次再比较内容。 */
const split = (...args) => JSON.parse(JSON.stringify(splitSkillMedia(...args)));

test('三种写法都归一化到同一路径', () => {
  assert.equal(normalizeSkillMediaPath('outputs/x/assets/a.png'), 'x/assets/a.png');
  assert.equal(normalizeSkillMediaPath('./x/assets/a.png'), 'x/assets/a.png');
  assert.equal(normalizeSkillMediaPath('  x\\assets\\a.png  '), 'x/assets/a.png');
});

test('只收本篇目录下的产物', () => {
  const result = split(['x/assets/a.png', 'x/assets/b.png'], 'x');
  assert.deepEqual(result.media, ['x/assets/a.png', 'x/assets/b.png']);
  assert.deepEqual(result.outside, []);
});

test('带 outputs/ 前缀的磁盘路径也能收下', () => {
  const result = split(['outputs/x/assets/a.png'], 'x');
  assert.deepEqual(result.media, ['x/assets/a.png']);
});

test('别的稿的产物被忽略并回报，不会静默丢掉', () => {
  const result = split(['x/assets/a.png', 'y/assets/b.png'], 'x');
  assert.deepEqual(result.media, ['x/assets/a.png']);
  assert.deepEqual(result.outside, ['y/assets/b.png']);
});

test('前缀相近但不是本篇目录的不算命中', () => {
  // 内容 ID 是 x，x2 是另一篇；不能因为字符串开头像就认成自己的
  const result = split(['x2/assets/a.png'], 'x');
  assert.deepEqual(result.media, []);
  assert.deepEqual(result.outside, ['x2/assets/a.png']);
});

test('没有内容 ID 时什么都不收', () => {
  assert.deepEqual(split(['x/assets/a.png'], ''), { media: [], outside: [], unsupported: [] });
  assert.deepEqual(split(['x/assets/a.png'], undefined), { media: [], outside: [], unsupported: [] });
});

test('非字符串与重复项被丢弃，不至于让发布集合出现重复图', () => {
  const result = split(['x/assets/a.png', 'x/assets/a.png', 42, null], 'x');
  assert.deepEqual(result.media, ['x/assets/a.png']);
});

test('media 不是数组时按空处理', () => {
  assert.deepEqual(split('x/assets/a.png', 'x'), { media: [], outside: [], unsupported: [] });
  assert.deepEqual(split(undefined, 'x'), { media: [], outside: [], unsupported: [] });
});

// ── 扩展名白名单：与后端 ContentStore.MEDIA 对账 ─────────────────────
//
// 这条测试存在的原因：技能会把 HTML/Markdown 源文件也列进 media
// （「源文件也放 assets 里，方便改字重渲」）。前缀校验能过，但后端
// save() 的 _media_inside 会因扩展名不在白名单而整次报「无效媒体路径」。
// 前端不拦，用户就在保存时撞墙。所以清单必须跟后端一致。

test('后端 MEDIA 白名单与前端 CONTENT_MEDIA_EXTS 完全一致', () => {
  const backend = readFileSync(
    new URL('../../follvkit/content_workspace.py', import.meta.url), 'utf8');
  const match = backend.match(/^MEDIA\s*=\s*\{([^}]*)\}/m);
  assert.ok(match, '没在 content_workspace.py 里找到 MEDIA 集合定义');
  const backendExts = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
  const frontendExts = JSON.parse(JSON.stringify(CONTENT_MEDIA_EXTS)).sort();
  assert.deepEqual(frontendExts, backendExts);
});

test('HTML / Markdown 这类源文件被单独挑出来，不进 media', () => {
  const result = split(['x/assets/poster.png', 'x/assets/cards.html', 'x/assets/brief.md'], 'x');
  assert.deepEqual(result.media, ['x/assets/poster.png']);
  assert.deepEqual(result.outside, []);
  assert.deepEqual(result.unsupported, ['x/assets/cards.html', 'x/assets/brief.md']);
});

test('大写扩展名也能认出来', () => {
  const result = split(['x/assets/cards.HTML', 'x/assets/POSTER.PNG'], 'x');
  assert.deepEqual(result.media, ['x/assets/POSTER.PNG']);
  assert.deepEqual(result.unsupported, ['x/assets/cards.HTML']);
});

test('视频扩展名是允许的', () => {
  const result = split(['x/assets/a.mp4', 'x/assets/b.mov', 'x/assets/c.webm'], 'x');
  assert.deepEqual(result.media, ['x/assets/a.mp4', 'x/assets/b.mov', 'x/assets/c.webm']);
  assert.deepEqual(result.unsupported, []);
});
