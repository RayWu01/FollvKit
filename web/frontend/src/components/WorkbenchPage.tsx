import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Badge from './ui/Badge';
import Button from './ui/Button';
import Skeleton from './ui/Skeleton';
import { IconAlert, IconDashboard, IconExternal, IconRefresh } from './icons';
import {
  buildWorkbench,
  monthDayLabel,
  SOURCE_LABEL,
  STAGE_LABEL,
} from '../lib/workbench/model';
import type {
  DayGroup,
  Stage,
  WorkAction,
  WorkItem,
} from '../lib/workbench/model';
import { FIXTURE_LABEL } from '../lib/workbench/fixtures';
import { useWorkbenchData } from '../lib/workbench/sources';
import DiscoverTip from './DiscoverTip';
import styles from './Workbench.module.css';

interface WorkbenchPageProps {
  onOpenContent: (contentId: string, specId: string) => void;
  onOpenPublishAt: (contentId: string, specId: string) => void;
  onOpenPublishCenter: () => void;
  onOpenIdeas: () => void;
  onOpenTrends: () => void;
  onOpenWatchlist: () => void;
  onOpenCalendar: (date?: string) => void;
}

const SCROLL_KEY = 'follvkit_workbench_scroll';

function clockLabel(ms: number | null): string {
  if (!ms) return '';
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function fixtureExitHref(): string {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('workbench');
    url.hash = '#/dashboard';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '#/dashboard';
  }
}

