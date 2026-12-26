/**
 * 爆款拆解 API 客户端（Breakdown Studio 独立后端）。
 *
 * 与旧拆解接口完全分开：这里只碰 /api/breakdown-studio/*。
 * 请求错误统一抛出 ApiError（带后端 detail），页面据此显示可行动原因。
 */

function getBasePath(): string {
  const path = window.location.pathname;
  const cleaned = path.replace(/\/index\.html$/, '').replace(/\/$/, '');
  return cleaned;
}

const BASE = getBasePath();

export class StudioApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'StudioApiError';
    this.status = status;
  }
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${url}`, { cache: 'no-store', ...options });
  if (!res.ok) {
    let detail = '';
    try {
      const body = await res.json();
      detail = (body && (body.detail || body.message)) || '';
    } catch {
      // 非 JSON 错误体：保留状态码
    }
    throw new StudioApiError(detail || `请求失败（${res.status} ${res.statusText}）`, res.status);
  }
  return res.json() as Promise<T>;
}

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

export interface StudioMaterialMeta {
  [key: string]: unknown;
  reason?: string;
  path?: string;
  index?: number;
  width?: number;
  height?: number;
  duration?: number;
  fps?: number;
  has_audio?: boolean;
  audio_note?: string;
  frames?: { time?: number; path?: string; rel?: string; url?: string }[];
  segments?: { start: number; end: number; text: string; start_char?: number; end_char?: number }[];
  comments?: { id: string; user: string; text: string; likes?: number; time?: string; parent?: string; author?: boolean }[];
  sample_size?: number;
  sampling?: string;
  derived?: Record<string, number | string>;
  labels?: Record<string, string>;
  published?: string;
  values?: Record<string, number>;
  baseline?: Record<string, number>;
  baseline_sample_size?: number;
  sampled_at?: string;
  window?: string;
  definition?: string;
  ocr_lines?: { text: string; confidence: number; box: number[]; height: number }[];
  ocr_error?: string;
  name?: string;
  fields?: Record<string, string>;
  transcript_status?: string;
  transcript_error?: string;
  attempts?: number;
  http_status?: number;
  fetched_at?: number;
}

export interface StudioMaterial {
  id: string;
  workId: string;
  slot: string;
  kind: string;
  label: string;
  source: string;
  sourceLabel: string;
  status: string;
  statusLabel: string;
  title: string;
  text: string;
  textChars: number;
  meta: StudioMaterialMeta;
  version: number;
  excluded: boolean;
  confirmed: boolean;
  createdAt: number;
  updatedAt: number;
  url?: string;
  frames?: { time?: number; path?: string; rel?: string; url?: string }[];
}

export interface StudioWork {
  id: string;
  title: string;
  rawTitle: string;
  platform: string;
  form: string;
  author: string;
  url: string;
  note: string;
  persona: string;
  labels: string[];
  status: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  latestRunId: string;
  stateLabel: string;
  scopeLabel: string;
}

export interface StudioRunSummary {
  id: string;
  workId: string;
  planId: string;
  planVersion: number;
  status: string;
  statusLabel: string;
  phase: string;
  dimensions: string[];
  createdAt: number;
  startedAt: number;
  finishedAt: number;
  parentRunId: string;
  error: string;
  engine: Record<string, unknown>;
  usage: Record<string, unknown>;
  summary: {
    status: string;
    done: number;
    failed: number;
    blocked: number;
    cancelled: number;
    total: number;
    findings: number;
    selected: number;
    completed: number;
  };
}

export interface StudioCollectEvent {
  id: string;
  url: string;
  status: string;
  attempts: number;
  httpStatus: number;
  bytes: number;
  finalUrl: string;
  reason: string;
  createdAt: number;
  source: string;
}

export interface StudioImpact {
  runId?: string;
  affected: { id: string; label: string; reason: string }[];
  changed: StudioMaterial[];
  added: StudioMaterial[];
  removed: StudioMaterial[];
  staleFindingCount: number;
}

export interface StudioMissing {
  kind: string;
  label: string;
  status: string;
  reason: string;
  action: string;
  optional: boolean;
}

export interface StudioCoverage {
  title: boolean;
  body: boolean;
  cover: boolean;
  images: number;
  video: boolean;
  comments: boolean;
  metrics: boolean;
  persona: boolean;
  runDone: number;
  runTotal: number;
}

export interface StudioWorkDetail {
  work: StudioWork;
  materials: StudioMaterial[];
  materialVersions: Record<string, StudioMaterial[]>;
  missing: StudioMissing[];
  collectEvents: StudioCollectEvent[];
  runs: StudioRunSummary[];
  latestRun: StudioRunSummary | null;
  exports: StudioExport[];
  impact: StudioImpact;
  coverage: StudioCoverage;
  collect?: {
    status: string;
    reason: string;
    attempts: number;
    httpStatus: number;
    finalUrl: string;
    sampleSize?: number | null;
    metricCount?: number | null;
    newMissing: StudioMissing[];
    readable: boolean;
  };
}

export interface StudioWorkListItem extends StudioWork {
  coverage: StudioCoverage;
  latestRun: StudioRunSummary | null;
  runCount: number;
}

export interface StudioEvidence {
  id: string;
  materialId: string;
  kind: string;
  slot: string;
  source: string;
  quote: string;
  start: number;
  end: number;
  locator: { imageIndex?: number; timecode?: number; commentId?: string; metric?: string };
}

export interface StudioFinding {
  id: string;
  dimensionId: string;
  kind: 'fact' | 'interpretation' | 'hypothesis' | 'method' | string;
  text: string;
  evidenceIds: string[];
  evidence: StudioEvidence[];
  explanation: string;
  limitations: string;
  method?: string;
  repaired?: boolean;
  repairs?: string[];
  topic?: {
    label: string;
    title: string;
    angle: string;
    audience: string;
    risk: string;
    sourceQuote: string;
    sourceFindingIds: string[];
    sourceWorkId: string;
    theme: string;
  };
}

export interface StudioCardEvidence extends StudioEvidence {
  findingId?: string;
  dimensionId?: string;
  dimensionLabel?: string;
  derived?: boolean;
}

export interface StudioCardWhyField {
  label: string;
  supported: boolean;
  text: string;
  missing: string[];
  evidence: StudioCardEvidence[];
}

export interface StudioCardSummary {
  text: string;
  supported: boolean;
  insufficient: boolean;
  missing: string[];
  message: string;
  why: {
    topic: StudioCardWhyField;
    emotion: StudioCardWhyField;
    trigger: StudioCardWhyField;
    format: StudioCardWhyField;
  };
  evidence: StudioCardEvidence[];
}

export interface StudioCardElement {
  id: string;
  findingId: string;
  dimensionId: string;
  dimensionLabel: string;
  kind: string;
  action: string;
  text: string;
  why: string;
  explanation: string;
  limitations: string;
  evidence: StudioCardEvidence[];
  derived: boolean;
}

export interface StudioCardAction {
  id: string;
  findingId: string;
  dimensionId: string;
  dimensionLabel: string;
  title: string;
  detail: string;
  template: Record<string, unknown> | null;
  materials: string;
  difficulty: string;
  evidence: StudioCardEvidence[];
  derived: boolean;
}

export interface StudioCardIdea {
  id: string;
  findingId: string;
  label: string;
  title: string;
  angle: string;
  audience: string;
  risk: string;
  sourceQuote: string;
  theme: string;
  evidence: StudioCardEvidence[];
  derived: boolean;
}

export interface StudioCardLimitation {
  id: string;
  kind: string;
  findingId: string;
  dimensionId: string;
  dimensionLabel: string;
  text: string;
  note: string;
  evidence: StudioCardEvidence[];
}

export interface StudioCardBlockState {
  insufficient: boolean;
  missing: string[];
  message: string;
}

export interface StudioCards {
  version: number;
  available: boolean;
  missing: string[];
  missingText: string;
  summary: StudioCardSummary;
  elements: StudioCardElement[];
  actions: StudioCardAction[];
  ideas: StudioCardIdea[];
  limitations: StudioCardLimitation[];
  limitationsNote: string;
  blockState: {
    summary: StudioCardBlockState;
    elements: StudioCardBlockState;
    actions: StudioCardBlockState;
    ideas: StudioCardBlockState;
  };
}

export interface StudioRunItem {
  id: string;
  runId: string;
  dimensionId: string;
  status: string;
  statusLabel: string;
  label: string;
  position: number;
  error: string;
  findings: StudioFinding[];
  missing: string[];
  limitations: string;
  note: string;
  repaired: boolean;
  repairs: string[];
}

export interface StudioRunDetail {
  run: {
    id: string;
    workId: string;
    planId: string;
    planVersion: number;
    status: string;
    statusLabel: string;
    phase: string;
    dimensions: string[];
    persona: string;
    question: string;
    error: string;
    createdAt: number;
    startedAt: number;
    finishedAt: number;
    parentRunId: string;
    settings: Record<string, unknown>;
    engine: Record<string, unknown>;
    usage: Record<string, unknown>;
    skill?: StudioBreakdownSkill | null;
    executionMode?: string;
    cancelRequested: boolean;
  };
  work: StudioWork | null;
  items: StudioRunItem[];
  findings: StudioFinding[];
  cards: StudioCards;
  result: StudioResult;
  skill?: StudioBreakdownSkill | null;
  prompt: string;
  snapshotMaterials: StudioMaterial[];
  summary: StudioRunSummary['summary'];
  collectEvents: StudioCollectEvent[];
}

export interface StudioBreakdownSkill {
  name: string;
  displayName: string;
  description: string;
  origin: 'builtin' | 'imported' | 'generated' | string;
  enabled: boolean;
  layer: string;
  tags: string[];
  breakdown: boolean;
  isDefault: boolean;
  version?: string | null;
  license?: string | null;
  source?: { type?: string; value?: string; commit?: string | null; ref?: string | null } | null;
  requiresAgent: boolean;
  supportedEngines: string[];
}

export interface StudioBreakdownSkillsResponse {
  items: StudioBreakdownSkill[];
  skills?: StudioBreakdownSkill[];
  total: number;
  defaultId: string;
  root?: string;
  managedRoot?: string;
}

export interface StudioResultItem {
  id: string;
  title: string;
  markdown: string;
  fields: Record<string, string>;
  evidence: StudioCardEvidence[];
}

export interface StudioResultSection {
  id: string;
  title: string;
  markdown: string;
  items?: StudioResultItem[];
  evidence?: StudioCardEvidence[];
}

export interface StudioResultIdea {
  id: string;
  label?: string;
  title: string;
  angle: string;
  audience: string;
  risk: string;
  sourceQuote: string;
  theme?: string;
  note?: string;
  findingId?: string;
  evidence: StudioCardEvidence[];
  derived?: boolean;
}

export interface StudioResult {
  version: number;
  kind: string;
  available: boolean;
  title: string;
  summary: string;
  markdown: string;
  sections: StudioResultSection[];
  extras: {
    ideas: StudioResultIdea[];
    sources: StudioCardEvidence[];
  };
  missing: string[];
  missingText: string;
  rawFormat: string;
  sourceSkill?: Partial<StudioBreakdownSkill> | null;
  engine?: Record<string, unknown>;
  fallbackNotice?: string;
}

export interface StudioPlan {
  id: string;
  name: string;
  kind: 'system' | 'personal';
  description: string;
  form: string;
  dimensions: string[];
  prompt: string;
  settings: { topic_count?: number; output?: string; engine?: string; persona?: string; question?: string };
  archived: boolean;
  isDefault: boolean;
  basePlanId: string;
  version: number;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface StudioPlansResponse {
  items: StudioPlan[];
  presets: StudioPlan[];
  personal: StudioPlan[];
  archived: StudioPlan[];
  defaultId: string;
}

export interface StudioDimensionScope {
  id: string;
  label: string;
  status: 'ready' | 'blocked';
  missing: string[];
  required: string[][];
  optional: string[][];
  contract: string;
}

export interface StudioPreview {
  plan: { id: string; name: string; version: number; dimensions: string[]; settings: Record<string, unknown> };
  dimensions: StudioDimensionScope[];
  ready: string[];
  blocked: StudioDimensionScope[];
  readyCount: number;
  selectedCount: number;
  canRun: boolean;
  missing: StudioMissing[];
  includesBody: boolean;
  persona: string;
  prompt: string;
  promptChars: number;
  external: { engine: string; sendsMaterials: boolean; materials: number; note: string };
  estimate: {
    engine: string;
    callsModel: boolean;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    note: string;
  };
  settings: { topic_count?: number; output?: string; engine?: string; question?: string; persona?: string; debug_fail_dimension?: string };
  skill?: StudioBreakdownSkill | null;
  executionMode?: 'dimensions' | 'skill';
  materials: StudioMaterial[];
}

export interface StudioExport {
  id: string;
  runId: string;
  workId: string;
  findingId: string;
  target: string;
  targetLabel: string;
  status: string;
  targetId: string;
  error: string;
  payload: Record<string, unknown>;
  title: string;
  note: string;
  backlink: string;
  createdAt: number;
  message?: string;
  already?: boolean;
  ideaId?: string;
}

export interface StudioCapabilities {
  engine: {
    local: { id: string; label: string; version: string; model_calls: number; note: string };
    agent: {
      available: boolean;
      label: string;
      runtime: string;
      model: string;
      requires_authorization: boolean;
      note: string;
    };
  };
  media: Record<string, { available: boolean; engine?: string; note?: string; models?: string[] }>;
  targets: Record<string, { label: string; delivered: boolean; note: string }>;
  limits: Record<string, number>;
  debug: { enabled: boolean; note: string };
  storage: { kind: string; isolated: boolean; path: string; legacy_untouched: string };
  sample: { key: string; title: string; note: string };
}

export interface StudioCompare {
  left: StudioRunSummary;
  right: StudioRunSummary;
  materials: { added: StudioMaterial[]; removed: StudioMaterial[]; changed: StudioMaterial[] };
  findings: { added: StudioFinding[]; removed: StudioFinding[] };
  dimensions: {
    id: string;
    label: string;
    leftStatus: string;
    rightStatus: string;
    leftFindings: number;
    rightFindings: number;
  }[];
  invalidCitations: {
    left: { findingId: string; dimensionId: string; text: string; quote: string; reason: string }[];
    right: { findingId: string; dimensionId: string; text: string; quote: string; reason: string }[];
  };
  summary: {
    addedMaterials: number;
    removedMaterials: number;
    changedMaterials: number;
    addedFindings: number;
    removedFindings: number;
  };
}

export interface StudioSample {
  input: string;
  fixture: string;
  title: string;
  note: string;
}

// ---- 作品 ----

export function listStudioWorks(params: {
  query?: string; platform?: string; form?: string; status?: string;
  limit?: number; offset?: number;
} = {}): Promise<{ items: StudioWorkListItem[]; total: number }> {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') search.set(key, String(value));
  });
  return request(`/api/breakdown-studio/works?${search.toString()}`);
}

export function createStudioWork(payload: {
  input?: string; title?: string; body?: string; url?: string; platform?: string;
  author?: string; persona?: string; form?: string; origin?: string;
}): Promise<StudioWorkDetail> {
  return request('/api/breakdown-studio/works', json('POST', payload));
}

export function getStudioWork(id: string): Promise<StudioWorkDetail> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}`);
}

