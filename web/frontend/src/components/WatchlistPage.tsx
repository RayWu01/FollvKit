import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Card from './ui/Card';
import Badge from './ui/Badge';
import Button from './ui/Button';
import Modal from './ui/Modal';
import BreakdownResultView from './BreakdownResultView';
import { AiMark } from './AiMark';
import {
  IconAlert,
  IconCheck,
  IconCopy,
  IconEdit,
  IconExternal,
  IconIdea,
  IconLayers,
  IconLink,
  IconPlus,
  IconRefresh,
  IconRetry,
  IconSearch,
  IconSparkle,
  IconTrash,
} from './icons';
import { fetchPersonas } from '../lib/api';
import type { PersonaItem } from '../lib/api';
import type { StudioResultIdea } from '../lib/breakdownStudioApi';
import { WATCHLIST_COUNT_KEY } from '../lib/discoverTip';
import {
  MAX_COMPARE_ACCOUNTS,
  WATCHLIST_PLATFORMS,
  WATCHLIST_SUBTITLE,
  WATCHLIST_TITLE,
  canExecuteWatchlistSkill,
  estimateWatchlistCost,
  formatWatchlistTokens,
  resolveWatchlistSkillModalPhase,
  resolveWatchlistSkillSelection,
  selectWatchlistSkillById,
  toggleCompareSelection,
  watchlistSkillDisplayLabel,
  watchlistSkillExecutionHint,
  watchlistSkillRequiresAgent,
} from '../lib/watchlist';
import {
  WatchlistApiError,
  addWatchlistAccountUpdate,
  createWatchlistAccount,
  deleteWatchlistAccount,
  deleteWatchlistAnalysis,
  exportWatchlistIdea,
  getWatchlistCapabilities,
  listWatchlistAccounts,
  listWatchlistAnalyses,
  listWatchlistSkills,
  parseWatchlistInput,
  previewWatchlistAnalysis,
  refreshWatchlistAccount,
  runWatchlistAnalysis,
  updateWatchlistAccount,
} from '../lib/watchlistApi';
import type {
  WatchlistAccount,
  WatchlistAnalysis,
  WatchlistAnalysisPreview,
  WatchlistCapabilities,
  WatchlistSkill,
} from '../lib/watchlistApi';
import styles from './WatchlistPage.module.css';

export interface WatchlistPageProps {
  persona?: string;
  onOpenSkills?: () => void;
  onOpenIdeas?: () => void;
}

interface AccountFormState {
  name: string;
  platform: string;
  url: string;
  bio: string;
  niche: string;
  tags: string;
  notes: string;
  followers: string;
  works_count: string;
  likes_total: string;
  update_freq: string;
}

const EMPTY_FORM: AccountFormState = {
  name: '',
  platform: '小红书',
  url: '',
  bio: '',
  niche: '',
  tags: '',
  notes: '',
  followers: '',
  works_count: '',
  likes_total: '',
  update_freq: '',
};

