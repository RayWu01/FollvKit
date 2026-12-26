/** 用量 V2 API 客户端：统一参数、错误与取消，页面不直接拼 URL。 */

import type { Coverage, ModelView, TaskView, UsageSummary } from './usagePresentation';

export type UsageFilters = {
  query?: string;
  provider_id?: string;
  model?: string;
  operation?: string;
  execution_status?: string;
  usage_status?: string;
  trigger?: string;
};

export type Range = { start: string; end: string };

export type MetaOption = { value: string; label: string };

export type UsageMeta = {
  operations: MetaOption[];
  triggers: MetaOption[];
  usage_statuses: MetaOption[];
  execution_statuses: MetaOption[];
};

export type SummaryResponse = {
  range: Range;
  filters: UsageFilters;
  summary: UsageSummary;
  coverage: Coverage;
  meta: UsageMeta;
  demo?: boolean;
};

export type TaskListResponse = SummaryResponse & {
  tasks: UsageTask[];
  next_cursor: string | null;
  matched_task_count: number;
  limit: number;
};

export type UsageModel = ModelView & {
  execution_count?: number;
  input_tokens?: number | null;
  output_tokens?: number | null;
};

export type UsageTask = TaskView & {
  object_ref?: string | null;
  source_kind?: string | null;
  source_id?: string | null;
  persona_id?: string | null;
  first_started_at?: string | null;
  values: { input_tokens: number | null; output_tokens: number | null };
  models: UsageModel[];
  executions?: UsageExecution[];
};

export type Measurement = {
  measurement_id: string;
  execution_id: string;
  scope: string;
  source: string;
  source_version?: string | null;
  observed_at?: string | null;
  upstream_request_id?: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cached_input_tokens: number | null;
  reasoning_tokens: number | null;
  aggregation_role: string;
  usage_status: string;
  missing_reason?: string | null;
  provider_metrics?: Record<string, number | string | null> | null;
  label?: string | null;
  detail?: Record<string, unknown> | null;
};

export type ExecutionUsage = {
  status: string;
  values: { input_tokens: number | null; output_tokens: number | null };
  basis: string;
  request_count: number;
  known_request_count: number;
  missing_request_count: number;
  snapshot_count: number;
  missing_reason?: string | null;
  measurements: Measurement[];
  snapshots: Measurement[];
  details: Measurement[];
};

export type UsageExecution = {
  execution_id: string;
  task_id: string;
  runtime: string;
  started_at: string;
  finished_at?: string | null;
  duration_ms?: number | null;
  execution_status: string;
  status_source: string;
  requested_model?: string | null;
  resolved_model?: string | null;
  model_source: string;
  provider_id?: string | null;
  provider_label?: string | null;
  provider_source: string;
  native_session_id?: string | null;
  retry_of?: string | null;
  context_refs: { source: string; detail?: string | null; status?: string; reference?: string | null }[];
  usage: ExecutionUsage;
  model: { model?: string | null; label?: string | null; source?: string; confirmed?: boolean };
  provider: { id?: string | null; label?: string | null; source?: string };
  capability: {
    label?: string | null;
    measurement?: string | null;
    measurement_status?: string | null;
    engine_version?: string | null;
    reason?: string | null;
    limits?: string[];
  };
};

export type TaskDetailResponse = {
  task: UsageTask;
  executions: UsageExecution[];
  snapshots: Measurement[];
  original_task: { task_id: string; available: boolean; href: string | null } | null;
  meta: UsageMeta;
  coverage: Coverage;
};

export type OriginalTask = TaskDetailResponse['original_task'];

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { signal, cache: 'no-store' });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    // 浏览器原文（Failed to fetch）对用户没有信息量，换成能行动的说明。
    throw new Error('无法连接本地用量服务，请确认工作台仍在运行');
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const detail = body && typeof body === 'object' && 'detail' in body
      ? String((body as { detail?: unknown }).detail ?? '') : '';
    throw new Error(detail || `用量请求失败（HTTP ${response.status}）`);
  }
  return body as T;
}

export function buildQuery(range: Range, filters: UsageFilters = {}): string {
  const params = new URLSearchParams({ start: range.start, end: range.end });
  for (const key of ['query', 'provider_id', 'model', 'operation',
    'execution_status', 'usage_status', 'trigger'] as const) {
    const value = filters[key];
    if (value) params.set(key, value);
  }
  return params.toString();
}

export function summaryUrl(range: Range, filters: UsageFilters = {}): string {
  return `/api/usage/v2/summary?${buildQuery(range, filters)}`;
}

export function tasksUrl(range: Range, filters: UsageFilters = {}, limit = 50, cursor = ''): string {
  const query = buildQuery(range, filters);
  const params = new URLSearchParams(query);
  params.set('limit', String(limit));
  if (cursor) params.set('cursor', cursor);
  return `/api/usage/v2/tasks?${params.toString()}`;
}

export function taskDetailUrl(taskId: string): string {
  return `/api/usage/v2/tasks/${encodeURIComponent(taskId)}`;
}

export function fetchSummary(range: Range, filters: UsageFilters = {}, signal?: AbortSignal) {
  return getJson<SummaryResponse>(summaryUrl(range, filters), signal);
}

export function fetchTasks(range: Range, filters: UsageFilters = {}, limit = 50,
                           cursor = '', signal?: AbortSignal) {
  return getJson<TaskListResponse>(tasksUrl(range, filters, limit, cursor), signal);
}

export function fetchTaskDetail(taskId: string, signal?: AbortSignal) {
  return getJson<TaskDetailResponse>(taskDetailUrl(taskId), signal);
}

export function fetchCapabilities(signal?: AbortSignal) {
  return getJson<{ runtimes: Record<string, unknown> }>('/api/usage/v2/capabilities', signal);
}
