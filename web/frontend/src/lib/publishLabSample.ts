/**
 * 发布工作台（实验版）的样稿数据与状态机。
 *
 * 样稿完全在内存里：不读写 content store，不创建 schedule 文件，也不调用
 * 任何发布接口。用真实的数据形状（ContentDocument + ScheduleItem）喂给
 * publishLab 的派生函数，这样样稿能验证「定稿、筛选、时间列、抽屉、日历」
 * 与真实区同一套逻辑，退出页面即重置。
 */

import type {
  ContentDocument, ContentFormat, ContentVariant, ContentPublication, ScheduleItem,
} from './api';
import { addDays } from './publishLab';

export interface SampleDates {
  monday: string;
  friday: string;
  saturday: string;
  lastSaturday: string;
}

export interface SampleState {
  docs: ContentDocument[];
  schedule: ScheduleItem[];
  /** 已领取材料的平台稿 key（contentId::specId） */
  claimed: string[];
  dates: SampleDates;
}

export const SAMPLE_CONTENT = {
  a: 'sample-a',
  b: 'sample-b',
  c: 'sample-c',
  d: 'sample-d',
} as const;

export const SAMPLE_SPECS = {
  a: 'xiaohongshu/image',
  b: 'xiaohongshu/image',
  c: 'wechat-oa/article',
  d: 'wechat-oa/article',
} as const;

export const SAMPLE_TITLES = {
  a: '周末去河边散步',
  b: '书桌整理后的三个变化',
  c: '一周读书手记',
  d: '街角的早餐店',
} as const;

const SAMPLE_PLATFORMS = {
  a: 'xiaohongshu',
  b: 'xiaohongshu',
  c: 'wechat-oa',
  d: 'wechat-oa',
} as const;

const SAMPLE_FORMATS = {
  a: 'image',
  b: 'image',
  c: 'article',
  d: 'article',
} as const;

