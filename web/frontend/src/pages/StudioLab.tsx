/**
 * 创作 → 作品工作台（实验版） #/studioLab
 *
 * 独立实验入口：接收策划摘要 → 项目列表 → 母稿确认 → 派生平台版本 →
 * 分别制作和定稿 → 实验交付回执。
 *
 * 只读写独立实验库（localStorage + IndexedDB），不向正式内容目录、发布队列、
 * 账号状态或旧实验键回写；正式页面与旧路由保持原样。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import xhs from '../assets/platform/xiaohongshu.svg';
import ks from '../assets/platform/kuaishou.svg';
import wechat from '../assets/platform/wechat.svg';
import bilibili from '../assets/platform/bilibili.svg';
import zhihu from '../assets/platform/zhihu.svg';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Drawer from '../components/ui/Drawer';
import EmptyState from '../components/ui/EmptyState';
import Modal from '../components/ui/Modal';
import {
  IconAlert, IconCheck, IconFlask, IconPlus, IconRefresh, IconSearch,
} from '../components/icons';
import type { ContentDocument } from '../lib/api';
import {
  adoptSkillRun, canAdoptRunFor, cancelSkillRun, confirmMaster, countByPhase, countChars,
  createManualProject, createSkillRun, createVariant, defaultModeForSpec,
  deliverVariant, discardSkillRun, filterProjects, finalizeVariant, finishSkillRun,
  formatSpecLabel, masterDirty, masterInputRevision, modesForSpec, projectFromContent, projectProgress,
  receivePlan, receiptFileId, receiptsOf, SPEC_BY_ID, updateProject, variantInputRevision,
  VARIANT_STATUS_LABEL,
  type LabAssetRef, type LabFilter, type LabMode, type LabProject, type LabReceiptFile,
  type LabSkillRun, type LabTab, type LabVariant,
} from '../lib/studioLab';
import {
  assetToken, filesMatchAdapterOrder, readThroughLegacyAdapter,
} from '../lib/studioLabAdapter';
import { copyUrlIntoStore, getLabFile, putLabBlob } from '../lib/studioLabFiles';
import {
  buildDemoSkillCandidate, DEMO_RUN_DELAY_MS, seedMainSample, seedPosterSample,
  seedVariantFromSample, type DemoSkillDefinition,
} from '../lib/studioLabSample';
import {
  readLabView, readProjectLocation, useStudioLabStore, writeLabView, writeProjectLocation, type LabView,
} from '../lib/useStudioLabStore';
import ImportCopyDrawer from './studioLab/ImportCopyDrawer';
import MasterTab from './studioLab/MasterTab';
import ReceiveDrawer from './studioLab/ReceiveDrawer';
import { ReceiptDrawer } from './studioLab/Shared';
import VariantWorkbench from './studioLab/VariantWorkbench';
import styles from './StudioLab.module.css';

function listTime(iso: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  const now = new Date();
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60000);
  if (minutes >= 0 && minutes < 60) return minutes ? minutes + ' 分钟前' : '刚刚';
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return '今天 ' + time;
  const year = now.getFullYear();
  now.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return '昨天 ' + time;
  return date.toLocaleDateString('zh-CN', {
    year: date.getFullYear() === year ? undefined : 'numeric', month: 'short', day: 'numeric',
  });
}

function formatMoment(iso: string): string {
  if (!iso) return '未知';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '未知';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

const ORIGIN_LABEL: Record<string, string> = {
  sample: '示例策划',
  idea: '选题库',
  v1: '旧实验草稿',
  imported: '正式稿件副本',
  manual: '手工新建',
};

function originLabel(project: LabProject): string {
  return ORIGIN_LABEL[project.source.origin] ?? '手工新建';
}

const listHash = '#/studioLab';

function locationView(): LabView | null {
  const [base, page, projectId, section, version] = window.location.hash.split('/');
  if (base !== '#' || page !== 'studioLab' || !projectId) return null;
  try {
    return {
      view: 'project', projectId: decodeURIComponent(projectId),
      tab: section === 'variants' ? 'variants' : 'master',
      variantId: section === 'variants' ? decodeURIComponent(version || '') : '',
    };
  } catch {
    return null;
  }
}

function navigate(view: LabView | null) {
  const hash = view ? [listHash, encodeURIComponent(view.projectId), view.tab,
    ...(view.tab === 'variants' && view.variantId ? [encodeURIComponent(view.variantId)] : []),
  ].join('/') : listHash;
  if (window.location.hash !== hash) window.location.hash = hash;
}

export default function StudioLab({
  embedded = false,
  initialView = null,
}: {
  embedded?: boolean;
  initialView?: LabView | null;
} = {}) {
  const store = useStudioLabStore();
  const updateStore = store.update;
  const importV1Drafts = store.importV1;
  const refreshV1Drafts = store.refreshV1;
  const v1Error = store.v1.error;
  const [view, setView] = useState<LabView | null>(() => (embedded ? (initialView ?? null) : locationView()));

  const goView = useCallback((next: LabView | null) => {
    if (embedded) {
      setView(next);
      return;
    }
    navigate(next);
  }, [embedded]);

  useEffect(() => {
    if (embedded && initialView) setView(initialView);
  }, [embedded, initialView]);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<LabFilter>('all');
  const [sort, setSort] = useState<'updated' | 'name'>('updated');
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [sourceTab, setSourceTab] = useState<'manual' | 'ideas'>('manual');
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [selectedSpecs, setSelectedSpecs] = useState<string[]>([]);
  const [modeChoice, setModeChoice] = useState<Record<string, LabMode>>({});
  const [receiptId, setReceiptId] = useState('');
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [delivering, setDelivering] = useState(false);
  const [deliveryError, setDeliveryError] = useState('');
  const [notice, setNotice] = useState('');
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const noticeTimer = useRef<number | null>(null);
  const skillTimers = useRef<Record<string, number>>({});

  const pageRef = useRef<HTMLDivElement | null>(null);

  const notify = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 5000);
  }, []);

  useEffect(() => () => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
  }, []);

  useEffect(() => () => {
    for (const id of Object.keys(skillTimers.current)) window.clearTimeout(skillTimers.current[id]);
  }, []);

  useEffect(() => {
    if (embedded) return;
    const sync = () => {
      setView(locationView());
      setReceiptOpen(false);
      setRecordsOpen(false);
      setDeliveryOpen(false);
      setConfirmOpen(false);
      setReceiveOpen(false);
      setImportOpen(false);
      setNewOpen(false);
    };
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [embedded]);

  const selectedProject = view ? store.state.projects.find((item) => item.id === view.projectId) ?? null : null;
  const project = selectedProject?.archivedAt ? null : selectedProject;
  useEffect(() => {
    if (!selectedProject?.archivedAt) return;
    setFilter('archived');
    setQuery('');
    notify('该项目已归档，恢复后可继续编辑。');
    if (!embedded) window.history.replaceState(null, '', listHash);
    setView(null);
  }, [selectedProject, notify, embedded]);

  const activeTab: LabTab = view?.tab ?? project?.location.tab ?? 'master';
  const activeVariantId = project?.variants.find(item => item.id === view?.variantId)?.id
    || project?.variants.find(item => item.id === project.location.variantId)?.id
    || project?.variants.find((variant) => variant.status !== 'planned')?.id
    || project?.variants[0]?.id
    || '';
  const activeVariant = project?.variants.find((variant) => variant.id === activeVariantId) ?? null;
  useEffect(() => {
    if (!view || !project) return;
    const variantId = activeTab === 'variants' ? activeVariantId : '';
    writeLabView({ ...view, variantId });
    writeProjectLocation(project.id, { tab: activeTab, variantId });
  }, [view, project?.id, activeTab, activeVariantId]);

  const receipts = project ? receiptsOf(project) : [];
  const receiptProject = receiptId
    ? store.state.projects.find((item) => item.receipts.some((entry) => entry.id === receiptId)) ?? null
    : null;
  const receipt = receiptProject ? receiptProject.receipts.find((item) => item.id === receiptId) ?? null : null;
  const receiptVariant = receiptProject && receipt
    ? receiptProject.variants.find((variant) => variant.id === receipt.variantId) ?? null
    : null;
  const remainingV1 = store.v1.drafts.filter((draft) => !store.state.v1Imported.includes(draft.id));
  const deliveryVariant = project ? project.variants.find((variant) => variant.id === activeVariantId) ?? null : null;
  const deliveryAssets = useMemo<LabAssetRef[]>(() => {
    if (!deliveryVariant) return [];
    const list = deliveryVariant.mode === 'video'
      ? [deliveryVariant.cover, deliveryVariant.finalCut]
      : deliveryVariant.mode === 'single'
        ? [deliveryVariant.posterSelected]
        : deliveryVariant.media;
    return list.filter((asset): asset is LabAssetRef => !!asset);
  }, [deliveryVariant]);

  const counts = useMemo(() => countByPhase(store.state.projects), [store.state.projects]);
  const visibleProjects = useMemo(() => {
    const filtered = filterProjects(store.state.projects, query, filter);
    return [...filtered].sort((left, right) => (
      sort === 'name' ? left.name.localeCompare(right.name, 'zh-CN') : right.updatedAt.localeCompare(left.updatedAt)
    ));
  }, [store.state.projects, query, filter, sort]);

  const markBroken = useCallback((id: string) => {
    setUnreadable((previous) => (previous.includes(id) ? previous : [...previous, id]));
  }, []);

  const openProject = useCallback((target: LabProject, tab?: LabTab, variantId?: string) => {
    // 位置只写 sessionStorage：同一实验库被两个标签页打开时，导航不该产生冲突。
    const saved = readProjectLocation(target.id);
    const nextTab = tab ?? saved?.tab ?? target.location.tab ?? 'master';
    const preferred = variantId
      ?? saved?.variantId
      ?? target.location.variantId
      ?? target.variants.find((variant) => variant.status !== 'planned')?.id
      ?? target.variants[0]?.id
      ?? '';
    const nextView: LabView = { view: 'project', projectId: target.id, tab: nextTab, variantId: preferred };
    goView(nextView);
    writeProjectLocation(target.id, { tab: nextTab, variantId: nextTab === 'variants' ? preferred : '' });
  }, [goView]);

  const leaveProject = useCallback(() => {
    goView(null);
    setReceiptOpen(false);
    setRecordsOpen(false);
    setDeliveryOpen(false);
  }, [goView]);

  const selectVariant = useCallback((variantId: string) => {
    if (!project) return;
    const nextView: LabView = { view: 'project', projectId: project.id, tab: 'variants', variantId };
    goView(nextView);
    writeProjectLocation(project.id, { tab: 'variants', variantId });
  }, [project, goView]);

  const switchTab = useCallback((tab: LabTab) => {
    if (!project) return;
    openProject(project, tab, tab === 'variants' ? activeVariantId : undefined);
  }, [project, openProject, activeVariantId]);

  const updateCurrentProject = useCallback((updater: (current: LabProject) => LabProject) => {
    if (!project) return;
    updateStore((state) => updateProject(state, project.id, updater));
  }, [project, updateStore]);

  const handleReceive = useCallback((input: Parameters<typeof receivePlan>[1]) => {
    const result = receivePlan(store.state, input);
    if (result.created) updateStore(() => result.state);
    else notify('这条策划已接收过，已打开原项目；已有编辑没有被覆盖。');
    const target = (result.created ? result.state : store.state).projects.find((item) => item.id === result.projectId);
    if (target) openProject(target, 'master');
  }, [store.state, updateStore, notify, openProject]);

  const handleNewProject = useCallback(() => {
    if (!newName.trim()) return;
    const result = createManualProject(store.state, newName.trim(), newSummary.trim());
    updateStore(() => result.state);
    const target = result.state.projects.find((item) => item.id === result.projectId);
    setNewOpen(false);
    setNewName('');
    setNewSummary('');
    notify('已新建项目，先写母稿');
    if (target) openProject(target, 'master');
  }, [store.state, updateStore, newName, newSummary, notify, openProject]);

  const handleImportCopy = useCallback((doc: ContentDocument) => {
    const existing = store.state.projects.find((item) => item.source.topicId === `content:${doc.id}`);
    if (existing) {
      notify('这篇正式稿件已经导入过副本，已打开原副本');
      openProject(existing, 'master');
      return;
    }
    const imported = projectFromContent(doc);
    updateStore((state) => ({ ...state, projects: [imported, ...state.projects] }));
    notify('已导入只读副本；正式稿件没有被修改');
    openProject(imported, 'master');
  }, [store.state, updateStore, notify, openProject]);

  const handleSeed = useCallback((kind: 'main' | 'poster') => {
    const result = kind === 'main'
      ? seedMainSample(store.state)
      : seedPosterSample(store.state);
    updateStore(() => result.state);
    const target = result.state.projects.find((item) => item.id === result.projectId);
    if (!target) return;
    notify(kind === 'main' ? '已用示例策划开工；母稿已填好，确认后派生两个平台版本' : '已建立单图海报样例；请从两张候选里选一张');
    if (kind === 'main') openProject(target, 'master');
    else {
      const variant = target.variants.find((item) => item.status !== 'planned');
      openProject(target, 'variants', variant?.id);
    }
  }, [store.state, updateStore, notify, openProject]);

  const handleImportV1 = useCallback(() => {
    const result = importV1Drafts();
    if (v1Error) {
      notify(`旧实验草稿读取失败：${v1Error}`);
      return;
    }
    notify(result.imported
      ? `已导入 ${result.imported} 条旧草稿（原键保留）；类型未知平台，请选择平台后开工。`
      : `没有新的旧草稿可导入（跳过 ${result.skipped} 条已导入）。`);
  }, [importV1Drafts, v1Error, notify]);

  const openConfirm = useCallback(() => {
    if (!project) return;
    const initial = Array.from(new Set([
      ...project.source.targetSpecs,
      ...project.variants.map((variant) => variant.specId),
    ])).filter((specId) => !!SPEC_BY_ID[specId]);
    setSelectedSpecs(initial);
    const modes: Record<string, LabMode> = {};
    for (const variant of project.variants) modes[variant.specId] = variant.mode;
    setModeChoice(modes);
    setConfirmOpen(true);
  }, [project]);

  const handleConfirmMaster = useCallback(() => {
    if (!project) return;
    const now = new Date().toISOString();
    const confirmed = confirmMaster(project, now);
    let next = confirmed.project;
    let firstVariantId = '';
    let createdCount = 0;
    for (const specId of selectedSpecs) {
      const created = createVariant(next, specId, modeChoice[specId], now);
      next = created.project;
      if (created.created) {
        next = seedVariantFromSample(next, created.variantId, now);
        createdCount += 1;
      }
      if (!firstVariantId) firstVariantId = created.variantId;
    }
    const targetTab: LabTab = selectedSpecs.length ? 'variants' : 'master';
    updateStore((state) => updateProject(state, project.id, (current) => ({
      ...current,
      master: next.master,
      variants: next.variants,
      updatedAt: now,
    })));
    writeProjectLocation(project.id, { tab: targetTab, variantId: targetTab === 'variants' ? firstVariantId : '' });
    setConfirmOpen(false);
    if (targetTab === 'variants') {
      const nextView: LabView = { view: 'project', projectId: project.id, tab: 'variants', variantId: firstVariantId };
      goView(nextView);
    }
    if (!confirmed.changed && !createdCount) {
      notify(`母稿内容没有变化，基线仍是 v${project.master.version}`);
    } else if (confirmed.affected.length) {
      notify(`母稿已确认 v${confirmed.version}；${confirmed.affected.length} 个版本需要逐版复核，${createdCount} 个版本已开始`);
    } else {
      notify(`母稿已确认 v${confirmed.version}；${createdCount} 个平台版本从母稿起步`);
    }
  }, [project, selectedSpecs, modeChoice, updateStore, notify, goView]);

  const handleStartSkill = useCallback((
    action: DemoSkillDefinition,
    projectArg: LabProject,
    variant: LabVariant | null,
    shotId?: string,
    retryOf?: string,
    attempt = 1,
  ) => {
    const targetVariantId = variant?.id;
    if (action.zone !== 'master' && !variant) {
      notify('缺少目标版本，技能没有运行');
      return;
    }
    const body = action.zone === 'master' ? projectArg.master.draft.body : variant?.body ?? '';
    if ((action.zone === 'copy' || action.zone === 'shots') && !body.trim()) {
      notify('输入为空，技能没有运行；先写正文或口播底稿。');
      return;
    }
    const inputRevision = action.zone === 'master'
      ? masterInputRevision(projectArg)
      : variantInputRevision(variant as LabVariant);
    const inputSummary = action.zone === 'master'
      ? `母稿 v${projectArg.master.version} · ${countChars(body)} 字`
      : `${formatSpecLabel((variant as LabVariant).specId)} rev ${(variant as LabVariant).revision}`;
    const base = createSkillRun({
      actionKey: action.key,
      actionLabel: action.label,
      skill: action.skill,
      tier: action.tier,
      target: {
        projectId: projectArg.id,
        zone: action.zone,
        variantId: targetVariantId,
        shotId,
      },
      inputRevision,
      inputSummary,
      retryOf,
      attempt,
    });
    const candidate = buildDemoSkillCandidate({ run: base, project: projectArg, variant });
    const run = { ...base, candidate };
    updateStore((state) => updateProject(state, projectArg.id, (current) => ({
      ...current,
      skillRuns: [run, ...current.skillRuns],
    })));
    notify(`演示技能已开始：${action.label}。结果绑定发起时的目标；切页不会丢。`);
  }, [updateStore, notify]);

  // 演示技能：候选在发起时就算好，1.5 秒后只把状态翻成 done。
  // 这样刷新/切页不会把结果算到另一稿，也能用输入指纹判断结果是否过时。
  useEffect(() => {
    for (const item of store.state.projects) {
      for (const run of item.skillRuns) {
        if (run.status !== 'running' || skillTimers.current[run.id]) continue;
        const timer = window.setTimeout(() => {
          delete skillTimers.current[run.id];
          updateStore((state) => updateProject(state, item.id, (current) => {
            const live = current.skillRuns.find((entry) => entry.id === run.id);
            if (!live || live.status !== 'running' || !live.candidate) return current;
            return finishSkillRun(current, run.id, live.candidate);
          }));
        }, DEMO_RUN_DELAY_MS);
        skillTimers.current[run.id] = timer;
      }
    }
    for (const runId of Object.keys(skillTimers.current)) {
      const running = store.state.projects.some((item) => item.skillRuns.some((run) => run.id === runId && run.status === 'running'));
      if (!running) {
        window.clearTimeout(skillTimers.current[runId]);
        delete skillTimers.current[runId];
      }
    }
  }, [store.state, updateStore]);

  const handleAdoptRun = useCallback((runId: string) => {
    if (!project) return;
    const run = project.skillRuns.find((item) => item.id === runId);
    if (!run) return;
    const targetVariantId = run.target.zone === 'master' ? undefined : run.target.variantId;
    if (!canAdoptRunFor(run, project.id, targetVariantId)) {
      notify('不能采用：这个结果属于另一个目标，请回到发起它的版本。');
      return;
    }
    const result = adoptSkillRun(project, runId);
    if (result.error) {
      notify(result.error);
      return;
    }
    updateStore((state) => updateProject(state, project.id, (current) => ({
      ...current,
      master: result.project.master,
      variants: result.project.variants,
      skillRuns: result.project.skillRuns,
      updatedAt: result.project.updatedAt,
    })));
    notify(run.candidate?.kind === 'copy' ? '已采用候选文案；仍可继续手改' : '已采用候选素材/镜头；定稿前请再核对');
  }, [project, updateStore, notify]);

  const handleCancelRun = useCallback((runId: string) => {
    const run = project?.skillRuns.find((item) => item.id === runId);
    if (!run || run.status !== 'running') {
      notify('这次运行已经结束，没有可取消的任务。');
      return;
    }
    updateCurrentProject((current) => cancelSkillRun(current, runId));
    notify('已取消这次运行；没有生成结果，可以重试。');
  }, [project, updateCurrentProject, notify]);

  const handleDiscardRun = useCallback((runId: string) => {
    updateCurrentProject((current) => discardSkillRun(current, runId));
    notify('已放弃这次结果；候选仍保留可回看');
  }, [updateCurrentProject, notify]);

  const handleRetryRun = useCallback((action: DemoSkillDefinition, run: LabSkillRun) => {
    if (!project) return;
    const variant = run.target.variantId ? project.variants.find((item) => item.id === run.target.variantId) ?? null : null;
    if (run.target.zone !== 'master' && !variant) {
      notify('发起结果的那一版已不存在，不能重试；请回到原目标核对。');
      return;
    }
    if (run.target.shotId && variant && !variant.shots.some((shot) => shot.id === run.target.shotId)) {
      notify('发起结果的目标镜头已删除，不能重试；可以放弃结果或在新镜头上重新发起。');
      return;
    }
    handleStartSkill(action, project, variant, run.target.shotId, run.id, run.attempt + 1);
  }, [project, handleStartSkill, notify]);

  const handleFinalize = useCallback(() => {
    if (!project || !activeVariant) return;
    const result = finalizeVariant(project, activeVariant.id);
    if (result.issues.length) {
      notify(`还不能定稿：${result.issues[0].message}`);
      return;
    }
    updateStore((state) => updateProject(state, project.id, (current) => ({
      ...current,
      variants: result.project.variants,
      updatedAt: result.project.updatedAt,
    })));
    notify(`已定稿 rev ${activeVariant.revision}；现在可以交给发布（实验回执）。`);
  }, [project, activeVariant, updateStore, notify]);

  useEffect(() => {
    setDeliveryError('');
  }, [deliveryOpen]);

  const handleDeliver = useCallback(async () => {
    if (!project || !deliveryVariant) return;
    setDelivering(true);
    setDeliveryError('');
    try {
      const currentProject = store.state.projects.find((item) => item.id === project.id);
      const currentVariant = currentProject?.variants.find((item) => item.id === deliveryVariant.id);
      if (!currentProject || !currentVariant) throw new Error('平台稿不存在，已停止交付');
      if (currentVariant.status !== 'ready' || currentVariant.finalizedRevision !== currentVariant.revision) {
        throw new Error('这一版还没有定稿，或定稿后又改过；请重新定稿再交付。');
      }
      const files = await buildDeliveryFiles(currentVariant);
      const legacy = readThroughLegacyAdapter(currentProject, currentVariant);
      if (!legacy.ok || !legacy.payload) throw new Error(legacy.reason ?? '旧发布适配器读不到这一版，已停止交付');
      if (!filesMatchAdapterOrder(files, legacy.payload)) {
        throw new Error('交付文件次序与旧适配器读到的媒体次序不一致，已停止交付；请核对素材顺序后重试。');
      }
      const delivered = deliverVariant(currentProject, currentVariant.id, files, legacy.payload);
      updateStore((state) => updateProject(state, currentProject.id, (current) => ({
        ...current,
        variants: delivered.project.variants,
        receipts: delivered.project.receipts,
        updatedAt: delivered.project.updatedAt,
      })));
      setDeliveryOpen(false);
      setReceiptId(delivered.receipt.id);
      setReceiptOpen(true);
      notify(delivered.created ? '已生成实验交付回执（未发布）' : '这一修订已有回执，没有重复创建');
    } catch (error) {
      setDeliveryError(error instanceof Error ? error.message : String(error));
    } finally {
      setDelivering(false);
    }
  }, [project, deliveryVariant, store.state, updateStore, notify]);

  const exportV1Raw = useCallback(() => {
    downloadText('studio-lab-v1-drafts.json', store.v1.raw ?? '[]');
  }, [store.v1.raw]);

  const openReceipt = useCallback((id: string) => {
    setReceiptId(id);
    setReceiptOpen(true);
  }, []);

  useEffect(() => {
    // 进入项目/切 Tab 时回到顶部；切版本不抢滚动位置。
    if (pageRef.current) pageRef.current.scrollTop = 0;
  }, [view?.projectId, activeTab]);

  const pageClass = 'page-scroll page-canvas';
  const headerActions = view && project ? (
    <>

      <Button variant="ghost" onClick={() => setRecordsOpen(true)}>交付记录 {receipts.length ? `(${receipts.length})` : ''}</Button>
    </>
  ) : (
    <div className={styles.createSplit}>
      <Button variant="primary" icon={<IconPlus size={14} />} onClick={() => setNewOpen(true)}>新建项目</Button>
      <details onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }} onKeyDown={e => {
        if (e.key === 'Escape') {
          e.currentTarget.open = false;
          e.currentTarget.querySelector('summary')?.focus();
        }
      }}>
        <summary aria-label="更多新建方式"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></summary>
        <div className={styles.createMenu} onClick={e => { e.currentTarget.closest('details')!.open = false; }}>
          <button type="button" onClick={() => setNewOpen(true)}>新建空白项目</button>
          <button type="button" onClick={() => { setSourceTab('ideas'); setReceiveOpen(true); }}>从选题库新建</button>
          <button type="button" onClick={() => { setSourceTab('manual'); setReceiveOpen(true); }}>填写策划摘要</button>
          <button type="button" onClick={() => setImportOpen(true)}>从内容库导入副本</button>
        </div>
      </details>
    </div>
  );

  return (
    <div ref={pageRef} className={`${pageClass} ${styles.page}`}>
      <header className="page-head">
        <div>
          {project && <nav className={styles.crumb} aria-label="项目路径">
            <button type="button" onClick={leaveProject}>作品工作台</button>
            <span aria-hidden="true"> / </span>
            <span aria-current="page">{project.name}</span>
          </nav>}
          <h1 className="page-title">
            <IconFlask size={21} />
            {view && project ? project.name : '作品工作台（实验版）'}
          </h1>
          {project && (
            <p className="page-subtitle">{originLabel(project)} · {project.source.summary || '这份策划没有摘要'}</p>
          )}
        </div>
        <div className="page-head-actions">{headerActions}</div>
      </header>

      {notice && (
        <div className={styles.noticeBar} role="status">
          <IconCheck size={14} />
          <span>{notice}</span>
          <span className={styles.spacer} />
          <Button variant="ghost" size="sm" onClick={() => setNotice('')}>关闭</Button>
        </div>
      )}

      {store.loadProblem && (
        <div className={styles.errorBanner} role="alert">
          <IconAlert size={16} />
          <div>
            <b>实验库读不出来，自动保存已暂停</b>
            <p>{store.loadProblem.message}。原始文本没有删除；可以先导出备份，再决定是否重建。</p>
            <div className={styles.inlineActions}>
              <Button size="sm" variant="secondary" onClick={store.exportRaw}>导出原始数据</Button>
              <Button size="sm" variant="ghost" onClick={store.resetAfterProblem}>清空并重建实验库</Button>
            </div>
          </div>
        </div>
      )}

      {store.externalUpdate && (
        <div className={styles.infoBanner} role="status">
          <IconRefresh size={15} />
          <span>另一个标签页保存了更新（revision {store.externalUpdate.revision}，{formatMoment(store.externalUpdate.at)}）。当前页面不会自动覆盖它。</span>
          <span className={styles.spacer} />
          <Button size="sm" variant="secondary" onClick={store.reloadFromStorage}>载入新版本</Button>
          <Button size="sm" variant="ghost" onClick={store.dismissExternalUpdate}>先忽略</Button>
        </div>
      )}

      {store.saveStatus === 'conflict' && !store.loadProblem && (
        <div className={styles.errorBanner} role="alert">
          <IconAlert size={16} />
          <div>
            <b>两个标签页改到同一份实验库</b>
            <p>
              本页基于 revision {store.conflict?.localRevision ?? '?'}，另一个标签页已经是
              revision {store.conflict?.storedRevision ?? '?'}（{formatMoment(store.conflict?.storedAt ?? '')}）。
              当前改动没有覆盖对方；请选择保留哪一份。
            </p>
            <div className={styles.inlineActions}>
              <Button size="sm" variant="secondary" onClick={store.reloadFromStorage}>载入另一个标签页的版本</Button>
              <Button size="sm" variant="ghost" onClick={store.resolveConflictWithLocal}>以当前页面为准覆盖</Button>
            </div>
          </div>
        </div>
      )}

      {store.saveStatus === 'error' && !store.loadProblem && (
        <div className={styles.errorBanner} role="alert">
          <IconAlert size={16} />
          <div>
            <b>浏览器没能保存实验库</b>
            <p>{store.saveMessage}</p>
            <div className={styles.inlineActions}>
              <Button size="sm" variant="secondary" onClick={store.retrySave}>重试保存</Button>
            </div>
          </div>
        </div>
      )}

      {!view || !project ? (
        <ProjectListView
          projects={visibleProjects}
          total={filter === 'archived' ? counts.archived : counts.all}
          onArchive={(target, archive) => {
            const archivedAt = archive ? new Date().toISOString() : undefined;
            updateStore(state => updateProject(state, target.id, current => ({ ...current, archivedAt })));
            if (archive && readLabView()?.projectId === target.id) writeLabView(null);
            if (!archive) {
              setFilter('all');
              setQuery('');
            }
            notify(archive ? '已归档，可在「已归档」中恢复。' : '已恢复到项目列表。');
          }}
          counts={counts}
          query={query}
          filter={filter}
          sort={sort}
          v1Remaining={remainingV1.length}
          v1Error={store.v1.error}
          onQuery={setQuery}
          onFilter={setFilter}
          onSort={setSort}
          onOpen={(target) => openProject(target)}
          onSeed={handleSeed}
          onNew={() => setNewOpen(true)}
          onReceive={() => { setSourceTab('manual'); setReceiveOpen(true); }}
          onImportV1={handleImportV1}
          onRefreshV1={refreshV1Drafts}
          onExportV1={exportV1Raw}
        />
      ) : (
        <>
          <div className={styles.tabs} role="tablist" aria-label="项目内容">
            <button type="button" role="tab" aria-selected={activeTab === 'master'}
              className={activeTab === 'master' ? styles.tabActive : styles.tab}
              onClick={() => switchTab('master')}>
              母稿
              {project.master.confirmed ? <span className={styles.tabCount}>v{project.master.version}</span> : <span className={styles.tabDot} aria-label="母稿未确认" />}
            </button>
            <button type="button" role="tab" aria-selected={activeTab === 'variants'}
              className={activeTab === 'variants' ? styles.tabActive : styles.tab}
              onClick={() => switchTab('variants')}>
              平台版本
              <span className={styles.tabCount}>{project.variants.filter((variant) => variant.status !== 'planned').length}/{project.variants.length}</span>
            </button>
            <span className={styles.spacer} />
            <span className={styles.muted}>{projectProgress(project).mixed}</span>
          </div>

          {activeTab === 'master' ? (
            <MasterTab
              project={project}
              saveStatus={store.saveStatus}
              saveMessage={store.saveMessage}
              onRetrySave={store.retrySave}
              updateProject={(updater) => updateCurrentProject(updater)}
              notify={notify}
              onOpenConfirm={openConfirm}
              onOpenVariant={(variantId) => openProject(project, 'variants', variantId)}
              onStartSkill={(action) => handleStartSkill(action, project, null)}
              onAdoptRun={handleAdoptRun}
              onDiscardRun={handleDiscardRun}
              onCancelRun={handleCancelRun}
              onRetryRun={handleRetryRun}
              unreadable={unreadable}
              onAssetBroken={markBroken}
            />
          ) : (
            <VariantWorkbench
              project={project}
              activeVariantId={activeVariantId}
              saveStatus={store.saveStatus}
              saveMessage={store.saveMessage}
              onRetrySave={store.retrySave}
              unreadable={unreadable}
              onAssetBroken={markBroken}
              updateProject={(updater) => updateCurrentProject(updater)}
              onSelectVariant={selectVariant}
              onCreateVariant={(specId, mode) => {
                const result = createVariant(project, specId, mode);
                const seeded = seedVariantFromSample(result.project, result.variantId);
                updateStore((state) => updateProject(state, project.id, (current) => ({
                  ...current,
                  variants: seeded.variants,
                })));
                selectVariant(result.variantId);
              }}
              notify={notify}
              onStartSkill={(action, variant, shotId) => handleStartSkill(action, project, variant, shotId)}
              onAdoptRun={handleAdoptRun}
              onDiscardRun={handleDiscardRun}
              onCancelRun={handleCancelRun}
              onRetryRun={handleRetryRun}
              onFinalize={handleFinalize}
              onRequestDeliver={() => setDeliveryOpen(true)}
              onOpenReceipt={openReceipt}
            />
          )}
        </>
      )}

      <ReceiveDrawer initialTab={sourceTab} open={receiveOpen} onClose={() => setReceiveOpen(false)} onReceive={handleReceive} />
      <ImportCopyDrawer open={importOpen} onClose={() => setImportOpen(false)} onImport={handleImportCopy} />

      <Modal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        title="新建项目"
        description="直接新建也能用一段简短母稿开工；聊天里的素材稍后再引用。"
        size="md"
        footer={(
          <>
            <Button variant="secondary" onClick={() => setNewOpen(false)}>取消</Button>
            <Button variant="primary" disabled={!newName.trim()} onClick={handleNewProject}>建立项目</Button>
          </>
        )}
      >
        <div className={styles.formStack}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>项目名 *</span>
            <input className={styles.input} value={newName} aria-label="项目名"
              placeholder="例如：第一次租房怎么听噪声"
              onChange={(event) => setNewName(event.target.value)} />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>一句话摘要（可选）</span>
            <textarea className={styles.textarea} rows={3} value={newSummary} aria-label="摘要"
              onChange={(event) => setNewSummary(event.target.value)} />
          </label>
        </div>
      </Modal>

      {project && (
        <Drawer
          open={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          title="确认母稿并制作版本"
          description="确认后母稿基线推进；已有平台稿不会被覆盖，只会逐版提示复核。勾选的版本会从母稿起步。"
          width={600}
          footer={(
            <div className={styles.drawerFooter}>
              <span className={styles.muted}>已选 {selectedSpecs.length} 个版本</span>
              <span className={styles.spacer} />
              <Button variant="secondary" onClick={() => setConfirmOpen(false)}>取消</Button>
              <Button variant="primary" onClick={handleConfirmMaster}>
                {selectedSpecs.length ? '确认母稿并开始这些版本' : '只确认母稿'}
              </Button>
            </div>
          )}
        >
          <p className={styles.confirmSummary}>
            {project.master.confirmed
              ? <>内容有变化会确认母稿为 <b>v{project.master.version + 1}</b>；内容没变则保持 v{project.master.version}。</>
              : <>将确认母稿为 <b>v1</b>，之后平台版本依据这个基线。</>}
            策划指定 {project.source.targetSpecs.length} 个目标；可以增减。
          </p>
          <div className={styles.specGrid}>
            {Object.values(SPEC_BY_ID).map((spec) => {
              const selected = selectedSpecs.includes(spec.id);
              const existing = project.variants.find((variant) => variant.specId === spec.id);
              const plannedBySource = project.source.targetSpecs.includes(spec.id);
              return (
                <div key={spec.id} className={selected ? styles.specChoiceActive : styles.specChoice}>
                  <label className={styles.specChoiceLabel}>
                    <input type="checkbox" checked={selected} onChange={() => {
                      setSelectedSpecs((previous) => (selected ? previous.filter((id) => id !== spec.id) : [...previous, spec.id]));
                      if (!modeChoice[spec.id]) {
                        setModeChoice((previous) => ({ ...previous, [spec.id]: defaultModeForSpec(spec) }));
                      }
                    }} />
                    <span>{formatSpecLabel(spec.id)}</span>
                  </label>
                  <span className={styles.muted}>
                    {plannedBySource ? '策划指定 · ' : ''}
                    {existing ? `已有${existing.status === 'planned' ? '计划' : '稿件'}` : '新建'}
                  </span>
                  {selected && modesForSpec(spec).length > 1 && (
                    <div className={styles.modePickerInline}>
                      {modesForSpec(spec).map((mode) => (
                        <button key={mode} type="button"
                          className={(modeChoice[spec.id] ?? defaultModeForSpec(spec)) === mode ? styles.modeChipActive : styles.modeChip}
                          onClick={() => setModeChoice((previous) => ({ ...previous, [spec.id]: mode }))}>
                          {mode === 'graphic' ? '图文' : mode === 'single' ? '单图' : '视频'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <p className={styles.capabilityNote}>
            确认母稿只推进基线；勾选已有稿件时打开原稿，不覆盖正文。新建的单图版本需要自己选定一张成图。
          </p>
        </Drawer>
      )}

      {project && (
        <Drawer
          open={deliveryOpen}
          onClose={() => !delivering && setDeliveryOpen(false)}
          title="交给发布（实验接收端）"
          description="只生成可重新打开的实验回执；不会发布、不会排期、不会修改账号。"
          width={600}
          footer={(
            <div className={styles.drawerFooter}>
              <Button variant="secondary" disabled={delivering} onClick={() => setDeliveryOpen(false)}>取消</Button>
              <span className={styles.spacer} />
              <Button variant="primary" disabled={delivering || !deliveryVariant || deliveryVariant.status !== 'ready'}
                onClick={() => void handleDeliver()}>
                {delivering ? '正在复制文件并核对…' : '生成交付回执'}
              </Button>
            </div>
          )}
        >
          {deliveryVariant ? (
            <>
              <dl className={styles.receiptFacts}>
                <div><dt>项目</dt><dd>{project.name}</dd></div>
                <div><dt>平台版本</dt><dd>{formatSpecLabel(deliveryVariant.specId)} · {VARIANT_STATUS_LABEL[deliveryVariant.status]}</dd></div>
                <div><dt>母稿基线</dt><dd>v{project.master.version}</dd></div>
                <div><dt>平台稿修订</dt><dd>rev {deliveryVariant.revision}（定稿 rev {deliveryVariant.finalizedRevision ?? '—'}）</dd></div>
              </dl>
              <section className={styles.receiptSection}>
                <h3>将交付的文件（{deliveryAssets.length} 个）</h3>
                {deliveryAssets.length === 0 && <p className={styles.muted}>这一版没有媒体文件，内容以文字快照交付。</p>}
                <ul className={styles.deliveryFileList}>
                  {deliveryAssets.map((asset, index) => (
                    <li key={asset.id}>
                      <span className={styles.mediaIndex}>{index + 1}</span>
                      <span>{asset.name}</span>
                      <span className={styles.muted}>{asset.mediaKind === 'video' ? '视频' : '图片'} · {asset.sourceLabel}</span>
                    </li>
                  ))}
                </ul>
                <p className={styles.muted}>
                  交付时会把上传文件与示例文件复制成不可变副本；正式媒体库文件按路径 + 修改时间做只读引用。
                </p>
              </section>
              {deliveryError && (
                <div className={styles.inlineError} role="alert">
                  <IconAlert size={14} /> {deliveryError}
                  <p>没有生成回执，也没有任何发布动作。修好文件或重新定稿后可以重试。</p>
                </div>
              )}
              <p className={styles.capabilityNote}>
                「已交付」只表示实验接收端收到了这份快照；平台状态、发布记录、排期与账号都未改变，也不会被推断成已发布。
              </p>
            </>
          ) : <p className={styles.muted}>没有可交付的平台版本。</p>}
        </Drawer>
      )}

      {receiptProject && (
        <ReceiptDrawer
          open={receiptOpen}
          receipt={receipt}
          project={receiptProject}
          variant={receiptVariant}
          onClose={() => setReceiptOpen(false)}
          onOpenVariant={(variantId) => {
            setReceiptOpen(false);
            openProject(receiptProject, 'variants', variantId);
          }}
        />
      )}

      {project && (
        <Drawer
          open={recordsOpen}
          onClose={() => setRecordsOpen(false)}
          title="交付记录"
          description="每次定稿修订交付一次；旧回执保留当时的文字与文件副本。"
          width={560}
          footer={(
            <div className={styles.drawerFooter}>
              <span className={styles.muted}>{receipts.length} 份实验回执 · 均未发布</span>
              <span className={styles.spacer} />
              <Button variant="secondary" onClick={() => setRecordsOpen(false)}>关闭</Button>
            </div>
          )}
        >
          {receipts.length === 0 && <EmptyState compact title="还没有交付记录" description="先在平台版本里定稿，再「交给发布」到实验接收端。" />}
          <ul className={styles.recordList}>
            {receipts.map((item) => (
              <li key={item.id}>
                <div>
                  <b>{item.specLabel}</b>
                  <span className={styles.muted}>rev {item.variantRevision} · 母稿 v{item.masterVersion} · {formatMoment(item.deliveredAt)}</span>
                  <span className={styles.recordFlags}>
                    <Badge tone={item.adapter.ok ? 'success' : 'danger'}>{item.adapter.ok ? '适配核对一致' : '适配核对有差异'}</Badge>
                    <span className={styles.muted}>幂等键 {item.idempotencyKey}</span>
                  </span>
                </div>
                <Button size="sm" variant="secondary" onClick={() => { setRecordsOpen(false); openReceipt(item.id); }}>打开回执</Button>
              </li>
            ))}
          </ul>
        </Drawer>
      )}

      {view && project && (
        <p className={styles.footerNote}>
          实验入口 #/studioLab · 数据保存在独立实验库；旧页面、正式内容与发布队列均未修改。
          {project.legacy ? ' 本项目的旧稿原键仍保留。' : ''}
        </p>
      )}
    </div>
  );
}

interface ProjectListViewProps {
  projects: LabProject[];
  total: number;
  counts: ReturnType<typeof countByPhase>;
  query: string;
  filter: LabFilter;
  sort: 'updated' | 'name';
  v1Remaining: number;
  v1Error: string;
  onQuery: (value: string) => void;
  onFilter: (value: LabFilter) => void;
  onSort: (value: 'updated' | 'name') => void;
  onArchive: (project: LabProject, archive: boolean) => void;
  onOpen: (project: LabProject) => void;
  onSeed: (kind: 'main' | 'poster') => void;
  onNew: () => void;
  onReceive: () => void;
  onImportV1: () => void;
  onRefreshV1: () => void;
  onExportV1: () => void;
}

const platformMarks: Record<string, string> = {
  小红书: xhs, 快手: ks, 公众号: wechat, 微信公众号: wechat, 视频号: wechat, B站: bilibili, 知乎: zhihu,
};

function ProjectListView({
  projects, total, counts, query, filter, sort, v1Remaining, v1Error,
  onQuery, onFilter, onSort, onOpen, onArchive, onSeed, onNew, onReceive,
  onImportV1, onRefreshV1, onExportV1,
}: ProjectListViewProps) {
  const recentId = readLabView()?.projectId;
  const filters: { key: LabFilter; label: string }[] = [
    { key: 'all', label: '全部' },
    { key: 'todo', label: '待开工' },
    { key: 'working', label: '制作中' },
    { key: 'ready', label: '待交付' },
    { key: 'delivered', label: '已交付' },
    { key: 'archived', label: '已归档' },
  ];
  return (
    <>
      {v1Error && (
        <div className={styles.errorBanner} role="alert">
          <IconAlert size={16} />
          <div>
            <b>旧实验草稿读取失败</b>
            <p>{v1Error} 旧键没有被改动，也不会用空数组覆盖。先导出原始 JSON，或重新读取。</p>
            <div className={styles.inlineActions}>
              <Button size="sm" variant="secondary" onClick={onExportV1}>下载原始 JSON</Button>
              <Button size="sm" variant="ghost" onClick={onRefreshV1}>重新读取</Button>
            </div>
          </div>
        </div>
      )}
      {v1Remaining > 0 && (
        <div className={styles.infoBanner} role="status">
          <IconAlert size={15} />
          <span>发现 {v1Remaining} 条旧实验草稿（v1）。导入会保留原 ID、类型、标题、摘要、正文和视觉说明；旧键不删除。</span>
          <span className={styles.spacer} />
          <Button size="sm" variant="secondary" onClick={onImportV1}>导入旧草稿</Button>
        </div>
      )}

      <section className={styles.listPanel} aria-label="项目列表">
        <div className={styles.filterChips} role="group" aria-label="按进度筛选">
          {filters.map((item) => (
            <button key={item.key} type="button"
              className={filter === item.key ? styles.filterChipActive : styles.filterChip}
              aria-pressed={filter === item.key} onClick={() => onFilter(item.key)}>
              {item.label}
              <span>{counts[item.key]}</span>
            </button>
          ))}
        </div>
      <div className={styles.toolbar}>
        <label className={styles.searchBox}>
          <IconSearch size={15} />
          <input value={query} onChange={(event) => onQuery(event.target.value)}
            placeholder="按项目名、选题或摘要查找" aria-label="查找项目" />
        </label>
        <span className={styles.spacer} />
        <label className={styles.sortBox}>
          <span className={styles.muted}>排序</span>
          <select className={styles.select} value={sort} aria-label="项目排序" onChange={(event) => onSort(event.target.value as 'updated' | 'name')}>
            <option value="updated">最近修改</option>
            <option value="name">项目名</option>
          </select>
        </label>
      </div>



      {total === 0 && filter === 'archived' ? (
        <EmptyState compact title="暂无已归档项目" />
      ) : total === 0 && counts.archived > 0 ? (
        <EmptyState compact title="所有项目已归档" action={<Button onClick={() => { onQuery(''); onFilter('archived'); }}>查看已归档项目</Button>} />
      ) : total === 0 ? (
        <EmptyState
          icon={<IconFlask size={26} />}
          title="还没有创作项目"
          description="用示例策划走一遍完整流程，或从一条真实策划开工。所有数据只存在当前浏览器的独立实验库。"
          action={(
            <div className={styles.emptyActions}>
              <Button variant="primary" onClick={() => onSeed('main')}>用示例策划开工</Button>
              <Button variant="secondary" onClick={() => onSeed('poster')}>单图海报样例</Button>
              <Button variant="ghost" onClick={onReceive}>接收策划摘要</Button>
              <Button variant="ghost" onClick={onNew}>直接新建</Button>
            </div>
          )}
        />
      ) : projects.length === 0 ? (
        <EmptyState
          compact
          title="没有匹配的项目"
          description={query || filter !== 'all' ? '清除搜索或切回「全部」再试。' : '这个筛选下暂时没有项目。'}
          action={<Button variant="secondary" onClick={() => { onQuery(''); onFilter('all'); }}>清除筛选</Button>}
        />
      ) : (
        <table className={styles.projects} aria-label="创作项目">
          <thead><tr>
            <th scope="col">项目名称</th>
            <th scope="col">母稿</th>
            <th scope="col">平台版本</th>
            <th scope="col">{filter === 'archived' ? '归档时间' : '最近修改'}</th>
            <th scope="col">操作</th>
          </tr></thead>
          <tbody>
          {projects.map((project) => {
            const { chips, masterConfirmed } = projectProgress(project);
            const dirty = masterDirty(project);
            const imported = project.source.origin === 'imported';
            const name = imported ? project.name.replace(/（只读副本）$/, '') : project.name;
            const brief = project.source.summary.trim();
            const summary = (imported && brief.startsWith('从正式内容库只读导入的副本') ? '' : brief)
              || project.master.draft.body.trim()
              || project.variants.find(v => v.body.trim())?.body.trim();
            const recent = !project.archivedAt && recentId === project.id;
            const timestamp = project.archivedAt || project.updatedAt;
            const versions = chips.sort((a, b) => Number(b.needsReview) - Number(a.needsReview)
              || Number(a.state === 'delivered') - Number(b.state === 'delivered'));
            const renderVersion = (chip: typeof chips[number]) => (
              <div key={chip.variantId} className={styles.versionLine}>
                <span className={styles.platformName}>
                  {platformMarks[chip.label.split(' · ')[0]] && <img alt="" width="16" height="16" src={platformMarks[chip.label.split(' · ')[0]]} />}
                  {chip.label}
                </span>
                <span className={styles.masterState} data-tone={chip.needsReview ? 'review' : chip.state}>
                  {chip.needsReview ? '待复核' : chip.stateLabel}
                </span>
              </div>
            );
            return (
              <tr key={project.id}>
                <th scope="row">
                  {project.archivedAt ? <strong title={project.name}>{name}</strong> : (
                    <button className={styles.projectName} type="button" title={project.name}
                      onClick={() => onOpen(project)}>{name}</button>
                  )}
                  {(recent || project.source.dueDate || summary) && (
                    <div className={styles.excerpt}>
                      {[recent && '最近打开', project.source.dueDate && '目标 ' + project.source.dueDate, summary].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </th>
                <td data-label="母稿">
                  <span className={styles.masterState} data-tone={dirty ? (masterConfirmed ? 'review' : 'draft') : masterConfirmed ? 'success' : 'neutral'}>
                    {masterConfirmed ? (dirty ? '更新待确认' : '已确认 v' + project.master.version) : (dirty ? '编辑中' : '待起稿')}
                  </span>
                </td>
                <td data-label="平台版本">
                  {!versions.length && <span className={styles.muted}>尚未创建</span>}
                  {versions.slice(0, 2).map(renderVersion)}
                  {versions.length > 2 && <details className={styles.moreVersions}>
                    <summary>另有 {versions.length - 2} 个版本</summary>
                    {versions.slice(2).map(renderVersion)}
                  </details>}
                </td>
                <td data-label={project.archivedAt ? '归档时间' : '最近修改'}>
                  <time dateTime={timestamp} title={new Date(timestamp).toLocaleString('zh-CN')}>{listTime(timestamp)}</time>
                </td>
                <td>
                  <div className={styles.projectActionRow}>
                    {project.archivedAt ? (
                      <Button size="sm" variant="secondary" onClick={() => onArchive(project, false)}>恢复项目</Button>
                    ) : (
                      <>
                        <button type="button" className={styles.enterProject} onClick={() => onOpen(project)}>进入项目 <span aria-hidden="true">→</span></button>
                        <details className={styles.projectOptions}
                          onBlur={event => {
                            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
                          }}
                          onKeyDown={event => {
                            if (event.key === 'Escape') {
                              event.currentTarget.open = false;
                              event.currentTarget.querySelector('summary')?.focus();
                            }
                          }}>
                          <summary aria-label={project.name + '的更多操作'}>···</summary>
                          <button type="button" onClick={() => onArchive(project, true)}>归档项目</button>
                        </details>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
          </tbody>
        </table>
      )}
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 辅助（保持纯函数可测）                                                */
/* ------------------------------------------------------------------ */

