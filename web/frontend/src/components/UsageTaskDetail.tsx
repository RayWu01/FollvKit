import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './UsageTaskDetail.module.css';
import { fetchTaskDetail } from '../lib/usageApi';
import type { Measurement, TaskDetailResponse, UsageExecution } from '../lib/usageApi';
import {
  compactCount, contextStatusLabel, engineLabel, executionStatusLabel, formatDateTime,
  formatDuration, formatNumber, modelDisplay, triggerLabel, usageStatusLabel,
} from '../lib/usagePresentation';

type Props = {
  taskId: string | null;
  onClose: () => void;
  onNavigateTask: (taskId: string) => void;
};

const GRANULARITY: Record<string, string> = {
  request: '单次请求',
  execution: '执行汇总',
  session_snapshot: '会话快照',
};

const SOURCE_LABEL: Record<string, string> = {
  provider_response: '服务商响应',
  runtime_event: '运行时事件',
  local_transcript: '本地会话记录',
  legacy: '旧记录',
};

function tokensText(item: Measurement): string {
  const input = item.input_tokens == null ? '暂无法统计' : compactCount(item.input_tokens);
  const output = item.output_tokens == null ? '暂无法统计' : compactCount(item.output_tokens);
  return `输入 ${input} / 输出 ${output}`;
}

function exactTokensText(item: Measurement): string {
  const input = item.input_tokens == null ? '暂无法统计' : formatNumber(item.input_tokens);
  const output = item.output_tokens == null ? '暂无法统计' : formatNumber(item.output_tokens);
  return `输入 ${input} / 输出 ${output}`;
}

function RequestRows({ execution }: { execution: UsageExecution }) {
  const measurements = execution.usage.measurements.filter(item => item.scope === 'request');
  if (!measurements.length) {
    return (
      <p className={styles.muted}>
        {execution.capability?.measurement === 'request'
          ? '这次执行没有可读的请求明细；可能是会话记录尚未落盘或已不存在。'
          : '内部调用明细当前不可获取。'}
      </p>
    );
  }
  return (
    <ol className={styles.requests}>
      {measurements.map(item => (
        <li key={item.measurement_id}>
          <div className={styles.requestHead}>
            <strong>{item.label || '请求'}</strong>
            <span className={`${styles.tag} ${styles[`tag_${item.usage_status}`] || ''}`}>
              {usageStatusLabel(item.usage_status)}
            </span>
          </div>
          <div className={styles.requestTokens} title={exactTokensText(item)}>{tokensText(item)}</div>
          <div className={styles.requestMeta}>
            {item.cached_input_tokens != null && (
              <span title={formatNumber(item.cached_input_tokens)}>
                缓存输入 {compactCount(item.cached_input_tokens)}（已含在输入内）
              </span>
            )}
            {item.reasoning_tokens != null && (
              <span title={formatNumber(item.reasoning_tokens)}>
                推理 {compactCount(item.reasoning_tokens)}（已含在输出内）
              </span>
            )}
            <span>{GRANULARITY[item.scope] || item.scope}</span>
            <span>来源：{SOURCE_LABEL[item.source] || item.source}{item.source_version ? ` ${item.source_version}` : ''}</span>
            {item.observed_at && <span>{formatDateTime(item.observed_at)}</span>}
          </div>
          {item.missing_reason && <div className={styles.reason}>缺口原因：{item.missing_reason}</div>}
          {item.upstream_request_id && <div className={styles.mono}>请求标识 {item.upstream_request_id}</div>}
        </li>
      ))}
    </ol>
  );
}

