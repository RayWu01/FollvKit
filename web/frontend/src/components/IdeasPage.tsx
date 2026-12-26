import { AiMark } from './AiMark';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import styles from './IdeasPage.module.css';
/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留。 */
const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');
import {
  fetchIdeas, createIdea, updateIdea, deleteIdea,
  createSchedule, updateSchedule, deleteSchedule, fetchSchedule,
} from '../lib/api';
import type { Idea, IdeaStatus } from '../lib/api';
import { assignPlanningIdeas, fetchPlanningSeries } from '../lib/planning';
import type { PlanningScope, PlanningSeries } from '../lib/planning';
import {
  IconIdea, IconTrash, IconSearch, IconPlus, IconCheck, IconX,
  IconAlert, IconCalendar,
} from './icons';
import Drawer from './ui/Drawer';
import { isTopOverlay, nextOverlayId, popOverlay, pushOverlay } from '../lib/overlayStack';
import type { TopicDraftContext } from '../lib/topicToContent';
import Button from './ui/Button';

interface IdeasPageProps {
  onUseTopic: (title: string, context?: TopicDraftContext) => void;
  scope: PlanningScope;
  scopeControl?: ReactNode;
  refreshOverview: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

/** 五列看板。列顺序就是流程顺序；拖动 = 推进。 */
const COLUMNS: { key: IdeaStatus; label: string; hint: string; color: string }[] = [
  { key: 'pending', label: '灵感池', hint: '刚收进来，还没判断', color: 'var(--layer-discover)' },
  { key: 'shortlisted', label: '已定题', hint: '决定要做，还没开工', color: 'var(--layer-plan)' },
  { key: 'doing', label: '在做', hint: '开写了', color: 'var(--layer-attribute)' },
  { key: 'used', label: '已用', hint: '已经变成内容', color: 'var(--layer-publish)' },
  { key: 'parked', label: '搁置', hint: '明确不做，留档备查', color: 'var(--text-tertiary)' },
];
const STATUS_OF = new Map(COLUMNS.map((c) => [c.key, c]));
const PLATFORMS = ['小红书', '抖音', 'B站', '微信视频号', '快手', '公众号', '微博', '知乎', '今日头条'];

/** 来源 → 徽章色。热点类平台统一暖色，拆解是紫色，手动/灵感是中性灰。 */
function sourceTone(source: string): string {
  if (!source) return styles.srcNone;
  if (source.includes('拆解')) return styles.srcBreakdown;
  if (source.includes('灵感') || source === '手动') return styles.srcManual;
  return styles.srcTrend;
}

const pad = (n: number) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const mdLabel = (date: string) => {
  const [, m, d] = date.split('-');
  return `${Number(m)}/${Number(d)}`;
};

const nowSec = () => Math.floor(Date.now() / 1000);
const dayOf = (sec: number) => Math.floor((nowSec() - sec) / 86400);

/** 停滞天数：只对没推进的列有意义（已用/搁置不算）。 */
const staleDays = (it: Idea) => dayOf(it.updated || it.created || nowSec());

/** 仅允许合法的 http(s) 绝对链接且不含凭据，原样返回以保留编码与参数。 */
function safeSourceUrl(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\\')) return '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 32 || /\s/.test(value[i])) return '';
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname || parsed.port === '0' || parsed.username || parsed.password) return '';
    return value;
  } catch {
    return '';
  }
}

/** 两卡之间取中点，作为插入位置；位置用浮点，插中间不用重排其他人。 */
function positionBetween(prev?: Idea, next?: Idea): number {
  if (!prev && !next) return 0;
  if (!prev) return (next as Idea).position - 1;
  if (!next) return prev.position + 1;
  return (prev.position + next.position) / 2;
}

interface Toast {
  id: number;
  text: string;
  error?: boolean;
  undo?: () => void | Promise<void>;
}

interface ScheduleDraft {
  idea: Idea;
  date: string;
  time: string;
  platform: string;
}

const EMPTY_FORM = { title: '', note: '', source: '', source_url: '', series_id: '' };
const FREE_SERIES = '__free__';

