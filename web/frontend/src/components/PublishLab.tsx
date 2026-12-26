import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchContents, fetchSchedule } from '../lib/api';
import type { ContentDocument, ScheduleItem } from '../lib/api';
import {
  addDays, availableMethods, availablePlatforms, buildLabModel, calendarKindLabel, filterQueue,
  formatLabel, isFilterActive, localDateKey, methodLabel, mondayOf, plannedTimeHint, plannedTimeText,
  taskStatusText, timeZoneLabel, weekDates,
} from '../lib/publishLab';
import type { LabEntry, LabFilter, LabModel } from '../lib/publishLab';
import {
  SAMPLE_CONTENT, SAMPLE_SPECS, claimSampleMaterials, confirmSamplePublish, createSampleState,
  finalizeSampleDraft, resetSampleState, sampleDefaultActualDate, sampleIsClaimed,
  samplePublishedCount, sampleVariant,
} from '../lib/publishLabSample';
import type { SampleState } from '../lib/publishLabSample';
import PublishLabDetailDrawer from './PublishLabDetailDrawer';
import Button from './ui/Button';
import Badge from './ui/Badge';
import EmptyState from './ui/EmptyState';
import { IconAlert, IconCalendar, IconExternal, IconPublish, IconRefresh } from './icons';
import styles from './PublishLab.module.css';

const RAW_STATUS: Record<string, string> = {
  draft: '草稿',
  ready: '待发布',
  published: '已发布',
  empty: '未创建',
  unknown: '状态未知',
};

const rawStatusLabel = (status?: string) => (status ? RAW_STATUS[status] || status : '状态未知');

const weekdayOf = (index: number) => `周${'一二三四五六日'[index]}`;

