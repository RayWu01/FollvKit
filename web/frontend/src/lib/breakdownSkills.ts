/**
 * 爆款拆解（RI-022）纯规则辅助：阶段 B 弹窗的 Skill 选择逻辑。
 * 不依赖 React / DOM，便于 node --test 直接加载做单测。
 */

export interface BreakdownSkillOption {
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

export interface SkillSelectionState {
  count: number;
  status: 'empty' | 'single' | 'multiple';
  selectedId: string;
  autoSelected: boolean;
  empty: boolean;
  canStart: boolean;
  message: string;
}

export const EMPTY_BREAKDOWN_SKILL_MESSAGE =
  '当前没有可用的爆款拆解 Skill。请前往「技能库」添加或启用带 breakdown / viral-breakdown 标记的 Skill。';

export function skillDisplayLabel(skill: BreakdownSkillOption | null | undefined): string {
  if (!skill) return '';
  const display = (skill.displayName || '').trim();
  if (display) return display;
  const name = (skill.name || '').trim();
  if (name === 'skill-viral-breakdown') return '爆款拆解';
  return name;
}

export function usableBreakdownSkills<T extends BreakdownSkillOption>(skills: T[] | null | undefined): T[] {
  return (Array.isArray(skills) ? skills : []).filter(
    (item) => Boolean(item && item.name) && item.enabled !== false,
  );
}

/**
 * 0 个 → 提示前往技能库并禁止开始；
 * 1 个 → 默认自动勾选；
 * 多个 → 单选，只有当前已选有效项时才保留，不替用户自动勾选。
 */
export function resolveSkillSelection<T extends BreakdownSkillOption>(
  skills: T[] | null | undefined,
  currentId?: string | null,
): SkillSelectionState & { selectedSkill: T | null; list: T[] } {
  const list = usableBreakdownSkills(skills);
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
      message: EMPTY_BREAKDOWN_SKILL_MESSAGE,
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
    message: selected ? '' : `共有 ${count} 个可用爆款拆解 Skill，请选择一个后开始拆解。`,
  };
}

/** 单选：只接受列表里存在的 Skill，未知 id 保持空选择。 */
export function selectSkillById<T extends BreakdownSkillOption>(
  skills: T[] | null | undefined,
  id: string,
): T | null {
  return usableBreakdownSkills(skills).find((item) => item.name === id) || null;
}

export function skillRequiresAgent(skill: BreakdownSkillOption | null | undefined): boolean {
  if (!skill) return false;
  if (typeof skill.requiresAgent === 'boolean') return skill.requiresAgent;
  const origin = (skill.origin || '').trim();
  return Boolean(origin && origin !== 'builtin');
}

export function canExecuteSelectedSkill(
  skill: BreakdownSkillOption | null | undefined,
  engine: 'local' | 'agent',
  agentAvailable: boolean,
): boolean {
  if (!skill) return false;
  if (!skillRequiresAgent(skill)) return true;
  return engine === 'agent' && agentAvailable;
}

export function skillExecutionHint(
  skill: BreakdownSkillOption | null | undefined,
  engine: 'local' | 'agent',
  agentAvailable: boolean,
): string {
  if (!skill) return '';
  if (skillRequiresAgent(skill)) {
    if (engine !== 'agent') {
      return '该 Skill 来自受管目录，需要 AI 模型执行；请切换到 AI 分析，或选择内置默认 Skill 做本地规则降级。';
    }
    if (!agentAvailable) {
      return '请先在设置中配置大模型 API Key（当前也没有可用的 Agent 运行时），无法执行该 Skill；可改用内置默认 Skill 的本地规则降级。';
    }
    return '';
  }
  if (engine === 'agent' && !agentAvailable) {
    return '请先在设置中配置大模型 API Key（当前也没有可用的 Agent 运行时），将明确降级为内置默认 Skill 的本地规则分析（零模型、零 Token 消耗）。';
  }
  if (engine !== 'agent') {
    return '按内置默认 Skill 的本地规则分析：零模型、零 Token 消耗，不把材料外发。';
  }
  return '';
}

export type SkillModalPhase = 'loading' | 'error' | 'empty' | 'ready';

/**
 * 阶段 B 弹窗的 Skill 列表状态机：
 * - 加载中且尚未拿到任何列表 → loading（绝不误报空或引导去技能库）
 * - 加载失败且尚未拿到任何列表 → error（提示重试，绝不误导去技能库）
 * - 后端明确返回 0 个可用 Skill → empty（提示前往技能库添加或启用）
 * - 已有可用 Skill（1 个自动勾选 / 多个单选） → ready
 */
export function resolveSkillModalPhase(params: {
  loaded: boolean;
  loading: boolean;
  error: string;
  count: number;
}): SkillModalPhase {
  if (params.count > 0) return 'ready';
  if (params.loading || (!params.loaded && !params.error)) return 'loading';
  if (params.error) return 'error';
  return 'empty';
}
