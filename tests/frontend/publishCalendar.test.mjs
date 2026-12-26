import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

/**
 * 发布中心日历的数据整理。
 *
 * 重点是「只显示发布和定时待发」这条：选题、无时间的草稿、平台活动都不该出现。
 * 另外月份网格必须固定 42 格、周一起，否则切月时高度跳动、周几对不齐。
 */

const require = createRequire(new URL('../../web/frontend/package.json', import.meta.url));
const ts = require('typescript');

const source = readFileSync(new URL('../../web/frontend/src/lib/publishCalendar.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
runInNewContext(outputText, { exports });
const {
  kindOf, pickCalendarEntries, toDateKey, buildMonthGrid, buildCalendarDays, summarizeMonth,
} = exports;

const plain = (value) => JSON.parse(JSON.stringify(value));
const entry = (over) => ({
  id: 'x', title: '标题', date: '2026-12-08', time: '', platform: '小红书', status: 'published', ...over,
});

test('只把 published / scheduled 视为日历条目', () => {
  assert.equal(kindOf('published'), 'published');
  assert.equal(kindOf('scheduled'), 'scheduled');
  for (const status of ['idea', 'draft', 'failed', '', 'unknown']) {
    assert.equal(kindOf(status), null, `${status} 不该出现在日历上`);
  }
});

test('选题和草稿被过滤掉，只剩发布与待发', () => {
  const rows = [
    entry({ id: 'a', status: 'published' }),
    entry({ id: 'b', status: 'idea' }),
    entry({ id: 'c', status: 'scheduled', time: '09:00' }),
    entry({ id: 'd', status: 'draft' }),
  ];
  const kept = pickCalendarEntries(rows);
  assert.deepEqual(plain(kept.map((r) => r.id)), ['c', 'a'], '按时间排序：09:00 的待发在前');
});

test('同一天内按时间升序，无时间的排在最后', () => {
  const rows = [
    entry({ id: 'late', time: '18:00' }),
    entry({ id: 'none', time: '' }),
    entry({ id: 'early', time: '08:30' }),
  ];
  const kept = pickCalendarEntries(rows);
  assert.deepEqual(plain(kept.map((r) => r.id)), ['early', 'late', 'none']);
});

test('本地日期键不会因时区偏移跨天', () => {
  // 用本地时间构造，23:30 也不能变成第二天
  const d = new Date(2026, 11, 8, 23, 30);
  assert.equal(toDateKey(d), '2026-12-08');
  const early = new Date(2026, 11, 8, 0, 30);
  assert.equal(toDateKey(early), '2026-12-08');
});

test('月份网格固定 42 格、周一起、首格回退到周一', () => {
  // 2026-12-01 是周二，所以首格应是 2026-11-30（周一）
  const grid = buildMonthGrid(2026, 11);
  assert.equal(grid.length, 42, '固定 6 行，切月不跳动');
  assert.equal(grid[0], '2026-11-30');
  assert.equal(grid[1], '2026-12-01');
});

test('网格能覆盖整月最后一天', () => {
  const grid = buildMonthGrid(2026, 11);
  assert.ok(grid.includes('2026-12-31'), '12 月最后一天必须在网格内');
  // 2026-12 有 31 天，加上前面 1 天补齐，31 号不应溢出
  const index = grid.indexOf('2026-12-31');
  assert.ok(index >= 0 && index < 42);
});

test('跨月补齐的格子标记 inMonth=false', () => {
  const days = buildCalendarDays([], 2026, 11, { today: new Date(2026, 11, 8) });
  const outside = days.filter((d) => !d.inMonth);
  const inside = days.filter((d) => d.inMonth);
  assert.ok(outside.length > 0, '应有跨月补齐格');
  assert.equal(inside.length, 31, '12 月有 31 天');
  assert.ok(days.find((d) => d.date === '2026-11-30')?.inMonth === false);
});

test('今天被正确标记', () => {
  const today = new Date(2026, 11, 8);
  const days = buildCalendarDays([], 2026, 11, { today });
  const hit = days.find((d) => d.isToday);
  assert.equal(hit.date, '2026-12-08');
  assert.equal(days.filter((d) => d.isToday).length, 1, '只能有一个今天');
});

test('单日超出上限时给出 more 计数', () => {
  const rows = Array.from({ length: 5 }, (_, i) => entry({ id: `e${i}`, time: `0${i}:00` }));
  const days = buildCalendarDays(rows, 2026, 11, { maxPerDay: 2, today: new Date(2026, 11, 8) });
  const day = days.find((d) => d.date === '2026-12-08');
  assert.equal(day.items.length, 2, '最多展示 2 条');
  assert.equal(day.more, 3, '剩余 3 条折叠为 +3');
});

test('条目挂到正确的日期上，不会串到补齐格', () => {
  const rows = [
    entry({ id: 'in', date: '2026-12-08' }),
    entry({ id: 'out', date: '2026-11-30' }),
  ];
  const days = buildCalendarDays(rows, 2026, 11, { today: new Date(2026, 11, 8) });
  const dec8 = days.find((d) => d.date === '2026-12-08');
  const nov30 = days.find((d) => d.date === '2026-11-30');
  assert.deepEqual(plain(dec8.items.map((i) => i.id)), ['in']);
  assert.deepEqual(plain(nov30.items.map((i) => i.id)), ['out'], '补齐格也能显示当月外的条目');
});

test('月度汇总只统计本月、只算两类', () => {
  const rows = [
    entry({ status: 'published', date: '2026-12-01' }),
    entry({ status: 'published', date: '2026-12-31' }),
    entry({ status: 'scheduled', date: '2026-12-15', time: '10:00' }),
    entry({ status: 'idea', date: '2026-12-20' }),
    entry({ status: 'published', date: '2026-11-30' }),
  ];
  assert.deepEqual(plain(summarizeMonth(rows, 2026, 11)), { published: 2, scheduled: 1 });
});

test('空数据时汇总为 0，不抛错', () => {
  assert.deepEqual(plain(summarizeMonth([], 2026, 11)), { published: 0, scheduled: 0 });
  const days = buildCalendarDays([], 2026, 11, { today: new Date(2026, 11, 8) });
  assert.equal(days.length, 42);
  assert.ok(days.every((d) => d.items.length === 0 && d.more === 0));
});
