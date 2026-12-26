/**
 * RI-017 二期：内容编辑页「用 Skill」与发布前「合规审核」纯规则辅助。
 * 不依赖 React / DOM，便于 node --test 直接做单测。
 */

import { formatTokenEstimate } from './breakdownAnalysis';
import type { StudioResult } from './breakdownStudioApi';

export type ContentSkillStage = 'all' | 'create' | 'polish' | 'title' | 'card' | 'compliance';

export interface StageMetaItem {
  key: Exclude<ContentSkillStage, 'all'>;
  label: string;
  description: string;
  count?: number;
}

export interface StageSkillItem {
  name: string;
  displayName?: string;
  description?: string;
  origin?: string;
  enabled?: boolean;
  draft?: boolean;
  layer?: string;
  stages?: string[];
  primaryStage?: string;
  recommended?: boolean;
  isDefault?: boolean;
  tags?: string[];
  requiresAgent?: boolean;
}

export interface ContentSkillAgentInfo {
  available: boolean;
  runtime: string;
  model: string;
  note: string;
}

export interface ContentSkillRunRecord {
  id: string;
  skill: string;
  displayName?: string;
  origin?: string;
  stage?: string;
  label?: string;
  target?: string;
  specId?: string;
  status?: 'succeeded' | 'degraded' | 'failed' | string;
  degraded?: boolean;
  degradedReason?: string;
  summary?: string;
  output?: string;
  result?: StudioResult | null;
  tokenEstimate?: { inputTokens: number; outputTokens: number; totalTokens: number; note?: string };
  at?: string;
  timestamp?: number;
  before?: { title: string; body: string; tags: string } | null;
}

export const CONTENT_STAGE_TABS: { key: ContentSkillStage; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'create', label: '写作起稿' },
  { key: 'polish', label: '润色打磨' },
  { key: 'title', label: '标题钩子' },
  { key: 'card', label: '卡片配图' },
  { key: 'compliance', label: '合规审核' },
];

export type ContentSkillDrawerPhase = 'loading' | 'error' | 'empty' | 'ready';

/**
 * 明确区分 loading / error / empty / ready，绝不在加载中或失败时误报「没有可用 Skill」。
 */
export function resolveContentSkillPhase(params: {
  loaded: boolean;
  loading: boolean;
  error: string;
  count: number;
}): ContentSkillDrawerPhase {
  if (params.count > 0) return 'ready';
  if (params.loading || (!params.loaded && !params.error)) return 'loading';
  if (params.error) return 'error';
  return 'empty';
}

export function formatSkillOriginLabel(origin?: string): string {
  if (origin === 'imported') return '已导入';
  if (origin === 'generated') return '自建';
  return '内置';
}

export function formatSkillFileCategory(category?: string): string {
  if (category === 'script') return '脚本';
  if (category === 'reference') return '参考';
  return '文件';
}

export function skillRunStatusMeta(status?: string): {
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
} {
  if (status === 'succeeded') return { label: '已完成', tone: 'success' };
  if (status === 'degraded') return { label: '已降级', tone: 'warning' };
  if (status === 'failed') return { label: '失败', tone: 'danger' };
  return { label: '已记录', tone: 'neutral' };
}

export function stageLabelOf(stage?: string): string {
  const hit = CONTENT_STAGE_TABS.find((item) => item.key === stage);
  return hit ? hit.label : (stage || '通用');
}

/**
 * 简洁 K 级 Token 预估：复用 RI-021/022 的 formatTokenEstimate。
 */
export function estimateContentSkillTokens(params: {
  title?: string;
  body?: string;
  tags?: string;
  extraInstruction?: string;
  skillDescription?: string;
}): {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  formatted: string;
} {
  const titleLen = (params.title || '').length;
  const bodyLen = (params.body || '').length;
  const tagsLen = (params.tags || '').length;
  const extraLen = (params.extraInstruction || '').length;
  const descLen = (params.skillDescription || '').length;
  const promptChars = titleLen + bodyLen + tagsLen + extraLen + Math.max(descLen, 600) + 1200;
  const inputTokens = Math.max(250, Math.floor(promptChars * 0.75));
  const outputTokens = Math.max(400, Math.min(2000, Math.floor(Math.max(bodyLen, 400) * 0.85)));
  const totalTokens = inputTokens + outputTokens;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    formatted: formatTokenEstimate(totalTokens),
  };
}

/**
 * 按阶段 tab 与搜索关键词筛选可用 Skill（只留已启用项）。
 */
export function filterStageSkills<T extends StageSkillItem>(
  skills: T[] | null | undefined,
  stage: ContentSkillStage,
  query: string,
): T[] {
  const q = (query || '').trim().toLowerCase();
  return (Array.isArray(skills) ? skills : []).filter((item) => {
    if (!item || !item.name || item.enabled === false) return false;
    if (stage !== 'all') {
      const stages = Array.isArray(item.stages) ? item.stages : [];
      if (stages.length > 0 && !stages.includes(stage) && item.primaryStage !== stage) {
        return false;
      }
    }
    if (!q) return true;
    const blob = [
      item.name,
      item.displayName || '',
      item.description || '',
      ...(Array.isArray(item.tags) ? item.tags : []),
    ].join(' ').toLowerCase();
    return blob.includes(q);
  });
}