export function patchStudioWork(id: string, payload: Record<string, unknown>): Promise<StudioWorkDetail> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}`, json('PATCH', payload));
}

export function openXhsAccount(): Promise<{ message: string }> {
  return request('/api/breakdown-studio/xhs/account', json('POST', {}));
}

export function collectStudioWork(id: string, payload: { input?: string; fixture?: string; commentLimit?: number }): Promise<StudioWorkDetail> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}/collect`, json('POST', { ...payload, browser: true }));
}

export function addStudioMaterial(id: string, payload: Record<string, unknown>): Promise<{ ok: boolean; material?: StudioMaterial; work?: StudioWorkDetail }> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}/materials`, json('POST', payload));
}

export function patchStudioMaterial(id: string, payload: Record<string, unknown>): Promise<{ ok: boolean; material: StudioMaterial }> {
  return request(`/api/breakdown-studio/materials/${encodeURIComponent(id)}`, json('PATCH', payload));
}

export function uploadStudioAssets(id: string, files: File[], kind: string): Promise<{
  ok: boolean;
  added: StudioMaterial[];
  errors: { name: string; error: string }[];
  work: StudioWorkDetail;
}> {
  const form = new FormData();
  files.forEach((file) => form.append('files', file));
  form.append('kind', kind);
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}/assets`, { method: 'POST', body: form });
}

