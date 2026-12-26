import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styles from './UsagePage.module.css';
import UsageTaskDetail from './UsageTaskDetail';
import { fetchTasks } from '../lib/usageApi';
import type { TaskListResponse, UsageFilters, UsageTask } from '../lib/usageApi';
import {
  compactCount, coverageDetails, coverageHeadline, executionStatusLabel, formatDateTime,
  formatNumber, localDateValue, modelDisplay, modelOptions, rangeForPeriod, rangeLabel, summaryCards,
  taskSubtitle, taskTitle, taskUsage, triggerOf, truncate, usageStatusLabel,
} from '../lib/usagePresentation';

const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((token) => String(token).split(/\s+/)).filter(Boolean)
    .map((token) => (styles as Record<string, string>)[token] ?? token).join(' ');

const PAGE_SIZE = 50;

type Props = {
  /** 深链里的 task_id（`#/usage/<task_id>`）；由 App 从地址栏解析。 */
  taskId?: string | null;
  /** 打开/关闭任务时同步地址栏。 */
  onTaskChange?: (taskId: string | null) => void;
};

const EMPTY_FILTERS: UsageFilters = {};

export default function UsagePage({ taskId = null, onTaskChange }: Props) {
  const [period, setPeriod] = useState('7');
  const [customStart, setCustomStart] = useState(localDateValue(new Date()));
  const [customEnd, setCustomEnd] = useState(localDateValue(new Date()));
  const [filters, setFilters] = useState<UsageFilters>(EMPTY_FILTERS);
  const [queryInput, setQueryInput] = useState('');
  const [data, setData] = useState<TaskListResponse | null>(null);
  const [tasks, setTasks] = useState<UsageTask[]>([]);
  const [cursor, setCursor] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string | null>(taskId);
  const sequence = useRef(0);

  const range = useMemo(
    () => rangeForPeriod(period, new Date(), customStart, customEnd),
    [period, customStart, customEnd],
  );
  const isoRange = useMemo(
    () => (range ? { start: range.start.toISOString(), end: range.end.toISOString() } : null),
    [range],
  );

  // 搜索框输入防抖，避免每敲一个字都打一次接口。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters(current => (current.query === queryInput ? current : { ...current, query: queryInput }));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  useEffect(() => {
    if (!isoRange) {
      setError('请选择有效的日期范围');
      setLoading(false);
      setData(null);
      setTasks([]);
      return;
    }
    const controller = new AbortController();
    const mySequence = ++sequence.current;
    setLoading(true);
    setError('');
    fetchTasks(isoRange, filters, PAGE_SIZE, '', controller.signal)
      .then(body => {
        // 旧请求（或已中止的请求）不能覆盖新筛选结果。
        if (controller.signal.aborted || mySequence !== sequence.current) return;
        setData(body);
        setTasks(body.tasks);
        setCursor(body.next_cursor || '');
        const options = modelOptions(body.tasks);
        setFilters(current => (current.model && !options.some(option => option.value === current.model)
          ? { ...current, model: '' } : current));
      })
      .catch((reason: Error) => {
        if (controller.signal.aborted || mySequence !== sequence.current) return;
        setError(reason.message || '用量记录加载失败');
        setData(null);
        setTasks([]);
      })
      .finally(() => {
        if (!controller.signal.aborted && mySequence === sequence.current) setLoading(false);
      });
    return () => controller.abort();
  }, [isoRange, filters, revision]);

  useEffect(() => {
    setSelected(taskId);
  }, [taskId]);

  const openTask = useCallback((id: string | null) => {
    setSelected(id);
    onTaskChange?.(id);
  }, [onTaskChange]);

  const loadMore = useCallback(async () => {
    if (!isoRange || !cursor || loadingMore) return;
    const controller = new AbortController();
    const mySequence = sequence.current;
    setLoadingMore(true);
    try {
      const body = await fetchTasks(isoRange, filters, PAGE_SIZE, cursor, controller.signal);
      if (mySequence !== sequence.current) return;
      setTasks(current => [...current, ...body.tasks]);
      setCursor(body.next_cursor || '');
    } catch (reason) {
      if (mySequence === sequence.current) {
        setError((reason as Error).message || '加载更多失败，请重试');
      }
    } finally {
      setLoadingMore(false);
    }
  }, [isoRange, filters, cursor, loadingMore]);

  const summary = data?.summary;
  const coverage = data?.coverage;
  const hasActiveFilters = Boolean(filters.query || filters.model || filters.operation
    || filters.execution_status || filters.usage_status || filters.trigger);
  const models = useMemo(() => {
    const options = modelOptions(tasks);
    if (filters.model && !options.some(option => option.value === filters.model)) {
      options.unshift({ value: filters.model, label: filters.model });
    }
    return options;
  }, [tasks, filters.model]);
  const meta = data?.meta;
  const modelRows = useMemo(() => {
    const buckets = new Map<string, {
      label: string; provider: string; note: string; executions: number;
      input: number | null; output: number | null;
    }>();
    for (const task of tasks) {
      for (const model of task.models || []) {
        const display = modelDisplay({ ...model, engine: task.runtime });
        const key = `${model.provider_id || ''}::${model.model || ''}::${model.source || ''}`;
        const current = buckets.get(key) || {
          label: display.primary, provider: display.secondary, note: display.note,
          executions: 0, input: null, output: null,
        };
        current.executions += model.execution_count || 0;
        if (model.input_tokens != null) current.input = (current.input || 0) + model.input_tokens;
        if (model.output_tokens != null) current.output = (current.output || 0) + model.output_tokens;
        buckets.set(key, current);
      }
    }
    return [...buckets.values()].filter(row =>
      !(row.label === '模型未获取' && row.input == null && row.output == null));
  }, [tasks]);
  const showModelSummary = modelRows.some(row => row.label !== '模型未获取' || row.input != null);
  const cards = summary ? summaryCards(summary) : [];

  const clearFilters = () => {
    setFilters(EMPTY_FILTERS);
    setQueryInput('');
  };

  return (
    <div className={cx('page-scroll page-canvas usage-page')}>
      <header className={cx('page-head')}>
        <div>
          <h1 className={cx('page-title')}>模型用量</h1>
          <p className={cx('page-subtitle')}>查看每次任务使用的模型，以及已确认的用量</p>
        </div>
        <div className={cx('page-head-actions')}>
          <button type="button" className={cx('btn btn-sm')} onClick={() => setRevision(value => value + 1)}>
            刷新记录
          </button>
        </div>
      </header>

      {data?.demo && (
        <p className={styles.demo} role="note">
          演示数据：临时账本，仅用于验收页面状态，不是真实用量，也不会写入真实账本。
        </p>
      )}

      <div className={styles.filters}>
        <label>时间范围
          <select value={period} onChange={event => setPeriod(event.target.value)}>
            <option value="1">今天</option>
            <option value="7">最近七天</option>
            <option value="30">最近三十天</option>
            <option value="custom">自定义</option>
          </select>
        </label>
        {period === 'custom' && (
          <>
            <label>开始日期
              <input type="date" value={customStart} max={customEnd}
                     onChange={event => setCustomStart(event.target.value)} />
            </label>
            <label>结束日期
              <input type="date" value={customEnd} min={customStart}
                     onChange={event => setCustomEnd(event.target.value)} />
            </label>
          </>
        )}
        <label>任务搜索
          <input type="search" value={queryInput} placeholder="搜索已存任务标题"
                 onChange={event => setQueryInput(event.target.value)} />
        </label>
        <label>模型
          <select value={filters.model || ''}
                  onChange={event => setFilters(current => ({ ...current, model: event.target.value }))}>
            <option value="">全部模型</option>
            {models.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label>业务环节
          <select value={filters.operation || ''}
                  onChange={event => setFilters(current => ({ ...current, operation: event.target.value }))}>
            <option value="">全部环节</option>
            {(meta?.operations || []).map(option =>
              <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label>执行结果
          <select value={filters.execution_status || ''}
                  onChange={event => setFilters(current => ({ ...current, execution_status: event.target.value }))}>
            <option value="">全部结果</option>
            {(meta?.execution_statuses || []).map(option =>
              <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label>用量状态
          <select value={filters.usage_status || ''}
                  onChange={event => setFilters(current => ({ ...current, usage_status: event.target.value }))}>
            <option value="">全部状态</option>
            {(meta?.usage_statuses || []).map(option =>
              <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label>触发来源
          <select value={filters.trigger || ''}
                  onChange={event => setFilters(current => ({ ...current, trigger: event.target.value }))}>
            <option value="">全部来源</option>
            {(meta?.triggers || []).map(option =>
              <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      </div>

      {range && (
        <p className={styles.rangeNote}>
          当前范围：{rangeLabel(range)}
          {hasActiveFilters && (
            <button type="button" className={styles.clearFilters} onClick={clearFilters}>清除筛选</button>
          )}
        </p>
      )}

      {loading ? (
        <p className={styles.state} role="status">正在读取用量记录…</p>
      ) : error ? (
        <div className={styles.error} role="alert">
          <span>{error}</span>
          <button type="button" className={cx('btn btn-sm')} onClick={() => setRevision(value => value + 1)}>重试</button>
        </div>
      ) : !summary || summary.empty ? (
        <div className={styles.empty}>
          <p>{hasActiveFilters ? '当前筛选条件下没有匹配的执行记录。' : '此范围暂无执行记录。'}</p>
          <p>{hasActiveFilters
            ? '可以清除筛选，或换一个时间范围。'
            : '没有执行记录与“有执行但没有用量”是两件事；接入后的新任务会显示在这里。'}</p>
          {hasActiveFilters && <button type="button" className={cx('btn btn-sm')} onClick={clearFilters}>清除筛选</button>}
        </div>
      ) : (
        <>
          <div className={styles.metrics} role="list">
            {cards.map(card => (
              <div key={card.key} role="listitem" className={styles[`metric_${card.state}`] || ''}>
                <span>{card.label}</span>
                <strong title={card.exact !== card.value ? card.exact : undefined}>{card.value}</strong>
                <small>{card.hint}</small>
              </div>
            ))}
          </div>

          <div className={styles.coverage}>
            <p>{coverageHeadline(summary, coverage)}</p>
            <details>
              <summary>查看统计范围</summary>
              <ul>
                {coverageDetails(summary, coverage).map((line, index) => <li key={index}>{line}</li>)}
              </ul>
            </details>
          </div>

          <h2 className={styles.sectionTitle}>任务明细</h2>
          <p className={styles.tableHint}>默认按任务分组，重试归在原任务下；点击任务查看每次执行与请求。</p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">任务与对象</th>
                  <th scope="col">触发来源</th>
                  <th scope="col">模型</th>
                  <th scope="col">输入 / 输出用量</th>
                  <th scope="col">执行结果</th>
                  <th scope="col">用量状态</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map(task => {
                  const usage = taskUsage(task);
                  const model = modelDisplay({ ...(task.models?.[0] || {}), engine: task.runtime });
                  return (
                    <tr key={task.task_id}>
                      <td>
                        <button type="button" className={styles.task}
                                onClick={() => openTask(task.task_id)}>
                          {taskTitle(task)}
                        </button>
                        <small title={taskSubtitle(task) || undefined}>
                          {task.object_title ? truncate(task.object_title) : '未记录业务对象'}
                        </small>
                        <small>
                          {formatDateTime(task.latest_started_at)}
                          {task.execution_count > 1 ? ` · ${task.execution_count} 次执行` : ''}
                        </small>
                      </td>
                      <td>{triggerOf(task)}</td>
                      <td>
                        {model.primary}
                        <small>{model.secondary} · {model.note}</small>
                      </td>
                      <td title={usage.exact !== usage.text ? usage.exact : undefined}>
                        {usage.text}
                        {usage.hint && <small>{usage.hint}</small>}
                      </td>
                      <td>
                        {task.execution_status_label || executionStatusLabel(task.execution_status)}
                        {task.failed_count && task.execution_status !== 'failed'
                          ? <small>含 {task.failed_count} 次失败执行</small> : null}
                      </td>
                      <td>
                        <span className={`${styles.tag} ${styles[`tag_${usage.state}`] || ''}`}>
                          {usageStatusLabel(task.usage_status)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className={styles.pager}>
            <span>已显示 {tasks.length} 个任务，共匹配 {data?.matched_task_count ?? tasks.length} 个</span>
            {cursor && (
              <button type="button" className={cx('btn btn-sm')} onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? '正在加载…' : '加载更多'}
              </button>
            )}
          </div>

          {showModelSummary && (
            <details className={styles.modelSummary}>
              <summary>按模型汇总（{modelRows.length}）</summary>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr><th scope="col">模型</th><th scope="col">服务商</th><th scope="col">执行</th><th scope="col">已确认输入 / 输出</th><th scope="col">来源</th></tr>
                  </thead>
                  <tbody>
                    {modelRows.map((row, index) => (
                      <tr key={`${row.label}-${index}`}>
                        <td>{row.label}</td>
                        <td>{row.provider}</td>
                        <td>{row.executions} 次</td>
                        <td title={row.input == null && row.output == null
                          ? undefined
                          : `${formatNumber(row.input)} / ${formatNumber(row.output)}`}>
                          {row.input == null && row.output == null
                            ? '暂无法统计'
                            : `${compactCount(row.input)} / ${compactCount(row.output)}`}
                        </td>
                        <td>{row.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className={styles.tableHint}>
                同名模型在不同服务商下分开汇总；这里只统计已确认的用量，未知不计入。
              </p>
            </details>
          )}
        </>
      )}

      <UsageTaskDetail taskId={selected} onClose={() => openTask(null)} onNavigateTask={openTask} />
    </div>
  );
}