/**
 * 默认选中策略：
 * - 当前已选仍在列表中则保留；
 * - 否则在合规模式下优先选默认/推荐项（或唯一项）；
 * - 内容模式下如有明确默认项可选中，方便用户一键看预估后执行。
 */
export function pickDefaultStageSkill<T extends StageSkillItem>(
  skills: T[] | null | undefined,
  currentName: string,
  preferFirst = false,
): T | null {
  const list = (Array.isArray(skills) ? skills : []).filter((s) => Boolean(s?.name) && s.enabled !== false);
  if (list.length === 0) return null;
  const wanted = (currentName || '').trim();
  if (wanted) {
    const kept = list.find((s) => s.name === wanted);
    if (kept) return kept;
  }
  if (list.length === 1) return list[0];
  const def = list.find((s) => s.isDefault);
  if (def) return def;
  if (preferFirst) return list[0];
  return null;
}

/**
 * 从通用结果对象提取可写回正文 / 另存为新版本的干净 Markdown。
 */
export function extractWritableBody(result: StudioResult | null | undefined): string {
  if (!result) return '';
  const md = (result.markdown || '').trim();
  if (md) return md;
  const sections = Array.isArray(result.sections) ? result.sections : [];
  if (sections.length > 0) {
    return sections
      .map((sec) => {
        const heading = sec.title ? `## ${sec.title}` : '';
        const body = (sec.markdown || '').trim();
        return [heading, body].filter(Boolean).join('\n\n');
      })
      .filter(Boolean)
      .join('\n\n')
      .trim();
  }
  return (result.summary || '').trim();
}

export type ComplianceSeverity = 'Blocker' | 'High' | 'Medium' | 'Low' | 'Pass' | '待核验';

export interface ComplianceHighlight {
  severity: ComplianceSeverity;
  tone: 'danger' | 'warning' | 'success' | 'neutral';
  label: string;
  summary: string;
  degraded: boolean;
}

/**
 * 从合规审核结果中提取五级风险等级（Blocker / High / Medium / Low / Pass / 待核验），
 * 仅用于前端徽标醒目提示；完整风险点与修改建议仍由通用结果渲染器展示。
 */
export function extractComplianceHighlight(
  result: StudioResult | null | undefined,
  degraded = false,
): ComplianceHighlight {
  const haystack = `${result?.summary || ''}\n${result?.markdown || ''}`;
  let severity: ComplianceSeverity = '待核验';
  if (/\bBlocker\b|阻断|严重违规/i.test(haystack)) severity = 'Blocker';
  else if (/\bHigh\b|高风险/i.test(haystack)) severity = 'High';
  else if (/\bMedium\b|中风险/i.test(haystack)) severity = 'Medium';
  else if (/\bLow\b|低风险/i.test(haystack)) severity = 'Low';
  else if (!degraded && /\bPass\b|未见明显风险|通过/i.test(haystack) && !/待核验/.test(haystack)) {
    severity = 'Pass';
  }
  const map: Record<ComplianceSeverity, { tone: ComplianceHighlight['tone']; label: string }> = {
    Blocker: { tone: 'danger', label: '阻断风险（Blocker）' },
    High: { tone: 'danger', label: '高风险（High）' },
    Medium: { tone: 'warning', label: '中风险（Medium）' },
    Low: { tone: 'neutral', label: '低风险（Low）' },
    Pass: { tone: 'success', label: '已检查无明显风险（Pass）' },
    '待核验': { tone: 'warning', label: '待核验（请人工复核）' },
  };
  const info = map[severity];
  const summary = (result?.summary || '').trim()
    || (degraded
      ? '已降级为本地基础规则预检，请结合人工核验确认后再发布。'
      : '请查看下方风险点与修改建议，确认无误后再人工发布。');
  return {
    severity,
    tone: info.tone,
    label: info.label,
    summary,
    degraded,
  };
}

/**
 * 将历史 skillRuns 记录转为可传给 BreakdownResultView 的 StudioResult 对象。
 */
export function resultFromSkillRun(run: ContentSkillRunRecord | null | undefined): StudioResult | null {
  if (!run) return null;
  if (run.result && typeof run.result === 'object') {
    return run.result;
  }
  const text = (run.output || run.summary || '').trim();
  if (!text) return null;
  return {
    version: 2,
    kind: 'markdown',
    available: true,
    title: run.displayName || run.label || run.skill,
    summary: run.summary || '',
    markdown: text,
    sections: [
      {
        id: 'output',
        title: run.displayName || run.label || run.skill,
        markdown: text,
      },
    ],
    extras: { ideas: [], sources: [] },
    missing: [],
    missingText: '',
    rawFormat: 'markdown',
    fallbackNotice: run.degradedReason || undefined,
    sourceSkill: {
      name: run.skill,
      displayName: run.displayName || run.label || run.skill,
      origin: run.origin || 'builtin',
    },
  };
}
