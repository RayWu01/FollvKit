/**
 * 发布中心日历的数据整理。
 *
 * 只关心两类：真正发出去的（published）和排了时间等着发的（scheduled）。
 * 选题、无时间的草稿这些「计划中的东西」不在这里显示——用户明确说过
 * 只关注发布的和定时发布的。
 *
 * 抽成纯函数的原因：月份网格、跨月补齐、同日多条聚合都容易算错，
 * 而在组件里只能靠点界面去试。
 */

import type { ScheduleItem } from './api';

export interface CalendarEntry {
  id: string;
  title: string;
  date: string;           // YYYY-MM-DD
  time?: string;          // HH:mm，可能为空
  platform?: string;
  status: string;         // published | scheduled | ...
  /** 首个素材路径，用来在 chip 里显示缩略图 */
  cover?: string | null;
}

export type CalendarKind = 'published' | 'scheduled';

export interface CalendarDay {
  /** YYYY-MM-DD */
  date: string;
  /** 是否属于当前月（跨月补齐的格子为 false） */
  inMonth: boolean;
  isToday: boolean;
  items: CalendarEntry[];
  /** 超出显示上限的条数 */
  more: number;
}

/** 日历只显示这两类；其余状态一律不出现。 */
export function kindOf(status: string): CalendarKind | null {
  if (status === 'published') return 'published';
  if (status === 'scheduled') return 'scheduled';
  return null;
}

/** 把条目按「只保留发布类」过滤后再分组。 */
export function pickCalendarEntries(entries: CalendarEntry[]): CalendarEntry[] {
  return entries
    .filter((entry) => kindOf(entry.status) !== null)
    // 有时间的排前面，这样一天的顺序就是发布先后
    .sort((a, b) => {
      const ta = a.time || '99:99';
      const tb = b.time || '99:99';
      return ta.localeCompare(tb);
    });
}

/** 本地日期字符串，避免 toISOString 因时区偏移把日期推到前一天。 */
export function toDateKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 生成某月的 6×7 网格（固定 42 格，周一起）。
 *
 * 固定 42 格的好处：切换月份时高度不变，页面不会跳。
 */
export function buildMonthGrid(year: number, month: number): string[] {
  const first = new Date(year, month, 1);
  // JS 里周日是 0，这里换成「周一 = 0」
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset);
  return Array.from({ length: 42 }, (_, index) => {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
    return toDateKey(day);
  });
}

/** 把条目铺到网格上，附带当日聚合与「+N」。 */
export function buildCalendarDays(
  entries: CalendarEntry[],
  year: number,
  month: number,
  options: { maxPerDay?: number; today?: Date } = {},
): CalendarDay[] {
  const { maxPerDay = 2, today = new Date() } = options;
  const keys = buildMonthGrid(year, month);
  const todayKey = toDateKey(today);
  const byDate = new Map<string, CalendarEntry[]>();
  for (const entry of pickCalendarEntries(entries)) {
    if (!byDate.has(entry.date)) byDate.set(entry.date, []);
    byDate.get(entry.date)!.push(entry);
  }
  return keys.map((date) => {
    const all = byDate.get(date) ?? [];
    const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}`;
    return {
      date,
      inMonth: date.startsWith(monthPrefix),
      isToday: date === todayKey,
      items: all.slice(0, maxPerDay),
      more: Math.max(0, all.length - maxPerDay),
    };
  });
}

/** 汇总：这个月发了多少、还有多少待发。 */
export function summarizeMonth(entries: CalendarEntry[], year: number, month: number) {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}`;
  let published = 0;
  let scheduled = 0;
  for (const entry of entries) {
    if (!entry.date.startsWith(prefix)) continue;
    const kind = kindOf(entry.status);
    if (kind === 'published') published += 1;
    else if (kind === 'scheduled') scheduled += 1;
  }
  return { published, scheduled };
}


/** 把排期表转成日历条目：只保留日期、标题、平台、时间与封面。 */
export function toCalendarEntries(
  rows: ScheduleItem[],
  coverOf: (row: ScheduleItem) => string | null,
): CalendarEntry[] {
  return rows
    .filter((row) => kindOf(row.status) !== null)
    .map((row) => ({
      id: row.id,
      title: row.title,
      date: row.date,
      time: row.time,
      platform: row.platform,
      status: row.status,
      cover: coverOf(row),
    }));
}
