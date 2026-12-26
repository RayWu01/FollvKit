/**
 * 「发现」轻提示的本地状态判断。
 *
 * 只做纯本地判断：看浏览器里有没有热点快照、快照够不够新、本地有没有对标账号占位记录；
 * 不请求接口、不采集数据。组件自己负责渲染与关闭，这里保持纯函数便于静态回归测试。
 */

/** 关闭提示后记住用户的选择；与现有 follvkit_* 存储键风格一致。 */
export const DISCOVER_TIP_DISMISS_KEY = 'follvkit_discover_tip_dismissed';
/** 对标账号页当前只有占位骨架，真实账号状态等接通后再写入；先预留本地键。 */
export const WATCHLIST_COUNT_KEY = 'follvkit_watchlist_placeholder';

export interface DiscoverTipInput {
  /** 本地记录的对标账号数量；当前占位阶段默认为 0。 */
  watchlistCount: number;
  /** 浏览器里是否有可读的热点快照。 */
  hasTrendSnapshot: boolean;
  /** 快照是否仍在「够新」窗口内。 */
  trendFresh: boolean;
  /** 可选：快照年龄文案，如「3 小时前」。 */
  trendAgeText?: string;
}

export type DiscoverTipKind = 'watchlist' | 'trends' | 'recent';

export interface DiscoverTipCopy {
  kind: DiscoverTipKind;
  text: string;
  actionLabel: string;
  target: 'watchlist' | 'trends';
  /** true 表示已看过/已有内容时的弱提示，不抢注意力。 */
  quiet: boolean;
}

/** 按本地状态选一条最值得说的提示；已看过热点且已有账号时退化成最近更新弱提示。 */
export function buildDiscoverTip(input: DiscoverTipInput): DiscoverTipCopy {
  if (!Number.isFinite(input.watchlistCount) || input.watchlistCount <= 0) {
    return {
      kind: 'watchlist',
      text: '有 0 个对标账号，加几个常看账号会更清楚内容方向。',
      actionLabel: '去看看',
      target: 'watchlist',
      quiet: false,
    };
  }
  if (!input.hasTrendSnapshot || !input.trendFresh) {
    return {
      kind: 'trends',
      text: '今天的热点看了吗？',
      actionLabel: '去看看',
      target: 'trends',
      quiet: false,
    };
  }
  return {
    kind: 'recent',
    text: input.trendAgeText
      ? `热点刚看过，最近更新于${input.trendAgeText}。`
      : '热点刚看过，最近更新已是最新。',
    actionLabel: '查看',
    target: 'trends',
    quiet: true,
  };
}

export function isDiscoverTipDismissed(): boolean {
  try { return localStorage.getItem(DISCOVER_TIP_DISMISS_KEY) === '1'; } catch { return false; }
}

export function dismissDiscoverTip(): void {
  try { localStorage.setItem(DISCOVER_TIP_DISMISS_KEY, '1'); } catch { /* 存储不可用只影响本次关闭 */ }
}

/** 占位阶段没有后端接口，只读取本地预留列表；没有记录时按 0 个对标账号处理。 */
export function readWatchlistCount(): number {
  try {
    const raw = localStorage.getItem(WATCHLIST_COUNT_KEY);
    if (!raw) return 0;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}
