/**
 * 工作台的数据接入。
 *
 * 五路只读源各自独立失败、独立重试；任何一路失败都不能把另一路的
 * 真实结果清零。浏览器只缓存“上一次成功读取的原始记录”，用于失败时
 * 显示最后更新时间，不用缓存伪造新的状态。
 *
 * 目标与复盘规则目前没有正式接口：这里明确返回“未配置”，而不是
 * 用默认值假装用户设过目标。隔离 fixture 走 `?workbench=<name>`，
 * 不读也不写正式数据。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAnalyticsPlatforms,
  fetchContents,
  fetchIdeas,
  fetchPublishingPolicy,
  fetchSchedule,
} from '../api';
import type {
  AnalyticsPlatform,
  ContentDocument,
  Idea,
  PublishingPolicy,
  ScheduleItem,
} from '../api';
import { dateKey } from './model';
import type { SourceKey, SourceSlice, WorkbenchData } from './model';
import { FIXTURE_NAMES, loadFixture } from './fixtures';
import type { FixtureName } from './fixtures';

const CACHE_KEY = 'follvkit_workbench_sources_v1';
const CACHE_VERSION = 1;
const CACHE_MAX_AGE = 7 * 86400 * 1000;

interface CachedSource<T> {
  records: T;
  asOf: number;
}

interface CacheShape {
  v: number;
  savedAt: number;
  ideas?: CachedSource<Idea[]>;
  contents?: CachedSource<ContentDocument[]>;
  schedule?: CachedSource<ScheduleItem[]>;
  policy?: CachedSource<PublishingPolicy | null>;
  analytics?: CachedSource<AnalyticsPlatform[]>;
}

const isArray = <T = unknown>(value: unknown): value is T[] => Array.isArray(value);

function readCache(): CacheShape | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheShape | null;
    if (!parsed || parsed.v !== CACHE_VERSION || typeof parsed.savedAt !== 'number') return null;
    if (Date.now() - parsed.savedAt > CACHE_MAX_AGE) return null;
    if (parsed.ideas && !isArray(parsed.ideas.records)) return null;
    if (parsed.contents && !isArray(parsed.contents.records)) return null;
    if (parsed.schedule && !isArray(parsed.schedule.records)) return null;
    if (parsed.analytics && !isArray(parsed.analytics.records)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCacheSource<K extends keyof Omit<CacheShape, 'v' | 'savedAt'>>(
  key: K,
  records: CacheShape[K] extends CachedSource<infer T> ? T : never,
): void {
  try {
    const current = readCache() || { v: CACHE_VERSION, savedAt: Date.now() };
    const next: CacheShape = {
      ...current,
      v: CACHE_VERSION,
      savedAt: Date.now(),
      [key]: { records, asOf: Date.now() },
    } as CacheShape;
    localStorage.setItem(CACHE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式 / 配额满：缓存只是兜底，失败不影响本次显示。
  }
}

function cachedSlice<T>(cached: CachedSource<T> | undefined, fallback: T): SourceSlice<T> {
  if (!cached) return { records: fallback, availability: 'loading', asOf: null };
  return { records: cached.records, availability: 'stale', asOf: cached.asOf };
}

interface Slices {
  ideas: SourceSlice<Idea[]>;
  contents: SourceSlice<ContentDocument[]>;
  schedule: SourceSlice<ScheduleItem[]>;
  policy: SourceSlice<PublishingPolicy | null>;
  analytics: SourceSlice<AnalyticsPlatform[]>;
}

function initialSlices(): Slices {
  const cache = readCache();
  return {
    ideas: cachedSlice(cache?.ideas, []),
    contents: cachedSlice(cache?.contents, []),
    schedule: cachedSlice(cache?.schedule, []),
    policy: cachedSlice(cache?.policy, null),
    analytics: cachedSlice(cache?.analytics, []),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '读取失败';
}

/** 从地址栏取隔离 fixture 名；不认识的参数一律忽略，生产不展开样本。 */
export function fixtureFromLocation(): FixtureName | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = new URLSearchParams(window.location.search).get('workbench');
    return value && (FIXTURE_NAMES as readonly string[]).includes(value) ? value as FixtureName : null;
  } catch {
    return null;
  }
}

export interface WorkbenchDataState {
  data: WorkbenchData;
  refreshing: boolean;
  refresh: () => void;
  retry: (source?: SourceKey) => void;
  /** 最近一次失败的错误，按来源保留。 */
  errors: Partial<Record<SourceKey, string>>;
  lastRefreshedAt: number | null;
  fixture: FixtureName | null;
}

