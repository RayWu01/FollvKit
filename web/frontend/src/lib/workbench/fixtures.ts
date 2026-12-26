/**
 * 隔离验收样本。
 *
 * 只在地址栏明确带 `?workbench=<name>` 时读取；生产首页默认不加载，
 * 也不会因为存在样本就生成待办。样本不调用任何写接口，不读正式数据。
 * 每个样本都从传入的 now 推日期，便于固定时钟测试和长期截图。
 */

import type {
  AnalyticsPlatform,
  ContentDocument,
  ContentPublication,
  ContentVariant,
  Idea,
  PublishingPolicy,
  ScheduleItem,
} from '../api';
import type {
  ReviewCompletion,
  ReviewRule,
  SourceSlice,
  WorkbenchData,
} from './model';
import { addDays, dateKey, parseDateKey } from './model';

export const FIXTURE_NAMES = ['target', 'discover', 'publish-missing', 'empty', 'partial'] as const;
export type FixtureName = typeof FIXTURE_NAMES[number];

function ready<T>(records: T, at: number): SourceSlice<T> {
  return { records, availability: 'ready', asOf: at };
}

function unavailable<T>(records: T, message: string): SourceSlice<T> {
  return { records, availability: 'unavailable', asOf: null, error: message };
}

function seconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

function at(day: string, hour: number, minute = 0): number {
  const date = parseDateKey(day);
  date.setHours(hour, minute, 0, 0);
  return seconds(date);
}

function nextMonday(today: string): string {
  const date = parseDateKey(today);
  const day = date.getDay(); // 0=周日
  const delta = day === 1 ? 7 : (8 - day) % 7;
  return addDays(today, delta);
}

function variant(overrides: Partial<ContentVariant> & Pick<ContentVariant, 'specId' | 'platform' | 'format'>): ContentVariant {
  return {
    title: '',
    body: '',
    tags: '',
    media: [],
    status: 'draft',
    basedOn: 1,
    ...overrides,
  };
}

function publication(
  id: string,
  platform: string,
  specId: string,
  publishedAt: number,
  title: string,
): ContentPublication {
  return {
    id,
    platform,
    at: publishedAt,
    status: 'published',
    specId,
    format: 'image',
    snapshot: { title, body: '样本正文', media: [], specId },
  };
}

function doc(
  id: string,
  title: string,
  updatedAt: number,
  variants: ContentVariant[],
  publications: ContentPublication[] = [],
): ContentDocument {
  return {
    id,
    title,
    body: '样本正文',
    tags: '',
    platforms: [...new Set(variants.map((item) => item.platform))],
    media: [],
    overrides: {},
    status: 'draft',
    revision: 2,
    updated: updatedAt,
    master: { title, body: '样本正文', tags: '', media: [], version: 1 },
    variants,
    publications,
  };
}

function schedule(
  id: string,
  title: string,
  date: string,
  platform: string,
  status: string,
  extra: Partial<ScheduleItem> = {},
): ScheduleItem {
  return {
    id,
    title,
    date,
    platform,
    time: '',
    status,
    note: '',
    kind: 'content',
    ...extra,
  };
}

function idea(id: string, title: string, status: Idea['status'], source: string): Idea {
  return {
    id,
    title,
    note: '',
    source,
    source_url: '',
    status,
    created: 0,
    updated: 0,
    position: 0,
    scheduled: '',
    schedule_id: '',
  };
}

interface Sample {
  ideas: Idea[];
  contents: ContentDocument[];
  schedule: ScheduleItem[];
  analytics: AnalyticsPlatform[];
  goal?: WorkbenchData['goal'];
  reviewRules?: ReviewRule[] | null;
  reviewCompletions?: ReviewCompletion[];
  failed?: { ideas?: string; contents?: string; schedule?: string; analytics?: string };
}

function baseAnalytics(xhsLoggedIn: boolean): AnalyticsPlatform[] {
  return [
    { platform: 'xiaohongshu', name: '小红书', loggedIn: xhsLoggedIn },
    { platform: 'douyin', name: '抖音', loggedIn: false },
    { platform: 'bilibili', name: 'B站', loggedIn: false },
  ];
}

