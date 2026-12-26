/**
 * 单人运营工作台的只读派生层。
 *
 * 输入只有各模块已经落盘的正式记录；这里不写任何接口、不生成待办、
 * 不按标题或相近日期拼上下游关联。所有“现在该做什么”的判断都是
 * 纯函数，固定 now 后结果稳定，便于单测和验收。
 *
 * 口径摘要：
 * - 发现 / 策划 共用同一个储备缺口；只有配置了运营目标和周期才计算缺口。
 * - 创作看平台稿版本：临近计划日仍缺必需成品、待复核、或可续做的草稿。
 * - 发布只认已定稿（variant.status === 'ready'）且计划日已到的版本；
 *   未定稿的计划留在创作端，发布端不生成空任务。
 * - 复盘只认可信发布记录 + 用户配置的复盘周期；未配置时只报事实。
 */

import type {
  AnalyticsPlatform,
  ContentDocument,
  ContentVariant,
  Idea,
  PublishingPolicy,
  ScheduleItem,
} from '../api';
import { SPEC_BY_ID } from '../../types/platform-spec';

// ---- 日期 -----------------------------------------------------------------

const pad2 = (value: number) => String(value).padStart(2, '0');

/** 本地日历日期键。不能用 toISOString：UTC 零点会把「今天」推成昨天/明天。 */
export function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 日期键 → 本地当天 12:00，避开夏令时切换的零点。 */
export function parseDateKey(key: string): Date {
  return new Date(`${key}T12:00:00`);
}

/** 在日期键上加减自然日；跨月、跨年由 Date 处理。 */
export function addDays(key: string, days: number): string {
  const date = parseDateKey(key);
  date.setDate(date.getDate() + days);
  return dateKey(date);
}

/** 日期键之间相差的自然日数（a - b）。用 UTC 数字段计算，避开时区/夏令时。 */
export function diffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(ay, (am || 1) - 1, ad || 1) - Date.UTC(by, (bm || 1) - 1, bd || 1)) / 86400000);
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function weekdayLabel(key: string): string {
  return WEEKDAYS[parseDateKey(key).getDay()];
}

