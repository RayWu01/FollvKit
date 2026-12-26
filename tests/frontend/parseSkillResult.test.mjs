import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 技能回复的解析。
 *
 * 背景：点「重写这一版」调用真实技能后提示「技能没有返回可解析的 JSON」。
 * 实际有两类原因被混成一句话：Agent 根本没连上（回复为空）、
 * 或回复形态与简单解析器不兼容（围栏、多段、正文含花括号）。
 * 这里固定「能解析的要解析出来，解析不了要说明收到了什么」。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const source = readFileSync(new URL('../../web/frontend/src/lib/parseSkillResult.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
runInNewContext(outputText, { exports });
const { parseSkillResult } = exports;

/** 沙箱对象与测试上下文不同源，序列化后比较内容。 */
const plain = (value) => JSON.parse(JSON.stringify(value));

test('裸 JSON 直接解析', () => {
  const { value } = parseSkillResult('{"title":"新标题","body":"新正文"}');
  assert.deepEqual(plain(value), { title: '新标题', body: '新正文' });
});

test('```json 围栏里的 JSON 能取出来', () => {
  const raw = '```json\n{"title":"A","notes":["做了改动"]}\n```';
  assert.deepEqual(plain(parseSkillResult(raw).value), { title: 'A', notes: ['做了改动'] });
});

test('无语言标记的围栏也能取出来', () => {
  const raw = '```\n{"title":"B"}\n```';
  assert.deepEqual(plain(parseSkillResult(raw).value), { title: 'B' });
});

test('前面有一段解释、后面跟 JSON 也能取', () => {
  const raw = '好的，我按小红书风格改写了：\n{"title":"改了","body":"正文"}';
  assert.deepEqual(plain(parseSkillResult(raw).value), { title: '改了', body: '正文' });
});

test('正文里含花括号不会把 JSON 切坏', () => {
  // 旧实现取「第一个 { 到最后一个 }」，遇到这种情况会切出不合法片段
  const raw = '{"title":"含 {花括号} 的标题","body":"正文里有 { } 符号"}';
  assert.deepEqual(plain(parseSkillResult(raw).value), {
    title: '含 {花括号} 的标题', body: '正文里有 { } 符号',
  });
});

test('一次给了两段 JSON 时取第一段可解析的', () => {
  const raw = '第一版：{"title":"v1"}\n第二版：{"title":"v2"}';
  assert.deepEqual(plain(parseSkillResult(raw).value), { title: 'v1' });
});

test('前面有不成对的 { 时继续找下一个', () => {
  const raw = '说明：用 { 表示开头。\n{"title":"可用"}';
  assert.deepEqual(plain(parseSkillResult(raw).value), { title: '可用' });
});

test('空回复给出「返回了空内容」而不是 JSON 错误', () => {
  for (const raw of ['', '   ', '\n\n']) {
    const { value, reason } = parseSkillResult(raw);
    assert.equal(value, null);
    assert.match(reason, /空内容/, '空回复应说明是空内容，不能甩锅给 JSON 格式');
  }
});

test('非 JSON 的回复说明收到了多少字、开头是什么', () => {
  const { value, reason } = parseSkillResult('抱歉，我无法完成这个请求，因为模型未配置。');
  assert.equal(value, null);
  assert.match(reason, /没有找到 JSON 对象/);
  assert.match(reason, /收到 \d+ 字/, '应告知实际收到的长度，便于判断是空还是跑偏');
  assert.match(reason, /抱歉/, '应回显开头内容');
});

test('顶层是数组时，取出其中第一个对象', () => {
  // 约定结果是对象，但模型偶尔会包一层数组；能取到对象就用，
  // 直接整体返回数组反而会让调用方拿不到 title/body。
  const { value } = parseSkillResult('[{"title":"a"}]');
  assert.deepEqual(plain(value), { title: 'a' });
});

test('数组里没有对象时才算失败', () => {
  const { value, reason } = parseSkillResult('["a", "b"]');
  assert.equal(value, null);
  assert.match(reason, /没有找到 JSON 对象/);
});

test('长回复的原样回显会被截断，不刷屏', () => {
  const raw = 'x'.repeat(500);
  const { reason } = parseSkillResult(raw);
  assert.match(reason, /…/);
  assert.ok(reason.length < 200, '原因文案不应过长');
});
