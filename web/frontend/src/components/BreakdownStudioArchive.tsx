import { metricNames } from './breakdownStudioShared';
import { AiMark } from './AiMark';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Drawer from './ui/Drawer';
import {
  addStudioMaterial, compareStudioRuns, exportStudioFinding, exportStudioIdea,
  exportStudioReport, getStudioRun, getStudioWork, listStudioPlans, listStudioWorks,
  listStudioWorkExports, patchStudioWork, rerunStudioItem, retryStudioExport, retryStudioRun,
} from '../lib/breakdownStudioApi';
import type {
  StudioCardEvidence, StudioCompare, StudioEvidence, StudioExport,
  StudioFinding, StudioPlan, StudioResultIdea, StudioRunDetail, StudioRunItem, StudioWorkDetail,
  StudioWorkListItem,
} from '../lib/breakdownStudioApi';
import BreakdownResultView from './BreakdownResultView';
import { splitFindings } from '../lib/breakdownAnalysis';
import {
  HighlightText, KindBadge, TARGET_LABELS, cx, downloadText,
  evidenceLocatorLabel, fmtDateTime, fmtSeconds, fmtTime,
  itemStatusLabel, materialOf, materialsOf, runStatusLabel, statusTone,
} from './breakdownStudioShared';
import {
  IconAlert, IconArchive, IconChevron, IconCopy, IconDots, IconEdit, IconFile, IconIdea,
  IconImage, IconRefresh, IconSave, IconSearch, IconVideo,
} from './icons';

interface ArchiveProps {
  initialWorkId: string;
  initialRunId: string;
  refreshKey: number;
  onOpenIdeas: () => void;
  onContinue: (workId: string) => void;
  showToast: (text: string, error?: boolean) => void;
}

type LeftTab = 'body' | 'images' | 'video' | 'comments' | 'metrics' | 'persona';

const FILTER_KEY = 'follvkit_bs_archive_filters_v1';

