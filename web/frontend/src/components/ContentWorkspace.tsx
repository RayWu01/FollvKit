import { useMemo, useState, useEffect, useCallback, useRef } from 'react';
import {
  archiveContent, fetchContents, fetchContent, createContent, fetchTrash, purgeContent,
  restoreContent, saveContent, mediaUrl, fetchOutputContent, fetchPublishingPolicy,
} from '../lib/api';
import type { ContentDocument, TrashItem } from '../lib/api';
import { loadPublishDraft } from '../lib/store';
import {
  IconChevron, IconEdit, IconFlask, IconFolder, IconImage, IconPlus, IconRefresh, IconSearch,
  IconClock, IconSparkle, IconTag, IconInbox, IconTrash,
} from './icons';
import Button from './ui/Button';
import Badge from './ui/Badge';
import Card from './ui/Card';
import Drawer from './ui/Drawer';
import EmptyState from './ui/EmptyState';
import Skeleton from './ui/Skeleton';
import StoryEditor from './ui/StoryEditor';
import ContentPreview from './ui/ContentPreview';
import OutputsPage from './OutputsPage';
import MediaLibraryPage from './MediaLibraryPage';
import StoryBoardStudioPage from '../pages/StoryBoardStudioPage';
import StudioLab from '../pages/StudioLab';
import PublishSettings from './ui/PublishSettings';
import ContentSkillDrawer from './ContentSkillDrawer';
import type { ContentSkillRunRecord, ContentSkillStage } from '../lib/contentSkills';
import {
  clearTopicBannerContext,
  clearTopicDraftInflight,
  createOrReuseTopicDraft,
  platformDisplayName,
  readTopicBannerContext,
  safeTopicSourceUrl,
  saveTopicBannerContext,
} from '../lib/topicToContent';
import type { TopicDraftPayload } from '../lib/topicToContent';
import type { LabView } from '../lib/useStudioLabStore';
import type { ContentStatus, ContentFilters, ContentSort } from '../types/content';
import { STATUS_LABEL, STATUS_TONE, platformLabel, EMPTY_FILTERS, CONTENT_PLATFORMS } from '../types/content';
import { defaultSpecForPlatform } from '../types/platform-spec';
import styles from './ContentStudio.module.css';

const SHOW_ALL_FILES = '\u0000all';

/** 新编辑器的恢复锚点：记录「上次停在哪个文件」，刷新后据此回到同一篇。 */
const STUDIO_TARGET_KEY = 'follvkit-studio-target';

function rememberStudioTarget(target: { contentId: string; specId: string } | null) {
  try {
    if (target) sessionStorage.setItem(STUDIO_TARGET_KEY, JSON.stringify(target));
    else sessionStorage.removeItem(STUDIO_TARGET_KEY);
  } catch { /* 存储不可用时只是失去恢复能力，不该影响打开稿件 */ }
}