export function useWorkbenchData(): WorkbenchDataState {
  const fixture = useMemo(fixtureFromLocation, []);
  const [slices, setSlices] = useState<Slices>(initialSlices);
  const [refreshing, setRefreshing] = useState(!fixture);
  const [errors, setErrors] = useState<Partial<Record<SourceKey, string>>>({});
  const [now, setNow] = useState(() => new Date());
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const requestId = useRef(0);
  const alive = useRef(true);

  const apply = useCallback(<K extends keyof Slices>(
    key: K,
    next: Slices[K],
  ) => {
    setSlices((previous) => ({ ...previous, [key]: next }));
  }, []);

  const markFailure = useCallback((key: SourceKey, message: string) => {
    setErrors((previous) => ({ ...previous, [key]: message }));
    setSlices((previous) => {
      const current = previous[key as keyof Slices];
      const hasRecords = key === 'policy'
        ? previous.policy.asOf !== null
        : Array.isArray(current.records) && current.records.length > 0;
      return {
        ...previous,
        [key]: {
          ...current,
          availability: hasRecords || current.asOf !== null ? 'stale' : 'unavailable',
          error: message,
        },
      } as Slices;
    });
  }, []);

  const load = useCallback(async () => {
    if (fixture) return;
    const id = ++requestId.current;
    setRefreshing(true);
    setNow(new Date());

    const guard = () => alive.current && requestId.current === id;
    const tasks: Promise<void>[] = [];

    const run = <K extends keyof Slices>(
      key: K,
      fetcher: () => Promise<Slices[K]['records']>,
    ) => {
      const promise = fetcher()
        .then((records) => {
          if (!guard()) return;
          apply(key, { records, availability: 'ready', asOf: Date.now() } as Slices[K]);
          setErrors((previous) => {
            if (!(key in previous)) return previous;
            const next = { ...previous };
            delete next[key as SourceKey];
            return next;
          });
          writeCacheSource(key as 'ideas' | 'contents' | 'schedule' | 'policy' | 'analytics', records as never);
        })
        .catch((error: unknown) => {
          if (!guard()) return;
          markFailure(key as SourceKey, errorMessage(error));
        })
        .then(() => undefined);
      tasks.push(promise);
    };

    run('ideas', () => fetchIdeas());
    run('contents', () => fetchContents());
    run('schedule', () => fetchSchedule());
    run('policy', () => fetchPublishingPolicy());
    run('analytics', () => fetchAnalyticsPlatforms());

    await Promise.all(tasks);
    if (!guard()) return;
    setRefreshing(false);
    setLastRefreshedAt(Date.now());
  }, [apply, fixture, markFailure]);

  const retry = useCallback((source?: SourceKey) => {
    if (!source) { void load(); return; }
    const id = ++requestId.current;
    setRefreshing(true);
    const guard = () => alive.current && requestId.current === id;
    const fetchers: Record<SourceKey, () => Promise<unknown>> = {
      ideas: () => fetchIdeas(),
      contents: () => fetchContents(),
      schedule: () => fetchSchedule(),
      policy: () => fetchPublishingPolicy(),
      analytics: () => fetchAnalyticsPlatforms(),
    };
    void fetchers[source]()
      .then((records) => {
        if (!guard()) return;
        apply(source as keyof Slices, { records, availability: 'ready', asOf: Date.now() } as never);
        setErrors((previous) => {
          if (!(source in previous)) return previous;
          const next = { ...previous };
          delete next[source];
          return next;
        });
        writeCacheSource(source as 'ideas' | 'contents' | 'schedule' | 'policy' | 'analytics', records as never);
      })
      .catch((error: unknown) => {
        if (!guard()) return;
        markFailure(source, errorMessage(error));
      })
      .finally(() => {
        if (guard()) setRefreshing(false);
      });
  }, [apply, load, markFailure]);

  useEffect(() => {
    alive.current = true;
    if (fixture) {
      setRefreshing(false);
      return () => { alive.current = false; };
    }
    void load();
    return () => { alive.current = false; };
  }, [fixture, load]);

  // 回到页面、窗口重新聚焦时重算；日期跨日也重算。
  useEffect(() => {
    if (fixture) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const onFocus = () => { void load(); };
    const timer = window.setInterval(() => {
      setNow((previous) => {
        const next = new Date();
        if (dateKey(next) !== dateKey(previous)) {
          void load();
        }
        return next;
      });
    }, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [fixture, load]);

  const data = useMemo<WorkbenchData>(() => {
    if (fixture) return loadFixture(fixture, now);
    return {
      now,
      ideas: slices.ideas,
      contents: slices.contents,
      schedule: slices.schedule,
      policy: slices.policy,
      analytics: slices.analytics,
      // 正式接口目前没有目标与复盘规则；不用默认值假装用户配置过。
      goal: null,
      goalState: 'not_configured',
      reviewRules: null,
      reviewState: 'not_configured',
      reviewCompletions: [],
    };
  }, [fixture, now, slices]);

  return {
    data,
    refreshing,
    refresh: load,
    retry,
    errors,
    lastRefreshedAt,
    fixture,
  };
}
