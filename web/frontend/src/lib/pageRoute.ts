/**
 * 页面 ↔ URL 的唯一映射。
 *
 * 页面状态此前只存 localStorage，刷新能续上、但地址栏里没有任何页面信息：
 * 新开标签、收藏、把某一页发给别人、或者从对话里的产物链接回来，都落不到原处。
 * 这里把页面写进 hash（`#/trends`），并兼容既有的产物深链（`#/outputs/<相对路径>`）。
 *
 * 用 hash 而不是 history path：后端只有 `/` 一个入口，path 路由需要服务端回退配置，
 * 而 `linkifyOutputs` 生成的产物链接本来就是 hash 形式，两者共用一套解析。
 */

export interface PageRoute {
  /** 页面 key，是否合法由调用方用白名单校验。 */
  page: string;
  /** `#/outputs/a/b` 里的 `a/b`；其他页面为空串或页内子视角（如 review tab / publish workbench）。 */
  rest: string;
}

export interface LegacySubroute {
  kind: 'media' | 'studioLab';
  rest: string;
}

/**
 * 旧页面路由映射：
 * - RI-021：旧拆解实验页路由合并到唯一的「爆款拆解」入口，保留深链 rest。
 * - RI-024：已下线的「受众问题」旧深链兜底重定向到工作台（不白屏不报错）。
 * - RI-033 / RI-027：占位页移除、实验版合并进正式页、媒体库下沉到内容页、复盘三子页收拢为单入口 Tab。
 * 由 App 在首屏 / hashchange 时用 replaceState 自动重写到规范地址。
 */
export const LEGACY_PAGE_ALIASES: Record<string, string> = {
  breakdownStudio: 'breakdown',
  'breakdown-lab': 'breakdown',
  audienceQuestions: 'dashboard',
  'audience-questions': 'dashboard',
  audience_questions: 'dashboard',
  nicheTrends: 'trends',
  'niche-trends': 'trends',
  templates: 'outputs',
  media: 'outputs',
  studioLab: 'outputs',
  'studio-lab': 'outputs',
  publishLab: 'publish',
  'publish-lab': 'publish',
  analytics: 'review',
  postReview: 'review',
  'post-review': 'review',
  reviewNotes: 'review',
  'review-notes': 'review',
};

/** 旧路由归一化时自带的规范 rest（用于复盘 Tab 与发布工作台视图）。 */
const LEGACY_CANONICAL_REST: Record<string, string> = {
  publishLab: 'workbench',
  'publish-lab': 'workbench',
  analytics: 'analytics',
  postReview: 'postReview',
  'post-review': 'postReview',
  reviewNotes: 'reviewNotes',
  'review-notes': 'reviewNotes',
};

/** 重定向时丢弃旧子路径的旧页面 key，避免把旧后缀误当成目标页深链（如 outputs 目录）。 */
const LEGACY_DROP_REST = new Set([
  'audienceQuestions',
  'audience-questions',
  'audience_questions',
  'nicheTrends',
  'niche-trends',
  'templates',
  'media',
  'studioLab',
  'studio-lab',
]);

export function legacyPageTarget(page: string): string | null {
  return Object.prototype.hasOwnProperty.call(LEGACY_PAGE_ALIASES, page)
    ? LEGACY_PAGE_ALIASES[page]
    : null;
}

export function isLegacyPageHash(hash: string): boolean {
  const match = /^#\/([A-Za-z][\w-]*)(?:\/.*)?$/.exec(hash || '');
  return !!match && !!legacyPageTarget(match[1]);
}

/**
 * 识别下沉进「内容」页的旧入口（媒体库 / 作品工作台实验版），
 * 让 App 重写地址栏到 `#/outputs` 的同时自动拉起对应页内视图，不丢历史数据。
 */
export function parseLegacySubroute(hash: string): LegacySubroute | null {
  const match = /^#\/([A-Za-z][\w-]*)(?:\/(.*))?$/.exec(hash || '');
  if (!match) return null;
  const rawPage = match[1];
  let rest = match[2] ?? '';
  if (rest) {
    try { rest = decodeURIComponent(rest); } catch { /* 畸形百分号编码：按原文处理 */ }
    rest = rest.replace(/\/+$/, '');
  }
  if (rawPage === 'media') return { kind: 'media', rest };
  if (rawPage === 'studioLab' || rawPage === 'studio-lab') return { kind: 'studioLab', rest };
  return null;
}

/** 解析 `#/<page>[/<rest>]`；旧页面别名自动归一，不构成页面链接则返回 null。 */
export function parsePageRoute(hash: string): PageRoute | null {
  const match = /^#\/([A-Za-z][\w-]*)(?:\/(.*))?$/.exec(hash || '');
  if (!match) return null;
  const rawPage = match[1];
  const target = legacyPageTarget(rawPage);
  const page = target ?? rawPage;
  if (Object.prototype.hasOwnProperty.call(LEGACY_CANONICAL_REST, rawPage)) {
    return { page, rest: LEGACY_CANONICAL_REST[rawPage] };
  }
  if (LEGACY_DROP_REST.has(rawPage)) {
    return { page, rest: '' };
  }
  let rest = match[2] ?? '';
  if (rest) {
    try { rest = decodeURIComponent(rest); } catch { /* 畸形百分号编码：按原文处理 */ }
    rest = rest.replace(/\/+$/, '');
  }
  return { page, rest };
}

/** 某个页面在地址栏里的规范形式。 */
export function pageHref(page: string): string {
  return `#/${page}`;
}

/** 带 rest 深链的规范形式（用于内容、用量、复盘、发布和拆解档案的跳转/重写）。 */
export function pageRouteHref(page: string, rest = ''): string {
  const clean = (rest || '').replace(/^\/+|\/+$/g, '');
  return clean ? `#/${page}/${clean}` : pageHref(page);
}