export function transcribeStudioVideo(id: string): Promise<{ ok: boolean; status: string; note: string }> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}/transcribe`, { method: 'POST' });
}

export function getStudioImpact(id: string, runId: string): Promise<StudioImpact> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}/impact?run_id=${encodeURIComponent(runId)}`);
}

export function getStudioSample(): Promise<StudioSample> {
  return request('/api/breakdown-studio/sample');
}

export function listBreakdownSkills(): Promise<StudioBreakdownSkillsResponse> {
  return request('/api/breakdown-studio/skills');
}

export function getStudioCapabilities(): Promise<StudioCapabilities> {
  return request('/api/breakdown-studio/capabilities');
}

// ---- 预览 / 运行 ----

export function previewStudioRun(id: string, payload: Record<string, unknown>): Promise<StudioPreview> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}/preview`, json('POST', payload));
}

export function createStudioRun(id: string, payload: Record<string, unknown>, idempotencyKey?: string): Promise<StudioRunDetail> {
  const options = json('POST', payload);
  if (idempotencyKey) options.headers = { ...(options.headers as Record<string, string>), 'Idempotency-Key': idempotencyKey };
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}/runs`, options);
}

export function listStudioRuns(id: string): Promise<{ items: StudioRunSummary[] }> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(id)}/runs`);
}

export function getStudioRun(runId: string): Promise<StudioRunDetail> {
  return request(`/api/breakdown-studio/runs/${encodeURIComponent(runId)}`);
}

export function cancelStudioRun(runId: string): Promise<StudioRunDetail> {
  return request(`/api/breakdown-studio/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' });
}

