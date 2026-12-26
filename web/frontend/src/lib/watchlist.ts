/**
 * 「对标账号」（RI-026）纯规则辅助：
 * - 1–5 个对标账号勾选对比规则；
 * - Skill 选择弹窗状态机（loading / error / empty / ready）与 0/1/多 Skill 选择逻辑；
 * - 无 Agent 运行时约束与降级提示；
 * - K 级 Token 粗估展示。
 *
 * 不依赖 React / DOM，便于 node --test 直接加载做单测。
 */

export const WATCHLIST_TITLE = '对标账号';
export const WATCHLIST_SUBTITLE =
  '轻量记录常看对标账号与公开数据，按需插拔 Skill 做单账号深度分析或 1–5 账号横向对比。';
export const MAX_COMPARE_ACCOUNTS = 5;

export const WATCHLIST_PLATFORMS: readonly string[] = [
  '小红书',
  '抖音',
  'B站',
  '微博',
  '知乎',
  '公众号',
  '快手',
  '头条',
  '其他',
];

export const EMPTY_WATCHLIST_SKILL_MESSAGE =
  '当前没有可用的对标分析 Skill。请前往「技能库」添加或启用带 competitor / watchlist / benchmark 标记的 Skill。';

export interface WatchlistSkillOption {
  name: string;
  displayName?: string;
  description?: string;
  origin?: string;
  enabled?: boolean;
  isDefault?: boolean;
  requiresAgent?: boolean;
  supportedEngines?: string[];
  tags?: string[];
}

export interface WatchlistSkillSelectionState {
  count: number;
  status: 'empty' | 'single' | 'multiple';
  selectedId: string;
  autoSelected: boolean;
  empty: boolean;
  canStart: boolean;
  message: string;
}

export type WatchlistSkillModalPhase = 'loading' | 'error' | 'empty' | 'ready';

export interface WatchlistCostEstimate {
  engine: 'local' | 'agent';
  callsModel: boolean;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  note: string;
}

export function watchlistSkillDisplayLabel(skill: WatchlistSkillOption | null | undefined): string {
  if (!skill) return '';
  const display = (skill.displayName || '').trim();
  if (display) return display;
  const name = (skill.name || '').trim();
  if (name === 'skill-competitor-analysis') return '竞品分析';
  return name;
}

export function usableWatchlistSkills<T extends WatchlistSkillOption>(
  skills: T[] | null | undefined,
): T[] {
  return (Array.isArray(skills) ? skills : []).filter(
    (item) => Boolean(item && item.name) && item.enabled !== false,
  );
}

/**
 * 0 个 → 提示前往技能库并禁止开始；
 * 1 个 → 默认自动勾选；
 * 多个 → 单选，已选有效项保留，否则等待用户挑选或显式切换。
 */
export function resolveWatchlistSkillSelection<T extends WatchlistSkillOption>(
  skills: T[] | null | undefined,
  currentId?: string | null,
): WatchlistSkillSelectionState & { selectedSkill: T | null; list: T[] } {
  const list = usableWatchlistSkills(skills);
  const count = list.length;
  if (count === 0) {
    return {
      list,
      count: 0,
      status: 'empty',
      selectedId: '',
      selectedSkill: null,
      autoSelected: false,
      empty: true,
      canStart: false,
      message: EMPTY_WATCHLIST_SKILL_MESSAGE,
    };
  }
  if (count === 1) {
    const only = list[0];
    return {
      list,
      count: 1,
      status: 'single',
      selectedId: only.name,
      selectedSkill: only,
      autoSelected: true,
      empty: false,
      canStart: true,
      message: '',
    };
  }
  const wanted = (currentId || '').trim();
  const selected = list.find((item) => item.name === wanted) || null;
  return {
    list,
    count,
    status: 'multiple',
    selectedId: selected ? selected.name : '',
    selectedSkill: selected,
    autoSelected: false,
    empty: false,
    canStart: Boolean(selected),
    message: selected ? '' : `共有 ${count} 个可用对标分析 Skill，请选择一个后开始分析。`,
  };
}

export function selectWatchlistSkillById<T extends WatchlistSkillOption>(
  skills: T[] | null | undefined,
  id: string,
): T | null {
  return usableWatchlistSkills(skills).find((item) => item.name === id) || null;
}

export function watchlistSkillRequiresAgent(skill: WatchlistSkillOption | null | undefined): boolean {
  if (!skill) return false;
  if (typeof skill.requiresAgent === 'boolean') return skill.requiresAgent;
  const origin = (skill.origin || '').trim();
  return Boolean(origin && origin !== 'builtin');
}

