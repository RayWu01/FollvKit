import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * 编辑页刷新的恢复锚点。
 *
 * 背景：点开一篇内容→新编辑器打开→播放刷新→退回内容列表。
 * 原因：新编辑器「当前打开哪个文件」只存在 React state 里，刷新即丢；
 * 而恢复逻辑认的是旧编辑器的 sessionStorage 键，新编辑器从不写它。
 *
 * 修法：打开时把 {contentId, specId} 写进 sessionStorage，挂载时先读回。
 * 这里做静态核对，防止以后被重构掉。
 */

const source = readFileSync(
  new URL('../../web/frontend/src/components/ContentWorkspace.tsx', import.meta.url), 'utf8');

test('新编辑器有独立的恢复锚点键', () => {
  assert.match(source, /const STUDIO_TARGET_KEY = 'follvkit-studio-target'/,
    '应存在 STUDIO_TARGET_KEY 常量');
  assert.match(source, /function rememberStudioTarget/,
    '应有统一的写入/清除函数');
});

test('studioTarget 初始化时从 sessionStorage 读回，而不是永远 null', () => {
  // 关键：useState 的初始值必须读存储，否则刷新后必然回到列表
  const match = source.match(/useState<\{ contentId: string; specId: string \} \| null>\(\(\) => \{([\s\S]*?)\n  \}\);/);
  assert.ok(match, 'studioTarget 的 useState 应使用惰性初始化函数');
  assert.match(match[1], /sessionStorage\.getItem\(STUDIO_TARGET_KEY\)/,
    '初始化函数应读取恢复锚点');
  assert.match(match[1], /JSON\.parse/, '应能解析存下来的 JSON');
});

test('写入与清除走同一处，避免有人只改一边', () => {
  // setStudioTarget 应包装 setState 并同步写存储
  assert.match(source, /const setStudioTarget = useCallback\(/,
    'setStudioTarget 应是包装过的 setter');
  assert.match(source, /rememberStudioTarget\(next\)/,
    'setter 应同步写 sessionStorage');
  // 返回列表时会传 null，从而清除锚点
  assert.match(source, /setStudioTarget\(null\)/,
    '返回列表应清除锚点，否则刷新会又跳进编辑器');
});

test('旧编辑器的恢复逻辑只对旧编辑器生效', () => {
  // 新增的如果忘了加 legacyEditor 判断，会在新编辑器里误恢复上一篇旧稿
  const match = source.match(/const active = sessionStorage\.getItem\('follvkit-content-active'\);([\s\S]{0,320}?)\{\s*\n\s*fetchContent\(active\)/);
  assert.ok(match, '应能找到旧编辑器的恢复分支');
  assert.match(match[1], /legacyEditor/,
    '旧恢复分支必须限定 legacyEditor，否则新编辑器会串到旧稿');
});

test('存储不可用时不影响打开稿件', () => {
  // 隐私模式下 sessionStorage 可能抛错，不能让编辑器打不开
  const match = source.match(/function rememberStudioTarget\([\s\S]*?\n\}/);
  assert.ok(match);
  assert.match(match[0], /try\s*\{/, '写存储要包 try');
  assert.match(match[0], /catch/, '出错要吞掉，只失去恢复能力');
});
