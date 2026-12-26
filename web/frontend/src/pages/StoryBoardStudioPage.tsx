import { AiMark } from '../components/AiMark';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  archiveContent, createContent, executeSkill, exportManualPackage, fetchContent, fetchContentMedia,
  fetchAccounts, fetchContents, fetchOutputContent, mediaUrl, recordContentPublication, runAgent,
  recordSkillRun, saveContent, setContentSchedule, updateContentPublication, uploadContentMedia,
} from '../lib/api';
import type {
  ContentDocument, ContentMaster, ContentMedia, ContentVariant,
} from '../lib/api';
import {
  PLATFORM_SPECS, SPEC_BY_ID, defaultSpecForPlatform, specsForPlatform,
} from '../types/platform-spec';
import type { PlatformSpec } from '../types/platform-spec';
import {
  IconAlert, IconBold, IconCalendar, IconCheck, IconChevron, IconCopy, IconDivider,
  IconExternal, IconFolder, IconHeading, IconImage, IconItalic, IconLayers, IconList,
  IconClock, IconPlus, IconPublish, IconQuote, IconRefresh, IconSparkle, IconTrash, IconVideo,
} from '../components/icons';
import Button from '../components/ui/Button';
import Badge from '../components/ui/Badge';
import Drawer from '../components/ui/Drawer';
import StoryBoardPreview from './StoryBoardPreview';
import OutputsPage from '../components/OutputsPage';
import { fetchStageSkills } from '../lib/contentSkillsApi';
import MediaLibraryPage from '../components/MediaLibraryPage';
import ContentSkillDrawer from '../components/ContentSkillDrawer';
import type { ContentSkillRunRecord, ContentSkillStage } from '../lib/contentSkills';
import {
  clearTopicBannerContext,
  platformDisplayName,
  readTopicBannerContext,
  safeTopicSourceUrl,
} from '../lib/topicToContent';
import type { TopicDraftPayload } from '../lib/topicToContent';
import styles from './StoryBoard.module.css';

const RAIL = 56;

const STATUS_TEXT: Record<ContentVariant['status'], string> = {
  empty: '未创建', draft: '草稿', ready: '待发布', published: '已发布',
};
const STATUS_TONE: Record<ContentVariant['status'], 'neutral' | 'draft' | 'progress' | 'success'> = {
  empty: 'neutral', draft: 'draft', ready: 'progress', published: 'success',
};

const count = (value: string) => [...value].length;
const ROLE_LABEL: Record<ContentMedia['role'], string> = {
  cover: '封面', uploaded: '上传', generated: '生成', source: '原图', asset: '素材',
};

const QUICK_SKILL_STAGES: { key: Exclude<ContentSkillStage, 'all' | 'compliance'>; label: string }[] = [
  { key: 'polish', label: '润色打磨' },
  { key: 'title', label: '标题钩子' },
  { key: 'create', label: '写作起稿' },
  { key: 'card', label: '卡片配图' },
];

interface SkillRun {
  id: string;
  skill: string;
  displayName?: string;
  origin?: string;
  stage?: string;
  status?: string;
  degraded?: boolean;
  degradedReason?: string;
  label: string;
  target: string;
  summary: string;
  output?: string;
  result?: ContentSkillRunRecord['result'];
  at: string;
  timestamp?: number;
  specId?: string;
  before?: { title: string; body: string; tags: string };
}

/** 可生成的产物层。正文必选，其余按需开启。 */
type RewriteLayer = 'body' | 'title' | 'tags' | 'cover' | 'hook';

const ALL_LAYERS: RewriteLayer[] = ['body', 'title', 'tags', 'cover', 'hook'];

const LAYER_META: { key: RewriteLayer; label: string; hint: string; required?: boolean }[] = [
  { key: 'body', label: '正文', hint: '平台原生文案，必选', required: true },
  { key: 'title', label: '标题', hint: '按平台标题规则单独写' },
  { key: 'tags', label: '话题', hint: '按平台习惯生成话题或标签' },
  { key: 'cover', label: '封面文案', hint: '给封面图用的短句，不进正文' },
  { key: 'hook', label: '首句钩子', hint: '开头第一句的备用写法' },
];

/** 批量改写的单平台提案：生成后先看，逐个决定是否应用。 */
interface BatchRewriteItem {
  specId: string;
  label: string;
  platform: string;
  /** 这个平台稿原本不存在 → 应用时会新建 */
  isNew: boolean;
  before: { title: string; body: string; tags: string };
  after: { title?: string; body?: string; tags?: string; cover?: string; hook?: string };
  bodyLimit: number;
  titleLimit: number | null;
  /** 正文与母版不同 → 可能是手改过的，覆盖前要提醒 */
  handEdited: boolean;
  /** 正在生成：卡片先出现，内容逐条填进来 */
  pending?: boolean;
  /** 正在写入（保存中）：按钮要禁用并给出文字，不能只是“点了没反应” */
  applying?: boolean;
  error?: string;
  applied?: boolean;
}


const countWords = (text: string) => {
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const words = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + words;
};
const minutesOf = (text: string) => Math.max(1, Math.round(countWords(text) / 400));

function columnsFor(
  mode: 'wide' | 'compact' | 'mid' | 'narrow',
  masterCollapsed: boolean,
  previewOpen: boolean,
  width: number,
) {
  if (mode === 'wide') {
    const tight = width < 1200;
    const master = masterCollapsed ? RAIL : previewOpen ? (tight ? 260 : 300) : 360;
    const preview = previewOpen ? (tight ? 340 : 380) : RAIL;
    return `${master}px minmax(0, 1fr) ${preview}px`;
  }
  if (mode === 'compact') {
    const master = masterCollapsed ? RAIL : previewOpen ? 280 : 320;
    return `${master}px minmax(0, 1fr) ${previewOpen ? 320 : RAIL}px`;
  }
  if (mode === 'mid') {
    return masterCollapsed ? `${RAIL}px minmax(0, 1fr)` : 'minmax(240px, 0.55fr) minmax(0, 1fr)';
  }
  return 'minmax(0, 1fr)';
}

function deriveStatus(variants: ContentVariant[]): string {
  const states = variants.filter((v) => v.status !== 'empty').map((v) => v.status);
  if (states.length && states.every((s) => s === 'published')) return 'published';
  if (states.includes('ready')) return 'ready';
  return 'draft';
}

function variantIssues(spec: PlatformSpec, variant: ContentVariant, pool: ContentMedia[]): string[] {
  const issues: string[] = [];
  const titleLen = count(variant.title);
  if (spec.titleLimit && titleLen > spec.titleLimit) {
    issues.push(`标题 ${titleLen}/${spec.titleLimit} 字，超出平台上限`);
  }
  const bodyLen = count(variant.body);
  if (bodyLen > spec.bodyLimit) {
    issues.push(`正文 ${bodyLen}/${spec.bodyLimit} 字，超出平台上限`);
  }
  const kinds = variant.media.map((path) => pool.find((item) => item.path === path)?.kind).filter(Boolean);
  if (spec.mediaRequired && !variant.media.length) {
    issues.push('这个平台必须附带媒体');
  }
  if (spec.videoOnly && !kinds.includes('video')) {
    issues.push('这个平台只接收视频');
  }
  const imageCount = kinds.filter((kind) => kind === 'image').length;
  if (spec.imageRange && imageCount) {
    const [min, max] = spec.imageRange;
    if (imageCount < min || imageCount > max) {
      issues.push(`图片数量 ${imageCount}，平台要求 ${min}–${max} 张`);
    }
  }
  return issues;
}

