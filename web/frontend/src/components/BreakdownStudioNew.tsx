import { AiMark } from './AiMark';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import Drawer from './ui/Drawer';
import Modal from './ui/Modal';
import Button from './ui/Button';
import {
  addStudioMaterial, cancelStudioRun, openXhsAccount, collectStudioWork, createStudioRun, createStudioWork,
  exportStudioIdea, getStudioCapabilities, getStudioRun, getStudioSample, getStudioWork, listBreakdownSkills,
  listStudioPlans, patchStudioMaterial, previewStudioRun, rerunStudioItem, retryStudioRun, saveStudioPlan,
  studioAssetUrl, uploadStudioAssets, transcribeStudioVideo,
} from '../lib/breakdownStudioApi';
import type {
  StudioBreakdownSkill, StudioCapabilities, StudioMaterial, StudioPlansResponse, StudioPreview,
  StudioResultIdea, StudioRunDetail, StudioRunItem, StudioWorkDetail,
} from '../lib/breakdownStudioApi';
import { fetchPersonas } from '../lib/api';
import type { PersonaItem } from '../lib/api';
import BreakdownResultView from './BreakdownResultView';
import { estimateAnalysisCost, formatTokenEstimate } from '../lib/breakdownAnalysis';
import {
  canExecuteSelectedSkill, resolveSkillModalPhase, resolveSkillSelection, selectSkillById,
  skillDisplayLabel, skillExecutionHint, skillRequiresAgent,
} from '../lib/breakdownSkills';
import {
  metricNames, DIMENSION_LABELS, DIMENSION_ORDER, DIMENSION_REQUIREMENTS,
  cx, fmtTime, itemStatusLabel, materialOf, materialsOf,
} from './breakdownStudioShared';
import {
  IconCheck, IconEdit, IconFile, IconImage, IconMic, IconPlus,
  IconRefresh, IconRetry, IconSend, IconStop, IconTag, IconTrash, IconVideo, IconX,
} from './icons';

interface NewTabProps {
  persona: string;
  seedWorkId: string;
  seedToken: number;
  onViewArchive: (workId: string, runId?: string) => void;
  onOpenPlans: () => void;
  onOpenSkills?: () => void;
  showToast: (text: string, error?: boolean) => void;
}

const DRAFT_KEY = 'follvkit_bs_new_draft_v1';
type InputMode = 'text' | 'assets' | 'video';
interface Draft {
  input?: string;
  mode?: InputMode;
  fixture?: string;
  planId?: string;
  workId?: string;
  persona?: string;
}

function readDraft(): Draft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    const saved = raw ? JSON.parse(raw) as Draft : {};
    // Older drafts could carry a sample flag after the user pasted a real URL.
    if (saved.fixture && /https?:\/\//i.test(saved.input || '')) {
      saved.fixture = '';
      saved.workId = '';
    }
    return saved;
  } catch {
    return {};
  }
}

function optionLabel(kind: string): string {
  return DIMENSION_LABELS[kind] || kind;
}