export function retryStudioRun(runId: string, payload: Record<string, unknown> = {}): Promise<StudioRunDetail> {
  return request(`/api/breakdown-studio/runs/${encodeURIComponent(runId)}/retry`, json('POST', payload));
}

export function rerunStudioItem(runId: string, dimensionId: string): Promise<StudioRunDetail> {
  return request(`/api/breakdown-studio/runs/${encodeURIComponent(runId)}/items/${encodeURIComponent(dimensionId)}/rerun`,
    json('POST', {}));
}

export function compareStudioRuns(workId: string, left: string, right: string): Promise<StudioCompare> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(workId)}/compare?left=${encodeURIComponent(left)}&right=${encodeURIComponent(right)}`);
}

export function exportStudioReport(workId: string, runId: string): Promise<{ markdown: string; filename: string }> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(workId)}/report?run_id=${encodeURIComponent(runId)}`);
}

/** 四块结论 D「可复用 idea」一键送入选题库（幂等）。 */
export function exportStudioIdea(runId: string, payload: { idea_id: string; title?: string; note?: string }): Promise<StudioExport> {
  return request(`/api/breakdown-studio/runs/${encodeURIComponent(runId)}/ideas`, json('POST', payload));
}

// ---- 方案 ----

export function listStudioPlans(): Promise<StudioPlansResponse> {
  return request('/api/breakdown-studio/plans');
}

