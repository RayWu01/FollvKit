/**
 * RI-017 前端纯逻辑：添加 Skill 抽屉与受管技能管理共用的文案、徽章映射与安装决策。
 * 不依赖 React / DOM，便于用 node --test 直接加载校验。
 */

export type BadgeTone = 'success' | 'draft' | 'progress' | 'danger' | 'neutral';

export const SKILL_SOURCE_PLACEHOLDER =
  '粘贴 GitHub 仓库 URL（如 https://github.com/owner/repo）、本地目录/压缩包路径，或输入技能名/关键词';

export const SKILL_STORAGE_NOTE =
  '导入技能保存在本机 ~/.follvkit/skills，不执行其脚本、不自动安装依赖。';

export const SKILL_ADD_DRAWER_NOTE =
  '技能保存在本机 ~/.follvkit/skills/：不执行其中任何脚本、不自动安装依赖；在线拉取需显式确认；取消分析不会留下残留。';

export const DRAFT_DISABLED_NOTE = '草稿·不会自动执行';

const LAYER_LABELS: Record<string, string> = {
  discover: '发现',
  plan: '策划',
  produce: '制作',
  publish: '发布',
  attribute: '归因',
  general: '通用',
};

/** 技能层显示名：未知 key 原样回退，避免显示 undefined。 */
export function layerLabel(key?: string | null): string {
  const value = (key || '').trim();
  if (!value) return '通用';
  return Object.hasOwn(LAYER_LABELS, value) ? LAYER_LABELS[value] : value;
}

export function fitLabel(level?: string | null): string {
  switch (level) {
    case 'high': return '高';
    case 'medium': return '中';
    case 'low': return '低';
    case 'unknown': return '未知';
    default: return '未知';
  }
}

export function fitTone(level?: string | null): BadgeTone {
  switch (level) {
    case 'high': return 'success';
    case 'medium': return 'progress';
    case 'low': return 'danger';
    default: return 'neutral';
  }
}

/** 第一步输入框上方的画像说明。 */
export function fitPersonaNote(persona?: string | null): string {
  const name = (persona || '').trim();
  return name ? `适配度将按当前画像：${name} 评估` : '未选择画像，将按通用场景评估';
}

/** 分析报告里展示当前适配度依据的画像。 */
export function fitReportPersona(persona?: string | null): string {
  const name = (persona || '').trim();
  return name ? `画像：${name}` : '未选择画像，按通用场景评估';
}

export function recommendationTone(recommendation?: string | null): BadgeTone {
  switch ((recommendation || '').trim()) {
    case '新增': return 'success';
    case '替换升级': return 'draft';
    case '合并': return 'progress';
    default: return 'neutral';
  }
}

export function riskLabel(level?: string | null): string {
  switch (level) {
    case 'high': return '高';
    case 'medium': return '中';
    case 'low': return '低';
    default: return '未知';
  }
}

export function riskTone(level?: string | null): BadgeTone {
  switch (level) {
    case 'high': return 'danger';
    case 'medium': return 'draft';
    case 'low': return 'success';
    default: return 'neutral';
  }
}

/** 来源显示名：内置 / 导入 / 生成（草稿标成「生成草稿」）/ 已安装 / 本机发现。 */
export function originLabel(origin?: string | null, draft?: boolean | null): string {
  switch ((origin || '').trim()) {
    case 'builtin': return '内置';
    case 'imported': return '导入';
    case 'generated': return draft ? '生成草稿' : '生成';
    case 'installed': return '已安装';
    case 'local': return '本机发现';
    default: return (origin || '').trim() || '其他';
  }
}

export function originTone(origin?: string | null, draft?: boolean | null): BadgeTone {
  switch ((origin || '').trim()) {
    case 'builtin': return 'neutral';
    case 'imported': return 'progress';
    case 'generated': return draft ? 'draft' : 'progress';
    case 'installed': return 'success';
    case 'local': return 'neutral';
    default: return 'neutral';
  }
}

export interface SkillCandidateLike {
  name?: string;
  origin?: string;
  layer?: string;
  description?: string;
  source_path?: string | null;
  url?: string | null;
  installed?: boolean;
  match_reason?: string;
}

export interface CandidateView {
  originLabel: string;
  originTone: BadgeTone;
  layerLabel: string;
  installHint: string;
  canAnalyze: boolean;
  analyzeLabel: string;
  analyzeQuery: string;
  analyzeSourceType: 'path' | 'url';
}

