/**
 * 多账号 / 内容项目 / 栏目规划的前端类型与请求。
 *
 * 关键约定：
 * - 范围（scope）由服务端解析归属：账号 → 项目，前端只传 kind + id。
 * - 账号是身份，平台只是渠道；列表里永远同时展示平台与昵称。
 * - revision 用于并发检测；确认写入时带上预览时的版本。
 */

import { request } from './api';

export type ScopeKind = 'all' | 'project' | 'account';

export interface PlanningScope {
  kind: ScopeKind;
  id: string | null;
  label: string;
}

export interface PlanningAccount {
  id: string;
  project_id: string;
  platform: string;
  display_name: string;
  identity_ref: string;
  mode: 'independent' | 'undecided' | 'shared';
  style: string;
  audience: string;
  revision: number;
  created: number;
  updated: number;
  project_name: string;
  project_short_id: string;
}

export interface PlanningProject {
  id: string;
  name: string;
  positioning: string;
  audience: string;
  goal: string;
  revision: number;
  created: number;
  updated: number;
  short_id: string;
  accounts: PlanningAccount[];
  series_count: number;
}

export type SeriesStatus = 'active' | 'paused' | 'archived';
export type SeriesScopeMode = 'all' | 'selected';
export type SeriesVisibility = 'internal' | 'public';

export interface SeriesFrequency {
  times: number;
  weeks: number;
}

export interface PlanningSeries {
  id: string;
  project_id: string;
  name: string;
  positioning: string;
  audience: string;
  direction: string;
  visibility: SeriesVisibility;
  status: SeriesStatus;
  scope_mode: SeriesScopeMode;
  default_frequency: SeriesFrequency;
  reserve_target: number | null;
  revision: number;
  created: number;
  updated: number;
  project_name: string;
  accounts: PlanningAccount[];
  account_count: number;
  idea_count: number;
  available: number;
  gap: number;
  frequency: SeriesFrequency;
  shared: boolean;
  ideas?: PlanningIdea[];
  all_account_overrides?: { account_id: string; overrides: Record<string, unknown> }[];
}

export interface PlanningIdea {
  id: string;
  title: string;
  note: string;
  source: string;
  source_url: string;
  status: string;
  created: number;
  updated: number;
  position: number;
  scheduled: string;
  schedule_id: string;
  project_id: string;
  series_id: string;
  revision: number;
}

export interface PlanningSummary {
  scope: string;
  scope_id: string | null;
  project_id: string | null;
  label: string;
  series_active: number;
  available: number;
  shortage: number;
  gap_total: number;
}

export interface PlanningOverview {
  scope: { kind: ScopeKind; id: string | null; project_id: string | null; label: string };
  projects: PlanningProject[];
  accounts: PlanningAccount[];
  unassigned: { idea_count: number };
  summary: PlanningSummary;
}

export interface SeriesListResponse {
  items: PlanningSeries[];
  match_count: number;
  summary: PlanningSummary;
  scope: { kind: ScopeKind; id: string | null; project_id: string | null; label: string };
}

export interface MovePreview {
  account: PlanningAccount;
  source_project: { id: string; name: string } | null;
  source_series: { id: string; name: string; scope_mode: SeriesScopeMode }[];
  series_without_members: { id: string; name: string }[];
  ideas_in_source: number;
  planning_revision: number;
  account_revision: number;
  requires_resolution: boolean;
}

export interface SuggestionCandidate {
  name?: string;
  positioning?: string;
  audience?: string;
  account_ids?: string[];
  reason?: string;
  duplicate?: boolean;
  title?: string;
  angle?: string;
  source_url?: string;
  sources?: { title: string; url: string }[];
  source_kind?: 'source' | 'creative';
  duplicate_source?: boolean;
  near_duplicate?: boolean;
}

export interface SuggestionResponse {
  kind: 'series' | 'ideas';
  scope: { kind: ScopeKind; id: string | null; project_id: string | null };
  count: number;
  candidates: SuggestionCandidate[];
  writes: number;
  expires_in: number;
  token: string;
}

export const PLANNING_PLATFORMS = [
  '小红书', '抖音', 'B站', '微信视频号', '快手', '公众号', '微博', '知乎', '今日头条',
];

// ---------------------------------------------------------------------------
// 纯函数：范围持久化与展示（可在 node 测试里直接跑）
// ---------------------------------------------------------------------------

export const SCOPE_STORAGE_KEY = 'follvkit_planning_scope';

const SCOPE_KINDS: ScopeKind[] = ['all', 'project', 'account'];

/** 读出上次范围。任何损坏/旧格式都退回「全部」，不抛错。 */
export function parseStoredScope(raw: string | null): PlanningScope {
  const fallback: PlanningScope = { kind: 'all', id: null, label: '全部' };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !SCOPE_KINDS.includes(parsed.kind)) return fallback;
    if (parsed.kind === 'all') return fallback;
    if (typeof parsed.id !== 'string' || !parsed.id) return fallback;
    return { kind: parsed.kind, id: parsed.id, label: typeof parsed.label === 'string' ? parsed.label : '' };
  } catch {
    return fallback;
  }
}

export function formatStoredScope(scope: PlanningScope): string {
  return JSON.stringify({ kind: scope.kind, id: scope.id, label: scope.label });
}

/** 范围在当前数据里是否仍然存在；失效时必须退回「全部」并提示。 */
export function scopeExists(scope: PlanningScope, overview: PlanningOverview | null): boolean {
  if (scope.kind === 'all') return true;
  if (!overview) return true;   // 数据未到时先不判失效，避免误清空
  if (!scope.id) return false;
  if (scope.kind === 'project') return overview.projects.some((p) => p.id === scope.id);
  return overview.accounts.some((a) => a.id === scope.id);
}

