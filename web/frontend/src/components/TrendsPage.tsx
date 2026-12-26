import { AiMark } from './AiMark';
import { Component, useState, useEffect, useCallback, useRef } from 'react';
import styles from './TrendsPage.module.css';
/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留。 */
const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');
import type { ReactNode } from 'react';
import { fetchTrendSources, fetchTrends, createIdea } from '../lib/api';
import type { TrendGroup, TrendSource } from '../lib/api';
import {
  readTrendSnapshot, writeTrendSnapshot, isSnapshotFresh, formatAge, freshWindowMs,
} from '../lib/trendCache';
import { IconFire, IconRefresh, IconBookmark, IconCheck } from './icons';
import TrendSourcesDialog from './TrendSourcesDialog';
import ContentPanel from './ContentPanel';
import RadarLabPage from './RadarLabPage';

import type { TopicDraftContext } from '../lib/topicToContent';

interface TrendsPageProps {
  persona?: string;
  onUseTopic: (title: string, context?: TopicDraftContext) => void;   // 一键做成内容 → 直接建稿进内容页
}

class TrendBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <div className={cx('page-scroll page-canvas trends-page')}><div className={cx('notice-error')} role="alert">热点页面暂时无法显示，其他工作台功能仍可使用。<button className={cx('btn btn-sm')} onClick={() => this.setState({ failed: false })}>重新加载热点</button></div></div> : this.props.children;
  }
}

export default function TrendsPage(props: TrendsPageProps) {
  return <TrendBoundary><TrendsPanel {...props} /></TrendBoundary>;
}