function formatWhen(ts: number) {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const date = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${sameYear ? date : `${d.getFullYear()}-${date}`} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const parseTags = (raw: string) => raw.split(/[,，#]/).map((t) => t.trim()).filter(Boolean);
const VARIANT_STATUS_LABEL: Record<string, string> = {
  empty: '未创建', draft: '草稿', ready: '待发布', published: '已发布',
};
const FORMAT_LABEL: Record<string, string> = { image: '图文', video: '视频', article: '文章', post: '帖子' };
const variantsOf = (row: ContentDocument) => row.variants ?? [];
const variantPlatforms = (row: ContentDocument) => variantsOf(row).map((v) => v.platform);
const publishedCount = (row: ContentDocument) => variantsOf(row).filter((v) => v.status === 'published').length;
const statusOf = (s: string): ContentStatus =>
  (Object.keys(STATUS_LABEL) as ContentStatus[]).includes(s as ContentStatus) ? (s as ContentStatus) : 'unknown';

function parseStudioLabRest(rest: string): LabView | null {
  const [projectId, section, version] = (rest || '').split('/').filter(Boolean);
  if (!projectId) return null;
  return {
    view: 'project',
    projectId,
    tab: section === 'variants' ? 'variants' : 'master',
    variantId: section === 'variants' ? (version || '') : '',
  };
}

/**
 * 内容页：统一承载创作主链路（列表 / 编辑器 + 页内「用 Skill」/ 媒体库轻入口 / 作品工作台实验版）。
 */
export default function ContentWorkspace({
  persona,
  jumpPath,
  onJumpHandled,
  openContentId,
  openContentSpecId,
  onOpenContentHandled,
  onOpenPublish,
  initialSubView,
  onSubViewHandled,
  pendingTopicDraft,
  onTopicDraftHandled,
}: {
  persona: string;
  jumpPath?: string;
  onJumpHandled?: () => void;
  /** 从媒体库/发布工作台跳进来：指定要打开的稿件 id（打开后聚焦图片区） */
  openContentId?: string;
  /** 发布工作台跳进来时同时指定平台稿规格，直接打开对应平台版本 */
  openContentSpecId?: string;
  onOpenContentHandled?: () => void;
  /** 编辑器里「去发布」：把已保存的平台稿交给发布中心 */
  onOpenPublish?: () => void;
  /** 旧路由重定向下沉进来的页内视图（media / studioLab） */
  initialSubView?: { kind: 'media' | 'studioLab'; rest: string } | null;
  onSubViewHandled?: () => void;
  /** RI-031：热点雷达/选题库「做成内容」带入的选题上下文，直接建稿打开 */
  pendingTopicDraft?: TopicDraftPayload | null;
  onTopicDraftHandled?: () => void;
}) {
  const initialJump = useRef(jumpPath);
  // 只在挂载那一刻认这个 id：父层消费完立刻清空，避免用户手动切稿后被拉回。
  const initialOpen = useRef(openContentId);
  // 记录本次挂载是否为跳转进入；父层随后会清空 openContentId，这里要保持不变。
  const [openedFromJump] = useState(Boolean(openContentId));
  const [rows, setRows] = useState<ContentDocument[]>([]);
  const [doc, setDoc] = useState<ContentDocument | null>(null);
  // 新编辑器打开哪个文件原本只存在 state 里，刷新就丢、于是退回列表。
  // 初始化时从 sessionStorage 读回，并在每次变化时写回；若是带入新选题进入，不先闪旧稿。
  const [studioTarget, setStudioTargetState] = useState<{ contentId: string; specId: string } | null>(() => {
    if (typeof window === 'undefined') return null;
    if (pendingTopicDraft) return null;
    if (openContentId && openContentSpecId) return { contentId: openContentId, specId: openContentSpecId };
    try {
      if (localStorage.getItem('follvkit_legacy_editor') === '1') return null;
      const raw = sessionStorage.getItem(STUDIO_TARGET_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { contentId?: unknown; specId?: unknown };
      if (typeof parsed?.contentId !== 'string' || !parsed.contentId) return null;
      return { contentId: parsed.contentId, specId: typeof parsed.specId === 'string' ? parsed.specId : '' };
    } catch {
      return null;
    }
  });
  const setStudioTarget = useCallback((next: { contentId: string; specId: string } | null) => {
    setStudioTargetState(next);
    rememberStudioTarget(next);
  }, []);
  const legacyEditor = typeof window !== 'undefined' && localStorage.getItem('follvkit_legacy_editor') === '1';
  const [files, setFiles] = useState<string | null>(null);
  const [filters, setFilters] = useState<ContentFilters>(EMPTY_FILTERS);
  const [variantStatus, setVariantStatus] = useState('');
  const [sort, setSort] = useState<ContentSort>({ key: 'updated', direction: -1 });
  const [error, setError] = useState('');
  /** 回收站视图：与列表互斥，切换时只换数据源 */
  const [trashOpen, setTrashOpen] = useState(false);
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [archiving, setArchiving] = useState<ContentDocument | null>(null);
  const [archivingBusy, setArchivingBusy] = useState(false);
  /** 展开中的行内「…」菜单（存 row id） */
  const [moreMenu, setMoreMenu] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const [busy] = useState(false);
  const [, setAutomatic] = useState(false);
  const [pane, setPane] = useState<'edit' | 'history'>('edit');
  const [selectedMedia, setSelectedMedia] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState('');
  const [skillDrawerOpen, setSkillDrawerOpen] = useState(false);
  const [skillDrawerStage, setSkillDrawerStage] = useState<ContentSkillStage>('all');
  const [studioInitialSkillStage, setStudioInitialSkillStage] = useState<ContentSkillStage | null>(null);
  const [studioInitialDoc, setStudioInitialDoc] = useState<ContentDocument | null>(null);
  const [studioTopicContext, setStudioTopicContext] = useState<TopicDraftPayload | null>(null);
  const [legacyTopicContext, setLegacyTopicContext] = useState<TopicDraftPayload | null>(null);
  const [creatingTopicDraft, setCreatingTopicDraft] = useState<TopicDraftPayload | null>(null);
  /** RI-033：媒体库与作品工作台（实验版）收拢到内容页内 */
  const [mediaOpen, setMediaOpen] = useState(false);
  const [mediaDrawerOpen, setMediaDrawerOpen] = useState(false);
  const [labOpen, setLabOpen] = useState(false);
  const [labInitialView, setLabInitialView] = useState<LabView | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [docs, trashed] = await Promise.all([
        fetchContents(),
        fetchTrash().catch(() => [] as TrashItem[]),
      ]);
      setRows(docs);
      setTrash(trashed);
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }, []);

  /** 打开归档确认：先拿到这一篇的真实关联（平台稿数、素材数、发布记录数）。 */
  const askArchive = (doc: ContentDocument) => setArchiving(doc);

  const confirmArchive = async () => {
    if (!archiving || archivingBusy) return;
    setArchivingBusy(true);
    try {
      await archiveContent(archiving.id);
      setArchiving(null);
      if (studioTarget?.contentId === archiving.id) setStudioTarget(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setArchivingBusy(false);
    }
  };

  const doRestore = async (id: string) => {
    try { await restoreContent(id); await load(); }
    catch (e) { setError((e as Error).message); }
  };

  const doPurge = async (item: TrashItem) => {
    if (!window.confirm(`永久删除「${item.title}」？\n\n素材、平台稿、发布记录会一起清除，无法恢复。\n已经发到平台上的帖子不受影响。`)) return;
    try { await purgeContent(item.id); await load(); }
    catch (e) { setError((e as Error).message); }
  };

  useEffect(() => {
    void load();
    const active = sessionStorage.getItem('follvkit-content-active');
    // 新编辑器用自己的恢复锚点（studioTarget 初始化时已读回），这里只管旧编辑器。
    if (active && !initialJump.current && !initialOpen.current && legacyEditor) {
      fetchContent(active)
        .then((d) => {
          setDoc(d);
          setDraftTitle(d.title);
          setDraftBody(d.body);
          // 恢复稿件时也要恢复已选素材：否则刷新后封面看着「没选中」，
          // 发布设置里的图片顺序和画幅提示都会是空的。
          setSelectedMedia(d.media ?? []);
        })
        .catch(() => sessionStorage.removeItem('follvkit-content-active'));
    }
    fetchPublishingPolicy()
      .then((p) => setAutomatic(p.mode === 'automated' && p.automaticSubmission))
      .catch(() => {});
  }, [load, legacyEditor]);

  useEffect(() => { if (jumpPath) { setFiles(jumpPath); onJumpHandled?.(); } }, [jumpPath, onJumpHandled]);

  // 旧路由（#/media、#/studioLab）下沉到内容页内的对应子视图
  useEffect(() => {
    if (!initialSubView) return;
    onSubViewHandled?.();
    if (initialSubView.kind === 'media') {
      setStudioTarget(null);
      setDoc(null);
      setFiles(null);
      setTrashOpen(false);
      setLabOpen(false);
      setMediaOpen(true);
    } else if (initialSubView.kind === 'studioLab') {
      setStudioTarget(null);
      setDoc(null);
      setFiles(null);
      setTrashOpen(false);
      setMediaOpen(false);
      setLabInitialView(parseStudioLabRest(initialSubView.rest));
      setLabOpen(true);
    }
  }, [initialSubView, onSubViewHandled, setStudioTarget]);

  // RI-031：热点雷达 / 选题库「做成内容」不再跳 Chat，直接建稿并带入上下文打开编辑器。
  // 使用 StrictMode 幂等建稿器：首次挂载 cleanup 不会丢弃结果，也不会重复创建两篇草稿；
  // 只有建稿结果真正落到当前存活挂载后，才清空 pendingTopicDraft。
  useEffect(() => {
    if (!pendingTopicDraft) return;
    const payload = pendingTopicDraft;
    let active = true;
    setError('');
    setMediaOpen(false);
    setLabOpen(false);
    setTrashOpen(false);
    setFiles(null);
    setCreatingTopicDraft(payload);
    void createOrReuseTopicDraft(payload, { createContent, saveContent })
      .then(({ doc: saved, specId, topic }) => {
        if (!active) return;
        saveTopicBannerContext(saved.id, topic);
        clearTopicDraftInflight(topic.draftKey);
        setCreatingTopicDraft(null);
        onTopicDraftHandled?.();
        const nextStage: ContentSkillStage | null = topic.autoOpenSkill ? 'create' : null;
        if (!legacyEditor) {
          setStudioInitialDoc(saved);
          setStudioTopicContext(topic);
          setStudioInitialSkillStage(nextStage);
          setStudioTarget({ contentId: saved.id, specId });
          return;
        }
        setDoc(saved);
        setDraftTitle(saved.title);
        setDraftBody(saved.body);
        setSelectedMedia(saved.media ?? []);
        setLegacyTopicContext(topic);
        setDirty(false);
        setSavedAt('');
        setPane('edit');
        setEditorKey((x) => x + 1);
        if (nextStage) {
          setSkillDrawerStage(nextStage);
          setSkillDrawerOpen(true);
        }
      })
      .catch((e) => {
        if (!active) return;
        setCreatingTopicDraft(null);
        onTopicDraftHandled?.();
        setError(e instanceof Error ? e.message : '新建稿件失败，请稍后重试');
      });
    return () => { active = false; };
  }, [pendingTopicDraft, onTopicDraftHandled, legacyEditor, setStudioTarget]);

  // 媒体库「去编辑」：打开指定稿件，并让发布设置把图片区滚进视野。
  useEffect(() => {
    const id = initialOpen.current;
    if (!id) return;
    initialOpen.current = undefined;
    onOpenContentHandled?.();
    // 发布工作台深链已由 studioTarget 直接打开新编辑器；这里不再走旧编辑器的
    // fetchContent 分支，避免同一个 id 被两条路径各打开一次。
    if (openContentSpecId) return;
    let alive = true;
    fetchContent(id)
      .then((d) => {
        if (!alive) return;
        setDoc(d);
        setDraftTitle(d.title);
        setDraftBody(d.body);
        setSelectedMedia(d.media ?? []);
        setDirty(false);
        setSavedAt('');
        setFiles(null);
        setPane('edit');
        setEditorKey((x) => x + 1);
      })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
    // 只在挂载时执行一次；onOpenContentHandled 由父层用 useCallback 保持稳定。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [dirty]);

  useEffect(() => {
    const stop = (e: Event) => {
      if (busy || (dirty && !window.confirm('还有未保存的修改，确定离开并放弃这些修改？'))) e.preventDefault();
    };
    window.addEventListener('follvkit-before-page-change', stop);
    return () => window.removeEventListener('follvkit-before-page-change', stop);
  }, [dirty, busy]);

  useEffect(() => { if (doc) sessionStorage.setItem('follvkit-content-active', doc.id); }, [doc]);

  const leave = () => {
    if (busy) { setError('发布处理中，请等待结果后再切换稿件'); return false; }
    return !dirty || window.confirm('还有未保存的修改，确定离开并放弃这些修改？');
  };

  const open = async (id: string, specId = '') => {
    if (!leave()) return;
    setError('');
    if (!legacyEditor) {
      setStudioInitialDoc(null);
      setStudioTopicContext(readTopicBannerContext(id));
      setStudioInitialSkillStage(null);
      setStudioTarget({ contentId: id, specId });
      return;
    }
    try {
      const d = await fetchContent(id);
      setDoc(d);
      setDraftTitle(d.title);
      setDraftBody(d.body);
      setSelectedMedia(d.media ?? []);
      setLegacyTopicContext(readTopicBannerContext(d.id));
      setDirty(false);
      setSavedAt('');
      setFiles(null);
      setPane('edit');
      setEditorKey((x) => x + 1);
    } catch (e) { setError((e as Error).message); }
  };

  const backToList = () => {
    if (!leave()) return;
    setStudioInitialDoc(null);
    setStudioTopicContext(null);
    setLegacyTopicContext(null);
    setStudioTarget(null);
    setDoc(null);
    sessionStorage.removeItem('follvkit-content-active');
    setDirty(false);
    void load();
  };

  const create = async (openSkill = false) => {
    if (!leave()) return;
    setError('');
    try {
      const d = await createContent();
      const nextStage: ContentSkillStage | null = openSkill ? 'create' : null;
      if (!legacyEditor) {
        setStudioInitialDoc(null);
        setStudioTopicContext(null);
        setStudioInitialSkillStage(nextStage);
        setStudioTarget({ contentId: d.id, specId: '' });
        return;
      }
      setDoc(d);
      setDraftTitle(d.title);
      setDraftBody(d.body);
      setSelectedMedia([]);
      setLegacyTopicContext(null);
      setDirty(false);
      setSavedAt('');
      setPane('edit');
      setEditorKey((x) => x + 1);
      if (nextStage) {
        setSkillDrawerStage(nextStage);
        setSkillDrawerOpen(true);
      }
    } catch (e) { setError((e as Error).message); }
  };

  const importLegacy = async () => {
    if (!leave()) return;
    const old = loadPublishDraft();
    if (!old.title && !old.body) { setError('旧发布页没有可导入的文案'); return; }
    if (!window.confirm('将旧发布页文案另存为一篇新稿件，旧表单仍保留。旧表单未保存图片选择，请在导入后检查媒体。')) return;
    try {
      const fresh = await createContent();
      const saved = await saveContent({ ...fresh, ...old });
      if (!legacyEditor) {
        setStudioInitialDoc(null);
        setStudioTopicContext(null);
        setStudioInitialSkillStage(null);
        setStudioTarget({ contentId: saved.id, specId: '' });
        return;
      }
      setDoc(saved);
      setDraftTitle(saved.title);
      setDraftBody(saved.body);
      setSelectedMedia(saved.media ?? []);
      setLegacyTopicContext(null);
      setEditorKey((x) => x + 1);
    } catch (e) { setError((e as Error).message); }
  };

  const persist = async () => {
    if (!doc) return;
    setSaving(true);
    try {
      const saved = await saveContent({ ...doc, title: draftTitle, body: draftBody, media: selectedMedia });
      setDoc(saved);
      setDraftTitle(saved.title);
      setDraftBody(saved.body);
      setDirty(false);
      setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
      await load();
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  };

  const tagsOf = (r: ContentDocument) => parseTags(r.tags);

  const visible = useMemo(() => {
    const q = filters.query.trim().toLowerCase();
    return rows
      .filter((r) => (
        (!q || r.title.toLowerCase().includes(q) || tagsOf(r).some((t) => t.toLowerCase().includes(q)))
        && (!filters.status || r.status === filters.status)
        && (!filters.platform || r.platforms.includes(filters.platform) || variantPlatforms(r).includes(filters.platform))
        && (!variantStatus || variantsOf(r).some((v) => v.status === variantStatus))
        && (!filters.tag || tagsOf(r).includes(filters.tag))
      ))
      .sort((a, b) => {
        const dir = sort.direction;
        if (sort.key === 'updated') return (a.updated - b.updated) * dir;
        return String(a[sort.key] ?? '').localeCompare(String(b[sort.key] ?? ''), 'zh-CN') * dir;
      });
  }, [rows, filters, variantStatus, sort]);

  const toggleSort = (key: ContentSort['key']) =>
    setSort((prev) => ({ key, direction: prev.key === key ? (prev.direction === 1 ? -1 : 1) : 1 }));

  const allTags = useMemo(() => [...new Set(rows.flatMap(tagsOf))], [rows]);
  const allPlatforms = useMemo(
    () => [...new Set(rows.flatMap((r) => [...r.platforms, ...variantPlatforms(r)]))],
    [rows],
  );
  const totalVariants = useMemo(() => rows.reduce((sum, row) => sum + variantsOf(row).length, 0), [rows]);

  // 字数上限来自 config/platforms.json，不再在这里写三元表达式——
  // 以前只覆盖了小红书/公众号/抖音/知乎四个平台，其余平台等于没有限制提示。
  const previewPlatforms = useMemo(() => {
    const keys = (doc?.platforms?.length ? doc.platforms : ['xiaohongshu'])
      .filter((key) => CONTENT_PLATFORMS.some((platform) => platform.key === key));
    const mapped = keys.map((key) => {
      const spec = defaultSpecForPlatform(key);
      return {
        key,
        label: platformLabel(key),
        titleLimit: spec.titleLimit ?? undefined,
        bodyLimit: spec.bodyLimit,
      };
    });
    return mapped.length
      ? mapped
      : [{ key: 'xiaohongshu', label: '小红书', titleLimit: 20, bodyLimit: 1000 }];
  }, [doc?.platforms]);

  /* ---------- 媒体库（从一级导航下沉至内容页内） ---------- */
  if (mediaOpen) {
    return (
      <div className={`${styles.page} page-canvas`}>
        <div className={styles.filesTop}>
          <Button variant="ghost" size="sm" onClick={() => setMediaOpen(false)}
            icon={<span className={styles.backIcon}><IconChevron size={14} /></span>}>
            内容列表
          </Button>
        </div>
        <MediaLibraryPage
          onOpenContent={(id) => {
            setMediaOpen(false);
            void open(id);
          }}
        />
      </div>
    );
  }

  /* ---------- 作品工作台实验版（合并至内容页内，保留独立实验库数据） ---------- */
  if (labOpen) {
    return (
      <div className={`${styles.page} page-canvas`}>
        <div className={styles.filesTop}>
          <Button variant="ghost" size="sm" onClick={() => { setLabOpen(false); setLabInitialView(null); }}
            icon={<span className={styles.backIcon}><IconChevron size={14} /></span>}>
            内容列表
          </Button>
        </div>
        <StudioLab embedded initialView={labInitialView} />
      </div>
    );
  }

  /* ---------- 回收站 ---------- */
  if (trashOpen) {
    return (
      <div className={`${styles.page} page-canvas`}>
        <div className={styles.filesTop}>
          <Button variant="ghost" size="sm" onClick={() => setTrashOpen(false)}
            icon={<span className={styles.backIcon}><IconChevron size={14} /></span>}>
            内容列表
          </Button>
        </div>
        <div className={styles.head}>
          <div>
            <h1 className={styles.title}><IconTrash size={20} /> 回收站</h1>
            <p className={styles.subtitle}>
              移入回收站的内容完整保留，可以随时恢复。排期不会随恢复一起回来，需要重新设置。
            </p>
          </div>
        </div>
        {error && <div className={styles.error} role="alert">{error}</div>}
        <Card padded={false} className={styles.listCard}>
          {trash.length === 0 ? (
            <EmptyState icon={<IconInbox size={22} />} title="回收站是空的"
              description="在内容列表里点每一步的「…」→「移入回收站」，这篇内容就会出现在这里。" />
          ) : (
            <ul className={styles.rows}>
              {trash.map((item) => (
                <li key={item.id} className={styles.row}>
                  <span className={styles.colCover}>
                    {item.cover
                      ? <img className={styles.cover} src={mediaUrl(item.cover)} alt="" loading="lazy" />
                      : <span className={styles.coverEmpty}><IconImage size={15} /></span>}
                  </span>
                  <span className={styles.colTitle}>
                    <span className={styles.rowTitle}>{item.title || item.id}</span>
                    <span className={styles.rowExcerpt}>
                      移入于 {formatWhen(item.trashedAt)} · {item.variants} 个平台稿 · {item.mediaCount} 个素材
                      {item.publications > 0 ? ` · ${item.publications} 条发布记录` : ''}
                    </span>
                  </span>
                  <span className={styles.colPlatform} />
                  <span className={styles.colStatus} />
                  <span className={styles.colTime} />
                  <span className={styles.colActions}>
                    <Button variant="secondary" size="sm" onClick={() => void doRestore(item.id)}>恢复</Button>
                    <Button variant="ghost" size="sm" onClick={() => void doPurge(item)}>永久删除</Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    );
  }

  /* ---------- 选题建稿中 ---------- */
  if (creatingTopicDraft && !studioTarget && !doc) {
    return (
      <div className={`${styles.page} page-canvas`}>
        <Card className={styles.topicCreating}>
          <strong>正在为选题「{creatingTopicDraft.title}」准备草稿…</strong>
          <p className={styles.subheading}>已带入选题标题、角度/备注、来源与目标平台，正在打开编辑区。</p>
          <Skeleton lines={3} />
        </Card>
      </div>
    );
  }

  /* ---------- 新编辑器（默认） ---------- */
  if (studioTarget) {
    return <StoryBoardStudioPage
      key={`${studioTarget.contentId}-${studioTarget.specId}`}
      persona={persona}
      initialContentId={studioTarget.contentId}
      initialSpecId={studioTarget.specId}
      initialDoc={studioInitialDoc?.id === studioTarget.contentId ? studioInitialDoc : null}
      initialTopicContext={studioTopicContext}
      initialSkillStage={studioInitialSkillStage}
      embedded
      onOpenPublish={onOpenPublish}
      onBack={() => {
        setStudioInitialDoc(null);
        setStudioTopicContext(null);
        setStudioInitialSkillStage(null);
        setStudioTarget(null);
        void load();
      }}
    />;
  }

  /* ---------- 文件视图 ---------- */
  if (files !== null) {
    return (
      <div className={`${styles.page} page-canvas`}>
        <div className={styles.filesTop}>
          <Button variant="ghost" size="sm" onClick={() => { setFiles(null); setDoc(null); void load(); }}
            icon={<span className={styles.backIcon}><IconChevron size={14} /></span>}>
            内容列表
          </Button>
          {doc && <Button variant="ghost" size="sm" onClick={() => setFiles(null)}>返回稿件</Button>}
        </div>
        <OutputsPage key={files} jumpPath={files === SHOW_ALL_FILES ? undefined : files} initialView="files" />
      </div>
    );
  }

  /* ---------- 详情：整页编辑器 + 右侧预览 ---------- */
  if (doc) {
    const status = statusOf(doc.status);
    return (
      <div className={styles.studio}>
        {error && <div role="alert" className={styles.error}>{error}</div>}

        <header className={styles.studioHead}>
          <Button variant="ghost" size="sm" onClick={backToList}
            icon={<span className={styles.backIcon}><IconChevron size={14} /></span>}>
            全部内容
          </Button>
          <span className={styles.studioDivider} aria-hidden="true" />
          <Badge tone={STATUS_TONE[status]} dot>{STATUS_LABEL[status]}</Badge>
          <span className={styles.studioMeta}>更新于 {formatWhen(doc.updated)}</span>

          <div className={styles.paneTabs} role="tablist">
            <button role="tab" aria-selected={pane === 'edit'}
              className={pane === 'edit' ? styles.paneTabOn : styles.paneTab}
              onClick={() => setPane('edit')}>正文</button>
            <button role="tab" aria-selected={pane === 'history'}
              className={pane === 'history' ? styles.paneTabOn : styles.paneTab}
              onClick={() => setPane('history')}>
              历史{doc.publications?.length ? ` ${doc.publications.length}` : ''}
            </button>
          </div>

          <div className={styles.studioActions}>
            <Button variant="ghost" size="sm" icon={<IconImage size={15} />}
              onClick={() => setMediaDrawerOpen(true)}>
              媒体库
            </Button>
            <Button variant="ghost" size="sm" icon={<IconFolder size={15} />}
              onClick={() => { if (leave()) { setDirty(false); setFiles(doc.id); } }}>
              文件夹
            </Button>
            <Button variant="secondary" size="sm" icon={<IconRefresh size={14} />}
              disabled={saving} onClick={() => void persist()}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </header>

        {error && <div className={styles.errorInline}>{error}</div>}
        {notice && <div className={styles.notice} role="status">{notice}</div>}
        {legacyTopicContext && (
          <div className={styles.topicBanner} role="status">
            <div className={styles.topicBannerMain}>
              <span className={styles.topicBannerTitle}>来自选题：{legacyTopicContext.title}</span>
              <span className={styles.topicBannerMeta}>
                {[
                  legacyTopicContext.source ? `来源：${legacyTopicContext.source}` : '',
                  legacyTopicContext.seriesName ? `栏目：${legacyTopicContext.seriesName}` : '',
                  (legacyTopicContext.projectName || legacyTopicContext.scopeLabel)
                    ? `范围：${legacyTopicContext.projectName || legacyTopicContext.scopeLabel}`
                    : '',
                  legacyTopicContext.platform ? `平台：${platformDisplayName(legacyTopicContext.platform)}` : '',
                  legacyTopicContext.persona ? `画像：${legacyTopicContext.persona}` : '',
                ].filter(Boolean).join(' · ')}
                {safeTopicSourceUrl(legacyTopicContext.sourceUrl) && (
                  <>
                    {' · '}
                    <a
                      className={styles.topicBannerLink}
                      href={safeTopicSourceUrl(legacyTopicContext.sourceUrl)}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      查看原文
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
                onClick={() => {
                  setSkillDrawerStage('create');
                  setSkillDrawerOpen(true);
                }}
              >
                用 Skill 辅助创作
              </Button>
              <button
                type="button"
                className={styles.topicBannerClose}
                aria-label="关闭选题提示"
                onClick={() => {
                  setLegacyTopicContext(null);
                  clearTopicBannerContext(doc.id);
                }}
              >
                ×
              </button>
            </div>
          </div>
        )}

        <div className={styles.studioBody}>
          <section className={styles.editorColumn}>
            {pane === 'edit' && (
              <>
                {doc.import_warning && (
                  <div className={styles.warn}>
                    {doc.import_warning}
                    <select className={styles.select} defaultValue=""
                      onChange={async (e) => {
                        if (!e.target.value) return;
                        try {
                          const result = await fetchOutputContent(e.target.value);
                          const saved = await saveContent({ ...doc, body: result.content });
                          setDoc(saved);
                          setDraftBody(saved.body);
                          setEditorKey((x) => x + 1);
                          setDirty(false);
                        } catch (err) { setError((err as Error).message); }
                      }}>
                      <option value="">选择正文文件</option>
                      {doc.source_files?.map((p) => <option key={p}>{p}</option>)}
                    </select>
                  </div>
                )}
                {status === 'published' && (
                  <p className={styles.hint}>
                    <IconClock size={14} />
                    这篇已发布。此处的修改不会同步到平台，再次发布会新建一条记录。
                  </p>
                )}
                <StoryEditor
                  key={editorKey}
                  title={draftTitle}
                  onTitleChange={(v) => { setDraftTitle(v); setDirty(true); }}
                  body={draftBody}
                  onBodyChange={(v) => { setDraftBody(v); setDirty(true); }}
                  saveState={dirty ? '有未保存的修改' : savedAt ? `已保存 · ${savedAt}` : '未修改'}
                  placeholder="从这里开始写。右侧预览会随输入实时更新。"
                  primaryAction={{
                    label: '用 Skill 辅助创作',
                    icon: <IconSparkle size={14} />,
                    onClick: () => setSkillDrawerOpen(true),
                  }}
                />

                <PublishSettings
                  doc={doc}
                  title={draftTitle}
                  focusMedia={openedFromJump}
                  body={draftBody}
                  onSaved={(next) => {
                    setDoc(next);
                    setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
                    setDirty(false);
                    void load();
                  }}
                  selectedMedia={selectedMedia}
                  onSelectedMediaChange={(paths) => { setSelectedMedia(paths); setDirty(true); }}
                  onNotice={(m) => { setNotice(m); window.setTimeout(() => setNotice(''), 3200); }}
                />
              </>
            )}

            {pane === 'history' && (
              <div className={styles.history}>
                {!doc.publications?.length && (
                  <EmptyState compact icon={<IconClock size={20} />} title="还没有发布记录"
                    description="发布成功后会在这里留档，可回看当时的标题与正文。" />
                )}
                {doc.publications?.map((p) => (
                  <details key={p.id} className={styles.historyItem}>
                    <summary>
                      <Badge tone={p.status === 'published' ? 'success' : 'draft'}>
                        {p.status === 'published' ? '已发布' : '平台草稿'}
                      </Badge>
                      <span>{platformLabel(p.platform)}</span>
                      <span className={styles.historyTime}>{new Date(p.at * 1000).toLocaleString()}</span>
                    </summary>
                    <h4>{p.snapshot.title}</h4>
                    <pre className={styles.snapshot}>{p.snapshot.body}</pre>
                    <div className={styles.snapshotLinks}>
                      {p.snapshot.media.map((m) => (
                        <a key={m} href={mediaUrl(m)} target="_blank" rel="noreferrer">{m.split('/').pop()}</a>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
            )}
          </section>

          <ContentPreview
            title={draftTitle}
            body={draftBody}
            tags={tagsOf(doc)}
            platforms={previewPlatforms}
            images={selectedMedia.filter((m) => /\.(png|jpe?g|webp|gif)$/i.test(m)).map(mediaUrl)}
            author={persona || undefined}
          />
        </div>

        <ContentSkillDrawer
          open={skillDrawerOpen}
          onClose={() => setSkillDrawerOpen(false)}
          mode="content"
          initialStage={skillDrawerStage}
          context={{
            contentId: doc.id,
            title: draftTitle,
            body: draftBody,
            tags: doc.tags,
            platform: doc.platforms?.[0] || 'xiaohongshu',
            platformLabel: platformLabel(doc.platforms?.[0] || 'xiaohongshu'),
            persona,
          }}
          skillRuns={(doc.skillRuns ?? []) as ContentSkillRunRecord[]}
          onRunRecorded={(_run, updatedDoc) => {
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
            setDraftBody(markdown);
            setDirty(true);
            setNotice(`已将「${run.displayName || run.skill}」结果写回正文`);
          }}
          onSaveAsVersion={async (markdown, run) => {
            const fresh = await createContent();
            const saved = await saveContent({
              ...fresh,
              title: `${draftTitle || doc.title || '未命名内容'}（${run.displayName || run.skill}）`,
              body: markdown,
              tags: doc.tags,
              platforms: doc.platforms?.length ? doc.platforms : ['xiaohongshu'],
            });
            setNotice(`已另存为新版本「${saved.title}」`);
            void load();
          }}
        />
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
                if (id && id !== doc.id) void open(id);
              }}
            />
          </Drawer>
        )}
      </div>
    );
  }

  /* ---------- 列表 ---------- */
  return (
    <div className={`${styles.page} page-canvas`}>
      {error && <div role="alert" className={styles.error}>{error}</div>}

      <header className={styles.head}>
        <div>
          <h1 className={styles.heading}>内容</h1>
          <p className={styles.subheading}>
            {rows.length} 篇稿件 · {totalVariants || rows.length} 个平台稿 · 草稿、待发布与已发布都在这里
          </p>
        </div>
        <div className={styles.headActions}>
          <Button variant="ghost" size="sm" icon={<IconRefresh size={15} />} onClick={() => void load()}>刷新</Button>
          <Button variant="ghost" size="sm" icon={<IconImage size={15} />}
            onClick={() => { if (leave()) setMediaOpen(true); }}>媒体库</Button>
          <Button variant="ghost" size="sm" icon={<IconFlask size={15} />}
            onClick={() => { if (leave()) setLabOpen(true); }}>作品工作台（实验）</Button>
          <Button variant="secondary" size="sm" onClick={() => void importLegacy()}>导入旧草稿</Button>
          <Button variant="ghost" size="sm" icon={<IconFolder size={15} />}
            onClick={() => { if (leave()) setFiles(SHOW_ALL_FILES); }}>全部文件</Button>
          <Button variant="primary" icon={<IconPlus size={15} />} onClick={() => void create()}>新建内容</Button>
        </div>
      </header>

      <div className={styles.toolbar}>
        <label className={styles.search}>
          <IconSearch size={15} />
          <input
            value={filters.query}
            placeholder="搜索标题或标签"
            aria-label="搜索内容"
            onChange={(e) => setFilters((f) => ({ ...f, query: e.target.value }))}
          />
        </label>
        <select className={styles.select} aria-label="按平台筛选" value={filters.platform}
          onChange={(e) => setFilters((f) => ({ ...f, platform: e.target.value }))}>
          <option value="">全部平台</option>
          {allPlatforms.map((p) => <option key={p} value={p}>{platformLabel(p)}</option>)}
        </select>
        <select className={styles.select} aria-label="按状态筛选" value={filters.status}
          onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value as ContentStatus | '' }))}>
          <option value="">全部状态</option>
          {(Object.keys(STATUS_LABEL) as ContentStatus[]).map((s) => (
            <option key={s} value={s}>{STATUS_LABEL[s]}</option>
          ))}
        </select>
        <select className={styles.select} aria-label="按标签筛选" value={filters.tag}
          onChange={(e) => setFilters((f) => ({ ...f, tag: e.target.value }))}>
          <option value="">全部标签</option>
          {allTags.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select className={styles.select} aria-label="按平台稿状态筛选" value={variantStatus}
          onChange={(e) => setVariantStatus(e.target.value)}>
          <option value="">全部平台稿</option>
          <option value="published">平台稿：已发布</option>
          <option value="ready">平台稿：待发布</option>
          <option value="draft">平台稿：草稿</option>
        </select>
        <span className={styles.count}>{visible.length} / {rows.length}</span>
        <Button variant="ghost" size="sm" onClick={() => { setTrashOpen(true); setMoreMenu(null); }}
          icon={<IconTrash size={14} />}>
          回收站{trash.length ? `（${trash.length}）` : ''}
        </Button>
      </div>

      <Card padded={false} className={styles.listCard}>
        {loading ? (
          <Skeleton variant="list" lines={5} />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<IconInbox size={22} />}
            title={rows.length ? '没有符合条件的稿件' : '还没有内容'}
            description={rows.length ? '换个关键词或筛选条件试试。' : '新建一篇稿件，或直接用 Skill 辅助起草第一篇。'}
            action={rows.length
              ? <Button variant="secondary" onClick={() => { setFilters(EMPTY_FILTERS); setVariantStatus(''); }}>重置筛选</Button>
              : (
                <div className={styles.emptyActions}>
                  <Button variant="primary" icon={<IconSparkle size={15} />} onClick={() => void create(true)}>用 Skill 起草</Button>
                  <Button variant="secondary" icon={<IconPlus size={15} />} onClick={() => void create(false)}>新建空白稿</Button>
                </div>
              )}
          />
        ) : (
          <>
            <div className={styles.listHead} aria-hidden="true">
              <span className={styles.colCover} />
              <button className={styles.colTitle} onClick={() => toggleSort('title')}>
                标题{sort.key === 'title' && <span className={styles.sortMark}>{sort.direction === 1 ? '↑' : '↓'}</span>}
              </button>
              <span className={styles.colPlatform}>平台稿</span>
              <button className={styles.colStatus} onClick={() => toggleSort('status')}>
                状态{sort.key === 'status' && <span className={styles.sortMark}>{sort.direction === 1 ? '↑' : '↓'}</span>}
              </button>
              <button className={styles.colTime} onClick={() => toggleSort('updated')}>
                更新{sort.key === 'updated' && <span className={styles.sortMark}>{sort.direction === 1 ? '↑' : '↓'}</span>}
              </button>
              <span className={styles.colActions} />
            </div>

            <ul className={styles.rows}>
              {visible.map((r) => {
                const cover = r.media[0] && /\.(png|jpe?g|webp|gif)$/i.test(r.media[0]) ? r.media[0] : null;
                const rowTags = tagsOf(r);
                const excerpt = r.body.replace(/[#*>\-\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
                return (
                  <li
                    key={r.id}
                    className={styles.row}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('[data-variant-chip]')) return;
                      void open(r.id);
                    }}
                    onKeyDown={(e) => {
                      if ((e.target as HTMLElement).closest('[data-variant-chip]')) return;
                      if (e.key === 'Enter') void open(r.id);
                    }}
                    tabIndex={0}
                    role="button"
                  >
                    <span className={styles.colCover}>
                      {cover
                        ? <img className={styles.cover} src={mediaUrl(cover)} alt="" loading="lazy" />
                        : <span className={styles.coverEmpty}><IconImage size={15} /></span>}
                    </span>

                    <span className={styles.colTitle}>
                      <span className={styles.rowTitle}>{r.title}</span>
                      <span className={styles.rowExcerpt}>
                        {excerpt || '暂无正文'}
                        {rowTags.length > 0 && (
                          <span className={styles.rowTags}>
                            {rowTags.slice(0, 3).map((t) => <span key={t} className={styles.tag}><IconTag size={11} />{t}</span>)}
                          </span>
                        )}
                      </span>
                    </span>

                    <span className={styles.colPlatform}>
                      {variantsOf(r).length ? (
                        <span className={styles.variantChips}>
                          {variantsOf(r).slice(0, 3).map((variant) => (
                            <button key={variant.specId} type="button" className={styles.variantChip}
                              data-variant-chip
                              onClick={(event) => { event.stopPropagation(); void open(r.id, variant.specId); }}
                              onKeyDown={(event) => event.stopPropagation()}
                              title={`${platformLabel(variant.platform)} · ${FORMAT_LABEL[variant.format] ?? variant.format} · ${VARIANT_STATUS_LABEL[variant.status] ?? variant.status}`}>
                              <span className={`${styles.variantDot} ${styles[`variantDot${variant.status[0].toUpperCase()}${variant.status.slice(1)}`]}`} />
                              {platformLabel(variant.platform)}
                              {variantsOf(r).filter((item) => item.platform === variant.platform).length > 1
                                && <span className={styles.variantFormat}>{FORMAT_LABEL[variant.format] ?? variant.format}</span>}
                            </button>
                          ))}
                          {variantsOf(r).length > 3 && <span className={styles.variantMore}>+{variantsOf(r).length - 3}</span>}
                        </span>
                      ) : r.platforms.length ? r.platforms.slice(0, 2).map(platformLabel).join('、') : '—'}
                    </span>

                    <span className={styles.colStatus}>
                      <Badge tone={STATUS_TONE[statusOf(r.status)]} dot>{STATUS_LABEL[statusOf(r.status)]}</Badge>
                      {variantsOf(r).length > 0 && (
                        <span className={styles.variantSummary}>{publishedCount(r)}/{variantsOf(r).length} 已发</span>
                      )}
                    </span>

                    <span className={styles.colTime}>{formatWhen(r.updated)}</span>

                    <span className={styles.colActions} onClick={(e) => e.stopPropagation()}>
                      <Button variant="ghost" size="sm" iconOnly aria-label="查看文件夹" title="文件夹"
                        onClick={() => setFiles(r.id)} icon={<IconFolder size={15} />} />
                      <Button variant="ghost" size="sm" iconOnly aria-label="编辑" title="编辑"
                        onClick={() => void open(r.id)} icon={<IconEdit size={15} />} />
                      <span className={styles.moreWrap}>
                        <Button variant="ghost" size="sm" iconOnly aria-label="更多操作" title="更多"
                          onClick={() => setMoreMenu((prev) => (prev === r.id ? null : r.id))}
                          icon={<span className={styles.moreDots}>···</span>} />
                        {moreMenu === r.id && (
                          <div className={styles.moreMenu} role="menu">
                            <button type="button" role="menuitem" onClick={() => askArchive(r)}>
                              移入回收站
                            </button>
                          </div>
                        )}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>

      {archiving && (
        <div className={styles.mask} onClick={() => { if (!archivingBusy) setArchiving(null); }}>
          <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
            <h3 className={styles.dialogTitle}>移入回收站</h3>
            <p className={styles.dialogLead}>《{archiving.title || archiving.id}》</p>
            <div className={styles.dialogBody}>
              <div>
                <b>这篇包含</b>
                <ul>
                  <li>{(archiving.variants ?? []).length} 个平台稿</li>
                  <li>{(archiving.media ?? []).length} 个素材</li>
                  <li>{(archiving.publications ?? []).length} 条发布记录</li>
                </ul>
              </div>
              <div>
                <b>会被一并处理</b>
                <ul>
                  <li>取消所有未到点的排期（到点不会再自动发）</li>
                  <li>从内容日历移除未发布的条目</li>
                </ul>
              </div>
              <div>
                <b>不会被删除</b>
                <ul>
                  <li>已经发到平台上的帖子（需要你到平台后台自行处理）</li>
                </ul>
              </div>
            </div>
            <div className={styles.dialogActions}>
              <Button variant="ghost" size="sm" disabled={archivingBusy}
                onClick={() => setArchiving(null)}>取消</Button>
              <Button variant="primary" size="sm" disabled={archivingBusy}
                onClick={() => void confirmArchive()}>
                {archivingBusy ? '处理中…' : '移入回收站'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