export function canExecuteWatchlistSkill(
  skill: WatchlistSkillOption | null | undefined,
  engine: 'local' | 'agent',
  agentAvailable: boolean,
): boolean {
  if (!skill) return false;
  if (!watchlistSkillRequiresAgent(skill)) return true;
  return engine === 'agent' && agentAvailable;
}

export function watchlistSkillExecutionHint(
  skill: WatchlistSkillOption | null | undefined,
  engine: 'local' | 'agent',
  agentAvailable: boolean,
): string {
  if (!skill) return '';
  if (watchlistSkillRequiresAgent(skill)) {
    if (engine !== 'agent') {
      return '该 Skill 来自受管目录，需要 AI 模型执行；请切换到 AI 分析，或改用内置默认「竞品分析」做本地结构化分析兜底。';
    }
    if (!agentAvailable) {
      return '请先在设置中配置大模型 API Key（当前也没有可用的 Agent 运行时），无法执行该 Skill；可改用内置默认「竞品分析」的本地结构化分析兜底。';
    }
    return '';
  }
  if (engine === 'agent' && !agentAvailable) {
    return '请先在设置中配置大模型 API Key（当前也没有可用的 Agent 运行时），将明确降级为本地结构化分析兜底（零模型、零 Token 消耗），不静默失败。';
  }
  if (engine !== 'agent') {
    return '本地结构化分析兜底：零模型、零 Token 消耗，不外发账号资料。';
  }
  return '';
}

/**
 * 弹窗 Skill 列表状态机：
 * - 加载中且无缓存列表 → loading（绝不误报 0 个或引导去技能库）
 * - 加载失败且无缓存列表 → error（提示重试，不误导去技能库）
 * - 后端明确返回 0 个可用 Skill → empty（提示前往技能库）
 * - 已有可用 Skill → ready
 */
export function resolveWatchlistSkillModalPhase(params: {
  loaded: boolean;
  loading: boolean;
  error: string;
  count: number;
}): WatchlistSkillModalPhase {
  if (params.count > 0) return 'ready';
  if (params.loading || (!params.loaded && !params.error)) return 'loading';
  if (params.error) return 'error';
  return 'empty';
}

/** 勾选 1–5 个对标账号做对比分析；超过上限时保持原勾选并给出明确提示。 */
export function toggleCompareSelection(
  currentIds: string[],
  accountId: string,
  maxCount = MAX_COMPARE_ACCOUNTS,
): { selectedIds: string[]; limitReached: boolean; message: string } {
  const id = (accountId || '').trim();
  const clean = (Array.isArray(currentIds) ? currentIds : []).filter(Boolean);
  if (!id) {
    return { selectedIds: clean, limitReached: false, message: '' };
  }
  if (clean.includes(id)) {
    return {
      selectedIds: clean.filter((item) => item !== id),
      limitReached: false,
      message: '',
    };
  }
  if (clean.length >= maxCount) {
    return {
      selectedIds: clean,
      limitReached: true,
      message: `单次对比分析最多选择 ${maxCount} 个对标账号，请先取消一个后再勾选。`,
    };
  }
  return {
    selectedIds: [...clean, id],
    limitReached: false,
    message: '',
  };
}

export function estimateWatchlistCost(
  promptChars: number,
  accountCount: number,
  engine: 'local' | 'agent',
): WatchlistCostEstimate {
  if (engine !== 'agent') {
    return {
      engine: 'local',
      callsModel: false,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      note: '本地结构化分析不调用模型，不产生 Token 消耗。',
    };
  }
  const count = Math.max(1, Math.min(MAX_COMPARE_ACCOUNTS, Math.floor(accountCount || 1)));
  const inputTokens = Math.max(600, Math.floor((promptChars || 0) * 0.75) + 400 + count * 180);
  const outputTokens = 900 + count * 350;
  return {
    engine: 'agent',
    callsModel: true,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    note: '按账号公开资料、备注与 Skill 指令字数粗估；实际以运行时模型账单为准。',
  };
}

export function formatWatchlistTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  const scaled = (value: number, suffix: string) => {
    const rounded = Math.round(value * 10) / 10;
    return `~${rounded.toFixed(1).replace(/\.0$/, '')}${suffix}`;
  };
  if (tokens >= 1_000_000) return scaled(tokens / 1_000_000, 'M');
  if (tokens >= 1000) return scaled(tokens / 1000, 'K');
  if (tokens < 100) return '<1K';
  return scaled(tokens / 1000, 'K');
}
