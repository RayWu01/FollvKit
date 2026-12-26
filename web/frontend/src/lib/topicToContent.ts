import type { ContentDocument, ContentFormat, ContentVariant } from './api';

export interface TopicDraftContext {
  source?: string;
  sourceUrl?: string;
  note?: string;
  platform?: string;
  persona?: string;
  scopeLabel?: string;
  projectId?: string;
  projectName?: string;
  seriesName?: string;
  ideaId?: string;
  autoOpenSkill?: boolean;
}

export interface TopicDraftPayload {
  draftKey: string;
  title: string;
  source: string;
  sourceUrl: string;
  note: string;
  platform: string;
  persona: string;
  scopeLabel: string;
  projectId: string;
  projectName: string;
  seriesName: string;
  ideaId: string;
  autoOpenSkill: boolean;
}

export interface CreatedTopicDraft {
  doc: ContentDocument;
  specId: string;
  topic: TopicDraftPayload;
}

const SUPPORTED_PLATFORM_KEYS = new Set([
  'xiaohongshu',
  'douyin',
  'wechat-oa',
  'weixin-channels',
  'kuaishou',
  'bilibili',
  'zhihu',
  'juejin',
  'toutiao',
  'twitter-x',
]);

const DEFAULT_FORMAT_BY_PLATFORM: Record<string, ContentFormat> = {
  xiaohongshu: 'image',
  douyin: 'video',
  kuaishou: 'video',
  'weixin-channels': 'video',
  bilibili: 'video',
  zhihu: 'article',
  juejin: 'article',
  toutiao: 'article',
  'twitter-x': 'post',
  'wechat-oa': 'article',
};

const PLATFORM_ALIASES: Record<string, string> = {
  xiaohongshu: 'xiaohongshu',
  xhs: 'xiaohongshu',
  小红书: 'xiaohongshu',
  douyin: 'douyin',
  抖音: 'douyin',
  'wechat-oa': 'wechat-oa',
  wechat: 'wechat-oa',
  公众号: 'wechat-oa',
  微信公众号: 'wechat-oa',
  'weixin-channels': 'weixin-channels',
  视频号: 'weixin-channels',
  微信视频号: 'weixin-channels',
  kuaishou: 'kuaishou',
  快手: 'kuaishou',
  bilibili: 'bilibili',
  b站: 'bilibili',
  B站: 'bilibili',
  zhihu: 'zhihu',
  知乎: 'zhihu',
  juejin: 'juejin',
  掘金: 'juejin',
  toutiao: 'toutiao',
  头条: 'toutiao',
  今日头条: 'toutiao',
  'twitter-x': 'twitter-x',
  twitter: 'twitter-x',
  x: 'twitter-x',
};

const PLATFORM_DISPLAY: Record<string, string> = {
  xiaohongshu: '小红书',
  douyin: '抖音',
  'wechat-oa': '公众号',
  'weixin-channels': '视频号',
  kuaishou: '快手',
  bilibili: 'B站',
  zhihu: '知乎',
  juejin: '掘金',
  toutiao: '今日头条',
  'twitter-x': 'X',
};

export function platformDisplayName(platform?: string): string {
  const key = normalizePlatformKey(platform);
  return PLATFORM_DISPLAY[key] || key;
}

/** 将来源平台名/中文标签归一到内容编辑器支持的平台 key；无法识别时回退小红书。 */
export function normalizePlatformKey(raw?: string): string {
  const cleaned = (raw || '').trim();
  if (!cleaned) return 'xiaohongshu';
  if (SUPPORTED_PLATFORM_KEYS.has(cleaned)) return cleaned;
  const direct = PLATFORM_ALIASES[cleaned] || PLATFORM_ALIASES[cleaned.toLowerCase()];
  if (direct) return direct;
  // 处理类似「小红书 · 小 R」的范围前缀
  const prefix = cleaned.split(/[·/\s-]+/)[0]?.trim() || '';
  const fromPrefix = PLATFORM_ALIASES[prefix] || PLATFORM_ALIASES[prefix.toLowerCase()];
  return fromPrefix || 'xiaohongshu';
}

/** 根据平台 key 推导与 config/platforms.json 一致的默认平台稿规格。 */
export function defaultVariantSpecForPlatform(raw?: string): { platform: string; format: ContentFormat; specId: string } {
  const platform = normalizePlatformKey(raw);
  const format: ContentFormat = DEFAULT_FORMAT_BY_PLATFORM[platform] || 'article';
  return { platform, format, specId: `${platform}/${format}` };
}

let draftSeq = 0;

export function normalizeTopicDraft(title: string, context: TopicDraftContext = {}): TopicDraftPayload {
  const cleanTitle = title.trim();
  const platform = normalizePlatformKey(context.platform || context.scopeLabel || context.source);
  draftSeq += 1;
  return {
    draftKey: `topic-${Date.now()}-${draftSeq}`,
    title: cleanTitle,
    source: (context.source || '').trim(),
    sourceUrl: (context.sourceUrl || '').trim(),
    note: (context.note || '').trim(),
    platform,
    persona: (context.persona || '').trim(),
    scopeLabel: (context.scopeLabel || '').trim(),
    projectId: (context.projectId || '').trim(),
    projectName: (context.projectName || '').trim(),
    seriesName: (context.seriesName || '').trim(),
    ideaId: (context.ideaId || '').trim(),
    autoOpenSkill: context.autoOpenSkill === true,
  };
}