export default function BreakdownStudioNew({
  persona, seedWorkId, seedToken, onViewArchive, onOpenPlans, onOpenSkills, showToast,
}: NewTabProps) {
  const draft = useRef<Draft>(readDraft());
  const [input, setInput] = useState(draft.current.input ?? '');
  const [mode, setMode] = useState<InputMode>(draft.current.mode ?? 'text');
  const [fixture, setFixture] = useState(draft.current.fixture ?? '');
  const [work, setWork] = useState<StudioWorkDetail | null>(null);
  const [plans, setPlans] = useState<StudioPlansResponse | null>(null);
  const [planId, setPlanId] = useState(draft.current.planId ?? 'system-quick');
  const [customDims, setCustomDims] = useState<string[] | null>(null);
  const [personaName, setPersonaName] = useState(draft.current.persona ?? persona);
  const [personas, setPersonas] = useState<PersonaItem[]>([]);
  const [question, setQuestion] = useState('');
  const [topicCount, setTopicCount] = useState(3);
  const [engine, setEngine] = useState<'local' | 'agent'>('agent');
  const engineChosenRef = useRef(false);
  const [debugFail, setDebugFail] = useState('');
  const [capabilities, setCapabilities] = useState<StudioCapabilities | null>(null);
  const [preview, setPreview] = useState<StudioPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [run, setRun] = useState<StudioRunDetail | null>(null);
  const [completed, setCompleted] = useState<{ runId: string; status: 'success' | 'partial' } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [breakdownSkills, setBreakdownSkills] = useState<StudioBreakdownSkill[]>([]);
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState('');
  const [selectedSkillId, setSelectedSkillId] = useState('');
  const [exportedIdeaIds, setExportedIdeaIds] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [planName, setPlanName] = useState('');
  const [editingMaterial, setEditingMaterial] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [bodyOpen, setBodyOpen] = useState(false);
  const [bodyText, setBodyText] = useState('');
  const [commentLimit, setCommentLimit] = useState(20);
  const [showAll, setShowAll] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentsText, setCommentsText] = useState('');
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [metrics, setMetrics] = useState({
    views: '', likes: '', comments: '', collects: '', shares: '',
    sampled_at: '', window: '', baseline_views: '', baseline_sample_size: '',
  });
  const imageRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const subtitleRef = useRef<HTMLInputElement>(null);
  const commentsFileRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLElement>(null);
  const completionRef = useRef('');
  const pollRef = useRef<number | null>(null);
  const aliveRef = useRef(true);

  const refreshBreakdownSkills = useCallback(async () => {
    setSkillsLoading(true);
    setSkillsError('');
    try {
      const res = await listBreakdownSkills();
      if (!aliveRef.current) return;
      const items = Array.isArray(res.items) ? res.items : (Array.isArray(res.skills) ? res.skills : []);
      setBreakdownSkills(items);
      setSkillsLoaded(true);
    } catch (error) {
      if (!aliveRef.current) return;
      setSkillsError(error instanceof Error ? error.message : '爆款拆解 Skill 列表加载失败');
    } finally {
      if (aliveRef.current) setSkillsLoading(false);
    }
  }, []);

  const skillSelection = useMemo(
    () => resolveSkillSelection(breakdownSkills, selectedSkillId),
    [breakdownSkills, selectedSkillId],
  );
  const skillModalPhase = resolveSkillModalPhase({
    loaded: skillsLoaded,
    loading: skillsLoading,
    error: skillsError,
    count: skillSelection.count,
  });
  const selectedSkill = skillSelection.selectedSkill;
  const activeSkillName = skillSelection.selectedId;
  const selectedPlan = useMemo(
    () => plans?.items.find((p) => p.id === planId) || null, [plans, planId]);
  const activeDims = customDims ?? selectedPlan?.dimensions ?? ['title', 'hook', 'structure'];

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (pollRef.current) window.clearTimeout(pollRef.current);
    };
  }, []);

  // 计划与能力只读一次
  useEffect(() => {
    void listStudioPlans().then((res) => {
      if (!aliveRef.current) return;
      setPlans(res);
      setPlanId((current) => {
        if (res.items.some((p) => p.id === current)) return current;
        return res.defaultId || 'system-quick';
      });
    }).catch(() => { /* 方案加载失败不该挡住新建 */ });
    void getStudioCapabilities().then((res) => {
      if (!aliveRef.current) return;
      setCapabilities(res);
      // 阶段 B 默认按需 AI；没有可用 Agent 运行时明确降级为本地规则（零模型），不静默失败
      if (!engineChosenRef.current) {
        setEngine(res.engine.agent.available ? 'agent' : 'local');
      }
    }).catch(() => {});
    void fetchPersonas().then((list) => {
      if (aliveRef.current) setPersonas(list);
    }).catch(() => {});
    void refreshBreakdownSkills();
  }, [refreshBreakdownSkills]);

  // 草稿：输入、模式、方案、当前作品 id
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
          input, mode, fixture, planId, persona: personaName,
          workId: work?.work.id || draft.current.workId || '',
        } satisfies Draft));
      } catch { /* 隐私模式：不保存草稿，但当前编辑不受影响 */ }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [input, mode, fixture, planId, personaName, work?.work.id]);

  // 恢复草稿里的作品
  useEffect(() => {
    const id = draft.current.workId;
    if (!id || seedWorkId) return;
    let alive = true;
    void getStudioWork(id).then((detail) => {
      if (!alive || draft.current.workId !== id) return;
      setWork(detail);
      setInput(draft.current.input ?? (detail.work.url || detail.work.rawTitle || ''));
    }).catch(() => { /* 旧草稿指向已删除作品：安静丢弃 */ });
    return () => { alive = false; };
  }, []);

  // 从档案页「继续分析」过来：重新拉一次当前材料（可能刚补过正文）
  useEffect(() => {
    if (!seedWorkId) return;
    let alive = true;
    void getStudioWork(seedWorkId).then((detail) => {
      if (!alive) return;
      setWork(detail);
      setFixture('');
      setInput(detail.work.url || detail.work.rawTitle || '');
      setRun(null);
      setCompleted(null);
      draft.current.workId = detail.work.id;
      showToast('已载入当前材料，可换方案继续分析');
    }).catch((error) => {
      if (alive) showToast(error instanceof Error ? error.message : '作品加载失败', true);
    });
    return () => { alive = false; };
  }, [seedWorkId, seedToken, showToast]);

  const refreshWork = useCallback(async () => {
    if (!work?.work.id) return;
    try {
      const detail = await getStudioWork(work.work.id);
      if (aliveRef.current) setWork(detail);
    } catch { /* 刷新失败保留旧内容 */ }
  }, [work?.work.id]);

  // 预览：材料/方案/维度/画风任何一项变化都重新算
  useEffect(() => {
    if (!work) { setPreview(null); return; }
    let alive = true;
    const timer = window.setTimeout(() => {
      setPreviewing(true);
      setPreviewError('');
      void previewStudioRun(work.work.id, {
        planId,
        dimensions: customDims ?? undefined,
        skill: activeSkillName || undefined,
        persona: personaName,
        question,
        settings: {
          topic_count: topicCount,
          engine,
          question,
          persona: personaName,
          debug_fail_dimension: debugFail || undefined,
        },
      }).then((res) => {
        if (alive) setPreview(res);
      }).catch((error) => {
        if (!alive) return;
        setPreview(null);
        setPreviewError(error instanceof Error ? error.message : '预览失败');
      }).finally(() => {
        if (alive) setPreviewing(false);
      });
    }, 220);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [work, planId, customDims, personaName, question, topicCount, engine, debugFail, activeSkillName]);

  // 轮询运行：只依赖运行 ID 与状态，避免每次 setRun 都重挂计时器
  const activeRunId = run && ['queued', 'running'].includes(run.run.status) ? run.run.id : '';
  useEffect(() => {
    if (!activeRunId) return;
    let alive = true;
    const tick = async () => {
      try {
        const next = await getStudioRun(activeRunId);
        if (!alive) return;
        setRun(next);
        if (['queued', 'running'].includes(next.run.status)) {
          pollRef.current = window.setTimeout(tick, 900);
        } else {
          void refreshWork();
        }
      } catch {
        if (alive) pollRef.current = window.setTimeout(tick, 1800);
      }
    };
    pollRef.current = window.setTimeout(tick, 600);
    return () => {
      alive = false;
      if (pollRef.current) window.clearTimeout(pollRef.current);
    };
  }, [activeRunId, refreshWork]);

  const runActive = Boolean(run && ['queued', 'running'].includes(run.run.status));
  const runTotal = run ? (run.items.length || run.summary?.total || run.run.dimensions.length || 0) : 0;
  const runFinished = run ? run.items.filter((item) => !['queued', 'running'].includes(item.status)).length : 0;
  const runDoneCount = run ? run.items.filter((item) => item.status === 'done').length : 0;
  const runFailedCount = run ? run.items.filter((item) => item.status === 'failed').length : 0;
  const runProgress = runTotal > 0 ? Math.min(100, Math.round((runFinished / runTotal) * 100)) : 0;

  // 分析开始与完成时自动定位到结果区；完成态同时给出持久成功提示条
  useEffect(() => {
    if (!runActive || !activeRunId) return;
    const timer = window.setTimeout(() => {
      resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [runActive, activeRunId]);

  useEffect(() => {
    if (!run) return;
    const { id, status, finishedAt } = run.run;
    if (status !== 'success' && status !== 'partial') return;
    const key = `${id}:${status}:${finishedAt || 0}`;
    if (completionRef.current === key) return;
    completionRef.current = key;
    setCompleted({ runId: id, status });
    showToast(status === 'partial' ? '分析完成，有项失败，可单独重试' : '分析已完成');
  }, [run, showToast]);

  useEffect(() => {
    if (!completed) return;
    const timer = window.setTimeout(() => {
      resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [completed]);

  const ensureWork = async (silent = false): Promise<StudioWorkDetail> => {
    if (work) return work;
    const created = await createStudioWork({ input: input.trim(), persona: personaName });
    if (!silent) setWork(created);
    return created;
  };

  const handleCollect = async (limit = commentLimit) => {
    if (!input.trim() && !work) {
      showToast('先粘贴链接、分享文本或正文', true);
      return;
    }
    setBusy('collect');
    setCompleted(null);
    try {
      const base = await ensureWork(true);
      const detail = await collectStudioWork(base.work.id, {
        input: input.trim() || undefined,
        commentLimit: limit,
        fixture: fixture && !/https?:\/\//i.test(input) ? fixture : undefined,
      });
      if (!aliveRef.current) return;
      draft.current.workId = detail.work.id;
      setWork(detail);
      setRun(null);
      setCustomDims(null);
      setShowAll(false);
      const status = detail.collect?.status;
      if (status === 'restricted') {
        showToast(detail.collect?.reason || '访问受限，未读取到正文', true);
      } else if (status === 'failed') {
        showToast(`抓取失败：${detail.collect?.reason || '网络不可用'}`, true);
      } else if (detail.collect?.readable) {
        const info = detail.collect;
        showToast(info.reason || (info.sampleSize == null ? '材料已更新' :
          `本次读取 ${info.sampleSize} 条评论、${info.metricCount} 项互动数据`));
      } else {
        showToast('还没有可读内容，请补充标题或正文', true);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '获取失败', true);
    } finally {
      setBusy('');
    }
  };

  const handleSample = async () => {
    try {
      const sample = await getStudioSample();
      setInput(sample.input);
      setFixture(sample.fixture);
      setMode('text');
      setWork(null);
      setRun(null);
      setCompleted(null);
      draft.current.workId = '';
      showToast('已载入验收样张：只有分享标题，正文会返回登录页');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '样张加载失败', true);
    }
  };

  const upload = async (files: File[] | FileList | null, kind: string) => {
    // 先拷成数组：调用方会立刻清空 input.value，而 FileList 是活引用，晚一步就空了
    const picked = files ? Array.from(files) : [];
    if (picked.length === 0) return;
    setBusy('upload');
    try {
      const base = await ensureWork();
      const res = await uploadStudioAssets(base.work.id, picked, kind);
      if (!aliveRef.current) return;
      setWork(res.work);
      if (res.errors.length) {
        showToast(`${res.errors.length} 个文件失败：${res.errors[0].error}`, true);
      } else {
        showToast(`已加入 ${res.added.length} 个原件`);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '上传失败', true);
    } finally {
      setBusy('');
    }
  };

  const addManual = async (payload: Record<string, unknown>) => {
    setBusy('manual');
    try {
      const base = await ensureWork();
      await addStudioMaterial(base.work.id, payload);
      const detail = await getStudioWork(base.work.id);
      if (!aliveRef.current) return null;
      setWork(detail);
      setRun((current) => current); // 触发重渲染，impact 用最新详情
      return detail;
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存失败', true);
      return null;
    } finally {
      setBusy('');
    }
  };

  const patchMaterial = async (id: string, payload: Record<string, unknown>) => {
    setBusy('patch');
    try {
      await patchStudioMaterial(id, payload);
      await refreshWork();
      showToast('已保存为新版本；旧运行仍保留旧快照');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存失败', true);
    } finally {
      setBusy('');
    }
  };

  const startEdit = (material: StudioMaterial) => {
    setEditingMaterial(material.id);
    setEditText(material.text || '');
  };

  const saveEdit = async () => {
    if (!editingMaterial) return;
    await patchMaterial(editingMaterial, { text: editText });
    setEditingMaterial(null);
  };

  const openStartConfirm = () => {
    if (!work) return;
    if (!preview?.canRun && fetchedMaterials.length === 0) {
      showToast('当前没有可运行维度，先补材料或换方案', true);
      return;
    }
    void refreshBreakdownSkills();
    setConfirmOpen(true);
  };

  const switchToLocalDefaultSkill = () => {
    const fallback = breakdownSkills.find((skill) => skill.isDefault && !skillRequiresAgent(skill))
      || breakdownSkills.find((skill) => !skillRequiresAgent(skill));
    if (!fallback) {
      showToast('当前没有内置默认拆解 Skill 可降级使用；请前往技能库启用 skill-viral-breakdown', true);
      return;
    }
    engineChosenRef.current = true;
    setEngine('local');
    setSelectedSkillId(fallback.name);
  };

  const startAnalysis = async () => {
    if (!work) return;
    if (!preview?.canRun) {
      showToast('当前没有可运行维度，先补材料或换方案', true);
      return;
    }
    if (!selectedSkill) {
      showToast(skillSelection.message || '请选择爆款拆解 Skill', true);
      return;
    }
    const agentAvailable = Boolean(capabilities?.engine.agent.available);
    if (!canExecuteSelectedSkill(selectedSkill, engine, agentAvailable)) {
      showToast(skillExecutionHint(selectedSkill, engine, agentAvailable)
        || '所选 Skill 当前无法执行', true);
      return;
    }
    if (engine === 'agent' && !agentAvailable) {
      showToast('当前没有可用的 Agent 运行时，无法调用模型；已提示降级为本地规则分析', true);
      return;
    }
    setBusy('start');
    try {
      const detail = await createStudioRun(work.work.id, {
        planId,
        dimensions: skillRequiresAgent(selectedSkill) ? undefined : (customDims ?? undefined),
        skill: selectedSkill.name,
        persona: personaName,
        question,
        settings: {
          topic_count: topicCount,
          engine,
          question,
          persona: personaName,
          skill: selectedSkill.name,
          debug_fail_dimension: debugFail || undefined,
        },
        authorizeExternal: engine === 'agent',
      }, `bs-${work.work.id}-${Date.now()}`);
      if (!aliveRef.current) return;
      setConfirmOpen(false);
      setCompleted(null);
      completionRef.current = '';
      setRun(detail);
      setExportedIdeaIds([]);
      void refreshWork();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动失败', true);
    } finally {
      setBusy('');
    }
  };

  const handleExportRunIdea = async (idea: StudioResultIdea) => {
    if (!run) return;
    setBusy(`idea-${idea.id}`);
    try {
      const result = await exportStudioIdea(run.run.id, { idea_id: idea.id, title: idea.title });
      setExportedIdeaIds((ids) => (ids.includes(idea.id) ? ids : [...ids, idea.id]));
      showToast(result.already ? '之前已经存过这条 idea' : '已送入选题库');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '送入选题库失败', true);
    } finally {
      setBusy('');
    }
  };

  const handleCancel = async () => {
    if (!run) return;
    setBusy('cancel');
    try {
      const detail = await cancelStudioRun(run.run.id);
      setCompleted(null);
      setRun(detail);
      showToast('已请求取消；迟到结果不会覆盖当前版本');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '取消失败', true);
    } finally {
      setBusy('');
    }
  };

  const retryDims = async (dimensions: string[], useCurrentMaterials: boolean) => {
    if (!run || dimensions.length === 0) return;
    setBusy('retry');
    try {
      const detail = await retryStudioRun(run.run.id, { dimensions, useCurrentMaterials });
      setCompleted(null);
      completionRef.current = '';
      setRun(detail);
      showToast('已按选定范围重新运行');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重试失败', true);
    } finally {
      setBusy('');
    }
  };

  const handleRerunItem = async (item: StudioRunItem) => {
    if (!run) return;
    if (run.run.settings.engine === 'agent') {
      if (!capabilities?.engine.agent.available) {
        showToast('当前没有可用的 Agent 运行时，无法重跑模型分析；请改用本地分析重新开始', true);
        return;
      }
      const ok = window.confirm(
        `将只重新分析「${item.label}」并再次调用模型（${capabilities.engine.agent.runtime} · ${capabilities.engine.agent.model}）。\n` +
        '会外发本次材料快照并产生 Token 消耗，确认继续？',
      );
      if (!ok) return;
    }
    setBusy(`rerun-${item.dimensionId}`);
    try {
      const detail = await rerunStudioItem(run.run.id, item.dimensionId);
      setCompleted(null);
      completionRef.current = '';
      setRun(detail);
      showToast(`已单独重跑「${item.label}」`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重跑失败', true);
    } finally {
      setBusy('');
    }
  };

  const toggleDim = (id: string) => {
    const current = [...activeDims];
    if (current.includes(id)) setCustomDims(current.filter((x) => x !== id));
    else setCustomDims([...current, id]);
  };

  const moveDim = (id: string, direction: -1 | 1) => {
    const current = [...activeDims];
    const index = current.indexOf(id);
    if (index < 0) return;
    const next = index + direction;
    if (next < 0 || next >= current.length) return;
    [current[index], current[next]] = [current[next], current[index]];
    setCustomDims(current);
  };

  const onlyTitle = () => {
    setCustomDims(['title', 'template', 'topics']);
    showToast('已缩小为仅标题：标题、模板、选题衍生');
  };

  const saveAsPlan = async () => {
    if (!planName.trim()) {
      showToast('给方案起个名字', true);
      return;
    }
    try {
      await saveStudioPlan({
        name: planName.trim(),
        dimensions: activeDims,
        settings: { topic_count: topicCount, engine, persona: personaName },
        basePlanId: planId,
        description: '从新建拆解的分析设置另存',
      });
      const res = await listStudioPlans();
      setPlans(res);
      setPlanName('');
      showToast('已保存为个人方案');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存方案失败', true);
    }
  };

  const bodyMaterial = work ? materialOf(work.materials, 'body') : undefined;
  const titleMaterial = work ? materialOf(work.materials, 'title') : undefined;
  const images = work ? materialsOf(work.materials, 'image') : [];
  const cover = work ? materialOf(work.materials, 'cover') : undefined;
  const video = work ? materialOf(work.materials, 'video') : undefined;
  const transcript = work ? materialOf(work.materials, 'transcript') : undefined;
  const comments = work ? materialOf(work.materials, 'comments') : undefined;

  const metricsMaterial = work ? materialOf(work.materials, 'metrics') : undefined;
  const personaMaterial = work ? materialOf(work.materials, 'persona') : undefined;
  const shareText = work ? work.materials.find((m) => m.kind === 'note') : undefined;
  const bodyReady = Boolean(bodyMaterial && ['available', 'partial'].includes(bodyMaterial.status) && bodyMaterial.text);
  const titleReady = Boolean(titleMaterial && ['available', 'partial'].includes(titleMaterial.status) && titleMaterial.text);

  const collecting = busy === 'collect';
  const fetchedMaterials = work
    ? work.materials.filter((m) => !m.excluded && ['available', 'partial'].includes(m.status))
    : [];
  const fetchedLabels = [...new Set(fetchedMaterials.map((m) => m.label))];
  const fetchedKinds = new Set(fetchedMaterials.map((m) => m.kind));
  const missingRequired = work
    ? work.missing.filter((m) => !m.optional && !fetchedKinds.has(m.kind))
    : [];
  const missingOptional = work ? work.missing.filter((m) => m.optional) : [];

  const agentAvailable = Boolean(capabilities?.engine.agent.available);
  const agentInfo = capabilities?.engine.agent;
  const estimate = preview?.estimate
    ?? estimateAnalysisCost(preview?.promptChars || 0, preview?.readyCount || 0, engine);
  const readyDimensions = preview?.dimensions.filter((dim) => dim.status === 'ready') || [];
  const blockedDimensions = preview?.dimensions.filter((dim) => dim.status === 'blocked') || [];

  return (
    <div className={cx('newGrid')}>
      <div className={cx('newMain')}>
        <section className={cx('studioCard')}>
          <div className={cx('cardHead')}>
            <div>
              <h2 className={cx('cardTitle')}>阶段 A · 脚本抓取（零 AI）</h2>
              <p className={cx('cardHint')}>从一条作品开始：粘贴链接、平台分享文本或正文，也可以上传截图、图组、视频；抓取阶段不调用 AI 模型。</p>
            </div>
            <div className={cx('headActions')}>
              <Button size="sm" variant="ghost" onClick={() => void handleSample()}>
                载入验收样张
              </Button>
            </div>
          </div>
          <div className={cx('modeTabs')} role="tablist" aria-label="输入方式">
            {([['text', '链接或文字', <IconFile key="text" size={14} />], ['assets', '图片与截图', <IconImage key="assets" size={14} />],
              ['video', '视频', <IconVideo key="video" size={14} />]] as [InputMode, string, ReactNode][]).map(([key, label, icon]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={mode === key}
                className={cx('modeTab', mode === key && 'isActive')}
                onClick={() => setMode(key)}
              >
                {icon}{label}
              </button>
            ))}
          </div>
          {mode === 'text' && (
            <>
              <div className={cx('inputActions')}>
                <span className={cx('hintText')} role="status">
                  {busy === 'account' ? '请在 Chrome 中登录或退出，完成后关闭窗口。'
                    : busy === 'collect' ? '正在读取笔记与评论。需要时请在 Chrome 中扫码，完成后窗口自动关闭。'
                    : '阶段 A 只用本地脚本读取标题、正文、封面、图组、视频、评论、OCR/ASR；不调用 AI 模型。小红书按需打开本机 Chrome，登录状态仅保存在本机。'}
                </span>
                <button className={cx('btn btn-sm btn-ghost')} disabled={!!busy} onClick={async () => {
                  setBusy('account');
                  try { showToast((await openXhsAccount()).message); }
                  catch (e) { showToast(e instanceof Error ? e.message : '无法打开账号窗口', true); }
                  finally { setBusy(''); }
                }}>小红书账号 · 登录 / 退出</button>
              </div>
              <textarea
                className={cx('field inputArea')}
                value={input}
                readOnly={busy === 'collect'}
                onChange={(event) => {
                  const value = event.target.value;
                  const link = value.match(/https?:\/\/[^\s，。】]+/i)?.[0];
                  if (fixture || (work && link && link !== work.work.url)) {
                    setPreview(null);
                    setEditingMaterial(null);
                    setEditText('');
                    setBodyOpen(false);
                    setBodyText('');
                    setCommentsOpen(false);
                    setCommentsText('');
                    setMetricsOpen(false);
                    setMetrics({ views: '', likes: '', comments: '', collects: '', shares: '',
                      sampled_at: '', window: '', baseline_views: '', baseline_sample_size: '' });
                    setFixture('');
                    draft.current.workId = '';
                    setWork(null);
                    setRun(null);
                    setCompleted(null);
                  }
                  setInput(event.target.value);
                }}
                placeholder="粘贴小红书/抖音链接、平台分享文本，或整段正文。只有标题也可以先拆标题。"
                aria-label="链接、分享文本或正文"
              />
              <div className={cx('inputActions')}>
                <span className={cx('hintText')}>
                  {fixture ? '当前是本地验收样张；页面结构与登录页一致。' : '换笔记会自动分档，同一篇重新获取会更新原档案。'}
                </span>
                {!fixture && /(?:xiaohongshu\.com|xhslink\.(?:com|cn))/i.test(input) && (
                  <label className={cx('hintText')}>评论采集　
                    <select aria-label="评论采集" disabled={!!busy} value={commentLimit}
                      onChange={e => setCommentLimit(Number(e.target.value))}>
                      <option value={20}>快速 · 最多 20 条</option>
                      <option value={100}>标准 · 最多 100 条，含回复</option>
                      <option value={300}>深度 · 最多 300 条，含回复</option>
                    </select>
                  </label>
                )}
                <button className={cx('btn btn-primary')} disabled={!!busy} onClick={() => void handleCollect()}>
                  {busy === 'collect' ? '抓取中…' : work ? '重新抓取材料' : '抓取材料（零 AI）'}
                </button>
              </div>
            </>
          )}
          {mode === 'assets' && (
            <div className={cx('uploadPanel')}>
              <IconImage size={26} />
              <p>上传封面或图组，按上传顺序编排。会做本地 OCR，识别文字可校正。</p>
              <div className={cx('headActions')}>
                <button className={cx('btn btn-sm')} onClick={() => imageRef.current?.click()}>选择图片</button>
                <button className={cx('btn btn-sm btn-ghost')} onClick={() => coverRef.current?.click()}>选择封面</button>
              </div>
              <span className={cx('hintText')}>支持 PNG/JPG/WebP/GIF；单张最大 20MB，最多 40 张。</span>
            </div>
          )}
          {mode === 'video' && (
            <div className={cx('uploadPanel')}>
              <IconVideo size={26} />
              <p>上传视频后会检测音轨并抽关键帧；转写需本地模型，按需手动开始。</p>
              <div className={cx('headActions')}>
                <button className={cx('btn btn-sm')} onClick={() => videoRef.current?.click()}>选择视频</button>
                <button className={cx('btn btn-sm btn-ghost')} onClick={() => subtitleRef.current?.click()}>上传字幕 SRT/VTT</button>
              </div>
              <span className={cx('hintText')}>支持 MP4/MOV/WebM；无音轨时会明确说明，不推断语速。</span>
            </div>
          )}
          <input ref={imageRef} type="file" accept="image/*" multiple hidden
            onChange={(event) => { const picked = Array.from(event.target.files || []); event.target.value = ''; void upload(picked, 'image'); }} />
          <input ref={coverRef} type="file" accept="image/*" hidden
            onChange={(event) => { const picked = Array.from(event.target.files || []); event.target.value = ''; void upload(picked, 'cover'); }} />
          <input ref={videoRef} type="file" accept="video/*" hidden
            onChange={(event) => { const picked = Array.from(event.target.files || []); event.target.value = ''; void upload(picked, 'video'); }} />
          <input ref={subtitleRef} type="file" accept=".srt,.vtt" hidden
            onChange={(event) => { const picked = Array.from(event.target.files || []); event.target.value = ''; void upload(picked, 'subtitle'); }} />
          <input ref={commentsFileRef} type="file" accept=".json,.txt,.csv" hidden
            onChange={(event) => { const picked = Array.from(event.target.files || []); event.target.value = ''; void upload(picked, 'comments'); }} />
          {!work && !collecting && (
            <div className={cx('stepGuide')}>
              <div className={cx('stepItem')}>
                <span className={cx('stepNo')}>A</span>
                <div><strong>阶段 A · 脚本抓取（零 AI）</strong><p>只跑本地脚本；展示已获取材料与缺失项，不调用模型。</p></div>
              </div>
              <div className={cx('stepItem')}>
                <span className={cx('stepNo')}>B</span>
                <div><strong>阶段 B · 选择 Skill 后分析</strong><p>点「开始分析」先选择爆款拆解 Skill 并确认模型与 Token 预估，再执行。</p></div>
              </div>
              <div className={cx('stepItem')}>
                <span className={cx('stepNo')}>3</span>
                <div><strong>通用结果渲染 + 证据</strong><p>按所选 Skill 输出通用分节、Markdown、可复用选题与可回查证据。</p></div>
              </div>
            </div>
          )}
        </section>

        {collecting && (
          <section className={cx('studioCard')} aria-busy="true" aria-live="polite">
            <div className={cx('collectLoading')} role="status">
              <span className={cx('spinner')} aria-hidden="true" />
              <div>
                <strong>正在抓取材料，请稍候…</strong>
                <p>正在读取标题、正文、封面/图组、视频与评论样本；完成后会展示已获取材料与真正缺失的项。</p>
              </div>
            </div>
            <div className={cx('progressTrack')} role="progressbar" aria-label="抓取材料进度">
              <span className={cx('progressIndeterminate')} />
            </div>
          </section>
        )}

        {work && !collecting && (
          <section className={cx('studioCard')}>
            <div className={cx('cardHead')}>
              <div>
                <h2 className={cx('cardTitle')}>原始材料</h2>
                <p className={cx('cardHint')}>
                  {/^https?:\/\//i.test(work.work.url)
                    ? <a href={work.work.url} target="_blank" rel="noopener noreferrer">{work.work.title} ↗</a>
                    : work.work.title} · {work.work.platform || '平台未识别'} · {work.work.scopeLabel}
                </p>
              </div>
              <div className={cx('headActions')}>
                <span className={cx('miniBadge')}>{work.materials.length} 项</span>
                <button className={cx('btn btn-sm btn-ghost')} onClick={() => void refreshWork()}>
                  <IconRefresh size={12} /> 刷新
                </button>
              </div>
            </div>
            <div className={cx('stageSummary')} role="status">
              <div>
                <strong>阶段 A · 已获取材料</strong>
                <p className={cx('stageLine')}>
                  <span className={cx('stageTagOk')}>已获取 {fetchedMaterials.length} 项</span>
                  {fetchedLabels.length ? `：${fetchedLabels.join('、')}` : '：暂无可用材料'}
                </p>
                <p className={cx('stageLine')}>
                  <span className={cx('stageTagMiss')}>真正缺失：</span>
                  {missingRequired.length
                    ? missingRequired.map((m) => `${m.label}${m.reason ? `（${m.reason}）` : ''}`).join('、')
                    : '无'}
                  {missingOptional.length ? ` 可选未填：${missingOptional.map((m) => m.label).join('、')}。` : ''}
                </p>
                <p className={cx('hintText')}>阶段 A 未调用 AI 模型；确认材料后到右侧「阶段 B」点「开始分析」，确认范围与 Token 提示后再调用模型。</p>
              </div>
            </div>

            <div className={cx('materialList')}>
              <MaterialRow
                label="标题"
                status={titleReady ? 'available' : 'unavailable'}
                meta={titleMaterial ? `${titleMaterial.sourceLabel} · v${titleMaterial.version}` : '还没有标题'}
                onEdit={titleMaterial ? () => startEdit(titleMaterial) : undefined}
              >
                {titleMaterial?.text ? <p className={cx('materialStrong')}>{titleMaterial.text}</p> : (
                  <InlineTextInput
                    placeholder="粘贴标题"
                    onSubmit={(value) => { if (value.trim()) void addManual({ kind: 'title', text: value.trim() }); }}
                  />
                )}
              </MaterialRow>

              <MaterialRow
                label="正文"
                status={bodyMaterial ? bodyMaterial.status : 'unavailable'}
                meta={bodyMaterial ? `${bodyMaterial.sourceLabel} · ${bodyMaterial.textChars} 字` : '还没有正文'}
                onEdit={bodyMaterial ? () => startEdit(bodyMaterial) : undefined}
              >
                {bodyReady ? (
                  <p className={cx('materialText clamped')}>{bodyMaterial?.text}</p>
                ) : (
                  <div className={cx('missingBox')}>
                    <div>
                      <strong>{bodyMaterial?.status === 'restricted' ? (fixture ? '平台返回登录/验证页，正文未读取到' : '访问受限，正文未读取到') : '没有可读正文'}</strong>
                      <p>{bodyMaterial?.meta.reason || '可以只分析标题，或把正文粘贴进来再分析。'}</p>
                    </div>
                    <div className={cx('headActions')}>
                      <button className={cx('btn btn-sm btn-primary')} onClick={() => setBodyOpen((v) => !v)}>
                        {bodyOpen ? '收起' : '补充正文'}
                      </button>
                      <button className={cx('btn btn-sm btn-ghost')} onClick={onlyTitle}>仅分析标题</button>
                    </div>
                  </div>
                )}
                {bodyOpen && (
                  <div className={cx('inlineEditor')}>
                    <textarea className={cx('field')} rows={6} value={bodyText}
                      onChange={(event) => setBodyText(event.target.value)}
                      placeholder="把正文粘贴到这里；可以只贴节选，但报告会标注只分析节选。" />
                    <div className={cx('headActions')}>
                      <button className={cx('btn btn-sm btn-primary')} disabled={!bodyText.trim() || busy === 'manual'}
                        onClick={async () => {
                          const ok = await addManual({ kind: 'body', text: bodyText.trim() });
                          if (ok) { setBodyOpen(false); setBodyText(''); }
                        }}>保存正文</button>
                      <button className={cx('btn btn-sm btn-ghost')} onClick={() => setBodyOpen(false)}>取消</button>
                    </div>
                  </div>
                )}
              </MaterialRow>

              {(cover || images.length > 0) && (
                <MaterialRow label="封面与图组" status="available"
                  meta={`${cover ? '封面 1 张' : ''}${cover && images.length ? ' · ' : ''}${images.length ? `图组 ${images.length} 张` : ''}`}>
                  <div className={cx('imageGrid')}>
                    {[cover, ...images].filter(Boolean).map((image, index) => (
                      <figure key={image!.id} className={cx('imageTile')}>
                        <img src={studioAssetUrl(image!.url)} alt={`${index === 0 && cover ? '封面' : `图 ${index}`}`} />
                        <figcaption>
                          <span>{index === 0 && cover ? '封面' : `图 ${index}`}</span>
                          <button className={cx('linkButton')} onClick={() => startEdit(image!)}>改文字</button>
                        </figcaption>
                        {image!.text && <p className={cx('tileText')}>{image!.text.split('\n').slice(1).join(' ').slice(0, 60)}</p>}
                      </figure>
                    ))}
                  </div>
                </MaterialRow>
              )}

              {video && (
                <MaterialRow label="视频" status={video.status}
                  meta={`${video.meta.duration ? `${video.meta.duration.toFixed(1)}s` : '时长未知'} · ${video.meta.has_audio ? '有音轨' : '无音轨'}`}>
                  <video className={cx('videoPlayer')} controls preload="metadata" src={studioAssetUrl(video.url)} />
                  <div className={cx('frameStrip')}>
                    {(video.frames || []).map((frame) => (
                      <figure key={frame.url || frame.time}>
                        <img src={studioAssetUrl(frame.url)} alt={`关键帧 ${frame.time}s`} />
                        <figcaption>{frame.time?.toFixed(1)}s</figcaption>
                      </figure>
                    ))}
                  </div>
                  <div className={cx('headActions')}>
                    {video.meta.has_audio ? (
                      <button className={cx('btn btn-sm')} onClick={async () => {
                        setBusy('asr');
                        try {
                          await transcribeStudioVideo(work.work.id);
                          showToast('转写已在后台开始；完成后刷新材料');
                        } catch (error) {
                          showToast(error instanceof Error ? error.message : '转写启动失败', true);
                        } finally { setBusy(''); }
                      }} disabled={busy === 'asr'}>
                        <IconMic size={13} /> {video.meta.transcript_status === 'running' ? '转写中…' : '开始本地转写'}
                      </button>
                    ) : <span className={cx('hintText')}>{video.meta.audio_note || '无音轨：不做声音/语速结论'}</span>}
                    <button className={cx('btn btn-sm btn-ghost')} onClick={() => subtitleRef.current?.click()}>
                      <IconPlus size={11} /> 补字幕
                    </button>
                  </div>
                </MaterialRow>
              )}

              {transcript && (
                <MaterialRow label="字幕/转写" status={transcript.status}
                  meta={`${transcript.meta.segments?.length || 0} 段 · ${transcript.textChars} 字`}
                  onEdit={() => startEdit(transcript)}>
                  <p className={cx('materialText clamped')}>{transcript.text}</p>
                </MaterialRow>
              )}

              <MaterialRow label="评论" status={comments ? comments.status : 'unavailable'}
                meta={comments ? `样本 ${comments.meta.sample_size || 0} 条 · ${comments.meta.sampling || '用户提供'}${comments.meta.sampled_at ? ' · ' + comments.meta.sampled_at.slice(0,16).replace('T',' ') : ''}` : '还没有评论样本'}
                onEdit={comments ? () => startEdit(comments) : undefined}>
                {comments ? (
                  <div>
                  <ul className={cx('commentList')} style={{maxHeight: 380, overflowY: 'auto'}}>
                    {(comments.meta.comments || []).slice(0, showAll ? undefined : 4).map((comment) => (
                      <li key={comment.id}>
                        <span>{comment.parent && '↳ 回复 · '}{comment.author ? '作者' : comment.user || '匿名'}{comment.likes != null && ` · ${comment.likes} 赞`}{comment.time && ` · ${comment.time}`}</span>
                        <p>{comment.text}</p>
                      </li>
                    ))}
                  </ul>
                  <div className={cx('headActions')}>
                    {(comments.meta.sample_size || 0) > 4 && <button className={cx('linkButton')} onClick={() => setShowAll(!showAll)}>{showAll ? '收起' : '查看全部样本'}</button>}
                    {comments.source === 'platform' && commentLimit < 300 && (comments.meta.sample_size || 0) < (metricsMaterial?.meta.values?.comments ?? Infinity) &&
                      <button className={cx('linkButton')} disabled={!!busy} onClick={() => {
                        const next = commentLimit === 20 ? 100 : 300;
                        setCommentLimit(next);
                        void handleCollect(next);
                      }}>加载更多评论</button>}
                  </div>
                  </div>
                ) : (
                  <button className={cx('btn btn-sm btn-ghost')} onClick={() => setCommentsOpen((v) => !v)}>
                    <IconPlus size={12} /> 粘贴评论样本
                  </button>
                )}
                {commentsOpen && (
                  <div className={cx('inlineEditor')}>
                    <textarea className={cx('field')} rows={5} value={commentsText}
                      onChange={(event) => setCommentsText(event.target.value)}
                      placeholder="每行一条：@用户：评论内容；也可以粘贴 JSON 数组。" />
                    <div className={cx('headActions')}>
                      <button className={cx('btn btn-sm btn-primary')} onClick={async () => {
                        const ok = await addManual({ kind: 'comments', text: commentsText.trim() });
                        if (ok) { setCommentsOpen(false); setCommentsText(''); }
                      }}>保存评论</button>
                      <button className={cx('btn btn-sm btn-ghost')} onClick={() => setCommentsOpen(false)}>取消</button>
                    </div>
                  </div>
                )}
              </MaterialRow>

              <MaterialRow label="互动数据" status={metricsMaterial ? metricsMaterial.status : 'unavailable'}
                meta={metricsMaterial ? `${metricsMaterial.meta.sampled_at?.slice(0,16).replace('T',' ') || '采样时间未填'} · ${metricsMaterial.meta.window || '口径未填'}` : '还没有指标'}
                onEdit={metricsMaterial ? () => startEdit(metricsMaterial) : undefined}>
                {metricsMaterial ? (
                  <div>
                  {metricsMaterial.meta.published && <p className={cx('hintText')}>笔记日期 · {metricsMaterial.meta.published}</p>}
                  <div className={cx('metricGrid')}>
                    {Object.entries(metricsMaterial.meta.values || {}).map(([key, value]) => (
                      <div key={key}><span>{metricNames[key] || key}</span><strong>{metricsMaterial.meta.labels?.[key] ?? value}</strong></div>
                    ))}
                    {Object.entries(metricsMaterial.meta.derived || {}).map(([key, value]) =>
                      <div key={key}><span>{key}</span><strong>{metricsMaterial.meta.window?.includes('约数') ? '≈' : ''}{value}</strong></div>)}
                  </div>
                  {metricsMaterial.meta.derived && <p className={cx('hintText')}>总互动为点赞、收藏、评论之和。日均从发布当天起算，增量与上次采样对比。仅显示编辑日期时不计算日均。</p>}
                  {!!work.materialVersions[metricsMaterial.id]?.length && <details>
                    <summary>历史采样</summary>
                    {work.materialVersions[metricsMaterial.id].map(v => <p key={v.id} className={cx('hintText')}>
                      {v.meta.sampled_at} · {Object.entries(v.meta.values || {}).map(([k,n]) => `${metricNames[k] || k} ${n}`).join(' · ')}
                    </p>)}
                  </details>}
                  </div>
                ) : (
                  <button className={cx('btn btn-sm btn-ghost')} onClick={() => setMetricsOpen((v) => !v)}>
                    <IconPlus size={12} /> 填写指标
                  </button>
                )}
                {metricsOpen && (
                  <div className={cx('inlineEditor')}>
                    <div className={cx('metricForm')}>
                      {([['views', '播放/阅读'], ['likes', '点赞'], ['comments', '评论'], ['collects', '收藏'], ['shares', '分享']] as [keyof typeof metrics, string][]).map(([key, label]) => (
                        <label key={key}>{label}
                          <input className={cx('field')} inputMode="numeric" value={metrics[key]}
                            onChange={(event) => setMetrics({ ...metrics, [key]: event.target.value })} />
                        </label>
                      ))}
                      <label>采样时间
                        <input className={cx('field')} value={metrics.sampled_at}
                          placeholder="2026-12-10 09:30"
                          onChange={(event) => setMetrics({ ...metrics, sampled_at: event.target.value })} />
                      </label>
                      <label>统计口径
                        <input className={cx('field')} value={metrics.window}
                          placeholder="发布后 48h；播放量"
                          onChange={(event) => setMetrics({ ...metrics, window: event.target.value })} />
                      </label>
                      <label>基线播放
                        <input className={cx('field')} inputMode="numeric" value={metrics.baseline_views}
                          onChange={(event) => setMetrics({ ...metrics, baseline_views: event.target.value })} />
                      </label>
                      <label>基线样本量
                        <input className={cx('field')} inputMode="numeric" value={metrics.baseline_sample_size}
                          onChange={(event) => setMetrics({ ...metrics, baseline_sample_size: event.target.value })} />
                      </label>
                    </div>
                    <div className={cx('headActions')}>
                      <button className={cx('btn btn-sm btn-primary')} onClick={async () => {
                        const values = Object.fromEntries(Object.entries({
                          views: metrics.views, likes: metrics.likes, comments: metrics.comments,
                          collects: metrics.collects, shares: metrics.shares,
                        }).filter(([, value]) => value !== ''));
                        const ok = await addManual({
                          kind: 'metrics',
                          meta: {
                            values,
                            sampled_at: metrics.sampled_at,
                            window: metrics.window,
                            baseline: metrics.baseline_views ? { views: metrics.baseline_views } : {},
                            baseline_sample_size: metrics.baseline_sample_size,
                          },
                        });
                        if (ok) setMetricsOpen(false);
                      }}>保存指标</button>
                      <button className={cx('btn btn-sm btn-ghost')} onClick={() => setMetricsOpen(false)}>取消</button>
                    </div>
                  </div>
                )}
              </MaterialRow>

              <MaterialRow label="画像" status={personaMaterial ? 'available' : 'unavailable'}
                meta={personaMaterial ? `${personaMaterial.meta.name || personaName} · ${Object.keys(personaMaterial.meta.fields || {}).length} 个字段` : '未选择'}>
                <div className={cx('personaRow')}>
                  <select className={cx('field')} value={personaName}
                    onChange={(event) => setPersonaName(event.target.value)}
                    aria-label="选择画像">
                    <option value="">不引用画像</option>
                    {personas.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
                    {personaName && !personas.some((item) => item.name === personaName) && (
                      <option value={personaName}>{personaName}</option>
                    )}
                  </select>
                  <button className={cx('btn btn-sm')} disabled={!personaName || busy === 'manual'}
                    onClick={() => void addManual({ kind: 'persona', persona: personaName })}>
                    载入画像字段
                  </button>
                </div>
              </MaterialRow>

              <MaterialRow label="分享原文" status="available" meta="保留原始分享文本，便于回查">
                <details className={cx('details')}>
                  <summary>展开原文（{shareText?.textChars || 0} 字）</summary>
                  <pre className={cx('pre')}>{shareText?.text || '—'}</pre>
                </details>
              </MaterialRow>
            </div>

            <div className={cx('addMaterials')}>
              <span>补充材料</span>
              <button className={cx('chip')} onClick={() => imageRef.current?.click()}><IconImage size={12} /> 图组</button>
              <button className={cx('chip')} onClick={() => coverRef.current?.click()}><IconImage size={12} /> 封面</button>
              <button className={cx('chip')} onClick={() => videoRef.current?.click()}><IconVideo size={12} /> 视频</button>
              <button className={cx('chip')} onClick={() => subtitleRef.current?.click()}><IconFile size={12} /> 字幕</button>
              <button className={cx('chip')} onClick={() => commentsFileRef.current?.click()}><IconTag size={12} /> 评论文件</button>
            </div>
          </section>
        )}

        {editingMaterial && (
          <div className={cx('floatingEditor')} role="dialog" aria-label="校正材料文字">
            <div className={cx('floatingHead')}>
              <strong>校正材料文字</strong>
              <button className={cx('iconButton')} aria-label="关闭" onClick={() => setEditingMaterial(null)}><IconX size={14} /></button>
            </div>
            <textarea className={cx('field')} rows={10} value={editText} onChange={(event) => setEditText(event.target.value)} />
            <div className={cx('headActions')}>
              <button className={cx('btn btn-sm btn-primary')} onClick={() => void saveEdit()}>保存为新版本</button>
              <button className={cx('btn btn-sm btn-ghost')} onClick={() => setEditingMaterial(null)}>取消</button>
            </div>
          </div>
        )}
      </div>

      <aside className={cx('newSide', work && !collecting && 'hasWork')}>
        <section className={cx('studioCard sticky')}>
          <div className={cx('cardHead')}>
            <div>
              <h2 className={cx('cardTitle')}>阶段 B · 分析设置</h2>
              <p className={cx('cardHint')}>确认本次分析范围；点击「开始分析」后先展示调用模型与 Token 消耗提示，确认后才执行。</p>
            </div>
            <button className={cx('linkButton')} onClick={onOpenPlans}>管理方案</button>
          </div>
          {(!work || collecting) && (
            <div className={cx('settingsEmpty')} role="status">
              <strong>{collecting ? '正在抓取材料' : '还没有可分析的材料'}</strong>
              {collecting ? '抓取完成后这里会显示本次可运行的维度、缺项和执行入口。' : '获取内容后，这里会显示本次可运行的维度、缺项和执行入口。'}
            </div>
          )}

          {work && !collecting && (
            <>
          <label className={cx('fieldLabel')}>方案</label>
          <select className={cx('field')} value={planId}
            onChange={(event) => { setPlanId(event.target.value); setCustomDims(null); }}>
            {(plans?.items || []).filter((plan) => !plan.archived).map((plan) => (
              <option key={plan.id} value={plan.id}>{plan.name}{plan.isDefault ? '（默认）' : ''}</option>
            ))}
          </select>
          {selectedPlan && <p className={cx('mutedText')}>{selectedPlan.description}</p>}

          <div className={cx('scopeBlock')}>
            <div className={cx('scopeLine')}>
              <span>本次范围</span>
              <strong>{preview ? `${preview.readyCount}/${preview.selectedCount} 项可运行` : previewing ? '计算中…' : '—'}</strong>
            </div>
            {preview?.dimensions.map((dim) => (
              <div key={dim.id} className={cx('scopeDim', dim.status === 'ready' ? 'isReady' : 'isBlocked')}>
                <span className={cx('scopeName')}>{dim.label}</span>
                <span className={cx('scopeState')}>{dim.status === 'ready' ? '可运行' : `缺 ${dim.missing.join('、')}`}</span>
              </div>
            ))}
            {!preview && previewError && <p className={cx('noticeError')}>{previewError}</p>}
            {preview && !preview.includesBody && (
              <p className={cx('miniNotice')}>本次仅使用标题，不做正文/开头/结构结论。</p>
            )}
            <div className={cx('headActions')}>
              <button className={cx('btn btn-sm')} onClick={() => setSettingsOpen(true)}>自选维度与引擎</button>
              <button className={cx('btn btn-sm btn-ghost')} onClick={onlyTitle}>仅标题</button>
            </div>
          </div>

          {work && (
            <div className={cx('scopeBlock')}>
              <div className={cx('scopeLine')}><span>已获得</span><strong>{work.materials.length} 项材料</strong></div>
              <ul className={cx('coverageList')}>
                <li className={work.coverage.title ? 'ok' : 'miss'}>标题</li>
                <li className={work.coverage.body ? 'ok' : 'miss'}>正文</li>
                <li className={work.coverage.images ? 'ok' : 'miss'}>图组 {work.coverage.images || ''}</li>
                <li className={work.coverage.video ? 'ok' : 'miss'}>视频</li>
                <li className={work.coverage.comments ? 'ok' : 'miss'}>评论</li>
                <li className={work.coverage.metrics ? 'ok' : 'miss'}>数据</li>
                <li className={work.coverage.persona ? 'ok' : 'miss'}>画像</li>
              </ul>
            </div>
          )}

          {preview && (
            <details className={cx('details')}>
              <summary>本次实际输入（脱敏预览，{preview.promptChars} 字）</summary>
              <pre className={cx('promptPreview')}>{preview.prompt}</pre>
            </details>
          )}

          {preview?.external.sendsMaterials && (
            <p className={cx('warningBox')}>
              Agent 模式会把 {preview.external.materials} 项材料摘要外发；开始前需要你确认。
            </p>
          )}
            </>
          )}

          {runActive && run && (
            <div className={cx('inlineProgress')} role="status" aria-live="polite">
              <span className={cx('spinner')} aria-hidden="true" />
              <span>正在分析，请稍候… {runFinished}/{runTotal || run.items.length} 项</span>
            </div>
          )}

          {collecting ? (
            <p className={cx('hintText')} role="status">正在抓取材料，请稍候…</p>
          ) : runActive ? (
            <button className={cx('btn btn-primary btn-block')} onClick={() => void handleCancel()} disabled={busy === 'cancel'}>
              <IconStop size={13} /> {busy === 'cancel' ? '取消中…' : '取消分析'}
            </button>
          ) : run ? (
            <button className={cx('btn btn-primary btn-block')} onClick={() => onViewArchive(work!.work.id, run.run.id)}>
              查看档案
            </button>
          ) : work ? (
            <button
              className={cx((preview?.canRun || fetchedMaterials.length > 0) ? 'btn btn-primary btn-block' : 'btn btn-block')}
              disabled={(!preview?.canRun && fetchedMaterials.length === 0) || busy === 'start'}
              onClick={openStartConfirm}
              title={!preview?.canRun && fetchedMaterials.length === 0 ? '先补充材料再分析' : '选择爆款拆解 Skill 并确认模型与 Token 预估后开始'}
            >
              {engine === 'agent' ? <AiMark /> : <IconSend size={13} />} 开始分析
            </button>
          ) : null}
          {work && !collecting && (
            <p className={cx('hintText')}>
              {engine === 'agent'
                ? '点击「开始分析」会先确认分析范围、模型与 Token 消耗提示；确认后才调用模型。'
                : capabilities && !capabilities.engine.agent.available
                  ? '当前无可用 Agent 运行时，已降级为本地规则分析（零模型、零 Token 消耗）。'
                  : '按本地规则分析，每条发现附材料依据，不调用模型。'}
            </p>
          )}
        </section>

        {run && (
          <section className={cx('studioCard')} ref={resultRef}>
            {runActive && (
              <div className={cx('analysisProgress')} role="status" aria-live="polite">
                <div className={cx('analysisProgressHead')}>
                  <span className={cx('spinner')} aria-hidden="true" />
                  <div>
                    <strong>正在分析，请稍候…</strong>
                    <p>
                      {run.run.status === 'queued' ? '已进入分析队列' : `已完成 ${runFinished}/${runTotal || run.items.length} 项`}
                      {` · ${runDoneCount} 项成功`}{runFailedCount ? ` · ${runFailedCount} 项失败` : ''}
                    </p>
                  </div>
                  <span className={cx('progressPct')}>{runProgress}%</span>
                </div>
                <div className={cx('progressTrack')} role="progressbar" aria-label="分析进度"
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={runProgress}>
                  <span className={cx('progressFill')} style={{ width: `${Math.max(4, runProgress)}%` }} />
                </div>
              </div>
            )}
            {completed && completed.runId === run.run.id && (
              <div className={cx('analysisDoneBanner')} role="status" aria-live="polite">
                <div>
                  <strong><IconCheck size={14} /> 分析已完成</strong>
                  <p>
                    {completed.status === 'partial'
                      ? `已完成 ${runDoneCount}/${runTotal || run.items.length} 项，有 ${runFailedCount} 项失败，可单独重试。`
                      : `已完成 ${runTotal || run.items.length} 项，最新结论与证据已展开在下方。`}
                  </p>
                </div>
                <div className={cx('headActions')}>
                  <button className={cx('btn btn-sm btn-primary')}
                    onClick={() => onViewArchive(run.run.workId || work!.work.id, run.run.id)}>
                    查看完整档案
                  </button>
                </div>
              </div>
            )}
            <div className={cx('cardHead')}>
              <div>
                <h2 className={cx('cardTitle')}>执行记录</h2>
                <p className={cx('cardHint')}>{run.run.statusLabel} · {fmtTime(run.run.createdAt)}</p>
              </div>
              {run.run.status === 'partial' && (
                <button className={cx('btn btn-sm')} onClick={() => void retryDims(
                  run.items.filter((item) => item.status === 'failed').map((item) => item.dimensionId), false)}>
                  {run.run.settings.engine === 'agent' ? <AiMark /> : <IconRetry size={12} />} 重试失败项
                </button>
              )}
            </div>
            <ol className={cx('runSteps')}>
              {run.items.map((item) => (
                <li key={item.dimensionId} className={cx(`step-${item.status}`)}>
                  <span className={cx('stepDot')} />
                  <div>
                    <strong>{item.label}</strong>
                    <span>{itemStatusLabel(item.status)} · {item.findings.length} 条发现</span>
                    {item.error && <p className={cx('noticeError')}>{item.error}</p>}
                    {item.missing.length > 0 && <p className={cx('mutedText')}>缺：{item.missing.join('、')}</p>}
                  </div>
                  {['done', 'failed'].includes(item.status) && (
                    <button className={cx(run.run.settings.engine === 'agent' ? 'btn btn-sm' : 'iconButton')} title="重新分析本项"  aria-label={`重新分析${item.label}`}
                      disabled={busy === `rerun-${item.dimensionId}`}
                      onClick={() => void handleRerunItem(item)}>
                      {run.run.settings.engine === 'agent' ? <><AiMark /> 重跑</> : <IconRefresh size={13} />}
                    </button>
                  )}
                </li>
              ))}
            </ol>
            {run.result && (
              <BreakdownResultView
                result={run.result}
                compact
                onExportIdea={handleExportRunIdea}
                exportedIdeaIds={exportedIdeaIds}
                busyIdeaId={busy.startsWith('idea-') ? busy.slice(5) : ''}
              />
            )}
            {run.findings.length > 0 && (
              <div className={cx('coreFindings')}>
                <button className={cx('btn btn-sm')} onClick={() => onViewArchive(work!.work.id, run.run.id)}>
                  看完整报告、详细分析与证据池
                </button>
              </div>
            )}
            {run.run.status === 'failed' && (
              <div className={cx('noticeError')}>
                <strong>这次执行失败：</strong>{run.run.error || '没有拿到具体原因'}
              </div>
            )}
          </section>
        )}
      </aside>

      <Modal
        open={confirmOpen}
        onClose={() => { if (busy !== 'start') setConfirmOpen(false); }}
        title="开始分析（阶段 B）"
        description="选择爆款拆解 Skill 并确认模型与 Token 预估后执行；结果按通用分节与 Markdown 渲染。"
        size="md"
        footer={(
          <div className={cx('headActions')}>
            {skillModalPhase === 'loading' ? (
              <button className={cx('btn btn-primary')} disabled>
                加载 Skill 中…
              </button>
            ) : skillModalPhase === 'error' ? (
              <button
                className={cx('btn btn-primary')}
                onClick={() => void refreshBreakdownSkills()}
              >
                重新加载 Skill
              </button>
            ) : skillModalPhase === 'empty' ? (
              onOpenSkills ? (
                <button
                  className={cx('btn btn-primary')}
                  onClick={() => { setConfirmOpen(false); onOpenSkills(); }}
                >
                  前往技能库
                </button>
              ) : null
            ) : engine === 'agent' && !agentAvailable ? (
              <button className={cx('btn btn-primary')} onClick={switchToLocalDefaultSkill}>
                改用本地规则（降级，零 Token）
              </button>
            ) : selectedSkill && skillRequiresAgent(selectedSkill) && engine !== 'agent' && agentAvailable ? (
              <button
                className={cx('btn btn-primary')}
                onClick={() => { engineChosenRef.current = true; setEngine('agent'); }}
              >
                切换到 AI 分析以执行该 Skill
              </button>
            ) : (
              <button
                className={cx('btn btn-primary')}
                disabled={
                  busy === 'start'
                  || !preview?.canRun
                  || !skillSelection.canStart
                  || !canExecuteSelectedSkill(selectedSkill, engine, agentAvailable)
                }
                onClick={() => void startAnalysis()}
              >
                {busy === 'start'
                  ? '启动中…'
                  : engine === 'agent'
                    ? '确认调用模型并开始分析'
                    : '确认开始分析（本地规则）'}
              </button>
            )}
            <button className={cx('btn btn-ghost')} disabled={busy === 'start'} onClick={() => setConfirmOpen(false)}>
              取消
            </button>
          </div>
        )}
      >
        <div className={cx('confirmBlock')}>
          <div className={cx('confirmRow')}>
            <span>选择爆款拆解 Skill</span>
            <strong>{skillModalPhase === 'loading' ? '加载中…' : `${skillSelection.count} 个可用`}</strong>
          </div>
          {skillsError && (
            <div className={cx('noticeError')} role="alert">
              {skillsError}{' '}
              <button type="button" className={cx('linkButton')} onClick={() => void refreshBreakdownSkills()}>
                重试
              </button>
            </div>
          )}
          {skillModalPhase === 'loading' ? (
            <div className={cx('inlineProgress')} role="status" aria-live="polite">
              <span className={cx('spinner')} aria-hidden="true" />
              <span>正在加载可用爆款拆解 Skill…</span>
            </div>
          ) : skillModalPhase === 'error' ? (
            <p className={cx('hintText')}>
              读取爆款拆解 Skill 列表失败，请点击「重试」或确认后端服务已启动最新版本。
            </p>
          ) : skillModalPhase === 'empty' ? (
            <div className={cx('skillEmptyBox')} role="status">
              <p>{skillSelection.message}</p>
              {onOpenSkills && (
                <div className={cx('headActions')}>
                  <button
                    type="button"
                    className={cx('btn btn-sm btn-primary')}
                    onClick={() => { setConfirmOpen(false); onOpenSkills(); }}
                  >
                    前往技能库添加或启用
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className={cx('skillPicker')}>
              <div className={cx('skillOptionList')} role="radiogroup" aria-label="爆款拆解 Skill">
                {skillSelection.list.map((skill) => {
                  const checked = skillSelection.selectedId === skill.name;
                  const originLabel = skill.origin === 'builtin' ? '内置' : skill.origin === 'generated' ? '本地草稿' : '已导入';
                  return (
                    <label key={skill.name} className={cx('skillOption', checked && 'isSelected')}>
                      <input
                        type="radio"
                        name="breakdown-skill"
                        value={skill.name}
                        checked={checked}
                        onChange={() => {
                          const picked = selectSkillById(breakdownSkills, skill.name);
                          if (picked) setSelectedSkillId(picked.name);
                        }}
                      />
                      <div className={cx('skillOptionBody')}>
                        <div className={cx('skillOptionHead')}>
                          <strong>{skillDisplayLabel(skill)}</strong>
                          <span className={cx('miniBadge')}>{originLabel}</span>
                          {skill.isDefault && <span className={cx('miniBadge')}>默认</span>}
                          {skillRequiresAgent(skill) && <span className={cx('miniBadge')}>需 AI 运行时</span>}
                        </div>
                        {skill.description && <p className={cx('skillOptionDesc')}>{skill.description}</p>}
                      </div>
                    </label>
                  );
                })}
              </div>
              {skillSelection.status === 'single' && (
                <p className={cx('hintText')}>当前仅 1 个可用爆款拆解 Skill，已默认自动勾选。</p>
              )}
              {skillSelection.status === 'multiple' && !selectedSkill && (
                <p className={cx('hintText')}>{skillSelection.message}</p>
              )}
              {selectedSkill && skillExecutionHint(selectedSkill, engine, agentAvailable) && (
                <p className={cx('warningBox')} role="status">
                  {skillExecutionHint(selectedSkill, engine, agentAvailable)}
                </p>
              )}
            </div>
          )}
        </div>

        <div className={cx('confirmBlock')}>
          <div className={cx('confirmRow')}>
            <span>分析引擎</span>
            <strong>
              {engine === 'agent' ? 'AI 分析（调用模型）' : '本地规则分析（零模型，降级/不调用模型）'}
            </strong>
          </div>
          {engine === 'agent' && agentAvailable ? (
            <>
              <p className={cx('confirmText')}>
                运行时：{agentInfo?.runtime || '未提供'} · 模型：{agentInfo?.model || '未提供'}
              </p>
              <p className={cx('warningBox')}>
                将把 {preview?.external.materials ?? preview?.materials.length ?? 0} 项材料摘要发送给已配置模型（{agentInfo?.model || '默认模型'}），
                并产生模型用量与 Token 消耗；需要你本次明确确认后才会调用分析接口。
              </p>
              <p className={cx('confirmText')}>
                预计输入 {formatTokenEstimate(estimate.inputTokens)} tokens，输出 {formatTokenEstimate(estimate.outputTokens)} tokens，
                合计 <strong>{formatTokenEstimate(estimate.totalTokens)} tokens</strong>。{estimate.note}
              </p>
            </>
          ) : (
            <>
              {engine === 'agent' && !agentAvailable && (
                <p className={cx('warningBox')} role="alert">
                  请先在设置中配置大模型 API Key（无需安装 OpenClaw）；当前没有可用的 Agent 运行时（{agentInfo?.runtime || '未提供'} / {agentInfo?.model || '未提供'}）：
                  无法调用 AI 模型。{agentInfo?.note || '请先配置模型 API Key，或明确选择本地规则降级分析。'}
                </p>
              )}
              {engine === 'local' && capabilities && !agentAvailable && (
                <p className={cx('warningBox')} role="alert">
                  请先在设置中配置大模型 API Key（无需安装 OpenClaw）；当前没有可用的 Agent 运行时，已明确降级为本地规则分析（不调用模型，不静默失败）。
                  {agentInfo?.note ? ` ${agentInfo.note}` : ''}
                </p>
              )}
              <p className={cx('confirmText')}>
                本地规则分析不调用模型，预计 Token 消耗 <strong>0</strong>，也不会把材料外发。
              </p>
            </>
          )}
        </div>

        <div className={cx('confirmBlock')}>
          <div className={cx('confirmRow')}>
            <span>分析范围</span>
            <strong>
              {preview?.executionMode === 'skill' && selectedSkill
                ? `Skill「${skillDisplayLabel(selectedSkill)}」整篇执行`
                : `${readyDimensions.length} 项可运行 / 共 ${preview?.selectedCount ?? 0} 项`}
            </strong>
          </div>
          {preview?.executionMode === 'skill' && selectedSkill ? (
            <p className={cx('confirmText')}>
              将已确认的 {(preview?.materials || []).length} 项材料传给所选 Skill 执行，输出按通用分节与 Markdown 渲染。
            </p>
          ) : (
            <ul className={cx('confirmScopeList')}>
              {readyDimensions.map((dim) => (
                <li key={dim.id}><span>{dim.label}</span><span>可运行</span></li>
              ))}
              {blockedDimensions.map((dim) => (
                <li key={dim.id} className={cx('isBlocked')}>
                  <span>{dim.label}</span><span>缺 {dim.missing.join('、')}</span>
                </li>
              ))}
            </ul>
          )}
          <p className={cx('hintText')}>
            已确认材料 {(preview?.materials || []).length} 项 · 提示词约 {preview?.promptChars ?? 0} 字 ·
            单维度失败可在档案页单独重跑/重新分析。
          </p>
        </div>
      </Modal>

      <Drawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="分析设置"
        description="维度、画像、模型与业务问题只影响本次；要长期使用请另存个人方案。"
        width={600}
        footer={(
          <div className={cx('headActions')}>
            <button className={cx('btn btn-primary')} onClick={() => setSettingsOpen(false)}>用这次设置</button>
          </div>
        )}
      >
        <label className={cx('fieldLabel')}>关注问题</label>
        <textarea className={cx('field')} rows={3} value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="例如：这条标题为什么让人想点开？有哪些可验证的传播解释？" />

        <label className={cx('fieldLabel')}>维度与顺序（当前 {activeDims.length} 项）</label>
        <div className={cx('dimEditor')}>
          {activeDims.map((id, index) => (
            <div key={id} className={cx('dimEditorRow')}>
              <span className={cx('dimDrag')}>{index + 1}</span>
              <div>
                <strong>{optionLabel(id)}</strong>
                <p>{DIMENSION_REQUIREMENTS[id]}</p>
              </div>
              <button className={cx('iconButton')} aria-label="上移" title="上移" onClick={() => moveDim(id, -1)}>↑</button>
              <button className={cx('iconButton')} aria-label="下移" title="下移" onClick={() => moveDim(id, 1)}>↓</button>
              <button className={cx('iconButton')} aria-label="移除" onClick={() => toggleDim(id)}><IconTrash size={12} /></button>
            </div>
          ))}
        </div>
        <details className={cx('details')}>
          <summary>添加维度</summary>
          <div className={cx('dimPicker')}>
            {DIMENSION_ORDER.filter((id) => !activeDims.includes(id)).map((id) => (
              <button key={id} className={cx('chip')} onClick={() => toggleDim(id)}>
                <IconPlus size={11} /> {optionLabel(id)}
              </button>
            ))}
          </div>
        </details>

        <label className={cx('fieldLabel')}>画像</label>
        <select className={cx('field')} value={personaName} onChange={(event) => setPersonaName(event.target.value)}>
          <option value="">不引用画像</option>
          {personas.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select>

        <div className={cx('settingsRow')}>
          <label>选题数量
            <input className={cx('field')} type="number" min={1} max={12} value={topicCount}
              onChange={(event) => setTopicCount(Math.max(1, Math.min(12, Number(event.target.value) || 3)))} />
          </label>
          <label>{engine === 'agent' && <AiMark />} 分析引擎
            <select className={cx('field')} value={engine} onChange={(event) => {
              engineChosenRef.current = true;
              setEngine(event.target.value as 'local' | 'agent');
            }}>
              <option value="local">本地规则（零模型 / 降级）</option>
              <option value="agent" disabled={!capabilities?.engine.agent.available}>
                AI 分析（调用已配置大模型，产生 Token 消耗）
              </option>
            </select>
          </label>
        </div>
        {engine === 'agent' && (
          <p className={cx('warningBox')}>
            {capabilities?.engine.agent.note || '会外发材料并产生模型用量；开始前还需二次确认。'}
          </p>
        )}
        {capabilities && !capabilities.engine.agent.available && (
          <p className={cx('warningBox')} role="status">
            请先在设置中配置大模型 API Key（无需安装 OpenClaw）；当前没有可用的 Agent 运行时，已明确降级为本地规则分析（零模型、不产生 Token 消耗）。
            {capabilities.engine.agent.note ? ` ${capabilities.engine.agent.note}` : ''} 配置模型 API Key 后即可切换到 AI 分析。
          </p>
        )}
        {capabilities?.debug.enabled && (
          <>
            <label className={cx('fieldLabel')}>故障演练（仅本地验收）</label>
            <select className={cx('field')} value={debugFail} onChange={(event) => setDebugFail(event.target.value)}>
              <option value="">不演练</option>
              {activeDims.map((id) => <option key={id} value={id}>{optionLabel(id)} 失败</option>)}
            </select>
            <p className={cx('hintText')}>会让所选维度以「验收用故障演练」失败，用来检查重试/取消/切页；不是真实模型错误。</p>
          </>
        )}

        <label className={cx('fieldLabel')}>保存为个人方案</label>
        <div className={cx('personaRow')}>
          <input className={cx('field')} value={planName} placeholder="方案名称，例如：我的标题研究"
            onChange={(event) => setPlanName(event.target.value)} />
          <button className={cx('btn btn-sm')} onClick={() => void saveAsPlan()}>另存</button>
        </div>

        {preview && (
          <details className={cx('details')}>
            <summary>最终输入预览（{preview.promptChars} 字）</summary>
            <pre className={cx('promptPreview')}>{preview.prompt}</pre>
          </details>
        )}
      </Drawer>
    </div>
  );
}

function MaterialRow({ label, status, meta, onEdit, children }: {
  label: string;
  status: string;
  meta: string;
  onEdit?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className={cx('materialRow')}>
      <div className={cx('materialHead')}>
        <div>
          <strong>{label}</strong>
          <span className={cx('materialMeta')}>{meta}</span>
        </div>
        <div className={cx('headActions')}>
          <span className={cx('materialStatus', `mstatus-${status}`)}>
            {status === 'available' ? '可用' : status === 'partial' ? '部分可用'
              : status === 'restricted' ? '访问受限' : status === 'pending' ? '处理中'
                : status === 'failed' ? '失败' : '未获取'}
          </span>
          {onEdit && <button className={cx('linkButton')} onClick={onEdit}><IconEdit size={11} /> 编辑</button>}
        </div>
      </div>
      {children}
    </div>
  );
}

function InlineTextInput({ placeholder, onSubmit }: { placeholder: string; onSubmit: (value: string) => void }) {
  const [value, setValue] = useState('');
  return (
    <div className={cx('personaRow')}>
      <input className={cx('field')} value={value} placeholder={placeholder}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && value.trim()) { onSubmit(value); setValue(''); } }} />
      <button className={cx('btn btn-sm')} disabled={!value.trim()} onClick={() => { onSubmit(value); setValue(''); }}>
        保存
      </button>
    </div>
  );
}