function readFilters() {
  try {
    return JSON.parse(localStorage.getItem(FILTER_KEY) || '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

export default function BreakdownStudioArchive({
  initialWorkId, initialRunId, refreshKey, onOpenIdeas, onContinue, showToast,
}: ArchiveProps) {
  const saved = useRef(readFilters());
  const [items, setItems] = useState<StudioWorkListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState(saved.current.query || '');
  const [platform, setPlatform] = useState(saved.current.platform || '');
  const [stateFilter, setStateFilter] = useState(saved.current.stateFilter || '');
  const [coverage, setCoverage] = useState(saved.current.coverage || '');
  const [sort, setSort] = useState(saved.current.sort || 'recent');
  const [plans, setPlans] = useState<StudioPlan[]>([]);
  const [planFilter, setPlanFilter] = useState(saved.current.planFilter || '');

  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<StudioWorkDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [run, setRun] = useState<StudioRunDetail | null>(null);
  const [runLoading, setRunLoading] = useState(false);
  const [leftTab, setLeftTab] = useState<LeftTab>('body');
  const [mobilePane, setMobilePane] = useState<'origin' | 'analysis'>('origin');
  const [showCurrent, setShowCurrent] = useState(false);
  const [highlightQuote, setHighlightQuote] = useState('');
  const [imageFocus, setImageFocus] = useState('');
  const [commentFocus, setCommentFocus] = useState('');
  const [videoSeek, setVideoSeek] = useState<number | null>(null);
  const [bodyDraft, setBodyDraft] = useState('');
  const [bodyOpen, setBodyOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);

  const [compareOpen, setCompareOpen] = useState(false);
  const [compareLeft, setCompareLeft] = useState('');
  const [compareRight, setCompareRight] = useState('');
  const [compareData, setCompareData] = useState<StudioCompare | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportFinding, setExportFinding] = useState<StudioFinding | null>(null);
  const [exportTarget, setExportTarget] = useState('ideas');
  const [exportTitle, setExportTitle] = useState('');
  const [exportNote, setExportNote] = useState('');
  const [exportResult, setExportResult] = useState<StudioExport | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exports, setExports] = useState<StudioExport[]>([]);
  const [execOpen, setExecOpen] = useState(false);
  const [pendingOnly, setPendingOnly] = useState(false);

  const leftPaneRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    try { localStorage.setItem(FILTER_KEY, JSON.stringify({ query, platform, stateFilter, coverage, sort, planFilter })); }
    catch { /* 存储不可用不影响筛选 */ }
  }, [query, platform, stateFilter, coverage, sort, planFilter]);

  useEffect(() => {
    void listStudioPlans().then((res) => {
      if (aliveRef.current) setPlans(res.items.filter((p) => !p.archived));
    }).catch(() => {});
  }, []);

  const loadList = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
      const res = await listStudioWorks({ query, platform, status: '' });
      if (!aliveRef.current) return;
      let next = res.items;
      if (stateFilter) next = next.filter((it) => it.stateLabel.includes(stateFilter));
      if (coverage === 'title') next = next.filter((it) => it.coverage.title && !it.coverage.body && !it.coverage.images && !it.coverage.video);
      if (coverage === 'graphic') next = next.filter((it) => it.coverage.images > 0 || it.coverage.cover);
      if (coverage === 'video') next = next.filter((it) => it.coverage.video);
      if (coverage === 'body') next = next.filter((it) => it.coverage.body);
      if (coverage === 'missing') next = next.filter((it) => it.stateLabel.includes('待补'));
      if (planFilter) next = next.filter((it) => it.latestRun?.planId === planFilter);
      next = [...next].sort((a, b) => sort === 'oldest'
        ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt);
      setItems(next);
      setLoadError('');
      if (initialWorkId && !selectedId) void openWork(initialWorkId);
    } catch (error) {
      if (!aliveRef.current) return;
      setLoadError(error instanceof Error ? error.message : '列表加载失败');
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, platform, stateFilter, coverage, sort, planFilter, initialWorkId, selectedId]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadList(true); }, 180);
    return () => window.clearTimeout(timer);
  }, [loadList]);

  useEffect(() => {
    if (initialWorkId && !selectedId) void openWork(initialWorkId, initialRunId || undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialWorkId]);

  // 地址栏指向另一条运行（深链/前进后退）时切换版本，而不是停留在旧版本。
  useEffect(() => {
    if (!initialRunId || initialRunId === run?.run.id) return;
    if (selectedId !== initialWorkId) return;
    void loadRun(initialRunId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRunId, initialWorkId, selectedId]);

  useEffect(() => {
    if (!refreshKey) return;
    if (selectedId) void openWork(selectedId, run?.run.id);
    else void loadList(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const openWork = async (id: string, runId?: string) => {
    setSelectedId(id);
    setDetailLoading(true);
    setDetailError('');
    setCompareData(null);
    try {
      const [work, exportRes] = await Promise.all([getStudioWork(id), listStudioWorkExports(id)]);
      if (!aliveRef.current) return;
      setDetail(work);
      setExports(exportRes.items);
      const nextRunId = runId || work.latestRun?.id || work.runs[0]?.id || '';
      if (nextRunId) await loadRun(nextRunId);
      else { setRun(null); setLeftTab('body'); }
      const hash = `#/breakdown/work/${id}${nextRunId ? `/run/${nextRunId}` : ''}`;
      if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
    } catch (error) {
      if (aliveRef.current) setDetailError(error instanceof Error ? error.message : '档案加载失败');
    } finally {
      if (aliveRef.current) setDetailLoading(false);
    }
  };

  const loadRun = async (runId: string) => {
    setRunLoading(true);
    try {
      const next = await getStudioRun(runId);
      if (!aliveRef.current) return;
      setRun(next);
      if (detail) {
        const hash = `#/breakdown/work/${detail.work.id}/run/${runId}`;
        if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
      }
      setHighlightQuote('');
      setImageFocus('');
      setCommentFocus('');
      setVideoSeek(null);
      setShowCurrent(false);
      const hasBody = next.snapshotMaterials.some((m) => m.kind === 'body' && m.text);
      const hasImages = next.snapshotMaterials.some((m) => ['image', 'cover'].includes(m.kind));
      const hasVideo = next.snapshotMaterials.some((m) => m.kind === 'video');
      const hasComments = next.snapshotMaterials.some((m) => m.kind === 'comments');
      setLeftTab(hasBody ? 'body' : hasImages ? 'images' : hasVideo ? 'video' : hasComments ? 'comments' : 'body');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '运行记录加载失败', true);
    } finally {
      if (aliveRef.current) setRunLoading(false);
    }
  };

  const closeDetail = () => {
    setSelectedId('');
    setDetail(null);
    setRun(null);
    setMoreOpen(false);
    setCompareOpen(false);
    setExportOpen(false);
    window.history.replaceState(null, '', '#/breakdown');
    void loadList(false);
  };

  const refresh = async () => {
    if (!selectedId) { await loadList(true); return; }
    await openWork(selectedId, run?.run.id);
  };

  const viewMaterials = useMemo(
    () => (showCurrent ? detail?.materials || [] : run?.snapshotMaterials || detail?.materials || []),
    [showCurrent, detail, run]);

  const quotes = useMemo(() => (highlightQuote ? [highlightQuote] : []), [highlightQuote]);

  useEffect(() => {
    if (!highlightQuote) return;
    const timer = window.setTimeout(() => {
      const mark = leftPaneRef.current?.querySelector('mark');
      mark?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [highlightQuote, leftTab]);

  useEffect(() => {
    if (videoSeek === null || !videoRef.current) return;
    videoRef.current.currentTime = videoSeek;
    void videoRef.current.play().catch(() => {});
  }, [videoSeek, leftTab]);

  const focusEvidenceDetail = (ev: StudioEvidence) => {
    if (!ev) return;
    setHighlightQuote(ev.quote);
    // 窄屏是「原作 / 分析」二选一：点引用先把原作切回来，否则高亮发生在看不见的栏里
    if (window.innerWidth <= 1100) setMobilePane('origin');
    const material = viewMaterials.find((m) => m.id === ev.materialId);
    const kind = material?.kind || ev.kind;
    if (kind === 'image' || kind === 'cover') {
      setLeftTab('images');
      setImageFocus(ev.materialId);
    } else if (kind === 'video') {
      setLeftTab('video');
      if (ev.locator.timecode !== undefined) setVideoSeek(ev.locator.timecode);
    } else if (kind === 'comments') {
      setLeftTab('comments');
      setCommentFocus(ev.locator.commentId || '');
    } else if (kind === 'metrics') {
      setLeftTab('metrics');
    } else if (kind === 'persona') {
      setLeftTab('persona');
    } else {
      setLeftTab('body');
    }
  };

  const focusEvidence = (finding: StudioFinding, index: number) => {
    const ev = finding.evidence[index];
    if (ev) focusEvidenceDetail(ev);
  };

  const focusCardEvidence = (ev: StudioCardEvidence) => {
    focusEvidenceDetail(ev);
  };

  const rerunItem = async (item: StudioRunItem) => {
    if (!run) return;
    if (run.run.settings.engine === 'agent') {
      const ok = window.confirm(
        `重新分析「${item.label}」会再次调用模型（产生 Token 消耗），并仅重跑这一项。\n确认继续？`,
      );
      if (!ok) return;
    }
    setBusy(`rerun-${item.dimensionId}`);
    try {
      const next = await rerunStudioItem(run.run.id, item.dimensionId);
      setRun(next);
      showToast(`已单独重跑「${item.label}」`);
      await refresh();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重跑失败', true);
    } finally {
      setBusy('');
    }
  };

  const retryAffected = async () => {
    if (!run || !detail?.impact.affected.length) return;
    if (run.run.settings.engine === 'agent') {
      const labels = detail.impact.affected.map((x) => x.label).join('、');
      const ok = window.confirm(
        `将用当前材料重新分析以下维度：${labels}。\n会再次调用模型并产生 Token 消耗，确认继续？`,
      );
      if (!ok) return;
    }
    setBusy('impact');
    try {
      const next = await retryStudioRun(run.run.id, {
        dimensions: detail.impact.affected.map((x) => x.id),
        useCurrentMaterials: true,
      });
      setRun(next);
      showToast('已用当前材料重跑受影响项');
      await refresh();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重跑失败', true);
    } finally {
      setBusy('');
    }
  };

  const saveBody = async () => {
    if (!detail || !bodyDraft.trim()) return;
    setBusy('body');
    try {
      await addStudioMaterial(detail.work.id, { kind: 'body', text: bodyDraft.trim() });
      setBodyOpen(false);
      setBodyDraft('');
      await openWork(detail.work.id, run?.run.id);
      setShowCurrent(true);
      setLeftTab('body');
      showToast('正文已保存；旧运行仍保留旧快照，可用当前材料继续分析');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存失败', true);
    } finally {
      setBusy('');
    }
  };

  const copyReport = async () => {
    if (!detail || !run) return;
    setBusy('report');
    try {
      const report = await exportStudioReport(detail.work.id, run.run.id);
      await navigator.clipboard.writeText(report.markdown);
      showToast('报告 Markdown 已复制');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '复制失败', true);
    } finally {
      setBusy('');
    }
  };

  const downloadReport = async () => {
    if (!detail || !run) return;
    setBusy('download');
    try {
      const report = await exportStudioReport(detail.work.id, run.run.id);
      downloadText(report.filename, report.markdown);
      showToast('报告已导出');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '导出失败', true);
    } finally {
      setBusy('');
    }
  };

  const archiveWork = async () => {
    if (!detail) return;
    if (!window.confirm('归档这条作品？报告与材料都会保留，可在档案里再次打开。')) return;
    setBusy('archive');
    try {
      await patchStudioWork(detail.work.id, { status: 'archived', revision: detail.work.revision });
      showToast('已归档');
      closeDetail();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '归档失败', true);
    } finally {
      setBusy('');
    }
  };

  const openCompare = () => {
    if (!detail || detail.runs.length < 2) return;
    const right = run?.run.id || detail.runs[0].id;
    const left = detail.runs.find((r) => r.id !== right)?.id || detail.runs[1].id;
    setCompareLeft(left);
    setCompareRight(right);
    setCompareData(null);
    setCompareOpen(true);
  };

  const loadCompare = async () => {
    if (!detail || !compareLeft || !compareRight) return;
    setCompareLoading(true);
    try {
      const data = await compareStudioRuns(detail.work.id, compareLeft, compareRight);
      setCompareData(data);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '版本对比失败', true);
    } finally {
      setCompareLoading(false);
    }
  };

  useEffect(() => {
    if (compareOpen && compareLeft && compareRight) void loadCompare();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareOpen, compareLeft, compareRight]);

  const openExport = (finding: StudioFinding) => {
    setExportFinding(finding);
    setExportTitle(finding.topic?.title || finding.text.slice(0, 200));
    setExportNote(finding.topic
      ? `角度：${finding.topic.angle}\n依据：「${finding.topic.sourceQuote}」\n风险：${finding.topic.risk}`
      : `依据：「${finding.evidence[0]?.quote || ''}」\n${finding.limitations || ''}`);
    setExportTarget(finding.topic ? 'ideas' : 'review_notes');
    setExportResult(null);
    setExportOpen(true);
  };

  const submitExport = async () => {
    if (!run || !exportFinding || !exportTitle.trim()) return;
    setExporting(true);
    try {
      const result = await exportStudioFinding(run.run.id, {
        finding_id: exportFinding.id,
        target: exportTarget,
        title: exportTitle.trim(),
        note: exportNote,
      });
      setExportResult(result);
      if (detail) {
        const res = await listStudioWorkExports(detail.work.id);
        setExports(res.items);
      }
      if (result.status === 'delivered') showToast(result.already ? '之前已经存过这条' : '已写入选题库');
      else if (result.status === 'pending_transfer') showToast('目标暂不可写，已放入待转存');
      else showToast(result.error || '写入失败，输入已保留', true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '转存失败', true);
    } finally {
      setExporting(false);
    }
  };

  const handleExportIdea = async (idea: StudioResultIdea) => {
    if (!run) return;
    setBusy(`idea-${idea.id}`);
    try {
      const result = await exportStudioIdea(run.run.id, { idea_id: idea.id, title: idea.title });
      if (detail) {
        const res = await listStudioWorkExports(detail.work.id);
        setExports(res.items);
      }
      showToast(result.already ? '之前已经存过这条 idea' : '已送入选题库');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '送入选题库失败', true);
    } finally {
      setBusy('');
    }
  };

  const exportedIdeaIds = useMemo(
    () => exports
      .filter((item) => item.target === 'ideas' && item.status === 'delivered')
      .map((item) => String((item.payload as Record<string, unknown>)?.cardIdeaId || ''))
      .filter(Boolean),
    [exports],
  );

  const retryPending = async (item: StudioExport) => {
    setBusy(`export-${item.id}`);
    try {
      const res = await retryStudioExport(item.id);
      if (detail) {
        const list = await listStudioWorkExports(detail.work.id);
        setExports(list.items);
      }
      showToast(res.status === 'delivered' ? '已重新写入' : (res.message || '目标仍不可写'), res.status !== 'delivered');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重试失败', true);
    } finally {
      setBusy('');
    }
  };

  // ---------- 列表 ----------
  if (!selectedId) {
    return (
      <div className={cx('archiveWrap')}>
        <div className={cx('toolbar')}>
          <label className={cx('searchBox')}>
            <IconSearch size={14} />
            <input value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder="搜标题、作者、链接或分享原文" aria-label="搜索拆解档案" />
          </label>
          <select className={cx('field compact')} value={platform} onChange={(event) => setPlatform(event.target.value)} aria-label="平台">
            <option value="">全部平台</option>
            {['小红书', '抖音', 'B站', '微博', '知乎', '公众号'].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <select className={cx('field compact')} value={planFilter} onChange={(event) => setPlanFilter(event.target.value)} aria-label="方案">
            <option value="">全部方案</option>
            {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
          </select>
          <select className={cx('field compact')} value={sort} onChange={(event) => setSort(event.target.value)} aria-label="排序">
            <option value="recent">最近更新</option>
            <option value="oldest">最早更新</option>
          </select>
          <button className={cx('btn btn-sm btn-ghost')} onClick={() => void loadList(true)}>刷新</button>
        </div>

        <div className={cx('filterChips')}>
          <button className={cx('chip', !stateFilter && !coverage && 'active')}
            onClick={() => { setStateFilter(''); setCoverage(''); }}>全部 {items.length}</button>
          <span className={cx('chipGroupLabel')}>状态</span>
          {['已完成', '部分成功', '执行失败', '待补正文', '待分析'].map((label) => (
            <button key={label} className={cx('chip', stateFilter === label && 'active')}
              onClick={() => setStateFilter(stateFilter === label ? '' : label)}>{label}</button>
          ))}
          <span className={cx('chipGroupLabel')}>材料</span>
          {([['title', '仅标题'], ['body', '有正文'], ['graphic', '图文'], ['video', '视频'], ['missing', '待补料']] as [string, string][]).map(([key, label]) => (
            <button key={key} className={cx('chip', coverage === key && 'active')}
              onClick={() => setCoverage(coverage === key ? '' : key)}>{label}</button>
          ))}
          <button className={cx('chip', pendingOnly && 'active')} onClick={() => setPendingOnly((v) => !v)}>
            待转存 {exports.length || ''}
          </button>
          <span className={cx('filterCount')}>共 {items.length} 条 · {sort === 'recent' ? '最近更新' : '最早更新'}</span>
        </div>

        {loading && <div className={cx('centerState')}><div className={cx('spinner')} /> 加载档案…</div>}
        {!loading && loadError && (
          <div className={cx('noticeError')}>
            <IconAlert size={14} /> {loadError}
            <button className={cx('btn btn-sm')} onClick={() => void loadList(true)}>重试</button>
          </div>
        )}
        {!loading && !loadError && items.length === 0 && (
          <div className={cx('emptyBox')}>
            <IconArchive size={26} />
            <h3>还没有拆解档案</h3>
            <p>从「新建拆解」粘贴一条作品开始；只有标题也能先拆标题。</p>
          </div>
        )}
        {!loading && items.length > 0 && (
          <div className={cx('archiveList')}>
            {items.map((item) => (
              <button key={item.id} className={cx('archiveRow')} onClick={() => void openWork(item.id)}>
                <div className={cx('archiveMain')}>
                  <strong>{item.title}</strong>
                  <span className={cx('archiveMeta')}>
                    {item.platform || '平台未识别'}
                    {item.author ? ` · ${item.author}` : ''}
                    {' · '}{item.scopeLabel}
                    {' · '}{item.runCount} 次运行
                  </span>
                </div>
                <div className={cx('archiveSide')}>
                  <span className={cx('stateBadge', `tone-${statusTone(item.stateLabel.includes('已完成') ? 'success' : item.stateLabel.includes('失败') ? 'failed' : item.stateLabel.includes('待') ? 'pending' : 'partial')}`)}>
                    {item.stateLabel}
                  </span>
                  <span className={cx('mutedText')}>{fmtTime(item.updatedAt)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---------- 详情 ----------
  const snapshotMaterials = run?.snapshotMaterials || detail?.materials || [];
  const currentMaterials = detail?.materials || [];
  const title = (showCurrent ? currentMaterials : snapshotMaterials).find((m) => m.kind === 'title');
  const body = (showCurrent ? currentMaterials : snapshotMaterials).find((m) => m.kind === 'body');
  const images = materialsOf(showCurrent ? currentMaterials : snapshotMaterials, 'image');
  const cover = materialOf(showCurrent ? currentMaterials : snapshotMaterials, 'cover');
  const video = materialOf(showCurrent ? currentMaterials : snapshotMaterials, 'video');
  const transcript = materialOf(showCurrent ? currentMaterials : snapshotMaterials, 'transcript');
  const comments = materialOf(showCurrent ? currentMaterials : snapshotMaterials, 'comments');
  const metrics = materialOf(showCurrent ? currentMaterials : snapshotMaterials, 'metrics');
  const personaMat = materialOf(showCurrent ? currentMaterials : snapshotMaterials, 'persona');
  const share = (showCurrent ? currentMaterials : snapshotMaterials).find((m) => m.kind === 'note');
  const pendingExports = exports.filter((item) => item.status === 'pending_transfer' || item.status === 'failed');
  const stale = Boolean(run && detail?.impact.affected.length);

  return (
    <div className={cx('detailWrap')}>
      <header className={cx('detailHead')}>
        <button className={cx('btn btn-sm btn-ghost')} onClick={closeDetail}><IconChevron size={13} /> 返回档案</button>
        <div className={cx('detailTitleWrap')}>
          <h2 className={cx('detailTitle')}>{detail?.work.title || '加载中…'}</h2>
          <p className={cx('detailMeta')}>
            {detail?.work.platform || '平台未识别'}
            {detail?.work.author ? ` · ${detail.work.author}` : ''}
            {' · '}{detail?.work.scopeLabel}
            {(run?.skill?.displayName || run?.skill?.name)
              ? ` · Skill：${run.skill?.displayName || run.skill?.name}` : ''}
            {run ? ` · 运行 ${fmtTime(run.run.createdAt)}` : ''}
          </p>
        </div>
        <div className={cx('headActions')}>
          {run && detail && detail.runs.length > 1 && (
            <button className={cx('btn btn-sm')} onClick={openCompare}><IconChevron size={12} /> 版本对比</button>
          )}
          {run && (
            <select className={cx('field compact')} value={run.run.id}
              onChange={(event) => void loadRun(event.target.value)} aria-label="选择版本">
              {(detail?.runs || []).map((item, index) => (
                <option key={item.id} value={item.id}>
                  v{detail ? detail.runs.length - index : index + 1} · {item.statusLabel} · {fmtTime(item.createdAt)}
                </option>
              ))}
            </select>
          )}
          {detail && (
            <button className={cx('btn btn-sm btn-ghost')} onClick={() => onContinue(detail.work.id)}>
              <IconEdit size={12} /> 继续分析
            </button>
          )}
          <div className={cx('menuWrap')}>
            <button className={cx('btn btn-sm btn-ghost')} aria-label="更多操作" onClick={() => setMoreOpen((v) => !v)}>
              <IconDots size={15} />
            </button>
            {moreOpen && (
              <div className={cx('menu')} role="menu">
                <button role="menuitem" onClick={() => { setMoreOpen(false); setExecOpen(true); }}>
                  <IconFile size={13} /> 执行详情
                </button>
                <button role="menuitem" onClick={() => { setMoreOpen(false); void copyReport(); }} disabled={!run}>
                  <IconCopy size={13} /> 复制全文
                </button>
                <button role="menuitem" onClick={() => { setMoreOpen(false); void downloadReport(); }} disabled={!run}>
                  <IconSave size={13} /> 导出 Markdown
                </button>
                <button role="menuitem" onClick={() => { setMoreOpen(false); void refresh(); }}>
                  <IconRefresh size={13} /> 刷新
                </button>
                <button role="menuitem" className={cx('dangerItem')} onClick={() => { setMoreOpen(false); void archiveWork(); }}>
                  <IconArchive size={13} /> 归档作品
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {detailLoading && <div className={cx('centerState')}><div className={cx('spinner')} /> 加载档案…</div>}
      {!detailLoading && detailError && <div className={cx('noticeError')}><IconAlert size={14} /> {detailError}</div>}

      {!detailLoading && detail && run && (
        <div className={cx('mobilePaneSwitch')} role="tablist" aria-label="原作或分析">
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'origin'}
            className={cx('mobilePaneBtn', mobilePane === 'origin' && 'isActive')}
            onClick={() => setMobilePane('origin')}
          >
            原作
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'analysis'}
            className={cx('mobilePaneBtn', mobilePane === 'analysis' && 'isActive')}
            onClick={() => setMobilePane('analysis')}
          >
            分析
          </button>
        </div>
      )}

      {!detailLoading && detail && run && (
        <div className={cx('detailGrid')} data-pane={mobilePane}>
          <section className={cx('originPane')} aria-label="原作与材料">
            <div className={cx('paneHead')}>
              <div className={cx('leftTabs')} role="tablist" aria-label="原作材料">
                {([['body', '正文'], ['images', '图组'], ['video', '视频'], ['comments', '评论'], ['metrics', '数据'], ['persona', '画像']] as [LeftTab, string][]).map(([key, label]) => (
                  <button key={key} role="tab" aria-selected={leftTab === key}
                    className={cx('leftTab', leftTab === key && 'isActive')}
                    onClick={() => setLeftTab(key)}>{label}</button>
                ))}
              </div>
              <button className={cx('linkButton')} onClick={() => setShowCurrent((v) => !v)}>
                {showCurrent ? '看本次快照' : '看当前材料'}
              </button>
            </div>
            {!showCurrent && run.snapshotMaterials.length > 0 && (
              <p className={cx('snapshotNotice')}>左侧是这次运行的原始快照；补料后旧引用仍指向旧正文。</p>
            )}
            <div className={cx('originBody')} ref={leftPaneRef}>
              {leftTab === 'body' && (
                <>
                  {title && (
                    <div className={cx('originBlock')}>
                      <span className={cx('originLabel')}>标题</span>
                      <HighlightText text={title.text} quotes={quotes} />
                    </div>
                  )}
                  {body && body.text ? (
                    <div className={cx('originBlock')}>
                      <span className={cx('originLabel')}>正文 · {body.sourceLabel} · {body.textChars} 字</span>
                      <HighlightText text={body.text} quotes={quotes} />
                    </div>
                  ) : (
                    <div className={cx('missingBox')}>
                      <div>
                        <strong>本次运行没有正文</strong>
                        <p>{body?.meta.reason || '只有标题时，报告只会分析标题，不会编正文。'}</p>
                      </div>
                      <button className={cx('btn btn-sm')} onClick={() => setBodyOpen((v) => !v)}>补充正文</button>
                    </div>
                  )}
                  {bodyOpen && (
                    <div className={cx('inlineEditor')}>
                      <textarea className={cx('field')} rows={6} value={bodyDraft}
                        onChange={(event) => setBodyDraft(event.target.value)}
                        placeholder="粘贴正文；保存后新材料只影响之后的运行。" />
                      <div className={cx('headActions')}>
                        <button className={cx('btn btn-sm btn-primary')} disabled={!bodyDraft.trim() || busy === 'body'} onClick={() => void saveBody()}>保存正文</button>
                        <button className={cx('btn btn-sm btn-ghost')} onClick={() => setBodyOpen(false)}>取消</button>
                      </div>
                    </div>
                  )}
                  {transcript && (
                    <div className={cx('originBlock')}>
                      <span className={cx('originLabel')}>转写/字幕 · {transcript.meta.segments?.length || 0} 段</span>
                      <HighlightText text={transcript.text} quotes={quotes} />
                    </div>
                  )}
                  {share && (
                    <details className={cx('details')}>
                      <summary>分享原文</summary>
                      <pre className={cx('pre')}>{share.text}</pre>
                    </details>
                  )}
                </>
              )}

              {leftTab === 'images' && (
                <>
                  {!cover && images.length === 0 && (
                    <div className={cx('emptyBox small')}><IconImage size={22} /><p>这次运行没有图组或封面。</p></div>
                  )}
                  <div className={cx('imageGrid large')}>
                    {[cover, ...images].filter(Boolean).map((image, index) => (
                      <figure key={image!.id} className={cx('imageTile', imageFocus === image!.id && 'isFocused')}>
                        <img src={image!.url} alt={image!.title || `图 ${index}`} />
                        <figcaption>
                          <span>{image!.kind === 'cover' ? '封面' : `第 ${index} 张`}</span>
                          <span>{image!.meta.width}×{image!.meta.height}</span>
                        </figcaption>
                        {image!.text && <HighlightText text={image!.text} quotes={quotes} className={cx('tileText')} />}
                      </figure>
                    ))}
                  </div>
                </>
              )}

              {leftTab === 'video' && (
                <>
                  {video ? (
                    <>
                      <video ref={videoRef} className={cx('videoPlayer')} controls preload="metadata" src={video.url} />
                      <div className={cx('detailMeta')}>
                        {video.meta.duration ? `${fmtSeconds(video.meta.duration)} · ` : ''}
                        {video.meta.has_audio ? '有音轨' : '无音轨（不做声音结论）'}
                      </div>
                      <div className={cx('frameStrip')}>
                        {(video.frames || []).map((frame) => (
                          <figure key={frame.url || frame.time}>
                            <img src={frame.url} alt={`关键帧 ${frame.time}s`} />
                            <figcaption>{frame.time?.toFixed(1)}s</figcaption>
                          </figure>
                        ))}
                      </div>
                      {transcript?.meta.segments?.length ? (
                        <ol className={cx('segmentList')}>
                          {transcript.meta.segments.map((segment, index) => (
                            <li key={`${segment.start}-${index}`}>
                              <button className={cx('linkButton')} onClick={() => setVideoSeek(segment.start)}>
                                {fmtSeconds(segment.start)}
                              </button>
                              <span>{segment.text}</span>
                            </li>
                          ))}
                        </ol>
                      ) : <p className={cx('mutedText')}>没有字幕/转写；可以上传 SRT 或在新建页开始本地转写。</p>}
                    </>
                  ) : <div className={cx('emptyBox small')}><IconVideo size={22} /><p>这次运行没有视频。</p></div>}
                </>
              )}

              {leftTab === 'comments' && (
                <>
                  {comments?.meta.comments?.length ? (
                    <>
                      <p className={cx('mutedText')}>样本 {comments.meta.sample_size} 条 · {comments.meta.sampling}</p>
                      <ul className={cx('commentList large')}>
                        {comments.meta.comments.map((comment) => (
                          <li key={comment.id} id={`comment-${comment.id}`}
                            className={cx(commentFocus === comment.id && 'isFocused')}>
                            <span>{comment.parent && '↳ 回复 · '}{comment.author ? '作者' : comment.user || '匿名'}{comment.likes != null ? ` · ${comment.likes} 赞` : ''}</span>
                            <p>{comment.text}</p>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <div className={cx('emptyBox small')}><p>这次运行没有评论样本。缺评论时报告只谈作者引导。</p></div>
                  )}
                </>
              )}

              {leftTab === 'metrics' && (
                <>
                  {metrics?.meta.values ? (
                    <>
                      <div className={cx('metricGrid large')}>
                        {Object.entries({...metrics.meta.values, ...metrics.meta.derived}).map(([key, value]) => (
                          <div key={key}><span>{metricNames[key] || key}</span><strong>{metrics.meta.derived?.[key] != null && metrics.meta.window?.includes('约数') ? '≈' : ''}{metrics.meta.labels?.[key] ?? value}</strong></div>
                        ))}
                      </div>
                      <dl className={cx('metaList')}>
                        <div><dt>采样时间</dt><dd>{metrics.meta.sampled_at || '未提供'}</dd></div>
                        <div><dt>口径</dt><dd>{metrics.meta.window || '未提供'}</dd></div>
                        <div><dt>基线样本量</dt><dd>{metrics.meta.baseline_sample_size || '未提供'}</dd></div>
                        <div><dt>基线</dt><dd>{metrics.meta.baseline && Object.keys(metrics.meta.baseline).length
                          ? JSON.stringify(metrics.meta.baseline) : '未提供'}</dd></div>
                      </dl>
                    </>
                  ) : <div className={cx('emptyBox small')}><p>这次运行没有指标。无可比样本时报告不会判定「爆款」。</p></div>}
                </>
              )}

              {leftTab === 'persona' && (
                <>
                  {personaMat ? (
                    <>
                      <p className={cx('mutedText')}>画像「{String(personaMat.meta.name || personaMat.title)}」· {Object.keys(personaMat.meta.fields || {}).length} 个字段</p>
                      <HighlightText text={personaMat.text} quotes={quotes} />
                    </>
                  ) : <div className={cx('emptyBox small')}><p>这次运行没有引用画像。</p></div>}
                </>
              )}
            </div>
          </section>

          <section className={cx('analysisPane')} aria-label="分析报告">
            {!stale && detail?.impact.changed.length > 0 && (
              <div className={cx('pendingBanner')}>
                <div>
                  <strong>材料已更新</strong>
                  <p>当前运行没有用到这些材料的维度；如需研究新增内容，可用当前材料继续分析。</p>
                </div>
                <button className={cx('btn btn-sm')} onClick={() => onContinue(detail.work.id)}>
                  继续分析
                </button>
              </div>
            )}
            {stale && (
              <div className={cx('impactBanner')}>
                <div>
                  <strong>材料已更新，以下结论可能过时</strong>
                  <p>{detail?.impact.affected.map((item) => item.label).join('、')} 受影响。</p>
                </div>
                <button className={cx('btn btn-sm')} disabled={busy === 'impact'} onClick={() => void retryAffected()}>
                  {run?.run.settings.engine === 'agent' && <AiMark />} 只重跑受影响项
                </button>
              </div>
            )}
            {pendingExports.length > 0 && (
              <div className={cx('pendingBanner')}>
                <div>
                  <strong>{pendingExports.length} 条成果还在待转存</strong>
                  <p>目标模块尚未接通；输入与出处已保留，可重试或导出。</p>
                </div>
                <button className={cx('btn btn-sm')} onClick={() => setPendingOnly(true)}>查看</button>
              </div>
            )}

            {runLoading && <div className={cx('centerState small')}><div className={cx('spinner')} /> 加载运行…</div>}
            {!runLoading && run && (
              <BreakdownResultView
                result={run.result}
                onFocusEvidence={focusCardEvidence}
                onExportIdea={handleExportIdea}
                exportedIdeaIds={exportedIdeaIds}
                busyIdeaId={busy.startsWith('idea-') ? busy.slice(5) : ''}
              />
            )}

            <details className={cx('detailedPool')}>
              <summary>
                <span>详细分析 / 证据池</span>
                <span className={cx('mutedText')}>{run?.findings.length || 0} 条发现 · {run ? runStatusLabel(run.run.status) : ''}</span>
              </summary>
              <div className={cx('dimDirectory')}>
                <span className={cx('sectionLabel')}>维度目录</span>
                <div className={cx('dimChips')}>
                  {(run?.items || []).map((item) => (
                    <button key={item.dimensionId}
                      className={cx('dimChip', `dim-${item.status}`)}
                      title={`${item.label} · ${item.statusLabel}`}
                      onClick={() => document.getElementById(`dim-${item.dimensionId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
                      <span className={cx('dimDot')} aria-hidden="true" />
                      {item.label}
                      <span className={cx('dimCount')}>{item.findings.length || item.statusLabel}</span>
                    </button>
                  ))}
                </div>
              </div>

              {!runLoading && (!run || run.findings.length === 0) && (
                <div className={cx('emptyBox small')}>
                  <p>这次运行还没有可展示的发现。</p>
                  <button className={cx('btn btn-sm')} onClick={() => { if (detail) onContinue(detail.work.id); }}>
                    去补材料/重跑
                  </button>
                </div>
              )}

              <div className={cx('reportSections')}>
                {(run?.items || []).map((item) => {
                  const split = splitFindings(item.findings);
                  return (
                    <section key={item.dimensionId} id={`dim-${item.dimensionId}`} className={cx('reportSection')}>
                      <div className={cx('sectionHead')}>
                        <div>
                          <h3>{item.label}</h3>
                          <span className={cx('mutedText')}>
                            {item.statusLabel}{item.repaired ? ' · 做过一次证据修复' : ''}
                          </span>
                        </div>
                        <div className={cx('headActions')}>
                          {['done', 'failed'].includes(item.status) && (
                            <button className={cx('btn btn-sm btn-ghost')} disabled={busy === `rerun-${item.dimensionId}`}
                              onClick={() => void rerunItem(item)}>
                              {run.run.settings.engine === 'agent' ? <AiMark /> : <IconRefresh size={12} />} 重新分析本项
                            </button>
                          )}
                          <button className={cx('btn btn-sm btn-ghost')} onClick={() => void navigator.clipboard.writeText(
                            item.findings.map((f) => `${f.text}\n依据：${f.evidence.map((e) => e.quote).join(' / ')}`).join('\n\n'),
                          ).then(() => showToast('已复制本项')).catch(() => showToast('复制失败', true))}>
                            <IconCopy size={12} /> 复制
                          </button>
                        </div>
                      </div>
                      {item.status === 'blocked' && (
                        <div className={cx('blockedBox')}>
                          <IconAlert size={14} />
                          <div>
                            <strong>缺材料，本项没有生成结论</strong>
                            <p>{item.missing.length ? `需要：${item.missing.join('、')}` : '材料不足'}</p>
                            <button className={cx('linkButton')} onClick={() => { if (detail) onContinue(detail.work.id); }}>
                              去补充材料
                            </button>
                          </div>
                        </div>
                      )}
                      {item.status === 'failed' && (
                        <div className={cx('noticeError')}>
                          <strong>本项失败：</strong>{item.error || '没有拿到具体原因'}
                          <button className={cx('btn btn-sm')} onClick={() => void rerunItem(item)}>{run.run.settings.engine === 'agent' && <AiMark />} 重试</button>
                        </div>
                      )}
                      {item.note && <p className={cx('sectionNote')}>{item.note}</p>}
                      {split.core.map((finding) => (
                        <FindingBlock key={finding.id} finding={finding} onFocus={focusEvidence}
                          ai={run.run.settings.engine === 'agent'} onRerun={() => void rerunItem(item)} onExport={() => openExport(finding)}
                          onCopy={() => void navigator.clipboard.writeText(finding.text)
                            .then(() => showToast('已复制发现')).catch(() => showToast('复制失败', true))} />
                      ))}
                      {split.limitations.length > 0 && (
                        <details className={cx('sectionLimitations')}>
                          <summary>局限说明 / 待验证假设（已降级 · {split.limitations.length}）</summary>
                          {split.limitations.map((finding) => (
                            <FindingBlock key={finding.id} finding={finding} onFocus={focusEvidence}
                              ai={run.run.settings.engine === 'agent'} onRerun={() => void rerunItem(item)} onExport={() => openExport(finding)}
                              onCopy={() => void navigator.clipboard.writeText(finding.text)
                                .then(() => showToast('已复制发现')).catch(() => showToast('复制失败', true))} />
                          ))}
                        </details>
                      )}
                      {item.findings.length === 0 && item.status === 'done' && (
                        <p className={cx('mutedText')}>本项没有产出发现，但材料可读；可以单独重跑。</p>
                      )}
                    </section>
                  );
                })}
              </div>
            </details>
          </section>
        </div>
      )}

      {selectedId && !detailLoading && detail && !run && (
        <div className={cx('emptyBox')}>
          <IconFile size={26} />
          <h3>这条作品还没有分析</h3>
          <p>材料已保存。先补正文/评论，或直接开一次分析。</p>
          <button className={cx('btn btn-primary')} onClick={() => onContinue(detail.work.id)}>去新建拆解</button>
        </div>
      )}

      <Drawer open={execOpen} onClose={() => setExecOpen(false)} title="执行详情"
        description="配置值与实际值分开记录；未知就写未提供。"
        width={600}>
        {run ? (
          <>
            <dl className={cx('metaList')}>
              <div><dt>运行</dt><dd>{run.run.id}</dd></div>
              <div><dt>状态</dt><dd>{run.run.statusLabel} · {run.run.phase}</dd></div>
              <div><dt>父运行</dt><dd>{run.run.parentRunId || '无'}</dd></div>
              <div><dt>创建</dt><dd>{fmtDateTime(run.run.createdAt)}</dd></div>
              <div><dt>开始</dt><dd>{fmtDateTime(run.run.startedAt)}</dd></div>
              <div><dt>结束</dt><dd>{fmtDateTime(run.run.finishedAt)}</dd></div>
              <div><dt>画像</dt><dd>{run.run.persona || '未引用'}</dd></div>
              <div><dt>实际用量</dt><dd><pre className={cx('pre')}>{JSON.stringify(run.run.usage, null, 2)}</pre></dd></div>
              <div><dt>引擎</dt><dd><pre className={cx('pre')}>{JSON.stringify(run.run.engine, null, 2)}</pre></dd></div>
            </dl>
            <details className={cx('details')} open>
              <summary>业务提示词快照</summary>
              <pre className={cx('promptPreview')}>{run.prompt}</pre>
            </details>
            <details className={cx('details')}>
              <summary>本次材料快照（{run.snapshotMaterials.length} 项）</summary>
              <ul className={cx('plainList')}>
                {run.snapshotMaterials.map((material) => (
                  <li key={material.id}>
                    <strong>{material.label}</strong> · {material.sourceLabel} · v{material.version} · {material.textChars} 字
                  </li>
                ))}
              </ul>
            </details>
          </>
        ) : <p>没有运行记录。</p>}
      </Drawer>

      <Drawer open={compareOpen} onClose={() => setCompareOpen(false)} title="版本对比"
        description="强调新增材料、变化结论和失效引用；旧快照仍能还原当时证据。"
        width={720}>
        {detail && detail.runs.length > 1 && (
          <>
            <div className={cx('personaRow')}>
              <select className={cx('field')} value={compareLeft} onChange={(event) => setCompareLeft(event.target.value)} aria-label="左侧版本">
                {detail.runs.map((item) => <option key={item.id} value={item.id}>左：{item.statusLabel} · {fmtTime(item.createdAt)}</option>)}
              </select>
              <select className={cx('field')} value={compareRight} onChange={(event) => setCompareRight(event.target.value)} aria-label="右侧版本">
                {detail.runs.map((item) => <option key={item.id} value={item.id}>右：{item.statusLabel} · {fmtTime(item.createdAt)}</option>)}
              </select>
            </div>
            {compareLoading && <div className={cx('centerState small')}><div className={cx('spinner')} /> 对比中…</div>}
            {compareData && (
              <>
                <div className={cx('compareStats')}>
                  <div><strong>{compareData.summary.addedMaterials}</strong><span>新增材料</span></div>
                  <div><strong>{compareData.summary.changedMaterials}</strong><span>修改材料</span></div>
                  <div><strong>{compareData.summary.addedFindings}</strong><span>新增结论</span></div>
                  <div><strong>{compareData.summary.removedFindings}</strong><span>移除结论</span></div>
                </div>
                {compareData.materials.changed.length > 0 && (
                  <div className={cx('compareBlock')}>
                    <h4>材料变化</h4>
                    {compareData.materials.changed.map((m) => <p key={m.id}>{m.label} · v{m.version} · {m.textChars} 字</p>)}
                  </div>
                )}
                <div className={cx('compareBlock')}>
                  <h4>维度状态</h4>
                  <table className={cx('compareTable')}>
                    <thead><tr><th>维度</th><th>左</th><th>右</th><th>发现数</th></tr></thead>
                    <tbody>
                      {compareData.dimensions.map((dim) => (
                        <tr key={dim.id}>
                          <td>{dim.label}</td>
                          <td>{itemStatusLabel(dim.leftStatus)}</td>
                          <td>{itemStatusLabel(dim.rightStatus)}</td>
                          <td>{dim.leftFindings} → {dim.rightFindings}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className={cx('compareBlock')}>
                  <h4>新增结论（{compareData.findings.added.length}）</h4>
                  {compareData.findings.added.slice(0, 8).map((f) => (
                    <p key={f.id}><KindBadge kind={f.kind} /> {f.text}</p>
                  ))}
                  {compareData.findings.added.length === 0 && <p className={cx('mutedText')}>没有新增结论。</p>}
                </div>
                <div className={cx('compareBlock')}>
                  <h4>移除/失效</h4>
                  {compareData.findings.removed.slice(0, 6).map((f) => (
                    <p key={f.id} className={cx('mutedText')}>− {f.text}</p>
                  ))}
                  {[compareData.invalidCitations.left, compareData.invalidCitations.right].flat().slice(0, 6).map((item, index) => (
                    <p key={`${item.findingId}-${index}`} className={cx('noticeError')}>
                      失效引用：{item.text} · {item.reason}
                    </p>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </Drawer>

      <Drawer open={exportOpen} onClose={() => setExportOpen(false)} title="保存成果"
        description="可以改标题与备注；成功后保留真实去向与出处。"
        width={560}
        footer={(
          <div className={cx('headActions')}>
            <button className={cx('btn btn-primary')} disabled={exporting || !exportTitle.trim()} onClick={() => void submitExport()}>
              {exporting ? '保存中…' : '保存'}
            </button>
            <button className={cx('btn btn-ghost')} onClick={() => setExportOpen(false)}>关闭</button>
          </div>
        )}>
        {exportFinding && (
          <>
            <label className={cx('fieldLabel')}>目标</label>
            <select className={cx('field')} value={exportTarget} onChange={(event) => setExportTarget(event.target.value)}>
              {Object.entries(TARGET_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <label className={cx('fieldLabel')}>标题</label>
            <input className={cx('field')} value={exportTitle} onChange={(event) => setExportTitle(event.target.value)} />
            <label className={cx('fieldLabel')}>备注（角度、依据、来源会一并保留）</label>
            <textarea className={cx('field')} rows={6} value={exportNote} onChange={(event) => setExportNote(event.target.value)} />
            <p className={cx('hintText')}>来源：{detail?.work.url || '这条作品没有可公开链接'} · 回链：{detail ? `#/breakdown/work/${detail.work.id}` : ''}</p>
            {exportResult && (
              <div className={cx('exportResult', `tone-${statusTone(exportResult.status === 'delivered' ? 'success' : exportResult.status === 'pending_transfer' ? 'pending' : 'failed')}`)}>
                <strong>
                  {exportResult.status === 'delivered' ? (exportResult.already ? '之前已存过，未重复写入' : '已送达')
                    : exportResult.status === 'pending_transfer' ? '尚未送达，已加入待转存' : '写入失败'}
                </strong>
                <p>{exportResult.error || exportResult.message || '可回到报告继续编辑。'}</p>
                {exportResult.status === 'delivered' && exportTarget === 'ideas' && (
                  <button className={cx('btn btn-sm')} onClick={onOpenIdeas}>查看选题</button>
                )}
              </div>
            )}
          </>
        )}
      </Drawer>

      {pendingOnly && (
        <Drawer open={pendingOnly} onClose={() => setPendingOnly(false)} title="待转存与成果"
          description="目标模块尚未接通时，输入与出处保留在这里；接通后可重试。" width={620}>
          {exports.length === 0 && <p className={cx('mutedText')}>这条作品还没有转存记录。</p>}
          <ul className={cx('exportList')}>
            {exports.map((item) => (
              <li key={item.id}>
                <div>
                  <strong>{item.title || '未命名成果'}</strong>
                  <p>{item.targetLabel || TARGET_LABELS[item.target] || item.target} · {item.status}</p>
                  {item.error && <p className={cx('noticeError')}>{item.error}</p>}
                </div>
                {item.status !== 'delivered' && (
                  <button className={cx('btn btn-sm')} disabled={busy === `export-${item.id}`} onClick={() => void retryPending(item)}>
                    重试
                  </button>
                )}
                {item.status === 'delivered' && item.target === 'ideas' && (
                  <button className={cx('linkButton')} onClick={onOpenIdeas}>查看选题</button>
                )}
              </li>
            ))}
          </ul>
        </Drawer>
      )}
    </div>
  );
}

function FindingBlock({ ai, finding, onFocus, onRerun, onExport, onCopy }: {
  finding: StudioFinding;
  onFocus: (finding: StudioFinding, index: number) => void;
  ai: boolean;
  onRerun: () => void;
  onExport: () => void;
  onCopy: () => void;
}) {
  return (
    <article className={cx('findingCard')}>
      <div className={cx('findingTop')}>
        <KindBadge kind={finding.kind} />
        <div className={cx('findingActions')}>
          <button className={cx('linkButton')} onClick={onCopy}><IconCopy size={11} /> 复制</button>
          <button className={cx('linkButton')} onClick={onExport}><IconIdea size={11} /> 保存为…</button>
          <button className={cx('linkButton')} onClick={onRerun}>{ai ? <AiMark /> : <IconRefresh size={11} />} 重跑本项</button>
        </div>
      </div>
      <p className={cx('findingText')}>{finding.text}</p>
      {finding.topic && (
        <div className={cx('topicBox')}>
          <span>目标受众：{finding.topic.audience}</span>
          <span>角度：{finding.topic.angle}</span>
          <span>风险：{finding.topic.risk}</span>
        </div>
      )}
      <div className={cx('evidenceList')}>
        {finding.evidence.map((ev, index) => (
          <button key={ev.id} className={cx('evidenceQuote')} onClick={() => onFocus(finding, index)}>
            「{ev.quote}」<span>{evidenceLocatorLabel(ev)} · {ev.source}</span>
          </button>
        ))}
      </div>
      {finding.explanation && <p className={cx('findingExplain')}><b>解释：</b>{finding.explanation}</p>}
      {finding.limitations && <p className={cx('findingLimit')}><b>限制：</b>{finding.limitations}</p>}
      {finding.method && <p className={cx('findingMethod')}><b>方法：</b>{finding.method}</p>}
      {finding.repaired && <p className={cx('mutedText')}>证据校验时做过一次修复：{finding.repairs?.slice(0, 2).join('；')}</p>}
    </article>
  );
}