export default function WorkbenchPage({
  onOpenContent, onOpenPublishAt, onOpenPublishCenter, onOpenIdeas, onOpenTrends, onOpenWatchlist, onOpenCalendar,
}: WorkbenchPageProps) {
  const { data, refreshing, refresh, retry, fixture } = useWorkbenchData();
  const view = useMemo(() => buildWorkbench(data), [data]);
  const [expandedStages, setExpandedStages] = useState<Set<Stage>>(new Set());
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Partial<Record<Stage, HTMLLIElement | null>>>({});
  const restoredScroll = useRef(false);

  // 从其他页面返回时恢复首页滚动位置；只在首次渲染完成时恢复一次。
  useEffect(() => {
    if (restoredScroll.current) return;
    if (data.ideas.availability === 'loading' && data.contents.availability === 'loading') return;
    const node = scrollRef.current;
    if (!node) return;
    let saved = 0;
    try { saved = Number(sessionStorage.getItem(SCROLL_KEY) || '0'); } catch { /* ignore */ }
    requestAnimationFrame(() => {
      if (Number.isFinite(saved) && saved > 0) node.scrollTop = saved;
      restoredScroll.current = true;
    });
  }, [data.contents.availability, data.ideas.availability]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const onScroll = () => {
      // 恢复前浏览器会先触发一次 scrollTop=0：不能用它覆盖上次位置。
      if (!restoredScroll.current) return;
      // 切页时浏览器可能先把旧页面滚回 0；0 不覆盖上次的非零位置，
      // 否则返回首页总是回到顶部。
      if (node.scrollTop <= 0) return;
      try { sessionStorage.setItem(SCROLL_KEY, String(node.scrollTop)); } catch { /* ignore */ }
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

  const toggleDay = (date: string) => {
    setExpandedDays((previous) => {
      const next = new Set(previous);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  };

  const toggleGroup = (id: string) => {
    setExpandedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const expandReview = useCallback(() => {
    setExpandedStages((previous) => {
      if (previous.has('review')) return new Set<Stage>();
      const next = new Set(previous);
      next.add('review');
      return next;
    });
    window.setTimeout(() => {
      rowRefs.current.review?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 30);
  }, []);

  const runAction = useCallback((action: WorkAction) => {
    switch (action.kind) {
      case 'open-content':
        if (action.contentId && action.specId) onOpenContent(action.contentId, action.specId);
        break;
      case 'open-publish':
        if (action.contentId && action.specId) onOpenPublishAt(action.contentId, action.specId);
        else onOpenPublishCenter();
        break;
      case 'open-ideas':
        onOpenIdeas();
        break;
      case 'open-trends':
        onOpenTrends();
        break;
      case 'open-calendar':
        onOpenCalendar(action.date);
        break;
      case 'expand-review':
        expandReview();
        break;
      case 'retry':
        retry(action.source);
        break;
      default:
        break;
    }
  }, [expandReview, onOpenCalendar, onOpenContent, onOpenIdeas, onOpenPublishAt, onOpenPublishCenter, onOpenTrends, retry]);

  const initialLoading = data.ideas.availability === 'loading' && data.contents.availability === 'loading'
    && data.schedule.availability === 'loading';
  const asOfText = view.asOf ? `更新于 ${clockLabel(view.asOf)}` : '';
  const scopeText = view.failedSources.length
    ? `未核实：${view.failedSources.map((source) => SOURCE_LABEL[source]).join('、')}`
    : '部分来源仍是上次缓存';
  const emptyWeek = view.days.every((day) => day.groups.length === 0);

  const pending = data.ideas.records.filter(idea => idea.status === 'pending').length;
  const tasks = [...view.tasks];
  if (pending && !view.goal && data.ideas.availability === 'ready') {
    tasks.push({
      id: 'pending', stage: 'plan', title: '筛选候选题', fact: pending + ' 条待筛选',
      reason: '', action: {kind: 'open-ideas', label: '打开选题库'}, tier: 4,
      tone: 'neutral', objectId: 'pending', affectsPublish: false, topEligible: false,
    });
  }
  const recent = view.recent.filter(draft => !tasks.some(task =>
    task.action.contentId === draft.action.contentId && task.action.specId === draft.action.specId
  )).slice(0, 4);
  const metrics: Record<Stage, [number | string, string]> = {
    discover: [view.candidateCount, '候选选题'],
    plan: [pending, '待筛选'],
    create: [data.contents.records.filter(doc => doc.status === 'draft').length, '草稿'],
    publish: [tasks.filter(item => item.stage === 'publish').length, '待处理'],
    review: data.reviewRules?.length ? [view.reviewItems.length, '待复盘'] : ['—', '未设复盘规则'],
  };
  const renderTask = (item: WorkItem, primary = false) => (
    <li key={item.id} className={styles.task} ref={node => { if (item.stage === 'review') rowRefs.current.review = node; }}>
      <div className={styles.taskLine}>
        <span className={styles.tag}>
          {STAGE_LABEL[item.stage]}
          {item.tier <= 2 && <strong className={styles.urgent}>{item.tier === 1 ? '逾期' : '今天'}</strong>}
        </span>
        <div className={styles.taskBody}>
          <strong>{item.title}</strong>
          <p>{item.fact}{item.reason && item.stage !== 'review' && item.stage !== 'plan' && item.stage !== 'discover' && <> · {item.reason}</>}</p>
        </div>
        <Button variant={primary ? 'primary' : 'ghost'} size="sm" onClick={() => runAction(item.action)}>
          {item.stage === 'review' && expandedStages.has('review') ? '收起' : item.action.label}
        </Button>
      </div>
        {expandedStages.has('review') && item.stage === 'review' && view.reviewItems.length > 0 && (
          <div className={styles.reviewList} id="wb-review-list">
            {view.reviewItems.map((item) => (
              <div key={item.id} className={styles.reviewItem}>
                <div className={styles.reviewMain}>
                  <p className={styles.reviewTitle} title={item.title}>{item.title}</p>
                  <p className={styles.reviewFact}>
                    {item.platformName} · {monthDayLabel(item.publishedDate)}发布 · 第 {item.periodIndex} 轮 ·
                    {' '}{monthDayLabel(item.dueDate)}到期
                  </p>
                </div>
                <div className={styles.reviewMeta}>
                  <Badge tone={item.metricsAvailable === true ? 'success' : item.metricsAvailable === false ? 'draft' : 'neutral'}>
                    {item.metricsAvailable === true ? '指标可读' : item.metricsAvailable === false ? '指标未接入' : '指标未核实'}
                  </Badge>
                  {item.hasUrl && item.url && (
                    <a className={styles.reviewLink} href={item.url} target="_blank" rel="noreferrer">
                      作品链接<IconExternal size={12} />
                    </a>
                  )}
                </div>
              </div>
            ))}
            <p className={styles.reviewNote}>作品复盘页尚未开发；这里只核对到期记录，不读取或生成复盘结论。</p>
          </div>
        )}
    </li>
  );

  const renderGroup = (group: DayGroup) => {
    const expanded = expandedGroups.has(group.id);
    const single = group.entries.length === 1;
    const first = group.entries[0];
    const action = single ? first.action : undefined;
    return (
      <div className={styles.dayGroup} key={group.id}>
        <div className={styles.dayGroupLine}>
          {group.time && <span className={styles.dayTime}>{group.time}</span>}
          <Badge tone={group.tone === 'danger' ? 'danger' : group.tone === 'success' ? 'success' : group.tone === 'progress' ? 'progress' : 'neutral'}>
            {group.statusLabel}
          </Badge>
        </div>
        <button
          type="button"
          className={styles.dayTitle}
          title={single ? `${group.title} · ${first.action.label}` : group.title}
          aria-expanded={single ? undefined : expanded}
          aria-controls={single ? undefined : `wb-group-${group.id}`}
          onClick={() => (single ? runAction(first.action) : toggleGroup(group.id))}
        >
          {group.title}
        </button>
        <div className={styles.dayMeta}>
          <span>{group.platformSummary || first.specLabel}</span>
          {single && action && (
            <button type="button" className={styles.dayActionLink} onClick={() => runAction(action)}>
              {action.label}
            </button>
          )}
        </div>
        {!single && expanded && (
          <ul className={styles.dayEntries} id={`wb-group-${group.id}`}>
            {group.entries.map((entry) => (
              <li key={entry.id} className={styles.dayEntry}>
                <span className={styles.dayEntryPlatform}>{entry.specLabel || entry.platformName}</span>
                <span className={styles.dayEntryStatus}>{entry.statusLabel}</span>
                <Button variant="ghost" size="sm" onClick={() => runAction(entry.action)}>
                  {entry.action.label}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {!single && (
          <button
            type="button"
            className={styles.groupToggle}
            aria-expanded={expanded}
            aria-controls={`wb-group-${group.id}`}
            onClick={() => toggleGroup(group.id)}
          >
            {expanded ? '收起平台' : `按平台操作 · ${group.entries.length} 条`}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className={[styles.page, 'page-scroll page-canvas'].join(' ')} ref={scrollRef}>
      <header className={[styles.head, 'page-head'].join(' ')}>
        <div>
          <h1 className={[styles.title, 'page-title'].join(' ')}>
            <IconDashboard size={21} />
            工作台
          </h1>
        </div>
        <div className={[styles.headActions, 'page-head-actions'].join(' ')}>
          <span className={styles.date}>{view.nowLabel}　{asOfText}</span>
          <Button
            variant="ghost"
            size="sm"
            icon={<IconRefresh size={14} />}
            onClick={refresh}
            disabled={refreshing}
          >
            {refreshing ? '更新中…' : '刷新'}
          </Button>
        </div>
      </header>

      <DiscoverTip onNavigate={(page) => (page === 'watchlist' ? onOpenWatchlist() : onOpenTrends())} />

      {fixture && (
        <div className={styles.fixture} role="status">
          <span className={styles.fixtureMark}>测试样本</span>
          <span className={styles.fixtureText}>
            {FIXTURE_LABEL[fixture]} · 以下内容不是你的真实待办，不会写入任何数据。
          </span>
          <a className={styles.fixtureExit} href={fixtureExitHref()}>退出样本</a>
        </div>
      )}



      {view.partial && !fixture && (
        <div className={styles.scope} role="status">
          <IconAlert size={14} />
          <span>
            {scopeText}
            {view.stale && view.asOf ? ` · 显示 ${clockLabel(view.asOf)} 的数据` : ''}
          </span>
          <Button variant="ghost" size="sm" onClick={() => retry()}>重试</Button>
        </div>
      )}

      <section className={styles.metrics} aria-label="运营概览">
        {view.rows.map(row => {
          const [count, label] = metrics[row.stage];
          const unknown = row.state === 'unavailable' || row.state === 'partial';
          return <div key={row.stage}>
            <span>{row.label}</span>
            <div><strong>{unknown || row.state === 'loading' ? '—' : count}</strong>
              <span>{unknown ? '待核实' : label}</span></div>
          </div>;
        })}
      </section>
      <div className={styles.columns}>
        <div>
          <section className={styles.panel}>
            <h2 className={styles.sectionTitle}>今日工作</h2>
            {initialLoading ? <Skeleton lines={3} /> : tasks.length ?
              <ul className={styles.queue}>{tasks.map((task,index) => renderTask(task,index === 0))}</ul>
              : <p className={styles.quiet}>{view.partial ? '部分数据待核实' : '今天暂无待处理事项'}</p>}
          </section>
          {recent.length > 0 && <section className={styles.recent}>
            <h2 className={styles.sectionTitle}>最近编辑</h2>
            <ul className={styles.queue}>{recent.map(item => renderTask(item))}</ul>
          </section>}
        </div>
      <section className={styles.week} aria-labelledby="wb-week-title">
        <div className={styles.sectionHead}>
          <h2 className={styles.sectionTitle} id="wb-week-title">未来七天</h2>
          <span className={styles.sectionMeta}>{view.windowLabel}</span>
        </div>
        {data.schedule.availability === 'loading' ? (
          <div className={styles.weekEmpty}><Skeleton lines={2} /></div>
        ) : data.schedule.availability === 'unavailable' ? (
          <div className={styles.weekEmpty}>
            <span>内容日历未核实，无法判断未来七天</span>
            <span className={styles.weekRange}>{view.windowLabel}</span>
            <button type="button" className={styles.weekEmptyLink} onClick={() => retry('schedule')}>重试</button>
          </div>
        ) : (
          <div className={styles.days}>
            {view.days.map((day) => {
              const expanded = expandedDays.has(day.date);
              const visible = expanded ? day.groups : day.groups.slice(0, 2);
              const more = day.groups.length - visible.length;
              return (
                <div className={[styles.day, day.isToday ? styles.dayToday : ''].join(' ')} key={day.date}>
                  <div className={styles.dayHead}>
                    <span className={styles.dayName}>{day.isToday ? '今天' : day.weekday}</span>
                    <span className={styles.dayDate}>{monthDayLabel(day.date)}</span>
                  </div>
                  <div className={styles.dayBody}>
                    {visible.length ? visible.map(renderGroup) : <span className={styles.quiet}>—</span>}
                    {!expanded && more > 0 && (
                      <button type="button" className={styles.dayMore} onClick={() => toggleDay(day.date)}>
                        另 {more} 项
                      </button>
                    )}
                    {expanded && day.groups.length > 2 && (
                      <button type="button" className={styles.dayMore} onClick={() => toggleDay(day.date)}>
                        收起
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <button className={styles.weekEmptyLink} onClick={() => onOpenCalendar()}>{emptyWeek ? '打开内容日历' : '查看完整日历'} →</button>
      </section>
      </div>
    </div>
  );
}