function targetSample(now: Date): Sample {
  const today = dateKey(now);
  const tomorrow = addDays(today, 1);
  const third = addDays(today, 2);
  const periodStart = nextMonday(today);
  const periodEnd = addDays(periodStart, 6);

  const house: ContentDocument = doc('看房时怎么判断房间吵不吵', '看房时怎么判断房间吵不吵', now.getTime() / 1000 - 3600, [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
      title: '看房时怎么判断房间吵不吵', status: 'ready',
      media: ['fixture/house/cover.jpg'], body: '开窗、关窗、走廊三项检查。',
    }),
    variant({
      specId: 'douyin/video', platform: 'douyin', format: 'video',
      title: '看房时怎么判断房间吵不吵', status: 'draft',
      media: [], body: '口播稿已定，成片还没剪。',
    }),
  ]);

  const commute: ContentDocument = doc('通勤噪音自救指南', '通勤噪音自救指南', now.getTime() / 1000 - 7200, [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
      title: '通勤噪音自救指南', status: 'draft', body: '大纲已列，还没写完。',
    }),
  ]);

  const subway: ContentDocument = doc('地铁上的噪音', '地铁上的噪音', now.getTime() / 1000 - 86400 * 2, [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
      title: '地铁上的噪音', status: 'published', media: ['fixture/subway/cover.jpg'],
    }),
  ], [
    publication('pub-subway', 'xiaohongshu', 'xiaohongshu/image', at(addDays(today, -8), 20, 10), '地铁上的噪音'),
  ]);

  const piano: ContentDocument = doc('邻居的深夜钢琴', '邻居的深夜钢琴', now.getTime() / 1000 - 86400 * 3, [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
      title: '邻居的深夜钢琴', status: 'published', media: ['fixture/piano/cover.jpg'],
    }),
  ], [
    publication('pub-piano', 'xiaohongshu', 'xiaohongshu/image', at(addDays(today, -9), 21, 0), '邻居的深夜钢琴'),
  ]);

  const windowDoc: ContentDocument = doc('窗外那条路', '窗外那条路', now.getTime() / 1000 - 86400 * 4, [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
      title: '窗外那条路', status: 'published', media: ['fixture/window/cover.jpg'],
    }),
  ], [
    publication('pub-window', 'xiaohongshu', 'xiaohongshu/image', at(addDays(today, -10), 19, 30), '窗外那条路'),
  ]);

  const weekend: ContentDocument = doc('周末去哪儿', '周末去哪儿', now.getTime() / 1000 - 86400, [
    variant({
      specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
      title: '周末去哪儿', status: 'ready', media: ['fixture/weekend/cover.jpg'],
      scheduledAt: at(third, 18, 0), scheduledStatus: 'pending',
    }),
    variant({
      specId: 'douyin/video', platform: 'douyin', format: 'video',
      title: '周末去哪儿', status: 'ready', media: ['fixture/weekend/clip.mp4'],
      scheduledAt: at(third, 18, 0), scheduledStatus: 'pending',
    }),
  ]);

  return {
    ideas: [
      idea('idea-1', '租房时最容易忽略的三个噪音源', 'pending', '头条'),
      idea('idea-2', '邻居装修合法时段怎么查', 'pending', '微博'),
      idea('idea-3', '隔音棉到底有没有用', 'shortlisted', '拆解'),
      idea('idea-4', '已经做成图文的老题', 'used', '手动'),
    ],
    contents: [house, commute, subway, piano, windowDoc, weekend],
    schedule: [
      schedule('s-house-xhs', '看房时怎么判断房间吵不吵', today, '小红书', 'draft', {
        content_id: house.id, specId: 'xiaohongshu/image', time: '19:30',
      }),
      schedule('s-house-douyin', '看房时怎么判断房间吵不吵', tomorrow, '抖音', 'draft', {
        content_id: house.id, specId: 'douyin/video', time: '12:00',
      }),
      schedule('s-weekend-xhs', '周末去哪儿', third, '小红书', 'scheduled', {
        content_id: weekend.id, specId: 'xiaohongshu/image', time: '18:00',
      }),
      schedule('s-weekend-douyin', '周末去哪儿', third, '抖音', 'scheduled', {
        content_id: weekend.id, specId: 'douyin/video', time: '18:00',
      }),
      schedule('s-commute', '通勤噪音自救指南', periodStart, '小红书', 'scheduled', {
        content_id: commute.id, specId: 'xiaohongshu/image', time: '10:00',
      }),
      schedule('s-event', '平台活动：居家好物节', addDays(today, 4), '', 'idea', {
        kind: 'event', event_type: '平台活动', time: '00:00',
      }),
    ],
    analytics: baseAnalytics(true),
    goal: {
      unit: 'platform-post',
      target: 3,
      periodStart,
      periodEnd,
      slotsPerIdea: 1,
    },
    reviewRules: [{ id: 'rule-xhs-7', platform: 'xiaohongshu', periodDays: 7 }],
    reviewCompletions: [
      { publicationId: 'pub-window', contentId: windowDoc.id, specId: 'xiaohongshu/image', periodIndex: 1, completedAt: addDays(today, -3) },
    ],
  };
}

