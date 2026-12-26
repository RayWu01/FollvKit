/**
 * 实验库的读写与保存守卫。
 *
 * 三层保护，缺一不可：
 * 1. 读失败 ≠ 空库：保留原始文本，阻断自动保存，给出导出/重置入口；
 * 2. 跨标签页冲突：写入前比对 storageRevision，不一致就停下，不静默覆盖；
 * 3. 写入失败：状态留在内存里，显示具体原因与重试，不伪造「已保存」。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  emptyState, interruptRunningSkills, migrateV1Drafts, parseLabState, parseV1Drafts,
  STUDIO_LAB_KEY, STUDIO_LAB_V1_KEY,
  type LabState, type V1Draft,
} from './studioLab';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'conflict';

export interface ConflictInfo {
  localRevision: number;
  storedRevision: number;
  storedAt: string;
}

export interface LoadProblem {
  message: string;
  raw: string;
}

function readStored(): string | null {
  try {
    return localStorage.getItem(STUDIO_LAB_KEY);
  } catch {
    return null;
  }
}

function storedRevision(raw: string | null): { revision: number; at: string } {
  if (!raw) return { revision: 0, at: '' };
  try {
    const value = JSON.parse(raw) as { storageRevision?: unknown; updatedAt?: unknown };
    return {
      revision: typeof value.storageRevision === 'number' ? value.storageRevision : 0,
      at: typeof value.updatedAt === 'string' ? value.updatedAt : '',
    };
  } catch {
    return { revision: -1, at: '' };
  }
}

function payloadOf(state: LabState): string {
  // storageRevision 与 updatedAt 是写入时派生的元数据：把它们排除在「内容快照」外，
  // 否则每次保存成功后的 setState 都会让快照变化，形成永远「保存中」的循环。
  return JSON.stringify({ ...state, storageRevision: 0, updatedAt: '' });
}

function initialState(): { state: LabState; problem: LoadProblem | null } {
  const raw = readStored();
  if (!raw) return { state: emptyState(), problem: null };
  try {
    const parsed = parseLabState(raw);
    const projects = parsed.projects.map((project) => interruptRunningSkills(project));
    return { state: { ...parsed, projects }, problem: null };
  } catch (error) {
    return {
      state: emptyState(),
      problem: { message: error instanceof Error ? error.message : String(error), raw },
    };
  }
}

export interface StudioLabStore {
  state: LabState;
  update: (updater: (state: LabState) => LabState) => void;
  saveStatus: SaveStatus;
  saveMessage: string;
  retrySave: () => void;
  conflict: ConflictInfo | null;
  resolveConflictWithLocal: () => void;
  reloadFromStorage: () => void;
  externalUpdate: { revision: number; at: string } | null;
  dismissExternalUpdate: () => void;
  loadProblem: LoadProblem | null;
  resetAfterProblem: () => void;
  exportRaw: () => void;
  v1: { drafts: V1Draft[]; error: string; raw: string | null };
  importV1: () => { imported: number; skipped: number };
  refreshV1: () => void;
}

export function useStudioLabStore(): StudioLabStore {
  const initial = useRef<{ state: LabState; problem: LoadProblem | null } | null>(null);
  if (!initial.current) initial.current = initialState();
  const [state, setState] = useState<LabState>(initial.current.state);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [saveStatus, setSaveStatus] = useState<SaveStatus>(initial.current.problem ? 'error' : 'idle');
  const [saveMessage, setSaveMessage] = useState(
    initial.current.problem ? `未能读取实验库：${initial.current.problem.message}` : '',
  );
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);
  const [externalUpdate, setExternalUpdate] = useState<{ revision: number; at: string } | null>(null);
  const [loadProblem, setLoadProblem] = useState<LoadProblem | null>(initial.current.problem);
  const [v1Raw, setV1Raw] = useState<string | null>(() => {
    try { return localStorage.getItem(STUDIO_LAB_V1_KEY); } catch { return null; }
  });
  const [v1, setV1] = useState<{ drafts: V1Draft[]; error: string }>(() => {
    const parsed = parseV1Drafts(v1Raw);
    return { drafts: parsed.drafts, error: parsed.error ?? '' };
  });
  const blocked = useRef(!!initial.current.problem);
  const lastPayload = useRef<string>(payloadOf(initial.current.state));
  const hydrated = useRef(false);
  const timer = useRef<number | null>(null);
  const resolving = useRef(false);

  const persist = useCallback((next: LabState, force = false) => {
    if (blocked.current) return;
    const raw = readStored();
    const stored = storedRevision(raw);
    if (!force && stored.revision !== next.storageRevision) {
      setConflict({
        localRevision: next.storageRevision,
        storedRevision: stored.revision,
        storedAt: stored.at,
      });
      setSaveStatus('conflict');
      setSaveMessage('另一个标签页已经改过这份实验库；当前改动没有覆盖它。');
      return;
    }
    const revision = Math.max(stored.revision, next.storageRevision) + 1;
    const written: LabState = { ...next, storageRevision: revision, updatedAt: new Date().toISOString() };
    try {
      localStorage.setItem(STUDIO_LAB_KEY, JSON.stringify(written));
      lastPayload.current = payloadOf(next);
      setState((previous) => ({ ...previous, storageRevision: revision, updatedAt: written.updatedAt }));
      setSaveStatus('saved');
      setSaveMessage(`已保存 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`);
      setConflict(null);
      setExternalUpdate(null);
    } catch (error) {
      setSaveStatus('error');
      setSaveMessage(`保存失败：${error instanceof Error ? error.message : String(error)}。修改仍在当前页面，可重试。`);
    }
  }, []);

  useEffect(() => {
    // 刷新或切到其他模块时，提交尚在等待防抖的编辑。
    const flush = () => {
      if (timer.current === null) return;
      window.clearTimeout(timer.current);
      timer.current = null;
      persist(stateRef.current);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [persist]);

  useEffect(() => {
    if (blocked.current) return;
    const payload = payloadOf(state);
    if (!hydrated.current) {
      hydrated.current = true;
      lastPayload.current = payload;
      return;
    }
    if (payload === lastPayload.current) return;
    setSaveStatus('saving');
    setSaveMessage('保存中…');
    const target = state;
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      persist(target);
    }, 550);
    return () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [state, persist]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STUDIO_LAB_KEY || !event.newValue) return;
      const incoming = storedRevision(event.newValue);
      if (incoming.revision === stateRef.current.storageRevision) return;
      setExternalUpdate(incoming);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const update = useCallback((updater: (current: LabState) => LabState) => {
    setState((current) => {
      const next = updater(current);
      return next === current ? current : next;
    });
  }, []);

  const retrySave = useCallback(() => {
    setConflict(null);
    persist(stateRef.current);
  }, [persist]);

  const resolveConflictWithLocal = useCallback(() => {
    if (resolving.current) return;
    resolving.current = true;
    persist(stateRef.current, true);
    resolving.current = false;
  }, [persist]);

  const reloadFromStorage = useCallback(() => {
    const raw = readStored();
    if (!raw) {
      lastPayload.current = payloadOf(emptyState());
      setState(emptyState());
      setConflict(null);
      setSaveStatus('idle');
      setSaveMessage('实验库已被清空；当前页面已重新载入空库。');
      return;
    }
    try {
      const parsed = parseLabState(raw);
      lastPayload.current = payloadOf(parsed);
      setState(parsed);
      setConflict(null);
      setExternalUpdate(null);
      setSaveStatus('saved');
      setSaveMessage('已载入另一个标签页保存的版本');
    } catch (error) {
      setSaveStatus('error');
      setSaveMessage(`重新载入失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, []);

  const resetAfterProblem = useCallback(() => {
    const confirmed = window.confirm('清空这份无法读取的实验库并重新开始？原文本会先下载到本地，正式内容不受影响。');
    if (!confirmed) return;
    const problem = initial.current?.problem;
    if (problem?.raw) downloadText('studio-lab-broken-backup.json', problem.raw);
    try {
      localStorage.removeItem(STUDIO_LAB_KEY);
    } catch {
      setSaveMessage('浏览器不允许清除存储；请手动清理站点数据后再试。');
      return;
    }
    blocked.current = false;
    const fresh = emptyState();
    initial.current = { state: fresh, problem: null };
    lastPayload.current = payloadOf(fresh);
    setState(fresh);
    setLoadProblem(null);
    setSaveStatus('idle');
    setSaveMessage('已建立新的空实验库');
  }, []);

  const exportRaw = useCallback(() => {
    const raw = initial.current?.problem?.raw ?? readStored() ?? '';
    downloadText('studio-lab-export.json', raw);
  }, []);

  const importV1 = useCallback(() => {
    const parsed = parseV1Drafts(v1Raw);
    if (parsed.error) {
      setV1({ drafts: [], error: parsed.error });
      return { imported: 0, skipped: 0 };
    }
    const migration = migrateV1Drafts(stateRef.current, parsed.drafts);
    update(() => migration.state);
    return { imported: migration.imported, skipped: migration.skipped };
  }, [update, v1Raw]);

  const refreshV1 = useCallback(() => {
    let raw: string | null = null;
    try { raw = localStorage.getItem(STUDIO_LAB_V1_KEY); } catch { raw = null; }
    setV1Raw(raw);
    const parsed = parseV1Drafts(raw);
    setV1({ drafts: parsed.drafts, error: parsed.error ?? '' });
  }, []);

  return {
    state,
    update,
    saveStatus,
    saveMessage,
    retrySave,
    conflict,
    resolveConflictWithLocal,
    reloadFromStorage,
    externalUpdate,
    dismissExternalUpdate: () => setExternalUpdate(null),
    loadProblem,
    resetAfterProblem,
    exportRaw,
    v1: { ...v1, raw: v1Raw },
    importV1,
    refreshV1,
  };
}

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
    // 导出是兜底动作，失败时仍保留原始文本在内存里（loadProblem.raw）
  }
}

/** 页面位置：本标签刷新后恢复到同一个项目/版本，不污染实验库。 */
export const STUDIO_LAB_VIEW_KEY = 'follvkit.studioLab.view.v1';