/**
 * 候选卡片展示与操作决策：
 * - 内置 / 已安装：标注无需重复安装，不提供继续分析或安装；
 * - 本机发现（有 source_path）：提供「继续分析」，走 path 分析暂存，不在候选阶段复制/安装；
 * - 在线候选（有 url 无 source_path）：分析链接（后续仍需联网确认）。
 */
export function candidateView(candidate: SkillCandidateLike): CandidateView {
  const origin = (candidate.origin || '').trim();
  const isBuiltin = origin === 'builtin';
  const isInstalled = !isBuiltin && (origin === 'installed' || Boolean(candidate.installed));
  const base = {
    layerLabel: layerLabel(candidate.layer),
    analyzeLabel: '',
    analyzeQuery: '',
    analyzeSourceType: 'path' as const,
  };
  if (isBuiltin) {
    return {
      ...base,
      originLabel: '内置',
      originTone: 'neutral',
      installHint: '内置技能，无需重复安装',
      canAnalyze: false,
    };
  }
  if (isInstalled) {
    return {
      ...base,
      originLabel: '已安装',
      originTone: 'success',
      installHint: '已安装，无需重复安装',
      canAnalyze: false,
    };
  }
  const sourcePath = (candidate.source_path || '').trim();
  if (sourcePath) {
    return {
      ...base,
      originLabel: '本机发现',
      originTone: 'neutral',
      installHint: '本机发现，可继续分析后再确认安装',
      canAnalyze: true,
      analyzeLabel: '继续分析',
      analyzeQuery: sourcePath,
      analyzeSourceType: 'path',
    };
  }
  const url = (candidate.url || '').trim();
  if (url) {
    return {
      ...base,
      originLabel: '本机发现',
      originTone: 'neutral',
      installHint: '在线候选，分析链接前会先请求确认联网',
      canAnalyze: true,
      analyzeLabel: '分析链接',
      analyzeQuery: url,
      analyzeSourceType: 'url',
    };
  }
  return {
    ...base,
    originLabel: originLabel(origin),
    originTone: originTone(origin),
    installHint: '暂无可用本地路径，可换关键词或粘贴链接/路径',
    canAnalyze: false,
  };
}

export interface SkillNameValidation {
  ok: boolean;
  value: string;
  error: string;
}

const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** 校验技能名称（可选字段留空视为通过；非空时遵循后端 NAME_RE 与 128 长度上限）。 */
export function validateSkillNameSlug(raw?: string | null): SkillNameValidation {
  const value = (raw || '').trim();
  if (!value) return { ok: true, value: '', error: '' };
  if (value.length > 128) {
    return { ok: false, value, error: '名称过长：最多 128 个字符' };
  }
  if (!SKILL_NAME_RE.test(value)) {
    return {
      ok: false,
      value,
      error: '名称仅允许字母、数字、点、下划线、短横线，且必须以字母或数字开头',
    };
  }
  return { ok: true, value, error: '' };
}

export interface SkillInstallInfoLike {
  can_install?: boolean;
  force_required?: boolean;
  same_name_exists?: boolean;
  replace_required?: boolean;
  builtin_conflict?: boolean;
  target_name?: string;
  message?: string | null;
}

export interface InstallOptionsPayload {
  confirm: boolean;
  force?: boolean;
  replace?: boolean;
  rename?: string;
}

export interface InstallAction {
  label: string;
  options: InstallOptionsPayload;
  disabled: boolean;
}

export interface InstallPlan {
  requiresRename: boolean;
  renameError: string;
  primary: InstallAction;
  force: InstallAction | null;
  replace: InstallAction | null;
  hints: {
    primary: string;
    conflict: string;
    force: string;
    replace: string;
  };
}

/**
 * 安装按钮决策：
 * - 主按钮固定「确认安装」（confirm=true）；builtin_conflict 时需先填可用新名称并作为 rename 传入；
 * - force_required 提供次级「仍要安装」（force=true）；
 * - same_name_exists / replace_required（非内置冲突）提供「替换安装」（replace=true，旧版本会备份）。
 */
