/**
 * 内容领域类型：稿件状态、平台、列表筛选、编辑器操作。
 * 与后端 ContentDocument 一一对应，UI 层不再重复定义字符串字面量。
 */

/** 稿件状态。unknown = 从旧目录导入但没有可识别状态。 */
import specsFile from '../../../../config/platforms.json';

export type ContentStatus = 'draft' | 'ready' | 'published' | 'unknown';

/** 状态 → 中文文案 */
export const STATUS_LABEL: Record<ContentStatus, string> = {
  draft: '草稿',
  ready: '待发布',
  published: '已发布',
  unknown: '未标记',
};

/** 状态 → Badge 语义色 */
export const STATUS_TONE: Record<ContentStatus, 'success' | 'draft' | 'progress' | 'danger' | 'neutral'> = {
  draft: 'draft',
  ready: 'progress',
  published: 'success',
  unknown: 'neutral',
};

/**
 * 平台键留在代码里（类型要能推导出字面量联合），中文短名来自
 * config/platforms.json 的 shortLabels —— 名称只写一份，避免两处不一致。
 */
const PLATFORM_KEYS = [
  'xiaohongshu', 'douyin', 'kuaishou', 'weixin-channels', 'zhihu',
  'juejin', 'toutiao', 'twitter-x', 'bilibili', 'wechat-oa',
] as const;

export type PlatformKey = (typeof PLATFORM_KEYS)[number];

const SHORT_LABELS: Record<string, string> =
  (specsFile as { shortLabels: Record<string, string> }).shortLabels;

export const CONTENT_PLATFORMS: { key: PlatformKey; label: string }[] =
  PLATFORM_KEYS.map((key) => ({ key, label: SHORT_LABELS[key] ?? key }));

const PLATFORM_LABELS: Record<string, string> = Object.fromEntries(
  CONTENT_PLATFORMS.map((p) => [p.key, p.label]),
);

export const platformLabel = (key: string): string => PLATFORM_LABELS[key] ?? key;

/** 列表的多维筛选条件 */
export interface ContentFilters {
  query: string;
  status: ContentStatus | '';
  platform: string;
  tag: string;
}

export const EMPTY_FILTERS: ContentFilters = { query: '', status: '', platform: '', tag: '' };

export type SortKey = 'title' | 'status' | 'updated';
export type SortDirection = 1 | -1;

export interface ContentSort {
  key: SortKey;
  direction: SortDirection;
}

/** 列表行需要的字段（列表接口的超集裁剪） */
export interface ContentRow {
  id: string;
  title: string;
  tags: string[];
  status: ContentStatus;
  platforms: string[];
  /** 秒级时间戳 */
  updated: number;
  cover?: string;
  error?: string;
}

/** 编辑器工具栏的分组操作 */
export interface EditorToolbarGroup {
  label: string;
  actions: EditorAction[];
}

export interface EditorAction {
  id: string;
  label: string;
  shortcut?: string;
  /** true 表示收进「更多」菜单，避免工具栏换行 */
  overflow?: boolean;
}

export const EDITOR_TOOLBAR: EditorToolbarGroup[] = [
  {
    label: '文本格式',
    actions: [
      { id: 'bold', label: '加粗', shortcut: '⌘B' },
      { id: 'italic', label: '斜体', shortcut: '⌘I' },
      { id: 'heading', label: '小标题' },
      { id: 'quote', label: '引用' },
      { id: 'list', label: '列表' },
      { id: 'link', label: '链接', overflow: true },
    ],
  },
  {
    label: '插入块',
    actions: [
      { id: 'image', label: '图片' },
      { id: 'divider', label: '分割线' },
      { id: 'hashtags', label: '话题标签' },
      { id: 'card', label: '金句卡片', overflow: true },
    ],
  },
  {
    label: 'AI 助手',
    actions: [
      { id: 'polish', label: '润色' },
      { id: 'adapt', label: '多平台适配' },
      { id: 'check', label: '事实检查' },
      { id: 'outline', label: '生成大纲', overflow: true },
    ],
  },
];

/** 阅读时长估算：中文按 400 字/分钟，英文按 200 词/分钟混算 */
export function readingMinutes(text: string): number {
  const chars = text.replace(/\s/g, '').length;
  return Math.max(1, Math.round(chars / 400));
}

/** 正文字数：中文字符按字计，连续英文按词计 */
export function wordCount(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const words = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + words;
}
