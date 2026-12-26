import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styles from './PublishingQueuePage.module.css';
import {
  fetchExcludedQueue, fetchPublishQueue, fetchPublishingPolicy, fetchSchedule, mediaUrl, publishNow, publishStatus,
  recordContentPublication, setPublishQueueExclusion, submitPublishSms,
} from '../lib/api';
import type { ScheduleItem } from '../lib/api';
import PublishCalendar from './PublishCalendar';
import PublishDetailDrawer from './PublishDetailDrawer';
import PublishLab from './PublishLab';
import ContentSkillDrawer from './ContentSkillDrawer';
import type { PublishQueueRow, PublishingPolicy } from '../lib/api';
import { IconAlert, IconCheck, IconPublish, IconRefresh, IconImage, IconSparkle, IconVideo, IconExternal } from './icons';
import Button from './ui/Button';
import Badge from './ui/Badge';
import Card from './ui/Card';
import EmptyState from './ui/EmptyState';

/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留。 */
const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');

const FORMAT_LABEL: Record<string, string> = {
  image: '图文', video: '视频', article: '文章', post: '帖子',
};
const STATUS_LABEL: Record<string, string> = {
  draft: '草稿', ready: '待发布', published: '已发布',
};
const SCHEDULE_LABEL: Record<string, string> = {
  pending: '已排期', running: '发布中', done: '已完成', failed: '排期失败', missed: '已错过',
};

