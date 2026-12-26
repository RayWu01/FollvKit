/**
 * 对标账号 API 客户端（RI-026：/api/watchlist/*）。
 */
import type { StudioResult } from './breakdownStudioApi';

function getBasePath(): string {
  if (typeof window === 'undefined' || !window.location) return '';
  const path = window.location.pathname || '';
  return path.replace(/\/index\.html$/, '').replace(/\/$/, '');
}

const BASE = getBasePath();

export const WATCHLIST_REQUEST_TIMEOUT_MS = 15_000;
export const WATCHLIST_ANALYSIS_TIMEOUT_MS = 40_000;

export class WatchlistApiError extends Error {
  readonly status: number;
  readonly aborted: boolean;
  readonly timedOut: boolean;

  constructor(
    message: string,
    status: number,
    opts: { aborted?: boolean; timedOut?: boolean } = {},
  ) {
    super(message);
    this.name = 'WatchlistApiError';
    this.status = status;
    this.aborted = Boolean(opts.aborted);
    this.timedOut = Boolean(opts.timedOut);
  }
}

interface RequestExtra {
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function request<T>(url: string, options?: RequestInit, extra: RequestExtra = {}): Promise<T> {
  const timeoutMs = extra.timeoutMs ?? WATCHLIST_REQUEST_TIMEOUT_MS;
  const externalSignal = extra.signal ?? options?.signal ?? undefined;
  const controller = new AbortController();
  let timedOut = false;
  let userAborted = false;

  const onExternalAbort = () => {
    userAborted = true;
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new WatchlistApiError('已取消本次请求', 0, { aborted: true });
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  try {
    const res = await fetch(`${BASE}${url}`, {
      cache: 'no-store',
      ...options,
      signal: controller.signal,
    });
    if (!res.ok) {
      let detail = '';
      try {
        const body = await res.json();
        detail = (body && (body.detail || body.message)) || '';
      } catch {
        // 非 JSON 错误体保留状态码
      }
      throw new WatchlistApiError(detail || `请求失败（${res.status} ${res.statusText}）`, res.status);
    }
    return res.json() as Promise<T>;
  } catch (error) {
    if (error instanceof WatchlistApiError) throw error;
    if (userAborted || externalSignal?.aborted) {
      throw new WatchlistApiError('已取消本次请求', 0, { aborted: true });
    }
    if (timedOut) {
      throw new WatchlistApiError(
        '请求超时，已自动中止等待；请改用本地结构化分析兜底或检查模型配置后重试',
        408,
        { timedOut: true },
      );
    }
    if (error instanceof Error && error.name === 'AbortError') {
      throw new WatchlistApiError('已取消本次请求', 0, { aborted: true });
    }
    throw new WatchlistApiError(error instanceof Error ? error.message : '网络请求失败', 0);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

export interface WatchlistAccountMetrics {
  followers?: string;
  works_count?: string;
  likes_total?: string;
  avg_interactions?: string;
  update_freq?: string;
  last_post_title?: string;
  last_post_at?: string;
}

export interface WatchlistAccountUpdate {
  id: string;
  title: string;
  summary: string;
  publishedAt: string;
  metricsText: string;
  url: string;
  recordedAt: number;
}

export interface WatchlistAccount {
  id: string;
  name: string;
  platform: string;
  handle: string;
  url: string;
  bio: string;
  niche: string;
  tags: string[];
  notes: string;
  metrics: WatchlistAccountMetrics;
  recentUpdates: WatchlistAccountUpdate[];
  fetchStatus: 'ok' | 'partial' | 'restricted' | 'failed' | 'manual' | string;
  fetchNote: string;
  lastRefreshedAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface WatchlistParseResult {
  name: string;
  platform: string;
  handle: string;
  url: string;
  bio: string;
  metrics: WatchlistAccountMetrics;
  fetchStatus: string;
  fetchNote: string;
  parsed: boolean;
}

export interface WatchlistSkill {
  name: string;
  displayName: string;
  description: string;
  origin: 'builtin' | 'imported' | 'generated' | string;
  enabled: boolean;
  layer: string;
  tags: string[];
  watchlist: boolean;
  isDefault: boolean;
  version?: string | null;
  license?: string | null;
  source?: { type?: string; value?: string } | null;
  requiresAgent: boolean;
  supportedEngines: string[];
}

export interface WatchlistSkillsResponse {
  items: WatchlistSkill[];
  skills?: WatchlistSkill[];
  total: number;
  defaultId: string;
  root?: string;
  managedRoot?: string;
}

export interface WatchlistCapabilities {
  engine: {
    local: { id: string; label: string; model_calls: number; note: string };
    agent: {
      available: boolean;
      label: string;
      runtime: string;
      model: string;
      requires_authorization: boolean;
      note: string;
    };
  };
  skills: { api: string; default: string; count: number };
  limits: { maxCompareAccounts: number; commentsSupported: boolean };
  platforms: string[];
  storage: { kind: string; path: string };
}

export interface WatchlistTokenEstimate {
  engine: 'local' | 'agent' | string;
  callsModel: boolean;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  note: string;
}

export interface WatchlistAnalysisPreview {
  mode: 'single' | 'compare';
  accountCount: number;
  accounts: { id: string; name: string; platform: string }[];
  skill: WatchlistSkill;
  engine: 'local' | 'agent';
  agent: WatchlistCapabilities['engine']['agent'];
  promptChars: number;
  estimate: WatchlistTokenEstimate;
}

export interface WatchlistExportedIdea {
  ideaKey: string;
  ideaId: string;
  title: string;
  exportedAt: number;
}

export interface WatchlistAnalysis {
  id: string;
  accountIds: string[];
  accountNames: string[];
  mode: 'single' | 'compare' | string;
  skillName: string;
  skillDisplayName: string;
  engine: 'local' | 'agent' | string;
  runtime: string;
  model: string;
  persona: string;
  focus: string;
  status: string;
  fallbackUsed: boolean;
  fallbackNotice: string;
  error: string;
  result: StudioResult;
  markdown: string;
  promptChars: number;
  tokenEstimate: WatchlistTokenEstimate;
  exportedIdeas: WatchlistExportedIdea[];
  createdAt: number;
  updatedAt: number;
}

export interface WatchlistExportIdeaResult {
  ok: boolean;
  already: boolean;
  ideaId: string;
  ideaKey: string;
  title: string;
  openHref: string;
  message: string;
}

export function getWatchlistCapabilities(): Promise<WatchlistCapabilities> {
  return request('/api/watchlist/capabilities');
}

export function listWatchlistSkills(): Promise<WatchlistSkillsResponse> {
  return request('/api/watchlist/skills');
}

export function parseWatchlistInput(input: string, fetch = true): Promise<WatchlistParseResult> {
  return request('/api/watchlist/parse', json('POST', { input, fetch }));
}

export function listWatchlistAccounts(params: { query?: string; platform?: string } = {}): Promise<{
  items: WatchlistAccount[];
  total: number;
}> {
  const search = new URLSearchParams();
  if (params.query) search.set('query', params.query);
  if (params.platform) search.set('platform', params.platform);
  const qs = search.toString();
  return request(`/api/watchlist/accounts${qs ? `?${qs}` : ''}`);
}

export function createWatchlistAccount(payload: {
  input?: string;
  name?: string;
  platform?: string;
  url?: string;
  handle?: string;
  bio?: string;
  niche?: string;
  tags?: string[] | string;
  notes?: string;
  metrics?: WatchlistAccountMetrics;
  fetch?: boolean;
}): Promise<{ account: WatchlistAccount; parse: WatchlistParseResult | null }> {
  return request('/api/watchlist/accounts', json('POST', payload));
}

export function updateWatchlistAccount(
  id: string,
  payload: Partial<{
    name: string;
    platform: string;
    url: string;
    handle: string;
    bio: string;
    niche: string;
    tags: string[] | string;
    notes: string;
    metrics: WatchlistAccountMetrics;
  }>,
): Promise<WatchlistAccount> {
  return request(`/api/watchlist/accounts/${encodeURIComponent(id)}`, json('PATCH', payload));
}

export function deleteWatchlistAccount(id: string): Promise<{ ok: boolean; id: string }> {
  return request(`/api/watchlist/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function refreshWatchlistAccount(id: string): Promise<{
  account: WatchlistAccount;
  refreshed: boolean;
  note: string;
}> {
  return request(`/api/watchlist/accounts/${encodeURIComponent(id)}/refresh`, json('POST', {}));
}

export function addWatchlistAccountUpdate(
  id: string,
  payload: { title: string; summary?: string; publishedAt?: string; metricsText?: string; url?: string },
): Promise<{ account: WatchlistAccount; update: WatchlistAccountUpdate }> {
  return request(`/api/watchlist/accounts/${encodeURIComponent(id)}/updates`, json('POST', payload));
}

export function previewWatchlistAnalysis(payload: {
  accountIds: string[];
  skill?: string;
  engine: 'local' | 'agent';
  persona?: string;
  focus?: string;
}): Promise<WatchlistAnalysisPreview> {
  return request('/api/watchlist/analyses/preview', json('POST', payload));
}

export function runWatchlistAnalysis(
  payload: {
    accountIds: string[];
    skill?: string;
    engine: 'local' | 'agent';
    persona?: string;
    focus?: string;
    authorizeExternal?: boolean;
  },
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<WatchlistAnalysis> {
  return request(
    '/api/watchlist/analyses',
    json('POST', payload),
    {
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? WATCHLIST_ANALYSIS_TIMEOUT_MS,
    },
  );
}

export function listWatchlistAnalyses(params: { accountId?: string; limit?: number } = {}): Promise<{
  items: WatchlistAnalysis[];
  total: number;
}> {
  const search = new URLSearchParams();
  if (params.accountId) search.set('account_id', params.accountId);
  if (params.limit) search.set('limit', String(params.limit));
  const qs = search.toString();
  return request(`/api/watchlist/analyses${qs ? `?${qs}` : ''}`);
}

export function deleteWatchlistAnalysis(id: string): Promise<{ ok: boolean; id: string }> {
  return request(`/api/watchlist/analyses/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function exportWatchlistIdea(
  analysisId: string,
  payload: { idea_id?: string; title?: string; note?: string } = {},
): Promise<WatchlistExportIdeaResult> {
  return request(`/api/watchlist/analyses/${encodeURIComponent(analysisId)}/ideas`, json('POST', payload));
}