export default function IdeasPage({ onUseTopic, scope, scopeControl, refreshOverview, onDirtyChange }: IdeasPageProps) {
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overColumn, setOverColumn] = useState<IdeaStatus | null>(null);
  const [dropBefore, setDropBefore] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailDraft, setDetailDraft] = useState({ title: '', note: '', source: '', source_url: '' });
  const [detailError, setDetailError] = useState<{ field?: string; text: string } | null>(null);
  const [creating, setCreating] = useState<IdeaStatus | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const formKey = useRef('');
  const [sched, setSched] = useState<ScheduleDraft | null>(null);
  const [schedError, setSchedError] = useState('');
  const [toast, setToast] = useState<Toast | null>(null);
  // 栏目筛选与批量归类：只列出当前范围可见的栏目。
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [seriesList, setSeriesList] = useState<PlanningSeries[]>([]);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [assignTarget, setAssignTarget] = useState<string>('');
  const [assignBusy, setAssignBusy] = useState(false);
  const lastDragEnd = useRef(0);
  const toastTimer = useRef<number | null>(null);
  const loadSeq = useRef(0);

  const load = useCallback(() => {
    const sequence = ++loadSeq.current;
    setLoading(true);
    fetchIdeas(scope)
      .then((items) => {
        if (sequence !== loadSeq.current) return;   // 旧范围的响应直接丢弃
        setIdeas(items);
        setLoadError('');
      })
      .catch((e: unknown) => {
        if (sequence !== loadSeq.current) return;
        setLoadError(e instanceof Error ? e.message : '读取选题失败');
      })
      .finally(() => { if (sequence === loadSeq.current) setLoading(false); });
  }, [scope]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    let alive = true;
    fetchPlanningSeries(scope, '', 'all')
      .then((data) => { if (alive) setSeriesList(data.items); })
      .catch(() => { if (alive) setSeriesList([]); });
    setSeriesFilter('all');
    setSelectedIds([]);
    setSelectMode(false);
    return () => { alive = false; };
  }, [scope]);
  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);

  const showToast = useCallback((text: string, opts: { error?: boolean; undo?: Toast['undo'] } = {}) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    const id = Date.now();
    setToast({ id, text, ...opts });
    toastTimer.current = window.setTimeout(() => setToast((t) => (t?.id === id ? null : t)), opts.undo ? 8000 : 2600);
  }, []);

  const detail = useMemo(() => ideas.find((i) => i.id === detailId) ?? null, [ideas, detailId]);

  const sources = useMemo(() => {
    const seen = new Set<string>();
    for (const it of ideas) if (it.source.trim()) seen.add(it.source.trim());
    return [...seen].slice(0, 8);
  }, [ideas]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ideas.filter((it) => {
      if (sourceFilter !== 'all' && it.source.trim() !== sourceFilter) return false;
      if (seriesFilter !== 'all') {
        if (seriesFilter === FREE_SERIES && (it.series_id ?? '') !== '') return false;
        if (seriesFilter !== FREE_SERIES && (it.series_id ?? '') !== seriesFilter) return false;
      }
      if (!q) return true;
      return [it.title, it.note, it.source].some((v) => String(v ?? '').toLowerCase().includes(q));
    });
  }, [ideas, query, sourceFilter, seriesFilter]);

  const seriesById = useMemo(() => {
    const map = new Map<string, PlanningSeries>();
    for (const item of seriesList) map.set(item.id, item);
    return map;
  }, [seriesList]);
  const canCreateHere = scope.kind !== 'all';
  const selectedProjectId = scope.kind === 'account'
    ? (seriesList[0]?.project_id ?? '')
    : (scope.kind === 'project' ? (scope.id ?? '') : '');

  const toggleSelected = (id: string) => setSelectedIds((prev) =>
    prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);

  const handleBulkAssign = async () => {
    if (assignBusy || selectedIds.length === 0) return;
    const target = assignTarget || null;
    const targetSeries = target ? seriesById.get(target) : null;
    const projectId = targetSeries?.project_id
      || ideas.find((it) => selectedIds.includes(it.id))?.project_id
      || selectedProjectId;
    if (!projectId) { showToast('这条选题还没有项目，请先在栏目里关联', { error: true }); return; }
    setAssignBusy(true);
    try {
      const result = await assignPlanningIdeas({
        idea_ids: selectedIds,
        project_id: projectId,
        series_id: target,
        expected_revisions: Object.fromEntries(
          ideas.filter((it) => selectedIds.includes(it.id)).map((it) => [it.id, it.revision ?? 1]),
        ),
      });
      const where = targetSeries ? `「${targetSeries.name}」` : '项目自由题';
      showToast(`已移动 ${result.changed} 条到${where}`);
      setSelectedIds([]);
      setSelectMode(false);
      load();
      refreshOverview();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '批量移动失败，整批未写入', { error: true });
    } finally {
      setAssignBusy(false);
    }
  };

  const byColumn = useMemo(() => {
    const g: Record<string, Idea[]> = { pending: [], shortlisted: [], doing: [], used: [], parked: [] };
    for (const it of filtered) (g[it.status] || g.pending).push(it);
    for (const key of Object.keys(g)) g[key].sort((a, b) => a.position - b.position);
    return g;
  }, [filtered]);

  const pendingCount = useMemo(
    () => ideas.filter((i) => i.status === 'pending' || i.status === 'shortlisted').length, [ideas]);

  /** 乐观移动：先改本地，再落库；失败原样退回去。 */
  const moveTo = useCallback(async (id: string, status: IdeaStatus, position: number) => {
    const before = ideas;
    const target = before.find((i) => i.id === id);
    if (!target || (target.status === status && target.position === position)) return;
    setIdeas((prev) => prev.map((it) => (it.id === id ? { ...it, status, position, updated: nowSec() } : it)));
    try {
      await updateIdea(id, { status, position });
      showToast(`已移到「${STATUS_OF.get(status)?.label ?? status}」`, {
        undo: async () => {
          setIdeas(before);
          try {
            await updateIdea(id, { status: target.status, position: target.position });
          } catch {
            showToast('撤销失败，请手动移回去', { error: true });
            load();
          }
        },
      });
    } catch (e) {
      setIdeas(before);
      showToast(e instanceof Error ? e.message : '移动失败，已还原', { error: true });
    }
  }, [ideas, load, showToast]);

  const onDropColumn = (status: IdeaStatus) => (e: DragEvent) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('application/x-follvkit-idea') || e.dataTransfer.getData('text/plain') || draggingId;
    setOverColumn(null);
    setDropBefore(null);
    setDraggingId(null);
    if (!id) return;
    const column = byColumn[status] ?? [];
    void moveTo(id, status, positionBetween(column[column.length - 1]));
  };

  const onDropBefore = (status: IdeaStatus, beforeId: string) => (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const id = e.dataTransfer.getData('application/x-follvkit-idea') || draggingId;
    setOverColumn(null);
    setDropBefore(null);
    setDraggingId(null);
    if (!id || id === beforeId) return;
    const column = (byColumn[status] ?? []).filter((it) => it.id !== id);
    const index = column.findIndex((it) => it.id === beforeId);
    if (index < 0) { void moveTo(id, status, positionBetween(column[column.length - 1])); return; }
    void moveTo(id, status, positionBetween(column[index - 1], column[index]));
  };

  const openDetail = (it: Idea) => {
    setDetailId(it.id);
    setDetailDraft({
      title: it.title ?? '',
      note: it.note ?? '',
      source: it.source ?? '',
      source_url: it.source_url ?? '',
    });
    setDetailError(null);
  };

  const closeDetail = () => {
    setDetailId(null);
    setDetailError(null);
  };

  const remove = async (it: Idea) => {
    const before = ideas;
    setIdeas((prev) => prev.filter((x) => x.id !== it.id));
    closeDetail();
    try {
      await deleteIdea(it.id);
      showToast('已删除', {
        undo: async () => {
          setIdeas(before);
          try {
            await createIdea({
              title: it.title, note: it.note, source: it.source, source_url: it.source_url,
              status: it.status, position: it.position,
            });
          } catch {
            showToast('撤销失败，请重建这条选题', { error: true });
          }
          load();
        },
      });
    } catch (e) {
      setIdeas(before);
      showToast(e instanceof Error ? e.message : '删除失败', { error: true });
    }
  };

  const saveDetail = async (patch: Partial<typeof EMPTY_FORM> & { status?: IdeaStatus; position?: number }) => {
    if (!detail) return;
    const before = detail;
    setSaving(true);
    setDetailError(null);
    const isStatusMove = patch.status !== undefined && patch.source_url === undefined;
    if (isStatusMove) {
      setIdeas((prev) => prev.map((it) => (it.id === detail.id ? { ...it, ...patch, updated: nowSec() } : it)));
    }
    try {
      const updated = await updateIdea(detail.id, patch);
      const nextItem: Idea = updated && typeof updated === 'object'
        ? { ...before, ...patch, ...updated }
        : { ...before, ...patch, updated: nowSec() };
      setIdeas((prev) => prev.map((it) => {
        if (it.id !== before.id) return it;
        return updated && typeof updated === 'object'
          ? { ...it, ...patch, ...updated }
          : { ...it, ...patch, updated: nowSec() };
      }));
      setDetailDraft((prev) => ({
        title: patch.title !== undefined ? (nextItem.title ?? '') : prev.title,
        note: patch.note !== undefined ? (nextItem.note ?? '') : prev.note,
        source: patch.source !== undefined ? (nextItem.source ?? '') : prev.source,
        source_url: patch.source_url !== undefined ? (nextItem.source_url ?? '') : prev.source_url,
      }));
      showToast('已保存');
    } catch (e) {
      const message = e instanceof Error ? e.message : '保存失败';
      const field = patch.source_url !== undefined
        ? 'source_url'
        : patch.title !== undefined
          ? 'title'
          : patch.note !== undefined
            ? 'note'
            : patch.source !== undefined
              ? 'source'
              : undefined;
      if (isStatusMove) {
        setIdeas((prev) => prev.map((it) => (it.id === before.id
          ? { ...it, status: before.status, position: before.position }
          : it)));
      }
      setDetailError({ field, text: message });
      showToast(message, { error: true });
    } finally {
      setSaving(false);
    }
  };

  const submitNew = async () => {
    if (!form.title.trim() || !creating || saving) return;
    if (!canCreateHere) { setFormError('全部视图新建选题前，请先在左侧选择项目或账号'); return; }
    setSaving(true);
    setFormError('');
    try {
      const res = await createIdea({
        title: form.title.trim(), note: form.note, source: form.source,
        source_url: form.source_url, status: creating,
        series_id: form.series_id || '',
        scope: scope.kind, scope_id: scope.id,
        idempotency_key: formKey.current,
      });
      if (res.duplicate) showToast('这条链接已经在库里了，没有重复添加');
      else showToast(`已加入「${STATUS_OF.get(creating)?.label}」`);
      setCreating(null);
      onDirtyChange(false);
      setForm(EMPTY_FORM);
      load();
      refreshOverview();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const openCreate = (status: IdeaStatus) => {
    const preset = seriesFilter !== 'all' && seriesFilter !== FREE_SERIES ? seriesFilter : '';
    setForm({ ...EMPTY_FORM, series_id: preset });
    setFormError('');
    formKey.current = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setCreating(status);
    onDirtyChange(true);
  };

  const closeCreate = () => { setCreating(null); onDirtyChange(false); };

  // 自建弹窗（新建选题 / 排期）也要支持 Esc 关闭，并按浮层栈只关最上层；
  // 关闭后把焦点还给触发按钮。这里不抢焦点，输入法组合过程不受影响。
  const ideaModalVisible = !!creating || !!sched;
  const ideaModalState = useRef({ creating, sched, closeCreate, onDirtyChange });
  ideaModalState.current = { creating, sched, closeCreate, onDirtyChange };
  const ideaOverlayId = useRef(nextOverlayId());
  const ideaReturnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!ideaModalVisible) return;
    const id = ideaOverlayId.current;
    pushOverlay(id);
    ideaReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !isTopOverlay(id)) return;
      event.preventDefault();
      const state = ideaModalState.current;
      if (state.creating) state.closeCreate();
      else if (state.sched) { setSched(null); state.onDirtyChange(false); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      popOverlay(id);
      document.removeEventListener('keydown', onKey);
      const back = ideaReturnFocus.current;
      ideaReturnFocus.current = null;
      if (back?.isConnected) back.focus();
    };
  }, [ideaModalVisible]);

  /** 打开排期弹窗：已排过的用原日期，没排过的默认今天。 */
  const openSchedule = (it: Idea) => {
    setSchedError('');
    setSched({ idea: it, date: it.scheduled || todayStr(), time: '', platform: '' });
    onDirtyChange(true);
  };

  const saveSchedule = async () => {
    if (!sched) return;
    const { idea, date, time, platform } = sched;
    if (!date) { setSchedError('先选一个日期'); return; }
    setSaving(true);
    setSchedError('');
    try {
      const existing = idea.schedule_id
        ? (await fetchSchedule()).find((s) => s.id === idea.schedule_id)
        : undefined;
      const payload = {
        title: idea.title,
        date,
        time,
        platform,
        status: existing?.status ?? 'idea',
        note: idea.note,
        kind: 'content' as const,
        source: 'manual' as const,
      };
      let scheduleId = idea.schedule_id;
      if (existing) {
        await updateSchedule(existing.id, { ...existing, ...payload });
        scheduleId = existing.id;
      } else {
        const created = await createSchedule(payload);
        scheduleId = created.id;
      }
      await updateIdea(idea.id, { scheduled: date, schedule_id: scheduleId });
      setIdeas((prev) => prev.map((it) => (it.id === idea.id
        ? { ...it, scheduled: date, schedule_id: scheduleId, updated: nowSec() }
        : it)));
      setSched(null);
      onDirtyChange(false);
      showToast(`已排到 ${mdLabel(date)}`, {
        undo: async () => {
          try {
            if (scheduleId) await deleteSchedule(scheduleId);
            await updateIdea(idea.id, { scheduled: '', schedule_id: '' });
          } catch { /* 撤销失败就下次再改 */ }
          load();
        },
      });
    } catch (e) {
      setSchedError(e instanceof Error ? e.message : '排期失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  const clearSchedule = async () => {
    if (!sched) return;
    const { idea } = sched;
    setSaving(true);
    try {
      if (idea.schedule_id) await deleteSchedule(idea.schedule_id);
      await updateIdea(idea.id, { scheduled: '', schedule_id: '' });
      setIdeas((prev) => prev.map((it) => (it.id === idea.id
        ? { ...it, scheduled: '', schedule_id: '', updated: nowSec() } : it)));
      setSched(null);
      onDirtyChange(false);
      showToast('已取消排期');
    } catch (e) {
      setSchedError(e instanceof Error ? e.message : '取消失败');
    } finally {
      setSaving(false);
    }
  };

  const empty = !loading && ideas.length === 0;

  return (
    <div className={cx('page-scroll page-canvas idea-page')}>
      <div className={cx('idea-shell')}>
        <header className={cx('idea-head')}>
          <div className={cx('idea-head-main')}>
            <h1 className={cx('page-title')}>
              <IconIdea size={21} /> 选题库
            </h1>
            <p className={cx('idea-subtitle')}>
              拖到哪一列，就是推进到哪一步 · 共 {ideas.length} 条，{pendingCount} 条待判断
            </p>
          </div>
          <div className={cx('idea-head-actions')}>
            <button className={cx('btn btn-sm btn-primary')} onClick={() => openCreate('pending')}>
              <IconPlus size={13} /> 新建选题
            </button>
          </div>
        </header>

        <div className={cx('idea-toolbar')}>
          {scopeControl}
          <label className={cx('idea-search')}>
            <IconSearch size={15} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题、备注、来源"
              aria-label="搜索选题"
            />
            {query && (
              <button type="button" className={cx('idea-clear')} onClick={() => setQuery('')} aria-label="清空搜索">
                <IconX size={12} />
              </button>
            )}
          </label>
          <select
            className={cx('idea-series-filter')}
            value={seriesFilter}
            onChange={(e) => setSeriesFilter(e.target.value)}
            aria-label="按栏目筛选"
          >
            <option value="all">全部栏目</option>
            <option value={FREE_SERIES}>未归类</option>
            {seriesList.map((series) => (
              <option key={series.id} value={series.id}>{series.name}</option>
            ))}
          </select>
          <button
            type="button"
            className={cx('chip', selectMode && 'active')}
            onClick={() => {
              setSelectMode((v) => !v);
              setSelectedIds([]);
            }}
          >
            {selectMode ? '退出批量' : '批量归类'}
          </button>
          {sources.length > 0 && (
            <div className={cx('idea-filters')}>
              <button className={cx('chip', sourceFilter === 'all' && 'active')} onClick={() => setSourceFilter('all')}>全部来源</button>
              {sources.map((s) => (
                <button key={s} className={cx('chip', sourceFilter === s && 'active')} onClick={() => setSourceFilter(s)}>{s}</button>
              ))}
            </div>
          )}
        </div>

        <p className={cx('idea-note')}>
          拖到哪一列就是推进到哪一步；「做内容」直接带入上下文新建内容稿件，「排期」可指定日期、时间与平台。
        </p>

        {selectMode && (
          <div className={cx('idea-bulk')} role="region" aria-label="批量归类">
            <span className={cx('idea-bulk-count')}>已选 {selectedIds.length} 条</span>
            <select
              className={cx('idea-bulk-target')}
              value={assignTarget}
              onChange={(e) => setAssignTarget(e.target.value)}
              aria-label="移动到栏目"
            >
              <option value="">移到项目自由题（未归类）</option>
              {seriesList.map((series) => (
                <option key={series.id} value={series.id}>{series.name}</option>
              ))}
            </select>
            <button
              type="button"
              className={cx('btn btn-sm btn-primary')}
              disabled={selectedIds.length === 0 || assignBusy}
              onClick={() => void handleBulkAssign()}
            >
              {assignBusy ? '移动中…' : '移动选中'}
            </button>
            <button type="button" className={cx('btn btn-sm')}
              onClick={() => { setSelectMode(false); setSelectedIds([]); }}>取消</button>
          </div>
        )}

        {loadError && <div className={cx('notice-error')} role="alert">{loadError}</div>}

        {loading ? (
          <div className={cx('loading')}><div className={cx('spinner')} />正在读取选题…</div>
        ) : empty ? (
          <div className={cx('idea-empty')}>
            <IconIdea size={24} />
            <h3>还没有选题</h3>
            <p>点右上角「新建选题」，或去热点雷达收藏一条。</p>
          </div>
        ) : (
          <div className={cx('idea-board')}>
            {COLUMNS.map((col) => {
              const items = byColumn[col.key] ?? [];
              const staleCount = items.filter((it) => (col.key === 'pending' || col.key === 'shortlisted')
                && staleDays(it) >= 14).length;
              return (
                <section
                  key={col.key}
                  className={cx('idea-col', overColumn === col.key && 'isOver', items.length === 0 && 'isEmpty')}
                  aria-label={col.label}
                  title={col.hint}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    setOverColumn(col.key);
                    setDropBefore(null);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOverColumn(null);
                  }}
                  onDrop={onDropColumn(col.key)}
                >
                  <header className={cx('idea-col-head')}>
                    <span className={cx('idea-dot')} style={{ background: col.color }} />
                    <h3>{col.label}</h3>
                    <span className={cx('idea-col-count')}>{items.length}</span>
                    {staleCount > 0 && <span className={cx('idea-stale-count')} title="超过 14 天没动">{staleCount} 停滞</span>}
                    <button
                      type="button"
                      className={cx('idea-col-add')}
                      title={`在「${col.label}」新建一条`}
                      aria-label={`在${col.label}新建一条`}
                      onClick={() => openCreate(col.key)}
                    >
                      <IconPlus size={12} />
                    </button>
                  </header>

                  <div className={cx('idea-col-list')}>
                    {items.length === 0 && (
                      <div className={cx('idea-col-empty')}>
                        {draggingId ? '松手放到这里' : '暂无'}
                      </div>
                    )}
                    {items.map((it) => {
                      const days = staleDays(it);
                      const stale = (it.status === 'pending' || it.status === 'shortlisted') && days >= 14;
                      const hot = stale && days >= 30;
                      const overdue = it.scheduled && it.scheduled < todayStr() && it.status !== 'used';
                      const safeUrl = safeSourceUrl(it.source_url);
                      return (
                        <article
                          key={it.id}
                          className={cx('idea-card', draggingId === it.id && 'isDragging', dropBefore === it.id && 'isDropBefore', stale && 'isStale', selectedIds.includes(it.id) && 'isSelected')}
                          draggable={!selectMode}
                          onDragStart={(e) => {
                            if (selectMode) return;
                            setDraggingId(it.id);
                            e.dataTransfer.setData('application/x-follvkit-idea', it.id);
                            e.dataTransfer.setData('text/plain', it.id);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragEnd={() => {
                            lastDragEnd.current = Date.now();
                            setDraggingId(null); setOverColumn(null); setDropBefore(null);
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setOverColumn(it.status);
                            setDropBefore(it.id);
                          }}
                          onDrop={onDropBefore(it.status, it.id)}
                        >
                          <div
                            className={cx('idea-card-body')}
                            role="button"
                            tabIndex={0}
                            aria-label={`${it.title || '未命名选题'}，${STATUS_OF.get(it.status)?.label ?? ''}${selectMode ? '，选择' : '，打开详情'}`}
                            onClick={() => {
                              if (selectMode) { toggleSelected(it.id); return; }
                              if (Date.now() - lastDragEnd.current > 150) openDetail(it);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                if (selectMode) toggleSelected(it.id);
                                else openDetail(it);
                              }
                            }}
                          >
                            <div className={cx('idea-card-title-row')}>
                              {selectMode && (
                                <input
                                  type="checkbox"
                                  className={cx('idea-select')}
                                  checked={selectedIds.includes(it.id)}
                                  onChange={() => toggleSelected(it.id)}
                                  onClick={(e) => e.stopPropagation()}
                                  aria-label={`选择 ${it.title || '未命名选题'}`}
                                />
                              )}
                              <div className={cx('idea-card-title')}>{it.title || '未命名选题'}</div>
                            </div>
                            {it.note && <p className={cx('idea-card-note')}>{it.note}</p>}
                          </div>

                          <div className={cx('idea-card-meta')}>
                            {it.series_id && seriesById.get(it.series_id) && (
                              <span className={cx('idea-series-tag')} title="所属栏目">
                                {seriesById.get(it.series_id)?.name}
                                {seriesById.get(it.series_id)?.shared ? ' · 共享' : ''}
                              </span>
                            )}
                            {it.source && <span className={cx('idea-src', sourceTone(it.source))}>{it.source}</span>}
                            {(it.status === 'pending' || it.status === 'shortlisted') && days >= 1 && (
                              <span className={cx('idea-age', hot ? 'hot' : stale ? 'warn' : '')}>放了 {days} 天</span>
                            )}
                            {it.scheduled && (
                              <span className={cx('idea-sched', overdue && 'isOverdue')} title={overdue ? '排期已过，还没标成已用' : '已排期'}>
                                <IconCalendar size={11} /> {mdLabel(it.scheduled)}
                              </span>
                            )}
                            {safeUrl && (
                              <a
                                className={cx('idea-link')}
                                href={safeUrl}
                                target="_blank"
                                rel="noreferrer noopener"
                                onClick={(e) => e.stopPropagation()}
                                title="打开原文"
                              >
                                原文
                              </a>
                            )}
                          </div>

                          <div className={cx('idea-card-actions')}>
                            <button
                              type="button"
                              className={cx('idea-act')}
                              title="带入选题上下文新建内容稿件"
                              onClick={() => {
                                const series = it.series_id ? seriesById.get(it.series_id) : undefined;
                                onUseTopic(it.title, {
                                  source: it.source || '选题库',
                                  sourceUrl: it.source_url,
                                  note: it.note,
                                  ideaId: it.id,
                                  projectId: it.project_id,
                                  seriesName: series?.name,
                                  platform: series?.accounts?.[0]?.platform,
                                  scopeLabel: scope.kind !== 'all' ? scope.label : undefined,
                                });
                              }}
                            >
                              <AiMark /> 做内容
                            </button>
                            <button
                              type="button"
                              className={cx('idea-act')}
                              title={it.scheduled ? '改排期' : '排到日历'}
                              onClick={() => openSchedule(it)}
                            >
                              <IconCalendar size={12} /> {it.scheduled ? '改排期' : '排期'}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>

      {detail && (
        <Drawer
          open
          onClose={closeDetail}
          title={detail.title || '未命名选题'}
          description={`${STATUS_OF.get(detail.status)?.label ?? detail.status} · 放了 ${staleDays(detail)} 天 · 创建于 ${new Date((detail.created || 0) * 1000).toLocaleDateString()}`}
          width={520}
          headerActions={(
            <Button variant="secondary" size="sm" icon={<AiMark />}
              onClick={() => {
                const series = detail.series_id ? seriesById.get(detail.series_id) : undefined;
                onUseTopic(detailDraft.title || detail.title, {
                  source: detailDraft.source || detail.source || '选题库',
                  sourceUrl: detailDraft.source_url || detail.source_url,
                  note: detailDraft.note || detail.note,
                  ideaId: detail.id,
                  projectId: detail.project_id,
                  seriesName: series?.name,
                  platform: series?.accounts?.[0]?.platform,
                  scopeLabel: scope.kind !== 'all' ? scope.label : undefined,
                });
                closeDetail();
              }}>
              做内容
            </Button>
          )}
          footer={(
            <div className={cx('idea-drawer-foot')}>
              <Button variant="danger" size="sm" icon={<IconTrash size={14} />} onClick={() => remove(detail)}>删除</Button>
              <span style={{ flex: 1 }} />
              <Button variant="secondary" size="sm" onClick={closeDetail}>关闭</Button>
            </div>
          )}
        >
          <div className={cx('idea-field')}>
            <label htmlFor="idea-detail-title">标题</label>
            <input
              id="idea-detail-title"
              className={cx('field')}
              value={detailDraft.title}
              onChange={(e) => {
                setDetailDraft((d) => ({ ...d, title: e.target.value }));
                if (detailError) setDetailError(null);
              }}
              onBlur={(e) => {
                const next = e?.target?.value ?? detailDraft.title;
                if (next !== detailDraft.title) setDetailDraft((d) => ({ ...d, title: next }));
                if (next !== (detail.title ?? '')) void saveDetail({ title: next });
              }}
            />
          </div>
          <div className={cx('idea-field')}>
            <label htmlFor="idea-detail-note">备注 / 角度</label>
            <textarea
              id="idea-detail-note"
              className={cx('field')}
              style={{ minHeight: 110 }}
              value={detailDraft.note}
              onChange={(e) => {
                setDetailDraft((d) => ({ ...d, note: e.target.value }));
                if (detailError) setDetailError(null);
              }}
              onBlur={(e) => {
                const next = e?.target?.value ?? detailDraft.note;
                if (next !== detailDraft.note) setDetailDraft((d) => ({ ...d, note: next }));
                if (next !== (detail.note ?? '')) void saveDetail({ note: next });
              }}
            />
          </div>
          <div className={cx('idea-field')}>
            <label htmlFor="idea-detail-source">来源</label>
            <input
              id="idea-detail-source"
              className={cx('field')}
              value={detailDraft.source}
              placeholder="如：微博热搜 / 爆款拆解 / 灵感"
              onChange={(e) => {
                setDetailDraft((d) => ({ ...d, source: e.target.value }));
                if (detailError) setDetailError(null);
              }}
              onBlur={(e) => {
                const next = e?.target?.value ?? detailDraft.source;
                if (next !== detailDraft.source) setDetailDraft((d) => ({ ...d, source: next }));
                if (next !== (detail.source ?? '')) void saveDetail({ source: next });
              }}
            />
          </div>
          <div className={cx('idea-field')}>
            <label htmlFor="idea-detail-url">原始来源链接（可选）</label>
            <input
              id="idea-detail-url"
              className={cx('field')}
              type="url"
              value={detailDraft.source_url}
              placeholder="https://…"
              aria-invalid={detailError?.field === 'source_url' ? true : undefined}
              onChange={(e) => {
                setDetailDraft((d) => ({ ...d, source_url: e.target.value }));
                if (detailError) setDetailError(null);
              }}
              onBlur={(e) => {
                const next = e?.target?.value ?? detailDraft.source_url;
                if (next !== detailDraft.source_url) setDetailDraft((d) => ({ ...d, source_url: next }));
                if (next !== (detail.source_url ?? '')) void saveDetail({ source_url: next });
              }}
            />
          </div>
          {detailError && <p className={cx('notice-error')} role="alert">{detailError.text}</p>}

          <div className={cx('idea-field')}>
            <label>状态（键盘用户用它移动，效果等于拖拽）</label>
            <div className={cx('idea-status-row')}>
              {COLUMNS.map((c) => (
                <button
                  key={c.key}
                  className={cx('chip', detail.status === c.key && 'active')}
                  onClick={() => { if (detail.status !== c.key) void saveDetail({ status: c.key, position: Date.now() / 1000 }); }}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          <div className={cx('idea-field')}>
            <label>排期</label>
            <div className={cx('idea-sched-row')}>
              <span className={cx('idea-sched-text')}>
                {detail.scheduled ? `已排到 ${detail.scheduled}${detail.schedule_id ? '' : '（无日历条目）'}` : '还没排期'}
              </span>
              <Button variant="secondary" size="sm" icon={<IconCalendar size={13} />} onClick={() => openSchedule(detail)}>
                {detail.scheduled ? '改排期' : '排期'}
              </Button>
            </div>
          </div>
          {saving && <p className={cx('idea-saving')}>保存中…</p>}
        </Drawer>
      )}

      {creating && (
        <div className={cx('idea-overlay')} onClick={closeCreate}>
          <div className={cx('idea-modal')} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="新建选题">
            <div className={cx('idea-modal-head')}>
              <h3>新建选题 · {STATUS_OF.get(creating)?.label}</h3>
              <button className={cx('idea-modal-close')} onClick={closeCreate} aria-label="关闭">×</button>
            </div>
            {!canCreateHere && (
              <p className={cx('notice-error')} role="alert">
                全部视图新建选题前，请先在顶部「范围」里选择项目或账号。
              </p>
            )}
            <label className={cx('field-label')} htmlFor="idea-new-series">所属栏目</label>
            <select
              id="idea-new-series"
              className={cx('field')}
              value={form.series_id}
              onChange={(e) => setForm({ ...form, series_id: e.target.value })}
            >
              <option value="">未归类（项目自由题）</option>
              {seriesList.map((series) => (
                <option key={series.id} value={series.id}>{series.name}</option>
              ))}
            </select>
            {form.series_id && (
              <p className={cx('idea-share-hint')}>
                {seriesById.get(form.series_id)?.shared
                  ? `项目共享 · 保存后影响 ${seriesById.get(form.series_id)?.accounts.map((a) => a.display_name).join('、') || '项目全部账号'}`
                  : '仅当前账号可见'}
              </p>
            )}
            <label className={cx('field-label')}>选题 *</label>
            <input className={cx('field')} autoFocus value={form.title} placeholder="想做的内容 / 角度"
              onChange={(e) => { setForm({ ...form, title: e.target.value }); onDirtyChange(true); }} />
            <label className={cx('field-label')}>备注 / 角度</label>
            <textarea className={cx('field')} style={{ minHeight: 80 }} value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })} />
            <label className={cx('field-label')}>来源</label>
            <input className={cx('field')} value={form.source} placeholder="如：灵感 / 微博热搜"
              onChange={(e) => setForm({ ...form, source: e.target.value })} />
            <label className={cx('field-label')}>原始来源链接（可选）</label>
            <input className={cx('field')} type="url" value={form.source_url} placeholder="https://…"
              onChange={(e) => setForm({ ...form, source_url: e.target.value })} />
            {formError && <p className={cx('notice-error')} role="alert">{formError}</p>}
            <div className={cx('idea-modal-foot')}>
              <button className={cx('btn btn-sm')} onClick={closeCreate}>取消</button>
              <button className={cx('btn btn-sm btn-primary')} onClick={submitNew} disabled={!form.title.trim() || saving || !canCreateHere}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {sched && (
        <div className={cx('idea-overlay')} onClick={() => { setSched(null); onDirtyChange(false); }}>
          <div className={cx('idea-modal idea-modal-narrow')} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="排期">
            <div className={cx('idea-modal-head')}>
              <h3>排期</h3>
              <button className={cx('idea-modal-close')} onClick={() => { setSched(null); onDirtyChange(false); }} aria-label="关闭">×</button>
            </div>
            <p className={cx('idea-sched-idea')}>{sched.idea.title || '未命名选题'}</p>

            <div className={cx('idea-sched-grid')}>
              <div>
                <label className={cx('field-label')} htmlFor="idea-sched-date">日期 *</label>
                <input
                  id="idea-sched-date"
                  className={cx('field')}
                  type="date"
                  value={sched.date}
                  min="2000-01-01"
                  onChange={(e) => setSched({ ...sched, date: e.target.value })}
                />
              </div>
              <div>
                <label className={cx('field-label')} htmlFor="idea-sched-time">时间（可选）</label>
                <input
                  id="idea-sched-time"
                  className={cx('field')}
                  type="time"
                  value={sched.time}
                  onChange={(e) => setSched({ ...sched, time: e.target.value })}
                />
              </div>
            </div>

            <label className={cx('field-label')} htmlFor="idea-sched-platform">平台（可选）</label>
            <select
              id="idea-sched-platform"
              className={cx('field')}
              value={sched.platform}
              onChange={(e) => setSched({ ...sched, platform: e.target.value })}
            >
              <option value="">不指定</option>
              {PLATFORMS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>

            <div className={cx('idea-sched-quick')}>
              <button type="button" className={cx('chip')} onClick={() => setSched({ ...sched, date: todayStr() })}>今天</button>
              <button type="button" className={cx('chip')} onClick={() => {
                const d = new Date(); d.setDate(d.getDate() + 1);
                setSched({ ...sched, date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` });
              }}>明天</button>
              <button type="button" className={cx('chip')} onClick={() => {
                const d = new Date(); d.setDate(d.getDate() + 7);
                setSched({ ...sched, date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` });
              }}>下周同一天</button>
            </div>

            {schedError && <p className={cx('notice-error')} role="alert">{schedError}</p>}

            <div className={cx('idea-modal-foot')}>
              {sched.idea.scheduled && (
                <Button variant="danger" size="sm" onClick={clearSchedule} disabled={saving}>取消排期</Button>
              )}
              <span style={{ flex: 1 }} />
              <button className={cx('btn btn-sm')} onClick={() => setSched(null)}>取消</button>
              <button className={cx('btn btn-sm btn-primary')} onClick={saveSchedule} disabled={!sched.date || saving}>
                {saving ? '保存中…' : '保存排期'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={cx('idea-toast', toast.error ? 'isError' : 'isOk')} role="status">
          <span className={cx('idea-toast-icon')}>{toast.error ? <IconAlert size={14} /> : <IconCheck size={14} />}</span>
          <span>{toast.text}</span>
          {toast.undo && (
            <button
              className={cx('idea-undo')}
              onClick={() => { const undo = toast.undo; setToast(null); void undo?.(); }}
            >
              撤销
            </button>
          )}
        </div>
      )}
    </div>
  );
}