const when = (ts?: number | null) => (ts
  ? new Date(ts * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  : '');

type RowState = { status: 'idle' | 'running' | 'ok' | 'fail'; msg?: string };

/**
 * 发布中心：只做执行，不做编辑。
 *
 * 编辑（标题/正文/标签/素材/改写/预检）已经搬进内容编辑页；
 * 这里保留三件编辑页做不了的事：
 *   1. 跨内容批量发布（不用打开每一篇）
 *   2. 账号登录态总览
 *   3. 抖音异步发布与短信风控
 */
export default function PublishingQueuePage({
  persona = '',
  onOpenAccounts,
  focus,
  onFocusHandled,
  initialView = 'queue',
  onViewChange,
  onOpenContent,
  onOpenCalendar,
  onOpenContentList,
}: {
  persona?: string;
  onOpenAccounts?: () => void;
  /** 从工作台或合并后的发布工作台深链进来：定位到指定平台稿并打开详情 */
  focus?: { contentId: string; specId: string } | null;
  onFocusHandled?: () => void;
  /** 页内视角：默认执行队列；旧 #/publishLab 重定向时进入工作台视图 */
  initialView?: 'queue' | 'workbench';
  onViewChange?: (view: 'queue' | 'workbench') => void;
  onOpenContent?: (contentId: string, specId?: string) => void;
  onOpenCalendar?: () => void;
  onOpenContentList?: () => void;
}) {
  const [view, setView] = useState<'queue' | 'workbench'>(initialView);
  const [internalFocus, setInternalFocus] = useState<{ contentId: string; specId: string } | null>(null);
  const activeFocus = focus ?? internalFocus;
  const switchView = useCallback((next: 'queue' | 'workbench') => {
    setView(next);
    onViewChange?.(next);
  }, [onViewChange]);
  useEffect(() => {
    setView(initialView);
  }, [initialView]);
  const [rows, setRows] = useState<PublishQueueRow[]>([]);
  const [schedule, setSchedule] = useState<ScheduleItem[]>([]);
  // 日历选题：点某天把下方队列筛到那一天，再点一次取消
  const [activeDate, setActiveDate] = useState('');
  // 手动发布的主路径：点行打开详情，看清内容再复制/存图
  const [detail, setDetail] = useState<PublishQueueRow | null>(null);
  // 发布前轻量「合规审核」Skill 抽屉（人工确认前可选步骤，绝不自动发布）
  const [complianceRow, setComplianceRow] = useState<PublishQueueRow | null>(null);
  const [policy, setPolicy] = useState<PublishingPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  // 队列首轮是否已读完：深链要等 rows 真正落地后再消费，
  // 否则会在 rows 还是空数组时判定“没找到”，把焦点白白用掉。
  const [queueLoaded, setQueueLoaded] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [states, setStates] = useState<Record<string, RowState>>({});
  // 深链只处理一次：消费后由 App 清空 focus，避免后续刷新反复打开抽屉
  const focusHandled = useRef('');
  const [running, setRunning] = useState(false);
  const [filter, setFilter] = useState<'ready' | 'all' | 'excluded'>('ready');
  // 「已移出」的条目：单独取，因为主队列里已经不含它们了
  const [excludedRows, setExcludedRows] = useState<PublishQueueRow[]>([]);
  const [sms, setSms] = useState<{ key: string; name: string; message: string } | null>(null);
  const [smsCode, setSmsCode] = useState('');
  const [copied, setCopied] = useState('');
  // 操作反馈：保存、移出、标记发布都用这一条，避免每处各写一套
  const [notice, setNotice] = useState('');
  const notify = (message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice((prev) => (prev === message ? '' : prev)), 3200);
  };
  // 发布是异步的：离开页面后不能再 setState，否则会对着已卸载的组件写状态
  const aliveRef = useRef(true);
  const pollTimers = useRef<Set<ReturnType<typeof setInterval>>>(new Set());
  const cleanupPublishActivity = () => {
    aliveRef.current = false;
    pollTimers.current.forEach((timer) => clearInterval(timer));
    pollTimers.current.clear();
  };
  useEffect(() => {
    aliveRef.current = true;
    return cleanupPublishActivity;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [queue, current, planned] = await Promise.all([
        fetchPublishQueue(), fetchPublishingPolicy(), fetchSchedule().catch(() => [] as ScheduleItem[]),
      ]);
      setRows(queue.rows);
      setPolicy(current);
      setSchedule(planned);
      try {
        setExcludedRows((await fetchExcludedQueue()).rows);
      } catch {
        // 已移出列表取不到不影响主队列
        setExcludedRows([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '发布队列读取失败');
    } finally {
      setLoading(false);
      setQueueLoaded(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!activeFocus) {
      focusHandled.current = '';
      return;
    }
    if (view !== 'queue') {
      switchView('queue');
      return;
    }
    if (loading || !queueLoaded) return;
    const key = `${activeFocus.contentId}::${activeFocus.specId}`;
    if (focusHandled.current === key) return;
    focusHandled.current = key;
    setFilter('all');
    const row = rows.find((item) => item.contentId === activeFocus.contentId && item.specId === activeFocus.specId);
    if (row) {
      setDetail(row);
      notify(`已定位到「${row.title || row.contentTitle}」；这里是发布中心的执行入口。`);
    } else {
      notify('发布中心队列里没有这条平台稿（可能已发布或已移出队列）。');
    }
    if (focus) onFocusHandled?.();
    else setInternalFocus(null);
    // notify / onFocusHandled 每次渲染都会重新生成引用，不应该触发重复定位
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFocus, focus, loading, queueLoaded, rows, view]);

  const rowKey = (row: PublishQueueRow) => `${row.contentId}::${row.specId}`;

  /**
   * 选中日期时，把队列筛到那一天。
   *
   * 匹配靠「内容 id」而不是队列行的 scheduledAt：排期表里大部分记录的
   * content_id 是可用的共同键，而队列里带 scheduledAt 的只有少数几条
   * （只有真正排过期的才有）。用时间戳匹配会让点大多数日期都是空。
   * 同时保留时间戳匹配作为兜底：没挂 content_id 的手工排期也能命中。
   */
  const visible = useMemo(() => {
    if (filter === 'excluded') {
      // 已移出的不参与日期筛选与排序：这里就是一份「反悔清单」
      return excludedRows;
    }
    let list = filter === 'ready'
      ? rows.filter((row) => row.status !== 'published' || row.scheduledStatus === 'pending')
      : rows;
    if (activeDate) {
      const ids = new Set(
        schedule.filter((item) => item.date === activeDate && item.content_id).map((item) => item.content_id),
      );
      list = list.filter((row) => {
        if (row.contentId && ids.has(row.contentId)) return true;
        const ts = row.scheduledAt;
        if (!ts) return false;
        const d = new Date(ts * 1000);
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` === activeDate;
      });
    }
    return [...list].sort((a, b) => {
      // 到点待发的最靠前，其次是待发布，最后是已发布
      const rank = (row: PublishQueueRow) =>
        row.scheduledStatus === 'pending' ? 0 : row.status === 'ready' ? 1 : row.status === 'published' ? 3 : 2;
      const delta = rank(a) - rank(b);
      if (delta !== 0) return delta;
      return (a.scheduledAt || 0) - (b.scheduledAt || 0);
    });
  }, [rows, excludedRows, filter, activeDate, schedule]);

  /** 排期汇总：到点的、失败的、错过的各自多少条——这是执行队列最该先看到的信息。 */
  const scheduleSummary = useMemo(() => {
    const now = Date.now() / 1000;
    const dueSoon = rows.filter((row) => row.scheduledStatus === 'pending'
      && typeof row.scheduledAt === 'number' && row.scheduledAt <= now);
    const upcoming = rows.filter((row) => row.scheduledStatus === 'pending'
      && typeof row.scheduledAt === 'number' && row.scheduledAt > now);
    const failed = rows.filter((row) => row.scheduledStatus === 'failed');
    const missed = rows.filter((row) => row.scheduledStatus === 'missed');
    return { dueSoon, upcoming, failed, missed };
  }, [rows]);

  const chosen = visible.filter((row) => selected[rowKey(row)]);
  const canPublish = policy?.mode === 'automated' && policy?.automaticSubmission;

  const toggle = (row: PublishQueueRow) =>
    setSelected((prev) => ({ ...prev, [rowKey(row)]: !prev[rowKey(row)] }));

  const toggleAll = () => {
    const keys = visible.map(rowKey);
    const allOn = keys.every((key) => selected[key]);
    setSelected(allOn ? {} : Object.fromEntries(keys.map((key) => [key, true])));
  };

  const pollAsync = async (row: PublishQueueRow) => {
    for (let index = 0; index < 60; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      if (!aliveRef.current) return { ok: false, message: '已离开页面，发布结果请到平台后台核对' };
      const status = await publishStatus(row.platform);
      if (!aliveRef.current) return { ok: false, message: '已离开页面，发布结果请到平台后台核对' };
      if (status.state === 'success') return { ok: true, message: '发布成功' };
      if (status.state === 'error') return { ok: false, message: status.message || '发布失败' };
      if (status.state === 'sms_required') {
        setSms({ key: rowKey(row), name: row.platformName, message: status.message || '需要短信验证' });
        return { ok: false, message: '等待短信验证，请在上方输入验证码后重试' };
      }
    }
    return { ok: false, message: '发布状态未知，请到平台后台核对，先别重试' };
  };

  /** 把素材存到下载目录：文件名保持原样，便于在平台上传框里辨认。 */
  const saveMedia = (path: string) => {
    const name = path.split('/').pop() || 'media';
    const link = document.createElement('a');
    link.href = mediaUrl(path);
    link.download = name;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  /** 手动发完记一笔：写回平台稿状态，队列随之变成「已发布」。 */
  const markPublished = async (row: PublishQueueRow, url: string) => {
    try {
      await recordContentPublication(row.contentId, {
        specId: row.specId,
        url: url || undefined,
        status: 'published',
      });
      setDetail(null);
      notify('已记录发布');
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '记录发布失败');
    }
  };

  /** 移出队列：不删内容，只是让它不再出现在发布中心。 */
  const removeFromQueue = async (row: PublishQueueRow, reason: string) => {
    try {
      await setPublishQueueExclusion({
        contentId: row.contentId, specId: row.specId, excluded: true, reason,
      });
      setDetail(null);
      notify('已移出发布队列，内容仍保留在「内容」里');
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '移出失败');
    }
  };

  /** 把误移出的条目放回队列。 */
  const restoreToQueue = async (row: PublishQueueRow) => {
    try {
      await setPublishQueueExclusion({
        contentId: row.contentId, specId: row.specId, excluded: false,
      });
      notify('已放回发布队列');
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复失败');
    }
  };

  /**
   * 行上的快捷复制只复制正文，和按钮文字一致。
   *
   * 以前这里复制的是「标题\n\n正文」，粘到平台正文框会多出一行标题；
   * 要分开复制到标题/正文/话题三个框，用详情抽屉里的分区按钮。
   */
  const copyRow = async (row: PublishQueueRow) => {
    const key = rowKey(row);
    const text = row.body.trim();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((prev) => (prev === key ? '' : prev)), 1500);
    } catch {
      setError('浏览器不允许写剪贴板，请到编辑页用「复制全文」');
    }
  };

  const publishRow = async (row: PublishQueueRow, skipConfirm = false) => {
    const key = rowKey(row);
    if ((row.loginState ?? (row.loggedIn ? 'logged_in' : 'logged_out')) === 'logged_out') {
      setStates((prev) => ({ ...prev, [key]: { status: 'fail', msg: '账号未登录，请到账号页登录' } }));
      return;
    }
    // 发布是不可逆的公开动作：单条也要确认一次。
    // 批量发布在外层已经确认过，用 skipConfirm 跳过，避免连弹两次。
    if (!skipConfirm) {
      const draftWarn = row.status === 'draft'
        ? '这一版还没在编辑页标记为待发布（可能没走审核）。\n\n'
        : '';
      const proceed = window.confirm(
        `即将真实发布「${row.title || row.contentTitle}」到 ${row.platformName}。\n\n`
        + draftWarn
        + '这会用你的账号直接公开发布。若平台近期提示过发布异常，\n'
        + '建议改用「手动发布」：点开这一行复制内容，到官方页面自己发。\n\n'
        + '确定继续？',
      );
      if (!proceed) return;
    }
    setStates((prev) => ({ ...prev, [key]: { status: 'running' } }));
    try {
      const result = await publishNow(row.platform, {
        title: row.title,
        body: row.body,
        media: row.media,
        tags: row.tags,
        persona,
        content_id: row.contentId,
        specId: row.specId,
        format: row.format,
      });
      if (!aliveRef.current) return;
      if (result.ok) {
        setStates((prev) => ({ ...prev, [key]: { status: 'ok', msg: result.message || '发布成功' } }));
        return;
      }
      setStates((prev) => ({ ...prev, [key]: { status: 'fail', msg: result.detail || result.message || '发布失败' } }));
    } catch (err) {
      if (!aliveRef.current) return;
      setStates((prev) => ({ ...prev, [key]: { status: 'fail', msg: err instanceof Error ? err.message : '发布失败' } }));
    }
  };

  const publishSelected = async () => {
    if (!chosen.length || running || !canPublish) return;
    const live = chosen.filter((row) => row.loginState !== 'logged_out');
    const skipped = chosen.length - live.length;
    const ok = window.confirm(
      `即将真实发布到 ${live.length} 个平台版本：\n`
      + live.slice(0, 8).map((row) => `· ${row.contentTitle} · ${row.platformName}`).join('\n')
      + (skipped ? `\n\n另有 ${skipped} 条因账号未登录被跳过。` : '')
      + '\n\n这会公开发布到你的账号，确定继续？',
    );
    if (!ok) return;
    setRunning(true);
    for (const row of live) {
      await publishRow(row, true);
      // 抖音这类异步平台需要轮询
      if (row.format === 'video') {
        await pollAsync(row);
      }
      if (!aliveRef.current) return;
    }
    if (!aliveRef.current) return;
    setRunning(false);
    setSelected({});
    void load();
  };

  const submitSmsCode = async () => {
    if (!sms || !smsCode.trim()) return;
    const platform = sms.key.split('::')[1]?.split('/')[0] ?? '';
    try {
      await submitPublishSms(platform, smsCode.trim());
      setSms(null);
      setSmsCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证码提交失败');
    }
  };

  const accounts = useMemo(() => {
    const map = new Map<string, { name: string; state: string }>();
    rows.forEach((row) => {
      const existing = map.get(row.platform);
      const state = row.loginState ?? (row.loggedIn ? 'logged_in' : 'logged_out');
      // 只要有一处确定已登录就算已登录；否则保留 unknown 而不是降级成未登录
      const next = existing?.state === 'logged_in' ? 'logged_in' : state;
      map.set(row.platform, { name: row.platformName, state: next });
    });
    return [...map.entries()].map(([platform, value]) => ({ platform, ...value }));
  }, [rows]);

  /** 日历 chip 的封面：用同一篇内容的队列行里第一个素材。 */
  const coverOfSchedule = (item: ScheduleItem): string | null => {
    const hit = rows.find((row) => row.contentId === item.content_id && row.media.length);
    return hit?.media[0] ?? null;
  };

  if (view === 'workbench') {
    return (
      <PublishLab
        embedded
        onContent={(contentId, specId) => onOpenContent?.(contentId, specId)}
        onOpenPublishAt={(contentId, specId) => {
          setInternalFocus({ contentId, specId });
          switchView('queue');
        }}
        onOpenPublishCenter={() => switchView('queue')}
        onOpenCalendar={() => onOpenCalendar?.()}
        onOpenContentList={() => onOpenContentList?.()}
      />
    );
  }

  return (
    <div className={cx('page-scroll page-canvas queue-page')}>
      <header className={cx('page-head')}>
        <div>
          <h1 className={cx('page-title')}><IconPublish size={21} /> 发布中心</h1>
          <p className={cx('page-subtitle')}>
            这里只负责执行：勾选要发的版本，确认后真实发布。内容编辑请到「创作」里打开对应稿件。
          </p>
        </div>
        <div className={cx('page-head-actions')}>
          <Button variant="ghost" size="sm" onClick={() => switchView('workbench')}>
            工作台视图
          </Button>
          <Button variant="ghost" size="sm" icon={<IconRefresh size={15} />}
            disabled={loading} onClick={() => void load()}>刷新</Button>
          <Button variant="primary" icon={<IconPublish size={15} />}
            disabled={!chosen.length || running || !canPublish}
            onClick={() => void publishSelected()}>
            {running ? '发布中…' : `发布选中（${chosen.length}）`}
          </Button>
        </div>
      </header>

      {error && <div className={cx('notice-error')} role="alert">{error}</div>}

      {!canPublish && (
        <div className={cx('noticeInfo')} role="status">
          当前是人工审核模式：<b>不会自动发出去</b>。用每行的「复制正文」和「官方发布页」自己粘贴提交；
          想改成自动发布，到设置里切换发布方式。
        </div>
      )}

      {sms && (
        <Card className={cx('smsCard')}>
          <div className={cx('smsHead')}>
            <IconAlert size={15} />
            <b>{sms.name} 需要短信验证</b>
          </div>
          <p className={cx('smsMessage')}>{sms.message}</p>
          <div className={cx('smsForm')}>
            <input className={cx('input')} value={smsCode} inputMode="numeric"
              placeholder="输入验证码" aria-label="短信验证码"
              onChange={(e) => setSmsCode(e.target.value)} />
            <Button variant="primary" size="sm" onClick={() => void submitSmsCode()}>提交</Button>
            <Button variant="ghost" size="sm" onClick={() => { setSms(null); setSmsCode(''); }}>关闭</Button>
          </div>
        </Card>
      )}

      {/* 排期与账号总览：执行队列最该先看到的两个状态 */}
      <div className={cx('overview')}>
        <Card className={cx('overviewCard')}>
          <h2 className={cx('overviewTitle')}>排期</h2>
          <dl className={cx('stats')}>
            <div><dt>到点待发</dt><dd className={scheduleSummary.dueSoon.length ? cx('statOn') : ''}>{scheduleSummary.dueSoon.length}</dd></div>
            <div><dt>未到</dt><dd>{scheduleSummary.upcoming.length}</dd></div>
            <div><dt>失败</dt><dd className={scheduleSummary.failed.length ? cx('statBad') : ''}>{scheduleSummary.failed.length}</dd></div>
            <div><dt>错过</dt><dd className={scheduleSummary.missed.length ? cx('statBad') : ''}>{scheduleSummary.missed.length}</dd></div>
          </dl>
          {scheduleSummary.dueSoon.length > 0 && (
            <p className={cx('overviewNote')}>到点未发通常是 FollvKit 当时没运行；确认后可以在这里手动补发。</p>
          )}
        </Card>

        <Card className={cx('overviewCard')}>
          <h2 className={cx('overviewTitle')}>账号</h2>
          {accounts.length === 0
            ? <p className={cx('overviewNote')}>队列为空，暂无可发布版本</p>
            : (
              <ul className={cx('accounts')}>
                {accounts.map((item) => (
                  <li key={item.platform} className={cx('account')}>
                    <span className={cx('accountName')}>{item.name}</span>
                    {item.state === 'logged_in' && <Badge tone="success" dot>已登录</Badge>}
                    {item.state === 'unknown' && (
                      <Button variant="ghost" size="sm" className={cx('accountAction')}
                        onClick={onOpenAccounts}>未核验 · 去校验</Button>
                    )}
                    {item.state === 'logged_out' && <Badge tone="danger" dot>未登录</Badge>}
                    {item.state === 'logged_out' && onOpenAccounts && (
                      <Button variant="ghost" size="sm" className={cx('accountAction')}
                        onClick={onOpenAccounts}>去登录</Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
        </Card>
      </div>

      <PublishCalendar
        rows={schedule}
        coverOf={coverOfSchedule}
        activeDate={activeDate}
        onPickDate={setActiveDate}
        loading={loading}
      />

      <div className={cx('toolbar')}>
        {activeDate && (
          <Button variant="ghost" size="sm" onClick={() => setActiveDate('')}>
            清除 {activeDate} 筛选
          </Button>
        )}
        <div className={cx('tabs')} role="group" aria-label="筛选">
          <button type="button" className={filter === 'ready' ? cx('tabOn') : cx('tab')}
            aria-pressed={filter === 'ready'} onClick={() => setFilter('ready')}>
            待发（{rows.filter((r) => r.status !== 'published').length}）
          </button>
          <button type="button" className={filter === 'all' ? cx('tabOn') : cx('tab')}
            aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            全部（{rows.length}）
          </button>
          <button type="button" className={filter === 'excluded' ? cx('tabOn') : cx('tab')}
            aria-pressed={filter === 'excluded'} onClick={() => setFilter('excluded')}>
            已移出（{excludedRows.length}）
          </button>
        </div>
        {filter !== 'excluded' && (
          <label className={cx('selectAll')}>
            <input type="checkbox"
              checked={visible.length > 0 && visible.every((row) => selected[rowKey(row)])}
              onChange={toggleAll} />
            全选本页
          </label>
        )}
      </div>

      <Card padded={false} className={cx('listCard')}>
        {loading ? (
          <div className={cx('loading')}><span className={cx('spinner')} />正在读取发布队列…</div>
        ) : visible.length === 0 ? (
          filter === 'excluded' ? (
            <EmptyState
              icon={<IconPublish size={22} />}
              title="没有移出的条目"
              description="在详情里点「移出队列」的条目会出现在这里，随时可以恢复。"
            />
          ) : activeDate ? (
            <EmptyState
              icon={<IconPublish size={22} />}
              title={`${activeDate} 没有可发布的版本`}
              description="日历上那天的记录可能没有关联到具体稿件（早期手工记的排期没有内容 ID），所以对不上队列。换一天或清除筛选看看。"
              action={<Button variant="secondary" onClick={() => setActiveDate('')}>清除日期筛选</Button>}
            />
          ) : (
            <EmptyState
              icon={<IconPublish size={22} />}
              title="没有可发布的版本"
              description="先在「内容」里打开一篇稿，添加平台稿并完成核对。"
            />
          )
        ) : (
          <ul className={cx('rows')}>
            {visible.map((row) => {
              const key = rowKey(row);
              const state = states[key];
              const isVideo = row.format === 'video';
              // 优先取第一张图片；视频行没有封面时也能显示视频图标
              const cover = row.media.find((path) => /\.(png|jpe?g|webp|gif)$/i.test(path));
              return (
                <li key={key} className={cx('row')} onClick={() => setDetail(row)}
                  role="button" tabIndex={0}
                  title="点开查看详情：分区复制、保存素材、标记发布"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetail(row); }
                  }}>
                  <label className={cx('colSelect')}>
                    <input type="checkbox" checked={!!selected[key]} onChange={() => toggle(row)}
                      aria-label={`选择 ${row.contentTitle} ${row.platformName}`} />
                  </label>

                  {/* 封面用这一版的第一张素材；没有素材时退回类型图标，
                      保证行高一致、不出现空洞。 */}
                  <span className={cx('colCover')} aria-hidden="true">
                    {cover && !isVideo ? (
                      <img className={cx('cover')} src={mediaUrl(cover)} alt="" loading="lazy" />
                    ) : (
                      <span className={cx('coverEmpty')}>
                        {isVideo ? <IconVideo size={15} /> : <IconImage size={15} />}
                      </span>
                    )}
                  </span>

                  <span className={cx('colMain')}>
                    <span className={cx('rowTitle')}>{row.contentTitle || '(未命名内容)'}</span>
                    <span className={cx('rowExcerpt')}>
                      {row.title || '（无标题）'}
                      {row.body.trim() && ` · ${row.body.replace(/\s+/g, ' ').slice(0, 60)}`}
                    </span>
                    <span className={cx('rowTags')}>
                      <span className={cx('tag')}>{row.platformName} · {FORMAT_LABEL[row.format] ?? row.format}</span>
                      <Badge tone={row.status === 'published' ? 'success' : row.status === 'ready' ? 'progress' : 'draft'}>
                        {STATUS_LABEL[row.status] ?? row.status}
                      </Badge>
                      {row.scheduledStatus && (
                        <span className={cx('tag')}>
                          {SCHEDULE_LABEL[row.scheduledStatus] ?? row.scheduledStatus}
                          {row.scheduledAt ? ` ${when(row.scheduledAt)}` : ''}
                        </span>
                      )}
                      {row.loginState === 'logged_out' && <Badge tone="danger">账号未登录</Badge>}
                      {row.loginState === 'unknown' && <Badge tone="draft">账号未核验</Badge>}
                      {row.status === 'draft' && <Badge tone="draft">未标记待发布</Badge>}
                    </span>
                    {/* 只有失败/错过才展示原因：成功态挂着旧失败原因是自相矛盾的 */}
                    {!!row.scheduledMessage
                      && (row.scheduledStatus === 'failed' || row.scheduledStatus === 'missed')
                      && <span className={cx('rowMeta')}>{row.scheduledMessage}</span>}
                    {state && (
                      <span className={state.status === 'ok' ? cx('rowOk') : state.status === 'fail' ? cx('rowFail') : cx('rowMeta')}>
                        {state.status === 'running' ? '发布中…' : state.msg}
                        {state.status === 'ok' && <IconCheck size={12} />}
                        {state.status === 'fail' && <IconAlert size={12} />}
                      </span>
                    )}
                  </span>

                  <span className={cx('colTime')}>{row.media.length} 个素材</span>

                  <span className={cx('colActions')} onClick={(e) => e.stopPropagation()}>
                    {filter === 'excluded' ? (
                      <>
                        {row.excludedReason && (
                          <span className={cx('excludedReason')} title={row.excludedReason}>
                            移出：{row.excludedReason}
                          </span>
                        )}
                        <Button variant="secondary" size="sm"
                          onClick={() => void restoreToQueue(row)}>恢复</Button>
                      </>
                    ) : (
                      <>
                        <Button variant="ghost" size="sm" icon={<IconSparkle size={12} />}
                          onClick={() => setComplianceRow(row)}>
                          合规审核
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => void copyRow(row)}>
                          {copied === key ? '已复制' : '复制正文'}
                        </Button>
                        {row.officialUrl && (
                          <a className={cx('linkBtn')} href={row.officialUrl}
                            target="_blank" rel="noopener noreferrer">
                            官方发布页<IconExternal size={12} />
                          </a>
                        )}
                        <Button variant="secondary" size="sm"
                          disabled={!canPublish || row.loginState === 'logged_out' || state?.status === 'running'}
                          onClick={() => void publishRow(row)}>
                          发这一条
                        </Button>
                      </>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <PublishDetailDrawer
        row={detail}
        onClose={() => setDetail(null)}
        onSaveMedia={saveMedia}
        onMarkPublished={markPublished}
        onRemoveFromQueue={removeFromQueue}
        persona={persona}
      />

      {complianceRow && (
        <ContentSkillDrawer
          open
          onClose={() => setComplianceRow(null)}
          mode="compliance"
          context={{
            contentId: complianceRow.contentId,
            specId: complianceRow.specId,
            title: complianceRow.title,
            body: complianceRow.body,
            tags: complianceRow.tags,
            platform: complianceRow.platform,
            platformLabel: complianceRow.platformName,
            persona,
          }}
        />
      )}

      {notice && <div className={cx('toast')} role="status">{notice}</div>}
    </div>
  );
}
