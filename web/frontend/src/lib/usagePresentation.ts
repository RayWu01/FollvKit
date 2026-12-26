/**
 * 用量页面的纯展示规则。
 *
 * 这里只做「把数据翻译成人话」，不发请求、不读 DOM，因此可以单独用 node --test 覆盖：
 * 未知与真实零值、部分已知、模型来源、引擎与模型/服务商的区别都在这里定死，
 * 页面组件只负责排版。
 */

export type Metric = {
  known_value: number | null;
  known_execution_count: number;
  missing_execution_count: number;
  completeness: 'none' | 'partial' | 'complete' | string;
};

export type UsageSummary = {
  execution_count: number;
  task_count: number;
  metrics: {
    input_tokens: Metric;
    output_tokens: Metric;
    cached_input_tokens: Metric;
    reasoning_tokens: Metric;
  };
  completeness: string;
  usage_status_counts: Record<string, number>;
  missing_reason_counts: Record<string, number>;
  empty: boolean;
};

export type Coverage = {
  state: string;
  message: string;
  reasons: string[];
  scope_note: string;
  runtimes: Record<string, {
    label?: string | null;
    measurement?: string | null;
    measurement_status?: string | null;
    engine_version?: string | null;
    reason?: string | null;
  }>;
};

export type ModelView = {
  model?: string | null;
  label?: string | null;
  source?: string | null;
  model_source?: string | null;
  confirmed?: boolean;
  provider_id?: string | null;
  provider_label?: string | null;
  provider_source?: string | null;
  engine?: string | null;
};

export type TaskView = {
  task_id: string;
  operation?: string | null;
  operation_label?: string | null;
  object_title?: string | null;
  trigger?: string | null;
  trigger_label?: string | null;
  runtime?: string | null;
  execution_count: number;
  retry_count?: number;
  missing_execution_count?: number;
  failed_count?: number;
  cancelled_count?: number;
  execution_status?: string | null;
  execution_status_label?: string | null;
  usage_status?: string | null;
  usage_status_label?: string | null;
  values?: { input_tokens: number | null; output_tokens: number | null };
  models?: ModelView[];
  latest_started_at?: string | null;
};

export const ENGINE_LABELS: Record<string, string> = {
  dsh: 'DeepSeek Harness',
  api: 'API 直连',
  codex: 'Codex',
  openclaw: 'OpenClaw',
  opencode: 'OpenCode',
  acp: '通用 ACP',
  hermes: 'Hermes',
};

const USAGE_STATUS: Record<string, string> = {
  complete: '完整',
  partial: '部分已知',
  unknown: '未获取',
  unsupported: '不支持采集',
  snapshot_only: '仅会话累计',
};

const EXECUTION_STATUS: Record<string, string> = {
  queued: '排队中',
  running: '执行中',
  completed: '已完成',
  failed: '已失败',
  cancelled: '已取消',
  result_unknown: '结果待确认',
};

const TRIGGER: Record<string, string> = {
  user: '用户发起',
  continuation: '任务自动继续',
  retry: '失败重试',
  scheduled: '定时执行',
  unknown: '来源未记录',
};

const CONTEXT_STATUS: Record<string, string> = {
  business_provided: '业务提供',
  confirmed_sent: '确认发送',
  not_captured: '未捕获',
};

/** 精确值：只在 title/提示里使用，页面上不铺开长数字。 */
export function formatNumber(value: number | null | undefined): string {
  return value == null ? '未知' : Math.trunc(value).toLocaleString('zh-CN');
}

/**
 * 展示用紧凑计数：1,516,018 → 1.5M，55,296 → 55.3K。
 * 只保留一位小数，后面几位对判断量级没有帮助。
 */
export function compactCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '未知';
  const abs = Math.abs(value);
  if (abs < 1000) return String(Math.trunc(value));
  const units: [number, string][] = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [base, suffix] of units) {
    if (abs >= base) {
      const scaled = value / base;
      const digits = Math.abs(scaled) >= 100 ? 0 : 1;
      return `${scaled.toFixed(digits).replace(/\.0$/, '')}${suffix}`;
    }
  }
  return String(value);
}