/** 纯文本 + Markdown 标记的小工具栏，保留最基本的排版能力。 */
function MarkdownField({
  value, onChange, rows, ariaLabel,
}: { value: string; onChange: (v: string) => void; rows: number; ariaLabel: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const wrap = (before: string, after = before) => {
    const el = ref.current;
    if (!el) return;
    const { selectionStart: start, selectionEnd: end } = el;
    const next = value.slice(0, start) + before + value.slice(start, end) + after + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + before.length, end + before.length);
    });
  };
  return (
    <div className={styles.mdField}>
      <div className={styles.mdBar} role="toolbar" aria-label="正文格式">
        <button type="button" className={styles.mdBtn} title="加粗" aria-label="加粗" onClick={() => wrap('**')}><IconBold size={14} /></button>
        <button type="button" className={styles.mdBtn} title="斜体" aria-label="斜体" onClick={() => wrap('*')}><IconItalic size={14} /></button>
        <button type="button" className={styles.mdBtn} title="小标题" aria-label="小标题" onClick={() => wrap('## ', '')}><IconHeading size={14} /></button>
        <button type="button" className={styles.mdBtn} title="引用" aria-label="引用" onClick={() => wrap('> ', '')}><IconQuote size={14} /></button>
        <button type="button" className={styles.mdBtn} title="列表" aria-label="列表" onClick={() => wrap('- ', '')}><IconList size={14} /></button>
        <button type="button" className={styles.mdBtn} title="分割线" aria-label="分割线" onClick={() => wrap('\n\n---\n\n', '')}><IconDivider size={14} /></button>
        <span className={styles.mdMeta}>{countWords(value)} 字 · 约 {minutesOf(value)} 分钟</span>
      </div>
      <textarea ref={ref} className={styles.textarea} rows={rows} value={value}
        aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

const EMPTY_MASTER: ContentMaster = { title: '', body: '', tags: '', media: [], version: 0 };

/** 把后端稿件整理为编辑器使用的母版 + 平台稿；旧稿没有 variants 时按 platforms 补齐。 */
function normalizeContentDocument(next: ContentDocument): { master: ContentMaster; variants: ContentVariant[] } {
  const nextMaster: ContentMaster = next.master ?? {
    title: next.title, body: next.body, tags: next.tags, media: next.media ?? [], version: next.revision,
  };
  if (!nextMaster.title || (nextMaster.title === next.id && !nextMaster.body)) {
    nextMaster.title = '未命名内容';
  }
  let nextVariants = (next.variants ?? []).map((variant) => (
    variant.title === next.id ? { ...variant, title: nextMaster.title } : variant
  ));
  if (!nextVariants.length) {
    nextVariants = (next.platforms?.length ? next.platforms : []).map((platform) => {
      const base = defaultSpecForPlatform(platform);
      return {
        specId: base.id, platform: base.key, format: base.format,
        title: next.title, body: next.overrides?.[platform] ?? next.body,
        tags: next.tags, media: next.media ?? [],
        status: next.status === 'published' ? 'published' : next.status === 'ready' ? 'ready' : 'draft',
        basedOn: next.revision,
      };
    });
  }
  return { master: nextMaster, variants: nextVariants };
}

export default function StoryBoardStudioPage({
  persona,
  onOpenPublish,
  initialContentId,
  initialSpecId,
  initialDoc = null,
  initialTopicContext = null,
  initialSkillStage = null,
  embedded = false,
  onBack,
}: {
  persona?: string;
  onOpenPublish?: () => void;
  initialContentId?: string;
  initialSpecId?: string;
  /** 刚创建的预填草稿直接传入，首帧即可渲染完整内容，避免空白闪烁 */
  initialDoc?: ContentDocument | null;
  /** 从热点雷达 / 选题库进入时顶部展示「来自选题：xxx」轻提示条 */
  initialTopicContext?: TopicDraftPayload | null;
  /** 新建草稿或选题转内容进入时，直接打开「用 Skill」抽屉对应阶段 */
  initialSkillStage?: ContentSkillStage | null;
  embedded?: boolean;
  onBack?: () => void;
}) {
  // 从选题直接建稿进入时，首帧就用预填草稿初始化，避免挂载后再填的空白闪烁，
  // 也不依赖 effect 顺序（React StrictMode 双挂载下同样稳定）。
  const initialNormalized = initialDoc && initialContentId && initialDoc.id === initialContentId
    ? normalizeContentDocument(initialDoc)
    : null;
  const [contents, setContents] = useState<ContentDocument[]>([]);
  const [doc, setDoc] = useState<ContentDocument | null>(() => (initialNormalized ? initialDoc : null));
  const [master, setMaster] = useState<ContentMaster>(() => initialNormalized?.master ?? EMPTY_MASTER);
  const [variants, setVariants] = useState<ContentVariant[]>(() => initialNormalized?.variants ?? []);
  const [pool, setPool] = useState<ContentMedia[]>([]);
  /** 当前平台的登录态：排期前就要提示，别等到点才失败。 */
  const [accounts, setAccounts] = useState<Record<string, string>>({});
  const [activeSpecId, setActiveSpecId] = useState(() => {
    if (initialSpecId && initialNormalized?.variants.some((item) => item.specId === initialSpecId)) {
      return initialSpecId;
    }
    return initialNormalized?.variants[0]?.specId || initialSpecId || '';
  });
  const [savedSnapshot, setSavedSnapshot] = useState(() => (
    initialNormalized ? JSON.stringify(initialNormalized) : ''
  ));
  const [loading, setLoading] = useState(() => !initialNormalized);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [conflict, setConflict] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pubUrl, setPubUrl] = useState('');
  const [recording, setRecording] = useState(false);
  const [pubFormOpen, setPubFormOpen] = useState(false);
  const [runs, setRuns] = useState<SkillRun[]>([]);
  const [files, setFiles] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState<Record<string, string>>({});
  const [exporting, setExporting] = useState(false);
  const [copied, setCopied] = useState('');
  const [agentRuntime, setAgentRuntime] = useState(true);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleInput, setScheduleInput] = useState('');
  const [scheduling, setScheduling] = useState(false);
  /** 生成各平台稿：母版 → 多个平台变体 */
  const [adapting, setAdapting] = useState(false);
  const [prechecking, setPrechecking] = useState(false);
  const [precheckResult, setPrecheckResult] = useState('');
  /** 批量改写结果：先生成提案，不直接覆盖 */
  const [batch, setBatch] = useState<BatchRewriteItem[] | null>(null);
  /** 应用结果提示：显示在弹窗内，不依赖底部 toast（toast 可能被遮挡或错过） */
  const [batchNotice, setBatchNotice] = useState('');
  /** 归档确认：写清影响面，再让用户决定 */
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  /** 准备面板：选平台 + 选产物层 */
  const [rewriteOpen, setRewriteOpen] = useState(false);
  const [rewriteSpecs, setRewriteSpecs] = useState<string[]>([]);
  const [rewriteLayers, setRewriteLayers] = useState<RewriteLayer[]>(ALL_LAYERS);
  /** RI-017 二期：统一的「用 Skill」与发布前「合规审核」抽屉 */
  const [skillDrawer, setSkillDrawer] = useState<{
    mode: 'content' | 'compliance';
    stage: ContentSkillStage;
    tab: 'pick' | 'history';
  } | null>(null);
  /** RI-033：编辑页内轻量拉起媒体库抽屉 */
  const [mediaDrawerOpen, setMediaDrawerOpen] = useState(false);
  /** RI-031：从热点雷达/选题库跳转进来时顶部展示「来自选题：xxx」轻提示条 */
  const [topicContext, setTopicContext] = useState<TopicDraftPayload | null>(() => (
    initialTopicContext ?? (initialContentId ? readTopicBannerContext(initialContentId) : null)
  ));
  const initialSkillOpenedRef = useRef(false);

  const openSkillDrawer = (
    mode: 'content' | 'compliance' = 'content',
    stage: ContentSkillStage = mode === 'compliance' ? 'compliance' : 'all',
    tab: 'pick' | 'history' = 'pick',
  ) => {
    setSkillDrawer({ mode, stage, tab });
  };

  /** 布局：左右两栏都能收成窄条，窄屏时预览变边缘标签 */
  const [masterCollapsed, setMasterCollapsed] = useState(() => typeof window !== 'undefined' && window.innerWidth < 1440);
  const [previewOpen, setPreviewOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1080);
  const [focusArea, setFocusArea] = useState<'master' | 'editor' | 'preview' | 'none'>('editor');
  const pageRef = useRef<HTMLDivElement | null>(null);
  const runsDocRef = useRef('');
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const measure = () => setContainerWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc?.id, loading]);

  const mode: 'wide' | 'compact' | 'mid' | 'narrow' =
    containerWidth === 0 ? 'wide'
      : containerWidth >= 1080 ? 'wide'
        : containerWidth >= 950 ? 'compact'
          : containerWidth >= 700 ? 'mid' : 'narrow';
  const drawerMode = mode === 'mid' || mode === 'narrow';
  const columns = columnsFor(mode, masterCollapsed, previewOpen, containerWidth);

  useEffect(() => {
    if (focusArea === 'none') return;
    if (mode === 'wide' || mode === 'narrow') return;
    if (mode === 'compact') {
      if (focusArea === 'master') {
        setMasterCollapsed(false);
        setPreviewOpen(false);
      } else {
        setMasterCollapsed(true);
        setPreviewOpen(true);
      }
    } else if (mode === 'mid') {
      setMasterCollapsed(focusArea !== 'master');
      if (focusArea !== 'preview') setPreviewOpen(false);
    }
  }, [mode, focusArea]);

  const spec = SPEC_BY_ID[activeSpecId] ?? PLATFORM_SPECS[0];
  const variant = variants.find((item) => item.specId === spec.id);
  const issues = variant ? variantIssues(spec, variant, pool) : [];
  const reviewKey = (item: ContentVariant) => JSON.stringify([item.specId, item.title, item.body, item.tags, item.media]);
  const reviewedOk = !!variant && reviewed[variant.specId] === reviewKey(variant);
  const approved = reviewedOk && !issues.length;
  // 只认后端明确标记的孤岛稿；不能拿 doc.platforms 判断，它是上一轮保存的镜像，
  // 新增平台稿后要等下一轮才更新，会误报。
  const orphaned = !!variant && variant.orphanedByLegacy === true;
  // 当前编辑中的平台是否已被其他入口从这篇内容里移除（只认后端明确标记，避免竞态误报）
  const dirty = !!doc && JSON.stringify({ master, variants }) !== savedSnapshot;

  const notify = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice(''), 3200);
  };

  const applyDoc = (next: ContentDocument) => {
    const normalized = normalizeContentDocument(next);
    setDoc(next);
    setMaster(normalized.master);
    setVariants(normalized.variants);
    setSavedSnapshot(JSON.stringify(normalized));
    setConflict(false);
    const first = normalized.variants[0]?.specId || PLATFORM_SPECS[0].id;
    setActiveSpecId((prev) => (normalized.variants.some((v) => v.specId === prev) ? prev : first));
  };

  const openDoc = useCallback(async (id: string, targetSpecId = '') => {
    setLoading(true);
    setError('');
    setReviewed({});
    if (runsDocRef.current !== id) {
      runsDocRef.current = id;
      try {
        const cached = JSON.parse(localStorage.getItem(`follvkit-skill-runs:${id}`) || '[]');
        setRuns(Array.isArray(cached) ? cached : []);
      } catch { setRuns([]); }
    }
    try {
      const next = await fetchContent(id);
      applyDoc(next);
      if (Array.isArray(next.skillRuns) && next.skillRuns.length) {
        setRuns(next.skillRuns as SkillRun[]);
        try { localStorage.setItem(`follvkit-skill-runs:${id}`, JSON.stringify(next.skillRuns)); } catch { /* 忽略配额 */ }
      }
      const normalized = normalizeContentDocument(next);
      if (targetSpecId && normalized.variants.some((item) => item.specId === targetSpecId)) {
        setActiveSpecId(targetSpecId);
      }
      const media = await fetchContentMedia(id);
      setPool(media.items);
      sessionStorage.setItem('follvkit-storyboard-content', id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '稿件读取失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchContents();
      setContents(list);
      const remembered = sessionStorage.getItem('follvkit-storyboard-content');
      const target = list.find((item) => item.id === remembered) ?? list[0];
      if (target) await openDoc(target.id);
      else setDoc(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '内容列表读取失败');
    } finally {
      setLoading(false);
    }
  }, [openDoc]);

  useEffect(() => {
    let alive = true;
    fetchStageSkills({ stage: 'all' })
      .then((payload) => { if (alive) setAgentRuntime(Boolean(payload.agent?.available)); })
      .catch(() => { if (alive) setAgentRuntime(true); });
    return () => { alive = false; };
  }, []);

  // 账号登录态：排期面板要提前提示，避免到点才发现发不出去
  useEffect(() => {
    let alive = true;
    fetchAccounts()
      .then((rows) => {
        if (!alive) return;
        setAccounts(Object.fromEntries(rows.map((row) => [
          row.platform,
          row.loginState ?? (row.loggedIn ? 'logged_in' : 'logged_out'),
        ])));
      })
      .catch(() => { /* 读不到账号态不阻断编辑 */ });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (initialTopicContext) {
      setTopicContext(initialTopicContext);
    } else if (initialContentId) {
      setTopicContext(readTopicBannerContext(initialContentId));
    }
  }, [initialTopicContext, initialContentId]);

  useEffect(() => {
    if (initialDoc && initialContentId && initialDoc.id === initialContentId) {
      // 首次挂载已由 initialDoc 初始化 state；这里只补齐当前平台、会话锚点与素材池。
      if (initialSpecId) setActiveSpecId(initialSpecId);
      setLoading(false);
      sessionStorage.setItem('follvkit-storyboard-content', initialDoc.id);
      let alive = true;
      void fetchContentMedia(initialDoc.id)
        .then((media) => { if (alive) setPool(media.items); })
        .catch(() => { /* 新草稿尚无素材时忽略 */ });
      return () => { alive = false; };
    }
    if (initialContentId) {
      void openDoc(initialContentId, initialSpecId ?? '');
      return;
    }
    void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialContentId, initialSpecId, initialDoc, openDoc, loadList]);

  useEffect(() => {
    if (!initialSkillStage || !doc || initialSkillOpenedRef.current) return;
    initialSkillOpenedRef.current = true;
    setSkillDrawer({ mode: 'content', stage: initialSkillStage, tab: 'pick' });
  }, [initialSkillStage, doc]);

  useEffect(() => {
    if (!dirty) return;
    const stop = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [dirty]);

  useEffect(() => {
    const stop = (event: Event) => {
      if (dirty && !window.confirm('还有未保存的修改，确定离开吗？')) event.preventDefault();
    };
    window.addEventListener('follvkit-before-page-change', stop);
    return () => window.removeEventListener('follvkit-before-page-change', stop);
  }, [dirty]);

  const confirmLeave = () => !dirty || window.confirm('还有未保存的修改，确定放弃吗？');

  const goBack = () => {
    if (!confirmLeave()) return;
    onBack?.();
  };

  const persist = async (auto = false, overrideVariants?: ContentVariant[]): Promise<boolean> => {
    if (!doc || saving || conflict) return false;
    setSaving(true);
    if (auto) setSaveMessage('自动保存中…');
    try {
      // 批量应用后 state 还没刷新，用传入的那份算，避免把旧正文保存回去
      const forSave = overrideVariants ?? variants;
      const media = Array.from(new Set([
        ...master.media,
        ...forSave.flatMap((item) => item.media),
      ]));
      const overrides: Record<string, string> = {};
      forSave.forEach((item) => {
        if (item.body !== master.body) overrides[item.platform] = item.body;
      });
      const submitted = overrideVariants ? JSON.stringify({ master, variants: forSave }) : snapshot;
      const saved = await saveContent({
        ...doc,
        master,
        variants: forSave,
        title: master.title,
        body: master.body,
        tags: master.tags,
        media,
        platforms: Array.from(new Set(forSave.map((item) => item.platform))),
        overrides,
        status: deriveStatus(forSave),
        revision: doc.revision,
      });
      if (latestSnapshot.current === submitted) {
        applyDoc(saved);
        setSaveMessage(`已保存 · ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`);
        if (!auto) notify('已保存');
      } else {
        // 保存期间又有新编辑：只推进 revision，不拿旧响应覆盖本地状态
        setDoc((prev) => (prev ? { ...prev, revision: saved.revision, updated: saved.updated } : saved));
        setSaveMessage('已保存一部分，新修改还在待保存');
      }
      void loadListQuiet();
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存失败';
      setError(message);
      setSaveMessage(message);
      if (message.includes('冲突')) setConflict(true);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const loadListQuiet = async () => {
    try { setContents(await fetchContents()); } catch { /* 列表刷新失败不影响编辑 */ }
  };

  // 自动保存：防抖 1.2s；冲突后停止自动保存，交给用户处理
  const persistRef = useRef(persist);
  useEffect(() => { persistRef.current = persist; });
  const snapshot = JSON.stringify({ master, variants });
  const latestSnapshot = useRef(snapshot);
  latestSnapshot.current = snapshot;
  useEffect(() => {
    if (!doc || !dirty || saving || conflict) return;
    const timer = window.setTimeout(() => { void persistRef.current(true); }, 1200);
    return () => window.clearTimeout(timer);
  }, [snapshot, doc, dirty, saving, conflict]);

  const switchDoc = async (id: string) => {
    if (id === doc?.id) return;
    if (!confirmLeave()) return;
    await openDoc(id);
  };

  const createNew = async () => {
    if (!confirmLeave()) return;
    setError('');
    try {
      const fresh = await createContent();
      const initialMaster: ContentMaster = {
        title: '未命名内容', body: '', tags: '', media: [], version: 0,
      };
      const saved = await saveContent({
        ...fresh, master: initialMaster, variants: [], title: '未命名内容',
        body: '', tags: '', media: [], platforms: [], overrides: {}, status: 'draft',
      });
      applyDoc(saved);
      setPool([]);
      setReviewed({});
      setRuns([]);
      runsDocRef.current = saved.id;
      try { localStorage.setItem(`follvkit-skill-runs:${saved.id}`, '[]'); } catch { /* 忽略配额 */ }
      sessionStorage.setItem('follvkit-storyboard-content', saved.id);
      void loadListQuiet();
      notify('已新建内容');
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建失败');
    }
  };

  const patchMaster = (patch: Partial<ContentMaster>) => {
    setMaster((prev) => ({ ...prev, ...patch, version: prev.version + 1 }));
  };

  const patchVariant = (specId: string, patch: Partial<ContentVariant>) => {
    setVariants((prev) => {
      const exists = prev.some((item) => item.specId === specId);
      if (!exists) {
        const base = SPEC_BY_ID[specId] ?? defaultSpecForPlatform(specId.split('/')[0]);
        return [...prev, {
          specId: base.id, platform: base.key, format: base.format,
          title: master.title, body: master.body, tags: master.tags,
          media: [], status: 'draft', basedOn: master.version, ...patch,
        }];
      }
      return prev.map((item) => (item.specId === specId ? { ...item, ...patch } : item));
    });
  };

  const addVariant = (specId: string) => {
    if (!specId) return;
    const base = SPEC_BY_ID[specId];
    if (!base) return;
    patchVariant(specId, {
      title: master.title, body: master.body, tags: master.tags,
      status: 'draft', basedOn: master.version,
    });
    setActiveSpecId(specId);
  };

  const removed = doc?.removedVariants ?? [];

  const restoreVariant = (specId: string) => {
    const archived = removed.find((item) => item.specId === specId);
    const target = SPEC_BY_ID[specId];
    if (!archived || !target) return;
    setVariants((prev) => [...prev, {
      specId: archived.specId, platform: archived.platform, format: archived.format,
      title: archived.title, body: archived.body, tags: archived.tags,
      media: archived.media, status: 'draft', basedOn: master.version,
    }]);
    setActiveSpecId(specId);
    notify(`已恢复 ${target.label}`);
  };

  const removeVariant = (specId: string) => {
    const target = SPEC_BY_ID[specId];
    if (!target || !window.confirm(`删除「${target.label}」这一版？正文会归档，可从这里恢复。`)) return;
    setVariants((prev) => prev.filter((item) => item.specId !== specId));
    setActiveSpecId((prev) => (prev === specId ? (variants.find((v) => v.specId !== specId)?.specId ?? PLATFORM_SPECS[0].id) : prev));
  };

  const confirmVariantFormat = () => {
    if (!variant) return;
    patchVariant(variant.specId, { needsReview: false });
    notify('已确认当前平台形式');
  };

  const convertVariantFormat = (targetId: string) => {
    if (!variant) return;
    const target = SPEC_BY_ID[targetId];
    if (!target) return;
    if (variants.some((item) => item.specId === targetId)) {
      notify('这个形式已经有平台稿了，先处理已有的那一版');
      return;
    }
    if (!window.confirm(`把「${spec.label}」改为「${target.label}」？正文和素材保留，发布前请重新核对。`)) return;
    setVariants((prev) => prev.map((item) => (
      item.specId === variant.specId
        ? { ...item, specId: target.id, platform: target.key, format: target.format, needsReview: false, status: 'draft' }
        : item
    )));
    setActiveSpecId(targetId);
    notify(`已改为 ${target.label}，请核对素材与字数`);
  };

  const correctPublication = async (eventId: string, specId: string) => {
    if (!doc) return;
    const target = SPEC_BY_ID[specId];
    if (!target) return;
    try {
      const next = await updateContentPublication(doc.id, eventId, { specId, format: target.format });
      setDoc(next);
      notify('已修正发布记录的形式');
    } catch (err) {
      setError(err instanceof Error ? err.message : '修正失败');
    }
  };

  const syncFromMaster = () => {
    if (!variant) return;
    patchVariant(variant.specId, {
      title: master.title, body: master.body, basedOn: master.version,
    });
    notify('已同步母版标题与正文（标签和素材不动）');
  };

  const staleOf = (item?: ContentVariant) => !!item && item.status !== 'empty' && item.basedOn < master.version;

  const upload = async (files: FileList | null) => {
    if (!doc || !files?.length) return;
    setUploading(true);
    try {
      const saved = await uploadContentMedia(doc.id, Array.from(files));
      setPool((prev) => [...saved, ...prev]);
      setMaster((prev) => ({ ...prev, media: Array.from(new Set([...prev.media, ...saved.map((m) => m.path)])) }));
      if (variant) {
        // 只把当前平台能接收的文件加进这一版：视频平台不自动塞图片
        const compatible = saved.filter((item) => {
          if (spec.videoOnly) return item.kind === 'video';
          if (spec.format === 'image') return item.kind === 'image';
          return true;
        });
        if (compatible.length) {
          patchVariant(variant.specId, { media: [...variant.media, ...compatible.map((m) => m.path)] });
        }
      }
      notify(`已上传 ${saved.length} 个文件，归到「用户上传」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传失败');
    } finally {
      setUploading(false);
    }
  };

  const toggleMedia = (path: string) => {
    if (!variant) return;
    const has = variant.media.includes(path);
    patchVariant(variant.specId, {
      media: has ? variant.media.filter((item) => item !== path) : [...variant.media, path],
    });
  };

  const moveMedia = (path: string, delta: number) => {
    if (!variant) return;
    const index = variant.media.indexOf(path);
    if (index < 0) return;
    const next = [...variant.media];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    patchVariant(variant.specId, { media: next });
  };

  const setCover = (path: string) => {
    if (!variant) return;
    patchVariant(variant.specId, { media: [path, ...variant.media.filter((item) => item !== path)] });
  };

  const importSource = async (path: string) => {
    if (!path) return;
    try {
      const result = await fetchOutputContent(path);
      setMaster((prev) => ({ ...prev, body: result.content, version: prev.version + 1 }));
      notify('已载入选择的正文文件，保存后生效');
    } catch (err) {
      setError(err instanceof Error ? err.message : '正文读取失败');
    }
  };

  const recordPublication = async () => {
    if (!doc || !variant || !approved) return;
    if (pubUrl && !pubUrl.startsWith('https://')) {
      setError('作品链接必须是 HTTPS');
      return;
    }
    setRecording(true);
    try {
      // 先把当前编辑落盘，发布快照必须对应屏幕上看到的版本
      const saved = await persist();
      if (!saved) return;
      if (latestSnapshot.current !== snapshot) { notify('还有修改未保存，请稍后再记录发布'); return; }
      const next = await recordContentPublication(doc.id, {
        specId: variant.specId, url: pubUrl, status: 'published',
      });
      applyDoc(next);
      setPubUrl('');
      notify('已记录发布快照；平台状态仍以官方页面为准');
    } catch (err) {
      setError(err instanceof Error ? err.message : '记录失败');
    } finally {
      setRecording(false);
    }
  };

  const bodyWithTags = (item: ContentVariant) => {
    const tags = item.tags.split(/[,，]/).map((tag) => tag.trim().replace(/^#+/, '')).filter(Boolean);
    const extra = tags.filter((tag) => !item.body.includes(`#${tag}`));
    return item.body + (extra.length ? `\n\n${extra.map((tag) => `#${tag}`).join(' ')}` : '');
  };

  /** 复制改写建议（封面文案、钩子）：不写正文，所以不要求先勾审核 */
  const copyAdvice = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`已复制${label}`);
    } catch {
      notify('复制失败，请手动选择文字');
    }
  };

  const copyText = async (text: string, key: string, label: string) => {
    if (!approved) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(''), 1600);
      notify(`已复制${label}`);
    } catch {
      notify('复制失败，请手动选择文字');
    }
  };

  const exportVariant = async () => {
    if (!doc || !variant || !approved || exporting) return;
    setExporting(true);
    try {
      const saved = await persist();
      if (!saved) return;
      const result = await exportManualPackage(spec.key, {
        title: variant.title,
        body: variant.body,
        tags: variant.tags,
        media: variant.media,
        reviewed: true,
        specId: spec.id,
        format: spec.format,
      });
      const link = document.createElement('a');
      link.href = mediaUrl(result.path);
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      notify('已生成稿件包并下载；导出不等于发布');
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const scheduleLabel = variant?.scheduledAt
    ? new Date(variant.scheduledAt * 1000).toLocaleString('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
    : '';

  const toLocalInput = (ts?: number | null) => {
    const d = ts ? new Date(ts * 1000) : new Date(Date.now() + 3600_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const openSchedule = () => {
    if (!variant) return;
    setScheduleInput(toLocalInput(variant.scheduledAt));
    setScheduleOpen(true);
  };

  const confirmSchedule = async () => {
    if (!doc || !variant || !scheduleInput || scheduling) return;
    const when = new Date(scheduleInput);
    if (Number.isNaN(when.getTime())) {
      setError('排期时间格式不正确');
      return;
    }
    if (when.getTime() <= Date.now() + 30_000) {
      setError('排期时间需要晚于当前时间至少 1 分钟');
      return;
    }
    setScheduling(true);
    try {
      const saved = await persist();
      if (!saved) return;
      const result = await setContentSchedule(doc.id, {
        specId: variant.specId,
        scheduledAt: Math.floor(when.getTime() / 1000),
      });
      applyDoc(result.doc);
      setScheduleOpen(false);
      notify(`已排期：${when.toLocaleString('zh-CN')} 自动发布到 ${spec.platform}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '排期失败');
    } finally {
      setScheduling(false);
    }
  };

  const clearSchedule = async () => {
    if (!doc || !variant || scheduling) return;
    setScheduling(true);
    try {
      const result = await setContentSchedule(doc.id, { specId: variant.specId, scheduledAt: null });
      applyDoc(result.doc);
      setScheduleOpen(false);
      notify('已取消排期');
    } catch (err) {
      setError(err instanceof Error ? err.message : '取消排期失败');
    } finally {
      setScheduling(false);
    }
  };

  /**
   * 生成各平台稿：把母版一次性改写成已选平台的版本。
   * 和「从母版创建这一版」的区别是批量——一次产出多个平台稿，各自独立。
   */
  /**
   * 按平台改写：把母版正文改编成每个已添加平台稿的正文。
   *
   * 两个原则（之前版本没做到，导致过问题）：
   *   1) 每个平台单独一次调用，并把该平台的真实硬限制写进 prompt——
   *      抖音正文上限 55 字、头条标题 30 字这类规则，不告诉模型就一定超限；
   *   2) 生成结果只做提案，不直接覆盖。手改过的正文被静默冲掉是补不回来的。
   */
  /** 打开准备面板：默认选中已添加的平台稿。 */
  const openRewritePanel = () => {
    if (!master.body.trim()) {
      setError('母版正文还是空的，先写内容再按平台改写');
      return;
    }
    setRewriteSpecs(variants.filter((item) => SPEC_BY_ID[item.specId]).map((item) => item.specId));
    setRewriteLayers(ALL_LAYERS);
    setRewriteOpen(true);
  };

  const toggleRewriteSpec = (specId: string) => {
    setRewriteSpecs((prev) => (
      prev.includes(specId) ? prev.filter((id) => id !== specId) : [...prev, specId]
    ));
  };

  const toggleRewriteLayer = (layer: RewriteLayer) => {
    if (layer === 'body') return;   // 正文必选
    setRewriteLayers((prev) => (
      prev.includes(layer) ? prev.filter((item) => item !== layer) : [...prev, layer]
    ));
  };

  /**
   * 生成单个平台的改写提案。
   * 平台规则是输入：字数上限、是否必须视频、平台规范都写进 prompt，
   * 生成后再按同一份规则校验，避免"先生成再发现超限"。
   */
  const rewriteOne = async (specId: string, layers: RewriteLayer[]): Promise<BatchRewriteItem> => {
    const itemSpec = SPEC_BY_ID[specId];
    const existing = variants.find((item) => item.specId === specId);
    const before = {
      title: existing?.title ?? '',
      body: existing?.body ?? '',
      tags: existing?.tags ?? '',
    };
    const limits = [
      itemSpec.bodyLimit ? `正文不超过 ${itemSpec.bodyLimit} 字` : '正文长度不限',
      itemSpec.titleLimit ? `标题不超过 ${itemSpec.titleLimit} 字` : '标题不设硬上限',
    ].join('；');
    const keys = layers.map((layer) => {
      if (layer === 'body') return '"body": "该平台的正文"';
      if (layer === 'title') return '"title": "该平台的标题"';
      if (layer === 'tags') return '"tags": "话题或标签，空格分隔"';
      if (layer === 'cover') return '"cover": "封面图上用的短句，20 字内"';
      return '"hook": "开头第一句的备用写法"';
    }).join(',\n  ');
    const prompt = `请执行 /skill-content-repurposing：把下面这条内容改编成「${itemSpec.label}」的发布物料。\n`
      + `平台：${itemSpec.platform}；形式：${itemSpec.format}。\n`
      + `【平台硬限制】${limits}。\n`
      + (itemSpec.hint ? `【平台规范】${itemSpec.hint}\n` : '')
      + '【要求】必须是该平台的原生表达，不是截断或复制；正文里不要出现 Markdown 标记（#、**、--、列表符号）；'
      + '小红书可用 emoji 与 #话题，抖音以口语句子为主（前 8 个字就是钩子）。\n'
      + '只输出一个 JSON 对象，不要代码块、不要解释，字段如下：\n'
      + `{\n  ${keys}\n}\n\n`
      + `原始内容：\n标题：${master.title}\n正文：${master.body}\n标签：${master.tags}`;

    const base: BatchRewriteItem = {
      specId, label: itemSpec.label, platform: itemSpec.platform,
      isNew: !existing,
      before,
      after: {},
      bodyLimit: itemSpec.bodyLimit,
      titleLimit: itemSpec.titleLimit,
      handEdited: !!existing && (
        (before.body.trim() !== '' && before.body.trim() !== (master.body || '').trim())
        || (before.title.trim() !== '' && before.title.trim() !== (master.title || '').trim())
        || (before.tags.trim() !== '' && before.tags.trim() !== (master.tags || '').trim())
      ),
    };
    try {
      const result = await runAgent(prompt, persona);
      const raw = (result?.response ?? '').trim();
      const jsonText = raw.replace(/^\s*```[a-z]*\s*/i, '').replace(/\s*```\s*$/, '');
      const start = jsonText.indexOf('{');
      const stop = jsonText.lastIndexOf('}');
      if (start < 0 || stop <= start) throw new Error('模型没有返回可解析的 JSON');
      const parsed = JSON.parse(jsonText.slice(start, stop + 1)) as Record<string, unknown>;
      const after: BatchRewriteItem['after'] = {};
      // 模型偶尔会返回空字符串：视为该层没生成，不回退到母版内容
      const read = (key: string) => (typeof parsed[key] === 'string' ? String(parsed[key]).trim() : '');
      if (layers.includes('body')) {
        after.body = read('body');
        if (!after.body) throw new Error('没有返回正文');
      }
      if (layers.includes('title')) after.title = read('title') || undefined;
      if (layers.includes('tags')) after.tags = read('tags') || undefined;
      if (layers.includes('cover')) after.cover = read('cover') || undefined;
      if (layers.includes('hook')) after.hook = read('hook') || undefined;
      return { ...base, after };
    } catch (err) {
      return { ...base, error: err instanceof Error ? err.message : '生成失败' };
    }
  };

  /** 开始生成：逐平台独立调用，卡片先出现，结果逐条填进来。 */
  const runRewrite = async () => {
    if (!doc || !rewriteSpecs.length || adapting) return;
    if (!agentRuntime) {
      setError('请先在设置中配置大模型 API Key（无需安装 OpenClaw），或启用可用的 Agent 运行时后再按平台改写。');
      return;
    }
    const layers = rewriteLayers.includes('body') ? rewriteLayers : [...rewriteLayers, 'body' as RewriteLayer];
    const seeds = rewriteSpecs.map((specId) => {
      const itemSpec = SPEC_BY_ID[specId];
      const existing = variants.find((item) => item.specId === specId);
      return {
        specId, label: itemSpec.label, platform: itemSpec.platform,
        isNew: !existing,
        before: {
          title: existing?.title ?? '', body: existing?.body ?? '', tags: existing?.tags ?? '',
        },
        after: {},
        bodyLimit: itemSpec.bodyLimit,
        titleLimit: itemSpec.titleLimit,
        handEdited: !!existing && (
          ((existing.body || '').trim() !== '' && (existing.body || '').trim() !== (master.body || '').trim())
          || ((existing.title || '').trim() !== '' && (existing.title || '').trim() !== (master.title || '').trim())
          || ((existing.tags || '').trim() !== '' && (existing.tags || '').trim() !== (master.tags || '').trim())
        ),
        pending: true,
      } as BatchRewriteItem;
    });
    setRewriteOpen(false);
    setBatch(seeds);
    setAdapting(true);
    setError('');
    try {
      for (const seed of seeds) {
        const done = await rewriteOne(seed.specId, layers);
        setBatch((prev) => prev?.map((item) => (item.specId === seed.specId ? done : item)) ?? null);
      }
    } finally {
      setAdapting(false);
    }
  };

  /** 单个平台生成失败后单独重试，不影响其他平台。 */
  const retryOne = async (specId: string) => {
    if (adapting) return;
    const layers = rewriteLayers.includes('body') ? rewriteLayers : [...rewriteLayers, 'body' as RewriteLayer];
    setBatch((prev) => prev?.map((item) => (
      item.specId === specId ? { ...item, error: undefined, pending: true } : item
    )) ?? null);
    setAdapting(true);
    try {
      const done = await rewriteOne(specId, layers);
      setBatch((prev) => prev?.map((item) => (item.specId === specId ? done : item)) ?? null);
    } finally {
      setAdapting(false);
    }
  };

  /**
   * 把若干条提案写进平台稿，并为每条留一份可撤销的技能记录。
   *
   * 批量应用必须一次算完所有改动：逐条调用会让 runs 读到同一份旧数组，
   * 结果只有最后一条记录留下，前面几条就没法撤回了。
   */
  const applyRewrite = async (items: BatchRewriteItem[]) => {
    const usable = items.filter((item) => item.after.body && !item.error && !item.applied);
    if (!usable.length || !doc) return;
    const nextVariants = (() => {
      const next = [...variants];
      usable.forEach((item) => {
        const patch: Partial<ContentVariant> = { body: item.after.body, basedOn: master.version };
        if (item.after.title) patch.title = item.after.title;
        if (item.after.tags) patch.tags = item.after.tags;
        const index = next.findIndex((entry) => entry.specId === item.specId);
        if (index >= 0) next[index] = { ...next[index], ...patch };
        else {
          const base = SPEC_BY_ID[item.specId];
          next.push({
            specId: base.id, platform: base.key, format: base.format,
            title: item.after.title || master.title,
            body: item.after.body ?? '',
            tags: item.after.tags || master.tags,
            media: [], status: 'draft', basedOn: master.version,
          });
        }
      });
      return next;
    })();
    setVariants(nextVariants);
    // 先给可见反馈：按钮变“写入中…”并禁用，避免点了没反应又被重复点击
    setBatchNotice('');
    setBatch((prev) => prev?.map((entry) => (
      usable.some((item) => item.specId === entry.specId) ? { ...entry, applying: true } : entry
    )) ?? null);

    // 先落盘，再写记录：记录会推进服务端 revision，反过来会让正文保存撞 409。
    // persist 在自动保存进行中会直接返回 false；等一拍再试一次，避免误报“写入失败”。
    let saved = await persist(false, nextVariants);
    if (!saved && !conflict) {
      await new Promise((resolve) => { window.setTimeout(resolve, 1500); });
      saved = await persist(false, nextVariants);
    }
    const stamp = Date.now();
    const newRuns: SkillRun[] = usable.map((item, index) => ({
      id: `rewrite-${item.specId}-${stamp}-${index}`,
      skill: 'skill-content-repurposing',
      label: '按平台改写',
      target: item.label,
      summary: `${item.isNew ? '新建并' : ''}改写正文${item.after.title ? '、标题' : ''}${item.after.tags ? '、话题' : ''}`,
      at: new Date().toISOString(),
      specId: item.specId,
      before: item.before,
    }));
    const nextRuns = [...newRuns, ...runs].slice(0, 40);
    setRuns(nextRuns);
    try { localStorage.setItem(`follvkit-skill-runs:${doc.id}`, JSON.stringify(nextRuns)); } catch { /* 忽略配额 */ }
    if (saved) {
      // 服务端也留一份：换设备/清缓存后仍能看到"这版是谁改的"
      newRuns.forEach((run) => {
        void recordSkillRun(doc.id, run).then(setDoc).catch(() => { /* 本地记录仍保留 */ });
      });
    }
    setBatch((prev) => prev?.map((entry) => (
      usable.some((item) => item.specId === entry.specId)
        ? { ...entry, applied: true, applying: false }
        : entry
    )) ?? null);
    setBatchNotice(saved
      ? `已写入 ${usable.length} 个平台稿；关掉弹窗后可在技能记录里逐个撤回`
      : `写入失败：正文可能没有保存成功，请检查保存状态后重试`);
    notify(saved
      ? `已写入 ${usable.length} 个平台稿，可在技能记录里逐个撤回`
      : `已写入 ${usable.length} 个平台稿，但保存失败，请检查保存状态`);
  };

  const applyBatchItem = (specId: string) => {
    const item = batch?.find((entry) => entry.specId === specId);
    if (item) void applyRewrite([item]);
  };

  const applyAllBatch = () => {
    if (batch) void applyRewrite(batch);
  };

  /** 发布前预检：合规风险 + 标题打分，只给建议，不改稿。 */
  const runPrecheck = async () => {
    if (!variant || prechecking) return;
    setPrechecking(true);
    setPrecheckResult('');
    try {
      const prompt = '你是社媒发布审核助手。针对下面这条待发内容做两项检查，用简洁中文分点输出：\n'
        + '1. **合规风险**：是否含极限词/医疗功效/敏感或违规表述，列出问题词+替换建议；无则写“未见明显风险”。\n'
        + '2. **标题/钩子**：给标题打 1-10 分，并给 1-2 个更好的备选。\n'
        + '最后一行给「可发 / 建议修改」结论。\n\n'
        + `平台：${spec.platform}，标题上限 ${spec.titleLimit ?? '不限'} 字，正文上限 ${spec.bodyLimit} 字。\n`
        + `标题：${variant.title}\n正文：${variant.body}`;
      const [general, personaResult] = await Promise.all([
        runAgent(prompt, persona),
        persona ? executeSkill('persona-check', `${variant.title}\n${variant.body}`, persona) : Promise.resolve(null),
      ]);
      setPrecheckResult(
        `${general?.response ?? ''}\n\n---\n\n## 人设一致性\n\n`
        + (personaResult?.response || '未选择画像，已跳过人设一致性检查。'),
      );
    } catch (err) {
      setPrecheckResult(`预检未完成：${err instanceof Error ? err.message : '请稍后重试'}`);
    } finally {
      setPrechecking(false);
    }
  };

  /** 把整篇内容移入回收站；成功后回到列表。 */
  const confirmArchive = async () => {
    if (!doc || archiving) return;
    setArchiving(true);
    try {
      // 先把未保存的改动放弃掉：归档后这些内容不会有人再看到
      const result = await archiveContent(doc.id);
      setArchiveOpen(false);
      notify(result.cancelledSchedules
        ? `已移入回收站，并取消了 ${result.cancelledSchedules} 条排期`
        : '已移入回收站，可在内容页的回收站里恢复');
      onBack?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '移入回收站失败');
    } finally {
      setArchiving(false);
    }
  };

  const goPublish = async () => {
    if (!doc || !variant || !approved) return;
    // 先把当前编辑落盘：发布中心读的是已保存的平台稿
    const saved = await persist();
    if (!saved) return;
    if (onOpenPublish) onOpenPublish();
    else notify('已保存；请打开发布中心继续');
  };

  const undoRun = (run: SkillRun) => {
    if (!run.before || !run.specId) return;
    if (!variants.some((item) => item.specId === run.specId)) return;
    patchVariant(run.specId, run.before);
    const nextRuns = runs.filter((item) => item.id !== run.id);
    setRuns(nextRuns);
    if (doc) {
      try { localStorage.setItem(`follvkit-skill-runs:${doc.id}`, JSON.stringify(nextRuns)); } catch { /* 忽略配额 */ }
    }
    notify('已撤回这次技能改动');
  };

  /** 发布前核对清单：把平台硬限制写成可逐条确认的事实。 */
  const reviewChecklist = useMemo(() => {
    if (!variant) return [] as { key: string; label: string; ok: boolean }[];
    const titleLen = count(variant.title);
    const bodyLen = count(variant.body);
    const images = variant.media.filter((path) => pool.find((item) => item.path === path)?.kind === 'image').length;
    const videos = variant.media.filter((path) => pool.find((item) => item.path === path)?.kind === 'video').length;
    const tags = variant.tags.split(/[,，#]/).map((tag) => tag.trim()).filter(Boolean);
    const items: { key: string; label: string; ok: boolean }[] = [];
    items.push({
      key: 'title',
      label: spec.titleLimit
        ? `标题 ${titleLen}/${spec.titleLimit} 字`
        : `标题 ${titleLen} 字（该平台不设硬上限）`,
      ok: !spec.titleLimit || titleLen <= spec.titleLimit,
    });
    items.push({
      key: 'body',
      label: `正文 ${bodyLen}/${spec.bodyLimit} 字`,
      ok: bodyLen <= spec.bodyLimit,
    });
    if (spec.videoOnly) {
      items.push({
        key: 'video',
        label: `附视频 ${videos} 个（该平台只收视频）`,
        ok: videos > 0,
      });
    } else if (spec.mediaRequired) {
      const range = spec.imageRange ? `，需 ${spec.imageRange[0]}–${spec.imageRange[1]} 张` : '';
      items.push({
        key: 'media',
        label: `附图片 ${images} 张 / 视频 ${videos} 个${range}`,
        ok: images + videos > 0 && (!spec.imageRange || (images >= spec.imageRange[0] && images <= spec.imageRange[1])),
      });
    } else {
      items.push({
        key: 'media',
        label: `附图片 ${images} 张 / 视频 ${videos} 个（该平台可不附媒体）`,
        ok: true,
      });
    }
    items.push({
      key: 'tags',
      label: `话题 ${tags.length} 个${spec.key === 'toutiao' ? '（头条建议不超过 5 个）' : ''}`,
      ok: spec.key !== 'toutiao' || tags.length <= 5,
    });
    return items;
  }, [variant, spec, pool]);

  const reviewReason = !variant
    ? ''
    : issues.length
      ? `${issues.length} 处平台规则待修，见上方提示`
      : !reviewedOk
        ? '还需勾选下方核对确认'
        : '';

  const availableSpecs = useMemo(
    () => PLATFORM_SPECS.filter((item) => !variants.some((v) => v.specId === item.id)),
    [variants],
  );
  const publications = doc?.publications ?? [];

  if (loading && !doc) {
    return <div className={styles.page}><div className={styles.inner}><p className={styles.hint}>正在读取内容…</p></div></div>;
  }

  if (!doc) {
    return <div className={styles.page}><div className={styles.inner}>
      <div className={styles.empty}>
        <h3>还没有内容</h3>
        <p>先新建一篇，之后可以在这里管理母版、平台稿和发布记录。</p>
        <Button variant="primary" size="sm" onClick={() => void createNew()}>新建内容</Button>
      </div>
    </div></div>;
  }

  if (files !== null) {
    return <div className={styles.page} ref={pageRef}>
      <div className={styles.inner}>
        <div className={styles.crumb} style={{ marginBottom: 12 }}>
          <Button variant="ghost" size="sm" icon={<IconChevron size={13} />}
            onClick={() => { if (confirmLeave()) setFiles(null); }}>返回稿件</Button>
          <span style={{ marginLeft: 8 }}>{doc.title}</span>
        </div>
        <OutputsPage key={files} jumpPath={files} initialView="files" />
      </div>
    </div>;
  }

  return (
    <div className={styles.page} ref={pageRef}>
      <div className={styles.inner}>
        <header className={styles.head}>
          <div>
            <div className={styles.crumb}>
              {embedded && onBack ? (
                <button type="button" className={styles.crumbLink} onClick={goBack}>← 内容列表</button>
              ) : (
                <>
                  <span>内容</span>
                  <span>·</span>
                  <span>{variants.length} 个平台稿</span>
                </>
              )}
            </div>
            <h1 className={styles.title}>{master.title || '未命名内容'}</h1>
            <p className={styles.sub}>
              母版 v{master.version} · {pool.length} 个素材 · {dirty ? '有未保存修改' : saveMessage || '已保存'}
            </p>
          </div>
          <div className={styles.headActions}>
            {!embedded && (
              <>
                <select className={styles.input} aria-label="切换内容" value={doc.id}
                  onChange={(e) => void switchDoc(e.target.value)}>
                  {contents.map((item) => <option key={item.id} value={item.id}>{item.title || item.id}</option>)}
                </select>
                <Button variant="secondary" size="sm" icon={<IconPlus size={13} />} onClick={() => void createNew()}>新建</Button>
                <Button variant="ghost" size="sm" icon={<IconRefresh size={13} />} onClick={() => void loadList()}>刷新</Button>
              </>
            )}
            <Button variant="ghost" size="sm" icon={<IconImage size={13} />}
              onClick={() => setMediaDrawerOpen(true)}>媒体库</Button>
            <Button variant="ghost" size="sm" icon={<IconFolder size={13} />}
              onClick={() => { if (confirmLeave()) setFiles(doc.id); }}>文件夹</Button>
            <Button variant="ghost" size="sm" icon={<IconTrash size={13} />}
              title="整篇内容移入回收站，可恢复"
              onClick={() => setArchiveOpen(true)}>移入回收站</Button>
            <Button variant="primary" size="sm" disabled={saving || conflict} onClick={() => void persist(false)}>
              {saving ? '保存中…' : conflict ? '有冲突' : '保存'}
            </Button>
          </div>
        </header>

        {error && <div className={styles.error} role="alert">{error}</div>}
        {topicContext && (
          <div className={styles.topicBanner} role="status">
            <div className={styles.topicBannerMain}>
              <span className={styles.topicBannerTitle}>来自选题：{topicContext.title}</span>
              <span className={styles.topicBannerMeta}>
                {[
                  topicContext.source ? `来源：${topicContext.source}` : '',
                  topicContext.seriesName ? `栏目：${topicContext.seriesName}` : '',
                  (topicContext.projectName || topicContext.scopeLabel)
                    ? `范围：${topicContext.projectName || topicContext.scopeLabel}`
                    : '',
                  topicContext.platform ? `平台：${platformDisplayName(topicContext.platform)}` : '',
                  topicContext.persona ? `画像：${topicContext.persona}` : '',
                ].filter(Boolean).join(' · ')}
                {safeTopicSourceUrl(topicContext.sourceUrl) && (
                  <>
                    {' · '}
                    <a
                      className={styles.topicBannerLink}
                      href={safeTopicSourceUrl(topicContext.sourceUrl)}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      查看原文<IconExternal size={12} />
                    </a>
                  </>
                )}
              </span>
            </div>
            <div className={styles.topicBannerActions}>
              <Button
                variant="primary"
                size="sm"
                icon={<IconSparkle size={13} />}
                onClick={() => openSkillDrawer('content', 'create')}
              >
                用 Skill 辅助创作
              </Button>
              <button
                type="button"
                className={styles.topicBannerClose}
                aria-label="关闭选题提示"
                onClick={() => {
                  setTopicContext(null);
                  if (doc?.id) clearTopicBannerContext(doc.id);
                }}
              >
                ×
              </button>
            </div>
          </div>
        )}
        {conflict && (
          <div className={styles.staleBar}>
            <span>这篇稿在别处被修改过，自动保存已暂停。刷新后重新编辑，避免覆盖对方的修改。</span>
            <Button variant="ghost" size="sm" onClick={() => void loadList()}>刷新稿件</Button>
          </div>
        )}
        {doc.import_warning && (
          <div className={styles.staleBar}>
            <span>{doc.import_warning}</span>
            <select className={styles.input} defaultValue="" onChange={(e) => void importSource(e.target.value)}>
              <option value="">选择正文文件</option>
              {(doc.source_files ?? []).map((path) => <option key={path} value={path}>{path}</option>)}
            </select>
          </div>
        )}
        {doc._externalBodyUpdated && (
          <div className={styles.staleBar}>
            <span>母版正文已在外部更新，已载入最新内容；保存会写回同一份，不会覆盖外部修改。</span>
          </div>
        )}
        {!!doc._externalVariantSpecs?.length && (
          <div className={styles.staleBar}>
            <span>
              {doc._externalVariantSpecs.length} 个平台稿的正文文件被外部修改：
              {doc._externalVariantSpecs.map((id) => SPEC_BY_ID[id]?.label ?? id).join('、')}
            </span>
            <select className={styles.inlineSelect} defaultValue=""
              onChange={(e) => { if (e.target.value) setActiveSpecId(e.target.value); }}>
              <option value="">跳到平台稿</option>
              {doc._externalVariantSpecs.map((id) => (
                <option key={id} value={id}>{SPEC_BY_ID[id]?.label ?? id}</option>
              ))}
            </select>
          </div>
        )}
        {!!doc.missing_media?.length && (
          <div className={styles.staleBar}>
            <span>{doc.missing_media.length} 个素材文件已不在磁盘上，已从引用中移除：{doc.missing_media.map((p) => p.split('/').pop()).join('、')}</span>
          </div>
        )}
        {variant?.bodyUpdatedExternally && (
          <div className={styles.staleBar}>
            <span>这个平台稿的正文文件已在外部更新，已载入最新内容；保存会写回同一份。</span>
          </div>
        )}
        {variant?.needsReview && (
          <div className={styles.staleBar}>
            <span>旧稿无法确定这个平台是图文还是视频，当前按 {spec.label} 迁移；请确认形式后再发布。</span>
            <span className={styles.formatChoices}>
              <Button variant="secondary" size="sm" onClick={confirmVariantFormat}>确认当前形式</Button>
              {specsForPlatform(variant.platform)
                .filter((item) => item.id !== variant.specId)
                .map((item) => (
                  <Button key={item.id} variant="ghost" size="sm" onClick={() => convertVariantFormat(item.id)}>
                    改为{item.label}
                  </Button>
                ))}
            </span>
          </div>
        )}
        {orphaned && (
          <div className={styles.staleBar}>
            <span>这个平台已被从这篇内容里移除，平台稿仍在。可以删除，或继续编辑把它加回来。</span>
            <Button variant="ghost" size="sm" onClick={() => removeVariant(variant!.specId)}>删除这个平台稿</Button>
          </div>
        )}
        {!!removed.length && (
          <div className={styles.staleBar}>
            <span>已归档的平台稿（可恢复）：{removed.map((item) => SPEC_BY_ID[item.specId]?.label ?? item.specId).join('、')}</span>
            <select className={styles.inlineSelect} defaultValue=""
              onChange={(e) => { if (e.target.value) restoreVariant(e.target.value); }}>
              <option value="">恢复某一版</option>
              {removed.map((item) => (
                <option key={`${item.specId}-${item.removedAt}`} value={item.specId}>
                  {SPEC_BY_ID[item.specId]?.label ?? item.specId}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className={styles.workspace} style={{ gridTemplateColumns: columns }}>
          {masterCollapsed ? (
            <button type="button" className={styles.rail}
              onClick={() => { setMasterCollapsed(false); setFocusArea('master'); }} title="展开母版">
              <IconLayers size={16} />
              <span className={styles.railText}>母版</span>
              <span className={styles.railVersion}>v{master.version}</span>
              <IconChevron size={13} className={styles.railChevron} />
            </button>
          ) : (
            <section className={styles.master} onFocusCapture={() => setFocusArea('master')} onClickCapture={() => setFocusArea('master')}>
              <div className={styles.panelHead}>
                <div>
                  <h2 className={styles.panelTitle}>母版</h2>
                  <p className={styles.panelSub}>这篇内容的核心主张，不绑定任何平台</p>
                </div>
                <div className={styles.panelHeadActions}>
                  <Badge tone="neutral">v{master.version}</Badge>
                  <button type="button" className={styles.collapseBtn} title="收起母版"
                    onClick={() => { setMasterCollapsed(true); setFocusArea('none'); }}>‹</button>
                </div>
              </div>

              <label className={styles.field}>
                <span className={styles.label}>标题</span>
                <input className={styles.input} value={master.title}
                  placeholder="这篇讲什么，不受字数限制"
                  onChange={(e) => patchMaster({ title: e.target.value })} />
              </label>

              <div className={styles.field}>
                <span className={styles.label}>正文 / 核心内容</span>
                <MarkdownField value={master.body} rows={10} ariaLabel="母版正文"
                  onChange={(value) => patchMaster({ body: value })} />
              </div>

              <label className={styles.field}>
                <span className={styles.label}>标签</span>
                <input className={styles.input} value={master.tags} placeholder="逗号分隔"
                  onChange={(e) => patchMaster({ tags: e.target.value })} />
              </label>

              <div className={styles.masterActions}>
                <Button variant="secondary" size="sm" icon={<AiMark />}
                  disabled={adapting || !master.body.trim()}
                  title="选平台、选产物层，按各平台规则改写"
                  onClick={openRewritePanel}>
                  {adapting ? '生成中…' : '按平台改写'}
                </Button>
                <span className={styles.hint}>
                  {variants.length
                    ? `目标：${variants.map((item) => SPEC_BY_ID[item.specId]?.label ?? item.specId).join('、')}`
                    : '还没有平台稿；点左侧按钮可以选平台，应用时自动新建'}
                </span>
              </div>

              <div className={styles.poolHead}>
                <h3 className={styles.panelTitle}>素材池</h3>
                <div className={styles.poolActions}>
                  <span className={styles.panelSub}>{pool.length} 个</span>
                  <Button size="sm" variant="ghost" icon={<IconPlus size={13} />}
                    disabled={uploading} onClick={() => document.getElementById('storyboard-upload')?.click()}>
                    {uploading ? '上传中…' : '上传'}
                  </Button>
                  <input id="storyboard-upload" type="file" accept="image/*,video/*" multiple hidden
                    onChange={(e) => void upload(e.target.files)} />
                </div>
              </div>
              <div className={styles.pool}>
                {pool.map((item) => (
                  <div className={styles.poolItem} key={item.path}
                    style={{ background: item.kind === 'video' ? 'var(--bg-subtle)' : undefined }}>
                    {item.kind === 'image'
                      ? <img src={mediaUrl(item.path)} alt={item.name} loading="lazy" className={styles.poolImage} />
                      : <IconVideo size={15} />}
                    <span className={styles.poolRole}>{ROLE_LABEL[item.role]}</span>
                    <span className={styles.poolLabel}>{item.name}</span>
                  </div>
                ))}
                {!pool.length && <p className={styles.hint}>还没有素材。上传图片或视频后会出现在这里。</p>}
              </div>
              <p className={styles.hint}>母版改动不会自动覆盖已精修的平台稿，只提示同步。</p>
            </section>
          )}

          <section className={styles.delivery} onFocusCapture={() => setFocusArea('editor')} onClickCapture={() => setFocusArea('editor')}>
            <div className={styles.tabs} role="tablist">
              {variants.map((item) => {
                const itemSpec = SPEC_BY_ID[item.specId];
                if (!itemSpec) return null;
                return (
                  <button key={item.specId} type="button" role="tab"
                    aria-selected={item.specId === activeSpecId}
                    className={`${styles.tab} ${item.specId === activeSpecId ? styles.tabOn : ''}`}
                    onClick={() => {
                      if (item.specId === activeSpecId) return;
                      if (dirty && !window.confirm('当前有未保存修改，切换平台稿会保留草稿；确定切换？')) return;
                      setActiveSpecId(item.specId);
                    }}>
                    <span className={styles.tabLabel}>{itemSpec.label}</span>
                    <span className={`${styles.dot} ${styles[`dot_${item.status === 'empty' ? 'empty' : item.status}`]}`} />
                    {staleOf(item) && <span className={styles.tabWarn} title="母版已更新">!</span>}
                  </button>
                );
              })}
              <select className={styles.addSelect} aria-label="添加平台稿" value=""
                onChange={(e) => addVariant(e.target.value)}>
                <option value="">＋</option>
                {availableSpecs.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </div>

            <div className={styles.skillEntryBar} role="region" aria-label="用 Skill 辅助创作">
              <Button
                variant="primary"
                size="sm"
                icon={<IconSparkle size={14} />}
                onClick={() => openSkillDrawer('content', 'all')}
              >
                <AiMark /> 用 Skill 辅助创作
              </Button>
              <div className={styles.skillQuickChips} role="group" aria-label="按环节快捷进入">
                {QUICK_SKILL_STAGES.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={styles.skillQuickChip}
                    onClick={() => openSkillDrawer('content', item.key)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <span className={styles.spacer} />
              {runs.length > 0 && (
                <button
                  type="button"
                  className={styles.skillHistoryBtn}
                  onClick={() => openSkillDrawer('content', 'all', 'history')}
                >
                  <IconClock size={12} /> 执行历史（{runs.length}）
                </button>
              )}
              {!agentRuntime && <span className={styles.skillUnavailable}>未配置模型 API Key</span>}
            </div>

            {!variant ? (
              <div className={styles.empty}>
                <h3>还没有平台稿</h3>
                <p>从右上角的「＋」选择一个平台和形式开始。母版会作为初稿带过去。</p>
              </div>
            ) : (
              <>
                <div className={styles.specBar}>
                  <Badge tone={STATUS_TONE[variant.status]}>{STATUS_TEXT[variant.status]}</Badge>
                  <span className={styles.specMeta}>
                    {spec.aspect && <>画幅 {spec.aspect}</>}
                    {spec.imageRange && <> · 图片 {spec.imageRange[0]}–{spec.imageRange[1]} 张</>}
                    {spec.videoOnly && <> · 必须视频</>}
                    {spec.draftCapable && <> · 支持存草稿</>}
                  </span>
                  {staleOf(variant) && (
                    <span className={styles.staleTag}>
                      母版已更新到 v{master.version}
                      <button type="button" className={styles.staleSync} onClick={syncFromMaster}>一键同步母版</button>
                    </span>
                  )}
                  <span className={styles.spacer} />
                  <Button variant="ghost" size="sm" icon={<IconTrash size={12} />}
                    onClick={() => removeVariant(variant.specId)}>删除这一版</Button>
                </div>

                {!!issues.length && (
                  <div className={styles.issues}>
                    {issues.map((issue) => <span key={issue} className={styles.issue}><IconAlert size={12} />{issue}</span>)}
                  </div>
                )}
                {spec.loginHint && <p className={styles.hint}>{spec.loginHint}</p>}

                <label className={styles.field}>
                  <span className={styles.label}>
                    标题
                    <em className={count(variant.title) > (spec.titleLimit ?? 999) ? styles.over : undefined}>
                      {count(variant.title)}/{spec.titleLimit ?? '不限'}
                    </em>
                  </span>
                  <input className={styles.input} value={variant.title}
                    onChange={(e) => patchVariant(variant.specId, { title: e.target.value })} />
                </label>

                <div className={styles.field}>
                  <span className={styles.label}>
                    正文
                    <em className={count(variant.body) > spec.bodyLimit ? styles.over : undefined}>
                      {count(variant.body)}/{spec.bodyLimit}
                    </em>
                  </span>
                  <MarkdownField value={variant.body} rows={8} ariaLabel={`${spec.label}正文`}
                    onChange={(value) => patchVariant(variant.specId, { body: value })} />
                </div>

                <label className={styles.field}>
                  <span className={styles.label}>话题 / 标签</span>
                  <input className={styles.input} value={variant.tags} placeholder="逗号分隔"
                    onChange={(e) => patchVariant(variant.specId, { tags: e.target.value })} />
                </label>

                <div className={styles.pickerHead}>
                  <span className={styles.label}>选图 <em>{variant.media.length} 张</em></span>
                  <div className={styles.poolActions}>
                    <Button variant="ghost" size="sm" onClick={() => patchVariant(variant.specId, { media: [] })}>清空</Button>
                  </div>
                </div>
                <div className={styles.picker}>
                  {pool.map((item) => {
                    const index = variant.media.indexOf(item.path);
                    const kindBad = spec.videoOnly && item.kind !== 'video';
                    return (
                      <div key={item.path} className={`${styles.pick} ${index >= 0 ? styles.pickOn : ''} ${kindBad ? styles.pickOff : ''}`}>
                        <button type="button" className={styles.pickThumbButton}
                          onClick={() => !kindBad && toggleMedia(item.path)}
                          title={kindBad ? '这个平台只接收视频' : `${item.name} · ${item.role}`}>
                          {item.kind === 'image'
                            ? <img src={mediaUrl(item.path)} alt={item.name} loading="lazy" />
                            : <span className={styles.pickVideo}><IconVideo size={16} />视频</span>}
                          {index >= 0 && <span className={styles.pickCheck}><IconCheck size={11} />{index + 1}</span>}
                        </button>
                        {index >= 0 && (
                          <div className={styles.mediaTools}>
                            <button type="button" title="前移" onClick={() => moveMedia(item.path, -1)}>←</button>
                            <button type="button" title="后移" onClick={() => moveMedia(item.path, 1)}>→</button>
                            <button type="button" title="设为封面" onClick={() => setCover(item.path)}>封面</button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {!pool.length && <p className={styles.hint}>这篇还没有素材，先去母版里上传。</p>}
                </div>

                {variant.status === 'published' && (
                  <p className={styles.hint}>这篇平台稿已有发布记录；此处的修改不会同步到平台，再次记录发布时会生成新的快照。</p>
                )}

                <div className={styles.actionRow}>
                  {([
                    ['title', '标题', variant.title],
                    ['body', '正文', variant.body],
                    ['tags', '标签', variant.tags],
                    ['all', '全文', `${variant.title}\n\n${bodyWithTags(variant)}`.trim()],
                  ] as const).map(([key, label, text]) => (
                    <Button key={key} variant="secondary" size="sm" icon={<IconCopy size={12} />}
                      disabled={!approved} onClick={() => void copyText(text, key, label)}>
                      {copied === key ? '已复制' : `复制${label}`}
                    </Button>
                  ))}
                  <Button variant="secondary" size="sm" disabled={!approved || exporting}
                    onClick={() => void exportVariant()}>
                    {exporting ? '打包中…' : '导出稿件包'}
                  </Button>
                  <Button variant="secondary" size="sm" icon={<AiMark />}
                    disabled={prechecking}
                    onClick={() => void runPrecheck()}>
                    {prechecking ? '检查中…' : '发布前预检'}
                  </Button>
                  <Button variant="secondary" size="sm" icon={<IconClock size={12} />}
                    disabled={!approved || scheduling}
                    onClick={openSchedule}>
                    {variant.scheduledAt ? '修改排期' : '定时发布'}
                  </Button>
                </div>

                {!!precheckResult && (
                  <div className={styles.precheck}>
                    <div className={styles.reviewHead}>
                      <b>预检结果</b>
                      <button type="button" className={styles.undoLink} onClick={() => setPrecheckResult('')}>关闭</button>
                    </div>
                    <pre className={styles.precheckBody}>{precheckResult}</pre>
                  </div>
                )}

                {(variant.scheduledAt || variant.scheduledStatus) && (
                  <div className={styles.scheduleBar}>
                    <IconClock size={13} />
                    {variant.scheduledStatus === 'pending' && <span>已排期：{scheduleLabel} 自动发布到 {spec.platform}</span>}
                    {variant.scheduledStatus === 'running' && <span>正在发布到 {spec.platform}…</span>}
                    {variant.scheduledStatus === 'done' && <span>{scheduleLabel} 已发布到 {spec.platform}</span>}
                    {variant.scheduledStatus === 'failed' && <span>排期发布失败：{variant.scheduledMessage || '原因见发布记录'}</span>}
                    {variant.scheduledStatus === 'missed' && <span>排期已错过（FollvKit 当时未运行），需人工确认是否补发</span>}
                    {variant.scheduledStatus === 'pending' && (
                      <Button variant="ghost" size="sm" disabled={scheduling} onClick={() => void clearSchedule()}>取消排期</Button>
                    )}
                  </div>
                )}

                {scheduleOpen && (
                  <div className={styles.schedulePanel}>
                    <div className={styles.reviewHead}>
                      <b>定时发布到 {spec.platform}</b>
                      <span>到点自动发布，无需你在线</span>
                    </div>
                    <input type="datetime-local" className={styles.input} value={scheduleInput}
                      onChange={(e) => setScheduleInput(e.target.value)} aria-label="排期时间" />
                    {accounts[spec.key] === 'logged_out' && (
                      <p className={styles.scheduleWarn}>
                        {spec.platform}账号当前未登录；现在排期，到点会直接记为发布失败。建议先到账号页登录。
                      </p>
                    )}
                    {accounts[spec.key] === 'unknown' && (
                      <p className={styles.scheduleNote}>
                        {spec.platform}账号曾在这台机器登录过，当前有效性未核验；到点发布会由平台侧确认，失效会被记为失败。
                      </p>
                    )}
                    <p className={styles.hint}>
                      到点后会自动发布到当前登录的{spec.platform}账号（当前只支持每个平台的默认账号）。
                      如果那时账号已失效，会记为发布失败并弹桌面提醒你重新登录后确认发布账号。
                      FollvKit 当时没运行则会标为“已错过”，不会自动补发。
                    </p>
                    <div className={styles.scheduleActions}>
                      <Button variant="ghost" size="sm" onClick={() => setScheduleOpen(false)}>取消</Button>
                      <span className={styles.spacer} />
                      {variant.scheduledAt && (
                        <Button variant="ghost" size="sm" disabled={scheduling} onClick={() => void clearSchedule()}>移除排期</Button>
                      )}
                      <Button variant="primary" size="sm" disabled={scheduling} onClick={() => void confirmSchedule()}>
                        {scheduling ? '保存中…' : '确认排期'}
                      </Button>
                    </div>
                  </div>
                )}

                <div className={styles.reviewPanel}>
                  <div className={styles.reviewHead}>
                    <b>发布前核对</b>
                    <span>{spec.label}</span>
                    <span className={styles.spacer} />
                    <Button variant="secondary" size="sm" icon={<IconSparkle size={12} />}
                      onClick={() => openSkillDrawer('compliance', 'compliance')}>
                      合规审核
                    </Button>
                  </div>
                  <ul className={styles.reviewList}>
                    {reviewChecklist.map((item) => (
                      <li key={item.key} className={item.ok ? styles.reviewOk : styles.reviewBad}>
                        <span aria-hidden>{item.ok ? '✓' : '✕'}</span>
                        {item.label}
                      </li>
                    ))}
                  </ul>
                  <ul className={styles.reviewList}>
                    <li className={styles.reviewOk}><span aria-hidden>·</span>官方页面上的最终预览与话题，以平台为准。</li>
                    <li className={styles.reviewOk}><span aria-hidden>·</span>素材版权与所在账号有权发布这组内容。</li>
                  </ul>
                  <label className={styles.reviewRow}>
                    <input type="checkbox" checked={reviewedOk}
                      disabled={!!issues.length}
                      onChange={(e) => setReviewed((prev) => ({
                        ...prev,
                        [spec.id]: e.target.checked ? reviewKey(variant) : '',
                      }))} />
                    <span>
                      我已核对以上内容与素材，准备发布到{spec.platform}
                      {spec.loginHint ? '（需先在账号页完成登录）' : ''}。
                    </span>
                  </label>
                </div>

                <div className={styles.actions}>
                  <Button variant="secondary" size="sm" disabled={!!issues.length}
                    onClick={() => patchVariant(variant.specId, { status: 'ready' })}>
                    标记待发布
                  </Button>
                  <a className={styles.officialLink} href={spec.officialUrl} target="_blank" rel="noopener noreferrer">
                    <IconExternal size={13} /> 打开官方发布页
                  </a>
                  <span className={styles.spacer} />
                  {reviewReason && <span className={styles.publishHint}>{reviewReason}</span>}
                  <Button variant="primary" size="sm" icon={<IconPublish size={13} />}
                    disabled={!approved || saving}
                    onClick={() => void goPublish()}>
                    去发布
                  </Button>
                  <Button variant="secondary" size="sm" icon={<IconCalendar size={13} />}
                    disabled={!approved || recording}
                    onClick={() => setPubFormOpen((v) => !v)}>
                    记录发布
                  </Button>
                </div>

                <div id="pub-form" className={`${styles.pubForm} ${pubFormOpen ? '' : styles.hidden}`}>
                  <input className={styles.input} value={pubUrl} placeholder="粘贴已发布作品的 https:// 链接（可选）"
                    onChange={(e) => setPubUrl(e.target.value)} />
                  <Button variant="primary" size="sm" disabled={!approved || recording}
                    onClick={() => void recordPublication()}>
                    {recording ? '记录中…' : '确认已发布，写入记录'}
                  </Button>
                  <p className={styles.hint}>只记录你确认过的快照和链接；不会自动校验平台状态。</p>
                </div>
              </>
            )}
          </section>

          {!previewOpen && !drawerMode && (
            <button type="button" className={`${styles.rail} ${styles.railRight}`}
              onClick={() => { setPreviewOpen(true); setFocusArea('preview'); }} title="展开平台预览">
              <IconImage size={16} />
              <span className={styles.railText}>预览</span>
              <span className={styles.railVersion}>{spec.platform}</span>
              <IconChevron size={13} className={styles.railChevron} />
            </button>
          )}

          {previewOpen && !drawerMode && (
            <aside className={styles.previewPanel}
              onFocusCapture={() => setFocusArea('preview')} onClickCapture={() => setFocusArea('preview')}>
              <div className={styles.previewHead}>
                <div>
                  <b>平台预览</b>
                  <span className={styles.previewSpec}>{spec.label}</span>
                </div>
                <button type="button" className={styles.previewClose} title="隐藏预览"
                  onClick={() => { setPreviewOpen(false); setFocusArea('none'); }}>×</button>
              </div>
              <div className={styles.previewStage}>
                <StoryBoardPreview spec={spec} variant={variant} pool={pool} persona={persona} />
              </div>
              <p className={styles.previewNote}>示意排版，实际以官方页面为准。</p>
            </aside>
          )}
        </div>

        {previewOpen && drawerMode && (
          <div className={styles.drawer}>
            <div className={styles.drawerMask} onClick={() => { setPreviewOpen(false); setFocusArea('none'); }} />
            <div className={styles.drawerPanel} onFocusCapture={() => setFocusArea('preview')} onClickCapture={() => setFocusArea('preview')}>
              <div className={styles.previewHead}>
                <div><b>平台预览</b><span className={styles.previewSpec}>{spec.label}</span></div>
                <button type="button" className={styles.previewClose} onClick={() => { setPreviewOpen(false); setFocusArea('none'); }}>×</button>
              </div>
              <div className={styles.previewStage}>
                <StoryBoardPreview spec={spec} variant={variant} pool={pool} persona={persona} />
              </div>
            </div>
          </div>
        )}

        {!previewOpen && drawerMode && (
          <button type="button" className={styles.edgeTab}
            onClick={() => { setPreviewOpen(true); setFocusArea('preview'); }} title="打开平台预览">
            <IconImage size={14} />
            <span>预览</span>
          </button>
        )}

        <section className={styles.history}>
          <div className={styles.runsHead}>
            <h3 className={styles.panelTitle}>发布记录</h3>
            <span className={styles.panelSub}>{publications.length ? `共 ${publications.length} 条` : '还没有发布记录'}</span>
          </div>
          {!publications.length ? (
            <p className={styles.hint}>记录发布会把当时的标题、正文、素材和链接留档，编辑不会改写历史快照。</p>
          ) : (
            <ul className={styles.runList}>
              {[...publications].sort((a, b) => b.at - a.at).map((item) => (
                <li key={item.id}>
                  <code>{SPEC_BY_ID[item.specId ?? '']?.label ?? item.platform}</code>
                  <span className={styles.runLabel}>{item.status === 'published' ? '已发布' : '平台草稿'}</span>
                  <span className={styles.runTarget}>{new Date(item.at * 1000).toLocaleString()}</span>
                  <span className={styles.runSummary}>{item.snapshot.title}</span>
                  {item.url && <a href={item.url} target="_blank" rel="noreferrer">链接 ↗</a>}
                  {item.formatInferred && (
                    <span className={styles.inferredRow}>
                      <span className={styles.inferredTag}>形式为推断</span>
                      {specsForPlatform(item.platform).length > 1 && (
                        <select className={styles.inlineSelect} value={item.specId ?? ''}
                          onChange={(e) => void correctPublication(item.id, e.target.value)}>
                          {specsForPlatform(item.platform).map((candidate) => (
                            <option key={candidate.id} value={candidate.id}>{candidate.label}</option>
                          ))}
                        </select>
                      )}
                      <button type="button" className={styles.undoLink}
                        onClick={() => void correctPublication(item.id, item.specId ?? '')}>
                        确认当前
                      </button>
                    </span>
                  )}
                  <details className={styles.snapshotDetail}>
                    <summary>快照</summary>
                    <pre>{item.snapshot.body}</pre>
                    <div>{item.snapshot.media.map((path) => <a key={path} href={mediaUrl(path)} target="_blank" rel="noreferrer">{path.split('/').pop()}</a>)}</div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </section>

        {!!runs.length && (
          <section className={styles.history}>
            <div className={styles.runsHead}>
              <h3 className={styles.panelTitle}>技能记录</h3>
              <span className={styles.panelSub}>共 {runs.length} 次</span>
            </div>
            <ul className={styles.runList}>
              {runs.map((run) => (
                <li key={run.id}>
                  <code>{run.skill}</code>
                  <span className={styles.runLabel}>{run.label}</span>
                  <span className={styles.runTarget}>{run.target}</span>
                  <span className={styles.runSummary}>{run.summary}</span>
                  {run.before && <button type="button" className={styles.undoLink} onClick={() => undoRun(run)}>撤回</button>}
                  <time>{run.at}</time>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className={styles.note}>这个页面只在草稿内容上工作；真正的平台提交仍由发布中心完成。</p>
      </div>

      {/* 归档确认：把“会失去什么”写清楚，而不是一句“确定删除吗” */}
      {archiveOpen && doc && (
        <div className={styles.mask} onClick={() => { if (!archiving) setArchiveOpen(false); }}>
          <div className={styles.dialog} onClick={(event) => event.stopPropagation()}>
            <div className={styles.dialogHead}>
              <div>
                <div className={styles.dialogTitle}>移入回收站</div>
                <div className={styles.dialogMeta}>《{doc.title || doc.id}》</div>
              </div>
              <button type="button" className={styles.dialogClose}
                onClick={() => { if (!archiving) setArchiveOpen(false); }}>×</button>
            </div>
            <div className={styles.archiveBody}>
              <div>
                <b>这篇包含</b>
                <ul>
                  <li>{variants.length} 个平台稿</li>
                  <li>{doc.media?.length ?? 0} 个素材</li>
                  <li>{(doc.publications ?? []).length} 条发布记录</li>
                </ul>
              </div>
              <div>
                <b>会被一并处理</b>
                <ul>
                  <li>取消未到点的排期（到点不会再自动发布）</li>
                  <li>从内容日历移除未发布的条目</li>
                </ul>
              </div>
              <div>
                <b>不会被删除</b>
                <ul>
                  <li>已经发到平台上的帖子，需要你到平台后台自行处理</li>
                </ul>
              </div>
            </div>
            <div className={styles.dialogFoot}>
              <Button variant="ghost" size="sm" disabled={archiving}
                onClick={() => setArchiveOpen(false)}>取消</Button>
              <span className={styles.spacer} />
              <Button variant="primary" size="sm" disabled={archiving}
                onClick={() => void confirmArchive()}>
                {archiving ? '处理中…' : '移入回收站'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* 按平台改写 · 准备：选平台、选产物层、看清将采用的规则 */}
      {rewriteOpen && (
        <div className={styles.mask} onClick={() => setRewriteOpen(false)}>
          <div className={[styles.dialog, styles.dialogWide].join(' ')} onClick={(event) => event.stopPropagation()}>
            <div className={styles.dialogHead}>
              <div>
                <div className={styles.dialogTitle}>按平台改写 · 准备</div>
                <div className={styles.dialogMeta}>
                  <span>选平台与产物层；生成后先预览，确认才写入</span>
                </div>
              </div>
              <button type="button" className={styles.dialogClose} onClick={() => setRewriteOpen(false)}>×</button>
            </div>

            <div className={styles.rewriteSection}>
              <div className={styles.rewriteHead}>
                <b>目标平台</b>
                <span className={styles.hint}>已选 {rewriteSpecs.length} 个；带「已添加」的会覆盖现有正文</span>
              </div>
              <div className={styles.rewriteSpecs}>
                {PLATFORM_SPECS.map((itemSpec) => {
                  const on = rewriteSpecs.includes(itemSpec.id);
                  const exists = variants.some((item) => item.specId === itemSpec.id);
                  return (
                    <button key={itemSpec.id} type="button"
                      className={`${styles.rewriteSpec} ${on ? styles.rewriteSpecOn : ''}`}
                      onClick={() => toggleRewriteSpec(itemSpec.id)}>
                      <span>{itemSpec.label}</span>
                      <em>{exists ? '已添加' : '新建'}</em>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={styles.rewriteSection}>
              <div className={styles.rewriteHead}>
                <b>产物层</b>
                <span className={styles.hint}>正文必选；其余按需开启</span>
              </div>
              <div className={styles.rewriteLayers}>
                {LAYER_META.map((layer) => (
                  <label key={layer.key} className={styles.rewriteLayer}>
                    <input type="checkbox"
                      checked={layer.required || rewriteLayers.includes(layer.key)}
                      disabled={layer.required}
                      onChange={() => toggleRewriteLayer(layer.key)} />
                    <span>{layer.label}</span>
                    <em>{layer.hint}</em>
                  </label>
                ))}
              </div>
            </div>

            {rewriteSpecs.length > 0 && (
              <div className={styles.rewriteSection}>
                <div className={styles.rewriteHead}>
                  <b>将采用的平台规则</b>
                  <span className={styles.hint}>这些限制会写进提示词，不是事后才校验</span>
                </div>
                <div className={styles.rewriteRules}>
                  {rewriteSpecs.map((specId) => {
                    const itemSpec = SPEC_BY_ID[specId];
                    return (
                      <div key={specId} className={styles.rewriteRule}>
                        <b>{itemSpec.label}</b>
                        <span>正文 {itemSpec.bodyLimit} 字内</span>
                        <span>{itemSpec.titleLimit ? `标题 ${itemSpec.titleLimit} 字内` : '标题不限'}</span>
                        <span>{itemSpec.videoOnly ? '必须视频' : itemSpec.mediaRequired ? '必须配图/视频' : '可不带媒体'}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className={styles.dialogFoot}>
              <Button variant="ghost" size="sm" onClick={() => setRewriteOpen(false)}>取消</Button>
              <span className={styles.spacer} />
              <Button variant="primary" size="sm"
                disabled={!rewriteSpecs.length || adapting}
                onClick={() => void runRewrite()}>
                <AiMark /> {`开始生成（${rewriteSpecs.length} 个平台）`}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* 批量改写结果：生成后先看对照，逐条决定应用，不静默覆盖 */}
      {batch && (
        <div className={styles.mask} onClick={() => setBatch(null)}>
          <div className={[styles.dialog, styles.dialogWide].join(' ')} onClick={(event) => event.stopPropagation()}>
            <div className={styles.dialogHead}>
              <div>
                <div className={styles.dialogTitle}>按平台改写 · 结果预览</div>
                <div className={styles.dialogMeta}>
                  <code>skill-content-repurposing</code>
                  <span>共 {batch.length} 个平台稿；应用前不会改动正文</span>
                </div>
              </div>
              <button type="button" className={styles.dialogClose} onClick={() => setBatch(null)}>×</button>
            </div>

            {!!batchNotice && (
              <div className={styles.batchNotice} role="status">{batchNotice}</div>
            )}

            <div className={styles.batchList}>
              {batch.map((item) => {
                const bodyLen = item.after.body ? count(item.after.body) : 0;
                const over = !!item.after.body && bodyLen > item.bodyLimit;
                const titleLen = item.after.title ? count(item.after.title) : 0;
                const titleOver = !!item.after.title && item.titleLimit !== null && titleLen > item.titleLimit;
                return (
                  <div key={item.specId} className={styles.batchItem}>
                    <div className={styles.batchHead}>
                      <b>{item.label}</b>
                      {item.isNew && <span className={styles.batchNew}>新建</span>}
                      {item.pending && <span className={styles.batchOk}>生成中…</span>}
                      {item.error && <span className={styles.batchBad}>生成失败</span>}
                      {!item.pending && !item.error && over && (
                        <span className={styles.batchBad}>正文超限 {bodyLen}/{item.bodyLimit} 字</span>
                      )}
                      {!item.pending && !item.error && !over && item.after.body && (
                        <span className={styles.batchOk}>正文 {bodyLen}/{item.bodyLimit} 字</span>
                      )}
                      {titleOver && (
                        <span className={styles.batchBad}>标题超限 {titleLen}/{item.titleLimit}</span>
                      )}
                      {item.handEdited && !item.applied && (
                        <span className={styles.batchWarn}>原稿可能手改过</span>
                      )}
                      {item.applying && <span className={styles.batchOk}>写入中…</span>}
                      {item.applied && <span className={styles.batchOk}>已应用</span>}
                    </div>

                    {item.error ? (
                      <>
                        <p className={styles.hint}>{item.error}</p>
                        <div className={styles.batchActions}>
                          <Button variant="ghost" size="sm" disabled={adapting}
                            onClick={() => void retryOne(item.specId)}>
                            <AiMark /> 只重试这个平台
                          </Button>
                        </div>
                      </>
                    ) : item.pending ? (
                      <p className={styles.hint}>正在按 {item.platform} 的规则生成…</p>
                    ) : (
                      <>
                        {(['body', 'title', 'tags'] as const).map((field) => {
                          const afterText = item.after[field];
                          if (!afterText) return null;
                          const beforeText = item.before[field];
                          if (beforeText === afterText) return null;
                          return (
                            <div key={field} className={styles.batchLayer}>
                              <span className={styles.batchLayerName}>
                                {field === 'body' ? '正文' : field === 'title' ? '标题' : '话题'}
                              </span>
                              <div className={styles.batchPair}>
                                <div className={styles.batchBefore}>
                                  <b>当前</b>
                                  {beforeText ? beforeText.slice(0, 160) : '（空）'}
                                </div>
                                <div className={styles.batchAfter}>
                                  <b>改写后</b>
                                  {afterText.slice(0, 320)}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                        {item.after.cover && (
                          <div className={styles.batchAdvice}>
                            <b>封面文案</b>{item.after.cover}
                            <button type="button" className={styles.undoLink}
                              onClick={() => void copyAdvice(item.after.cover ?? '', '封面文案')}>复制</button>
                          </div>
                        )}
                        {item.after.hook && (
                          <div className={styles.batchAdvice}>
                            <b>首句钩子</b>{item.after.hook}
                            <button type="button" className={styles.undoLink}
                              onClick={() => void copyAdvice(item.after.hook ?? '', '首句钩子')}>复制</button>
                          </div>
                        )}
                        <div className={styles.batchActions}>
                          <Button variant="ghost" size="sm"
                            disabled={item.applied || item.applying || !item.after.body}
                            onClick={() => applyBatchItem(item.specId)}>
                            {item.applied
                              ? '已应用（可在技能记录撤回）'
                              : item.applying
                                ? '写入中…'
                                : (item.isNew ? '新建这一版' : '应用到这一版')}
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            <div className={styles.dialogFoot}>
              <Button variant="ghost" size="sm" onClick={() => setBatch(null)}>关闭（不改动）</Button>
              <span className={styles.spacer} />
              <Button variant="primary" size="sm"
                disabled={!batch.some((item) => item.after.body && !item.error && !item.applied && !item.applying)}
                onClick={applyAllBatch}>
                {batch.some((item) => item.applying) ? '写入中…' : '全部应用'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {doc && (
        <ContentSkillDrawer
          open={skillDrawer !== null}
          onClose={() => setSkillDrawer(null)}
          mode={skillDrawer?.mode ?? 'content'}
          initialStage={skillDrawer?.stage ?? 'all'}
          initialTab={skillDrawer?.tab ?? 'pick'}
          context={{
            contentId: doc.id,
            specId: variant?.specId || '',
            title: variant ? variant.title : master.title,
            body: variant ? variant.body : master.body,
            tags: variant ? variant.tags : master.tags,
            platform: variant ? variant.platform : spec.key,
            platformLabel: variant ? spec.label : '母版',
            persona,
          }}
          skillRuns={runs}
          onRunRecorded={(run, updatedDoc) => {
            const normalizedRun: SkillRun = {
              id: run.id,
              skill: run.skill,
              displayName: run.displayName,
              origin: run.origin,
              stage: run.stage,
              status: run.status,
              degraded: run.degraded,
              degradedReason: run.degradedReason,
              label: run.label || run.displayName || run.skill,
              target: run.target || (variant ? spec.label : '母版'),
              summary: run.summary || '',
              output: run.output,
              result: run.result,
              at: run.at || new Date().toLocaleTimeString('zh-CN', { hour12: false }),
              timestamp: run.timestamp,
              specId: run.specId || variant?.specId,
              before: run.before ?? undefined,
            };
            const nextRuns = [normalizedRun, ...runs.filter((item) => item.id !== normalizedRun.id)].slice(0, 30);
            setRuns(nextRuns);
            try { localStorage.setItem(`follvkit-skill-runs:${doc.id}`, JSON.stringify(nextRuns)); } catch { /* 忽略配额 */ }
            if (updatedDoc) {
              setDoc((prev) => (prev
                ? {
                  ...prev,
                  revision: updatedDoc.revision,
                  updated: updatedDoc.updated,
                  skillRuns: updatedDoc.skillRuns,
                }
                : updatedDoc));
            }
          }}
          onWriteBack={(markdown, run) => {
            if (variant) {
              patchVariant(variant.specId, { body: markdown });
            } else {
              patchMaster({ body: markdown });
            }
            notify(`已将「${run.displayName || run.skill}」结果写回正文`);
          }}
          onSaveAsVersion={async (markdown, run) => {
            const fresh = await createContent();
            const baseTitle = (variant ? variant.title : master.title) || doc.title || '未命名内容';
            const saved = await saveContent({
              ...fresh,
              title: `${baseTitle}（${run.displayName || run.skill}）`,
              body: markdown,
              tags: variant ? variant.tags : master.tags,
              platforms: [variant ? variant.platform : spec.key],
            });
            notify(`已另存为新版本「${saved.title}」`);
          }}
        />
      )}

      {mediaDrawerOpen && (
        <Drawer
          open
          onClose={() => setMediaDrawerOpen(false)}
          title="媒体库"
          description="按内容分组查看图片与视频；点击「去编辑」可切换到对应稿件。"
          width={920}
        >
          <MediaLibraryPage
            embedded
            onOpenContent={(id) => {
              setMediaDrawerOpen(false);
              if (id && id !== doc.id) void switchDoc(id);
            }}
          />
        </Drawer>
      )}

      {notice && <div className={styles.toast} role="status">{notice}</div>}
    </div>
  );
}
