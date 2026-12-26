import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

function loadTs(relative, imports = {}) {
  const source = readFileSync(new URL(`../../web/frontend/src/${relative}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    console,
    require: name => (name in imports ? imports[name] : require(name)),
  });
  return exports;
}

const p = loadTs('lib/usagePresentation.ts');

const metric = (overrides = {}) => ({
  known_value: 100, known_execution_count: 1, missing_execution_count: 0,
  completeness: 'complete', ...overrides,
});

const summary = (overrides = {}) => ({
  execution_count: 1, task_count: 1,
  metrics: {
    input_tokens: metric(), output_tokens: metric(),
    cached_input_tokens: metric({ known_value: null, completeness: 'none' }),
    reasoning_tokens: metric({ known_value: null, completeness: 'none' }),
  },
  completeness: 'complete', usage_status_counts: { complete: 1 },
  missing_reason_counts: {}, empty: false, ...overrides,
});

test('未知是「暂无法统计」，真实零值仍显示 0', () => {
  assert.equal(p.formatTokens(null), '暂无法统计');
  assert.equal(p.formatTokens(undefined), '暂无法统计');
  assert.equal(p.formatTokens(0), '0 tokens');
  assert.equal(p.formatNumber(0), '0');
});

test('大数按 K/M/B 缩写，精确值只在提示里保留', () => {
  assert.equal(p.compactCount(999), '999');
  assert.equal(p.compactCount(1000), '1K');
  assert.equal(p.compactCount(55296), '55.3K');
  assert.equal(p.compactCount(1516018), '1.5M');
  assert.equal(p.compactCount(1100000), '1.1M');
  assert.equal(p.compactCount(2000000000), '2B');
  assert.equal(p.compactCount(null), '未知');
  assert.equal(p.formatTokens(1516018), '1.5M tokens');
  assert.equal(p.formatTokens(55296), '55.3K tokens');
  assert.equal(p.formatNumber(1516018), '1,516,018');
});

test('概览指标区分未知、真实零和部分已知', () => {
  const unknown = p.metricDisplay(metric({ known_value: null, completeness: 'none', known_execution_count: 0 }));
  assert.equal(unknown.state, 'none');
  assert.equal(unknown.value, '暂无法统计');

  const zero = p.metricDisplay(metric({ known_value: 0 }));
  assert.equal(zero.state, 'complete');
  assert.equal(zero.value, '0 tokens');

  const partial = p.metricDisplay(metric({
    known_value: 1516018, completeness: 'partial', known_execution_count: 1, missing_execution_count: 2,
  }));
  assert.equal(partial.state, 'partial');
  assert.equal(partial.value, '已确认 1.5M tokens');
  assert.match(partial.hint, /另有 2 次执行未完整计入/);
});

test('四项概览使用同一口径：执行、完整执行、输入、输出', () => {
  const cards = p.summaryCards(summary({
    execution_count: 19, task_count: 19, usage_status_counts: {},
    metrics: {
      input_tokens: metric({ known_value: null, completeness: 'none', known_execution_count: 0, missing_execution_count: 19 }),
      output_tokens: metric({ known_value: null, completeness: 'none', known_execution_count: 0, missing_execution_count: 19 }),
      cached_input_tokens: metric({ known_value: null, completeness: 'none' }),
      reasoning_tokens: metric({ known_value: null, completeness: 'none' }),
    },
    completeness: 'none',
  }));
  assert.deepEqual([...cards].map(card => card.label), ['已记录执行', '用量完整的执行', '输入用量', '输出用量']);
  assert.equal(cards[0].value, '19 次');
  assert.equal(cards[1].value, '0 / 19');
  assert.equal(cards[2].value, '暂无法统计');
  assert.equal(cards[3].value, '暂无法统计');
  assert.ok(!cards.some(card => card.value === '0 tokens'));
});

test('覆盖提示能说清全未知、部分已知与空范围', () => {
  assert.equal(p.coverageHeadline(summary({ empty: true, execution_count: 0 })), '此范围暂无执行记录。');
  assert.match(
    p.coverageHeadline(summary({ execution_count: 19, usage_status_counts: {} }),
      { message: '已记录 19 次执行，尚未获取到 token 用量。', reasons: [], scope_note: '', runtimes: {} }),
    /19 次执行，尚未获取到 token 用量/);
  const details = p.coverageDetails(summary(), {
    message: '', reasons: ['当前接入未提供本次执行的 token 用量（2 次）'],
    scope_note: '统计覆盖工作台已记录的执行。',
    runtimes: { dsh: { label: 'DeepSeek Harness', measurement_status: 'available', engine_version: '0.2.2-rc.5' } },
  });
  assert.ok(details.some(line => line.includes('当前接入未提供')));
  assert.ok(details.some(line => line.includes('DeepSeek Harness（0.2.2-rc.5）：可读取逐请求用量')));
});

test('模型来源：响应确认、配置读取、未获取，引擎不冒充模型', () => {
  const confirmed = p.modelDisplay({
    model: 'deepseek-v4', source: 'response', provider_label: 'cmdcode', engine: 'dsh',
  });
  assert.equal(confirmed.primary, 'deepseek-v4');
  assert.equal(confirmed.secondary, 'cmdcode');
  assert.equal(confirmed.note, '响应确认');
  assert.equal(confirmed.confirmed, true);

  const configured = p.modelDisplay({ model: 'configured/x', source: 'config', engine: 'dsh' });
  assert.equal(configured.primary, '配置模型：configured/x');
  assert.equal(configured.secondary, 'DeepSeek Harness');
  assert.match(configured.note, /未获响应确认/);
  assert.equal(configured.confirmed, false);

  const unknown = p.modelDisplay({ engine: 'dsh' });
  assert.equal(unknown.primary, '模型未获取');
  assert.equal(unknown.secondary, 'DeepSeek Harness');
  assert.notEqual(unknown.primary, 'DSH 模型');
});

test('任务模型条目兼容 model_source 字段，不把响应确认误报成配置', () => {
  const display = p.modelDisplay({ model: 'deepseek-flash', model_source: 'response', provider_label: 'cmdcode', engine: 'dsh' });
  assert.equal(display.primary, 'deepseek-flash');
  assert.equal(display.secondary, 'cmdcode');
  assert.equal(display.confirmed, true);
});

test('同名模型不同服务商在筛选项里分开', () => {
  const tasks = [
    { task_id: 'a', models: [{ model: 'm', source: 'response', provider_id: 'p1', provider_label: 'P1' }] },
    { task_id: 'b', models: [{ model: 'm', source: 'response', provider_id: 'p2', provider_label: 'P2' }] },
  ];
  const options = p.modelOptions(tasks);
  assert.deepEqual([...options].map(option => option.value), ['m']);
  // 选项值保持模型名（供后端按模型筛选），标签里带服务商以区分同名模型。
  assert.equal(options.length, 1);
  const labels = tasks.map(task => p.modelDisplay({ ...task.models[0], engine: 'dsh' }).secondary);
  assert.deepEqual(labels, ['P1', 'P2']);
});

test('任务用量也使用缩写，并在 exact 里保留精确值', () => {
  const usage = p.taskUsage({
    task_id: 't', execution_count: 1, usage_status: 'complete',
    values: { input_tokens: 1516018, output_tokens: 55296 },
  });
  assert.equal(usage.text, '输入 1.5M / 输出 55.3K');
  assert.equal(usage.exact, '输入 1,516,018 / 输出 55,296');
});

test('任务用量文案区分完整、部分、未知与仅会话累计', () => {
  const complete = p.taskUsage({
    task_id: 't', execution_count: 1, usage_status: 'complete',
    values: { input_tokens: 100, output_tokens: 20 },
  });
  assert.equal(complete.text, '输入 100 / 输出 20');
  assert.equal(complete.state, 'complete');

  const partial = p.taskUsage({
    task_id: 't', execution_count: 2, usage_status: 'partial',
    values: { input_tokens: 100, output_tokens: 20 }, missing_execution_count: 1,
  });
  assert.match(partial.text, /部分已知/);
  assert.match(partial.hint, /另有 1 次执行未计入/);

  const unknown = p.taskUsage({
    task_id: 't', execution_count: 1, usage_status: 'unknown',
    values: { input_tokens: null, output_tokens: null },
  });
  assert.equal(unknown.text, '暂无法统计');
  assert.notEqual(unknown.text, '输入 0 / 输出 0');

  const snapshot = p.taskUsage({ task_id: 't', execution_count: 1, usage_status: 'snapshot_only' });
  assert.equal(snapshot.text, '仅会话累计');
});

test('状态与来源文案稳定，不靠颜色单独表达', () => {
  assert.equal(p.usageStatusLabel('complete'), '完整');
  assert.equal(p.usageStatusLabel('partial'), '部分已知');
  assert.equal(p.usageStatusLabel('unknown'), '未获取');
  assert.equal(p.usageStatusLabel('unsupported'), '不支持采集');
  assert.equal(p.usageStatusLabel('snapshot_only'), '仅会话累计');
  assert.equal(p.executionStatusLabel('result_unknown'), '结果待确认');
  assert.equal(p.triggerLabel('unknown'), '来源未记录');
  assert.equal(p.triggerLabel('retry'), '失败重试');
});

test('日期范围按浏览器本地日历构造，结束为开区间', () => {
  const now = new Date(2026, 11, 10, 15, 30, 0);
  const range = p.rangeForPeriod('7', now);
  assert.equal(range.start.getHours(), 0);
  assert.equal(range.start.getDate(), 4);
  assert.equal(range.end.getDate(), 11);
  assert.equal(range.end.getHours(), 0);

  const today = p.rangeForPeriod('1', now);
  assert.equal(today.start.getDate(), 10);
  assert.equal(today.end.getDate(), 11);

  assert.equal(p.rangeForPeriod('custom', now, '2026-12-01', '2026-12-03').end.getDate(), 4);
  assert.equal(p.rangeForPeriod('custom', now, '2026-12-05', '2026-12-01'), null);
  assert.equal(p.rangeForPeriod('custom', now, '2026-02-30', '2026-03-01'), null);
  assert.equal(p.rangeForPeriod('custom', now, '', ''), null);
});

test('时间与时长格式化不把缺失说成 0', () => {
  assert.equal(p.formatDateTime(null), '时间未记录');
  assert.equal(p.formatDateTime('not-a-date'), '时间未记录');
  assert.equal(p.formatDuration(null), '尚未结束');
  assert.equal(p.formatDuration(0), '0 毫秒');
  assert.equal(p.formatDuration(1500), '1.5 秒');
  assert.equal(p.truncate('x'.repeat(90)).length, 81);
});

test('对话摘要里的用量链接指向具体任务，旧消息回退到列表', () => {
  const deep = p.usageLink('模型用量：输入 1,234 / 输出 56 tokens · 查看记录 #/usage/turn-abc');
  assert.equal(deep.href, '#/usage/turn-abc');
  assert.equal(deep.text, '模型用量：输入 1,234 / 输出 56 tokens');

  const legacy = p.usageLink('模型用量：本次未获取到 token 用量 · 查看记录 #/usage');
  assert.equal(legacy.href, '#/usage');
  assert.equal(legacy.text, '模型用量：本次未获取到 token 用量');

  assert.equal(p.usageLink('没有用量行'), null);
});