/** 未知是「暂无法统计」，不是 0。 */
export function formatTokens(value: number | null | undefined): string {
  return value == null ? '暂无法统计' : `${compactCount(value)} tokens`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return '尚未结束';
  if (ms < 1000) return `${ms} 毫秒`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '时间未记录';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '时间未记录';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function usageStatusLabel(status: string | null | undefined): string {
  return USAGE_STATUS[status ?? ''] ?? '未获取';
}

export function executionStatusLabel(status: string | null | undefined): string {
  return EXECUTION_STATUS[status ?? ''] ?? '结果待确认';
}

export function triggerLabel(trigger: string | null | undefined): string {
  return TRIGGER[trigger ?? ''] ?? '来源未记录';
}

export function contextStatusLabel(status: string | null | undefined): string {
  return CONTEXT_STATUS[status ?? ''] ?? '业务提供';
}

export function engineLabel(runtime: string | null | undefined): string {
  return ENGINE_LABELS[runtime ?? ''] ?? (runtime || '执行入口未记录');
}

/** 概览指标：未知 / 部分已知 / 完整 三种显示，真实 0 仍然显示 0。 */
export function metricDisplay(metric: Metric | undefined): {
  state: 'none' | 'partial' | 'complete';
  value: string;
  hint: string;
} {
  if (!metric || metric.known_value == null || metric.completeness === 'none') {
    return { state: 'none', value: '暂无法统计', hint: '尚无已确认的 token' };
  }
  if (metric.completeness === 'complete') {
    return {
      state: 'complete',
      value: `${compactCount(metric.known_value)} tokens`,
      hint: `已完整计入 ${metric.known_execution_count} 次执行`,
    };
  }
  return {
    state: 'partial',
    value: `已确认 ${compactCount(metric.known_value)} tokens`,
    hint: `另有 ${metric.missing_execution_count} 次执行未完整计入`,
  };
}

export function summaryCards(summary: UsageSummary): {
  key: string; label: string; value: string; exact: string; hint: string; state: string;
}[] {
  const total = summary.execution_count;
  const complete = summary.usage_status_counts?.complete ?? 0;
  const input = metricDisplay(summary.metrics?.input_tokens);
  const output = metricDisplay(summary.metrics?.output_tokens);
  const inputValue = summary.metrics?.input_tokens?.known_value;
  const outputValue = summary.metrics?.output_tokens?.known_value;
  return [
    {
      key: 'executions', label: '已记录执行', value: `${total} 次`, exact: `${total} 次`,
      hint: total ? `共 ${summary.task_count} 个任务` : '此范围暂无执行', state: total ? 'complete' : 'none',
    },
    {
      key: 'complete', label: '用量完整的执行', value: `${complete} / ${total}`,
      exact: `${complete} / ${total}`,
      hint: total ? `另有 ${total - complete} 次未完整计入` : '此范围暂无执行',
      state: total && complete === total ? 'complete' : complete ? 'partial' : 'none',
    },
    { key: 'input', label: '输入用量', ...input,
      exact: inputValue == null ? '暂无法统计' : `${formatNumber(inputValue)} tokens` },
    { key: 'output', label: '输出用量', ...output,
      exact: outputValue == null ? '暂无法统计' : `${formatNumber(outputValue)} tokens` },
  ];
}

/** 覆盖提示：一句结论 + 可展开的来源说明，不要求用户读技术长文。 */
export function coverageHeadline(summary: UsageSummary, coverage?: Coverage | null): string {
  if (summary.empty) return coverage?.message || '此范围暂无执行记录。';
  return coverage?.message || `已记录 ${summary.execution_count} 次执行。`;
}

export function coverageDetails(summary: UsageSummary, coverage?: Coverage | null): string[] {
  const details: string[] = [];
  if (coverage?.reasons?.length) details.push(...coverage.reasons);
  if (coverage?.runtimes) {
    for (const [runtime, item] of Object.entries(coverage.runtimes)) {
      if (!item) continue;
      const label = item.label || engineLabel(runtime);
      const status = item.measurement_status === 'available'
        ? '可读取逐请求用量'
        : item.measurement_status === 'snapshot_only'
          ? '仅会话累计 / 上下文占用'
          : '暂无可读取的用量';
      const version = item.engine_version ? `（${item.engine_version}）` : '';
      details.push(`${label}${version}：${status}`);
      if (item.reason) details.push(item.reason);
    }
  }
  if (coverage?.scope_note) details.push(coverage.scope_note);
  if (!summary.empty) {
    details.push('输入的缓存部分已包含在输入里，不重复相加；不同模型的 token 不代表相同成本。');
  }
  return details.filter(Boolean);
}

/**
 * 模型身份：响应确认 > 配置读取 > 未获取；引擎名永远不冒充模型或服务商。
 */
export function modelDisplay(model: ModelView | null | undefined): {
  primary: string; secondary: string; note: string; confirmed: boolean;
} {
  const engine = engineLabel(model?.engine);
  const source = model?.source ?? model?.model_source;
  if (!model) return { primary: '模型未获取', secondary: engine, note: '执行入口', confirmed: false };
  if (source === 'response' && (model.model || model.label)) {
    const provider = model.provider_label || model.provider_id;
    return {
      primary: model.model || model.label || '模型未获取',
      secondary: provider || '服务商未记录',
      note: '响应确认',
      confirmed: true,
    };
  }
  if (model.model || model.label) {
    return {
      primary: `配置模型：${model.model || model.label}`,
      secondary: engine,
      note: '配置读取，未获响应确认',
      confirmed: false,
    };
  }
  return { primary: '模型未获取', secondary: engine, note: '执行入口', confirmed: false };
}

export function taskTitle(task: TaskView): string {
  return task.operation_label || '操作';
}

export function taskSubtitle(task: TaskView): string {
  return task.object_title || '';
}

export function taskUsage(task: TaskView): {
  state: 'complete' | 'partial' | 'unknown' | 'snapshot_only';
  text: string;
  exact: string;
  hint: string;
} {
  const values = task.values || { input_tokens: null, output_tokens: null };
  const status = task.usage_status || 'unknown';
  if (status === 'snapshot_only') {
    return { state: 'snapshot_only', text: '仅会话累计', exact: '仅会话累计',
      hint: '会话累计值不计入任务合计' };
  }
  if (values.input_tokens == null && values.output_tokens == null) {
    return { state: 'unknown', text: '暂无法统计', exact: '暂无法统计', hint: '未获取到 token 用量' };
  }
  const text = `输入 ${compactCount(values.input_tokens)} / 输出 ${compactCount(values.output_tokens)}`;
  const exact = `输入 ${formatNumber(values.input_tokens)} / 输出 ${formatNumber(values.output_tokens)}`;
  if (status === 'complete') {
    return { state: 'complete', text, exact, hint: '' };
  }
  return {
    state: 'partial',
    text: `${text}（部分已知）`,
    exact: `${exact}（部分已知）`,
    hint: task.missing_execution_count
      ? `另有 ${task.missing_execution_count} 次执行未计入`
      : '有执行未完整计入',
  };
}

/** 模型筛选选项：同名模型不合并不同服务商，选项里带上服务商。 */
export function modelOptions(tasks: TaskView[]): { value: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const task of tasks) {
    for (const model of task.models || []) {
      const name = model.model || model.label;
      if (!name) continue;
      if (seen.has(name)) continue;
      const provider = model.provider_label || model.provider_id;
      const source = model.source === 'response' ? '' : '（配置）';
      seen.set(name, provider ? `${name} · ${provider}` : `${name}${source}`);
    }
  }
  return [...seen.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

/** 浏览器本地日历的日边界；不用固定 24h 毫秒推导，跨夏令时也不偏。 */
export function localDayStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function parseLocalDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (!Number.isFinite(date.getTime())) return null;
  if (date.getFullYear() !== Number(match[1]) || date.getMonth() !== Number(match[2]) - 1
    || date.getDate() !== Number(match[3])) return null;
  return date;
}

export function rangeForPeriod(
  period: string, now: Date, customStart?: string, customEnd?: string,
): { start: Date; end: Date } | null {
  if (period === 'custom') {
    const start = parseLocalDate(customStart || '');
    const end = parseLocalDate(customEnd || '');
    if (!start || !end || start > end) return null;
    return { start, end: addDays(end, 1) };
  }
  const days = Number(period);
  if (!Number.isFinite(days) || days < 1) return null;
  const end = addDays(localDayStart(now), 1);
  const start = addDays(localDayStart(now), -(Math.floor(days) - 1));
  return { start, end };
}

export function localDateValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function rangeLabel(range: { start: Date; end: Date } | null): string {
  if (!range) return '日期范围无效';
  // end 是开区间，显示时回到最后一天。
  const last = addDays(range.end, -1);
  return `${localDateValue(range.start)} 至 ${localDateValue(last)}`;
}

export function truncate(text: string, limit = 80): string {
  const value = text || '';
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

export function triggerOf(task: TaskView): string {
  return task.trigger_label || triggerLabel(task.trigger);
}


/**
 * 对话结束摘要里的「模型用量：… · 查看记录」行 → 可点击的任务深链。
 * 新消息带 `#/usage/<task_id>`；旧消息只有裸 `#/usage`，仍然可用。
 */
export function usageLink(activity: string): { href: string; text: string } | null {
  const line = (activity || '').split('\n').find(item => item.startsWith('模型用量：'));
  if (!line) return null;
  const deep = /#\/usage\/[^\s]+/.exec(line);
  const text = line.replace(/\s*·\s*查看记录\s*(?:#\/usage(?:\/\S*)?)?\s*$/, '').trim();
  return { href: deep ? deep[0] : '#/usage', text };
}