/** 「全部 / 项目名 / 平台 · 昵称」——账号身份不拿平台名代替。 */
export function scopeLabel(scope: PlanningScope, overview: PlanningOverview | null): string {
  if (scope.kind === 'all' || !scope.id) return '全部';
  if (!overview) return scope.label || '当前范围';
  if (scope.kind === 'project') {
    return overview.projects.find((p) => p.id === scope.id)?.name ?? scope.label ?? '当前项目';
  }
  const account = overview.accounts.find((a) => a.id === scope.id);
  return account ? `${account.platform} · ${account.display_name}` : (scope.label || '当前账号');
}

export function formatFrequency(freq: SeriesFrequency | null | undefined): string {
  const times = freq?.times && freq.times > 0 ? freq.times : 1;
  const weeks = freq?.weeks && freq.weeks > 0 ? freq.weeks : 1;
  if (weeks === 1) return times === 1 ? '每周 1 次' : `每周 ${times} 次`;
  return `每 ${weeks} 周 ${times} 次`;
}

/** 口径：只有运营中的栏目计入摘要；暂停/归档不计入，也不提醒。 */
export function summarizeSeries(items: PlanningSeries[]): {
  seriesActive: number; available: number; shortage: number;
} {
  const active = items.filter((s) => s.status === 'active');
  const available = active.reduce((sum, s) => sum + (s.available || 0), 0);
  const shortage = active.filter((s) => (s.gap || 0) > 0).length;
  return { seriesActive: active.length, available, shortage };
}

export function statusLabel(status: SeriesStatus): string {
  return status === 'active' ? '运营中' : status === 'paused' ? '已暂停' : '已归档';
}

export function scopeQuery(scope: PlanningScope): string {
  const params = new URLSearchParams({ scope: scope.kind });
  if (scope.id) params.set('scope_id', scope.id);
  return params.toString();
}

// ---------------------------------------------------------------------------
// 请求
// ---------------------------------------------------------------------------

const jsonHeaders = { 'Content-Type': 'application/json' };

export function fetchPlanningOverview(): Promise<PlanningOverview> {
  return request('/api/planning/overview?scope=all');
}

export function fetchPlanningSeries(
  scope: PlanningScope, q = '', status = 'active',
): Promise<SeriesListResponse> {
  const params = new URLSearchParams({ scope: scope.kind, q, status });
  if (scope.id) params.set('scope_id', scope.id);
  return request(`/api/planning/series?${params.toString()}`);
}

export function fetchPlanningSeriesDetail(id: string, scope: PlanningScope): Promise<PlanningSeries> {
  return request(`/api/planning/series/${encodeURIComponent(id)}?${scopeQuery(scope)}`);
}

export interface SeriesInput {
  project_id: string;
  name: string;
  positioning?: string;
  audience?: string;
  direction?: string;
  visibility?: SeriesVisibility;
  scope_mode?: SeriesScopeMode;
  account_ids?: string[];
  default_frequency?: SeriesFrequency;
  reserve_target?: number | null;
  idempotency_key?: string;
  suggestion_token?: string;
}

export function createPlanningSeries(input: SeriesInput): Promise<PlanningSeries> {
  return request('/api/planning/series', {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify(input),
  });
}

export function updatePlanningSeries(
  id: string, patch: Record<string, unknown>,
): Promise<PlanningSeries> {
  return request(`/api/planning/series/${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(patch),
  });
}

export function copyPlanningSeries(id: string, name: string): Promise<PlanningSeries> {
  return request(`/api/planning/series/${encodeURIComponent(id)}/copy`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name }),
  });
}

export function createPlanningProject(input: {
  name: string; positioning?: string; audience?: string; goal?: string;
}): Promise<PlanningProject> {
  return request('/api/planning/projects', {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify(input),
  });
}

export interface AccountInput {
  platform: string;
  display_name: string;
  mode: 'independent' | 'undecided' | 'shared';
  project_id?: string | null;
  new_project_name?: string;
  style?: string;
  audience?: string;
  idempotency_key?: string;
}

export function createPlanningAccount(input: AccountInput): Promise<{
  account: PlanningAccount; project: PlanningProject | null;
}> {
  return request('/api/planning/accounts', {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify(input),
  });
}

export function previewPlanningMove(accountId: string): Promise<MovePreview> {
  return request(`/api/planning/accounts/${encodeURIComponent(accountId)}/move`, {
    method: 'POST', headers: jsonHeaders,
    body: JSON.stringify({ target: 'new', dry_run: true }),
  });
}

export function movePlanningAccount(
  accountId: string, input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request(`/api/planning/accounts/${encodeURIComponent(accountId)}/move`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify(input),
  });
}

export function assignPlanningIdeas(input: {
  idea_ids: string[];
  project_id: string;
  series_id: string | null;
  expected_revisions?: Record<string, number>;
  idempotency_key?: string;
}): Promise<{ ok: boolean; changed: number }> {
  return request('/api/planning/ideas/assign', {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify(input),
  });
}

export function suggestPlanning(input: {
  kind: 'series' | 'ideas';
  scope: PlanningScope;
  series_id?: string;
  count: number;
  direction?: string;
  materials?: string;
}): Promise<SuggestionResponse> {
  return request('/api/planning/suggestions', {
    method: 'POST', headers: jsonHeaders,
    body: JSON.stringify({
      kind: input.kind,
      scope: input.scope.kind,
      scope_id: input.scope.id,
      series_id: input.series_id,
      count: input.count,
      direction: input.direction,
      materials: input.materials,
    }),
  });
}