function ExecutionBlock({ execution, index }: {
  execution: UsageExecution; index: number;
}) {
  const model = modelDisplay({
    model: execution.resolved_model || execution.requested_model,
    source: execution.model_source,
    provider_label: execution.provider_label,
    provider_id: execution.provider_id,
    engine: execution.runtime,
  });
  const usage = execution.usage;
  return (
    <section className={styles.execution}>
      <div className={styles.executionHead}>
        <h3>第 {index + 1} 次执行</h3>
        <span className={`${styles.tag} ${styles[`exec_${execution.execution_status}`] || ''}`}>
          {executionStatusLabel(execution.execution_status)}
        </span>
        {execution.retry_of && <span className={styles.tag}>重试自上一次执行</span>}
      </div>
      <dl className={styles.keyvalues}>
        <div><dt>模型</dt><dd>
          {model.primary}
          <small>{model.secondary} · {model.note}</small>
        </dd></div>
        <div><dt>执行入口</dt><dd>{engineLabel(execution.runtime)}<small>引擎不是模型或服务商</small></dd></div>
        <div><dt>耗时</dt><dd>{formatDuration(execution.duration_ms)}</dd></div>
        <div><dt>用量状态</dt><dd>
          {usageStatusLabel(usage.status)}
          {usage.status === 'partial' && (
            <small>已确认部分；{usage.missing_request_count} 次请求未计入</small>
          )}
          {usage.status === 'unknown' && usage.missing_reason && <small>{usage.missing_reason}</small>}
        </dd></div>
        <div><dt>统计口径</dt><dd>
          {usage.basis === 'requests' ? `${usage.request_count} 次请求，逐次汇总`
            : usage.basis === 'execution' ? '执行级权威汇总'
              : usage.snapshot_count ? '仅会话快照' : '没有可计量的记录'}
        </dd></div>
      </dl>
      <RequestRows execution={execution} />
      {execution.context_refs?.length > 0 && (
        <>
          <h4 className={styles.blockTitle}>上下文来源</h4>
          <ul className={styles.contexts}>
            {execution.context_refs.map((ref, i) => (
              <li key={`${ref.source}-${i}`}>
                <strong>{ref.source}</strong>
                <span>{ref.detail || '未记录细节'}</span>
                <span className={styles.tag}>{contextStatusLabel(ref.status)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export default function UsageTaskDetail({ taskId, onClose, onNavigateTask }: Props) {
  const [data, setData] = useState<TaskDetailResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const previousFocus = useRef<Element | null>(null);

  useEffect(() => {
    if (!taskId) return;
    previousFocus.current = document.activeElement;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setData(null);
    fetchTaskDetail(taskId, controller.signal)
      .then(body => { if (!controller.signal.aborted) setData(body); })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setError(error.message || '任务详情加载失败');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [taskId]);

  useEffect(() => {
    if (!taskId) return;
    const focus = window.setTimeout(() => closeRef.current?.focus(), 0);
    return () => window.clearTimeout(focus);
  }, [taskId, data]);

  useEffect(() => {
    if (!taskId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [taskId, onClose]);

  // 关闭时把焦点还给打开它的按钮；组件本身常驻（taskId 变 null），所以不能靠卸载。
  useEffect(() => {
    if (taskId || !previousFocus.current) return;
    const element = previousFocus.current;
    previousFocus.current = null;
    if (element instanceof HTMLElement && document.contains(element)) element.focus();
  }, [taskId]);

  const close = useCallback(() => onClose(), [onClose]);

  if (!taskId) return null;
  const task = data?.task;
  // Portal: the page canvas constrains every direct child to 1360px, which made
  // the drawer stop short of the right edge on wide screens.
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className={styles.overlay} onMouseDown={event => {
      if (event.target === event.currentTarget) close();
    }}>
      <aside className={styles.panel} role="dialog" aria-modal="true"
             aria-labelledby="usage-detail-title">
        <header className={styles.header}>
          <div>
            <h2 id="usage-detail-title">{task ? task.operation_label : '任务详情'}</h2>
            <p>{task?.object_title || '未记录业务对象'}</p>
          </div>
          <button ref={closeRef} type="button" onClick={close} aria-label="关闭任务详情">关闭</button>
        </header>
        <div className={styles.body}>
          {loading && <p role="status">正在读取任务详情…</p>}
          {error && (
            <div className={styles.error} role="alert">
              {error}
              <button type="button" onClick={close}>返回列表</button>
            </div>
          )}
          {data && task && (
            <>
              <dl className={styles.keyvalues}>
                <div><dt>动作</dt><dd>{task.operation_label}</dd></div>
                <div><dt>对象</dt><dd>{task.object_title || '未记录业务对象'}</dd></div>
                <div><dt>触发来源</dt><dd>{task.trigger_label || triggerLabel(task.trigger)}</dd></div>
                <div><dt>时间</dt><dd>{formatDateTime(task.first_started_at)}<small>最近一次 {formatDateTime(task.latest_started_at)}</small></dd></div>
                <div><dt>执行结果</dt><dd>{executionStatusLabel(task.execution_status)}</dd></div>
                <div><dt>用量状态</dt><dd>{usageStatusLabel(task.usage_status)}</dd></div>
                <div><dt>执行次数</dt><dd>{task.execution_count} 次{task.retry_count ? `，其中 ${task.retry_count} 次重试` : ''}</dd></div>
                <div><dt>原任务</dt><dd>
                  {data.original_task
                    ? (data.original_task.available
                      ? <button type="button" className={styles.link}
                                onClick={() => onNavigateTask(data.original_task!.task_id)}>
                          打开原任务
                        </button>
                      : '原任务已删除或不可访问')
                    : '无原任务记录'}
                </dd></div>
              </dl>

              <h3 className={styles.blockTitle}>执行与请求</h3>
              {data.executions.map((execution, index) => (
                <ExecutionBlock key={execution.execution_id} execution={execution} index={index} />
              ))}

              {data.snapshots.length > 0 && (
                <section className={styles.snapshots}>
                  <h3 className={styles.blockTitle}>会话累计快照</h3>
                  <p>包含此前轮次及可能的外部执行，不计入本任务。多个快照不能相加。</p>
                  <ul>
                    {data.snapshots.map(item => (
                      <li key={item.measurement_id}>
                        {item.label || '会话累计'}：输入 {compactCount(item.input_tokens)} /
                        输出 {compactCount(item.output_tokens)}
                        {item.provider_metrics?.context_used != null && (
                          <span> · 上下文占用 {compactCount(Number(item.provider_metrics.context_used))} /
                            {compactCount(Number(item.provider_metrics.context_size))}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section className={styles.capability}>
                <h3 className={styles.blockTitle}>采集能力与限制</h3>
                <ul>
                  {data.executions[0]?.capability?.limits?.map(limit => <li key={limit}>{limit}</li>)}
                  {data.executions[0]?.capability?.reason && <li>{data.executions[0].capability.reason}</li>}
                  <li>来源不等于实际发送成功：业务提供与确认发送分开标注。</li>
                  <li>这里不保存提示词、资料正文或任意工具命令。</li>
                </ul>
              </section>
            </>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