function downloadText(filename: string, text: string): void {
  try {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  } catch {
    // 导出失败不覆盖任何原值
  }
}

async function buildDeliveryFiles(variant: LabVariant): Promise<LabReceiptFile[]> {
  const assets = (variant.mode === 'video'
    ? [variant.cover, variant.finalCut]
    : variant.mode === 'single'
      ? [variant.posterSelected]
      : variant.media).filter((asset): asset is LabAssetRef => !!asset);
  const files: LabReceiptFile[] = [];
  for (let index = 0; index < assets.length; index += 1) {
    const asset = assets[index];
    const contentId = assetToken(asset);
    const base = {
      id: `file_${index + 1}`,
      name: asset.name,
      mediaKind: asset.mediaKind,
      contentId,
      bytes: asset.bytes,
    };
    if (asset.kind === 'sample') {
      const copyId = receiptFileId('copy', contentId);
      const stored = await copyUrlIntoStore(
        asset.url,
        asset.name,
        asset.mediaKind === 'video' ? 'video/mp4' : 'image/svg+xml',
        copyId,
      );
      files.push({ ...base, copyId, bytes: stored.bytes, note: '示例文件不可变副本' });
    } else if (asset.kind === 'upload') {
      const stored = await getLabFile(asset.fileId);
      if (!stored) throw new Error(`素材「${asset.name}」的文件已不在浏览器存储里，请重新上传或替换后再交付。`);
      const copyId = receiptFileId('copy', contentId);
      const copy = await putLabBlob({
        id: copyId,
        name: asset.name,
        mime: stored.mime,
        blob: stored.blob,
        origin: 'delivery-copy',
      });
      files.push({ ...base, copyId, bytes: copy.bytes, note: '上传文件不可变副本' });
    } else {
      files.push({
        ...base,
        path: asset.path,
        note: `正式媒体库只读引用（mtime ${asset.mtime ?? 0}）；未复制、未改写`,
      });
    }
  }
  return files;
}