function formatDateTime(ts: number): string {
  if (!ts) return '—';
  const date = new Date(ts * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function accountToForm(account: WatchlistAccount): AccountFormState {
  const m = account.metrics || {};
  return {
    name: account.name || '',
    platform: account.platform || '其他',
    url: account.url || '',
    bio: account.bio || '',
    niche: account.niche || '',
    tags: (account.tags || []).join('，'),
    notes: account.notes || '',
    followers: m.followers || '',
    works_count: m.works_count || '',
    likes_total: m.likes_total || '',
    update_freq: m.update_freq || '',
  };
}

function formToMetrics(form: AccountFormState) {
  return {
    ...(form.followers.trim() ? { followers: form.followers.trim() } : {}),
    ...(form.works_count.trim() ? { works_count: form.works_count.trim() } : {}),
    ...(form.likes_total.trim() ? { likes_total: form.likes_total.trim() } : {}),
    ...(form.update_freq.trim() ? { update_freq: form.update_freq.trim() } : {}),
  };
}

function avatarChar(name: string): string {
  const trimmed = (name || '').trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : '标';
}

function fetchStatusLabel(status: string): string {
  switch (status) {
    case 'ok':
      return '已读取公开资料';
    case 'restricted':
      return '平台访问受限';
    case 'failed':
      return '公开读取失败';
    case 'partial':
      return '已部分解析';
    default:
      return '手动录入';
  }
}

export default function WatchlistPage({
  persona = '',
  onOpenSkills,
  onOpenIdeas,
}: WatchlistPageProps) {
  // 轻量底盘：账号列表与筛选
  const [accounts, setAccounts] = useState<WatchlistAccount[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [accountsError, setAccountsError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [platformFilter, setPlatformFilter] = useState('');

  // 添加账号（链接/分享文本为主 + 简洁手动补全）
  const [pasteInput, setPasteInput] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [addForm, setAddForm] = useState<AccountFormState>(EMPTY_FORM);
  const [parseNotice, setParseNotice] = useState('');
  const [parseTone, setParseTone] = useState<'info' | 'warn' | 'error'>('info');

  // 勾选 1–5 个账号做对比分析
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // 编辑账号 & 记录最近更新弹窗
  const [editingAccount, setEditingAccount] = useState<WatchlistAccount | null>(null);
  const [editForm, setEditForm] = useState<AccountFormState>(EMPTY_FORM);
  const [updateTarget, setUpdateTarget] = useState<WatchlistAccount | null>(null);
  const [updateTitle, setUpdateTitle] = useState('');
  const [updateDate, setUpdateDate] = useState('');
  const [updateMetrics, setUpdateMetrics] = useState('');
  const [updateSummary, setUpdateSummary] = useState('');

  // Skill 工具箱与深度分析弹窗（复用 RI-022 模式）
  const [capabilities, setCapabilities] = useState<WatchlistCapabilities | null>(null);
  const [personas, setPersonas] = useState<PersonaItem[]>([]);
  const [skills, setSkills] = useState<WatchlistSkill[]>([]);
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState('');
  const [selectedSkillId, setSelectedSkillId] = useState('');

  const [analysisModalOpen, setAnalysisModalOpen] = useState(false);
  const [modalAccountIds, setModalAccountIds] = useState<string[]>([]);
  const [engine, setEngine] = useState<'local' | 'agent'>('agent');
  const engineChosenRef = useRef(false);
  const [focusText, setFocusText] = useState('');
  const [selectedPersona, setSelectedPersona] = useState(persona);
  const [preview, setPreview] = useState<WatchlistAnalysisPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // 历史分析结果与送选题库状态
  const [analyses, setAnalyses] = useState<WatchlistAnalysis[]>([]);
  const [activeAnalysisId, setActiveAnalysisId] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const [busyIdeaId, setBusyIdeaId] = useState('');

  // 通用交互态与提示条
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const analysisAbortRef = useRef<AbortController | null>(null);
  const analysisSeqRef = useRef(0);
  const resultRef = useRef<HTMLElement>(null);
  const aliveRef = useRef(true);

  const showToast = useCallback((text: string, error = false) => {
    setToast({ text, error });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      if (aliveRef.current) setToast(null);
    }, 4200);
  }, []);

  // StrictMode 安全：每次挂载重新置 true，避免双挂载把首屏请求结果全部丢弃
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      analysisAbortRef.current?.abort();
      analysisAbortRef.current = null;
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (persona) setSelectedPersona(persona);
  }, [persona]);

  // 同步本地账号计数键，让工作台 DiscoverTip 感知真实数量
  const syncDiscoverTipCount = useCallback((items: WatchlistAccount[]) => {
    try {
      localStorage.setItem(WATCHLIST_COUNT_KEY, JSON.stringify(items.map((item) => ({ id: item.id }))));
    } catch {
      /* 存储不可用不影响页面 */
    }
  }, []);

  const refreshAccounts = useCallback(async () => {
    setAccountsLoading(true);
    setAccountsError('');
    try {
      const res = await listWatchlistAccounts();
      if (!aliveRef.current) return;
      const items = Array.isArray(res.items) ? res.items : [];
      setAccounts(items);
      syncDiscoverTipCount(items);
      setSelectedIds((prev) => prev.filter((id) => items.some((acc) => acc.id === id)));
    } catch (error) {
      if (!aliveRef.current) return;
      setAccountsError(error instanceof Error ? error.message : '读取对标账号列表失败');
    } finally {
      if (aliveRef.current) setAccountsLoading(false);
    }
  }, [syncDiscoverTipCount]);

  const refreshSkills = useCallback(async () => {
    setSkillsLoading(true);
    setSkillsError('');
    try {
      const res = await listWatchlistSkills();
      if (!aliveRef.current) return;
      const items = Array.isArray(res.items) ? res.items : (Array.isArray(res.skills) ? res.skills : []);
      setSkills(items);
      setSkillsLoaded(true);
    } catch (error) {
      if (!aliveRef.current) return;
      setSkillsError(error instanceof Error ? error.message : '对标分析 Skill 列表加载失败');
    } finally {
      if (aliveRef.current) setSkillsLoading(false);
    }
  }, []);

  const refreshAnalyses = useCallback(async () => {
    try {
      const res = await listWatchlistAnalyses({ limit: 30 });
      if (!aliveRef.current) return;
      const items = Array.isArray(res.items) ? res.items : [];
      setAnalyses(items);
      setActiveAnalysisId((current) => {
        if (current && items.some((it) => it.id === current)) return current;
        return items[0]?.id || '';
      });
    } catch {
      /* 历史记录加载失败不阻塞账号列表 */
    }
  }, []);

  useEffect(() => {
    void refreshAccounts();
    void refreshSkills();
    void refreshAnalyses();
    void getWatchlistCapabilities().then((res) => {
      if (!aliveRef.current) return;
      setCapabilities(res);
      if (!engineChosenRef.current) {
        setEngine(res.engine.agent.available ? 'agent' : 'local');
      }
    }).catch(() => {});
    void fetchPersonas().then((list) => {
      if (aliveRef.current) setPersonas(list);
    }).catch(() => {});
  }, [refreshAccounts, refreshSkills, refreshAnalyses]);

  const skillSelection = useMemo(
    () => resolveWatchlistSkillSelection(skills, selectedSkillId),
    [skills, selectedSkillId],
  );
  const skillModalPhase = resolveWatchlistSkillModalPhase({
    loaded: skillsLoaded,
    loading: skillsLoading,
    error: skillsError,
    count: skillSelection.count,
  });
  const selectedSkill = skillSelection.selectedSkill;
  const activeSkillName = skillSelection.selectedId;
  const agentAvailable = Boolean(capabilities?.engine.agent.available);
  const agentInfo = capabilities?.engine.agent;

  const modalAccounts = useMemo(
    () => modalAccountIds
      .map((id) => accounts.find((acc) => acc.id === id))
      .filter((acc): acc is WatchlistAccount => Boolean(acc)),
    [modalAccountIds, accounts],
  );

  // 打开分析弹窗时拉取真实 Token 预估
  useEffect(() => {
    if (!analysisModalOpen || modalAccountIds.length === 0 || !activeSkillName) {
      setPreview(null);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      setPreviewLoading(true);
      void previewWatchlistAnalysis({
        accountIds: modalAccountIds,
        skill: activeSkillName,
        engine,
        persona: selectedPersona,
        focus: focusText,
      }).then((res) => {
        if (alive) setPreview(res);
      }).catch(() => {
        if (alive) setPreview(null);
      }).finally(() => {
        if (alive) setPreviewLoading(false);
      });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [analysisModalOpen, modalAccountIds, activeSkillName, engine, selectedPersona, focusText]);

  const filteredAccounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return accounts.filter((acc) => {
      if (platformFilter && acc.platform !== platformFilter) return false;
      if (!q) return true;
      const haystack = [
        acc.name,
        acc.platform,
        acc.niche,
        acc.bio,
        acc.notes,
        acc.url,
        ...(acc.tags || []),
      ].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }, [accounts, searchQuery, platformFilter]);

  const activePlatforms = useMemo(() => {
    const set = new Set<string>();
    accounts.forEach((acc) => {
      if (acc.platform) set.add(acc.platform);
    });
    return Array.from(set);
  }, [accounts]);

  const activeAnalysis = useMemo(
    () => analyses.find((item) => item.id === activeAnalysisId) || null,
    [analyses, activeAnalysisId],
  );

  // ---- 添加与解析账号 ----

  const handleParsePaste = async () => {
    const text = pasteInput.trim();
    if (!text) {
      showToast('请先粘贴账号主页链接或分享文本', true);
      return;
    }
    setBusy('parse');
    setParseNotice('');
    try {
      const parsed = await parseWatchlistInput(text, true);
      if (!aliveRef.current) return;
      setAddForm((prev) => {
        const urlChanged = Boolean(parsed.url && prev.url && parsed.url !== prev.url);
        return {
          ...prev,
          name: parsed.name || (urlChanged ? '' : prev.name),
          platform: parsed.platform || prev.platform || '其他',
          url: parsed.url || prev.url,
          bio: parsed.bio || (urlChanged ? '' : prev.bio),
          followers: parsed.metrics?.followers || (urlChanged ? '' : prev.followers),
          works_count: parsed.metrics?.works_count || (urlChanged ? '' : prev.works_count),
          likes_total: parsed.metrics?.likes_total || (urlChanged ? '' : prev.likes_total),
        };
      });
      setManualOpen(true);
      setParseNotice(parsed.fetchNote || '已解析基础字段，确认后点击保存即可。');
      setParseTone(
        parsed.fetchStatus === 'restricted' || parsed.fetchStatus === 'failed' || !parsed.name
          ? 'warn'
          : 'info',
      );
    } catch (error) {
      if (!aliveRef.current) return;
      setManualOpen(true);
      setParseTone('error');
      setParseNotice(error instanceof Error ? error.message : '解析失败，可直接手动填写名称与平台。');
    } finally {
      if (aliveRef.current) setBusy('');
    }
  };

  const handleQuickAddOrSave = async (event: React.FormEvent) => {
    event.preventDefault();
    const raw = pasteInput.trim();
    if (!raw && !addForm.name.trim()) {
      showToast('请粘贴账号主页链接/分享文本，或手动填写账号名称', true);
      return;
    }
    setBusy('create');
    setParseNotice('');
    try {
      const res = await createWatchlistAccount({
        input: raw || undefined,
        name: addForm.name.trim() || undefined,
        platform: manualOpen ? addForm.platform : (addForm.platform && addForm.name ? addForm.platform : undefined),
        url: addForm.url.trim() || undefined,
        bio: addForm.bio.trim() || undefined,
        niche: addForm.niche.trim() || undefined,
        tags: addForm.tags.trim() || undefined,
        notes: addForm.notes.trim() || undefined,
        metrics: formToMetrics(addForm),
        fetch: !manualOpen || !addForm.name.trim(),
      });
      if (!aliveRef.current) return;
      setPasteInput('');
      setAddForm(EMPTY_FORM);
      setManualOpen(false);
      await refreshAccounts();
      const note = res.parse?.fetchStatus === 'restricted'
        ? `已添加「${res.account.name}」（该平台访问受限，可点击编辑补充简介）`
        : (res.parse && !res.parse.name && res.account.fetchNote)
          ? `已添加「${res.account.name}」（未提取到真实昵称，可点击「编辑」修改）`
          : `已添加对标账号「${res.account.name}」`;
      showToast(note);
    } catch (error) {
      if (!aliveRef.current) return;
      const msg = error instanceof Error ? error.message : '添加失败';
      // 链接解析受限拿不到账号名时，展开简洁手动填写并保留链接
      if (raw && !manualOpen) {
        try {
          const parsed = await parseWatchlistInput(raw, false);
          if (aliveRef.current) {
            setAddForm((prev) => ({
              ...prev,
              name: parsed.name || prev.name,
              platform: parsed.platform || prev.platform || '其他',
              url: parsed.url || prev.url,
              bio: parsed.bio || prev.bio,
            }));
          }
        } catch {
          /* ignore */
        }
        setManualOpen(true);
      }
      setParseTone('warn');
      setParseNotice(msg);
      showToast(msg, true);
    } finally {
      if (aliveRef.current) setBusy('');
    }
  };

  // ---- 编辑 / 删除 / 刷新 / 记录更新 ----

  const openEditModal = (account: WatchlistAccount) => {
    setEditingAccount(account);
    setEditForm(accountToForm(account));
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingAccount) return;
    if (!editForm.name.trim()) {
      showToast('账号名称不能为空', true);
      return;
    }
    setBusy('edit');
    try {
      const updated = await updateWatchlistAccount(editingAccount.id, {
        name: editForm.name.trim(),
        platform: editForm.platform,
        url: editForm.url.trim(),
        bio: editForm.bio.trim(),
        niche: editForm.niche.trim(),
        tags: editForm.tags,
        notes: editForm.notes.trim(),
        metrics: formToMetrics(editForm),
      });
      if (!aliveRef.current) return;
      setAccounts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setEditingAccount(null);
      showToast(`已保存「${updated.name}」`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存失败', true);
    } finally {
      if (aliveRef.current) setBusy('');
    }
  };

  const handleDeleteAccount = async (account: WatchlistAccount) => {
    if (!window.confirm(`确定删除对标账号「${account.name}」吗？历史分析记录会保留。`)) return;
    setBusy(`delete-${account.id}`);
    try {
      await deleteWatchlistAccount(account.id);
      if (!aliveRef.current) return;
      const next = accounts.filter((item) => item.id !== account.id);
      setAccounts(next);
      syncDiscoverTipCount(next);
      setSelectedIds((prev) => prev.filter((id) => id !== account.id));
      showToast(`已删除「${account.name}」`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除失败', true);
    } finally {
      if (aliveRef.current) setBusy('');
    }
  };

  const handleRefreshAccount = async (account: WatchlistAccount) => {
    setBusy(`refresh-${account.id}`);
    try {
      const res = await refreshWatchlistAccount(account.id);
      if (!aliveRef.current) return;
      setAccounts((prev) => prev.map((item) => (item.id === res.account.id ? res.account : item)));
      showToast(res.note || '已完成公开数据刷新', !res.refreshed && res.account.fetchStatus === 'failed');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '刷新失败', true);
    } finally {
      if (aliveRef.current) setBusy('');
    }
  };

  const openUpdateModal = (account: WatchlistAccount) => {
    setUpdateTarget(account);
    setUpdateTitle('');
    setUpdateDate(new Date().toISOString().slice(0, 10));
    setUpdateMetrics('');
    setUpdateSummary('');
  };

  const handleSaveUpdate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!updateTarget) return;
    if (!updateTitle.trim() && !updateSummary.trim()) {
      showToast('请填写更新标题或要点', true);
      return;
    }
    setBusy('update');
    try {
      const res = await addWatchlistAccountUpdate(updateTarget.id, {
        title: updateTitle.trim(),
        publishedAt: updateDate.trim(),
        metricsText: updateMetrics.trim(),
        summary: updateSummary.trim(),
      });
      if (!aliveRef.current) return;
      setAccounts((prev) => prev.map((item) => (item.id === res.account.id ? res.account : item)));
      setUpdateTarget(null);
      showToast(`已记录「${updateTarget.name}」的一条更新`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '记录更新失败', true);
    } finally {
      if (aliveRef.current) setBusy('');
    }
  };

  // ---- 勾选 1–5 个对比 & 打开 Skill 弹窗 ----

  const handleToggleSelect = (accountId: string) => {
    const res = toggleCompareSelection(selectedIds, accountId, MAX_COMPARE_ACCOUNTS);
    setSelectedIds(res.selectedIds);
    if (res.limitReached && res.message) {
      showToast(res.message, true);
    }
  };

  const openAnalysisModal = (targetIds: string[], presetSkill?: string, presetFocus?: string) => {
    const valid = targetIds.filter((id) => accounts.some((acc) => acc.id === id)).slice(0, MAX_COMPARE_ACCOUNTS);
    if (valid.length === 0) {
      showToast('请先选择至少 1 个对标账号', true);
      return;
    }
    setModalAccountIds(valid);
    if (presetSkill) setSelectedSkillId(presetSkill);
    if (presetFocus !== undefined) setFocusText(presetFocus);
    void refreshSkills();
    void getWatchlistCapabilities().then((res) => {
      if (!aliveRef.current) return;
      setCapabilities(res);
      if (!engineChosenRef.current) {
        setEngine(res.engine.agent.available ? 'agent' : 'local');
      }
    }).catch(() => {});
    setAnalysisModalOpen(true);
  };

  const switchToLocalFallback = () => {
    const fallback = skills.find((item) => item.isDefault && !watchlistSkillRequiresAgent(item))
      || skills.find((item) => !watchlistSkillRequiresAgent(item));
    if (!fallback) {
      showToast('当前没有内置默认「竞品分析」Skill 可降级使用，请前往技能库启用 skill-competitor-analysis', true);
      return;
    }
    engineChosenRef.current = true;
    setEngine('local');
    setSelectedSkillId(fallback.name);
  };

  const closeAnalysisModal = useCallback(() => {
    const hadInFlight = Boolean(analysisAbortRef.current);
    analysisSeqRef.current += 1;
    if (analysisAbortRef.current) {
      analysisAbortRef.current.abort();
      analysisAbortRef.current = null;
    }
    setBusy((current) => (current === 'analyze' ? '' : current));
    setAnalysisModalOpen(false);
    if (hadInFlight) {
      showToast('已取消本次分析');
    }
  }, [showToast]);

  const handleRunAnalysis = async () => {
    if (modalAccountIds.length === 0) return;
    if (!selectedSkill) {
      showToast(skillSelection.message || '请选择一个对标分析 Skill', true);
      return;
    }
    if (!canExecuteWatchlistSkill(selectedSkill, engine, agentAvailable)) {
      showToast(
        watchlistSkillExecutionHint(selectedSkill, engine, agentAvailable) || '所选 Skill 当前无法执行',
        true,
      );
      return;
    }
    analysisAbortRef.current?.abort();
    const controller = new AbortController();
    analysisAbortRef.current = controller;
    const seq = ++analysisSeqRef.current;
    setBusy('analyze');
    try {
      const created = await runWatchlistAnalysis(
        {
          accountIds: modalAccountIds,
          skill: selectedSkill.name,
          engine,
          persona: selectedPersona,
          focus: focusText.trim(),
          authorizeExternal: engine === 'agent',
        },
        { signal: controller.signal },
      );
      if (!aliveRef.current || seq !== analysisSeqRef.current) return;
      setAnalysisModalOpen(false);
      setAnalyses((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setActiveAnalysisId(created.id);
      showToast(
        created.fallbackUsed
          ? '已完成本地结构化分析（无 Agent 运行时或超时已明确降级）'
          : `分析完成：${created.skillDisplayName || created.skillName}`,
      );
      window.setTimeout(() => {
        resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 80);
    } catch (error) {
      if (!aliveRef.current || seq !== analysisSeqRef.current) return;
      if (error instanceof WatchlistApiError && error.aborted) return;
      showToast(error instanceof Error ? error.message : '分析执行失败', true);
    } finally {
      if (analysisAbortRef.current === controller) {
        analysisAbortRef.current = null;
      }
      if (aliveRef.current && seq === analysisSeqRef.current) {
        setBusy((current) => (current === 'analyze' ? '' : current));
      }
    }
  };

  // ---- 历史结果：送选题库 / 复制 / 重跑 / 删除 ----

  const handleExportIdea = async (idea: StudioResultIdea) => {
    if (!activeAnalysis) return;
    setBusyIdeaId(idea.id);
    try {
      const res = await exportWatchlistIdea(activeAnalysis.id, {
        idea_id: idea.id,
        title: idea.title,
      });
      if (!aliveRef.current) return;
      setAnalyses((prev) => prev.map((item) => {
        if (item.id !== activeAnalysis.id) return item;
        const already = (item.exportedIdeas || []).some((e) => e.ideaKey === res.ideaKey);
        if (already) return item;
        return {
          ...item,
          exportedIdeas: [
            ...(item.exportedIdeas || []),
            { ideaKey: res.ideaKey, ideaId: res.ideaId, title: res.title, exportedAt: Date.now() / 1000 },
          ],
        };
      }));
      showToast(res.already ? '该候选题之前已送入选题库' : '已送入选题库');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '送入选题库失败', true);
    } finally {
      if (aliveRef.current) setBusyIdeaId('');
    }
  };

  const handleExportSummaryIdea = async () => {
    if (!activeAnalysis) return;
    setBusy('export-summary');
    try {
      const res = await exportWatchlistIdea(activeAnalysis.id, {});
      if (!aliveRef.current) return;
      setAnalyses((prev) => prev.map((item) => {
        if (item.id !== activeAnalysis.id) return item;
        const already = (item.exportedIdeas || []).some((e) => e.ideaKey === res.ideaKey);
        if (already) return item;
        return {
          ...item,
          exportedIdeas: [
            ...(item.exportedIdeas || []),
            { ideaKey: res.ideaKey, ideaId: res.ideaId, title: res.title, exportedAt: Date.now() / 1000 },
          ],
        };
      }));
      showToast(res.already ? '该分析的候选题已送入选题库' : `已生成候选题并送入选题库：${res.title}`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '送入选题库失败', true);
    } finally {
      if (aliveRef.current) setBusy('');
    }
  };

  const handleCopyMarkdown = async (analysis: WatchlistAnalysis) => {
    const text = (analysis.markdown || analysis.result?.markdown || '').trim();
    if (!text) {
      showToast('当前分析结果没有可复制的文本', true);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(analysis.id);
      showToast('已复制 Markdown 分析报告');
      window.setTimeout(() => {
        if (aliveRef.current) setCopiedId((cur) => (cur === analysis.id ? '' : cur));
      }, 2000);
    } catch {
      showToast('浏览器未授予剪贴板权限，请手动选中结果文本复制', true);
    }
  };

  const handleRerunAnalysis = (analysis: WatchlistAnalysis) => {
    const stillExists = analysis.accountIds.filter((id) => accounts.some((acc) => acc.id === id));
    if (stillExists.length === 0) {
      showToast('该次分析涉及的对标账号已被删除，无法直接重跑', true);
      return;
    }
    openAnalysisModal(stillExists, analysis.skillName, analysis.focus);
  };

  const handleDeleteAnalysis = async (analysis: WatchlistAnalysis) => {
    if (!window.confirm('删除这条历史分析记录吗？')) return;
    try {
      await deleteWatchlistAnalysis(analysis.id);
      if (!aliveRef.current) return;
      const next = analyses.filter((item) => item.id !== analysis.id);
      setAnalyses(next);
      if (activeAnalysisId === analysis.id) {
        setActiveAnalysisId(next[0]?.id || '');
      }
      showToast('已删除分析记录');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除记录失败', true);
    }
  };

  const effectiveEstimate = preview?.estimate
    ?? estimateWatchlistCost(preview?.promptChars || 1200, modalAccountIds.length || 1, engine);

  const exportedIdeaIds = useMemo(
    () => (activeAnalysis?.exportedIdeas || []).map((item) => item.ideaKey),
    [activeAnalysis],
  );

  return (
    <div className={['page-scroll page-canvas', styles.page].join(' ')}>
      <header className="page-head">
        <div>
          <h1 className="page-title">
            <IconLayers size={21} />
            {WATCHLIST_TITLE}
          </h1>
          <p className="page-subtitle">{WATCHLIST_SUBTITLE}</p>
        </div>
        <div className="page-head-actions">
          {selectedIds.length > 0 && (
            <Button
              variant="primary"
              size="sm"
              icon={<IconSparkle size={14} />}
              onClick={() => openAnalysisModal(selectedIds)}
            >
              对比分析（{selectedIds.length}/{MAX_COMPARE_ACCOUNTS}）
            </Button>
          )}
          {onOpenSkills && (
            <Button variant="secondary" size="sm" onClick={onOpenSkills}>
              管理分析 Skill
            </Button>
          )}
        </div>
      </header>

      {toast && (
        <div className={[styles.toast, toast.error ? styles.toastError : ''].filter(Boolean).join(' ')} role="status">
          {toast.text}
        </div>
      )}

      {/* 添加对标账号：粘贴主页链接/分享文本为主，受限或失败时保留简洁手动填写 */}
      <Card title="添加对标账号">
        <p className={styles.cardLead}>
          粘贴账号主页链接或平台分享文本；优先按本地规则与公开页信息自动带出，不绕过登录或验证码，也不采集评论区。
        </p>
        <form onSubmit={(e) => void handleQuickAddOrSave(e)}>
          <div className={styles.addBar}>
            <span className={styles.linkIcon} aria-hidden="true">
              <IconLink size={15} />
            </span>
            <input
              className={styles.linkInput}
              type="text"
              value={pasteInput}
              onChange={(event) => {
                setPasteInput(event.target.value);
                if (parseNotice) setParseNotice('');
              }}
              placeholder="粘贴小红书/抖音/B站/知乎/微博账号主页链接或分享文本，例如：我在小红书发现了宝藏博主【xxx】 https://..."
              aria-label="粘贴账号主页链接或分享文本"
            />
            <Button
              variant="secondary"
              size="sm"
              disabled={busy === 'parse' || busy === 'create' || !pasteInput.trim()}
              onClick={() => void handleParsePaste()}
            >
              {busy === 'parse' ? '识别中…' : '解析识别'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="submit"
              icon={<IconPlus size={14} />}
              disabled={busy === 'create' || busy === 'parse'}
            >
              {busy === 'create' ? '添加中…' : manualOpen ? '保存对标账号' : '添加'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setManualOpen((open) => !open)}
            >
              {manualOpen ? '收起手动字段' : '手动填写'}
            </Button>
          </div>

          {parseNotice && (
            <p
              className={[
                styles.parseNotice,
                parseTone === 'warn' ? styles.noticeWarn : parseTone === 'error' ? styles.noticeError : '',
              ].filter(Boolean).join(' ')}
              role="status"
            >
              {parseNotice}
            </p>
          )}

          {manualOpen && (
            <div className={styles.manualPanel}>
              <div className={styles.formGrid}>
                <label className={styles.fieldGroup}>
                  <span>账号名称 *</span>
                  <input
                    className={styles.input}
                    value={addForm.name}
                    onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="例如：阿满观察"
                  />
                </label>
                <label className={styles.fieldGroup}>
                  <span>平台</span>
                  <select
                    className={styles.input}
                    value={addForm.platform}
                    onChange={(e) => setAddForm((f) => ({ ...f, platform: e.target.value }))}
                  >
                    {WATCHLIST_PLATFORMS.map((plat) => (
                      <option key={plat} value={plat}>{plat}</option>
                    ))}
                  </select>
                </label>
                <label className={styles.fieldGroup}>
                  <span>主页链接</span>
                  <input
                    className={styles.input}
                    value={addForm.url}
                    onChange={(e) => setAddForm((f) => ({ ...f, url: e.target.value }))}
                    placeholder="https://..."
                  />
                </label>
                <label className={styles.fieldGroup}>
                  <span>赛道 / 定位标签</span>
                  <input
                    className={styles.input}
                    value={addForm.niche}
                    onChange={(e) => setAddForm((f) => ({ ...f, niche: e.target.value }))}
                    placeholder="例如：极简效率 / 个人IP"
                  />
                </label>
                <label className={styles.fieldGroup}>
                  <span>粉丝数（公开）</span>
                  <input
                    className={styles.input}
                    value={addForm.followers}
                    onChange={(e) => setAddForm((f) => ({ ...f, followers: e.target.value }))}
                    placeholder="如 12.4万（拿不到可留空）"
                  />
                </label>
                <label className={styles.fieldGroup}>
                  <span>作品数（公开）</span>
                  <input
                    className={styles.input}
                    value={addForm.works_count}
                    onChange={(e) => setAddForm((f) => ({ ...f, works_count: e.target.value }))}
                    placeholder="如 168"
                  />
                </label>
                <label className={styles.fieldGroup}>
                  <span>获赞数（公开）</span>
                  <input
                    className={styles.input}
                    value={addForm.likes_total}
                    onChange={(e) => setAddForm((f) => ({ ...f, likes_total: e.target.value }))}
                    placeholder="如 56万"
                  />
                </label>
                <label className={styles.fieldGroup}>
                  <span>更新频率</span>
                  <input
                    className={styles.input}
                    value={addForm.update_freq}
                    onChange={(e) => setAddForm((f) => ({ ...f, update_freq: e.target.value }))}
                    placeholder="如 周更 3 条"
                  />
                </label>
              </div>
              <div className={styles.formGridTwo}>
                <label className={styles.fieldGroup}>
                  <span>公开简介</span>
                  <textarea
                    className={styles.textarea}
                    rows={2}
                    value={addForm.bio}
                    onChange={(e) => setAddForm((f) => ({ ...f, bio: e.target.value }))}
                    placeholder="粘贴账号主页简介（平台受限时可手填）"
                  />
                </label>
                <label className={styles.fieldGroup}>
                  <span>观察备注</span>
                  <textarea
                    className={styles.textarea}
                    rows={2}
                    value={addForm.notes}
                    onChange={(e) => setAddForm((f) => ({ ...f, notes: e.target.value }))}
                    placeholder="记录你为什么关注它、值得借鉴的表达或差异点"
                  />
                </label>
              </div>
            </div>
          )}
        </form>
      </Card>

      {/* 账号列表轻量看板 */}
      <section className={styles.section} aria-labelledby="wl-accounts-title">
        <div className={styles.sectionHead}>
          <div className={styles.sectionTitleGroup}>
            <h2 className={styles.sectionTitle} id="wl-accounts-title">对标账号看板</h2>
            <span className={styles.sectionMeta}>
              共 {accounts.length} 个账号 · 勾选 1–{MAX_COMPARE_ACCOUNTS} 个可横向对比
            </span>
          </div>

          <div className={styles.toolbar}>
            <label className={styles.searchWrap}>
              <IconSearch size={14} />
              <input
                className={styles.searchInput}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选账号名、赛道或备注"
                aria-label="筛选对标账号"
              />
            </label>
            {selectedIds.length > 0 && (
              <div className={styles.compareBar}>
                <span className={styles.compareCount}>
                  已选 {selectedIds.length}/{MAX_COMPARE_ACCOUNTS}
                </span>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<IconSparkle size={13} />}
                  onClick={() => openAnalysisModal(selectedIds)}
                >
                  {selectedIds.length === 1 ? '深度分析' : `对比分析（${selectedIds.length}）`}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
                  清空
                </Button>
              </div>
            )}
          </div>
        </div>

        {activePlatforms.length > 1 && (
          <div className={styles.filterPills} role="tablist" aria-label="按平台筛选">
            <button
              type="button"
              className={[styles.pill, !platformFilter ? styles.pillActive : ''].filter(Boolean).join(' ')}
              onClick={() => setPlatformFilter('')}
            >
              全部（{accounts.length}）
            </button>
            {activePlatforms.map((plat) => (
              <button
                key={plat}
                type="button"
                className={[styles.pill, platformFilter === plat ? styles.pillActive : ''].filter(Boolean).join(' ')}
                onClick={() => setPlatformFilter(plat)}
              >
                {plat}
              </button>
            ))}
          </div>
        )}

        {accountsError && (
          <div className={styles.errorBox} role="alert">
            <span>{accountsError}</span>
            <Button variant="secondary" size="sm" onClick={() => void refreshAccounts()}>重试</Button>
          </div>
        )}

        {accountsLoading && accounts.length === 0 ? (
          <div className={styles.emptyBox} role="status">正在加载对标账号…</div>
        ) : accounts.length === 0 ? (
          <div className={styles.emptyBox} role="note">
            <strong>还没有添加对标账号</strong>
            <span>在上方粘贴一个账号主页链接或分享文本，或点「手动填写」录入你的第一个常看账号。</span>
          </div>
        ) : filteredAccounts.length === 0 ? (
          <div className={styles.emptyBox} role="note">
            <strong>没有匹配的对标账号</strong>
            <span>试试清空筛选条件或更换关键词。</span>
          </div>
        ) : (
          <div className={styles.accountGrid}>
            {filteredAccounts.map((account) => {
              const checked = selectedIds.includes(account.id);
              const metrics = account.metrics || {};
              const latestUpdate = (account.recentUpdates || [])[0];
              const isRefreshing = busy === `refresh-${account.id}`;
              return (
                <article
                  key={account.id}
                  className={[styles.accountCard, checked ? styles.accountCardSelected : ''].filter(Boolean).join(' ')}
                >
                  <div className={styles.accountTop}>
                    <label className={styles.checkWrap} title="勾选参与 1–5 个账号对比分析">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleSelect(account.id)}
                        aria-label={`选择对标账号 ${account.name} 参与对比`}
                      />
                    </label>
                    <span className={styles.avatar} aria-hidden="true">{avatarChar(account.name)}</span>
                    <div className={styles.accountInfo}>
                      <div className={styles.accountNameRow}>
                        <strong className={styles.accountName}>{account.name}</strong>
                        <Badge tone="neutral">{account.platform || '其他'}</Badge>
                        {account.niche && <Badge tone="draft">{account.niche}</Badge>}
                      </div>
                      <div className={styles.accountMeta}>
                        <span>{fetchStatusLabel(account.fetchStatus)}</span>
                        {account.lastRefreshedAt > 0 && (
                          <span>· 刷新于 {formatDateTime(account.lastRefreshedAt)}</span>
                        )}
                        {account.url && (
                          <a
                            href={account.url}
                            target="_blank"
                            rel="noreferrer"
                            className={styles.extLink}
                          >
                            主页 <IconExternal size={11} />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>

                  {account.bio && <p className={styles.accountBio}>{account.bio}</p>}
                  {account.notes && (
                    <p className={styles.accountNotes}>
                      <strong>观察备注：</strong>{account.notes}
                    </p>
                  )}

                  <dl className={styles.stats}>
                    <div>
                      <dt>粉丝</dt>
                      <dd>{metrics.followers || '—'}</dd>
                    </div>
                    <div>
                      <dt>作品</dt>
                      <dd>{metrics.works_count || '—'}</dd>
                    </div>
                    <div>
                      <dt>获赞 / 节奏</dt>
                      <dd>{metrics.likes_total || metrics.update_freq || '—'}</dd>
                    </div>
                  </dl>

                  <div className={styles.updateBox}>
                    <div className={styles.updateHead}>
                      <span className={styles.updateTitle}>
                        最近更新（{account.recentUpdates?.length || 0} 条记录）
                      </span>
                      <button
                        type="button"
                        className={styles.inlineLink}
                        onClick={() => openUpdateModal(account)}
                      >
                        + 记录更新
                      </button>
                    </div>
                    {latestUpdate ? (
                      <div className={styles.latestUpdate}>
                        <strong>{latestUpdate.title}</strong>
                        <span className={styles.latestMeta}>
                          {[latestUpdate.publishedAt, latestUpdate.metricsText].filter(Boolean).join(' · ') || '已记录'}
                        </span>
                      </div>
                    ) : metrics.last_post_title ? (
                      <div className={styles.latestUpdate}>
                        <strong>{metrics.last_post_title}</strong>
                        {metrics.last_post_at && <span className={styles.latestMeta}>{metrics.last_post_at}</span>}
                      </div>
                    ) : (
                      <p className={styles.updateEmpty}>暂未记录最近更新，可手动刷新公开数据或登记一条代表作。</p>
                    )}
                    {account.fetchNote && (
                      account.fetchStatus === 'restricted'
                      || (account.fetchStatus === 'partial' && /通用标题|账号 ID/.test(account.fetchNote))
                    ) && (
                      <p className={styles.restrictedNote}>{account.fetchNote}</p>
                    )}
                  </div>

                  <div className={styles.accountActions}>
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<IconSparkle size={13} />}
                      onClick={() => openAnalysisModal([account.id])}
                    >
                      深度分析
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<IconRefresh size={13} />}
                      disabled={isRefreshing || Boolean(busy)}
                      onClick={() => void handleRefreshAccount(account)}
                    >
                      {isRefreshing ? '刷新中…' : '刷新数据'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<IconEdit size={13} />}
                      onClick={() => openEditModal(account)}
                    >
                      编辑
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<IconTrash size={13} />}
                      onClick={() => void handleDeleteAccount(account)}
                      aria-label={`删除 ${account.name}`}
                    >
                      删除
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* 深度分析结果与本地历史记录 */}
      <section className={styles.section} ref={resultRef} aria-labelledby="wl-analysis-history-title">
        <div className={styles.sectionHead}>
          <div className={styles.sectionTitleGroup}>
            <h2 className={styles.sectionTitle} id="wl-analysis-history-title">分析结果与历史记录</h2>
            <span className={styles.sectionMeta}>
              已本地保存 {analyses.length} 条记录 · 支持回看、复制、重跑与一键送选题库
            </span>
          </div>
          {onOpenIdeas && (
            <Button variant="ghost" size="sm" icon={<IconIdea size={14} />} onClick={onOpenIdeas}>
              打开选题库
            </Button>
          )}
        </div>

        {analyses.length === 0 ? (
          <div className={styles.emptyBox} role="note">
            <strong>还没有深度分析记录</strong>
            <span>点击任意对标账号旁的「深度分析」，或勾选 1–5 个账号点击「对比分析」，即可选择 Skill 开始分析。</span>
          </div>
        ) : (
          <div className={styles.analysisLayout}>
            <aside className={styles.historyList} aria-label="历史分析记录">
              {analyses.map((item) => {
                const isActive = item.id === activeAnalysis?.id;
                return (
                  <div
                    key={item.id}
                    className={[styles.historyItem, isActive ? styles.historyItemActive : ''].filter(Boolean).join(' ')}
                  >
                    <button
                      type="button"
                      className={styles.historySelect}
                      onClick={() => setActiveAnalysisId(item.id)}
                    >
                      <div className={styles.historyTop}>
                        <strong>{item.accountNames.join(' vs ') || '对标分析'}</strong>
                        <Badge tone={item.engine === 'agent' ? 'progress' : 'neutral'}>
                          {item.engine === 'agent' ? 'AI' : '本地兜底'}
                        </Badge>
                      </div>
                      <div className={styles.historyMeta}>
                        <span>{item.skillDisplayName || item.skillName}</span>
                        <span>· {item.mode === 'compare' ? `对比 ${item.accountIds.length} 个` : '单账号'}</span>
                        <span>· {formatDateTime(item.createdAt)}</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      className={styles.historyDelete}
                      aria-label="删除这条分析记录"
                      onClick={() => void handleDeleteAnalysis(item)}
                    >
                      <IconTrash size={12} />
                    </button>
                  </div>
                );
              })}
            </aside>

            <div className={styles.resultPanel}>
              {activeAnalysis && (
                <>
                  <div className={styles.resultToolbar}>
                    <div className={styles.resultMeta}>
                      <strong>{activeAnalysis.accountNames.join(' · ')}</strong>
                      <span className={styles.sectionMeta}>
                        {activeAnalysis.skillDisplayName || activeAnalysis.skillName}
                        {' · '}
                        {activeAnalysis.engine === 'agent'
                          ? `${activeAnalysis.runtime || 'Agent'} / ${activeAnalysis.model || '默认模型'}`
                          : '本地结构化分析（零 Token）'}
                        {' · '}
                        {formatDateTime(activeAnalysis.createdAt)}
                      </span>
                    </div>
                    <div className={styles.resultActions}>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={copiedId === activeAnalysis.id ? <IconCheck size={13} /> : <IconCopy size={13} />}
                        onClick={() => void handleCopyMarkdown(activeAnalysis)}
                      >
                        {copiedId === activeAnalysis.id ? '已复制' : '复制报告'}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<IconRetry size={13} />}
                        onClick={() => handleRerunAnalysis(activeAnalysis)}
                      >
                        重跑
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        icon={<IconIdea size={13} />}
                        disabled={busy === 'export-summary'}
                        onClick={() => void handleExportSummaryIdea()}
                      >
                        {busy === 'export-summary' ? '送入中…' : '一键送选题库'}
                      </Button>
                    </div>
                  </div>

                  <BreakdownResultView
                    result={activeAnalysis.result}
                    heading="对标分析结果"
                    subtitleSuffix="通用分节渲染，支持一键送入选题库。"
                    onExportIdea={handleExportIdea}
                    exportedIdeaIds={exportedIdeaIds}
                    busyIdeaId={busyIdeaId}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Skill 选择与确认弹窗（复用 RI-022 状态机与 AI 消耗明示） */}
      <Modal
        open={analysisModalOpen}
        onClose={closeAnalysisModal}
        title={modalAccountIds.length > 1 ? `对标对比分析（${modalAccountIds.length} 个账号）` : '对标账号深度分析'}
        description="按需选择可用分析 Skill，确认引擎与预估消耗后再执行；配置大模型 API Key 即可原生执行（无需安装 OpenClaw），未配置时支持一键本地结构化兜底。"
        size="md"
        footer={(
          <div className={styles.modalFooter}>
            {skillModalPhase === 'loading' ? (
              <Button variant="primary" disabled>加载 Skill 中…</Button>
            ) : skillModalPhase === 'error' ? (
              <Button variant="primary" onClick={() => void refreshSkills()}>重新加载 Skill</Button>
            ) : skillModalPhase === 'empty' ? (
              onOpenSkills ? (
                <Button
                  variant="primary"
                  onClick={() => { closeAnalysisModal(); onOpenSkills(); }}
                >
                  前往技能库
                </Button>
              ) : null
            ) : engine === 'agent' && !agentAvailable ? (
              <Button variant="primary" onClick={switchToLocalFallback}>
                改用本地结构化分析兜底（零 Token）
              </Button>
            ) : selectedSkill && watchlistSkillRequiresAgent(selectedSkill) && engine !== 'agent' && agentAvailable ? (
              <Button
                variant="primary"
                onClick={() => { engineChosenRef.current = true; setEngine('agent'); }}
              >
                切换到 AI 分析以执行该 Skill
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={
                  busy === 'analyze'
                  || !skillSelection.canStart
                  || !canExecuteWatchlistSkill(selectedSkill, engine, agentAvailable)
                }
                onClick={() => void handleRunAnalysis()}
              >
                {busy === 'analyze'
                  ? '分析执行中…'
                  : engine === 'agent'
                    ? '确认调用模型并开始分析'
                    : '开始本地结构化分析（零 Token）'}
              </Button>
            )}
            <Button variant="ghost" onClick={closeAnalysisModal}>
              {busy === 'analyze' ? '取消分析' : '取消'}
            </Button>
          </div>
        )}
      >
        <div className={styles.modalBlock}>
          <div className={styles.modalRow}>
            <span>分析对象</span>
            <strong>{modalAccounts.length} 个对标账号</strong>
          </div>
          <div className={styles.targetChips}>
            {modalAccounts.map((acc) => (
              <span key={acc.id} className={styles.targetChip}>
                {acc.name} · {acc.platform || '其他'}
              </span>
            ))}
          </div>
        </div>

        <div className={styles.modalBlock}>
          <div className={styles.modalRow}>
            <span>选择对标分析 Skill</span>
            <strong>{skillModalPhase === 'loading' ? '加载中…' : `${skillSelection.count} 个可用`}</strong>
          </div>

          {skillsError && (
            <div className={styles.noticeErrorBox} role="alert">
              <span>{skillsError}</span>
              <button type="button" className={styles.inlineLink} onClick={() => void refreshSkills()}>
                重试
              </button>
            </div>
          )}

          {skillModalPhase === 'loading' ? (
            <div className={styles.loadingRow} role="status" aria-live="polite">
              <span className={styles.spinner} aria-hidden="true" />
              <span>正在加载可用对标分析 Skill…</span>
            </div>
          ) : skillModalPhase === 'error' ? (
            <p className={styles.modalHint}>
              读取对标分析 Skill 列表失败，请点击「重试」或确认后端服务已运行。
            </p>
          ) : skillModalPhase === 'empty' ? (
            <div className={styles.emptySkillBox} role="status">
              <p>{skillSelection.message}</p>
              {onOpenSkills && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => { closeAnalysisModal(); onOpenSkills(); }}
                >
                  前往技能库添加或启用
                </Button>
              )}
            </div>
          ) : (
            <div className={styles.skillList} role="radiogroup" aria-label="对标分析 Skill">
              {skillSelection.list.map((skill) => {
                const checked = skillSelection.selectedId === skill.name;
                const originLabel = skill.origin === 'builtin'
                  ? '内置'
                  : skill.origin === 'generated' ? '本地草稿' : '已导入';
                return (
                  <label
                    key={skill.name}
                    className={[styles.skillOption, checked ? styles.skillOptionSelected : ''].filter(Boolean).join(' ')}
                  >
                    <input
                      type="radio"
                      name="watchlist-skill"
                      value={skill.name}
                      checked={checked}
                      onChange={() => {
                        const picked = selectWatchlistSkillById(skills, skill.name);
                        if (picked) setSelectedSkillId(picked.name);
                      }}
                    />
                    <div className={styles.skillOptionBody}>
                      <div className={styles.skillOptionHead}>
                        <strong>{watchlistSkillDisplayLabel(skill)}</strong>
                        <Badge tone="neutral">{originLabel}</Badge>
                        {skill.isDefault && <Badge tone="draft">默认</Badge>}
                        {watchlistSkillRequiresAgent(skill) && <Badge tone="progress">需 AI 运行时</Badge>}
                      </div>
                      {skill.description && <p className={styles.skillOptionDesc}>{skill.description}</p>}
                    </div>
                  </label>
                );
              })}
              {skillSelection.status === 'single' && (
                <p className={styles.modalHint}>当前仅 1 个可用对标分析 Skill，已默认自动勾选。</p>
              )}
              {skillSelection.status === 'multiple' && !selectedSkill && (
                <p className={styles.modalHint}>{skillSelection.message}</p>
              )}
              {selectedSkill && watchlistSkillExecutionHint(selectedSkill, engine, agentAvailable) && (
                <p className={styles.warningBox} role="status">
                  {watchlistSkillExecutionHint(selectedSkill, engine, agentAvailable)}
                </p>
              )}
            </div>
          )}
        </div>

        <div className={styles.modalBlock}>
          <div className={styles.modalRow}>
            <span>
              {engine === 'agent' && <AiMark />} 分析引擎与 AI 消耗
            </span>
            <select
              className={styles.compactSelect}
              aria-label="分析引擎"
              value={engine}
              onChange={(e) => {
                engineChosenRef.current = true;
                setEngine(e.target.value as 'local' | 'agent');
              }}
            >
              <option value="agent" disabled={!agentAvailable}>
                AI 深度分析（调用模型，消耗 Token）
              </option>
              <option value="local">本地结构化分析兜底（零模型 / 零 Token）</option>
            </select>
          </div>

          {engine === 'agent' && agentAvailable ? (
            <>
              <p className={styles.modalText}>
                运行时：{agentInfo?.runtime || '未提供'} · 模型：{agentInfo?.model || '未提供'}
              </p>
              <p className={styles.warningBox}>
                AI 消耗明示：将把所选 {modalAccountIds.length} 个账号的公开资料、更新记录与观察备注发送给已配置大模型（{agentInfo?.model || '默认模型'}），并产生模型 Token 消耗。
              </p>
              <p className={styles.modalText}>
                {previewLoading ? '正在估算 Token…' : (
                  <>
                    预计输入 {formatWatchlistTokens(effectiveEstimate.inputTokens)}，输出 {formatWatchlistTokens(effectiveEstimate.outputTokens)}，
                    合计 <strong>{formatWatchlistTokens(effectiveEstimate.totalTokens)} tokens</strong>。{effectiveEstimate.note}
                  </>
                )}
              </p>
            </>
          ) : (
            <>
              {!agentAvailable && (
                <div className={styles.warningBox} role="alert">
                  <IconAlert size={14} />
                  <span>
                    请先在设置中配置大模型 API Key（无需安装 OpenClaw）；当前没有可用的 Agent 运行时（{agentInfo?.runtime || '未配置'}）：无法调用大模型，已明确提供本地结构化分析兜底，不静默失败。
                  </span>
                </div>
              )}
              <p className={styles.modalText}>
                本地结构化分析不调用模型，预计 Token 消耗 <strong>0</strong>，也不会将资料外发。
              </p>
            </>
          )}
        </div>

        <div className={styles.modalBlock}>
          <div className={styles.formGridTwo}>
            <label className={styles.fieldGroup}>
              <span>结合我的账号画像（可选）</span>
              <select
                className={styles.input}
                value={selectedPersona}
                onChange={(e) => setSelectedPersona(e.target.value)}
              >
                <option value="">不引用画像（通用模式）</option>
                {personas.map((item) => (
                  <option key={item.name} value={item.name}>{item.name}</option>
                ))}
              </select>
            </label>
            <label className={styles.fieldGroup}>
              <span>本次关注重点（可选）</span>
              <input
                className={styles.input}
                value={focusText}
                onChange={(e) => setFocusText(e.target.value)}
                placeholder="例如：选题结构、差异化切入、本周可抄作业动作"
              />
            </label>
          </div>
        </div>
      </Modal>

      {/* 编辑账号弹窗 */}
      <Modal
        open={Boolean(editingAccount)}
        onClose={() => { if (busy !== 'edit') setEditingAccount(null); }}
        title={`编辑对标账号 · ${editingAccount?.name || ''}`}
        size="md"
        footer={(
          <div className={styles.modalFooter}>
            <Button variant="primary" disabled={busy === 'edit'} onClick={(e) => void handleSaveEdit(e)}>
              {busy === 'edit' ? '保存中…' : '保存修改'}
            </Button>
            <Button variant="ghost" disabled={busy === 'edit'} onClick={() => setEditingAccount(null)}>
              取消
            </Button>
          </div>
        )}
      >
        <form className={styles.modalForm} onSubmit={(e) => void handleSaveEdit(e)}>
          <div className={styles.formGridTwo}>
            <label className={styles.fieldGroup}>
              <span>账号名称 *</span>
              <input
                className={styles.input}
                value={editForm.name}
                onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
              />
            </label>
            <label className={styles.fieldGroup}>
              <span>平台</span>
              <select
                className={styles.input}
                value={editForm.platform}
                onChange={(e) => setEditForm((f) => ({ ...f, platform: e.target.value }))}
              >
                {WATCHLIST_PLATFORMS.map((plat) => (
                  <option key={plat} value={plat}>{plat}</option>
                ))}
              </select>
            </label>
            <label className={styles.fieldGroup}>
              <span>主页链接</span>
              <input
                className={styles.input}
                value={editForm.url}
                onChange={(e) => setEditForm((f) => ({ ...f, url: e.target.value }))}
              />
            </label>
            <label className={styles.fieldGroup}>
              <span>赛道 / 定位</span>
              <input
                className={styles.input}
                value={editForm.niche}
                onChange={(e) => setEditForm((f) => ({ ...f, niche: e.target.value }))}
              />
            </label>
            <label className={styles.fieldGroup}>
              <span>粉丝数（公开）</span>
              <input
                className={styles.input}
                value={editForm.followers}
                onChange={(e) => setEditForm((f) => ({ ...f, followers: e.target.value }))}
              />
            </label>
            <label className={styles.fieldGroup}>
              <span>作品数（公开）</span>
              <input
                className={styles.input}
                value={editForm.works_count}
                onChange={(e) => setEditForm((f) => ({ ...f, works_count: e.target.value }))}
              />
            </label>
            <label className={styles.fieldGroup}>
              <span>获赞数（公开）</span>
              <input
                className={styles.input}
                value={editForm.likes_total}
                onChange={(e) => setEditForm((f) => ({ ...f, likes_total: e.target.value }))}
              />
            </label>
            <label className={styles.fieldGroup}>
              <span>更新频率</span>
              <input
                className={styles.input}
                value={editForm.update_freq}
                onChange={(e) => setEditForm((f) => ({ ...f, update_freq: e.target.value }))}
              />
            </label>
          </div>
          <label className={styles.fieldGroup}>
            <span>标签（逗号分隔）</span>
            <input
              className={styles.input}
              value={editForm.tags}
              onChange={(e) => setEditForm((f) => ({ ...f, tags: e.target.value }))}
              placeholder="例如：口播，复盘，效率工具"
            />
          </label>
          <label className={styles.fieldGroup}>
            <span>公开简介</span>
            <textarea
              className={styles.textarea}
              rows={2}
              value={editForm.bio}
              onChange={(e) => setEditForm((f) => ({ ...f, bio: e.target.value }))}
            />
          </label>
          <label className={styles.fieldGroup}>
            <span>观察备注</span>
            <textarea
              className={styles.textarea}
              rows={3}
              value={editForm.notes}
              onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </label>
        </form>
      </Modal>

      {/* 记录最近更新弹窗（不做评论区） */}
      <Modal
        open={Boolean(updateTarget)}
        onClose={() => { if (busy !== 'update') setUpdateTarget(null); }}
        title={`记录更新 · ${updateTarget?.name || ''}`}
        description="随手记一条该对标账号的近期代表作或动态，深度分析时会自动带上。"
        size="sm"
        footer={(
          <div className={styles.modalFooter}>
            <Button variant="primary" disabled={busy === 'update'} onClick={(e) => void handleSaveUpdate(e)}>
              {busy === 'update' ? '保存中…' : '保存记录'}
            </Button>
            <Button variant="ghost" disabled={busy === 'update'} onClick={() => setUpdateTarget(null)}>
              取消
            </Button>
          </div>
        )}
      >
        <form className={styles.modalForm} onSubmit={(e) => void handleSaveUpdate(e)}>
          <label className={styles.fieldGroup}>
            <span>作品标题 / 更新主题 *</span>
            <input
              className={styles.input}
              value={updateTitle}
              onChange={(e) => setUpdateTitle(e.target.value)}
              placeholder="例如：3 个动作把周更效率提一倍"
            />
          </label>
          <div className={styles.formGridTwo}>
            <label className={styles.fieldGroup}>
              <span>发布日期</span>
              <input
                className={styles.input}
                type="date"
                value={updateDate}
                onChange={(e) => setUpdateDate(e.target.value)}
              />
            </label>
            <label className={styles.fieldGroup}>
              <span>公开互动数据</span>
              <input
                className={styles.input}
                value={updateMetrics}
                onChange={(e) => setUpdateMetrics(e.target.value)}
                placeholder="例如：赞 4.2k · 藏 1.8k"
              />
            </label>
          </div>
          <label className={styles.fieldGroup}>
            <span>要点记录（可选）</span>
            <textarea
              className={styles.textarea}
              rows={3}
              value={updateSummary}
              onChange={(e) => setUpdateSummary(e.target.value)}
              placeholder="记录开头钩子、形式或为什么值得关注"
            />
          </label>
        </form>
      </Modal>
    </div>
  );
}
