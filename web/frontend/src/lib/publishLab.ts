/**
 * 发布工作台（实验版）的展示派生层。
 *
 * 实验页只读：这里不调用任何写接口，只把 `/api/contents` 与 `/api/schedule`
 * 的原始数据整理成「队列 / 需核对 / 周历」三份视图。
 *
 * 三条硬口径：
 * 1. 只有平台稿 status === 'ready'（已定稿）才进入待发布队列；草稿、审核中、
 *    已发布都不入队。旧实现把 draft 也列进待发布，是这次要纠正的 bug。
 * 2. 发布方式只看平台稿自己的证据：有 scheduledStatus 的定时任务才算自动；
 *    普通日历上有日期、账号已登录都不构成「已设定时任务」的证据。只有
 *    scheduledAt、没有任务状态的旧记录标「未确认」。
 * 3. 时间只做展示边界的一次转换：Unix 秒 → 本地日期/时分；缺时间就显示未知，
 *    不按标题或相邻时间补关联。
 */

import type { ContentDocument, ContentVariant, ScheduleItem } from './api';
import { PLATFORM_SPECS, SPEC_BY_ID } from '../types/platform-spec';

export type LabMethod = 'manual' | 'auto' | 'unknown';
export type LabTone = 'neutral' | 'success' | 'draft' | 'progress' | 'danger';
export type LabKind = 'queue' | 'review' | 'auto' | 'plan' | 'published' | 'event';

export interface LabSnapshot {
  title: string;
  body: string;
  tags?: string;
  media: string[];
}

export interface LabEntry {
  id: string;
  kind: LabKind;
  contentId?: string;
  specId?: string;
  platform: string;
  platformName: string;
  /** 「小红书 · 图文」这种可区分同平台多种规格的完整标签 */
  specLabel: string;
  format?: string;
  title: string;
  masterTitle?: string;
  body?: string;
  tags?: string;
  media: string[];
  method?: LabMethod;
  methodLabel?: string;
  /** 平台稿自身的原始状态：draft / ready / published / unknown */
  rawStatus?: string;
  stateLabel: string;
  tone: LabTone;
  scheduledAt?: number;
  scheduledStatus?: string;
  scheduledMessage?: string;
  scheduledAccount?: string;
  snapshot?: LabSnapshot;
  /** 定时后又被编辑：展示的是定时快照，而不是当前稿 */
  currentDiffers?: boolean;
  /** 手动计划日期；时间可能为空，不能凭它虚构具体时刻 */
  planDate?: string;
  planTime?: string;
  /** 周历展示用日期与时间（YYYY-MM-DD / HH:mm） */
  date?: string;
  time?: string;
  actualAt?: number;
  actualDate?: string;
  actualTime?: string;
  sourceLabel: string;
  officialUrl?: string;
  canOpenContent: boolean;
  canOpenPublish: boolean;
  nextStep?: string;
  reviewReason?: string;
  note?: string;
  eventType?: string;
  endDate?: string;
  /** 样稿实际确认只选了日期，未记录具体时刻 */
  actualTimeKnown?: boolean;
}

export interface LabFilter {
  method: 'all' | LabMethod;
  platform: 'all' | string;
}

export interface LabOption<T extends string> {
  value: T;
  label: string;
  count: number;
}

export interface LabModel {
  queue: LabEntry[];
  review: LabEntry[];
  calendar: LabEntry[];
}

const TASK_STATES = ['pending', 'running', 'failed', 'missed', 'done'] as const;
const QUEUE_PLAN_STATUSES = ['idea', 'draft', 'scheduled'] as const;
const FORMAT_LABEL: Record<string, string> = {
  image: '图文',
  video: '视频',
  article: '文章',
  post: '帖子',
};

export const METHOD_LABEL: Record<LabMethod, string> = {
  manual: '手动发布',
  auto: '自动发布',
  unknown: '未确认',
};

const pad2 = (value: number) => String(value).padStart(2, '0');

/** Unix 秒 → 本地日期键。用本地字段而不是 toISOString，避免时区把日期推前/推后。 */
export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function localTimeKey(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatDate(seconds?: number | null): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  return localDateKey(new Date(seconds * 1000));
}

export function formatClock(seconds?: number | null): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  return localTimeKey(new Date(seconds * 1000));
}

