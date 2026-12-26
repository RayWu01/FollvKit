/**
 * 爆款拆解（RI-021）纯规则辅助：阶段 B 的 Token 粗估、结论分类与缺失文案。
 * 不依赖 React/DOM，便于 node --test 直接加载做单测。
 */

export interface AnalysisCostEstimate {
  engine: 'local' | 'agent';
  callsModel: boolean;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  note: string;
}

export function estimateAnalysisCost(
  promptChars: number,
  readyCount: number,
  engine: 'local' | 'agent',
): AnalysisCostEstimate {
  if (engine !== 'agent') {
    return {
      engine: 'local',
      callsModel: false,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      note: '本地规则分析不调用模型，不产生 Token 消耗。',
    };
  }
  const calls = Math.max(1, readyCount || 1);
  const inputPerCall = Math.max(1, Math.floor(promptChars * 0.75) + 250);
  const inputTokens = inputPerCall * calls;
  const outputTokens = 500 * calls;
  return {
    engine: 'agent',
    callsModel: true,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    note: '按材料字数与可运行维度数粗估（含每个维度一次独立调用）；实际以运行时模型账单为准，若触发格式修复会多一次调用。',
  };
}

/** Token 预估的展示格式：只保留量级，不铺开精确个位。
 * <100 显示 <1K；其余按 K/M 取 1 位小数（整数去掉 .0），并带 ~ 表示约数。 */
export function formatTokenEstimate(tokens: number): string {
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

export function insufficientMessage(missing: string[]): string {
  const unique = missing.filter((item, index) => item && missing.indexOf(item) === index);
  return `材料不足，无法判断（缺：${unique.length ? unique.join('、') : '所需材料'}）；请补充缺失材料后再分析`;
}

/** 核心发现只保留事实/判断/方法；hypothesis 降级到局限说明。 */
export function splitFindings<T extends { kind: string }>(findings: T[]): { core: T[]; limitations: T[] } {
  const core: T[] = [];
  const limitations: T[] = [];
  findings.forEach((finding) => {
    if (finding.kind === 'hypothesis') limitations.push(finding);
    else core.push(finding);
  });
  return { core, limitations };
}