export function saveStudioPlan(payload: Record<string, unknown>): Promise<StudioPlan> {
  return request('/api/breakdown-studio/plans', json('POST', payload));
}

export function updateStudioPlan(id: string, payload: Record<string, unknown>): Promise<StudioPlan> {
  return request(`/api/breakdown-studio/plans/${encodeURIComponent(id)}`, json('PATCH', payload));
}

export function duplicateStudioPlan(id: string, name?: string): Promise<StudioPlan> {
  return request(`/api/breakdown-studio/plans/${encodeURIComponent(id)}/duplicate`, json('POST', { name }));
}

export function archiveStudioPlan(id: string, archived = true): Promise<StudioPlan> {
  return request(`/api/breakdown-studio/plans/${encodeURIComponent(id)}/archive`, json('POST', { archived }));
}

export function getStudioPlan(id: string): Promise<{ plan: StudioPlan; versions: { version: number; note: string; createdAt: number; snapshot: Record<string, unknown> }[] }> {
  return request(`/api/breakdown-studio/plans/${encodeURIComponent(id)}`);
}

// ---- 成果 ----

export function exportStudioFinding(runId: string, payload: Record<string, unknown>): Promise<StudioExport> {
  return request(`/api/breakdown-studio/runs/${encodeURIComponent(runId)}/exports`, json('POST', payload));
}

export function listStudioWorkExports(workId: string): Promise<{ items: StudioExport[] }> {
  return request(`/api/breakdown-studio/works/${encodeURIComponent(workId)}/exports`);
}

export function listStudioExports(status?: string): Promise<{ items: StudioExport[] }> {
  return request(`/api/breakdown-studio/exports${status ? `?status=${encodeURIComponent(status)}` : ''}`);
}

export function retryStudioExport(id: string): Promise<StudioExport> {
  return request(`/api/breakdown-studio/exports/${encodeURIComponent(id)}/retry`, { method: 'POST' });
}

export function studioAssetUrl(path: string | undefined): string {
  if (!path) return '';
  return `${BASE}${path}`;
}