/** 自动任务的完整体：2026-12-11 10:00（本地时区）。 */
export function formatDateTime(seconds?: number | null): string {
  const date = formatDate(seconds);
  const time = formatClock(seconds);
  return date ? `${date} ${time}` : '';
}

export function timeZoneLabel(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '本地时区';
  } catch {
    return '本地时区';
  }
}

export function platformNameOf(platform: string): string {
  if (!platform) return '未知平台';
  const spec = PLATFORM_SPECS.find((item) => item.key === platform);
  if (spec) return spec.label.split('·')[0].trim();
  const byLabel = PLATFORM_SPECS.find((item) => item.label.startsWith(platform) || item.label.includes(platform));
  if (byLabel) return byLabel.label.split('·')[0].trim();
  return platform;
}

export function specLabelOf(specId?: string, platform = '', format?: string): string {
  if (specId && SPEC_BY_ID[specId]) return SPEC_BY_ID[specId].label;
  const name = platformNameOf(platform);
  const label = format ? FORMAT_LABEL[format] : '';
  return label && label !== name ? `${name} · ${label}` : name;
}

export function formatLabel(format?: string): string {
  return (format && FORMAT_LABEL[format]) || '形式未知';
}

export function methodLabel(method?: LabMethod): string {
  return method ? METHOD_LABEL[method] : '未确认';
}

function officialUrlOf(specId?: string): string | undefined {
  return (specId && SPEC_BY_ID[specId]?.officialUrl) || undefined;
}

