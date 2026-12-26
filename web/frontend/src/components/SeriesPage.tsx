import { AiMark } from './AiMark';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Idea } from '../lib/api';
import { createIdea, fetchIdeas } from '../lib/api';
import {
  assignPlanningIdeas,
  copyPlanningSeries,
  createPlanningSeries,
  fetchPlanningSeries,
  fetchPlanningSeriesDetail,
  formatFrequency,
  statusLabel,
  suggestPlanning,
  updatePlanningSeries,
} from '../lib/planning';
import type {
  PlanningAccount, PlanningOverview, PlanningScope, PlanningSeries, SeriesFrequency,
  SeriesListResponse, SeriesScopeMode, SeriesStatus, SeriesVisibility, SuggestionCandidate,
} from '../lib/planning';
import {
  IconAlert, IconCalendar, IconCheck, IconChevron, IconIdea, IconLayers,
  IconPlus, IconRefresh, IconSearch, IconX,
} from './icons';
import Drawer from './ui/Drawer';
import Button from './ui/Button';
import Modal from './ui/Modal';
import styles from './SeriesPage.module.css';

const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');

const IDEA_STATUS_LABEL: Record<string, string> = {
  pending: '灵感池', shortlisted: '已定题', doing: '在做', used: '已用', parked: '搁置',
};