function useRealRecords() {
  const [data, setData] = useState<{ docs: ContentDocument[]; schedule: ScheduleItem[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    Promise.all([fetchContents(), fetchSchedule()])
      .then(([docs, schedule]) => {
        if (!active) return;
        setData({ docs, schedule });
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [version]);

  // 从编辑器/发布中心切回实验页时重新读取真实数据；不轮询、不写入。
  useEffect(() => {
    const onVisible = () => { if (!document.hidden) setVersion((value) => value + 1); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  return { data, loading, error, refresh };
}

function filterText(filter: LabFilter, platforms: { value: string; label: string }[]): string {
  const method = filter.method === 'all' ? '全部方式' : methodLabel(filter.method);
  const platform = filter.platform === 'all'
    ? '全部平台'
    : platforms.find((item) => item.value === filter.platform)?.label || filter.platform;
  return `${method} + ${platform}`;
}

export interface PublishLabProps {
  onContent: (contentId: string, specId?: string) => void;
  onOpenPublishAt: (contentId: string, specId: string) => void;
  onOpenPublishCenter: () => void;
  onOpenCalendar: () => void;
  onOpenContentList: () => void;
  embedded?: boolean;
}

export default function PublishLab({
  onContent, onOpenPublishAt, onOpenPublishCenter, onOpenCalendar, onOpenContentList, embedded = false,
}: PublishLabProps) {
  const real = useRealRecords();
  const [mode, setMode] = useState<'real' | 'sample'>('real');
  const [tab, setTab] = useState<'queue' | 'calendar'>('queue');
  const [filter, setFilter] = useState<LabFilter>({ method: 'all', platform: 'all' });
  const [week, setWeek] = useState(() => mondayOf(new Date()));
  const [showEvents, setShowEvents] = useState(true);
  const [detail, setDetail] = useState<LabEntry | null>(null);
  const [sample, setSample] = useState<SampleState>(() => createSampleState(new Date()));
  const [sampleConfirming, setSampleConfirming] = useState(false);
  const [sampleActualDate, setSampleActualDate] = useState('');
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef<number | null>(null);

  const notify = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 4200);
  }, []);

  useEffect(() => () => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
  }, []);

  const realModel = useMemo<LabModel | null>(() => (
    real.data ? buildLabModel(real.data.docs, real.data.schedule) : null
  ), [real.data]);
  const sampleModel = useMemo(() => buildLabModel(sample.docs, sample.schedule), [sample]);
  const model = mode === 'sample' ? sampleModel : realModel;
  const queue = useMemo(() => model?.queue ?? [], [model]);
  const review = useMemo(() => model?.review ?? [], [model]);
  const methods = useMemo(() => availableMethods(queue), [queue]);
  const platforms = useMemo(() => availablePlatforms(queue), [queue]);
  const filtered = useMemo(() => filterQueue(queue, filter), [queue, filter]);
  const activeFilter = isFilterActive(filter);
  const today = localDateKey(new Date());
  const dates = useMemo(() => weekDates(week), [week]);
  const publishedCount = mode === 'sample' ? samplePublishedCount(sample) : 0;
  const sampleDraftStatus = sampleVariant(sample, SAMPLE_CONTENT.a, SAMPLE_SPECS.a)?.status;
  const sampleDraftLabel = sampleDraftStatus === 'draft' ? '体验从草稿定稿' : '查看已定稿样稿';

  // 数据变化后，把不再存在的筛选项退回「全部」，避免下拉显示一个不存在的平台。
  useEffect(() => {
    setFilter((previous) => {
      const methodValid = previous.method === 'all' || methods.some((item) => item.value === previous.method);
      const platformValid = previous.platform === 'all' || platforms.some((item) => item.value === previous.platform);
      if (methodValid && platformValid) return previous;
      return {
        method: methodValid ? previous.method : 'all',
        platform: platformValid ? previous.platform : 'all',
      };
    });
  }, [methods, platforms]);

  const calendarByDate = useMemo(() => {
    const map = new Map<string, LabEntry[]>();
    for (const date of dates) map.set(date, []);
    for (const entry of model?.calendar ?? []) {
      if (!entry.date || !map.has(entry.date)) continue;
      if (!showEvents && entry.kind === 'event') continue;
      map.get(entry.date)!.push(entry);
    }
    for (const items of map.values()) {
      items.sort((left, right) => (left.time || '99:99').localeCompare(right.time || '99:99'));
    }
    return map;
  }, [model, dates, showEvents]);

  const weekHasEvents = useMemo(
    () => [...calendarByDate.values()].some((items) => items.some((entry) => entry.kind === 'event')),
    [calendarByDate],
  );

  const resetFilter = () => setFilter({ method: 'all', platform: 'all' });

  const openDetail = (entry: LabEntry) => {
    setDetail(entry);
    setSampleConfirming(false);
    setSampleActualDate(sampleDefaultActualDate(sample, entry.planDate || entry.date));
  };

  const closeDetail = useCallback(() => {
    setDetail(null);
    setSampleConfirming(false);
  }, []);

  const enterSample = () => {
    setSample(createSampleState(new Date()));
    setMode('sample');
    setTab('queue');
    setFilter({ method: 'all', platform: 'all' });
    setWeek(mondayOf(new Date()));
    setDetail(null);
    setSampleConfirming(false);
    setNotice('');
  };

  const exitSample = () => {
    setSample(createSampleState(new Date()));
    setMode('real');
    setTab('queue');
    setFilter({ method: 'all', platform: 'all' });
    setWeek(mondayOf(new Date()));
    setDetail(null);
    setSampleConfirming(false);
    notify('已退出演示模式，样稿数据已重置。');
  };

  const resetSample = () => {
    setSample(resetSampleState(new Date()));
    setTab('queue');
    setFilter({ method: 'all', platform: 'all' });
    setWeek(mondayOf(new Date()));
    setDetail(null);
    setSampleConfirming(false);
    notify('样稿已重置为初始状态。');
  };

  const openSampleDraft = () => {
    const target = sampleModel.queue.find((entry) => (
      entry.contentId === SAMPLE_CONTENT.a && entry.specId === SAMPLE_SPECS.a
    )) || sampleModel.calendar.find((entry) => (
      entry.contentId === SAMPLE_CONTENT.a && entry.specId === SAMPLE_SPECS.a
    ));
    if (target) openDetail(target);
    else notify('没有找到样稿草稿，请重置样稿后再试。');
  };

  const finalizeSample = () => {
    if (!detail?.contentId || !detail.specId) return;
    setSample((previous) => finalizeSampleDraft(previous, detail.contentId!, detail.specId!));
    closeDetail();
    setTab('queue');
    setFilter({ method: 'all', platform: 'all' });
    notify('样稿已定稿，加入待发布列表；只影响演示数据。');
  };

  const claimSample = () => {
    if (!detail?.contentId || !detail.specId) return;
    setSample((previous) => claimSampleMaterials(previous, detail.contentId!, detail.specId!));
    notify('已领取演示材料，稿件仍在待发布列表，历史记录数不变。');
  };

  const startSampleConfirm = () => {
    if (!detail) return;
    setSampleActualDate(sampleDefaultActualDate(sample, detail.planDate || detail.date));
    setSampleConfirming(true);
  };

  const cancelSampleConfirm = () => {
    setSampleConfirming(false);
    notify('已取消登记，稿件仍在待发布列表。');
  };

  const confirmSample = () => {
    if (!detail?.contentId || !detail.specId) return;
    const next = confirmSamplePublish(sample, detail.contentId, detail.specId, sampleActualDate);
    const before = samplePublishedCount(sample);
    const after = samplePublishedCount(next);
    setSample(next);
    closeDetail();
    setTab('calendar');
    const actual = /^\d{4}-\d{2}-\d{2}$/.test(sampleActualDate) ? sampleActualDate : sample.dates.saturday;
    setWeek(mondayOf(new Date(`${actual}T12:00:00`)));
    if (after === before) {
      notify('这条已经确认过，没有重复生成发布记录。');
    } else {
      notify(`已模拟确认：计划 ${detail.planDate || '未排期'} · 实际 ${actual}；发布记录 ${after} 条。`);
    }
  };

  const detailFooter = () => {
    if (!detail) return null;
    if (mode === 'sample') {
      const variant = sampleVariant(sample, detail.contentId, detail.specId);
      const claimed = sampleIsClaimed(sample, detail.contentId, detail.specId);
      if (variant?.status === 'draft') {
        return (
          <div className={styles.footerRow}>
            <span className={styles.footerHint}>样稿动作只修改内存数据，退出即重置。</span>
            <span className={styles.spacer} />
            <Button variant="ghost" onClick={closeDetail}>关闭</Button>
            <Button variant="primary" onClick={finalizeSample}>定稿，加入待发布</Button>
          </div>
        );
      }
      if (variant?.status === 'ready' && detail.method === 'auto') {
        return (
          <div className={styles.footerRow}>
            <span className={styles.footerHint}>样稿自动任务只演示展示，不会真的执行。</span>
            <span className={styles.spacer} />
            <Button variant="ghost" onClick={resetSample}>重置样稿</Button>
            <Button onClick={closeDetail}>关闭</Button>
          </div>
        );
      }
      if (variant?.status === 'ready' && detail.method === 'manual') {
        if (sampleConfirming) {
          return (
            <div className={styles.footerRow}>
              <label className={styles.dateField}>
                实际发布日期
                <input
                  type="date"
                  value={sampleActualDate}
                  onChange={(event) => setSampleActualDate(event.target.value)}
                />
              </label>
              <span className={styles.spacer} />
              <Button variant="ghost" onClick={cancelSampleConfirm}>取消登记</Button>
              <Button variant="primary" onClick={confirmSample}>模拟确认已发布</Button>
            </div>
          );
        }
        return (
          <div className={styles.footerRow}>
            <span className={styles.footerHint}>领取材料不会把稿件标成已发布。</span>
            <span className={styles.spacer} />
            <Button variant="ghost" onClick={closeDetail}>关闭</Button>
            {!claimed && <Button onClick={claimSample}>领取演示材料</Button>}
            {detail.officialUrl && (
              <a className={styles.footerLink} href={detail.officialUrl} target="_blank" rel="noopener noreferrer">
                打开官方发布页<IconExternal size={12} />
              </a>
            )}
            {claimed && <Button variant="primary" onClick={startSampleConfirm}>登记人工发布结果</Button>}
          </div>
        );
      }
      if (variant?.status === 'published') {
        return (
          <div className={styles.footerRow}>
            <span className={styles.footerHint}>这条样稿已登记发布，不再出现在待发布列表。</span>
            <span className={styles.spacer} />
            <Button variant="ghost" onClick={closeDetail}>关闭</Button>
            <Button onClick={resetSample}>重新练习</Button>
          </div>
        );
      }
      return (
        <div className={styles.footerRow}>
          <span className={styles.footerHint}>独立历史记录/平台活动只读，没有可办理的动作。</span>
          <span className={styles.spacer} />
          <Button variant="ghost" onClick={resetSample}>重置样稿</Button>
          <Button onClick={closeDetail}>关闭</Button>
        </div>
      );
    }

    return (
      <div className={styles.footerRow}>
        <span className={styles.footerHint}>真实区只读：不会定稿、排期、领取材料或记录发布。</span>
        <span className={styles.spacer} />
        <Button variant="ghost" onClick={closeDetail}>关闭</Button>
        {detail.canOpenContent && detail.contentId && (
          <Button onClick={() => onContent(detail.contentId!, detail.specId)}>打开原稿件</Button>
        )}
        {detail.canOpenPublish && detail.contentId && detail.specId && (
          <Button variant="primary" onClick={() => onOpenPublishAt(detail.contentId!, detail.specId!)}>
            {detail.kind === 'review' || detail.method === 'auto'
              ? '前往原发布中心核对'
              : '前往原发布中心办理'}
          </Button>
        )}
      </div>
    );
  };

  const queueTable = (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <caption className={styles.srOnly}>已定稿待发布的平台稿</caption>
        <thead>
          <tr>
            <th scope="col">标题</th>
            <th scope="col">平台</th>
            <th scope="col">发布方式</th>
            <th scope="col">计划发布时间</th>
            <th scope="col">状态</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          {filtered.map((entry) => {
            const hint = plannedTimeHint(entry);
            return (
              <tr key={entry.id}>
                <td data-label="标题">
                  <button type="button" className={styles.titleButton} onClick={() => openDetail(entry)}>
                    {entry.title}
                  </button>
                  {entry.masterTitle && entry.masterTitle !== entry.title && (
                    <small className={styles.subtle}>母稿：{entry.masterTitle}</small>
                  )}
                </td>
                <td data-label="平台">
                  <span>{entry.platformName}</span>
                  <small className={styles.subtle}>{formatLabel(entry.format)}</small>
                </td>
                <td data-label="发布方式">{entry.methodLabel || methodLabel(entry.method)}</td>
                <td data-label="计划发布时间">
                  <span className={entry.method === 'auto' ? styles.timeStrong : undefined}>
                    {plannedTimeText(entry)}
                  </span>
                  {hint && <small className={styles.subtle}>{hint}</small>}
                </td>
                <td data-label="状态">
                  <Badge tone={entry.tone} dot>{entry.stateLabel}</Badge>
                  {entry.scheduledMessage && (
                    <small className={styles.subtle} title={entry.scheduledMessage}>{entry.scheduledMessage}</small>
                  )}
                </td>
                <td data-label="操作">
                  <Button size="sm" onClick={() => openDetail(entry)}>
                    {entry.method === 'auto' ? '查看定时任务' : entry.method === 'manual' ? '查看发布材料' : '查看详情'}
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const queueView = (
    <>
      <section className={styles.panel} aria-labelledby="plab-queue-title">
        <div className={styles.panelHead}>
          <div>
            <h2 id="plab-queue-title">已定稿的平台稿</h2>
            <p className={styles.panelSub}>只有平台稿状态为「待发布」的版本才入队；草稿、审核未完成和已发布都不在这里。</p>
          </div>
          <span className={styles.count}>显示 {filtered.length} / {queue.length} 条</span>
        </div>

        <div className={styles.toolbar}>
          <label className={styles.field}>
            筛选发布方式
            <select
              value={filter.method}
              onChange={(event) => setFilter((previous) => ({
                ...previous,
                method: event.target.value as LabFilter['method'],
              }))}
            >
              <option value="all">全部方式</option>
              {methods.map((option) => (
                <option key={option.value} value={option.value}>{option.label}（{option.count}）</option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            筛选平台
            <select
              value={filter.platform}
              onChange={(event) => setFilter((previous) => ({ ...previous, platform: event.target.value }))}
            >
              <option value="all">全部平台</option>
              {platforms.map((option) => (
                <option key={option.value} value={option.value}>{option.label}（{option.count}）</option>
              ))}
            </select>
          </label>
          <Button size="sm" variant="ghost" disabled={!activeFilter} onClick={resetFilter}>重置筛选</Button>
          {activeFilter && <span className={styles.filterHint}>当前：{filterText(filter, platforms)}</span>}
        </div>

        {queue.length === 0 ? (
          <EmptyState
            icon={<IconPublish size={24} />}
            title="还没有已定稿的平台稿"
            description="在内容编辑页把某个平台稿标记为待发布（定稿）后，它才会进入这里。草稿、审核未完成和已发布都不会入队。"
            action={(
              <div className={styles.emptyActions}>
                <Button variant="primary" onClick={onOpenContentList}>打开内容</Button>
                {mode === 'sample' && <Button onClick={openSampleDraft}>{sampleDraftLabel}</Button>}
              </div>
            )}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            compact
            icon={<IconAlert size={22} />}
            title="当前筛选没有匹配的已定稿平台稿"
            description={`当前筛选是 ${filterText(filter, platforms)}。`}
            action={<Button variant="primary" onClick={resetFilter}>清除筛选</Button>}
          />
        ) : queueTable}
      </section>

      {review.length > 0 && (
        <section className={styles.reviewPanel} aria-labelledby="plab-review-title">
          <div className={styles.reviewHead}>
            <h2 id="plab-review-title"><IconAlert size={17} /> 需核对的定时任务 · {review.length}</h2>
            <span className={styles.reviewBadge}>不计入待发布</span>
          </div>
          <p className={styles.reviewIntro}>
            这些平台稿的状态和定时任务记录不一致。实验版只读，不会取消、重建或重试任务；请按原始状态到原入口核对。
          </p>
          <ul className={styles.reviewList}>
            {review.map((entry) => (
              <li key={entry.id} className={styles.reviewItem}>
                <div className={styles.reviewMain}>
                  <button type="button" className={styles.titleButton} onClick={() => openDetail(entry)}>
                    {entry.title}
                  </button>
                  <span className={styles.reviewMeta}>
                    {entry.platformName} · 原始状态 {rawStatusLabel(entry.rawStatus)} · 任务 {taskStatusText(entry)}
                    {' · '}
                    {entry.date || '时间未知'}{entry.time ? ` ${entry.time}` : ''}
                  </span>
                  <p>{entry.reviewReason}</p>
                </div>
                <div className={styles.reviewActions}>
                  <Button size="sm" onClick={() => openDetail(entry)}>查看详情</Button>
                  {entry.contentId && entry.specId && (
                    <Button size="sm" onClick={() => onOpenPublishAt(entry.contentId!, entry.specId!)}>
                      原发布中心核对
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );

  const calendarView = (
    <section className={styles.panel} aria-labelledby="plab-calendar-title">
      <div className={styles.panelHead}>
        <div>
          <h2 id="plab-calendar-title"><IconCalendar size={18} /> 发布日历</h2>
          <p className={styles.panelSub}>
            {week} 至 {addDays(week, 6)} · 时间按 {timeZoneLabel()} 展示
          </p>
        </div>
        <div className={styles.weekNav}>
          <Button size="sm" onClick={() => setWeek(addDays(week, -7))}>上一周</Button>
          <Button size="sm" onClick={() => setWeek(mondayOf(new Date()))}>本周</Button>
          <Button size="sm" onClick={() => setWeek(addDays(week, 7))}>下一周</Button>
          <label className={styles.field}>
            跳到日期
            <input
              type="date"
              value={week}
              onChange={(event) => {
                const value = event.target.value;
                if (!value) return;
                const parsed = new Date(`${value}T12:00:00`);
                if (!Number.isNaN(parsed.getTime())) setWeek(mondayOf(parsed));
              }}
            />
          </label>
          <label className={styles.check}>
            <input type="checkbox" checked={showEvents} onChange={(event) => setShowEvents(event.target.checked)} />
            显示平台活动
          </label>
        </div>
      </div>

      <div className={styles.weekGrid}>
        {dates.map((date, index) => {
          const items = calendarByDate.get(date) ?? [];
          return (
            <div key={date} className={`${styles.day} ${date === today ? styles.today : ''}`} aria-current={date === today ? 'date' : undefined}>
              <h3>{weekdayOf(index)} <small>{date.slice(5)}</small></h3>
              {items.length === 0
                ? <small className={styles.dayEmpty}>无安排</small>
                : items.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className={`${styles.calendarItem} ${styles[`kind_${entry.kind}`] || ''}`}
                    onClick={() => openDetail(entry)}
                  >
                    <small>{calendarKindLabel(entry)}</small>
                    <strong>{entry.title}</strong>
                    <span>{entry.platformName}</span>
                  </button>
                ))}
            </div>
          );
        })}
      </div>
      <p className={styles.calendarNote}>
        创作中的计划显示「创作中 · 暂定」，不会因此进入待发布；手动计划和真实定时任务用不同文字。
        {!showEvents && weekHasEvents ? ' 平台活动当前已隐藏。' : ''}
      </p>
    </section>
  );

    return (
    <div className="page-scroll page-canvas">
      <header className="page-head">
        <div>
          <h1 className="page-title"><IconPublish size={21} /> {embedded ? '发布中心 · 工作台视图' : '发布工作台（实验版）'}</h1>
          <p className="page-subtitle">
            <Badge tone={mode === 'sample' ? 'draft' : 'neutral'} dot>
              {mode === 'sample' ? '演示数据 · 可操作' : '真实记录 · 只读'}
            </Badge>
            <span className={styles.subtitleText}>
              {mode === 'sample'
                ? ' 用内存样稿练习定稿、筛选、时间列和人工发布登记；退出即重置。'
                : ' 只查看已定稿平台稿、发布时间和每周安排，不会定稿、排期或发布。'}
            </span>
          </p>
        </div>
        <div className="page-head-actions">
          {mode === 'sample' && (
            <Button onClick={openSampleDraft}>{sampleDraftLabel}</Button>
          )}
          <Button variant="secondary" onClick={mode === 'sample' ? exitSample : enterSample}>
            {mode === 'sample' ? '返回真实记录（只读）' : '用样稿试一遍'}
          </Button>
        </div>
      </header>

      <nav className={styles.tabs} aria-label="发布工作台视图">
        <button type="button" aria-pressed={tab === 'queue'} onClick={() => setTab('queue')}>
          待发布 <span className={styles.tabCount}>{queue.length}</span>
        </button>
        <button type="button" aria-pressed={tab === 'calendar'} onClick={() => setTab('calendar')}>发布日历</button>
        <span className={styles.spacer} />
        {mode === 'real' && (
          <Button size="sm" variant="ghost" icon={<IconRefresh size={14} />} onClick={real.refresh} disabled={real.loading}>
            刷新
          </Button>
        )}
        {mode === 'sample' && <Button size="sm" variant="ghost" onClick={resetSample}>重置样稿</Button>}
        <Button size="sm" variant="ghost" onClick={onOpenPublishCenter}>{embedded ? '返回发布队列' : '打开原发布中心'}</Button>
        <Button size="sm" variant="ghost" onClick={onOpenCalendar}>打开内容日历</Button>
      </nav>

      {notice && <p className={styles.notice} role="status">{notice}</p>}

      {mode === 'sample' && (
        <div className={styles.sampleBar} role="note">
          <strong>演示模式</strong>
          <span>样稿只保存在内存里：可以定稿、领材料、模拟确认；刷新页面或退出后重置。发布记录 {publishedCount} 条。</span>
          <span className={styles.spacer} />
          <Button size="sm" variant="ghost" onClick={resetSample}>重新开始</Button>
        </div>
      )}

      {mode === 'real' && real.error && real.data && (
        <div className={styles.errorBar} role="alert">
          刷新失败，下面仍是上次读取的结果：{real.error}
          <Button size="sm" variant="ghost" onClick={real.refresh}>重试</Button>
        </div>
      )}

      {mode === 'real' && real.error && !real.data && (
        <section className={styles.panel} role="alert">
          <h2>读取失败</h2>
          <p className={styles.panelSub}>没有把加载失败当成空队列。请检查服务是否正常，再重试。</p>
          <p className={styles.errorText}>{real.error}</p>
          <Button variant="primary" onClick={real.refresh}>重试</Button>
        </section>
      )}

      {mode === 'real' && real.loading && !real.data && (
        <section className={styles.panel} aria-busy="true">
          <h2>正在读取发布记录…</h2>
          <p className={styles.panelSub}>读取内容库和排期；不会发起任何写请求。</p>
        </section>
      )}

      {mode === 'sample' && <>{tab === 'queue' ? queueView : calendarView}</>}
      {mode === 'real' && real.data && <>{tab === 'queue' ? queueView : calendarView}</>}

      {detail && (
        <PublishLabDetailDrawer
          entry={detail}
          onClose={closeDetail}
          footer={detailFooter()}
          notice={mode === 'sample' && sampleConfirming ? (
            <p className={styles.confirmHint}>登记结果只写入样稿内存；取消登记不会改变待发布列表。</p>
          ) : undefined}
        />
      )}
    </div>
  );
}