export function buildInstallPlan(info: SkillInstallInfoLike, rawRename?: string | null): InstallPlan {
  const builtinConflict = Boolean(info.builtin_conflict);
  const forceRequired = Boolean(info.force_required);
  const replaceRequired = !builtinConflict && Boolean(info.same_name_exists || info.replace_required);
  const slug = validateSkillNameSlug(rawRename);
  let renameValue: string | undefined;
  let renameError = '';
  if (builtinConflict) {
    if (!slug.value) {
      renameError = '';
    } else if (!slug.ok) {
      renameError = slug.error;
    } else if (slug.value === (info.target_name || '').trim()) {
      renameError = '新名称不能与当前冲突的内置技能同名';
    } else {
      renameValue = slug.value;
    }
  }
  const renameReady = !builtinConflict || Boolean(renameValue && !renameError);
  const renamePart = renameValue ? { rename: renameValue } : {};
  const conflictMessage = builtinConflict
    ? (info.message || '目标名称与内置技能同名，内置技能只读不可覆盖；请改用新名称后再安装')
    : '';
  const primaryHint = !builtinConflict
    ? ''
    : renameError || (!renameValue ? '请先填写新名称（内置技能只读，不可覆盖）' : '');
  const forceHint = forceRequired
    ? '适配度评估较低，需点击「仍要安装」显式确认后才能安装。'
    : '';
  const replaceHint = replaceRequired
    ? '已存在同名受管技能；替换前会把旧版本备份到本机备份目录（不会自动删除备份）。'
    : '';
  return {
    requiresRename: builtinConflict,
    renameError,
    primary: {
      label: '确认安装',
      options: { confirm: true, ...renamePart },
      disabled: !renameReady,
    },
    force: forceRequired
      ? {
          label: '仍要安装',
          options: { confirm: true, force: true, ...renamePart },
          disabled: !renameReady,
        }
      : null,
    replace: replaceRequired
      ? {
          label: '替换安装',
          options: { confirm: true, replace: true, ...renamePart },
          disabled: false,
        }
      : null,
    hints: {
      primary: primaryHint,
      conflict: conflictMessage,
      force: forceHint,
      replace: replaceHint,
    },
  };
}

export interface SkillRiskSummaryLike {
  scripts?: number;
  exec?: number;
  network?: number;
  env?: number;
  deps?: number;
  promptInjection?: number;
  secrets?: number;
  has_license_file?: boolean;
  license_files?: string[];
}

export interface RiskSummaryItem {
  key: string;
  label: string;
  value: string;
  tone: BadgeTone;
}

/** 把风险扫描 summary 映射成可展示的计数行（含是否缺 LICENSE）。 */
export function riskSummaryItems(summary?: SkillRiskSummaryLike | null): RiskSummaryItem[] {
  const s = summary || {};
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const scripts = count(s.scripts);
  const exec = count(s.exec);
  const network = count(s.network);
  const env = count(s.env);
  const deps = count(s.deps);
  const promptInjection = count(s.promptInjection);
  const secrets = count(s.secrets);
  const licenseFiles = Array.isArray(s.license_files) ? s.license_files.map(String) : [];
  const hasLicense = Boolean(s.has_license_file);
  const row = (key: string, label: string, value: string, badTone: BadgeTone): RiskSummaryItem => ({
    key,
    label,
    value,
    tone: value === '0' ? 'success' : badTone,
  });
  return [
    row('scripts', '脚本文件', String(scripts), 'draft'),
    row('exec', '命令执行', String(exec), 'danger'),
    row('network', '网络访问', String(network), 'draft'),
    row('env', '环境变量/凭据', String(env), 'draft'),
    row('deps', '外部依赖', String(deps), 'draft'),
    row('promptInjection', '提示词注入', String(promptInjection), 'danger'),
    row('secrets', '疑似密钥', String(secrets), 'danger'),
    {
      key: 'license',
      label: '许可文件',
      value: hasLicense ? (licenseFiles.length ? licenseFiles.join('、') : '已发现') : '未发现 LICENSE',
      tone: hasLicense ? 'success' : 'draft',
    },
  ];
}

export function formatBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
}

export function shortSha(sha?: string | null): string {
  const text = (sha || '').trim();
  if (!text) return '—';
  return text.length > 12 ? `${text.slice(0, 12)}…` : text;
}

export function formatOverlap(value?: number | null): string {
  const num = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const clamped = Math.max(0, Math.min(1, num));
  return `${Math.round(clamped * 100)}%`;
}

/** 分析接口返回 union 的标题，供抽屉按状态渲染。 */
export function resultKindLabel(kind?: string | null): string {
  switch (kind) {
    case 'needs_fetch_confirm': return '需要确认联网拉取';
    case 'candidates': return '候选技能';
    case 'not_found': return '未找到原版技能';
    case 'analysis': return '分析报告';
    default: return '';
  }
}