const newKey = () =>
  (globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(16).slice(2)}`);

const errText = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

interface ConfirmState {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}

interface SeriesPageProps {
  scope: PlanningScope;
  scopeControl?: ReactNode;
  overview: PlanningOverview | null;
  refreshOverview: () => void;
  onOpenIdeas: () => void;
  onAddAccount: () => void;
  onCreateProject: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

export default function SeriesPage({
  scope, scopeControl, overview, refreshOverview, onOpenIdeas, onAddAccount, onCreateProject, onDirtyChange,
}: SeriesPageProps) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'active' | 'paused' | 'archived' | 'all'>('active');
  const [data, setData] = useState<SeriesListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PlanningSeries | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailTab, setDetailTab] = useState<'overview' | 'reserve' | 'settings'>('overview');
  const [reserveQuery, setReserveQuery] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<PlanningSeries | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [formError, setFormError] = useState('');
  const [formBusy, setFormBusy] = useState(false);
  const formKey = useRef(newKey());
  const formInitial = useRef('');
  const formDirty = formOpen && formInitial.current !== JSON.stringify(form);

  useEffect(() => {
    onDirtyChange(formDirty);
  }, [formDirty, onDirtyChange]);

  const [copySource, setCopySource] = useState<PlanningSeries | null>(null);
  const [copyName, setCopyName] = useState('');
  const [copyError, setCopyError] = useState('');
  const [copyBusy, setCopyBusy] = useState(false);

  // 账号频率覆盖草稿：留空并保存即恢复继承。
  const [overrideDrafts, setOverrideDrafts] = useState<Record<string, { times: string; weeks: string }>>({});

  const [addIdeaOpen, setAddIdeaOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [selectedIdeas, setSelectedIdeas] = useState<string[]>([]);
  const [assignTarget, setAssignTarget] = useState<string>('__free__');
  const [assignBusy, setAssignBusy] = useState(false);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiKind, setAiKind] = useState<'series' | 'ideas'>('series');
  const [aiDirection, setAiDirection] = useState('');
  const [aiCount, setAiCount] = useState(3);
  const [aiMaterials, setAiMaterials] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiCandidates, setAiCandidates] = useState<SuggestionCandidate[]>([]);
  const [aiSelected, setAiSelected] = useState<number[]>([]);
  const [aiToken, setAiToken] = useState('');

  const [projectSeries, setProjectSeries] = useState<PlanningSeries[]>([]);
  const seq = useRef(0);
  const projectId = scope.kind === 'account'
    ? (overview?.accounts.find((a) => a.id === scope.id)?.project_id ?? '')
    : (scope.kind === 'project' ? (scope.id ?? '') : '');

  const showToast = useCallback((text: string, error = false) => {
    setToast({ text, error });
    window.setTimeout(() => setToast((current) => (current?.text === text ? null : current)), 2800);
  }, []);

  // 范围切换后旧响应必须丢弃：否则切到丙仍可能看到甲的数据。
  const load = useCallback(async () => {
    const current = ++seq.current;
    setLoading(true);
    setLoadError('');
    try {
      const result = await fetchPlanningSeries(scope, query, status);
      if (current !== seq.current) return;
      setData(result);
    } catch (e) {
      if (current !== seq.current) return;
      setLoadError(errText(e, '读取栏目失败'));
    } finally {
      if (current === seq.current) setLoading(false);
    }
  }, [scope, query, status]);

  useEffect(() => { void load(); }, [load]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    setDetailError('');
    try {
      setDetail(await fetchPlanningSeriesDetail(id, scope));
    } catch (e) {
      setDetailError(errText(e, '读取栏目详情失败'));
    } finally {
      setDetailLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    if (detailId) void loadDetail(detailId);
  }, [detailId, loadDetail]);

  // 详情里的选题变化后同步列表摘要，不需要用户手动刷新。
  const refreshAll = useCallback(async () => {
    await load();
    if (detailId) await loadDetail(detailId);
    refreshOverview();
  }, [load, loadDetail, detailId, refreshOverview]);

  const items = data?.items ?? [];
  const summary = data?.summary;
  const attention = items.filter((s) => s.status === 'active' && s.gap > 0);
  const grouped = (() => {
    if (scope.kind !== 'all') return null;
    const map = new Map<string, PlanningSeries[]>();
    for (const series of items) {
      const list = map.get(series.project_id) ?? [];
      list.push(series);
      map.set(series.project_id, list);
    }
    return map;
  })();

  const firstEmpty = !loading && !loadError && (overview?.projects.length ?? 0) === 0;
  const noSeries = !loading && !loadError && !firstEmpty && items.length === 0 && !query && status === 'active';
  const noMatch = !loading && !loadError && items.length === 0 && (!!query || status !== 'active');

  // ---------------------------------------------------------------------------
  // 新建 / 编辑
  // ---------------------------------------------------------------------------

  function emptyForm(project?: string, accountId?: string) {
    return {
      project_id: project ?? '',
      name: '',
      positioning: '',
      audience: '',
      direction: '',
      visibility: 'internal' as SeriesVisibility,
      scope_mode: (accountId ? 'selected' : 'all') as SeriesScopeMode,
      account_ids: accountId ? [accountId] : [] as string[],
      times: 1,
      weeks: 1,
      reserve_target: '' as string,
      status: 'active' as SeriesStatus,
    };
  }

  const openCreate = (presetProject?: string, accountId?: string) => {
    const project = presetProject ?? projectId;
    setEditing(null);
    setForm(emptyForm(project, accountId ?? (scope.kind === 'account' ? scope.id ?? undefined : undefined)));
    setFormError('');
    formKey.current = newKey();
    formInitial.current = JSON.stringify(emptyForm(project, accountId ?? (scope.kind === 'account' ? scope.id ?? undefined : undefined)));
    setFormOpen(true);
  };

  const openEdit = (series: PlanningSeries) => {
    setEditing(series);
    setForm({
      project_id: series.project_id,
      name: series.name,
      positioning: series.positioning,
      audience: series.audience,
      direction: series.direction,
      visibility: series.visibility,
      scope_mode: series.scope_mode,
      account_ids: series.accounts.map((a) => a.id),
      times: series.default_frequency.times,
      weeks: series.default_frequency.weeks,
      reserve_target: series.reserve_target == null ? '' : String(series.reserve_target),
      status: series.status,
    });
    setFormError('');
    formKey.current = newKey();
    formInitial.current = JSON.stringify({
      project_id: series.project_id, name: series.name, positioning: series.positioning,
      audience: series.audience, direction: series.direction, visibility: series.visibility,
      scope_mode: series.scope_mode, account_ids: series.accounts.map((a) => a.id),
      times: series.default_frequency.times, weeks: series.default_frequency.weeks,
      reserve_target: series.reserve_target == null ? '' : String(series.reserve_target),
      status: series.status,
    });
    setFormOpen(true);
  };

  const formProject = overview?.projects.find((p) => p.id === form.project_id) ?? null;

  const submitForm = async () => {
    if (formBusy) return;
    if (!form.project_id) { setFormError('请先选择目标项目'); return; }
    if (!form.name.trim()) { setFormError('栏目名称不能为空'); return; }
    if (form.scope_mode === 'selected' && form.account_ids.length === 0) {
      setFormError('指定账号的栏目至少要选一个同项目账号');
      return;
    }
    const target = Number.parseInt(form.reserve_target, 10);
    if (form.reserve_target !== '' && (Number.isNaN(target) || target < 0)) {
      setFormError('储备目标必须是非负整数，留空表示不提醒');
      return;
    }
    if (!Number.isInteger(form.times) || !Number.isInteger(form.weeks) || form.times < 1 || form.weeks < 1) {
      setFormError('更新频率必须都是正整数');
      return;
    }
    setFormBusy(true);
    setFormError('');
    const frequency: SeriesFrequency = { times: form.times, weeks: form.weeks };
    try {
      if (editing) {
        await updatePlanningSeries(editing.id, {
          name: form.name.trim(), positioning: form.positioning.trim(),
          audience: form.audience.trim(), direction: form.direction.trim(),
          visibility: form.visibility, scope_mode: form.scope_mode,
          account_ids: form.scope_mode === 'selected' ? form.account_ids : [],
          default_frequency: frequency,
          reserve_target: form.reserve_target === '' ? null : target,
          status: form.status,
          expected_revision: editing.revision,
        });
        showToast('栏目已保存');
      } else {
        await createPlanningSeries({
          project_id: form.project_id,
          name: form.name.trim(),
          positioning: form.positioning.trim(),
          audience: form.audience.trim(),
          direction: form.direction.trim(),
          visibility: form.visibility,
          scope_mode: form.scope_mode,
          account_ids: form.scope_mode === 'selected' ? form.account_ids : [],
          default_frequency: frequency,
          reserve_target: form.reserve_target === '' ? null : target,
          idempotency_key: formKey.current,
        });
        showToast('栏目已创建');
      }
      setFormOpen(false);
      await refreshAll();
    } catch (e) {
      setFormError(errText(e, '保存失败，请检查后重试'));
    } finally {
      setFormBusy(false);
    }
  };

  // ---------------------------------------------------------------------------
  // 生命周期
  // ---------------------------------------------------------------------------

  const setSeriesStatus = async (series: PlanningSeries, next: SeriesStatus) => {
    try {
      await updatePlanningSeries(series.id, { status: next, expected_revision: series.revision });
      showToast(`已${next === 'active' ? '恢复' : next === 'paused' ? '暂停' : '归档'}`);
      await refreshAll();
    } catch (e) {
      showToast(errText(e, '操作失败，请刷新后重试'), true);
    }
  };

  const openCopy = (series: PlanningSeries) => {
    setCopySource(series);
    setCopyName(`${series.name} 副本`);
    setCopyError('');
    setCopyBusy(false);
  };

  const copySeries = async () => {
    if (!copySource || copyBusy) return;
    if (!copyName.trim()) { setCopyError('请填写新栏目名称'); return; }
    setCopyBusy(true);
    setCopyError('');
    try {
      await copyPlanningSeries(copySource.id, copyName.trim());
      setCopySource(null);
      showToast('已复制栏目配置（不复制题）');
      await refreshAll();
    } catch (e) {
      setCopyError(errText(e, '复制失败'));
    } finally {
      setCopyBusy(false);
    }
  };

  // 详情加载后把已有覆盖填进草稿；没有覆盖就留空，表示继承。
  useEffect(() => {
    if (!detail) { setOverrideDrafts({}); return; }
    const drafts: Record<string, { times: string; weeks: string }> = {};
    for (const account of detail.accounts) {
      const override = detail.all_account_overrides?.find((o) => o.account_id === account.id);
      const frequency = override?.overrides?.frequency as { times?: number; weeks?: number } | undefined;
      drafts[account.id] = {
        times: frequency?.times ? String(frequency.times) : '',
        weeks: frequency?.weeks ? String(frequency.weeks) : '',
      };
    }
    setOverrideDrafts(drafts);
  }, [detail]);

  const saveOverride = async (account: PlanningAccount, clear = false) => {
    if (!detail) return;
    const draft = overrideDrafts[account.id] ?? { times: '', weeks: '' };
    const times = Number.parseInt(draft.times, 10);
    const weeks = Number.parseInt(draft.weeks, 10);
    if (!clear && (Number.isNaN(times) || Number.isNaN(weeks) || times < 1 || weeks < 1)) {
      showToast('覆盖频率必须都是正整数；清空则用「恢复继承」', true);
      return;
    }
    try {
      await updatePlanningSeries(detail.id, {
        overrides: {
          account_id: account.id,
          frequency: clear ? {} : { times, weeks },
        },
        expected_revision: detail.revision,
      });
      showToast(clear ? `已恢复 ${account.display_name} 的默认频率` : `已覆盖 ${account.display_name} 的频率`);
      await refreshAll();
    } catch (e) {
      showToast(errText(e, '保存覆盖失败'), true);
    }
  };

  // ---------------------------------------------------------------------------
  // 选题
  // ---------------------------------------------------------------------------

  const detailIdeas = detail?.ideas ?? [];
  const visibleIdeas = detailIdeas.filter((it) => {
    const q = reserveQuery.trim().toLowerCase();
    return !q || it.title.toLowerCase().includes(q) || it.note.toLowerCase().includes(q);
  });

  const sharedText = (series: PlanningSeries) => {
    const names = series.accounts.map((a) => a.display_name).join('、') || '当前账号';
    if (!series.shared) return `仅 ${names} 可见`;
    return `项目共享 · 影响 ${names}`;
  };

  const toggleIdea = (id: string) => {
    setSelectedIdeas((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  };

  const openAssign = async (series: PlanningSeries) => {
    if (selectedIdeas.length === 0) { showToast('先勾选要处理的选题', true); return; }
    setAssignTarget(series.id);
    setAssignOpen(true);
    try {
      const list = await fetchPlanningSeries({ kind: 'project', id: series.project_id, label: '' }, '', 'all');
      setProjectSeries(list.items);
    } catch {
      setProjectSeries([series]);
    }
  };

  const confirmAssign = async () => {
    if (!detail || assignBusy) return;
    const targetSeries = assignTarget === '__free__' ? null : assignTarget;
    const target = projectSeries.find((s) => s.id === targetSeries);
    const impact = target
      ? sharedText(target)
      : `移出后成为项目自由题，${detail.project_name} 的所有账号都可见`;
    setAssignBusy(true);
    try {
      await assignPlanningIdeas({
        idea_ids: selectedIdeas,
        project_id: detail.project_id,
        series_id: targetSeries,
        expected_revisions: Object.fromEntries(
          detailIdeas.filter((it) => selectedIdeas.includes(it.id)).map((it) => [it.id, it.revision ?? 1]),
        ),
        idempotency_key: newKey(),
      });
      setSelectedIdeas([]);
      setAssignOpen(false);
      showToast(`已移动 ${selectedIdeas.length} 条选题 · ${impact}`);
      await refreshAll();
    } catch (e) {
      showToast(errText(e, '移动失败，整批未写入'), true);
    } finally {
      setAssignBusy(false);
    }
  };

  // ---------------------------------------------------------------------------
  // AI
  // ---------------------------------------------------------------------------

  const openAi = (kind: 'series' | 'ideas') => {
    setAiKind(kind);
    setAiDirection('');
    setAiMaterials('');
    setAiCount(3);
    setAiCandidates([]);
    setAiSelected([]);
    setAiToken('');
    setAiError('');
    setAiOpen(true);
  };

  const generateAi = async () => {
    if (aiBusy) return;
    setAiBusy(true);
    setAiError('');
    setAiCandidates([]);
    setAiSelected([]);
    try {
      const result = await suggestPlanning({
        kind: aiKind,
        scope,
        series_id: aiKind === 'ideas' ? detail?.id : undefined,
        count: aiCount,
        direction: aiDirection,
        materials: aiMaterials,
      });
      setAiCandidates(result.candidates);
      setAiToken(result.token);
      setAiSelected(result.candidates.map((_, index) => index));
      if (result.candidates.length === 0) setAiError('这次没有给出可用候选，可以调整描述后重试或手动填写');
    } catch (e) {
      setAiError(errText(e, 'AI 暂时不可用，请用手动创建'));
    } finally {
      setAiBusy(false);
    }
  };

  const saveAi = async () => {
    if (aiBusy) return;
    const chosen = aiSelected.map((index) => aiCandidates[index]).filter(Boolean);
    if (chosen.length === 0) { setAiError('先勾选要保存的候选'); return; }
    setAiBusy(true);
    setAiError('');
    try {
      if (aiKind === 'series') {
        for (let index = 0; index < chosen.length; index += 1) {
          const candidate = chosen[index];
          await createPlanningSeries({
            project_id: projectId || detail?.project_id || '',
            name: candidate.name ?? '',
            positioning: candidate.positioning ?? '',
            audience: candidate.audience ?? '',
            scope_mode: candidate.account_ids?.length ? 'selected' : 'all',
            account_ids: candidate.account_ids ?? [],
            suggestion_token: aiToken,
            idempotency_key: `${aiToken}-${index}`,
          });
        }
        showToast(`已创建 ${chosen.length} 个栏目`);
      } else if (detail) {
        for (let index = 0; index < chosen.length; index += 1) {
          const candidate = chosen[index];
          await createIdea({
            title: candidate.title ?? '',
            note: candidate.angle ?? '',
            source_url: candidate.source_url ?? '',
            source: candidate.source_kind === 'creative' ? 'AI 创意建议' : 'AI 补题',
            status: 'pending',
            project_id: detail.project_id,
            series_id: detail.id,
            scope: 'project',
            scope_id: detail.project_id,
            suggestion_token: aiToken,
            idempotency_key: `${aiToken}-${index}`,
          });
        }
        showToast(`已补 ${chosen.length} 条选题`);
      }
      setAiOpen(false);
      await refreshAll();
    } catch (e) {
      setAiError(errText(e, '保存失败，已写入的不会重复'));
    } finally {
      setAiBusy(false);
    }
  };

  const closeForm = () => {
    if (!formDirty) { setFormOpen(false); return; }
    setConfirm({
      title: '放弃未保存的栏目修改？',
      body: '表单里还有没保存的内容。放弃后这些输入会丢失，栏目本身不会被修改。',
      confirmLabel: '放弃修改',
      danger: true,
      onConfirm: () => { setFormOpen(false); formInitial.current = ''; },
    });
  };

  const openCreateForCurrentScope = () => {
    // 全部视图不替用户猜项目：留空让他先选。项目/账号视图才预填。
    openCreate(projectId);
  };

  // ---------------------------------------------------------------------------
  // 渲染
  // ---------------------------------------------------------------------------

  const row = (series: PlanningSeries) => (
    <li key={series.id} className={cx('series-row-wrap')}>
      <button type="button" className={cx('series-row')} data-series-id={series.id}
        onClick={() => { setSelectedIdeas([]); setDetailId(series.id); setDetailTab('overview'); setReserveQuery(''); }}>
        <span className={cx('series-main')}>
          <span className={cx('series-name')} title={series.name}>{series.name}</span>
          <span className={cx('series-positioning')} title={series.positioning}>
            {series.positioning || '未设置定位'}
          </span>
        </span>
        <span className={cx('series-accounts')} title={series.accounts.map((a) => `${a.platform} · ${a.display_name}`).join('、')}>
          {series.accounts.length === 0
            ? <span className={cx('series-muted')}>还没有账号</span>
            : series.accounts.slice(0, 2).map((a) => (
              <span key={a.id} className={cx('series-account')}>{a.platform} · {a.display_name}</span>
            ))}
          {series.accounts.length > 2 && <span className={cx('series-muted')}>+{series.accounts.length - 2}</span>}
          {series.shared && <span className={cx('series-shared')}>共享</span>}
        </span>
        <span className={cx('series-frequency')}>{formatFrequency(series.frequency)}</span>
        <span className={cx('series-count')}>
          <span className={cx('series-available')}>{series.available}</span>
          <span className={cx('series-total')}>/ {series.reserve_target ?? '—'}</span>
          {series.gap > 0 && <span className={cx('series-gap')}>差 {series.gap}</span>}
        </span>
        <span className={cx('series-status', `is-${series.status}`)}>{statusLabel(series.status)}</span>
        <span className={cx('series-more')} aria-hidden="true"><IconChevron size={12} /></span>
      </button>
    </li>
  );

  return (
    <div className={cx('page-scroll page-canvas series-page')}>
      <header className={cx('page-head')}>
        <div>
          <h1 className={cx('page-title')}><IconLayers size={21} /> 栏目规划</h1>
          <p className={cx('page-subtitle')}>
            {scope.kind === 'all'
              ? '全部项目与账号的栏目汇总。新建栏目或 AI 操作前先选择具体项目。'
              : `当前范围：${scope.label || data?.scope.label || '当前范围'} · 看每个方向还有多少题、下一步做什么`}
          </p>
        </div>
        <div className={cx('page-head-actions')}>
          <Button variant="secondary" size="sm" icon={<AiMark />}
            onClick={() => openAi('series')}>规划栏目</Button>
          <Button variant="primary" size="sm" icon={<IconPlus size={14} />}
            onClick={openCreateForCurrentScope}>新建栏目</Button>
        </div>
      </header>

      <div className={cx('series-toolbar')}>
        {scopeControl}
        <label className={cx('series-search')}>
          <IconSearch size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索栏目名称、定位、方向" aria-label="搜索栏目" />
          {query && (
            <button type="button" className={cx('series-clear')} onClick={() => setQuery('')} aria-label="清空搜索">
              <IconX size={12} />
            </button>
          )}
        </label>
        <div className={cx('series-filters')} role="group" aria-label="栏目状态">
          {(['active', 'paused', 'archived', 'all'] as const).map((key) => (
            <button key={key} type="button"
              className={cx('chip', status === key && 'active')}
              aria-pressed={status === key}
              onClick={() => setStatus(key)}>
              {key === 'all' ? '全部' : statusLabel(key)}
            </button>
          ))}
        </div>
        <span className={cx('series-match')} aria-live="polite">
          {loading ? '读取中…' : `匹配 ${data?.match_count ?? 0} 个`}
        </span>
        <button type="button" className={cx('series-refresh')} onClick={() => void load()} aria-label="刷新栏目">
          <IconRefresh size={14} />
        </button>
      </div>

      <dl className={cx('series-summary')} aria-live="polite">
        {summary ? (
          <>
            <div><dt>运营中</dt><dd>{summary.series_active}</dd></div>
            <div><dt>可用题</dt><dd>{summary.available}</dd></div>
            <div>
              <dt>待补题栏目</dt>
              <dd className={summary.shortage > 0 ? cx('isAttention') : undefined}>{summary.shortage}</dd>
            </div>
            <span className={cx('series-summary-note')}>只统计当前范围运营中的栏目，不含项目自由题</span>
          </>
        ) : (
          <span className={cx('series-summary-note')}>正在读取摘要…</span>
        )}
      </dl>

      {attention.length > 0 && (
        <section className={cx('series-attention')} aria-label="需要关注">
          <p className={cx('series-attention-title')}>需要关注 · 按缺口排序</p>
          <ul className={cx('series-attention-list')}>
            {attention.slice(0, 3).map((series) => (
              <li key={series.id} className={cx('series-attention-row')}>
                <span><IconAlert size={13} /> {series.name} 还差 {series.gap} 题</span>
                <div className={cx('series-attention-actions')}>
                  <button type="button" className={cx('series-link')}
                    onClick={() => { setSelectedIdeas([]); setDetailId(series.id); setDetailTab('reserve'); setReserveQuery(''); }}>
                    补充选题
                  </button>
                  <button type="button" className={cx('series-link')}
                    onClick={() => { setSelectedIdeas([]); setDetailId(series.id); setDetailTab('reserve'); }}>
                    查看储备
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {loadError && (
        <div className={cx('notice-error')} role="alert">
          栏目读取失败：{loadError}
          <button type="button" className={cx('series-link')} onClick={() => void load()}>重试</button>
        </div>
      )}

      {loading ? (
        <div className={cx('loading')}><span className={cx('spinner')} />正在读取栏目…</div>
      ) : firstEmpty ? (
        <div className={cx('empty-state')}>
          <span className={cx('empty-icon')}><IconLayers size={22} /></span>
          <h3>先建一个方向</h3>
          <p>还没有项目或账号。可以先建项目探索方向（不需要账号），或添加第一个经营账号。</p>
          <div className={cx('series-empty-actions')}>
            <Button variant="primary" size="sm" onClick={onCreateProject}>新建项目</Button>
            <Button variant="secondary" size="sm" onClick={onAddAccount}>添加账号</Button>
          </div>
        </div>
      ) : noSeries ? (
        <div className={cx('empty-state')}>
          <span className={cx('empty-icon')}><IconIdea size={22} /></span>
          <h3>还没有栏目</h3>
          <p>栏目是可持续更新的内容方向。先建一个，再往里放题。</p>
          <Button variant="primary" size="sm" onClick={openCreateForCurrentScope}>新建栏目</Button>
        </div>
      ) : noMatch ? (
        <div className={cx('empty-state')}>
          <span className={cx('empty-icon')}><IconSearch size={22} /></span>
          <h3>没有匹配的栏目</h3>
          <p>{query ? `没有名称或定位含「${query}」的栏目。` : '当前状态下没有栏目。'}</p>
          <Button variant="secondary" size="sm" onClick={() => { setQuery(''); setStatus('active'); }}>
            清除筛选
          </Button>
        </div>
      ) : (
        <div className={cx('series-list')} aria-label="栏目列表">
          {grouped ? (
            [...grouped.entries()].map(([pid, list]) => (
              <section key={pid} className={cx('series-group')}>
                <h2 className={cx('series-group-title')}>
                  {list[0]?.project_name}
                  <span className={cx('series-group-count')}>{list.length} 个栏目</span>
                </h2>
                <ul className={cx('series-rows')}>{list.map(row)}</ul>
              </section>
            ))
          ) : (
            <ul className={cx('series-rows')}>{items.map(row)}</ul>
          )}
        </div>
      )}

      {/* 详情 */}
      <Drawer
        open={!!detailId}
        onClose={() => { setDetailId(null); setDetail(null); setSelectedIdeas([]); }}
        title={detail?.name || '栏目详情'}
        description={detail ? `${detail.project_name} · ${sharedText(detail)}` : undefined}
        width={560}
        headerActions={detail ? (
          <>
            <Button variant="secondary" size="sm" icon={<IconPlus size={13} />}
              onClick={() => setAddIdeaOpen(true)}>新增选题</Button>
            <Button variant="secondary" size="sm" icon={<AiMark />}
              onClick={() => openAi('ideas')}>补题</Button>
          </>
        ) : undefined}
      >
        {detailLoading && <p className={cx('series-muted')}>正在读取详情…</p>}
        {detailError && (
          <div className={cx('notice-error')} role="alert">
            {detailError}
            <button type="button" className={cx('series-link')} onClick={() => detailId && void loadDetail(detailId)}>重试</button>
          </div>
        )}
        {detail && (
          <>
            <div className={cx('series-tabs')} role="tablist" aria-label="栏目详情分区">
              {[
                ['overview', '概览'], ['reserve', '选题储备'], ['settings', '栏目设置'],
              ].map(([key, label]) => (
                <button key={key} type="button" role="tab" aria-selected={detailTab === key}
                  className={cx('series-tab', detailTab === key && 'isActive')}
                  onClick={() => setDetailTab(key as typeof detailTab)}>{label}</button>
              ))}
            </div>

            {detailTab === 'overview' && (
              <div className={cx('series-overview')}>
                {detail.positioning && (
                  <p className={cx('series-positioning-line')}>{detail.positioning}</p>
                )}
                <dl className={cx('series-stats')}>
                  <div><dt>实际题量</dt><dd>{detail.idea_count}</dd></div>
                  <div><dt>可用题</dt><dd>{detail.available}</dd></div>
                  <div><dt>缺口</dt><dd className={detail.gap > 0 ? cx('isAttention') : undefined}>{detail.gap}</dd></div>
                  <div><dt>更新频率</dt><dd>{formatFrequency(detail.default_frequency)}</dd></div>
                </dl>
                <h3 className={cx('series-subhead')}>账号覆盖</h3>
                {detail.accounts.length === 0 ? (
                  <p className={cx('series-muted')}>这个栏目还没有账号；项目全部账号的栏目会在添加账号后自动包含。</p>
                ) : (
                  <table className={cx('series-table')}>
                    <thead><tr><th>账号</th><th>平台</th><th>频率</th><th>覆盖</th></tr></thead>
                    <tbody>
                      {detail.accounts.map((account) => (
                        <tr key={account.id}>
                          <td>{account.display_name}</td>
                          <td>{account.platform}</td>
                          <td>{
                            detail.all_account_overrides?.some((o) => o.account_id === account.id)
                              ? '单独覆盖'
                              : formatFrequency(detail.default_frequency)
                          }</td>
                          <td>{detail.scope_mode === 'all' ? '项目全部账号' : '指定账号'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <p className={cx('series-note')}>
                  储备只计「灵感池 / 已定题」且没有排期的题；暂停、归档不计入摘要，也不提醒。
                </p>
              </div>
            )}

            {detailTab === 'reserve' && (
              <div className={cx('series-reserve')}>
                <div className={cx('series-reserve-tools')}>
                  <label className={cx('series-search')}>
                    <IconSearch size={15} />
                    <input value={reserveQuery} onChange={(e) => setReserveQuery(e.target.value)}
                      placeholder="搜索这个栏目的题" aria-label="搜索栏目选题" />
                  </label>
                  <span className={cx('series-muted')}>{visibleIdeas.length} 条</span>
                </div>
                {selectedIdeas.length > 0 && (
                  <div className={cx('series-bulk')} role="status">
                    <span>已选 {selectedIdeas.length} 条</span>
                    <Button variant="secondary" size="sm" onClick={() => void openAssign(detail)}>批量归类</Button>
                    <Button variant="ghost" size="sm" onClick={() => setSelectedIdeas([])}>取消选择</Button>
                  </div>
                )}
                {visibleIdeas.length === 0 ? (
                  <p className={cx('series-muted')}>这个栏目还没有题。可以手动新增、从库关联或用 AI 补题。</p>
                ) : (
                  <ul className={cx('series-idea-list')}>
                    {visibleIdeas.map((idea) => (
                      <li key={idea.id} className={cx('series-idea')} data-idea-id={idea.id}>
                        <input type="checkbox" checked={selectedIdeas.includes(idea.id)}
                          onChange={() => toggleIdea(idea.id)}
                          aria-label={`选择 ${idea.title}`} />
                        <div className={cx('series-idea-body')}>
                          <p className={cx('series-idea-title')}>{idea.title || '未命名选题'}</p>
                          <p className={cx('series-idea-meta')}>
                            {IDEA_STATUS_LABEL[idea.status] ?? idea.status}
                            {idea.scheduled && <> · <IconCalendar size={11} /> {idea.scheduled}</>}
                            {idea.source && <> · {idea.source}</>}
                          </p>
                        </div>
                        {idea.source_url && (
                          <a href={idea.source_url} target="_blank" rel="noreferrer noopener"
                            className={cx('series-link')}>原文</a>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <div className={cx('series-reserve-actions')}>
                  <Button variant="secondary" size="sm" onClick={() => setAddIdeaOpen(true)}>关联 / 新增选题</Button>
                  <Button variant="ghost" size="sm" onClick={onOpenIdeas}>打开选题库</Button>
                </div>
              </div>
            )}

            {detailTab === 'settings' && (
              <div className={cx('series-settings')}>
                <p className={cx('series-muted')}>
                  在这里可以编辑栏目、复制配置、暂停或归档。暂停和归档保留原题，不提醒也不能新增关联。
                </p>
                <div className={cx('series-settings-actions')}>
                  <Button variant="secondary" size="sm" onClick={() => openEdit(detail)}>编辑栏目</Button>
                  <Button variant="secondary" size="sm" onClick={() => openCopy(detail)}>复制</Button>
                  {detail.status === 'active' ? (
                    <Button variant="secondary" size="sm"
                      onClick={() => setSeriesStatus(detail, 'paused')}>暂停</Button>
                  ) : (
                    <Button variant="secondary" size="sm"
                      onClick={() => setSeriesStatus(detail, 'active')}>恢复</Button>
                  )}
                  {detail.status !== 'archived' && (
                    <Button variant="danger" size="sm"
                      onClick={() => setConfirm({
                        title: `归档「${detail.name}」？`,
                        body: '归档后不计入摘要、不提醒、不能新增关联；原有选题与历史排期都会保留，之后可以恢复。',
                        confirmLabel: '归档栏目',
                        danger: true,
                        onConfirm: async () => { await setSeriesStatus(detail, 'archived'); },
                      })}>归档</Button>
                  )}
                </div>
                <h3 className={cx('series-subhead')}>账号频率覆盖</h3>
                <p className={cx('series-note')}>
                  默认频率用于计划展示；给单个账号覆盖后只影响它。留空并点「恢复继承」可清掉覆盖。
                </p>
                {detail.accounts.length === 0 ? (
                  <p className={cx('series-muted')}>还没有账号可覆盖。</p>
                ) : (
                  <table className={cx('series-table')}>
                    <thead><tr><th>账号</th><th>默认</th><th>覆盖（次 / 周）</th><th /></tr></thead>
                    <tbody>
                      {detail.accounts.map((account) => (
                        <tr key={account.id}>
                          <td>{account.platform} · {account.display_name}</td>
                          <td>{formatFrequency(detail.default_frequency)}</td>
                          <td>
                            <div className={cx('series-inline')}>
                              <input
                                className={cx('field')}
                                type="number" min={1}
                                aria-label={`${account.display_name} 每周几次`}
                                value={overrideDrafts[account.id]?.times ?? ''}
                                placeholder="继承"
                                onChange={(e) => setOverrideDrafts((prev) => ({
                                  ...prev,
                                  [account.id]: { ...(prev[account.id] ?? { weeks: '' }), times: e.target.value },
                                }))}
                              />
                              <span>/</span>
                              <input
                                className={cx('field')}
                                type="number" min={1}
                                aria-label={`${account.display_name} 每几周`}
                                value={overrideDrafts[account.id]?.weeks ?? ''}
                                placeholder="继承"
                                onChange={(e) => setOverrideDrafts((prev) => ({
                                  ...prev,
                                  [account.id]: { ...(prev[account.id] ?? { times: '' }), weeks: e.target.value },
                                }))}
                              />
                            </div>
                          </td>
                          <td className={cx('series-override-actions')}>
                            <button type="button" className={cx('series-link')}
                              onClick={() => void saveOverride(account)}>保存</button>
                            <button type="button" className={cx('series-link')}
                              onClick={() => void saveOverride(account, true)}>恢复继承</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                <dl className={cx('series-meta')}>
                  <div><dt>项目</dt><dd>{detail.project_name}</dd></div>
                  <div><dt>可见性</dt><dd>{detail.visibility === 'public' ? '公开系列（只记录意图，不触发发布）' : '内部栏目'}</dd></div>
                  <div><dt>适用范围</dt><dd>{detail.scope_mode === 'all' ? '项目全部账号' : '指定账号'}</dd></div>
                  <div><dt>储备目标</dt><dd>{detail.reserve_target == null ? '未设置' : `${detail.reserve_target} 题`}</dd></div>
                  <div><dt>创建时间</dt><dd>{new Date(detail.created * 1000).toLocaleDateString()}</dd></div>
                </dl>
              </div>
            )}
          </>
        )}
      </Drawer>

      {/* 新建 / 编辑抽屉 */}
      <Drawer
        open={formOpen}
        onClose={closeForm}
        title={editing ? `编辑「${editing.name}」` : '新建栏目'}
        description={editing ? '保存时校验版本与名称；失败会保留输入。' : '归属确定时只需填名称；其余可以展开补充。'}
        width={560}
        footer={(
          <div className={cx('series-form-foot')}>
            <Button variant="secondary" size="sm" onClick={closeForm}>取消</Button>
            <Button variant="primary" size="sm" onClick={submitForm} disabled={formBusy}>
              {formBusy ? '保存中…' : editing ? '保存' : '创建栏目'}
            </Button>
          </div>
        )}
      >
        <div className={cx('series-form')}>
          {!editing && (
            <>
              <label className={cx('field-label')} htmlFor="series-project">所属项目 *</label>
              <select id="series-project" className={cx('field')} value={form.project_id}
                onChange={(e) => setForm({ ...form, project_id: e.target.value, account_ids: [], scope_mode: 'all' })}>
                <option value="">选择项目</option>
                {overview?.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              {!form.project_id && <p className={cx('series-note')}>全部视图新建栏目必须选一个目标项目。</p>}
            </>
          )}
          <label className={cx('field-label')} htmlFor="series-name">栏目名称 *</label>
          <input id="series-name" className={cx('field')} value={form.name}
            placeholder="如：工具实测" onChange={(e) => { setForm({ ...form, name: e.target.value }); onDirtyChange(true); }} />
          <label className={cx('field-label')} htmlFor="series-positioning">一句话定位</label>
          <textarea id="series-positioning" className={cx('field')} value={form.positioning}
            onChange={(e) => { setForm({ ...form, positioning: e.target.value }); onDirtyChange(true); }} />

          <details className={cx('series-form-more')} open={!!editing}>
            <summary>更多设置</summary>
            <label className={cx('field-label')} htmlFor="series-audience">目标受众</label>
            <input id="series-audience" className={cx('field')} value={form.audience}
              onChange={(e) => setForm({ ...form, audience: e.target.value })} />
            <label className={cx('field-label')} htmlFor="series-direction">选题方向</label>
            <textarea id="series-direction" className={cx('field')} value={form.direction}
              onChange={(e) => setForm({ ...form, direction: e.target.value })} />

            <div className={cx('series-form-grid')}>
              <div>
                <label className={cx('field-label')} htmlFor="series-times">每 N 周更新 K 次</label>
                <div className={cx('series-inline')}>
                  <input id="series-times" className={cx('field')} type="number" min={1} value={form.weeks}
                    aria-label="每几周" onChange={(e) => setForm({ ...form, weeks: Number(e.target.value) })} />
                  <span>周，每周</span>
                  <input className={cx('field')} type="number" min={1} value={form.times}
                    aria-label="每周几次" onChange={(e) => setForm({ ...form, times: Number(e.target.value) })} />
                  <span>次</span>
                </div>
              </div>
              <div>
                <label className={cx('field-label')} htmlFor="series-target">储备目标（题）</label>
                <input id="series-target" className={cx('field')} type="number" min={0}
                  value={form.reserve_target} placeholder="留空不提醒"
                  onChange={(e) => setForm({ ...form, reserve_target: e.target.value })} />
              </div>
            </div>

            <label className={cx('field-label')} htmlFor="series-visibility">可见性</label>
            <select id="series-visibility" className={cx('field')} value={form.visibility}
              onChange={(e) => setForm({ ...form, visibility: e.target.value as SeriesVisibility })}>
              <option value="internal">内部栏目</option>
              <option value="public">公开系列（只记录展示意图，不触发发布）</option>
            </select>

            <fieldset className={cx('series-scope')}>
              <legend className={cx('field-label')}>适用账号</legend>
              <label className={cx('series-radio')}>
                <input type="radio" name="series-scope" checked={form.scope_mode === 'all'}
                  onChange={() => setForm({ ...form, scope_mode: 'all' })} />
                项目全部账号（未来加入的账号也自动包含）
              </label>
              <label className={cx('series-radio')}>
                <input type="radio" name="series-scope" checked={form.scope_mode === 'selected'}
                  onChange={() => setForm({ ...form, scope_mode: 'selected' })} />
                指定账号
              </label>
              {form.scope_mode === 'selected' && (
                <div className={cx('series-account-picks')}>
                  {(formProject?.accounts ?? []).length === 0 && (
                    <p className={cx('series-note')}>这个项目还没有账号，无法指定账号；可以先用「项目全部账号」。</p>
                  )}
                  {(formProject?.accounts ?? []).map((account) => (
                    <label key={account.id} className={cx('series-radio')}>
                      <input type="checkbox" checked={form.account_ids.includes(account.id)}
                        onChange={() => setForm({
                          ...form,
                          account_ids: form.account_ids.includes(account.id)
                            ? form.account_ids.filter((id) => id !== account.id)
                            : [...form.account_ids, account.id],
                        })} />
                      {account.platform} · {account.display_name}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          </details>

          {formError && <p className={cx('notice-error')} role="alert">{formError}</p>}
        </div>
      </Drawer>

      {/* 新增 / 关联选题 */}
      {detail && (
        <AddIdeasModal
          open={addIdeaOpen}
          detail={detail}
          scope={scope}
          onClose={() => setAddIdeaOpen(false)}
          onDone={async (message) => { setAddIdeaOpen(false); showToast(message); await refreshAll(); }}
        />
      )}

      {/* 批量归类 */}
      <Modal
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        title={`移动 ${selectedIdeas.length} 条选题`}
        description="整批成功或整批拒绝；共享题编辑会同步影响所有可见账号。"
        footer={(
          <div className={cx('series-form-foot')}>
            <Button variant="secondary" size="sm" onClick={() => setAssignOpen(false)}>取消</Button>
            <Button variant="primary" size="sm" onClick={confirmAssign} disabled={assignBusy}>
              {assignBusy ? '移动中…' : '确认移动'}
            </Button>
          </div>
        )}
      >
        <label className={cx('field-label')} htmlFor="assign-target">移到哪个栏目</label>
        <select id="assign-target" className={cx('field')} value={assignTarget}
          onChange={(e) => setAssignTarget(e.target.value)}>
          <option value="__free__">移出栏目（变成项目自由题）</option>
          {projectSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {assignTarget === '__free__' ? (
          <p className={cx('series-note')}>
            移出后这些题成为「{detail?.project_name}」的自由题，项目内其他账号也会可见。
          </p>
        ) : (
          <p className={cx('series-note')}>
            {detail ? sharedText(projectSeries.find((s) => s.id === assignTarget) ?? detail) : ''}
          </p>
        )}
      </Modal>

      {/* AI 候选 */}
      <Modal
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title={aiKind === 'series' ? 'AI 规划栏目' : 'AI 补题'}
        description="只展示候选；确认前不会写入任何数据。"
        size="md"
        footer={(
          <div className={cx('series-form-foot')}>
            <Button variant="secondary" size="sm" onClick={() => setAiOpen(false)}>取消</Button>
            <Button variant="secondary" size="sm" icon={<AiMark />} onClick={generateAi} disabled={aiBusy}>
              {aiBusy ? '生成中…' : '生成候选'}
            </Button>
            <Button variant="primary" size="sm" onClick={saveAi}
              disabled={aiBusy || aiCandidates.length === 0 || aiSelected.length === 0}>
              保存选中 {aiSelected.length} 条
            </Button>
          </div>
        )}
      >
        <div className={cx('series-form')}>
          <label className={cx('field-label')} htmlFor="ai-direction">
            {aiKind === 'series' ? '方向或项目定位' : '这次想要的主题（可选）'}
          </label>
          <textarea id="ai-direction" className={cx('field')} value={aiDirection}
            placeholder={aiKind === 'series' ? '如：面向独立开发者的效率工具实测' : '如：围绕自动化脚本'}
            onChange={(e) => setAiDirection(e.target.value)} />
          <div className={cx('series-form-grid')}>
            <div>
              <label className={cx('field-label')} htmlFor="ai-count">数量（1–20）</label>
              <input id="ai-count" className={cx('field')} type="number" min={1} max={20}
                value={aiCount} onChange={(e) => setAiCount(Number(e.target.value))} />
            </div>
            {aiKind === 'ideas' && (
              <div>
                <label className={cx('field-label')} htmlFor="ai-materials">可选资料</label>
                <input id="ai-materials" className={cx('field')} value={aiMaterials}
                  onChange={(e) => setAiMaterials(e.target.value)} />
              </div>
            )}
          </div>
          {aiError && <p className={cx('notice-error')} role="alert">{aiError}</p>}
          {aiCandidates.length > 0 && (
            <ul className={cx('ai-candidates')}>
              {aiCandidates.map((candidate, index) => (
                <li key={`${candidate.name ?? candidate.title}-${index}`} className={cx('ai-candidate')}>
                  <input type="checkbox" checked={aiSelected.includes(index)}
                    aria-label="选择这条候选"
                    onChange={() => setAiSelected((prev) => prev.includes(index)
                      ? prev.filter((x) => x !== index) : [...prev, index])} />
                  <div className={cx('ai-candidate-body')}>
                    {aiKind === 'series' ? (
                      <>
                        <input className={cx('ai-candidate-name')} value={candidate.name ?? ''}
                          aria-label="候选栏目名称"
                          onChange={(e) => setAiCandidates((prev) => prev.map((item, i) =>
                            i === index ? { ...item, name: e.target.value } : item))} />
                        <p>{candidate.positioning || '未给定位'}</p>
                        {candidate.duplicate && <span className={cx('ai-tag')}>同名栏目</span>}
                      </>
                    ) : (
                      <>
                        <input className={cx('ai-candidate-name')} value={candidate.title ?? ''}
                          aria-label="候选选题标题"
                          onChange={(e) => setAiCandidates((prev) => prev.map((item, i) =>
                            i === index ? { ...item, title: e.target.value } : item))} />
                        <p>{candidate.angle || candidate.reason || '没有补充说明'}</p>
                        <span className={cx('ai-tag', candidate.source_kind === 'creative' && 'isMuted')}>
                          {candidate.source_kind === 'creative' ? '创意建议 · 无来源' : '有出处'}
                        </span>
                        {candidate.near_duplicate && <span className={cx('ai-tag')}>近似已有题</span>}
                        {candidate.duplicate_source && <span className={cx('ai-tag')}>来源已存在</span>}
                      </>
                    )}
                    {candidate.reason && aiKind === 'series' && (
                      <p className={cx('ai-reason')}>理由：{candidate.reason}</p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>

      {/* 复制栏目：只复制配置，要求新名称 */}
      <Modal
        open={!!copySource}
        onClose={() => setCopySource(null)}
        title="复制栏目配置"
        description="只复制名称以外的配置与适用账号，不复制题目；保存时会校验同项目重名。"
        footer={(
          <div className={cx('series-form-foot')}>
            <Button variant="secondary" size="sm" onClick={() => setCopySource(null)}>取消</Button>
            <Button variant="primary" size="sm" onClick={copySeries} disabled={copyBusy}>
              {copyBusy ? '复制中…' : '复制'}
            </Button>
          </div>
        )}
      >
        <label className={cx('field-label')} htmlFor="copy-series-name">新栏目名称 *</label>
        <input id="copy-series-name" className={cx('field')} value={copyName} autoFocus
          onChange={(e) => setCopyName(e.target.value)} />
        {copyError && <p className={cx('notice-error')} role="alert">{copyError}</p>}
      </Modal>

      {/* 通用确认 */}
      <Modal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.title ?? ''}
        footer={(
          <div className={cx('series-form-foot')}>
            <Button variant="secondary" size="sm" onClick={() => setConfirm(null)}>取消</Button>
            <Button variant={confirm?.danger ? 'danger' : 'primary'} size="sm"
              disabled={confirmBusy}
              onClick={async () => {
                if (!confirm) return;
                setConfirmBusy(true);
                try { await confirm.onConfirm(); setConfirm(null); }
                finally { setConfirmBusy(false); }
              }}>{confirm?.confirmLabel ?? '确认'}</Button>
          </div>
        )}
      >
        <p className={cx('series-note')}>{confirm?.body}</p>
      </Modal>

      {toast && (
        <div className={cx('series-toast', toast.error ? 'isError' : 'isOk')} role="status">
          {toast.error ? <IconAlert size={14} /> : <IconCheck size={14} />}
          <span>{toast.text}</span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 新增 / 关联选题
// ---------------------------------------------------------------------------

interface AddIdeasModalProps {
  open: boolean;
  detail: PlanningSeries;
  scope: PlanningScope;
  onClose: () => void;
  onDone: (message: string) => Promise<void>;
}

function AddIdeasModal({ open, detail, scope, onClose, onDone }: AddIdeasModalProps) {
  const [tab, setTab] = useState<'manual' | 'link'>('manual');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [pool, setPool] = useState<Idea[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setTab('manual'); setTitle(''); setNote(''); setSourceUrl('');
    setPicked([]); setError(''); setBusy(false);
    const projectScope: PlanningScope = { kind: 'project', id: detail.project_id, label: detail.project_name };
    fetchIdeasStatic(projectScope)
      .then((items) => setPool(items.filter((it) =>
        it.project_id === detail.project_id && it.series_id !== detail.id)))
      .catch(() => setPool([]));
  }, [open, detail]);

  const shared = detail.shared
    ? `项目共享 · 影响 ${detail.accounts.map((a) => a.display_name).join('、') || '项目全部账号'}`
    : '仅这个账号可见';

  const submitManual = async () => {
    if (busy) return;
    if (!title.trim()) { setError('先写一个选题标题'); return; }
    setBusy(true);
    setError('');
    try {
      const created = await createIdea({
        title: title.trim(), note: note.trim(), source_url: sourceUrl.trim(),
        status: 'pending', project_id: detail.project_id, series_id: detail.id,
        scope: scope.kind, scope_id: scope.id,
      });
      await onDone(created.duplicate ? '这条已在库里，没有重复添加' : `已加入「${detail.name}」`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const submitLink = async () => {
    if (busy || picked.length === 0) return;
    setBusy(true);
    setError('');
    try {
      await assignPlanningIdeas({
        idea_ids: picked,
        project_id: detail.project_id,
        series_id: detail.id,
        expected_revisions: Object.fromEntries(
          pool.filter((it) => picked.includes(it.id)).map((it) => [it.id, it.revision ?? 1]),
        ),
      });
      await onDone(`已关联 ${picked.length} 条选题`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '关联失败，整批未写入');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`新增选题 · ${detail.name}`}
      description={`${shared}。可用题统计只含灵感池/已定题且未排期。`}
      size="md"
      footer={(
        <div className={cx('series-form-foot')}>
          <Button variant="secondary" size="sm" onClick={onClose}>取消</Button>
          {tab === 'manual' ? (
            <Button variant="primary" size="sm" onClick={submitManual} disabled={busy}>
              {busy ? '保存中…' : '加入栏目'}
            </Button>
          ) : (
            <Button variant="primary" size="sm" onClick={submitLink} disabled={busy || picked.length === 0}>
              {busy ? '关联中…' : `关联 ${picked.length} 条`}
            </Button>
          )}
        </div>
      )}
    >
      <div className={cx('series-tabs')} role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'manual'}
          className={cx('series-tab', tab === 'manual' && 'isActive')}
          onClick={() => setTab('manual')}>手动新增</button>
        <button type="button" role="tab" aria-selected={tab === 'link'}
          className={cx('series-tab', tab === 'link' && 'isActive')}
          onClick={() => setTab('link')}>从库关联</button>
      </div>

      {tab === 'manual' ? (
        <div className={cx('series-form')}>
          <label className={cx('field-label')} htmlFor="add-idea-title">选题标题 *</label>
          <input id="add-idea-title" className={cx('field')} value={title} autoFocus
            onChange={(e) => setTitle(e.target.value)} />
          <label className={cx('field-label')} htmlFor="add-idea-note">备注 / 角度</label>
          <textarea id="add-idea-note" className={cx('field')} value={note}
            onChange={(e) => setNote(e.target.value)} />
          <label className={cx('field-label')} htmlFor="add-idea-url">来源链接（可选）</label>
          <input id="add-idea-url" className={cx('field')} type="url" value={sourceUrl}
            placeholder="https://…" onChange={(e) => setSourceUrl(e.target.value)} />
        </div>
      ) : (
        <div className={cx('series-form')}>
          {pool.length === 0 ? (
            <p className={cx('series-note')}>项目里暂无未归类的选题，可以切换到「手动新增」。</p>
          ) : (
            <ul className={cx('series-idea-list')}>
              {pool.map((idea) => (
                <li key={idea.id} className={cx('series-idea')}>
                  <input type="checkbox" checked={picked.includes(idea.id)}
                    aria-label={`选择 ${idea.title}`}
                    onChange={() => setPicked((prev) => prev.includes(idea.id)
                      ? prev.filter((x) => x !== idea.id) : [...prev, idea.id])} />
                  <div className={cx('series-idea-body')}>
                    <p className={cx('series-idea-title')}>{idea.title || '未命名选题'}</p>
                    <p className={cx('series-idea-meta')}>
                      {IDEA_STATUS_LABEL[idea.status] ?? idea.status}
                      {idea.series_id ? ' · 已在其他栏目' : ' · 未归类'}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error && <p className={cx('notice-error')} role="alert">{error}</p>}
    </Modal>
  );
}

/** 关联选题需要项目范围；单独包一层便于测试替身。 */
function fetchIdeasStatic(scope: PlanningScope): Promise<Idea[]> {
  return fetchIdeas(scope);
}