export function sampleKey(contentId: string, specId: string): string {
  return `${contentId}::${specId}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function timestampAt(dateKey: string, time: string): number {
  const date = new Date(`${dateKey}T${time || '12:00'}:00`);
  if (Number.isNaN(date.getTime())) return Math.floor(Date.now() / 1000);
  return Math.floor(date.getTime() / 1000);
}

export function sampleDates(now = new Date()): SampleDates {
  const noon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const mondayDate = new Date(noon);
  mondayDate.setDate(mondayDate.getDate() - ((mondayDate.getDay() + 6) % 7));
  const monday = `${mondayDate.getFullYear()}-${pad2(mondayDate.getMonth() + 1)}-${pad2(mondayDate.getDate())}`;
  const friday = addDays(monday, 4);
  const saturday = addDays(monday, 5);
  return { monday, friday, saturday, lastSaturday: addDays(saturday, -7) };
}

function derivedDocStatus(variants: ContentVariant[]): ContentDocument['status'] {
  const states = variants.filter((variant) => variant.status !== 'empty').map((variant) => variant.status);
  if (states.length && states.every((state) => state === 'published')) return 'published';
  if (states.includes('ready')) return 'ready';
  return 'draft';
}

interface SampleDocInput {
  id: string;
  title: string;
  body: string;
  tags: string;
  platform: string;
  specId: string;
  format: ContentFormat;
  status: ContentVariant['status'];
  media: string[];
  variant?: Partial<ContentVariant>;
  publications?: ContentPublication[];
  updated: number;
}

function makeDoc(input: SampleDocInput): ContentDocument {
  const variant: ContentVariant = {
    specId: input.specId,
    platform: input.platform,
    format: input.format,
    title: input.title,
    body: input.body,
    tags: input.tags,
    media: [...input.media],
    status: input.status,
    basedOn: 1,
    ...input.variant,
  };
  return {
    id: input.id,
    title: input.title,
    body: input.body,
    tags: input.tags,
    platforms: [input.platform],
    media: [...input.media],
    overrides: {},
    status: derivedDocStatus([variant]),
    revision: 1,
    updated: input.updated,
    master: {
      title: input.title,
      body: input.body,
      tags: input.tags,
      media: [...input.media],
      version: 1,
    },
    variants: [variant],
    publications: input.publications || [],
  };
}

function makeSchedule(input: {
  id: string;
  title: string;
  date: string;
  time?: string;
  status: string;
  platform?: string;
  content_id?: string;
  specId?: string;
  format?: string;
  source?: string;
  kind?: string;
  note?: string;
  end_date?: string;
  event_type?: string;
  scheduledAt?: number;
}): ScheduleItem {
  return {
    id: input.id,
    title: input.title,
    date: input.date,
    time: input.time || '',
    status: input.status,
    platform: input.platform || '',
    content_id: input.content_id || '',
    specId: input.specId || '',
    format: input.format || '',
    source: input.source || 'manual',
    kind: input.kind || 'content',
    note: input.note || '',
    end_date: input.end_date,
    event_type: input.event_type,
    scheduledAt: input.scheduledAt,
  };
}

/** 创建当前周的样稿：A 草稿暂定周五、B 手动无日期、C 自动周五 10:00、D 手动计划周五、E 独立历史。 */
export function createSampleState(now = new Date()): SampleState {
  const dates = sampleDates(now);
  const updated = Math.floor(now.getTime() / 1000);
  const cScheduledAt = timestampAt(dates.friday, '10:00');

  const docA = makeDoc({
    id: SAMPLE_CONTENT.a,
    title: SAMPLE_TITLES.a,
    body: '沿河走到老桥，再折回树荫下。留半小时给这段安静的路。',
    tags: '#散步 #周末',
    platform: SAMPLE_PLATFORMS.a,
    specId: SAMPLE_SPECS.a,
    format: SAMPLE_FORMATS.a,
    status: 'draft',
    media: ['sample://a-1', 'sample://a-2'],
    updated,
  });

  const docB = makeDoc({
    id: SAMPLE_CONTENT.b,
    title: SAMPLE_TITLES.b,
    body: '把常用的本子放在左手边，空出桌面中央。',
    tags: '#桌面整理',
    platform: SAMPLE_PLATFORMS.b,
    specId: SAMPLE_SPECS.b,
    format: SAMPLE_FORMATS.b,
    status: 'ready',
    media: ['sample://b-1'],
    updated,
  });

  const docC = makeDoc({
    id: SAMPLE_CONTENT.c,
    title: SAMPLE_TITLES.c,
    body: '这周记下了两段想反复读的文字。一段讲散步，一段讲收拾书桌。',
    tags: '#读书 #手记',
    platform: SAMPLE_PLATFORMS.c,
    specId: SAMPLE_SPECS.c,
    format: SAMPLE_FORMATS.c,
    status: 'ready',
    media: ['sample://c-1'],
    updated,
    variant: {
      scheduledAt: cScheduledAt,
      scheduledStatus: 'pending',
      scheduledAccount: '默认账号',
      scheduledSnapshot: {
        title: SAMPLE_TITLES.c,
        body: '这是排队时冻结的版本：这周记下了两段想反复读的文字。',
        tags: '#读书 #手记',
        media: ['sample://c-1'],
      },
    },
  });

  const docD = makeDoc({
    id: SAMPLE_CONTENT.d,
    title: SAMPLE_TITLES.d,
    body: '早起的时候，街角已经飘出豆浆香。',
    tags: '#早餐 #街角',
    platform: SAMPLE_PLATFORMS.d,
    specId: SAMPLE_SPECS.d,
    format: SAMPLE_FORMATS.d,
    status: 'ready',
    media: ['sample://d-1'],
    updated,
  });

  const schedule: ScheduleItem[] = [
    makeSchedule({
      id: 'sample-plan-a',
      title: SAMPLE_TITLES.a,
      date: dates.friday,
      status: 'draft',
      platform: '小红书',
      content_id: SAMPLE_CONTENT.a,
      specId: SAMPLE_SPECS.a,
      format: SAMPLE_FORMATS.a,
      note: '写作中，暂定周五发。',
    }),
    makeSchedule({
      id: 'sample-plan-d',
      title: SAMPLE_TITLES.d,
      date: dates.friday,
      status: 'scheduled',
      platform: '公众号',
      content_id: SAMPLE_CONTENT.d,
      specId: SAMPLE_SPECS.d,
      format: SAMPLE_FORMATS.d,
      note: '手动计划周五，未定具体时刻。',
    }),
    makeSchedule({
      id: 'sample-auto-c',
      title: SAMPLE_TITLES.c,
      date: dates.friday,
      time: '10:00',
      status: 'scheduled',
      platform: '公众号',
      content_id: SAMPLE_CONTENT.c,
      specId: SAMPLE_SPECS.c,
      format: SAMPLE_FORMATS.c,
      source: 'schedule',
      scheduledAt: cScheduledAt,
    }),
    makeSchedule({
      id: 'sample-history-e',
      title: SAMPLE_TITLES.a,
      date: dates.lastSaturday,
      status: 'published',
      platform: '小红书',
      note: '来自旧日历的独立记录，和上面那篇草稿只是同标题。',
    }),
    makeSchedule({
      id: 'sample-event',
      title: '平台活动：冬日生活季',
      date: dates.saturday,
      end_date: addDays(dates.saturday, 1),
      status: 'scheduled',
      platform: '小红书',
      kind: 'event',
      event_type: '平台活动',
      note: '样稿里的平台活动，可在日历里隐藏。',
    }),
  ];

  return { docs: [docA, docB, docC, docD], schedule, claimed: [], dates };
}

export function resetSampleState(now = new Date()): SampleState {
  return createSampleState(now);
}

function updateDoc(state: SampleState, contentId: string, update: (doc: ContentDocument) => ContentDocument): SampleState {
  let changed = false;
  const docs = state.docs.map((doc) => {
    if (doc.id !== contentId) return doc;
    const next = update(doc);
    if (next !== doc) changed = true;
    return next;
  });
  return changed ? { ...state, docs } : state;
}

function updateVariant(
  state: SampleState,
  contentId: string,
  specId: string,
  update: (variant: ContentVariant) => ContentVariant,
): SampleState {
  return updateDoc(state, contentId, (doc) => {
    const variants = (doc.variants || []).map((variant) => (
      variant.specId === specId ? update(variant) : variant
    ));
    return { ...doc, variants, status: derivedDocStatus(variants) };
  });
}

export function sampleVariant(state: SampleState, contentId?: string, specId?: string): ContentVariant | undefined {
  if (!contentId || !specId) return undefined;
  const doc = state.docs.find((item) => item.id === contentId);
  return doc?.variants?.find((variant) => variant.specId === specId);
}

export function sampleIsClaimed(state: SampleState, contentId?: string, specId?: string): boolean {
  if (!contentId || !specId) return false;
  return state.claimed.includes(sampleKey(contentId, specId));
}

export function claimSampleMaterials(state: SampleState, contentId: string, specId: string): SampleState {
  const key = sampleKey(contentId, specId);
  if (state.claimed.includes(key)) return state;
  return { ...state, claimed: [...state.claimed, key] };
}

/** 定稿：只把选中的平台稿改成 ready；母稿或其他平台稿不受影响。 */
export function finalizeSampleDraft(state: SampleState, contentId: string, specId: string): SampleState {
  const variant = sampleVariant(state, contentId, specId);
  if (!variant || variant.status !== 'draft') return state;
  return updateVariant(state, contentId, specId, (item) => ({ ...item, status: 'ready' }));
}

/**
 * 模拟确认发布：幂等。第二次提交同一平台稿不会再写一条发布记录，
 * 也不会把实际日期改成第二次的值。
 */
export function confirmSamplePublish(
  state: SampleState,
  contentId: string,
  specId: string,
  actualDate: string,
): SampleState {
  const doc = state.docs.find((item) => item.id === contentId);
  const variant = doc?.variants?.find((item) => item.specId === specId);
  if (!doc || !variant) return state;
  if (variant.status === 'published') return state;
  const eventId = `sample-pub:${contentId}:${specId}`;
  if ((doc.publications || []).some((item) => item.id === eventId)) return state;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(actualDate) ? actualDate : state.dates.saturday;
  const at = timestampAt(date, '12:00');
  const publication = {
    id: eventId,
    platform: variant.platform,
    at,
    status: 'published',
    specId,
    format: variant.format,
    snapshot: {
      title: variant.title,
      body: variant.body,
      tags: variant.tags,
      media: [...variant.media],
      specId,
    },
    // 样稿只让用户选日期：不凭空展示一个具体发布时刻。
    timeKnown: false,
  } as ContentPublication & { timeKnown?: boolean };
  return updateDoc(state, contentId, (current) => {
    const variants = (current.variants || []).map((item) => (
      item.specId === specId ? { ...item, status: 'published' as const } : item
    ));
    return {
      ...current,
      variants,
      publications: [...(current.publications || []), publication],
      status: derivedDocStatus(variants),
      revision: current.revision + 1,
    };
  });
}

export function samplePublishedCount(state: SampleState): number {
  let count = 0;
  for (const doc of state.docs) {
    count += (doc.publications || []).filter((item) => item.status === 'published').length;
  }
  for (const item of state.schedule) {
    if (item.status === 'published' && !item.content_id) count += 1;
  }
  return count;
}

/** 确认发布的默认日期：有原计划就顺延一天，没有就用本周六。 */
export function sampleDefaultActualDate(state: SampleState, planDate?: string): string {
  return planDate ? addDays(planDate, 1) : state.dates.saturday;
}