/** 构造新建稿件的初始上下文正文，方便用户在内容页内直接查看并用 Skill 起草。 */
export function buildTopicDraftBody(payload: TopicDraftPayload): string {
  const metaLines: string[] = [];
  if (payload.source) {
    metaLines.push(`> 选题来源：${payload.source}${payload.sourceUrl ? `（${payload.sourceUrl}）` : ''}`);
  } else if (payload.sourceUrl) {
    metaLines.push(`> 参考链接：${payload.sourceUrl}`);
  }
  if (payload.seriesName) {
    metaLines.push(`> 所属栏目：${payload.seriesName}`);
  }
  const projectOrScope = payload.projectName || payload.scopeLabel;
  if (projectOrScope) {
    metaLines.push(`> 所属项目/范围：${projectOrScope}`);
  }
  if (payload.persona) {
    metaLines.push(`> 账号画像：${payload.persona}`);
  }
  if (payload.platform) {
    metaLines.push(`> 目标平台：${platformDisplayName(payload.platform)}`);
  }

  const sections: string[] = [];
  if (metaLines.length) sections.push(metaLines.join('\n'));
  if (payload.note) {
    sections.push(`### 核心角度 / 备注\n${payload.note}`);
  }
  if (!sections.length) return '';
  return `${sections.join('\n\n')}\n\n`;
}

/**
 * 把空白新稿填充为带选题上下文的正式内容草稿。
 * 同时填充 master 与初始平台稿 variant：
 * 后端 ContentStore.save() 在检测到 master 变更时会按 master + variants 落盘，
 * 若 variants 为空，platforms 会被清空且新编辑器中间区会显示「还没有平台稿」。
 */
export function buildContentFromTopic(base: ContentDocument, payload: TopicDraftPayload): ContentDocument {
  const body = buildTopicDraftBody(payload);
  const { platform, format, specId } = defaultVariantSpecForPlatform(payload.platform);
  const tags = base.tags || '';
  const initialVariant: ContentVariant = {
    specId,
    platform,
    format,
    title: payload.title,
    body,
    tags,
    media: [],
    status: 'draft',
    basedOn: 1,
  };
  return {
    ...base,
    title: payload.title,
    body,
    tags,
    platforms: [platform],
    master: {
      title: payload.title,
      body,
      tags,
      media: base.master?.media ?? base.media ?? [],
      version: Math.max(1, base.master?.version ?? base.revision ?? 1),
    },
    variants: [initialVariant],
  };
}

const defaultInflight = new Map<string, Promise<CreatedTopicDraft>>();

/**
 * React StrictMode 安全的幂等建稿器：
 * 同一个 draftKey 在挂载→清理→重挂周期内复用同一条 Promise，
 * 既不会重复 POST / PUT 创建两份稿件，也不会因首次 cleanup 丢弃结果。
 * 成功结果由消费方处理完后用 clearTopicDraftInflight 释放；失败时立即释放以便重试。
 * 这样即使创建进行中用户暂时切走页面，回到内容页仍能复用同一篇草稿而不是再建一份。
 */
export function createOrReuseTopicDraft(
  payload: TopicDraftPayload,
  deps: {
    createContent: () => Promise<ContentDocument>;
    saveContent: (doc: ContentDocument) => Promise<ContentDocument>;
  },
  inflight: Map<string, Promise<CreatedTopicDraft>> = defaultInflight,
): Promise<CreatedTopicDraft> {
  const existing = inflight.get(payload.draftKey);
  if (existing) return existing;
  const promise = (async () => {
    const fresh = await deps.createContent();
    const prepared = buildContentFromTopic(fresh, payload);
    const saved = await deps.saveContent(prepared);
    const specId = saved.variants?.[0]?.specId
      || prepared.variants?.[0]?.specId
      || defaultVariantSpecForPlatform(payload.platform).specId;
    return { doc: saved, specId, topic: payload };
  })().catch((err) => {
    inflight.delete(payload.draftKey);
    throw err;
  });
  inflight.set(payload.draftKey, promise);
  return promise;
}

export function clearTopicDraftInflight(
  draftKey: string,
  inflight: Map<string, Promise<CreatedTopicDraft>> = defaultInflight,
): void {
  inflight.delete(draftKey);
}

const TOPIC_BANNER_PREFIX = 'follvkit-topic-banner:';

export function saveTopicBannerContext(contentId: string, topic: TopicDraftPayload): void {
  if (!contentId) return;
  try {
    sessionStorage.setItem(`${TOPIC_BANNER_PREFIX}${contentId}`, JSON.stringify(topic));
  } catch { /* 存储不可用时仅跳过持久化 */ }
}

export function readTopicBannerContext(contentId: string): TopicDraftPayload | null {
  if (!contentId) return null;
  try {
    const raw = sessionStorage.getItem(`${TOPIC_BANNER_PREFIX}${contentId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed.title !== 'string' || !parsed.title.trim()) return null;
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    return {
      draftKey: text(parsed.draftKey),
      title: parsed.title.trim(),
      source: text(parsed.source),
      sourceUrl: text(parsed.sourceUrl),
      note: text(parsed.note),
      platform: text(parsed.platform),
      persona: text(parsed.persona),
      scopeLabel: text(parsed.scopeLabel),
      projectId: text(parsed.projectId),
      projectName: text(parsed.projectName),
      seriesName: text(parsed.seriesName),
      ideaId: text(parsed.ideaId),
      autoOpenSkill: parsed.autoOpenSkill === true,
    };
  } catch {
    return null;
  }
}

export function clearTopicBannerContext(contentId: string): void {
  if (!contentId) return;
  try {
    sessionStorage.removeItem(`${TOPIC_BANNER_PREFIX}${contentId}`);
  } catch { /* ignore */ }
}

export function safeTopicSourceUrl(value?: string): string {
  if (!value || value.includes('\\')) return '';
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) <= 32 || /\s/.test(value[i])) return '';
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname || parsed.username || parsed.password) return '';
    return value;
  } catch {
    return '';
  }
}
