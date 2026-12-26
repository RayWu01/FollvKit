/**
 * 实验版热点雷达的接口层。
 *
 * 与 lib/api.ts（原版）完全分开：实验版只用 /api/radar/*，原版走 /api/trends。
 * 这样任何一边出问题都能单独回退，也方便以后把实验版转正时整体搬走。
 */
import { request } from './api';

export interface RadarCategory {
  id: string;
  label: string;
  hint: string;
  keywords: string[];
}

export interface RadarPrefs {
  version: number;
  categories: string[];
  extra_keywords: string[];
  exclude_keywords: string[];
  platforms: string[];
  risk: 'mark' | 'hide';
  updated: number;
}

export interface RadarRisingDetail {
  known: boolean;
  from?: number;
  to?: number;
  delta?: number;
  age_seconds?: number;
  samples?: number;
}

export interface RadarEntry {
  id: string;
  title: string;
  url: string;
  platform: string;
  platform_label: string;
  kind: 'hot' | 'vertical';
  rank: number;
  hot: string;
  published_at: string | null;
  categories: { id: string; label: string; hits: string[] }[];
  custom_hits: string[];
  relevance: number;
  score: number;
  tier: { key: string; label: string };
  rising: string;
  rising_detail: RadarRisingDetail;
  risk: { level: string; label: string; reason: string } | null;
  also_on: { platform: string; label: string; rank: number }[];
  why: string;
}

export interface RadarGlobalView {
  platform: string;
  label: string;
  fetched_at: string | null;
  items: RadarEntry[];
}

export interface RadarFeatures {
  queue?: number;
  vertical_sources?: number;
  categories?: number;
}

export interface RadarFeed {
  version: number;
  persona: string;
  selected_categories: string[];
  history: { window_hours: number; tracked: number; ready: boolean };
  counts: { opportunities: number; vertical: number; platforms: number };
  opportunities: RadarEntry[];
  vertical: RadarEntry[];
  global: RadarGlobalView[];
  warnings: string[];
  sampled_at: number;
  /** 后端自报的能力位；旧进程没有这个字段。 */
  features?: RadarFeatures;
}

const text = (value: unknown, max = 400): string =>
  typeof value === 'string' ? value.slice(0, max) : '';

/** 只放行 http(s) 且不含账号密码的链接，避免把脏链接渲染成可点。 */
function safeUrl(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    return url.href;
  } catch {
    return '';
  }
}

function entry(raw: unknown): RadarEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const title = text(row.title, 1000);
  if (!title) return null;
  const risk = row.risk && typeof row.risk === 'object' ? row.risk as Record<string, unknown> : null;
  const detail = row.rising_detail && typeof row.rising_detail === 'object'
    ? row.rising_detail as Record<string, unknown> : {};
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  const categories = Array.isArray(row.categories)
    ? row.categories.flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const hit = item as Record<string, unknown>;
      return typeof hit.id === 'string' && typeof hit.label === 'string'
        ? [{ id: hit.id, label: text(hit.label, 40), hits: Array.isArray(hit.hits)
          ? hit.hits.filter((h): h is string => typeof h === 'string').slice(0, 4) : [] }] : [];
    })
    : [];
  return {
    id: text(row.id, 512),
    title,
    url: safeUrl(row.url),
    platform: text(row.platform, 64),
    platform_label: text(row.platform_label, 80),
    kind: row.kind === 'vertical' ? 'vertical' : 'hot',
    rank: number(row.rank) ?? 0,
    hot: text(row.hot, 64),
    published_at: typeof row.published_at === 'string' ? row.published_at : null,
    categories,
    custom_hits: Array.isArray(row.custom_hits)
      ? row.custom_hits.filter((h): h is string => typeof h === 'string').slice(0, 3) : [],
    relevance: number(row.relevance) ?? 0,
    score: Math.max(0, Math.min(100, number(row.score) ?? 0)),
    tier: (() => {
      const tier = row.tier && typeof row.tier === 'object' ? row.tier as Record<string, unknown> : null;
      if (typeof tier?.key === 'string' && /^[a-c]$/.test(tier.key)) {
        return { key: tier.key, label: text(tier.label, 12) || '备选' };
      }
      // 旧后端没有这个字段：按分数现算一档，免得所有条目都掉进「备选」。
      const score = number(row.score) ?? 0;
      if (score >= 45) return { key: 'a', label: '值得做' };
      if (score >= 30) return { key: 'b', label: '可以看看' };
      return { key: 'c', label: '备选' };
    })(),
    rising: text(row.rising, 40),
    rising_detail: {
      known: detail.known === true,
      from: number(detail.from), to: number(detail.to), delta: number(detail.delta),
      age_seconds: number(detail.age_seconds), samples: number(detail.samples),
    },
    risk: risk && typeof risk.level === 'string' && risk.level !== 'none'
      ? { level: text(risk.level, 16), label: text(risk.label, 16), reason: text(risk.reason, 200) } : null,
    also_on: Array.isArray(row.also_on)
      ? row.also_on.flatMap((item) => {
        if (!item || typeof item !== 'object') return [];
        const other = item as Record<string, unknown>;
        return typeof other.platform === 'string'
          ? [{ platform: other.platform, label: text(other.label, 80), rank: number(other.rank) ?? 0 }] : [];
      }).slice(0, 8)
      : [],
    why: text(row.why, 300),
  };
}

