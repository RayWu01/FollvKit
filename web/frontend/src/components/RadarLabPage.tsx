import { AiMark } from './AiMark';
import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import styles from './RadarLabPage.module.css';
/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留。 */
const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');
import {
  fetchRadarCategories, fetchRadarPrefs, saveRadarPrefs, suggestRadarCategories, fetchRadarFeed,
} from '../lib/radarApi';
import type { RadarCategory, RadarEntry, RadarFeed, RadarPrefs } from '../lib/radarApi';
import { createIdea } from '../lib/api';
import { IconFlask, IconRefresh, IconBookmark, IconCheck, IconChevron } from './icons';
import Button from './ui/Button';
import Badge from './ui/Badge';
import Drawer from './ui/Drawer';

import type { TopicDraftContext } from '../lib/topicToContent';

interface RadarLabPageProps {
  persona: string;
  onUseTopic: (title: string, context?: TopicDraftContext) => void;
  /** 回到原版热点雷达 */
  onGoClassic: () => void;
}

type Tab = 'opportunities' | 'vertical' | 'global';

/** 这一版前端需要后端具备的能力；对不上说明 FollvKit 进程还是旧代码。 */
const EXPECTED_FEATURES = { queue: 1, vertical_sources: 4, categories: 13 };

const EMPTY_PREFS: RadarPrefs = {
  version: 1, categories: [], extra_keywords: [], exclude_keywords: [],
  platforms: [], risk: 'mark', updated: 0,
};

const scoreTone = (score: number): string =>
  score >= 45 ? styles.scoreHigh : score >= 30 ? styles.scoreMid : styles.scoreLow;

