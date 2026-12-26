import { useEffect, useMemo, useState } from 'react';
import { mediaUrl } from '../lib/api';
import type { ScheduleItem } from '../lib/api';
import {
  buildCalendarDays, kindOf, summarizeMonth, toCalendarEntries,
} from '../lib/publishCalendar';
import { IconChevron, IconCheck, IconClock } from './icons';
import styles from './PublishCalendar.module.css';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

interface Props {
  rows: ScheduleItem[];
  /** 从队列行取封面（首个素材），没有就返回 null */
  coverOf?: (row: ScheduleItem) => string | null;
  /** 点某天：把下方队列筛到那一天；点已选中的日期则取消 */
  activeDate?: string;
  onPickDate?: (date: string) => void;
  loading?: boolean;
}

/**
 * 发布中心里的月历：只展示「已发布」和「定时待发」，其余状态不出现。
 * 版式参考媒体台插件：日期圆点 + 底部对齐的带缩略图 chip，超出折叠成 +N。
 */
export default function PublishCalendar({
  rows, coverOf = () => null, activeDate, onPickDate, loading,
}: Props) {
  // 日历默认收起：它占的高度会把下方发布队列挤出首屏，
  // 而队列才是这页的主任务。需要看排期时展开。
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });

  // 有数据时把光标挪到最近一条所在月份，避免一进来是空白月
  useEffect(() => {
    if (!rows.length) return;
    const recent = [...rows]
      .filter((row) => kindOf(row.status) !== null)
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    if (!recent) return;
    const [year, month] = recent.date.split('-').map(Number);
    if (Number.isFinite(year) && Number.isFinite(month)) setCursor({ year, month: month - 1 });
  }, [rows]);

  const entries = useMemo(() => toCalendarEntries(rows, coverOf), [rows, coverOf]);
  const days = useMemo(
    () => buildCalendarDays(entries, cursor.year, cursor.month, { maxPerDay: 2 }),
    [entries, cursor],
  );
  const summary = useMemo(() => summarizeMonth(entries, cursor.year, cursor.month), [entries, cursor]);

  const shift = (delta: number) => {
    setCursor((prev) => {
      const next = new Date(prev.year, prev.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  };

  return (
    <section className={styles.calendar} aria-label="发布日历">
      <header className={styles.head}>
        <div className={styles.titleGroup}>
          <h2 className={styles.month}>
            {cursor.year} 年 {cursor.month + 1} 月
          </h2>
          <dl className={styles.stats}>
            <div><dt>已发布</dt><dd>{summary.published}</dd></div>
            <div><dt>待发</dt><dd>{summary.scheduled}</dd></div>
          </dl>
        </div>
        <div className={styles.nav}>
          <button type="button" className={styles.today} onClick={() => setOpen((v) => !v)}
            aria-expanded={open}>
            {open ? '收起日历' : '展开日历'}
          </button>
          <button type="button" className={styles.navBtn} onClick={() => shift(-1)} aria-label="上个月">
            <span className={styles.flip}><IconChevron size={14} /></span>
          </button>
          <button type="button" className={styles.today} onClick={() => {
            const now = new Date();
            setCursor({ year: now.getFullYear(), month: now.getMonth() });
          }}>本月</button>
          <button type="button" className={styles.navBtn} onClick={() => shift(1)} aria-label="下个月">
            <IconChevron size={14} />
          </button>
        </div>
      </header>

      {open && <div className={styles.weeks} aria-hidden="true">
        {WEEKDAYS.map((day) => <span key={day}>{day}</span>)}
      </div>}

      {!open ? null : loading ? (
        <div className={styles.loading}>正在读取排期…</div>
      ) : (
        <div className={styles.grid} role="grid">
          {days.map((day) => {
            const dayNum = Number(day.date.slice(8));
            const selected = activeDate === day.date;
            return (
              <button
                type="button"
                key={day.date}
                role="gridcell"
                className={[
                  styles.cell,
                  day.inMonth ? '' : styles.outside,
                  day.isToday ? styles.todayCell : '',
                  selected ? styles.selected : '',
                ].filter(Boolean).join(' ')}
                aria-pressed={selected}
                aria-label={`${day.date}${day.items.length ? `，${day.items.length} 条` : ''}`}
                onClick={() => day.inMonth && onPickDate?.(selected ? '' : day.date)}
              >
                <span className={styles.cellTop}>
                  <span className={styles.date}>{dayNum === 1 ? `${cursor.month + 1}/${dayNum}` : dayNum}</span>
                </span>
                <span className={styles.chips}>
                  {day.items.map((item) => {
                    const kind = kindOf(item.status);
                    return (
                      <span
                        key={item.id}
                        className={[styles.chip, kind === 'scheduled' ? styles.chipScheduled : styles.chipPublished].join(' ')}
                        title={`${item.title}${item.platform ? ` · ${item.platform}` : ''}${item.time ? ` · ${item.time}` : ''}`}
                      >
                        {item.cover
                          ? <img className={styles.thumb} src={mediaUrl(item.cover)} alt="" loading="lazy" />
                          : <span className={styles.thumbEmpty}>{kind === 'published' ? <IconCheck size={9} /> : <IconClock size={9} />}</span>}
                        <span className={styles.chipText}>
                          {item.time && <time>{item.time}</time>}
                          <span>{item.title || '未命名'}</span>
                        </span>
                      </span>
                    );
                  })}
                  {day.more > 0 && <span className={styles.more}>+{day.more}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {open && (
        <p className={styles.note}>
          只显示已发布与定时待发；选题和未排期的草稿不在这里。
          {activeDate && ` 已选 ${activeDate}，下方队列只列这一天。`}
        </p>
      )}
    </section>
  );
}
