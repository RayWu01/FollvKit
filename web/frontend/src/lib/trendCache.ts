/**
 * 热点快照：把上一次拿到的热榜存在 localStorage，进页面先渲染它。
 *
 * 为什么要它——后端缓存解决了「重启后不用重新采集」，但浏览器这边仍然要等一次
 * 请求往返，而且刷新瞬间列表会闪空。有了快照，打开页面就是有内容的。
 *
 * 存的是**服务端原始响应**，读回来仍然走 parseTrends 校验：缓存损坏、被手改、或版本
 * 对不上，都会被当成「没有缓存」自然回退到请求，不会把脏数据渲染出去。
 */
import { parseTrends } from './trendValidation';
import type { TrendGroup } from './api';

const KEY_PREFIX = 'follvkit_trends:';
/** 每次写入都同步一份「最近一次」的副本，首页不用知道雷达页选了哪些来源。 */
export const LATEST_KEY = `${KEY_PREFIX}latest`;
const VERSION = 1;
/** 超过这个年龄的快照直接作废：过期一整天的热榜没有展示价值。 */
export const TREND_SNAPSHOT_MAX_AGE_MS = 24 * 3600_000;
/** 不知道数据源窗口时的兜底：与后端 sources.py 的 refresh_seconds 默认值一致。 */
export const DEFAULT_FRESH_MS = 300_000;
/** 单份快照的字符上限，避免把 localStorage 撑爆（超了就不写，退化成每次拉）。 */
const MAX_SNAPSHOT_CHARS = 200_000;

export interface TrendSnapshot {
  groups: TrendGroup[];
  updated: number;
  warnings: string[];
  /** 写入时间（毫秒）：用来算「几分钟前」。 */
  savedAt: number;
  /** 写入时的「多新算新」窗口（毫秒）：来自各数据源 refresh_seconds 的最小值。 */
  freshMs: number;
}

/** 数据源组合 → 稳定的 key；顺序不同但集合相同视为同一份快照。 */
function storageKey(ids: string[]): string {
  return `${KEY_PREFIX}${[...new Set(ids)].sort().join(',')}`;
}

/** 只有「至少一个来源真的采到了条目」的快照才值得留下；全失败的空列表存下来只会让人以后不再尝试。 */
function hasContent(groups: TrendGroup[]): boolean {
  return groups.some((group) => group.items.length > 0);
}

function parseSnapshot(raw: string | null, now: number): TrendSnapshot | null {
  if (!raw) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const row = parsed as Record<string, unknown>;
  const savedAt = typeof row.savedAt === 'number' && Number.isFinite(row.savedAt) ? row.savedAt : 0;
  if (row.v !== VERSION || savedAt <= 0) return null;
  // 未来时间戳 = 系统时钟被改过，宁可不信任。
  if (savedAt > now + 60_000 || now - savedAt > TREND_SNAPSHOT_MAX_AGE_MS) return null;
  try {
    const payload = parseTrends(row.payload);
    if (!hasContent(payload.trends)) return null;
    const freshMs = typeof row.freshMs === 'number' && Number.isFinite(row.freshMs) && row.freshMs > 0
      ? row.freshMs : DEFAULT_FRESH_MS;
    return { groups: payload.trends, updated: payload.updated, warnings: payload.warnings, savedAt, freshMs };
  } catch {
    return null;
  }
}

export function readTrendSnapshot(ids: string[], now = Date.now()): TrendSnapshot | null {
  if (ids.length === 0) return null;
  let raw: string | null = null;
  try { raw = localStorage.getItem(storageKey(ids)); } catch { return null; }
  return parseSnapshot(raw, now);
}

/** 首页用：不关心来源组合，直接拿最近一次写下的那份。 */
export function readLatestTrendSnapshot(now = Date.now()): TrendSnapshot | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(LATEST_KEY); } catch { return null; }
  return parseSnapshot(raw, now);
}

export function writeTrendSnapshot(
  ids: string[], payload: unknown, freshMs = DEFAULT_FRESH_MS, now = Date.now(),
): void {
  if (ids.length === 0) return;
  let text: string;
  try {
    const parsed = parseTrends(payload);
    if (!hasContent(parsed.trends)) return;
    text = JSON.stringify({ v: VERSION, savedAt: now, freshMs, payload });
  } catch {
    return;
  }
  if (text.length > MAX_SNAPSHOT_CHARS) return;
  try {
    localStorage.setItem(storageKey(ids), text);
    localStorage.setItem(LATEST_KEY, text);
  } catch { /* 配额满就当没缓存 */ }
}

/** 快照里最新的一次采集距今多久（毫秒）。没有任何采集时间返回 null。 */
export function snapshotAgeMs(snapshot: TrendSnapshot, now = Date.now()): number | null {
  // 优先用各数据源自己的 fetched_at。
  const stamps = snapshot.groups
    .map((g) => (g.fetched_at ? Date.parse(g.fetched_at) : NaN))
    .filter((t) => Number.isFinite(t));
  const newest = stamps.length > 0
    ? Math.max(...stamps)
    : (snapshot.updated > 0 ? snapshot.updated * 1000 : NaN);
  return Number.isFinite(newest) ? Math.max(0, now - newest) : null;
}

/** 快照是否还在「够新」窗口内——是的话连请求都不用发。 */
export function isSnapshotFresh(snapshot: TrendSnapshot, now = Date.now()): boolean {
  const age = snapshotAgeMs(snapshot, now);
  return age !== null && age < snapshot.freshMs;
}

/** 「3 小时前」这类相对时间；一分钟内说「刚刚」。 */
export function formatAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/** 各数据源的 refresh_seconds 取最小值：这决定「多新算新」。 */
export function freshWindowMs(refreshes: number[]): number {
  const valid = refreshes.filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0);
  return (valid.length > 0 ? Math.min(...valid) : DEFAULT_FRESH_MS / 1000) * 1000;
}
