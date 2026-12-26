/**
 * 媒体库的筛选与统计。
 *
 * 抽成纯函数有两个原因：
 *   1. 筛选有五个维度（类型/来源/画幅/使用情况/关键词），组合起来容易漏；
 *   2. 「未被选用」是清理素材时最关键的判断，算错了会让人删掉还在用的图。
 *
 * 类型用 `import type` 引入，编译后会被擦除，因此这个模块可以脱离组件单测。
 */
import type { MediaFacts, MediaSource } from './api';

export type MediaKindFilter = 'all' | 'image' | 'video';
export type MediaUsageFilter = 'all' | 'used' | 'unused';

export interface MediaFilters {
  query: string;
  kind: MediaKindFilter;
  source: 'all' | MediaSource;
  /** 画幅标签，如 '3:4'；'all' 表示不限 */
  aspect: string;
  usage: MediaUsageFilter;
}

export const EMPTY_MEDIA_FILTERS: MediaFilters = {
  query: '', kind: 'all', source: 'all', aspect: 'all', usage: 'all',
};

/**
 * 单个素材是否命中筛选。
 *
 * @param titleHit 关键词命中所属内容的标题。命中标题时整组保留——
 *                 搜「英语闯关」应该看到这篇内容的全部图，而不是只有文件名里带这四个字的。
 */
export function matchesMediaFilters(
  item: MediaFacts,
  filters: MediaFilters,
  titleHit = false,
): boolean {
  if (filters.kind !== 'all' && item.kind !== filters.kind) return false;
  if (filters.source !== 'all' && item.source !== filters.source) return false;
  if (filters.aspect !== 'all' && item.aspect !== filters.aspect) return false;
  if (filters.usage === 'used' && !item.inContent) return false;
  if (filters.usage === 'unused' && item.inContent) return false;

  const query = filters.query.trim().toLowerCase();
  if (!query) return true;
  return titleHit || item.name.toLowerCase().includes(query);
}

/**
 * 未使用素材的统计。`inContent` 为 false 表示没有任何内容引用它。
 */
export function summarizeUsage(items: MediaFacts[]): {
  total: number;
  unused: number;
  unusedBytes: number;
} {
  let unused = 0;
  let unusedBytes = 0;
  for (const item of items) {
    if (item.inContent) continue;
    unused += 1;
    unusedBytes += item.size || 0;
  }
  return { total: items.length, unused, unusedBytes };
}

/**
 * 清理视角下按体积从大到小排；其它视角保持传入顺序
 * （后端已经排好：封面最前、已选用优先、再按时间倒序）。
 */
export function sortForUsage<T extends MediaFacts>(items: T[], usage: MediaUsageFilter): T[] {
  if (usage !== 'unused') return items;
  return [...items].sort((a, b) => (b.size || 0) - (a.size || 0));
}

/** 从现有数据里挑出可用的画幅选项，按宽高比从宽到窄。 */
export function aspectOptionsOf(items: MediaFacts[]): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    if (item.aspect) seen.add(item.aspect);
  }
  return [...seen].sort((a, b) => {
    const ratio = (label: string) => {
      const [width, height] = label.split(':').map(Number);
      if (!width || !height) return 0;
      return width / height;
    };
    return ratio(b) - ratio(a);
  });
}