function mediaList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function sameMedia(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function currentDiffersFromSnapshot(variant: ContentVariant): boolean {
  const snapshot = variant.scheduledSnapshot;
  if (!snapshot) return false;
  return snapshot.title !== (variant.title || '')
    || snapshot.body !== (variant.body || '')
    || (snapshot.tags || '') !== (variant.tags || '')
    || !sameMedia(mediaList(snapshot.media), mediaList(variant.media));
}

interface TaskEvidence {
  evidence: boolean;
  reliable: boolean;
  state?: string;
  hasTime: boolean;
}

function taskEvidence(variant: ContentVariant): TaskEvidence {
  const state = typeof variant.scheduledStatus === 'string' ? variant.scheduledStatus : undefined;
  const hasTime = typeof variant.scheduledAt === 'number'
    && Number.isFinite(variant.scheduledAt)
    && variant.scheduledAt > 0;
  if (state && (TASK_STATES as readonly string[]).includes(state)) {
    return { evidence: true, reliable: true, state, hasTime };
  }
  if (state) {
    return { evidence: true, reliable: false, state, hasTime };
  }
  if (hasTime) {
    return { evidence: true, reliable: false, hasTime };
  }
  return { evidence: false, reliable: false, hasTime };
}

interface PlanDate {
  date: string;
  time?: string;
}

function planPriority(item: ScheduleItem): number {
  if (item.status === 'published') return 4;
  if (item.status === 'scheduled') return 3;
  if (item.status === 'draft') return 2;
  return 1;
}

/**
 * 找某个平台稿的人工计划。
 *
 * 只认 content_id + specId 明确对上的排期；旧记录没有 specId 时，只有该内容
 * 恰好只有一个平台稿才使用（否则无法判断属于哪一版，不能猜）。
 */
function findPlan(
  doc: ContentDocument,
  variant: ContentVariant,
  schedule: ScheduleItem[],
  options: { includePublished?: boolean } = {},
): PlanDate | null {
  // 已发布平台稿上的 scheduledAt 是那次定时任务的原计划，同属该平台稿，可靠。
  if (typeof variant.scheduledAt === 'number' && variant.scheduledAt > 0) {
    return { date: formatDate(variant.scheduledAt), time: formatClock(variant.scheduledAt) };
  }
  const statuses: readonly string[] = options.includePublished
    ? [...QUEUE_PLAN_STATUSES, 'published']
    : QUEUE_PLAN_STATUSES;
  const candidates = schedule.filter((item) => (
    item
    && item.kind !== 'event'
    && item.content_id === doc.id
    && Boolean(item.date)
    && statuses.includes(item.status)
  ));
  let matched = candidates.filter((item) => item.specId === variant.specId);
  if (!matched.length && (doc.variants?.length ?? 0) === 1) {
    matched = candidates.filter((item) => !item.specId);
  }
  if (!matched.length) return null;
  matched.sort((left, right) => (
    planPriority(right) - planPriority(left)
    || right.date.localeCompare(left.date)
    || (right.time || '').localeCompare(left.time || '')
  ));
  const chosen = matched[0];
  return { date: chosen.date, time: chosen.time || undefined };
}

function variantTitle(doc: ContentDocument, variant: ContentVariant): string {
  return (variant.title || '').trim() || (doc.master?.title || doc.title || '').trim() || '未命名平台稿';
}

function baseEntry(doc: ContentDocument, variant: ContentVariant): Omit<LabEntry, 'id' | 'kind' | 'stateLabel' | 'tone' | 'sourceLabel'> {
  const platform = variant.platform || '';
  return {
    contentId: doc.id,
    specId: variant.specId,
    platform,
    platformName: platformNameOf(platform),
    specLabel: specLabelOf(variant.specId, platform, variant.format),
    format: variant.format,
    rawStatus: variant.status,
    title: variantTitle(doc, variant),
    masterTitle: doc.master?.title || doc.title || '',
    body: variant.body || '',
    tags: variant.tags || '',
    media: mediaList(variant.media),
    scheduledAt: typeof variant.scheduledAt === 'number' ? variant.scheduledAt : undefined,
    scheduledStatus: variant.scheduledStatus,
    scheduledMessage: variant.scheduledMessage,
    scheduledAccount: variant.scheduledAccount,
    snapshot: variant.scheduledSnapshot
      ? {
        title: variant.scheduledSnapshot.title,
        body: variant.scheduledSnapshot.body,
        tags: variant.scheduledSnapshot.tags,
        media: mediaList(variant.scheduledSnapshot.media),
      }
      : undefined,
    currentDiffers: currentDiffersFromSnapshot(variant),
    officialUrl: officialUrlOf(variant.specId),
    canOpenContent: true,
    canOpenPublish: true,
  };
}

function queueState(evidence: TaskEvidence): { label: string; tone: LabTone; nextStep: string } {
  if (evidence.reliable && evidence.state) {
    if (evidence.state === 'failed') {
      return {
        label: '需处理 · 发布失败',
        tone: 'danger',
        nextStep: '先到平台后台核对是否已经发出；失败原因见详情，不要直接重复排期。',
      };
    }
    if (evidence.state === 'missed') {
      return {
        label: '需处理 · 错过执行',
        tone: 'danger',
        nextStep: '先到平台后台核对是否已经发出；FollvKit 未运行导致的错过不会自动补发。',
      };
    }
    if (evidence.state === 'running') {
      return {
        label: '正在自动发布',
        tone: 'progress',
        nextStep: '任务正在执行，等待结果；不要重复提交同一条平台稿。',
      };
    }
    if (evidence.state === 'pending' && !evidence.hasTime) {
      return {
        label: '需处理 · 缺少执行时间',
        tone: 'danger',
        nextStep: '定时任务缺少执行时间，先到原发布中心核对原始任务，再决定是否重新安排。',
      };
    }
    return {
      label: '待自动发布',
      tone: 'progress',
      nextStep: '到点会自动执行；失败或错过时再到原发布中心核对。',
    };
  }
  if (evidence.evidence) {
    return {
      label: '待发布 · 方式未确认',
      tone: 'draft',
      nextStep: '旧记录只有排期时间、没有可靠的任务状态；先回内容编辑页核对该版是否已设定时任务。',
    };
  }
  return {
    label: '待人工发布',
    tone: 'draft',
    nextStep: '领取材料后到官方页发布，再回原发布中心登记发布结果。',
  };
}

function makeQueueEntry(
  doc: ContentDocument,
  variant: ContentVariant,
  plan: PlanDate | null,
): LabEntry {
  const evidence = taskEvidence(variant);
  const state = queueState(evidence);
  const method: LabMethod = evidence.reliable ? 'auto' : evidence.evidence ? 'unknown' : 'manual';
  return {
    ...baseEntry(doc, variant),
    id: `${doc.id}::${variant.specId}`,
    kind: 'queue',
    method,
    methodLabel: methodLabel(method),
    stateLabel: state.label,
    tone: state.tone,
    nextStep: state.nextStep,
    planDate: plan?.date,
    planTime: plan?.time,
    date: method === 'auto' && evidence.hasTime ? formatDate(variant.scheduledAt) : undefined,
    time: method === 'auto' && evidence.hasTime ? formatClock(variant.scheduledAt) : undefined,
    sourceLabel: '平台稿',
  };
}

function reviewReasonOf(
  variant: ContentVariant,
  evidence: TaskEvidence,
): { reason: string; stateLabel: string; tone: LabTone } | null {
  const status: string = variant.status || 'unknown';
  const excluded = Boolean((variant as { excludedFromQueue?: boolean }).excludedFromQueue);
  if (status === 'ready' && evidence.reliable && evidence.state === 'done') {
    return {
      reason: '任务已完成，但平台稿仍是「待发布」',
      stateLabel: '需核对 · 任务已完成但稿件未归档',
      tone: 'danger',
    };
  }
  if (status === 'published' && evidence.reliable && ['pending', 'running'].includes(evidence.state || '')) {
    return {
      reason: '平台稿已发布，却还挂着待执行/执行中的定时任务',
      stateLabel: '需核对 · 已发布仍有待执行任务',
      tone: 'danger',
    };
  }
  if (status === 'published' && evidence.evidence && ['failed', 'missed'].includes(evidence.state || '')) {
    return {
      reason: '平台稿已发布，但定时任务记录为失败/错过',
      stateLabel: '需核对 · 已发布但任务有失败记录',
      tone: 'danger',
    };
  }
  if (status === 'draft' && evidence.evidence) {
    return {
      reason: evidence.reliable ? '草稿状态却挂着定时任务' : '草稿状态只有排期时间、缺少任务状态',
      stateLabel: '需核对 · 草稿残留定时任务',
      tone: 'danger',
    };
  }
  if (status === 'unknown' && evidence.evidence) {
    return {
      reason: '平台稿状态不明，但存在定时任务记录',
      stateLabel: '需核对 · 状态与任务不一致',
      tone: 'danger',
    };
  }
  if (excluded && evidence.evidence) {
    return {
      reason: '平台稿已移出发布队列，但定时任务记录仍在',
      stateLabel: '需核对 · 已移出但仍有任务',
      tone: 'danger',
    };
  }
  if (status === 'empty' && evidence.evidence) {
    return {
      reason: '平台稿尚未创建，但存在定时任务记录',
      stateLabel: '需核对 · 空稿件有定时任务',
      tone: 'danger',
    };
  }
  return null;
}

function makeReviewEntry(
  doc: ContentDocument,
  variant: ContentVariant,
  evidence: TaskEvidence,
  reason: { reason: string; stateLabel: string; tone: LabTone },
): LabEntry {
  const method: LabMethod = evidence.reliable ? 'auto' : 'unknown';
  return {
    ...baseEntry(doc, variant),
    id: `review::${doc.id}::${variant.specId}`,
    kind: 'review',
    method,
    methodLabel: methodLabel(method),
    stateLabel: reason.stateLabel,
    tone: reason.tone,
    reviewReason: reason.reason,
    nextStep: '先核对原始状态；实验版不会取消、重建或重试定时任务，处理请回原发布中心。',
    sourceLabel: '平台稿 · 状态与任务不一致',
    date: evidence.hasTime ? formatDate(variant.scheduledAt) : undefined,
    time: evidence.hasTime ? formatClock(variant.scheduledAt) : undefined,
  };
}

function queueSortValue(entry: LabEntry): number {
  if (typeof entry.scheduledAt === 'number' && entry.scheduledAt > 0) return entry.scheduledAt * 1000;
  if (entry.planDate) {
    const parsed = new Date(`${entry.planDate}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed.getTime();
  }
  return Number.POSITIVE_INFINITY;
}

function sortQueue(entries: LabEntry[]): LabEntry[] {
  return [...entries].sort((left, right) => {
    const leftValue = queueSortValue(left);
    const rightValue = queueSortValue(right);
    // 未排期是 Infinity：Infinity - 有限值仍是 Infinity，不能再拿差值做判断。
    if (leftValue === Number.POSITIVE_INFINITY) {
      return rightValue === Number.POSITIVE_INFINITY
        ? left.title.localeCompare(right.title, 'zh-CN')
        : 1;
    }
    if (rightValue === Number.POSITIVE_INFINITY) return -1;
    if (leftValue !== rightValue) return leftValue - rightValue;
    return left.title.localeCompare(right.title, 'zh-CN');
  });
}

/** 只从平台稿状态派生队列：ready 才入队，其余有任务证据的进「需核对」。 */
export function buildQueue(docs: ContentDocument[], schedule: ScheduleItem[]): { queue: LabEntry[]; review: LabEntry[] } {
  const queue: LabEntry[] = [];
  const review: LabEntry[] = [];
  for (const doc of docs) {
    if (!doc || doc.error) continue;
    for (const variant of doc.variants || []) {
      if (!variant || !variant.specId) continue;
      const evidence = taskEvidence(variant);
      const excluded = Boolean((variant as { excludedFromQueue?: boolean }).excludedFromQueue);
      if (excluded && !evidence.evidence) continue;
      const reason = reviewReasonOf(variant, evidence);
      if (reason) {
        review.push(makeReviewEntry(doc, variant, evidence, reason));
        continue;
      }
      if (variant.status !== 'ready') continue;
      if (excluded && evidence.evidence) {
        // 移出队列却仍有任务：reviewReasonOf 已经兜住；这里保持可读的兜底。
        review.push(makeReviewEntry(doc, variant, evidence, {
          reason: '平台稿已移出发布队列，但定时任务记录仍在',
          stateLabel: '需核对 · 已移出但仍有任务',
          tone: 'danger',
        }));
        continue;
      }
      queue.push(makeQueueEntry(doc, variant, findPlan(doc, variant, schedule)));
    }
  }
  return { queue: sortQueue(queue), review: sortQueue(review) };
}

export function filterQueue(queue: LabEntry[], filter: LabFilter): LabEntry[] {
  return queue.filter((entry) => (
    (filter.method === 'all' || entry.method === filter.method)
    && (filter.platform === 'all' || entry.platform === filter.platform)
  ));
}

export function availableMethods(queue: LabEntry[]): LabOption<LabMethod>[] {
  const order: LabMethod[] = ['manual', 'auto', 'unknown'];
  return order
    .map((value) => ({
      value,
      label: METHOD_LABEL[value],
      count: queue.filter((entry) => entry.method === value).length,
    }))
    .filter((option) => option.count > 0);
}

export function availablePlatforms(queue: LabEntry[]): LabOption<string>[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const entry of queue) {
    if (!entry.platform) continue;
    const current = counts.get(entry.platform);
    if (current) current.count += 1;
    else counts.set(entry.platform, { label: entry.platformName, count: 1 });
  }
  return [...counts.entries()]
    .map(([value, item]) => ({ value, label: item.label, count: item.count }))
    .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN'));
}

export function isFilterActive(filter: LabFilter): boolean {
  return filter.method !== 'all' || filter.platform !== 'all';
}

/** 表格「计划发布时间」：自动任务给完整日期时分，手动只给已定日期，不补时刻。 */
export function plannedTimeText(entry: LabEntry): string {
  if (entry.kind === 'auto') return entry.date ? `${entry.date}${entry.time ? ` ${entry.time}` : ''}` : '时间未知';
  if (entry.kind === 'published') {
    const actual = entry.actualDate || entry.date;
    return actual ? `${actual}${entry.actualTime ? ` ${entry.actualTime}` : ''}` : '时间未知';
  }
  if (entry.kind === 'plan' || entry.kind === 'event') {
    return entry.date ? `${entry.date}${entry.time ? ` ${entry.time}` : ''}` : '未定日期';
  }
  if (entry.method === 'auto') {
    if (typeof entry.scheduledAt === 'number' && entry.scheduledAt > 0) return formatDateTime(entry.scheduledAt);
    if (entry.date) return `${entry.date}${entry.time ? ` ${entry.time}` : ''}`;
    return '执行时间未知';
  }
  if (entry.method === 'unknown') {
    if (typeof entry.scheduledAt === 'number' && entry.scheduledAt > 0) return formatDateTime(entry.scheduledAt);
    return '时间未知';
  }
  if (entry.planDate) return `${entry.planDate}${entry.planTime ? ` ${entry.planTime}` : ''}`;
  return '未排期';
}

export function plannedTimeHint(entry: LabEntry): string {
  if (entry.kind === 'auto' || entry.method === 'auto') {
    return typeof entry.scheduledAt === 'number' && entry.scheduledAt > 0
      ? `应用本地时区 ${timeZoneLabel()}`
      : '缺少执行时间';
  }
  if (entry.method === 'unknown') return '方式未确认，时间仅作参考';
  if (entry.planDate && !entry.planTime) return '只定了日期，未定具体时刻';
  if (!entry.planDate && entry.kind === 'queue') return '给稿子定日期后再安排';
  return '';
}

export function taskStatusText(entry: LabEntry): string {
  if (!entry.scheduledStatus) return entry.method === 'manual' ? '无定时任务（人工发布）' : '任务状态未知';
  const labels: Record<string, string> = {
    pending: '等待执行',
    running: '执行中',
    failed: '失败',
    missed: '错过',
    done: '已完成',
  };
  return labels[entry.scheduledStatus] || entry.scheduledStatus;
}

function dateRange(start: string, end: string, cap = 31): string[] {
  const first = new Date(`${start}T12:00:00`);
  const last = new Date(`${end || start}T12:00:00`);
  if (Number.isNaN(first.getTime()) || Number.isNaN(last.getTime())) return start ? [start] : [];
  const dates: string[] = [];
  const cursor = new Date(first);
  while (cursor <= last && dates.length < cap) {
    dates.push(localDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

function findVariant(doc: ContentDocument | undefined, specId: string, platform: string): ContentVariant | undefined {
  if (!doc) return undefined;
  const variants = doc.variants || [];
  if (specId) return variants.find((variant) => variant.specId === specId);
  const samePlatform = variants.filter((variant) => platformNameOf(variant.platform) === platform || variant.platform === platform);
  return samePlatform.length === 1 ? samePlatform[0] : undefined;
}

function planLookup(
  doc: ContentDocument | undefined,
  specId: string,
  platform: string,
  schedule: ScheduleItem[],
): PlanDate | null {
  if (!doc) return null;
  const variant = findVariant(doc, specId, platform);
  if (!variant) return null;
  return findPlan(doc, variant, schedule, { includePublished: true });
}

/**
 * 周历条目：自动任务、手动计划、创作中暂定、已发布、独立历史、平台活动。
 *
 * 防重复：
 * - 已发布改用发布记录的实际日期；同平台稿的旧计划条不再单独出现。
 * - 自动任务以平台稿 scheduledAt 为准；_schedule.json 里同一条目的镜像跳过。
 * - 同一平台稿的多条计划只保留一条（跨周改期不显示成两次）。
 */
export function buildCalendar(
  docs: ContentDocument[],
  schedule: ScheduleItem[],
  queue: LabEntry[],
): LabEntry[] {
  const docsById = new Map(docs.filter((doc) => doc && !doc.error).map((doc) => [doc.id, doc]));
  const publishedKeys = new Set<string>();
  const out: LabEntry[] = [];

  for (const doc of docs) {
    if (!doc || doc.error) continue;
    for (const publication of doc.publications || []) {
      if (!publication || publication.status !== 'published') continue;
      const specId = publication.specId || '';
      if (specId) publishedKeys.add(`${doc.id}::${specId}`);
      const variant = findVariant(doc, specId, publication.platform);
      const at = typeof publication.at === 'number' && publication.at > 0 ? publication.at : 0;
      const actualDate = at ? formatDate(at) : '';
      if (!actualDate) continue;
      const snapshot = publication.snapshot;
      const title = (snapshot?.title || variant?.title || doc.master?.title || doc.title || '').trim() || '未命名发布记录';
      const platform = variant?.platform || publication.platform || '';
      const plan = planLookup(doc, specId, platform, schedule);
      const matchedSpec = specId || variant?.specId;
      const timeKnown = (publication as { timeKnown?: boolean }).timeKnown !== false;
      out.push({
        id: `pub:${doc.id}:${publication.id}`,
        kind: 'published',
        contentId: doc.id,
        specId: matchedSpec,
        platform,
        platformName: platformNameOf(platform),
        specLabel: specLabelOf(matchedSpec, platform, variant?.format || publication.format),
        format: variant?.format || publication.format,
        title,
        masterTitle: doc.master?.title || doc.title || '',
        body: snapshot?.body ?? '',
        tags: snapshot?.tags || '',
        media: mediaList(snapshot?.media),
        method: 'manual',
        methodLabel: '人工记录',
        stateLabel: '已发布',
        tone: 'success',
        date: actualDate,
        time: timeKnown ? formatClock(at) : undefined,
        actualAt: at,
        actualDate,
        actualTime: timeKnown ? formatClock(at) : undefined,
        actualTimeKnown: timeKnown,
        planDate: plan?.date,
        planTime: plan?.time,
        sourceLabel: matchedSpec ? '稿件发布记录' : '历史记录 · 平台版本未知',
        officialUrl: undefined,
        canOpenContent: Boolean(matchedSpec),
        canOpenPublish: false,
        nextStep: '这是已发生的发布记录，只读；实际发布时间以这里为准，原计划日期仅作保留。',
      });
    }
  }

  const autoByKey = new Map<string, LabEntry>();
  const autoQueue = queue.filter((entry) => entry.method === 'auto');
  for (const entry of autoQueue) {
    if (!entry.contentId || !entry.specId) continue;
    const key = `${entry.contentId}::${entry.specId}`;
    const date = typeof entry.scheduledAt === 'number' ? formatDate(entry.scheduledAt) : '';
    if (!date) continue;
    const item: LabEntry = {
      ...entry,
      id: `cal-auto:${entry.id}`,
      kind: 'auto',
      date,
      time: formatClock(entry.scheduledAt),
      stateLabel: entry.stateLabel,
      sourceLabel: '平台稿 · 定时任务',
    };
    autoByKey.set(key, item);
    out.push(item);
  }

  const plans = new Map<string, { entry: LabEntry; priority: number }>();
  for (const item of schedule) {
    if (!item || !item.date) continue;
    if (item.kind === 'event') {
      const dates = dateRange(item.date, item.end_date || item.date);
      for (const date of dates) {
        out.push({
          id: `event:${item.id}:${date}`,
          kind: 'event',
          platform: item.platform || '',
          platformName: platformNameOf(item.platform || ''),
          specLabel: '平台活动',
          title: item.title || '平台活动',
          body: item.note || '',
          media: [],
          stateLabel: '平台活动',
          tone: 'neutral',
          date,
          time: item.time || undefined,
          endDate: item.end_date || undefined,
          eventType: item.event_type || '平台活动',
          sourceLabel: '平台活动',
          canOpenContent: false,
          canOpenPublish: false,
          nextStep: '平台活动只是日历参考，不是稿件，也不进入待发布队列。',
          note: item.note || '',
        });
      }
      continue;
    }

    const contentId = item.content_id || '';
    const specId = item.specId || '';
    const key = contentId ? `${contentId}::${specId}` : '';
    if (contentId && specId && publishedKeys.has(key)) continue;
    const doc = contentId ? docsById.get(contentId) : undefined;
    const variant = findVariant(doc, specId, item.platform || '');
    const title = (variant?.title || item.title || doc?.master?.title || doc?.title || '').trim() || '未命名计划';
    const platform = variant?.platform || item.platform || '';
    const matchedSpec = specId || variant?.specId;
    const sourceLabel = contentId ? '日历计划' : '独立历史记录 · 未关联稿件';

    if (item.status === 'published') {
      out.push({
        id: `schedule-pub:${item.id}`,
        kind: 'published',
        contentId: contentId || undefined,
        specId: matchedSpec,
        platform,
        platformName: platformNameOf(platform),
        specLabel: specLabelOf(matchedSpec, platform, variant?.format || item.format),
        format: variant?.format || item.format,
        title,
        body: variant?.body || item.note || '',
        tags: variant?.tags || '',
        media: mediaList(variant?.media),
        method: 'manual',
        methodLabel: '人工记录',
        stateLabel: '已发布',
        tone: 'success',
        date: item.date,
        time: item.time || undefined,
        actualDate: item.date,
        actualTime: item.time || undefined,
        actualTimeKnown: Boolean(item.time),
        sourceLabel,
        canOpenContent: Boolean(doc),
        canOpenPublish: false,
        nextStep: '独立历史记录按原始日期展示；没有可靠关联时不伪造稿件入口。',
      });
      continue;
    }

    if (!(QUEUE_PLAN_STATUSES as readonly string[]).includes(item.status)) continue;
    if (autoByKey.has(key)) {
      // 自动任务以平台稿 scheduledAt 为准，日历里的镜像记录跳过。
      continue;
    }

    const draftPlan = variant ? variant.status === 'draft' || variant.status === 'empty' : item.status !== 'scheduled';
    const stateLabel = draftPlan ? '创作中 · 暂定' : '手动计划';
    const planEntry: LabEntry = {
      id: `plan:${item.id}`,
      kind: 'plan',
      contentId: contentId || undefined,
      specId: matchedSpec,
      platform,
      platformName: platformNameOf(platform),
      specLabel: specLabelOf(matchedSpec, platform, variant?.format || item.format),
      format: variant?.format || item.format,
      title,
      masterTitle: doc?.master?.title || doc?.title || '',
      body: variant?.body || item.note || '',
      tags: variant?.tags || '',
      media: mediaList(variant?.media),
      method: draftPlan ? 'unknown' : 'manual',
      methodLabel: draftPlan ? '未定稿' : '手动发布',
      stateLabel,
      tone: draftPlan ? 'draft' : 'neutral',
      date: item.date,
      time: item.time || undefined,
      planDate: item.date,
      planTime: item.time || undefined,
      sourceLabel,
      officialUrl: officialUrlOf(matchedSpec),
      canOpenContent: Boolean(doc),
      canOpenPublish: false,
      nextStep: draftPlan
        ? '这篇还在创作中，计划日期只是暂定；定稿后才进入待发布。'
        : '手动计划日期只是计划，不代表已设自动任务；发布时间以实际登记为准。',
      note: item.note || '',
    };
    if (!contentId) {
      out.push(planEntry);
      continue;
    }
    const priority = planPriority(item);
    const existing = plans.get(key);
    if (!existing
      || priority > existing.priority
      || (priority === existing.priority && (planEntry.planDate || '') > (existing.entry.planDate || ''))) {
      plans.set(key, { entry: planEntry, priority });
    }
  }
  for (const item of plans.values()) out.push(item.entry);

  return out.sort((left, right) => (
    (left.date || '').localeCompare(right.date || '')
    || (left.time || '99:99').localeCompare(right.time || '99:99')
    || left.title.localeCompare(right.title, 'zh-CN')
  ));
}

export function buildLabModel(docs: ContentDocument[], schedule: ScheduleItem[]): LabModel {
  const { queue, review } = buildQueue(docs, schedule);
  return { queue, review, calendar: buildCalendar(docs, schedule, queue) };
}

/** 周历条目上的一行标签：自动任务和手动计划用不同文字，不混成同一种。 */
export function calendarKindLabel(entry: LabEntry): string {
  if (entry.kind === 'event') return entry.eventType || '平台活动';
  if (entry.kind === 'auto') {
    const prefix = entry.time ? `${entry.time} · ` : '';
    return `${prefix}自动任务${entry.tone === 'danger' ? ' · 需处理' : ''}${entry.time ? '' : ' · 时间未知'}`;
  }
  if (entry.kind === 'published') return entry.time ? `${entry.time} · 已发布` : '已发布';
  if (entry.kind === 'plan') return entry.stateLabel;
  return entry.stateLabel;
}

/** 把某一天所在的周一算出来；周历始终从周一开始。 */
export function mondayOf(date: Date): string {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  copy.setDate(copy.getDate() - ((copy.getDay() + 6) % 7));
  return localDateKey(copy);
}

export function addDays(dateKey: string, days: number): string {
  const date = new Date(`${dateKey}T12:00:00`);
  if (Number.isNaN(date.getTime())) return dateKey;
  date.setDate(date.getDate() + days);
  return localDateKey(date);
}

/** 周一 + offset 的日期，给周历铺 7 格用。 */
export function weekDates(monday: string): string[] {
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

export function calendarDateLabel(dateKey: string): string {
  const date = new Date(`${dateKey}T12:00:00`);
  if (Number.isNaN(date.getTime())) return dateKey;
  return `周${'一二三四五六日'[((date.getDay() + 6) % 7)]} ${dateKey.slice(5)}`;
}