export interface LabView {
  view: 'list' | 'project';
  projectId: string;
  tab: 'master' | 'variants';
  variantId: string;
}

export function readLabView(): LabView | null {
  try {
    const raw = sessionStorage.getItem(STUDIO_LAB_VIEW_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<LabView>;
    if (value.view !== 'project' || typeof value.projectId !== 'string') return null;
    return {
      view: 'project',
      projectId: value.projectId,
      tab: value.tab === 'variants' ? 'variants' : 'master',
      variantId: typeof value.variantId === 'string' ? value.variantId : '',
    };
  } catch {
    return null;
  }
}

export const STUDIO_LAB_LOCATIONS_KEY = 'follvkit.studioLab.locations.v1';

export interface ProjectLocation {
  tab: 'master' | 'variants';
  variantId: string;
}

/** 导航位置独立于稿件修订，支持关闭标签后继续。 */
export function readProjectLocation(projectId: string): ProjectLocation | null {
  try {
    const saved = localStorage.getItem(STUDIO_LAB_LOCATIONS_KEY + '.' + projectId);
    if (saved) {
      const location = JSON.parse(saved) as ProjectLocation;
      if (location.tab === 'master' || location.tab === 'variants') return location;
    }
    const raw = sessionStorage.getItem(STUDIO_LAB_LOCATIONS_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Record<string, ProjectLocation>;
    const item = value[projectId];
    if (!item || (item.tab !== 'master' && item.tab !== 'variants')) return null;
    return { tab: item.tab, variantId: typeof item.variantId === 'string' ? item.variantId : '' };
  } catch {
    return null;
  }
}

export function writeProjectLocation(projectId: string, location: ProjectLocation): void {
  try {
    localStorage.setItem(STUDIO_LAB_LOCATIONS_KEY + '.' + projectId, JSON.stringify(location));
  } catch {
    // 位置恢复失败不影响编辑
  }
}

export function writeLabView(view: LabView | null): void {
  try {
    if (!view) sessionStorage.removeItem(STUDIO_LAB_VIEW_KEY);
    else sessionStorage.setItem(STUDIO_LAB_VIEW_KEY, JSON.stringify(view));
  } catch {
    // 位置恢复失败不影响编辑
  }
}