const relativeAge = (seconds?: number): string => {
  if (seconds === undefined) return '';
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} 分钟`;
  return `${Math.round(seconds / 3600)} 小时`;
};

/** 一条热点卡片：分数、为什么值得做、命中哪个垂类、风险，以及两个老动作。 */
function EntryCard({ row, saved, onSave, onUse, showTier = false }: {
  row: RadarEntry;
  saved: boolean;
  onSave: () => void;
  onUse: () => void;
  /** 已经按档分组时不必在每张卡上重复档位标签 */
  showTier?: boolean;
}) {
  return (
    <article className={cx('card')}>
      <div className={cx('cardHead')}>
        <div className={cx('cardMain')}>
          <a className={cx('title')} href={row.url || undefined} target="_blank" rel="noreferrer"
            title={row.title}>{row.title}</a>
          <div className={cx('meta')}>
            {showTier && (
              <span className={cx('tierBadge', scoreTone(row.score))}>{row.tier.label}</span>
            )}
            <span className={cx('plat')}>{row.platform_label || row.platform}</span>
            <span className={cx('rising', row.rising.startsWith('↑') && 'risingUp')}>{row.rising}</span>
            {row.hot && <span className={cx('hot')}>热度 {row.hot}</span>}
            {row.rising_detail.known && row.rising_detail.age_seconds !== undefined
              && <span className={cx('age')}>首次出现于 {relativeAge(row.rising_detail.age_seconds)}前</span>}
            {row.also_on.length > 0 && (
              <span className={cx('also')}>另有 {row.also_on.map((p) => p.label).join('、')}</span>
            )}
            <span className={cx('scoreNum')} title="值得度 = 相关性 × 上升 × 可做性 × 风险">
              值得度 {row.score}
            </span>
          </div>
          <div className={cx('tags')}>
            {row.categories.map((category) => (
              <span key={category.id} className={cx('tag')} title={category.hits.join('、')}>
                {category.label}
              </span>
            ))}
            {row.custom_hits.map((hit) => (
              <span key={hit} className={cx('tag', 'tagCustom')}>自选词：{hit}</span>
            ))}
            {row.risk && (
              <span className={cx('tag', 'tagRisk')} title={row.risk.reason}>{row.risk.label}</span>
            )}
          </div>
          <div className={cx('why')}>{row.why}</div>
        </div>
      </div>
      <div className={cx('cardActions')}>
        <button className={cx('btn btn-sm')} onClick={onSave} disabled={saved}
          aria-label={saved ? `已收藏：${row.title}` : `收藏选题：${row.title}`}>
          {saved ? <IconCheck size={14} /> : <IconBookmark size={14} />}
          {saved ? '已收藏' : '收藏'}
        </button>
        <button className={cx('btn btn-sm')} onClick={onUse} aria-label={`AI 做成内容：${row.title}`}>
          <AiMark /> 做成内容
        </button>
      </div>
    </article>
  );
}

/**
 * 实验版出错时不能把人卡在这里：它是由原版页切换进来的，崩溃时必须留一条回去的路。
 */
class LabBoundary extends Component<{ children: ReactNode; onGoClassic: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={cx('page-scroll radarLab')}>
        <div className={cx('notice', 'noticeError')} role="alert">
          实验版这一屏出错了，原版热点雷达不受影响。
          <button className={cx('inline')} onClick={() => { this.setState({ failed: false }); this.props.onGoClassic(); }}>
            回到原版雷达 →
          </button>
        </div>
      </div>
    );
  }
}

export default function RadarLabPage(props: RadarLabPageProps) {
  return <LabBoundary onGoClassic={props.onGoClassic}><RadarLabPanel {...props} /></LabBoundary>;
}

function RadarLabPanel({ persona, onUseTopic, onGoClassic }: RadarLabPageProps) {
  const [categories, setCategories] = useState<RadarCategory[]>([]);
  const [prefs, setPrefs] = useState<RadarPrefs>(EMPTY_PREFS);
  const [feed, setFeed] = useState<RadarFeed | null>(null);
  const [tab, setTab] = useState<Tab>('opportunities');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [saved, setSaved] = useState<Set<string>>(new Set());
  // 没配垂类时按画像猜一份建议，省得首屏全是影视/财经这类不相干的。
  const [suggested, setSuggested] = useState<string[]>([]);
  const [applying, setApplying] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState(0);
  const alive = useRef(true);
  const requestId = useRef(0);
  // 首屏几个数据源并发采集，容易撞上「采集器正在工作」；自动补一次，用户不用手点刷新。
  const retries = useRef(0);
  const retryTimer = useRef<number | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    };
  }, []);

  const loadFeed = useCallback((refresh: boolean) => {
    const id = ++requestId.current;
    setLoading(true);
    setError('');
    fetchRadarFeed(persona, refresh)
      .then((data) => {
        if (!alive.current || requestId.current !== id) return;
        setFeed(data);
        setRefreshedAt(Date.now());
        const busy = data.warnings.some((warning) => warning.includes('正在工作'));
        if (busy && retries.current < 2) {
          retries.current += 1;
          retryTimer.current = window.setTimeout(() => loadFeed(false), 1500);
        } else {
          retries.current = 0;
        }
      })
      .catch((e: unknown) => {
        if (alive.current && requestId.current === id) {
          setError(e instanceof Error ? e.message : '雷达加载失败，请稍后重试。');
        }
      })
      .finally(() => { if (alive.current && requestId.current === id) setLoading(false); });
  }, [persona]);

  // 画像换了就重新取：每个画像有自己的一份垂类偏好，不能串。
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    Promise.all([
      fetchRadarCategories(),
      persona ? fetchRadarPrefs(persona) : Promise.resolve(EMPTY_PREFS),
    ])
      .then(([rows, loaded]) => {
        if (cancelled) return;
        setCategories(rows);
        setPrefs(loaded);
        loadFeed(false);
        if (persona && loaded.categories.length === 0) {
          // 只给建议，不替用户改配置；点「采用」才写盘。
          suggestRadarCategories(persona).then((ids) => {
            if (!cancelled) setSuggested(ids.slice(0, 6));
          }).catch(() => { /* 建议只是锦上添花，失败就算了 */ });
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : '实验版雷达加载失败。');
          setLoading(false);
        }
      });
    return () => { cancelled = true; };
  }, [persona, loadFeed]);

  const categoryLabel = useMemo(() => {
    const map = new Map(categories.map((c) => [c.id, c.label]));
    return (id: string) => map.get(id) || id;
  }, [categories]);

  /** 采用建议的垂类：写盘成功后再拉一次数据，让列表立刻变成「我的机会」。 */
  const applySuggested = async () => {
    if (!persona || applying) return;
    setApplying(true);
    try {
      const next = await saveRadarPrefs(persona, { categories: suggested });
      setPrefs(next);
      setSuggested([]);
      loadFeed(false);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '应用建议失败，请手动选。');
    } finally {
      setApplying(false);
    }
  };

  const save = async (row: RadarEntry) => {
    const key = row.url || row.title;
    if (saved.has(key)) return;
    try {
      await createIdea({ title: row.title, source: row.platform_label || '热点雷达（实验版）',
        source_url: row.url || '', status: 'pending' });
      setSaved((prev) => new Set(prev).add(key));
    } catch {
      setError('收藏失败，请稍后重试。');
    }
  };

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: 'opportunities', label: '我的机会', count: feed?.counts.opportunities ?? 0 },
    { key: 'vertical', label: '垂类信号', count: feed?.counts.vertical ?? 0 },
    { key: 'global', label: '全网热榜', count: feed?.counts.platforms ?? 0 },
  ];

  const rows = feed ? (tab === 'opportunities' ? feed.opportunities : tab === 'vertical' ? feed.vertical : []) : [];
  // 我的机会按档分组：32 分和 33 分之间没有真实差异，分组比精确名次诚实。
  const tierGroups = useMemo(() => {
    const order = ['a', 'b', 'c'];
    const map = new Map<string, RadarEntry[]>();
    for (const row of feed?.opportunities ?? []) {
      const key = order.includes(row.tier.key) ? row.tier.key : 'c';
      map.set(key, [...(map.get(key) ?? []), row]);
    }
    return order.filter((key) => map.has(key))
      .map((key) => ({ key, label: map.get(key)![0].tier.label, rows: map.get(key)! }));
  }, [feed]);
  // 后端比前端旧时，数据会“看起来不对”：少平台、少垂类源、采集撞车。明说，别让人怀疑功能本身。
  const backendGap = (() => {
    if (!feed) return '';
    const features = feed.features;
    if (!features) return '识别不到后端版本';
    const gaps: string[] = [];
    if ((features.queue ?? 0) < EXPECTED_FEATURES.queue) gaps.push('采集没有排队（会少几列平台）');
    if ((features.vertical_sources ?? 0) < EXPECTED_FEATURES.vertical_sources) {
      gaps.push(`垂类源只有 ${features.vertical_sources ?? 0} 个（应有 ${EXPECTED_FEATURES.vertical_sources} 个）`);
    }
    if ((features.categories ?? 0) < EXPECTED_FEATURES.categories) {
      gaps.push(`垂类只有 ${features.categories ?? 0} 个（应有 ${EXPECTED_FEATURES.categories} 个）`);
    }
    return gaps.join('、');
  })();
  const needsSetup = Boolean(persona) && prefs.categories.length === 0;

  return (
    <div className={cx('page-scroll radarLab')}>
      <div className={cx('head')}>
        <div className={cx('headMain')}>
          <button className={cx('back')} onClick={onGoClassic}>← 回到原版热点雷达</button>
          <h1 className={cx('title')}><IconFlask size={20} /> 实验版热点雷达 <Badge tone="progress">Beta</Badge></h1>
          <p className={cx('sub')}>
            按画像选垂类，只挑「正在涨、你能做」的。原版雷达一行没动，随时可以退回去。
          </p>
        </div>
        <div className={cx('headActions')}>
          <button className={cx('persona')} onClick={() => setSettingsOpen(true)} title="配置这个画像的垂类">
            {persona ? `当前画像：${persona}` : '未选择画像'} <IconChevron size={12} />
          </button>
          <Button variant="secondary" size="sm" icon={<IconRefresh size={14} />}
            onClick={() => loadFeed(true)} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </Button>
        </div>
      </div>

      {!persona && (
        <div className={cx('notice')} role="status">
          先在左上角选一个画像，雷达才知道该挑什么垂类。没有画像时只能看全网热榜。
        </div>
      )}
      {needsSetup && (
        <div className={cx('notice')} role="status">
          这个画像还没选垂类，所以现在看到的是全网热榜。
          {suggested.length > 0 && (
            <>
              <span>按画像建议关心：{suggested.map(categoryLabel).join('、')}</span>
              <button className={cx('inline')} disabled={applying} onClick={() => void applySuggested()}>
                {applying ? '正在应用…' : '采用这份建议 →'}
              </button>
            </>
          )}
          <button className={cx('inline')} onClick={() => setSettingsOpen(true)}>自己选 →</button>
        </div>
      )}
      {error && <div className={cx('notice', 'noticeError')} role="alert">{error}</div>}
      {/* 「采集器正在工作」是瞬态，页面会自动重试一次；不挂出来当错误。 */}
      {(feed?.warnings ?? []).filter((warning) => !warning.includes('正在工作')).map((warning) => (
        <div key={warning} className={cx('notice', 'noticeWarn')} role="status">{warning}</div>
      ))}
      {backendGap && (
        <div className={cx('notice', 'noticeWarn')} role="status">
          <span>这个 FollvKit 进程还是旧代码：{backendGap}。重启 FollvKit 后这些都会生效。</span>
        </div>
      )}
      {feed && !feed.history.ready && (
        <div className={cx('notice')} role="status">
          这个画像还没有历史采样，暂时按「在榜 + 垂类命中」排序；过几轮刷新就能算出谁在往上爬。
        </div>
      )}

      <div className={cx('tabs')} role="tablist">
        {tabs.map((item) => (
          <button key={item.key} role="tab" aria-selected={tab === item.key}
            className={cx('tab', tab === item.key && 'tabOn')} onClick={() => setTab(item.key)}>
            {item.label}
            <span className={cx('tabCount')}>{item.count}</span>
          </button>
        ))}
        <span className={cx('spacer')} />
        {refreshedAt > 0 && (
          <span className={cx('stamp')}>
            上次刷新 {new Date(refreshedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
            {feed && ` · 覆盖 ${feed.counts.platforms} 个平台`}
          </span>
        )}
      </div>

      {loading && !feed && <div className={cx('empty')} role="status">正在整理热点…</div>}

      {tab === 'opportunities' && (
        <div className={cx('list')}>
          {!loading && rows.length === 0 && (
            <div className={cx('empty')}>
              {needsSetup
                ? '选了垂类之后，这里会列出命中你方向的、正在上涨的热点。'
                : '暂时没有符合条件的条目。换个垂类、或点右上角刷新再试。'}
            </div>
          )}
          {tierGroups.map((group) => (
            <section key={group.key} className={cx('tier')} aria-label={group.label}>
              <h2 className={cx('tierHead')}>
                <span className={cx('tierDot', `tierDot-${group.key}`)} aria-hidden="true" />
                {group.label}
                <span className={cx('tierCount')}>{group.rows.length}</span>
              </h2>
              {group.rows.map((row) => (
                <EntryCard key={`${row.platform}:${row.id}:${row.title}`} row={row}
                  saved={saved.has(row.url || row.title)}
                  onSave={() => void save(row)}
                  onUse={() => onUseTopic(row.title, {
                    source: row.platform_label || row.platform,
                    sourceUrl: row.url,
                    platform: row.platform,
                    note: row.why,
                    persona,
                  })} />
              ))}
            </section>
          ))}
        </div>
      )}

      {tab === 'vertical' && (
        <div className={cx('list')}>
          {!loading && rows.length === 0 && (
            <div className={cx('empty')}>
              {needsSetup
                ? '选了垂类之后，这里会列出命中你方向的、正在上涨的热点。'
                : '暂时没有符合条件的条目。换个垂类、或点右上角刷新再试。'}
            </div>
          )}
          {rows.map((row) => (
            <EntryCard key={`${row.platform}:${row.id}:${row.title}`} row={row} showTier
              saved={saved.has(row.url || row.title)}
              onSave={() => void save(row)}
              onUse={() => onUseTopic(row.title, {
                source: row.platform_label || row.platform,
                sourceUrl: row.url,
                platform: row.platform,
                note: row.why,
                persona,
              })} />
          ))}
        </div>
      )}

      {tab === 'global' && (
        <div className={cx('grid')}>
          {(feed?.global ?? []).length === 0 && !loading && (
            <div className={cx('empty')}>还没有拿到任何平台的热榜。</div>
          )}
          {(feed?.global ?? []).map((view) => (
            <section key={view.platform} className={cx('col')} aria-label={`${view.label}热榜`}>
              <header className={cx('colHead')}>
                <span>{view.label}</span>
                <small>{view.items.length}</small>
              </header>
              {view.items.map((row, index) => (
                <div key={`${view.platform}:${row.id}`} className={cx('colItem')}>
                  <span className={cx('rank', index < 3 && 'rankTop')}>{index + 1}</span>
                  <a className={cx('colTitle')} href={row.url || undefined} target="_blank" rel="noreferrer"
                    title={row.title}>{row.title}</a>
                  {row.categories.length > 0 && <span className={cx('colTag')}>{row.categories[0].label}</span>}
                  <button className={cx('colUse')} title="做成内容" aria-label={`AI 做成内容：${row.title}`}
                    onClick={() => onUseTopic(row.title, {
                      source: row.platform_label || view.label || row.platform,
                      sourceUrl: row.url,
                      platform: row.platform,
                      persona,
                    })}><AiMark /></button>
                </div>
              ))}
            </section>
          ))}
        </div>
      )}

      <section className={cx('about')}>
        <button className={cx('aboutToggle')} onClick={() => setAboutOpen((v) => !v)}
          aria-expanded={aboutOpen}>
          <IconChevron size={13} /> 关于实验版热点雷达
        </button>
        {aboutOpen && (
          <div className={cx('aboutBody')}>
            <p><b>它在回答什么：</b>不是「全网有什么」，而是「今天哪 1-2 条值得我这个号做」。</p>
            <ul>
              <li><b>值得度</b> = 相关性 × 上升 × 可做性 × 风险。每条卡片下面那行灰字就是算它的依据。</li>
              <li><b>相关性</b>：标题命中你在「选垂类」里勾的方向。没勾就按全网算。</li>
              <li><b>上升</b>：平台只给当前排名，所以靠 FollvKit 每轮取数时记一笔历史，6 小时内的名次变化就是「还来不来得及做」。</li>
              <li><b>可做性</b>：垂类文章有原文可引用，比榜单里只有标题更实用。</li>
              <li><b>风险</b>：灾难、伤亡、案件类会被标红；在设置里可以选「直接隐藏」。</li>
              <li><b>数据来源</b>：微博/抖音/知乎/头条/百度/ B 站热榜（与原版共用同一次采集，不额外打上游）+ IT之家、量子位等 RSS。</li>
              <li><b>不花 token</b>：归类、打分、上升都是本地规则计算，调模型只发生在你点「做成内容」之后。</li>
              <li><b>怎么退回去</b>：原版热点雷达没有改动；这个页面的偏好在 <code>profiles/&lt;画像&gt;/radar.json</code>，历史在 <code>outputs/_radar_history.json</code>，删掉即还原。</li>
            </ul>
          </div>
        )}
      </section>

      {settingsOpen && (
        <PrefsDrawer
          persona={persona}
          categories={categories}
          prefs={prefs}
          onClose={() => setSettingsOpen(false)}
          onSaved={(next) => {
            setPrefs(next);
            setSettingsOpen(false);
            loadFeed(false);
          }}
          labelOf={categoryLabel}
        />
      )}
    </div>
  );
}

interface PrefsDrawerProps {
  persona: string;
  categories: RadarCategory[];
  prefs: RadarPrefs;
  onClose: () => void;
  onSaved: (prefs: RadarPrefs) => void;
  labelOf: (id: string) => string;
}

/** 悬类设置：多选垂类 + 自选词 + 排除词 + 风险等级。 */
function PrefsDrawer({ persona, categories, prefs, onClose, onSaved, labelOf }: PrefsDrawerProps) {
  const [selected, setSelected] = useState<string[]>(prefs.categories);
  const [extra, setExtra] = useState(prefs.extra_keywords.join('，'));
  const [exclude, setExclude] = useState(prefs.exclude_keywords.join('，'));
  const [risk, setRisk] = useState(prefs.risk);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [suggesting, setSuggesting] = useState(false);
  const [suggested, setSuggested] = useState<string[]>([]);

  const toggle = (id: string) => setSelected((prev) =>
    prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);

  const splitTerms = (value: string) => value
    .split(/[,，、\s]+/).map((term) => term.trim()).filter(Boolean).slice(0, 60);

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const next = await saveRadarPrefs(persona, {
        categories: selected,
        extra_keywords: splitTerms(extra),
        exclude_keywords: splitTerms(exclude),
        risk,
      });
      onSaved(next);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '保存失败，请稍后重试。');
    } finally {
      setSaving(false);
    }
  };

  const suggest = async () => {
    setSuggesting(true);
    setError('');
    try {
      const rows = await suggestRadarCategories(persona);
      setSuggested(rows.map(labelOf));
      const known = new Set(categories.map((c) => c.id));
      setSelected((prev) => [...new Set([...prev, ...rows.filter((id) => known.has(id))])]);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '读取画像失败。');
    } finally {
      setSuggesting(false);
    }
  };

  return (
    <Drawer open onClose={onClose} title={`${persona || '未选择画像'} · 雷达偏好`}
      description="这份配置只属于当前画像。换画像后雷达会换成另一份。"
      footer={(
        <div className={cx('drawerFooter')}>
          <Button variant="secondary" size="sm" onClick={onClose}>取消</Button>
          <Button size="sm" onClick={() => void submit()} disabled={saving || !persona}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      )}>
      {!persona && <div className={cx('notice')}>先选一个画像再配置。</div>}
      {error && <div className={cx('notice', 'noticeError')} role="alert">{error}</div>}

      <div className={cx('field')}>
        <div className={cx('fieldHead')}>
          <span>关心哪些垂类</span>
          <button className={cx('inline')} onClick={() => void suggest()} disabled={suggesting || !persona}>
            {suggesting ? '正在读画像…' : '从画像猜一下'}
          </button>
        </div>
        {suggested.length > 0 && (
          <p className={cx('fieldHint')}>已按画像预选：{suggested.join('、')}。不合适的点掉即可。</p>
        )}
        <div className={cx('chips')}>
          {categories.map((category) => (
            <button key={category.id} className={cx('chip', selected.includes(category.id) && 'chipOn')}
              aria-pressed={selected.includes(category.id)} onClick={() => toggle(category.id)}
              title={category.hint || category.keywords.join('、')}>
              {category.label}
            </button>
          ))}
        </div>
        <p className={cx('fieldHint')}>不选 = 不做垂类过滤，全网热榜全部展示。</p>
      </div>

      <div className={cx('field')}>
        <div className={cx('fieldHead')}><span>额外关键词 / 关注的人</span></div>
        <input className={cx('input')} value={extra} onChange={(e) => setExtra(e.target.value)}
          placeholder="例如：豆包，剪映，某某明星（逗号或空格分隔）" />
        <p className={cx('fieldHint')}>
          词表覆盖不到的词写这里。垂类词永远匹配不到人名，所以做人物向内容时把关注的人名填进来最有效。
        </p>
      </div>

      <div className={cx('field')}>
        <div className={cx('fieldHead')}><span>不想看的词</span></div>
        <input className={cx('input')} value={exclude} onChange={(e) => setExclude(e.target.value)}
          placeholder="例如：股价，传闻" />
      </div>

      <div className={cx('field')}>
        <div className={cx('fieldHead')}><span>高风险话题（灾难/伤亡/案件）</span></div>
        <div className={cx('chips')}>
          <button className={cx('chip', risk === 'mark' && 'chipOn')} aria-pressed={risk === 'mark'}
            onClick={() => setRisk('mark')}>标红提醒</button>
          <button className={cx('chip', risk === 'hide' && 'chipOn')} aria-pressed={risk === 'hide'}
            onClick={() => setRisk('hide')}>直接隐藏</button>
        </div>
      </div>
    </Drawer>
  );
}
