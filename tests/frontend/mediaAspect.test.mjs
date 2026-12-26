import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 画幅提醒的判定规则。
 *
 * 背景：不同平台要不同画幅（小红书 3:4、抖音 9:16、B站 16:9），封面只有一张。
 * 不匹配时给行内提醒、可忽略、不阻断发布。这里固定判定规则，避免以后
 * 加平台或改 spec 时又出现「该提醒的不提醒 / 不该提醒的乱提醒」。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const source = readFileSync(new URL('../../web/frontend/src/lib/mediaAspect.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
runInNewContext(outputText, { exports });
const { coverAspectWarnings: rawWarn } = exports;

// 沙箱里创建的数组/对象与测试上下文不同源，deepEqual 会因为原型不同而判不等；
// 序列化一次还原成普通对象，断言只关心内容。
const coverAspectWarnings = (...args) => JSON.parse(JSON.stringify(rawWarn(...args)));

/** 一个假的平台表：足够覆盖判定分支 */
const TABLE = {
  xiaohongshu: { label: '小红书', aspect: '3:4' },
  douyin: { label: '抖音', aspect: '9:16' },
  bilibili: { label: 'B站', aspect: '16:9' },
  zhihu: { label: '知乎', aspect: '16:9' },
  noaspect: { label: '无画幅要求', aspect: undefined },
};
const lookup = (key) => TABLE[key] ?? { label: key, aspect: undefined };

test('画幅一致的平台不提醒', () => {
  assert.deepEqual(coverAspectWarnings(['xiaohongshu'], '3:4', lookup), []);
});

test('只列出不匹配的平台，匹配的不出现', () => {
  const warnings = coverAspectWarnings(['xiaohongshu', 'douyin', 'bilibili'], '16:9', lookup);
  assert.deepEqual(warnings, [
    { key: 'xiaohongshu', label: '小红书', need: '3:4' },
    { key: 'douyin', label: '抖音', need: '9:16' },
  ]);
});

test('没有画幅要求的平台不提醒', () => {
  assert.deepEqual(coverAspectWarnings(['noaspect'], '3:4', lookup), []);
});

test('封面画幅未知时不提醒，避免误报', () => {
  // 视频读不到尺寸、图片损坏时都会是 null；此时不该弹提醒
  assert.deepEqual(coverAspectWarnings(['xiaohongshu'], null, lookup), []);
  assert.deepEqual(coverAspectWarnings(['xiaohongshu'], undefined, lookup), []);
  assert.deepEqual(coverAspectWarnings(['xiaohongshu'], '', lookup), []);
});

test('同一平台重复选中只提醒一次', () => {
  const warnings = coverAspectWarnings(['douyin', 'douyin', 'douyin'], '3:4', lookup);
  assert.equal(warnings.length, 1);
});

test('未知平台按 key 兜底显示，且不因缺信息而崩溃', () => {
  const warnings = coverAspectWarnings(['mystery'], '3:4', lookup);
  assert.deepEqual(warnings, [], '未知平台没有画幅要求，不提醒');

  // 平台在表里但没有 label 时，用 key 兜底
  const fallback = coverAspectWarnings(['x'], '3:4', () => ({ label: '', aspect: '9:16' }));
  assert.deepEqual(fallback, [{ key: 'x', label: 'x', need: '9:16' }]);
});

test('空平台列表返回空', () => {
  assert.deepEqual(coverAspectWarnings([], '3:4', lookup), []);
});