const list = (value: unknown, cap = 60): RadarEntry[] =>
  Array.isArray(value) ? value.slice(0, cap).flatMap((row) => entry(row) ?? []) : [];

export function parseRadarFeed(value: unknown): RadarFeed {
  if (!value || typeof value !== 'object') throw new Error('雷达响应格式异常');
  const data = value as Record<string, unknown>;
  if (data.version !== 1) throw new Error('雷达响应版本不匹配');
  const counts = data.counts && typeof data.counts === 'object' ? data.counts as Record<string, unknown> : {};
  const history = data.history && typeof data.history === 'object' ? data.history as Record<string, unknown> : {};
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    version: 1,
    persona: text(data.persona, 120),
    selected_categories: Array.isArray(data.selected_categories)
      ? data.selected_categories.filter((c): c is string => typeof c === 'string') : [],
    history: { window_hours: n(history.window_hours), tracked: n(history.tracked), ready: history.ready === true },
    counts: { opportunities: n(counts.opportunities), vertical: n(counts.vertical), platforms: n(counts.platforms) },
    opportunities: list(data.opportunities),
    vertical: list(data.vertical),
    global: Array.isArray(data.global) ? data.global.slice(0, 12).flatMap((raw) => {
      if (!raw || typeof raw !== 'object') return [];
      const view = raw as Record<string, unknown>;
      if (typeof view.platform !== 'string') return [];
      return [{
        platform: view.platform,
        label: text(view.label, 80) || view.platform,
        fetched_at: typeof view.fetched_at === 'string' ? view.fetched_at : null,
        items: list(view.items, 20),
      }];
    }) : [],
    warnings: Array.isArray(data.warnings) ? data.warnings.filter((w): w is string => typeof w === 'string').slice(0, 8) : [],
    sampled_at: n(data.sampled_at),
    features: data.features && typeof data.features === 'object'
      ? {
        queue: typeof (data.features as Record<string, unknown>).queue === 'number'
          ? (data.features as Record<string, number>).queue : undefined,
        vertical_sources: typeof (data.features as Record<string, unknown>).vertical_sources === 'number'
          ? (data.features as Record<string, number>).vertical_sources : undefined,
        categories: typeof (data.features as Record<string, unknown>).categories === 'number'
          ? (data.features as Record<string, number>).categories : undefined,
      }
      : undefined,
  };
}

export function parseRadarCategories(value: unknown): RadarCategory[] {
  if (!value || typeof value !== 'object') throw new Error('垂类列表格式异常');
  const rows = (value as Record<string, unknown>).categories;
  if (!Array.isArray(rows)) throw new Error('垂类列表格式异常');
  return rows.flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return [];
    const row = raw as Record<string, unknown>;
    if (typeof row.id !== 'string' || typeof row.label !== 'string') return [];
    return [{
      id: row.id,
      label: text(row.label, 40),
      hint: text(row.hint, 80),
      keywords: Array.isArray(row.keywords)
        ? row.keywords.filter((k): k is string => typeof k === 'string').slice(0, 12) : [],
    }];
  });
}

export function parseRadarPrefs(value: unknown): RadarPrefs {
  if (!value || typeof value !== 'object') throw new Error('偏好格式异常');
  const prefs = (value as Record<string, unknown>).prefs;
  if (!prefs || typeof prefs !== 'object') throw new Error('偏好格式异常');
  const row = prefs as Record<string, unknown>;
  const strings = (v: unknown, cap: number) => Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string').slice(0, cap) : [];
  return {
    version: 1,
    categories: strings(row.categories, 40),
    extra_keywords: strings(row.extra_keywords, 80),
    exclude_keywords: strings(row.exclude_keywords, 80),
    platforms: strings(row.platforms, 32),
    risk: row.risk === 'hide' ? 'hide' : 'mark',
    updated: typeof row.updated === 'number' ? row.updated : 0,
  };
}

export function fetchRadarCategories(): Promise<RadarCategory[]> {
  return request('/api/radar/categories').then(parseRadarCategories);
}

export function fetchRadarPrefs(persona: string): Promise<RadarPrefs> {
  return request(`/api/radar/prefs?persona=${encodeURIComponent(persona)}`).then(parseRadarPrefs);
}

export function saveRadarPrefs(persona: string, prefs: Partial<RadarPrefs>): Promise<RadarPrefs> {
  return request(`/api/radar/prefs?persona=${encodeURIComponent(persona)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(prefs),
  }).then(parseRadarPrefs);
}

/** 从画像正文猜垂类；只是建议，不落盘。 */
export function suggestRadarCategories(persona: string): Promise<string[]> {
  return request(`/api/radar/prefs/suggest?persona=${encodeURIComponent(persona)}`).then((value) => {
    const rows = (value as { categories?: unknown }).categories;
    return Array.isArray(rows) ? rows.filter((c): c is string => typeof c === 'string').slice(0, 20) : [];
  });
}

export function fetchRadarFeed(persona: string, refresh = false): Promise<RadarFeed> {
  const query = `persona=${encodeURIComponent(persona)}${refresh ? '&refresh=1' : ''}`;
  return request(`/api/radar/feed?${query}`, { signal: AbortSignal.timeout(refresh ? 130000 : 30000) })
    .then(parseRadarFeed);
}