export function monthDayLabel(key: string): string {
  const date = parseDateKey(key);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 列表用：今天 / 明天 / 周五 / 12月14日（跨年补年份）。 */
export function relativeDayLabel(key: string, today: string): string {
  const delta = diffDays(key, today);
  if (delta === 0) return '今天';
  if (delta === 1) return '明天';
  if (delta === -1) return '昨天';
  if (delta > 1 && delta < 7) return weekdayLabel(key);
  const date = parseDateKey(key);
  const sameYear = key.slice(0, 4) === today.slice(0, 4);
  return sameYear
    ? `${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 顶部日期：12月10日 周四。 */
export function headerDateLabel(key: string): string {
  return `${monthDayLabel(key)} ${weekdayLabel(key)}`;
}

// ---- 数据形状 -------------------------------------------------------------

export type Availability = 'ready' | 'loading' | 'stale' | 'unavailable';
export type SourceKey = 'ideas' | 'contents' | 'schedule' | 'policy' | 'analytics';
export type CapabilityState = 'ready' | 'not_configured' | 'unavailable';

export interface SourceSlice<T> {
  records: T;
  availability: Availability;
  /** 上一次成功读取的时间（毫秒）。失败时保留旧时间，界面据此显示“更新于”。 */
  asOf: number | null;
  error?: string;
}

export interface GoalPlan {
  /** 目标单位：平台稿 / 选题。 */
  unit: 'platform-post' | 'idea';
  target: number;
  /** 周期起止，含首尾，YYYY-MM-DD。 */
  periodStart: string;
  periodEnd: string;
  /**
   * 一条选题能覆盖几个平台稿位。
   * 未设置时无法判断候选是否足够，界面只报候选数，不转成“够/不够”。
   */
  slotsPerIdea?: number | null;
}

/** 复盘周期规则。当前正式接口未提供，只有隔离 fixture 会注入。 */
export interface ReviewRule {
  id: string;
  /** 平台 key；不填表示所有平台共用。 */
  platform?: string;
  /** 发布后第几天到期；同一记录的下一轮按同一周期继续。 */
  periodDays: number;
}

/** 某一轮复盘已经完成。periodIndex 从 1 开始。 */
export interface ReviewCompletion {
  publicationId: string;
  contentId: string;
  specId?: string;
  periodIndex: number;
  completedAt: string;
}

export interface WorkbenchData {
  now: Date;
  ideas: SourceSlice<Idea[]>;
  contents: SourceSlice<ContentDocument[]>;
  schedule: SourceSlice<ScheduleItem[]>;
  policy: SourceSlice<PublishingPolicy | null>;
  analytics: SourceSlice<AnalyticsPlatform[]>;
  /** null = 未设置运营目标。 */
  goal: GoalPlan | null;
  goalState: CapabilityState;
  /** null = 复盘规则未接入。 */
  reviewRules: ReviewRule[] | null;
  reviewState: CapabilityState;
  reviewCompletions: ReviewCompletion[];
}

// ---- 输出形状 -------------------------------------------------------------

export type Stage = 'discover' | 'plan' | 'create' | 'publish' | 'review';
export const STAGE_ORDER: Stage[] = ['discover', 'plan', 'create', 'publish', 'review'];
export const STAGE_LABEL: Record<Stage, string> = {
  discover: '发现',
  plan: '策划',
  create: '创作',
  publish: '发布',
  review: '复盘',
};

export type ActionKind =
  | 'open-trends'
  | 'open-ideas'
  | 'open-content'
  | 'open-publish'
  | 'open-calendar'
  | 'expand-review'
  | 'retry';

export interface WorkAction {
  kind: ActionKind;
  label: string;
  contentId?: string;
  specId?: string;
  date?: string;
  /** retry 时只重试这一路来源。 */
  source?: SourceKey;
}

export type Tone = 'danger' | 'warn' | 'neutral' | 'success' | 'progress';

export interface WorkItem {
  id: string;
  stage: Stage;
  /** 业务对象标题，如《…》。 */
  title: string;
  /** 一条业务事实，短句。 */
  fact: string;
  /** 为什么现在处理。 */
  reason: string;
  action: WorkAction;
  /** 1 逾期；2 今天；3 未来七天；4 常规；5 兜底（仅继续上次编辑）。 */
  tier: 1 | 2 | 3 | 4 | 5;
  tone: Tone;
  dueDate?: string | null;
  /** 稳定对象 ID：实体 + 规格 + 动作身份。 */
  objectId: string;
  affectsPublish: boolean;
  /** 无目标时，发现/策划只作为可做的入口，不参与首项竞争。 */
  topEligible: boolean;
}

export interface ReviewItem {
  id: string;
  publicationId: string;
  contentId: string;
  specId: string;
  title: string;
  platform: string;
  platformName: string;
  publishedDate: string;
  dueDate: string;
  periodDays: number;
  periodIndex: number;
  hasUrl: boolean;
  url?: string;
  /** true=指标可读；false=账号未登录/源不可用；null=未核实。 */
  metricsAvailable: boolean | null;
}

export interface GoalFact {
  configured: boolean;
  unit: 'platform-post' | 'idea';
  target: number;
  planned: number;
  gap: number;
  candidates: number;
  /** null = 未设置候选覆盖，不能判断够不够。 */
  candidateCapacity: number | null;
  sufficient: boolean | null;
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  gapUnit: string;
}

export interface RowView {
  stage: Stage;
  label: string;
  items: WorkItem[];
  /** 没有可执行事项时的事实句；undefined 表示用默认空态。 */
  emptyText?: string;
  /** unavailable 时不要显示 0。 */
  state: 'ready' | 'partial' | 'unavailable' | 'loading';
  retrySource?: SourceKey;
}

export interface DayEntry {
  id: string;
  title: string;
  platform: string;
  platformName: string;
  specLabel: string;
  statusLabel: string;
  tone: Tone;
  time?: string;
  contentId?: string;
  specId?: string;
  date: string;
  action: WorkAction;
  kind: 'plan' | 'scheduled' | 'published' | 'event';
}

export interface DayGroup {
  id: string;
  title: string;
  contentId?: string;
  entries: DayEntry[];
  statusLabel: string;
  tone: Tone;
  time?: string;
  platformSummary: string;
}

export interface DayView {
  date: string;
  weekday: string;
  isToday: boolean;
  groups: DayGroup[];
  total: number;
}

export interface WorkbenchView {
  tasks: WorkItem[];
  recent: WorkItem[];
  candidateCount: number;
  today: string;
  nowLabel: string;
  current: WorkItem | null;
  currentNote: string;
  rows: RowView[];
  days: DayView[];
  windowLabel: string;
  goal: GoalFact | null;
  reviewItems: ReviewItem[];
  partial: boolean;
  failedSources: SourceKey[];
  stale: boolean;
  asOf: number | null;
  /** 所有必需来源都已核实，且没有待处理事项。 */
  allClear: boolean;
}

// ---- 小工具 ---------------------------------------------------------------

const PLATFORM_NAMES: Record<string, string> = {
  xiaohongshu: '小红书',
  douyin: '抖音',
  kuaishou: '快手',
  'weixin-channels': '视频号',
  'wechat-oa': '公众号',
  zhihu: '知乎',
  juejin: '掘金',
  toutiao: '今日头条',
  bilibili: 'B站',
  'twitter-x': 'X',
};

const FORMAT_NAMES: Record<string, string> = {
  image: '图文',
  video: '视频',
  article: '文章',
  post: '帖子',
};

export function platformName(platform: string): string {
  return PLATFORM_NAMES[platform] || platform || '未知平台';
}

export function formatName(format: string): string {
  return FORMAT_NAMES[format] || format || '形式未知';
}

export function specLabel(specId: string, platform = '', format = ''): string {
  const spec = SPEC_BY_ID[specId];
  if (spec?.label) return spec.label;
  if (!platform) return specId || '未知规格';
  return `${platformName(platform)} · ${formatName(format)}`;
}

function mediaOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function variantTitle(doc: ContentDocument, variant: ContentVariant): string {
  return (variant.title || '').trim()
    || (doc.master?.title || doc.title || '').trim()
    || '未命名平台稿';
}

function docTitle(doc: ContentDocument): string {
  return (doc.master?.title || doc.title || '').trim() || '未命名内容';
}

function localSecondsDate(seconds: number): string {
  return dateKey(new Date(seconds * 1000));
}

function localSecondsTime(seconds: number): string {
  const date = new Date(seconds * 1000);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function statusLabel(status: string): string {
  if (status === 'ready') return '已定稿';
  if (status === 'published') return '已发布';
  if (status === 'empty') return '空稿';
  if (status === 'draft') return '草稿';
  return '状态未核实';
}

function requiredMediaLabel(format: string): string {
  if (format === 'video') return '缺成片';
  if (format === 'image') return '缺配图';
  if (format === 'article' || format === 'post') return '缺封面';
  return '缺必需成品';
}

// ---- 版本事实 -------------------------------------------------------------

interface PlanFact {
  date: string;
  time?: string;
  status: string;
  scheduleId: string;
}

interface TaskFact {
  status: 'pending' | 'running' | 'failed' | 'missed' | 'done';
  at: number | null;
  message: string;
}

interface PublicationFact {
  id: string;
  at: number;
  platform: string;
  specId: string;
  title: string;
  url: string;
}

interface VersionFact {
  key: string;
  contentId: string;
  contentTitle: string;
  specId: string;
  platform: string;
  platformName: string;
  specLabel: string;
  format: string;
  status: string;
  title: string;
  needsReview: boolean;
  mediaCount: number;
  mediaRequired: boolean;
  hasBody: boolean;
  missingDeliverable: boolean;
  missingLabel: string;
  updated: number;
  plan: PlanFact | null;
  task: TaskFact | null;
  publication: PublicationFact | null;
}

const PLAN_STATUS_PRIORITY: Record<string, number> = {
  published: 4, scheduled: 3, draft: 2, idea: 1,
};

/**
 * 只按稳定键找计划：content_id + specId。
 * 旧记录没有 specId 时，仅当这篇内容只有一个平台稿才接受；
 * 多平台时不能判断这条计划属于哪一版，宁可留空。
 */
function findPlan(doc: ContentDocument, variant: ContentVariant, schedule: ScheduleItem[]): PlanFact | null {
  const candidates = schedule.filter((item) => (
    item
    && item.kind !== 'event'
    && item.content_id === doc.id
    && Boolean(item.date)
    && (!item.specId || item.specId === variant.specId)
  ));
  let matched = candidates.filter((item) => item.specId === variant.specId);
  if (!matched.length && (doc.variants?.length ?? 0) === 1) {
    matched = candidates.filter((item) => !item.specId);
  }
  if (!matched.length) return null;
  matched.sort((left, right) => (
    (PLAN_STATUS_PRIORITY[right.status] || 0) - (PLAN_STATUS_PRIORITY[left.status] || 0)
    || right.date.localeCompare(left.date)
    || (right.time || '').localeCompare(left.time || '')
  ));
  const chosen = matched[0];
  return { date: chosen.date, time: chosen.time || undefined, status: chosen.status, scheduleId: chosen.id };
}

function taskOf(variant: ContentVariant): TaskFact | null {
  const status = variant.scheduledStatus;
  if (status && ['pending', 'running', 'failed', 'missed', 'done'].includes(status)) {
    return {
      status: status as TaskFact['status'],
      at: isPositiveNumber(variant.scheduledAt) ? variant.scheduledAt : null,
      message: (variant.scheduledMessage || '').trim(),
    };
  }
  return null;
}

/** 版本对应的最近一条可信发布记录。只按 specId / 同内容唯一平台稿关联。 */
function publicationOf(
  doc: ContentDocument,
  variant: ContentVariant,
  publications: PublicationFact[],
): PublicationFact | null {
  const own = publications.filter((publication) => (
    publication.platform === variant.platform
    && (publication.specId === variant.specId
      || (!publication.specId && (doc.variants?.length ?? 0) === 1))
  ));
  if (!own.length) return null;
  return own.reduce((latest, item) => (item.at > latest.at ? item : latest), own[0]);
}

function requiredDeliverableMissing(variant: ContentVariant): { missing: boolean; label: string } {
  const spec = SPEC_BY_ID[variant.specId];
  const mediaRequired = spec ? spec.mediaRequired : ['image', 'video'].includes(variant.format);
  const media = mediaOf(variant.media);
  const body = (variant.body || '').trim();
  if (mediaRequired && media.length === 0) {
    return { missing: true, label: requiredMediaLabel(variant.format) };
  }
  if (!mediaRequired && !body) {
    return { missing: true, label: '缺正文' };
  }
  return { missing: false, label: '' };
}

function collectPublications(docs: ContentDocument[]): PublicationFact[] {
  const result: PublicationFact[] = [];
  for (const doc of docs) {
    if (!doc || doc.error) continue;
    const variants = doc.variants || [];
    for (const publication of doc.publications || []) {
      if (!publication || publication.status !== 'published') continue;
      if (!isPositiveNumber(publication.at)) continue;
      let specId = publication.specId || '';
      if (!specId) {
        const samePlatform = variants.filter((variant) => variant.platform === publication.platform);
        if (samePlatform.length === 1) specId = samePlatform[0].specId;
        else if (variants.length === 1) specId = variants[0].specId;
      }
      const variant = specId ? variants.find((item) => item.specId === specId) : undefined;
      result.push({
        id: publication.id,
        at: publication.at,
        platform: publication.platform || variant?.platform || '',
        specId,
        title: (publication.snapshot?.title || variant?.title || docTitle(doc)).trim(),
        url: publication.url || '',
      });
    }
  }
  return result;
}

function buildVersions(data: WorkbenchData, publications: PublicationFact[]): VersionFact[] {
  const result: VersionFact[] = [];
  for (const doc of data.contents.records) {
    if (!doc || doc.error) continue;
    for (const variant of doc.variants || []) {
      if (!variant || !variant.specId) continue;
      const missing = requiredDeliverableMissing(variant);
      result.push({
        key: `${doc.id}::${variant.specId}`,
        contentId: doc.id,
        contentTitle: docTitle(doc),
        specId: variant.specId,
        platform: variant.platform || '',
        platformName: platformName(variant.platform),
        specLabel: specLabel(variant.specId, variant.platform, variant.format),
        format: variant.format || '',
        status: variant.status || 'unknown',
        title: variantTitle(doc, variant),
        needsReview: Boolean(variant.needsReview),
        mediaCount: mediaOf(variant.media).length,
        mediaRequired: SPEC_BY_ID[variant.specId]
          ? Boolean(SPEC_BY_ID[variant.specId].mediaRequired)
          : ['image', 'video'].includes(variant.format),
        hasBody: Boolean((variant.body || '').trim()),
        missingDeliverable: missing.missing,
        missingLabel: missing.label,
        updated: typeof doc.updated === 'number' ? doc.updated : 0,
        plan: findPlan(doc, variant, data.schedule.records),
        task: taskOf(variant),
        publication: publicationOf(doc, variant, publications),
      });
    }
  }
  return result;
}

// ---- 目标与缺口 -----------------------------------------------------------

function candidateIdeas(ideas: Idea[]): Idea[] {
  return ideas.filter((idea) => idea.status === 'pending' || idea.status === 'shortlisted');
}

function isWithin(key: string, start: string, end: string): boolean {
  return key >= start && key <= end;
}

function buildGoalFact(data: WorkbenchData, today: string): GoalFact | null {
  const goal = data.goal;
  if (!goal) return null;
  const slots = new Set<string>();
  const linkedDoc = new Map(data.contents.records.map((doc) => [doc.id, doc]));

  // 日历里的计划 / 已排 / 已发，按平台稿去重。
  for (const item of data.schedule.records) {
    if (!item || item.kind === 'event' || !item.date) continue;
    if (!isWithin(item.date, goal.periodStart, goal.periodEnd)) continue;
    if (['failed', 'missed', 'cancelled'].includes(item.status)) continue;
    if (item.content_id) {
      const doc = linkedDoc.get(item.content_id);
      const variant = item.specId
        ? doc?.variants?.find((candidate) => candidate.specId === item.specId)
        : doc?.variants?.length === 1 ? doc.variants[0] : undefined;
      slots.add(variant
        ? `content:${item.content_id}:${variant.specId}`
        : `content:${item.content_id}:${item.specId || item.platform || '*'}`);
    } else {
      slots.add(`schedule:${item.id}`);
    }
  }

  // 已设定时任务的平台稿；与日历行按同一 content+spec 去重。
  for (const doc of data.contents.records) {
    if (!doc || doc.error) continue;
    for (const variant of doc.variants || []) {
      if (!isPositiveNumber(variant.scheduledAt)) continue;
      const date = localSecondsDate(variant.scheduledAt);
      if (!isWithin(date, goal.periodStart, goal.periodEnd)) continue;
      if (['failed', 'missed'].includes(variant.scheduledStatus || '')) continue;
      slots.add(`content:${doc.id}:${variant.specId}`);
    }
  }

  // 已经发布的记录同样占用稿位；与日历/定时任务按 content+spec 去重。
  for (const doc of data.contents.records) {
    if (!doc || doc.error) continue;
    for (const publication of doc.publications || []) {
      if (publication.status !== 'published' || !isPositiveNumber(publication.at)) continue;
      const date = localSecondsDate(publication.at);
      if (!isWithin(date, goal.periodStart, goal.periodEnd)) continue;
      let specId = publication.specId || '';
      if (!specId && (doc.variants?.length ?? 0) === 1) specId = doc.variants![0].specId;
      const key = specId
        ? `content:${doc.id}:${specId}`
        : `publication:${doc.id}:${publication.id}`;
      slots.add(key);
    }
  }

  const planned = goal.unit === 'idea'
    ? new Set([...slots].map((key) => {
      const parts = key.split(':');
      return parts[0] === 'content' || parts[0] === 'publication' ? `${parts[0]}:${parts[1]}` : key;
    })).size
    : slots.size;
  const gap = Math.max(0, goal.target - planned);
  const candidates = candidateIdeas(data.ideas.records).length;
  let candidateCapacity: number | null;
  if (goal.unit === 'idea') {
    candidateCapacity = candidates;
  } else if (typeof goal.slotsPerIdea === 'number' && goal.slotsPerIdea > 0) {
    candidateCapacity = candidates * goal.slotsPerIdea;
  } else {
    candidateCapacity = null;
  }
  const sufficient = gap === 0 ? true : candidateCapacity === null ? null : candidateCapacity >= gap;
  const periodLabel = goal.periodStart > today ? '下个周期' : goal.periodEnd < today ? '上个周期' : '本周期';
  return {
    configured: true,
    unit: goal.unit,
    target: goal.target,
    planned,
    gap,
    candidates,
    candidateCapacity,
    sufficient,
    periodStart: goal.periodStart,
    periodEnd: goal.periodEnd,
    periodLabel,
    gapUnit: goal.unit === 'idea' ? '选题' : '稿',
  };
}

// ---- 行动项 ---------------------------------------------------------------

function makeAction(kind: ActionKind, label: string, extra: Partial<WorkAction> = {}): WorkAction {
  return { kind, label, ...extra };
}

function daysFrom(today: string, date: string): number {
  return diffDays(date, today);
}

function tierForDate(date: string, today: string): 1 | 2 | 3 | 4 {
  const delta = daysFrom(today, date);
  if (delta < 0) return 1;
  if (delta === 0) return 2;
  if (delta <= 6) return 3;
  return 4;
}

function dueReason(prefix: string, date: string, today: string): string {
  const delta = daysFrom(today, date);
  if (delta < 0) return `${prefix} · 已过 ${Math.abs(delta)} 天`;
  if (delta === 0) return `${prefix} · 今天到期`;
  if (delta === 1) return `${prefix} · 明天到期`;
  return `${prefix} · ${monthDayLabel(date)}到期`;
}

function buildCreateItems(versions: VersionFact[], today: string): WorkItem[] {
  const items: WorkItem[] = [];
  for (const version of versions) {
    if (version.status === 'published') continue;
    const base = {
      stage: 'create' as const,
      objectId: `create:${version.key}`,
      affectsPublish: Boolean(version.plan),
      topEligible: true,
    };
    if (version.needsReview) {
      const dueDate = version.plan?.date || null;
      const tier = dueDate ? Math.min(3, tierForDate(dueDate, today)) as 1 | 2 | 3 : 4;
      items.push({
        ...base,
        id: `create-review:${version.key}`,
        title: `《${version.contentTitle}》`,
        fact: `${version.specLabel} · 有改动，待复核`,
        reason: tier <= 3 ? '发布前必须复核这一版' : '平台稿有改动，发布前需复核',
        action: makeAction('open-content', '复核平台稿', {
          contentId: version.contentId, specId: version.specId,
        }),
        tier,
        tone: tier <= 3 ? 'warn' : 'neutral',
        dueDate,
      });
      continue;
    }
    if (!version.plan) continue;
    const delta = daysFrom(today, version.plan.date);
    if (delta < -7) continue; // 一周以前的老草稿不当作当前阻塞
    if (delta > 1) continue;  // 只在交付日期临近时提示缺成品
    if (version.status === 'unknown') {
      items.push({
        ...base,
        id: `create-unknown:${version.key}`,
        title: `《${version.contentTitle}》`,
        fact: `${version.specLabel} · 状态未核实`,
        reason: dueReason('计划发布', version.plan.date, today),
        action: makeAction('open-content', '核对稿件', {
          contentId: version.contentId, specId: version.specId,
        }),
        tier: Math.min(3, tierForDate(version.plan.date, today)) as 1 | 2 | 3,
        tone: 'neutral',
        dueDate: version.plan.date,
      });
      continue;
    }
    if (version.missingDeliverable) {
      const fact = `${version.specLabel} · ${version.missingLabel}`;
      items.push({
        ...base,
        id: `create-missing:${version.key}`,
        title: `《${version.contentTitle}》`,
        fact,
        reason: dueReason('计划发布', version.plan.date, today),
        action: makeAction('open-content', version.format === 'video' ? '去补成片' : '去补成品', {
          contentId: version.contentId, specId: version.specId,
        }),
        tier: tierForDate(version.plan.date, today),
        tone: delta <= 0 ? 'danger' : 'warn',
        dueDate: version.plan.date,
      });
      continue;
    }
    if (version.status === 'draft' || version.status === 'empty') {
      items.push({
        ...base,
        id: `create-draft:${version.key}`,
        title: `《${version.contentTitle}》`,
        fact: `${version.specLabel} · 仍是草稿，未定稿`,
        reason: dueReason('计划发布', version.plan.date, today),
        action: makeAction('open-content', '继续定稿', {
          contentId: version.contentId, specId: version.specId,
        }),
        tier: tierForDate(version.plan.date, today),
        tone: delta <= 0 ? 'warn' : 'neutral',
        dueDate: version.plan.date,
      });
    }
  }
  return items;
}

function failureIsActive(version: VersionFact, today: string): boolean {
  const task = version.task;
  if (!task || (task.status !== 'failed' && task.status !== 'missed')) return false;
  if (!task.at) return false;
  // 之后又发布成功 → 旧的失败已经解决，不再当作待办。
  if (version.publication && version.publication.at >= task.at) return false;
  const date = localSecondsDate(task.at);
  return diffDays(today, date) <= 14 && diffDays(today, date) >= -1;
}

function buildPublishItems(versions: VersionFact[], today: string, now: Date): WorkItem[] {
  const items: WorkItem[] = [];
  for (const version of versions) {
    if (version.status === 'published') continue;
    if (failureIsActive(version, today)) {
      const date = version.task?.at ? localSecondsDate(version.task.at) : null;
      items.push({
        id: `publish-failed:${version.key}`,
        stage: 'publish',
        title: `《${version.contentTitle}》`,
        fact: `${version.specLabel} · ${version.task?.status === 'missed' ? '错过执行' : '投放失败'}`,
        reason: date ? dueReason('原计划', date, today) : '有可恢复的投放失败',
        action: makeAction('open-publish', '核对并恢复', {
          contentId: version.contentId, specId: version.specId,
        }),
        tier: date ? Math.min(2, tierForDate(date, today)) as 1 | 2 : 3,
        tone: 'danger',
        dueDate: date,
        objectId: `publish:${version.key}`,
        affectsPublish: true,
        topEligible: true,
      });
      continue;
    }
    const task = version.task;
    // 历史失败/错过即使已超过提醒窗口，也不能退化成“待安排发布”。
    if (task && (task.status === 'failed' || task.status === 'missed')) continue;
    // 未定稿 / 缺必需成品 / 待复核的版本不能进入发布端：
    // 上游阻塞只在创作端生成一个动作，发布端不生成空任务。
    if (version.status !== 'ready' || version.missingDeliverable || version.needsReview) continue;
    if (task && (task.status === 'pending' || task.status === 'running')) {
      if (task.at) {
        // 到点仍未完成：可能是执行中断，必须提示核对，不能当成“已安排”。
        // 用本地日期比较，避免固定 now 的单测受真实时钟影响。
        const date = localSecondsDate(task.at);
        const overdue = task.at * 1000 < now.getTime();
        if (overdue && date <= today) {
          items.push({
            id: `publish-overdue:${version.key}`,
            stage: 'publish',
            title: `《${version.contentTitle}》`,
            fact: `${version.specLabel} · 到点仍未完成`,
            reason: '任务状态停在执行中，需核对是否已发出',
            action: makeAction('open-publish', '核对任务', {
              contentId: version.contentId, specId: version.specId,
            }),
            tier: date < today ? 1 : 2,
            tone: 'danger',
            dueDate: date,
            objectId: `publish:${version.key}`,
            affectsPublish: true,
            topEligible: true,
          });
        } else {
          // 已排期、尚未到点：这是“已安排”，不是待办；行内可查任务，但不抢首项。
          items.push({
            id: `publish-scheduled:${version.key}`,
            stage: 'publish',
            title: `《${version.contentTitle}》`,
            fact: `${version.specLabel} · 已安排`,
            reason: `${relativeDayLabel(date, today)} ${localSecondsTime(task.at)} 执行`,
            action: makeAction('open-publish', '查看任务', {
              contentId: version.contentId, specId: version.specId,
            }),
            tier: 4,
            tone: 'progress',
            dueDate: date,
            objectId: `publish-scheduled:${version.key}`,
            affectsPublish: true,
            topEligible: false,
          });
        }
      } else {
        // 有定时任务但缺执行时间：不能当作“已安排”的具体时刻。
        items.push({
          id: `publish-scheduled:${version.key}`,
          stage: 'publish',
          title: `《${version.contentTitle}》`,
          fact: `${version.specLabel} · 待核对，缺少执行时间`,
          reason: `任务状态为${task.status === 'running' ? '执行中' : '等待执行'}，但没有执行时间`,
          action: makeAction('open-publish', '核对任务', {
            contentId: version.contentId, specId: version.specId,
          }),
          tier: 4,
          tone: 'warn',
          objectId: `publish-scheduled:${version.key}`,
          affectsPublish: true,
          topEligible: true,
        });
      }
      continue;
    }
    if (task && task.status === 'done') continue;
    const dueDate = version.plan?.date || null;
    const tier = dueDate ? tierForDate(dueDate, today) : 4;
    items.push({
      id: `publish-ready:${version.key}`,
      stage: 'publish',
      title: `《${version.contentTitle}》`,
      fact: `${version.specLabel} · 已定稿，${dueDate ? '尚未排期' : '未定日期'}`,
      reason: dueDate ? dueReason('计划发布', dueDate, today) : '已定稿，等一个发布安排',
      action: makeAction('open-publish', dueDate ? '安排发布' : '去排期', {
        contentId: version.contentId, specId: version.specId,
      }),
      tier,
      tone: tier <= 2 ? 'warn' : 'neutral',
      dueDate,
      objectId: `publish:${version.key}`,
      affectsPublish: true,
      topEligible: true,
    });
  }
  return items;
}

function buildReviewItems(data: WorkbenchData, today: string): ReviewItem[] {
  if (!data.reviewRules || data.reviewRules.length === 0) return [];
  const publications = collectPublications(data.contents.records);
  const analyticsKnown = data.analytics.availability === 'ready';
  const loggedIn = new Map(data.analytics.records.map((item) => [item.platform, item.loggedIn]));
  const items: ReviewItem[] = [];
  for (const publication of publications) {
    const rule = data.reviewRules.find((candidate) => (
      !candidate.platform || candidate.platform === publication.platform
    ));
    if (!rule || !(rule.periodDays > 0)) continue;
    const completed = data.reviewCompletions
      .filter((item) => item.publicationId === publication.id)
      .reduce((max, item) => Math.max(max, item.periodIndex || 0), 0);
    const periodIndex = completed + 1;
    const publishedDate = localSecondsDate(publication.at);
    const dueDate = addDays(publishedDate, rule.periodDays * periodIndex);
    if (dueDate > today) continue;
    const metricsAvailable = analyticsKnown
      ? (loggedIn.get(publication.platform) ?? false)
      : null;
    items.push({
      id: `review:${publication.id}:${periodIndex}`,
      publicationId: publication.id,
      contentId: '',
      specId: publication.specId,
      title: publication.title,
      platform: publication.platform,
      platformName: platformName(publication.platform),
      publishedDate,
      dueDate,
      periodDays: rule.periodDays,
      periodIndex,
      hasUrl: Boolean(publication.url),
      url: publication.url || undefined,
      metricsAvailable,
    });
  }
  // contentId 不从发布事实里带出来；下面用文档索引补上。
  const byPublication = new Map<string, { contentId: string; specId: string }>();
  for (const doc of data.contents.records) {
    for (const publication of doc.publications || []) {
      if (publication.id) byPublication.set(publication.id, { contentId: doc.id, specId: publication.specId || '' });
    }
  }
  for (const item of items) {
    const link = byPublication.get(item.publicationId);
    if (link) {
      item.contentId = link.contentId;
      item.specId = item.specId || link.specId;
    }
  }
  return items.sort((left, right) => left.dueDate.localeCompare(right.dueDate) || left.id.localeCompare(right.id));
}

/** 已完成的轮次不重复提醒；这里算下一轮最早到期的日期，供行内显示“下次”。 */
function nextReviewDate(data: WorkbenchData, today: string): string | null {
  if (!data.reviewRules || data.reviewRules.length === 0) return null;
  const publications = collectPublications(data.contents.records);
  let next: string | null = null;
  for (const publication of publications) {
    const rule = data.reviewRules.find((candidate) => (
      !candidate.platform || candidate.platform === publication.platform
    ));
    if (!rule || !(rule.periodDays > 0)) continue;
    const completed = data.reviewCompletions
      .filter((item) => item.publicationId === publication.id)
      .reduce((max, item) => Math.max(max, item.periodIndex || 0), 0);
    const due = addDays(localSecondsDate(publication.at), rule.periodDays * (completed + 1));
    if (due > today && (!next || due < next)) next = due;
  }
  return next;
}

function buildGoalItems(goal: GoalFact, today: string): WorkItem[] {
  if (!goal.configured || goal.gap <= 0) return [];
  const tier = Math.min(3, tierForDate(goal.periodStart, today)) as 1 | 2 | 3;
  const periodText = `${monthDayLabel(goal.periodStart)}–${monthDayLabel(goal.periodEnd)}`;
  if (goal.sufficient === false) {
    const uncovered = goal.candidateCapacity === null ? null : Math.max(0, goal.gap - goal.candidateCapacity);
    return [{
      id: 'discover:goal-gap',
      stage: 'discover',
      title: `${goal.periodLabel}缺 ${goal.gap} ${goal.gapUnit}`,
      fact: `目标 ${goal.target} · 已排 ${goal.planned} · 候选 ${goal.candidates}`,
      reason: uncovered === null
        ? `${periodText} · 候选不足，需要补题`
        : `${periodText} · 候选还差 ${uncovered} ${goal.gapUnit}`,
      action: makeAction('open-trends', '去发现'),
      tier,
      tone: 'warn',
      dueDate: goal.periodStart,
      objectId: 'discover:goal-gap',
      affectsPublish: false,
      topEligible: true,
    }];
  }
  return [{
    id: 'plan:goal-gap',
    stage: 'plan',
    title: `${goal.periodLabel}缺 ${goal.gap} ${goal.gapUnit}`,
    fact: goal.sufficient === null
      ? `候选 ${goal.candidates} 条 · 覆盖稿位未设置`
      : `已有 ${goal.candidates} 条候选，可覆盖缺口`,
    reason: goal.sufficient === null
      ? `${periodText} · 先判断候选够不够，再决定是否需要发现`
      : `${periodText} · 先筛已有候选，不用先去发现`,
    action: makeAction('open-ideas', '筛选题'),
    tier,
    tone: 'neutral',
    dueDate: goal.periodStart,
    objectId: 'plan:goal-gap',
    affectsPublish: false,
    topEligible: goal.sufficient !== null,
  }];
}

function recentDrafts(versions: VersionFact[], today: string): WorkItem[] {
  const drafts = versions
    .filter((version) => version.status !== 'published' && version.status !== 'ready')
    .sort((left, right) => right.updated - left.updated);
  return drafts.map((latest): WorkItem => {
    const updatedDate = latest.updated ? localSecondsDate(latest.updated) : '';
    const updatedText = updatedDate
      ? `${relativeDayLabel(updatedDate, today)} ${localSecondsTime(latest.updated)}`
      : '时间未知';
    return {
      id: `continue:${latest.key}`,
      stage: 'create',
      title: `《${latest.contentTitle}》`,
      fact: `${latest.specLabel} · ${statusLabel(latest.status)}`,
      reason: `最近更新于 ${updatedText}`,
      action: makeAction('open-content', latest.format === 'video' ? '继续视频' : '继续编辑', {
        contentId: latest.contentId, specId: latest.specId,
      }),
      tier: 5,
      tone: 'neutral',
      objectId: `continue:${latest.key}`,
      affectsPublish: false,
      topEligible: true,
    };
  });
}

function actionKey(item: WorkItem): string {
  return `${item.stage}:${item.action.kind}:${item.action.contentId || ''}:${item.action.specId || ''}:${item.action.date || ''}`;
}

/** 同一版本同一动作只留一条；不同版本独立。 */
function dedupe(items: WorkItem[]): WorkItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.objectId}|${actionKey(item)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const STAGE_TIE_ORDER: Record<Stage, number> = {
  publish: 0, create: 1, review: 2, plan: 3, discover: 4,
};

function sortItems(items: WorkItem[]): WorkItem[] {
  return [...items].sort((left, right) => (
    left.tier - right.tier
    || (left.dueDate || '9999-12-31').localeCompare(right.dueDate || '9999-12-31')
    || Number(right.affectsPublish) - Number(left.affectsPublish)
    || STAGE_TIE_ORDER[left.stage] - STAGE_TIE_ORDER[right.stage]
    || left.objectId.localeCompare(right.objectId)
  ));
}

// ---- 七天排期 -------------------------------------------------------------

const SCHEDULE_STATUS_LABEL: Record<string, string> = {
  idea: '计划', draft: '计划', scheduled: '已排期', published: '已发布', failed: '失败', missed: '错过', done: '任务完成',
};

interface RawDayEntry {
  key: string;
  contentId?: string;
  specId?: string;
  title: string;
  platform: string;
  specLabel: string;
  date: string;
  time?: string;
  status: string;
  kind: 'plan' | 'scheduled' | 'published' | 'event';
  sortTime: number;
}

function entryActions(entry: RawDayEntry): WorkAction {
  if (entry.kind === 'event' || !entry.contentId) {
    return makeAction('open-calendar', '看日历', { date: entry.date });
  }
  if (!entry.specId) {
    return makeAction('open-calendar', '看日历', { date: entry.date });
  }
  if (entry.kind === 'published' || entry.kind === 'scheduled') {
    return makeAction('open-publish', entry.kind === 'published' ? '看记录' : '看任务', {
      contentId: entry.contentId, specId: entry.specId,
    });
  }
  return makeAction('open-content', '打开稿件', {
    contentId: entry.contentId, specId: entry.specId,
  });
}

function buildDays(data: WorkbenchData, today: string): DayView[] {
  const start = today;
  const end = addDays(today, 6);
  const entries = new Map<string, RawDayEntry>();
  const docs = new Map(data.contents.records.map((doc) => [doc.id, doc]));

  const add = (entry: RawDayEntry) => {
    if (!entries.has(entry.key)) entries.set(entry.key, entry);
  };

  for (const item of data.schedule.records) {
    if (!item || item.kind === 'event') continue;
    if (!item.date || !isWithin(item.date, start, end)) continue;
    const doc = item.content_id ? docs.get(item.content_id) : undefined;
    let specId = item.specId || '';
    if (!specId && doc?.variants?.length === 1) specId = doc.variants[0].specId;
    const variant = specId ? doc?.variants?.find((candidate) => candidate.specId === specId) : undefined;
    const key = item.content_id
      ? `content:${item.content_id}:${specId || item.platform || '*'}`
      : `schedule:${item.id}`;
    add({
      key,
      contentId: item.content_id,
      specId: specId || undefined,
      title: (variant?.title || item.title || docTitle(doc as ContentDocument) || '未命名计划').trim(),
      platform: variant?.platform || item.platform || '',
      specLabel: specId ? specLabel(specId, variant?.platform, variant?.format) : (item.platform || ''),
      date: item.date,
      time: item.time || undefined,
      status: item.status || 'idea',
      kind: item.status === 'published' ? 'published' : item.status === 'scheduled' ? 'scheduled' : 'plan',
      sortTime: item.time ? Number(item.time.replace(':', '')) : 9999,
    });
  }

  for (const entry of data.schedule.records) {
    if (!entry || entry.kind !== 'event' || !entry.date || !isWithin(entry.date, start, end)) continue;
    add({
      key: `event:${entry.id}`,
      title: (entry.title || '未命名活动').trim(),
      platform: entry.platform || '',
      specLabel: entry.event_type || '活动',
      date: entry.date,
      time: entry.time || undefined,
      status: 'event',
      kind: 'event',
      sortTime: entry.time ? Number(entry.time.replace(':', '')) : 9999,
    });
  }

  for (const doc of data.contents.records) {
    if (!doc || doc.error) continue;
    for (const variant of doc.variants || []) {
      if (!isPositiveNumber(variant.scheduledAt)) continue;
      const date = localSecondsDate(variant.scheduledAt);
      if (!isWithin(date, start, end)) continue;
      const task = variant.scheduledStatus;
      let kind: RawDayEntry['kind'] = 'scheduled';
      let status = 'scheduled';
      // 任务 done 只说明定时任务跑完；没有发布记录时不能据此报“已发布”。
      if (variant.status === 'published') { kind = 'published'; status = 'published'; }
      else if (task === 'failed' || task === 'missed') { kind = 'plan'; status = task; }
      else if (task === 'done') { kind = 'scheduled'; status = 'done'; }
      add({
        key: `content:${doc.id}:${variant.specId}`,
        contentId: doc.id,
        specId: variant.specId,
        title: variantTitle(doc, variant),
        platform: variant.platform || '',
        specLabel: specLabel(variant.specId, variant.platform, variant.format),
        date,
        time: localSecondsTime(variant.scheduledAt),
        status,
        kind,
        sortTime: Number(localSecondsTime(variant.scheduledAt).replace(':', '')),
      });
    }
    for (const publication of doc.publications || []) {
      if (publication.status !== 'published' || !isPositiveNumber(publication.at)) continue;
      const date = localSecondsDate(publication.at);
      if (!isWithin(date, start, end)) continue;
      let specId = publication.specId || '';
      if (!specId && (doc.variants?.length ?? 0) === 1) specId = doc.variants![0].specId;
      const variant = specId ? doc.variants?.find((item) => item.specId === specId) : undefined;
      add({
        key: `content:${doc.id}:${specId || publication.platform}`,
        contentId: doc.id,
        specId: specId || undefined,
        title: (publication.snapshot?.title || variant?.title || docTitle(doc)).trim(),
        platform: publication.platform || variant?.platform || '',
        specLabel: specId ? specLabel(specId, variant?.platform, variant?.format) : (publication.platform || ''),
        date,
        time: localSecondsTime(publication.at),
        status: 'published',
        kind: 'published',
        sortTime: Number(localSecondsTime(publication.at).replace(':', '')),
      });
    }
  }

  // 同一内容同一天多平台合并；没有 content_id 的计划不猜关联，各自一行。
  return Array.from({ length: 7 }, (_, index) => {
    const date = addDays(today, index);
    const dayEntries = [...entries.values()].filter((entry) => entry.date === date);
    const groups = new Map<string, RawDayEntry[]>();
    for (const entry of dayEntries) {
      const key = entry.contentId && entry.kind !== 'event' ? `c:${entry.contentId}` : entry.key;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(entry);
    }
    const built: DayGroup[] = [...groups.entries()].map(([key, list]) => {
      list.sort((left, right) => left.sortTime - right.sortTime);
      const first = list[0];
      const uniquePlatforms = [...new Set(list.map((entry) => entry.platform).filter(Boolean).map((platform) => platformName(platform)))];
      const published = list.find((entry) => entry.kind === 'published');
      const scheduled = list.find((entry) => entry.kind === 'scheduled');
      const failed = list.find((entry) => entry.status === 'failed' || entry.status === 'missed');
      const status = failed?.status || published?.status || scheduled?.status || first.status;
      const kind = failed ? 'plan' : published ? 'published' : scheduled ? 'scheduled' : first.kind;
      const isEvent = kind === 'event';
      return {
        id: key,
        title: first.title,
        contentId: first.contentId,
        entries: list.map((entry) => ({
          id: entry.key,
          title: entry.title,
          platform: entry.platform,
          platformName: platformName(entry.platform),
          specLabel: entry.specLabel,
          statusLabel: SCHEDULE_STATUS_LABEL[entry.status] || (entry.kind === 'event' ? '活动' : entry.status),
          tone: entry.status === 'published' ? 'success'
            : entry.status === 'scheduled' ? 'progress'
              : entry.status === 'failed' || entry.status === 'missed' ? 'danger'
                : entry.kind === 'event' ? 'neutral' : 'neutral',
          time: entry.time,
          contentId: entry.contentId,
          specId: entry.specId,
          date: entry.date,
          action: entryActions(entry),
          kind: entry.kind,
        })),
        statusLabel: isEvent ? '活动'
          : SCHEDULE_STATUS_LABEL[status] || (kind === 'published' ? '已发布' : kind === 'scheduled' ? '已排期' : '计划'),
        tone: kind === 'published' ? 'success'
          : kind === 'scheduled' ? 'progress'
            : status === 'failed' || status === 'missed' ? 'danger'
              : 'neutral',
        time: first.time,
        platformSummary: uniquePlatforms.length > 1
          ? `${uniquePlatforms.join(' · ')} ${list.length} 条`
          : uniquePlatforms[0] || '',
      };
    });
    built.sort((left, right) => {
      const leftTime = left.entries[0]?.time || '99:99';
      const rightTime = right.entries[0]?.time || '99:99';
      return leftTime.localeCompare(rightTime) || left.title.localeCompare(right.title, 'zh-CN');
    });
    return {
      date,
      weekday: weekdayLabel(date),
      isToday: date === today,
      groups: built,
      total: built.length,
    };
  });
}

// ---- 视图组装 -------------------------------------------------------------

function rowsOf(items: WorkItem[], data: WorkbenchData, goal: GoalFact | null, today: string): RowView[] {
  const ideasUnavailable = data.ideas.availability === 'unavailable';
  const contentsUnavailable = data.contents.availability === 'unavailable';
  const scheduleUnavailable = data.schedule.availability === 'unavailable';
  const analyticsUnavailable = data.analytics.availability === 'unavailable';
  const loading = data.contents.availability === 'loading';

  const byStage = (stage: Stage) => sortItems(items.filter((item) => item.stage === stage));
  const row = (stage: Stage, emptyText: string | undefined, state: RowView['state'], retrySource?: SourceKey): RowView => ({
    stage,
    label: STAGE_LABEL[stage],
    items: byStage(stage),
    emptyText,
    state,
    retrySource,
  });

  const discoverState = ideasUnavailable ? 'unavailable' : data.ideas.availability === 'loading' ? 'loading' : 'ready';
  const planState = ideasUnavailable ? 'unavailable' : data.ideas.availability === 'loading' ? 'loading' : 'ready';
  const createState = contentsUnavailable ? 'unavailable' : loading ? 'loading' : scheduleUnavailable ? 'partial' : 'ready';
  const publishState = contentsUnavailable ? 'unavailable' : loading ? 'loading' : scheduleUnavailable ? 'partial' : 'ready';
  const reviewState = contentsUnavailable ? 'unavailable' : loading ? 'loading' : analyticsUnavailable ? 'partial' : 'ready';

  const candidates = candidateIdeas(data.ideas.records).length;
  const pending = data.ideas.records.filter((idea) => idea.status === 'pending').length;
  const shortlisted = data.ideas.records.filter((idea) => idea.status === 'shortlisted').length;
  const pendingText = shortlisted > 0 ? `${pending} 条待筛 · 另 ${shortlisted} 条已定题` : `${pending} 条待筛`;

  let discoverEmpty: string;
  if (ideasUnavailable) discoverEmpty = '选题数据未核实';
  else if (!goal) discoverEmpty = `未设周目标 · 现有候选 ${candidates} 条`;
  else if (goal.gap === 0) discoverEmpty = `本周期目标已覆盖 · 候选 ${goal.candidates} 条`;
  else if (goal.sufficient === null) discoverEmpty = `候选 ${goal.candidates} 条 · 覆盖未设，不判断缺口`;
  else discoverEmpty = `候选可覆盖缺口 · ${pending} 条待筛`;

  let planEmpty: string;
  if (ideasUnavailable) planEmpty = '选题数据未核实';
  else if (!goal) planEmpty = pending > 0 || shortlisted > 0 ? pendingText : '暂无可筛候选';
  else if (goal.gap === 0) planEmpty = '本周期已排满';
  else if (goal.sufficient === false) planEmpty = '候选不足 · 先补题';
  else if (goal.sufficient === null) planEmpty = `候选 ${candidates} 条 · 先判断覆盖`;
  else planEmpty = pendingText;

  let createEmpty: string;
  if (contentsUnavailable) createEmpty = '内容数据未核实';
  else if (scheduleUnavailable) createEmpty = '计划数据未核实，无法判断交付日';
  else createEmpty = '没有临近交付的稿件';

  let publishEmpty: string;
  if (contentsUnavailable) publishEmpty = '内容数据未核实';
  else if (scheduleUnavailable) publishEmpty = '计划数据未核实，无法判断到期';
  else publishEmpty = '无到期待发';

  let reviewEmpty: string;
  if (contentsUnavailable) reviewEmpty = '发布记录未核实';
  else if (data.reviewState === 'not_configured' || !data.reviewRules) {
    const published = collectPublications(data.contents.records).length;
    reviewEmpty = published > 0 ? `未设复盘规则 · 已记录 ${published} 条发布` : '未设复盘规则';
  } else if (data.reviewState === 'unavailable') {
    reviewEmpty = '复盘规则未核实';
  } else {
    const next = nextReviewDate(data, today);
    reviewEmpty = next ? `本轮已复盘 · 下次 ${monthDayLabel(next)}` : '暂无到期的复盘';
  }

  return [
    row('discover', discoverEmpty, discoverState, ideasUnavailable ? 'ideas' : undefined),
    row('plan', planEmpty, planState, ideasUnavailable ? 'ideas' : undefined),
    row('create', createEmpty, createState, contentsUnavailable ? 'contents' : scheduleUnavailable ? 'schedule' : undefined),
    row('publish', publishEmpty, publishState, contentsUnavailable ? 'contents' : scheduleUnavailable ? 'schedule' : undefined),
    row('review', reviewEmpty, reviewState, contentsUnavailable ? 'contents' : analyticsUnavailable ? 'analytics' : undefined),
  ];
}

function reviewRowItems(items: ReviewItem[]): WorkItem[] {
  if (!items.length) return [];
  // 复盘是维护事项：到期即提醒，但不和今天的发布/交付抢同一档；
  // 逾期也不升级成最高优先级，避免旧记录长期霸占首项。
  const tier = 3 as const;
  const first = items[0];
  const title = items.length === 1 ? `《${first.title}》` : `${items.length} 条到复盘日`;
  const fact = items.length === 1
    ? `${first.platformName} · ${monthDayLabel(first.publishedDate)}发布 · ${first.periodDays} 天周期已到`
    : `最早到期：${first.platformName} · ${monthDayLabel(first.publishedDate)}发布`;
  return [{
    id: 'review:due',
    stage: 'review',
    title,
    fact,
    reason: items.length === 1 ? '发布后的复盘周期已到' : `${items.length} 条发布记录已到复盘周期`,
    action: makeAction('expand-review', items.length === 1 ? '查看记录' : `看这 ${items.length} 条`),
    tier,
    tone: 'neutral',
    dueDate: first.dueDate,
    objectId: 'review:due',
    affectsPublish: false,
    topEligible: true,
  }];
}

export function buildWorkbench(data: WorkbenchData): WorkbenchView {
  const today = dateKey(data.now);
  const publications = collectPublications(data.contents.records);
  const versions = buildVersions(data, publications);
  const goal = buildGoalFact(data, today);
  const reviewItems = buildReviewItems(data, today);

  const createItems = buildCreateItems(versions, today);
  const publishItems = buildPublishItems(versions, today, data.now);
  const goalItems = goal ? buildGoalItems(goal, today) : [];
  const reviewItemsForRow = reviewRowItems(reviewItems);
  const actionable = dedupe([...createItems, ...publishItems, ...goalItems, ...reviewItemsForRow]);
  const sorted = sortItems(actionable);

  // 没有目标时，发现/策划只是可做的入口，不抢首项；这里不额外生成目标缺口。
  const topEligible = sorted.filter((item) => item.topEligible && item.tier <= 4);
  const recent = recentDrafts(versions, today);
  const draftKeys = new Set(versions.filter(version => version.status === 'draft')
    .map(version => `continue:${version.key}`));
  const continueItem = recent[0];
  const allSourcesReady = data.ideas.availability === 'ready'
    && data.contents.availability === 'ready'
    && data.schedule.availability === 'ready';
  const partial = !allSourcesReady;
  let current: WorkItem | null = topEligible[0] || null;
  if (!current && !partial && continueItem) current = continueItem;

  const failedSources: SourceKey[] = [];
  if (data.ideas.availability === 'unavailable') failedSources.push('ideas');
  if (data.contents.availability === 'unavailable') failedSources.push('contents');
  if (data.schedule.availability === 'unavailable') failedSources.push('schedule');
  if (data.policy.availability === 'unavailable') failedSources.push('policy');
  if (data.analytics.availability === 'unavailable') failedSources.push('analytics');

  let currentNote: string;
  if (current) {
    currentNote = current.reason;
    if (partial) currentNote += ' · 部分来源未核实';
  } else if (partial) {
    currentNote = '部分来源未核实，暂不判断优先事项';
  } else {
    currentNote = '各来源已核实，今天没有到期的发布或阻塞';
  }

  const rows = rowsOf([...sorted, ...(current && current.tier === 5 ? [current] : [])], data, goal, today);
  const allClear = !partial && sorted.length === 0;

  const asOf = [
    data.ideas.asOf, data.contents.asOf, data.schedule.asOf,
  ].filter((value): value is number => typeof value === 'number').sort((left, right) => right - left)[0] || null;

  return {
    today,
    nowLabel: headerDateLabel(today),
    tasks: sorted,
    recent: recent.filter(item => draftKeys.has(item.id)),
    candidateCount: candidateIdeas(data.ideas.records).length,
    current,
    currentNote,
    rows,
    days: buildDays(data, today),
    windowLabel: `${monthDayLabel(today)}–${monthDayLabel(addDays(today, 6))}`,
    goal,
    reviewItems,
    partial,
    failedSources,
    stale: [data.ideas, data.contents, data.schedule].some((source) => source.availability === 'stale'),
    asOf,
    allClear,
  };
}

export const SOURCE_LABEL: Record<SourceKey, string> = {
  ideas: '选题库',
  contents: '内容库',
  schedule: '内容日历',
  policy: '发布策略',
  analytics: '账号数据',
};