function TrendsPanel({ persona, onUseTopic }: TrendsPageProps) {
  const [sources, setSources] = useState<TrendSource[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [groups, setGroups] = useState<TrendGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [managerOpen, setManagerOpen] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [saveError, setSaveError] = useState('');
  // 这一屏数据是什么时候采集的：页头显示「数据是 3 小时前的，点刷新获取最新」。
  const [refreshedAt, setRefreshedAt] = useState(0);
  // 正在展示的快照是否已经过了数据源自己的刷新窗口：过了就提示「可以更新」。
  const [staleSnapshot, setStaleSnapshot] = useState(false);
  // 实验版雷达：同一页内切换，不新增路由/侧栏入口，关掉就是原来的雷达。
  const [labOpen, setLabOpen] = useState(false);
  const requestId = useRef(0);
  const discoveryId = useRef(0);
  const initialized = useRef(false);
  // 当前选中的来源与数据源表：discover 是 useCallback，不能靠闭包捕获 state。
  // 每次渲染同步一次，保证连续两次点击（同一批闭包）也算得对。
  const selectedRef = useRef<string[]>([]);
  const sourcesRef = useRef<TrendSource[]>([]);
  selectedRef.current = selected;
  sourcesRef.current = sources;

  const save = async (key: string, title: string, source: string, url?: string) => {
    if (saved.has(key)) return;
    try {
      await createIdea({ title, source, source_url: url || '', status: 'pending' });
      setSaved((prev) => new Set(prev).add(key));
    } catch { setSaveError('收藏失败，请稍后重试。'); }
  };

  /** 「多新算新」：数据源配置里 refresh_seconds 的最小值，转成毫秒。 */
  const freshnessWindow = () => freshWindowMs(sourcesRef.current.map((s) => s.refresh_seconds));

  /**
   * 取热点。三种模式，区别只在「要不要打扰后端」：
   *
   * - `cache`（进入页面 / 切数据源）：有快照就直接渲染，**一个请求都不发**。更新是用户
   *   的决定，误点进来不该有代价；只有从没存过快照（或它已超过 24 小时）才去取一次。
   * - `refresh`（点了刷新）：保留旧列表在屏幕上，后台拉新的；后端也才真正重新采集。
   * - `network`（采集器忙时轮询）：绕过快照直接问后端，但不要它重新采集。
   */
  const load = useCallback((pfs: string[], mode: 'cache' | 'refresh' | 'network') => {
    const id = ++requestId.current;
    if (pfs.length === 0) { setGroups([]); setLoading(false); setError(''); return; }

    if (mode === 'cache') {
      const snapshot = readTrendSnapshot(pfs);
      if (snapshot) {
        setGroups(snapshot.groups);
        setRefreshedAt(snapshot.savedAt);
        setWarnings(snapshot.warnings);
        setStaleSnapshot(!isSnapshotFresh(snapshot));
        setLoading(false);
        setError('');
        return;
      }
    }

    setLoading(true);
    setError('');
    fetchTrends(pfs.join(','), 15, mode === 'refresh')
      .then((d) => {
        if (requestId.current !== id) return;
        setGroups(d.trends);
        setWarnings(d.warnings);
        setRefreshedAt(Date.now());
        setStaleSnapshot(false);
        writeTrendSnapshot(pfs, d, freshnessWindow());
      })
      .catch((e: unknown) => {
        // 有旧数据就别把屏幕清空：留着列表报错，用户可以再点一次刷新。
        if (requestId.current === id) setError(e instanceof Error ? e.message : '热点拉取失败，请稍后重试。');
      })
      .finally(() => { if (requestId.current === id) setLoading(false); });
  }, []);

  const discover = useCallback((refresh: boolean) => {
    const id = ++discoveryId.current;
    requestId.current++;
    setReady(false);
    setLoading(false);
    setError('');
    return fetchTrendSources().then((d) => {
      if (discoveryId.current !== id) return;
      sourcesRef.current = d.sources;
      setSources(d.sources);
      setWarnings(d.warnings);
      const next = initialized.current
        ? d.sources.filter((s) => selectedRef.current.includes(s.id)).map((s) => s.id)
        : d.sources.filter((s) => s.default).map((s) => s.id);
      initialized.current = true;
      selectedRef.current = next;
      setSelected(next);
      // 已经不在配置里的来源，把它的旧列从画面上摘掉。
      setGroups((prev) => prev.filter((g) => d.sources.some((s) => s.id === g.platform)));
      setReady(true);
      // 数据源一到手就取数，不等 setSelected 触发的下一轮渲染。
      load(next, refresh ? 'refresh' : 'cache');
    }).catch((e: unknown) => {
      if (discoveryId.current === id) {
        setGroups([]);
        setSources([]);
        setError(e instanceof Error ? e.message : '无法加载热点数据源。');
      }
    });
  }, [load]);

  const invalidate = useCallback(() => { requestId.current++; discoveryId.current++; }, []);
  useEffect(() => {
    void discover(false);
    return invalidate;
  }, [discover, invalidate]);

  const toggle = (k: string) => {
    const current = selectedRef.current;
    const next = current.includes(k) ? current.filter((x) => x !== k) : [...current, k];
    selectedRef.current = next;
    setSelected(next);
    if (next.length === 0) { setGroups([]); setRefreshedAt(0); return; }
    // 切数据源同样「先给快照」；快照够新就不重新采集。
    load(next, 'cache');
  };

  const manualRefresh = () => { if (!loading) void discover(true); };

  // 采集器忙（同一来源正在跑）：稍后重试一次，但不动已有列表。
  useEffect(() => {
    if (!groups.some((group) => group.error?.code === 'busy')) return;
    const timer = window.setTimeout(() => load(selected, 'network'), 1500);
    return () => window.clearTimeout(timer);
  }, [groups, selected, load]);

  const age = refreshedAt > 0 ? formatAge(Math.max(0, Date.now() - refreshedAt)) : '';

  if (labOpen) {
    return (
      <RadarLabPage
        persona={persona ?? ''}
        onUseTopic={onUseTopic}
        onGoClassic={() => setLabOpen(false)}
      />
    );
  }

  return (
    <div className={cx('page-scroll page-canvas trends-page')} aria-busy={loading}>
      <div className={cx('page-head')}>
        <div>
          <h1 className={cx('page-title')}><IconFire size={22} /> 热点雷达</h1>
          <p className={cx('page-subtitle')}>
            汇集平台热搜与自定义数据源，挑选题，一键新建稿件并在内容页内用 Skill 起草。
            {age && <span style={{ color: 'var(--text-tertiary)' }}> · 数据是{age}的</span>}
          </p>
        </div>
        <div className={cx('trend-actions')}><button className={cx('btn btn-sm')} onClick={() => setManagerOpen(true)}>数据源</button>
        <button className={cx('btn btn-sm')} onClick={manualRefresh} disabled={loading}>
          <IconRefresh size={14} /> {loading ? '刷新中…' : '刷新'}
        </button></div>
      </div>

      <div className={cx('trend-platforms trend-source-controls')} role="group" aria-label="选择热点数据源">
        {sources.map((p) => (
          <button key={p.id} className={cx('chip', selected.includes(p.id) && 'active')}
            aria-pressed={selected.includes(p.id)} onClick={() => toggle(p.id)}>{p.label}</button>
        ))}
      </div>

      {error && <div className={cx('notice-error')} role="alert">{error}</div>}
      {saveError && <div className={cx('notice-error')} role="alert">{saveError}</div>}
      {warnings.map((warning, i) => <div className={cx('notice-error')} role="status" key={i}>{warning}</div>)}
      {!ready && !error && <div className={cx('trend-platforms')} role="status">正在加载数据源…</div>}
      {ready && sources.length === 0 && <div className={cx('trend-platforms')}>尚未启用数据源，请在本地热点数据源配置中添加或启用。</div>}
      {ready && sources.length > 0 && selected.length === 0 && <div className={cx('trend-platforms')}>请选择上方的数据源查看热点。</div>}
      {loading && groups.length === 0 && <div className={cx('trend-platforms')} role="status">正在获取热点…</div>}
      {staleSnapshot && !loading && groups.length > 0 && (
        <div className={cx('trend-platforms')} role="status">
          <span>这是{age}的列表，没有自动重新采集。</span>
          <button className={cx('btn btn-sm')} onClick={manualRefresh}>更新一下</button>
        </div>
      )}

      <div className={cx('trend-grid')}>
        {groups.map((g) => (
          <ContentPanel key={g.platform} className={cx('trend-col')} label={`${g.label}热点列表`} header={
            <div className={cx('trend-col-head')}><span className={cx('trend-source-label')} title={g.label}>{g.label}</span><span className={cx('trend-count')}>{g.items.length}</span></div>}>
            <div className={cx('trend-source-status')}>
              {g.fetched_at && <span>采集于 {new Date(g.fetched_at).toLocaleString('zh-CN')}</span>}
              {g.error && <div role="status">{g.error.message}{g.stale ? '，暂用上次结果' : ''}</div>}
            </div>
              {g.items.length === 0 && !loading && (
                <div className={cx('trend-empty')}>
                  {!g.ok ? '该数据源暂时不可用' : '采集成功，暂无热点'}
                </div>
              )}
              {g.items.map((it, i) => (
                <div key={it.id} className={cx('trend-item')}>
                  <span className={cx('trend-rank', i < 3 && 'top')}>{i + 1}</span>
                  <div className={cx('trend-main')}>
                    <a className={cx('trend-title')} href={it.url || undefined} target="_blank" rel="noreferrer"
                      title={it.title}>{it.title}</a>
                    {it.hot && <span className={cx('trend-hot')}>{it.hot}</span>}
                  </div>
                  <div className={cx('trend-item-actions')}>
                    <button className={cx('trend-save')} title={saved.has(`${g.platform}:${it.id}`) ? '已收藏到选题库' : '收藏到选题库'}
                      aria-label={`${saved.has(`${g.platform}:${it.id}`) ? '已收藏' : '收藏选题'}：${it.title}`}
                      onClick={() => save(`${g.platform}:${it.id}`, it.title, g.label, it.url)}>
                      {saved.has(`${g.platform}:${it.id}`) ? <IconCheck size={14} /> : <IconBookmark size={14} />}
                    </button>
                    <button className={cx('trend-use')} title="做成内容" aria-label={`AI 做成内容：${it.title}`}
                      onClick={() => onUseTopic(it.title, {
                        source: g.label,
                        sourceUrl: it.url,
                        platform: g.platform,
                        persona,
                      })}><AiMark /></button>
                  </div>
                </div>
              ))}
          </ContentPanel>
        ))}
      </div>
      <div className={cx('trend-lab-entry')}>
        <button className={cx('trend-lab-link')} onClick={() => setLabOpen(true)}>
          关于实验版热点雷达 · Beta →
        </button>
        <span className={cx('trend-lab-note')}>按画像挑垂类、算上升速度；不影响这一页</span>
      </div>
      {managerOpen && <TrendSourcesDialog onClose={() => setManagerOpen(false)} onChanged={addedId => {
        void discover(false).then(() => {
          if (!addedId) return;
          // 新增来源默认勾上并立刻取它（其余来源继续用快照）。
          const next = [...new Set([...selectedRef.current, addedId])];
          selectedRef.current = next;
          setSelected(next);
          load(next, 'cache');
        });
      }} />}
    </div>
  );
}