function discoverSample(now: Date): Sample {
  const today = dateKey(now);
  const periodStart = nextMonday(today);
  return {
    ideas: [idea('idea-empty-1', '一个还没判断的候选', 'pending', '头条')],
    contents: [doc('一篇没有计划日的草稿', '一篇没有计划日的草稿', now.getTime() / 1000 - 3600, [
      variant({ specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image', title: '一篇没有计划日的草稿' }),
    ])],
    schedule: [],
    analytics: baseAnalytics(false),
    goal: {
      unit: 'platform-post',
      target: 4,
      periodStart,
      periodEnd: addDays(periodStart, 6),
      slotsPerIdea: 1,
    },
    reviewRules: [{ id: 'rule-xhs-7', platform: 'xiaohongshu', periodDays: 7 }],
    reviewCompletions: [],
  };
}

function publishMissingSample(now: Date): Sample {
  const today = dateKey(now);
  const tomorrow = addDays(today, 1);
  const video: ContentDocument = doc('明日计划发布的视频', '明日计划发布的视频', now.getTime() / 1000 - 1800, [
    variant({
      specId: 'douyin/video', platform: 'douyin', format: 'video',
      title: '明日计划发布的视频', status: 'draft', media: [], body: '口播稿好了，成片没剪。',
    }),
  ]);
  return {
    ideas: [idea('idea-pm-1', '视频选题', 'shortlisted', '手动')],
    contents: [video],
    schedule: [schedule('s-video', '明日计划发布的视频', tomorrow, '抖音', 'draft', {
      content_id: video.id, specId: 'douyin/video', time: '12:00',
    })],
    analytics: baseAnalytics(false),
    goal: null,
    reviewRules: [{ id: 'rule-xhs-7', platform: 'xiaohongshu', periodDays: 7 }],
    reviewCompletions: [],
  };
}

function buildData(sample: Sample, now: Date): WorkbenchData {
  const updated = now.getTime();
  return {
    now,
    ideas: sample.failed?.ideas
      ? unavailable([], sample.failed.ideas)
      : ready(sample.ideas, updated),
    contents: sample.failed?.contents
      ? unavailable([], sample.failed.contents)
      : ready(sample.contents, updated),
    schedule: sample.failed?.schedule
      ? unavailable([], sample.failed.schedule)
      : ready(sample.schedule, updated),
    policy: ready<PublishingPolicy | null>({ mode: 'manual', automaticSubmission: false }, updated),
    analytics: sample.failed?.analytics
      ? unavailable([], sample.failed.analytics)
      : ready(sample.analytics, updated),
    goal: sample.goal || null,
    goalState: sample.goal ? 'ready' : 'not_configured',
    reviewRules: sample.reviewRules || null,
    reviewState: sample.reviewRules ? 'ready' : 'not_configured',
    reviewCompletions: sample.reviewCompletions || [],
  };
}

/** 生成隔离样本；`name` 必须来自 FIXTURE_NAMES。 */
export function loadFixture(name: FixtureName, now: Date): WorkbenchData {
  switch (name) {
    case 'discover':
      return buildData(discoverSample(now), now);
    case 'publish-missing':
      return buildData(publishMissingSample(now), now);
    case 'empty':
      return buildData({
        ideas: [], contents: [], schedule: [], analytics: baseAnalytics(false),
        goal: null, reviewRules: null, reviewCompletions: [],
      }, now);
    case 'partial': {
      const today = dateKey(now);
      const publishDoc: ContentDocument = doc('今天要发的图文', '今天要发的图文', now.getTime() / 1000 - 900, [
        variant({
          specId: 'xiaohongshu/image', platform: 'xiaohongshu', format: 'image',
          title: '今天要发的图文', status: 'ready', media: ['fixture/today/cover.jpg'],
        }),
      ]);
      return buildData({
        ideas: [],
        contents: [publishDoc],
        schedule: [schedule('s-today', '今天要发的图文', today, '小红书', 'draft', {
          content_id: publishDoc.id, specId: 'xiaohongshu/image', time: '20:00',
        })],
        analytics: baseAnalytics(false),
        failed: {
          ideas: '选题接口超时（样本）',
          analytics: '账号数据读取失败（样本）',
        },
      }, now);
    }
    case 'target':
    default:
      return buildData(targetSample(now), now);
  }
}

/** 供页面在测试样本里显示一个稳定的人话标题。 */
export const FIXTURE_LABEL: Record<FixtureName, string> = {
  target: '全部模块齐备',
  discover: '候选不足，需要发现',
  'publish-missing': '要发布但缺成片',
  empty: '各来源已核实且无待办',
  partial: '部分来源失败',
};
