import { AiMark } from './AiMark';
import { useState, useEffect, useRef } from 'react';
import {
  fetchTrends, fetchSchedule, fetchOutputs, fetchAccounts, fetchIdeas,
  fetchAnalyticsPlatforms, fetchAccountAnalytics,
} from '../lib/api';
import type {
  TrendGroup, ScheduleItem, OutputNode, AccountItem, Idea,
  AnalyticsPlatform, AccountAnalytics, AccountWhoami,
} from '../lib/api';
import type { Page } from './Sidebar';
import { getWhoamiCache, verifyStale } from '../lib/whoami';
import { readLatestTrendSnapshot, writeTrendSnapshot } from '../lib/trendCache';
import ContentPanel from './ContentPanel';
import Badge from './ui/Badge';
import Button from './ui/Button';
import styles from './Dashboard.module.css';
import {
  IconFire, IconCalendar, IconOutputs, IconChat, IconAccounts,
  IconIdea, IconText, IconChevron,
} from './icons';

/** 大数格式化：12000 → 1.2万。 */
function fmtNum(n: number | null): string {
  if (n == null) return '—';
  const a = Math.abs(n);
  if (a >= 10000) return (n / 10000).toFixed(a >= 100000 ? 0 : 1) + '万';
  return String(n);
}
/** 增长量渲染信息：正=绿↑，负=红↓，0/缺失=不显示。 */
function growthInfo(n: number | null): { text: string; color: string } | null {
  if (n == null || n === 0) return null;
  return n > 0
    ? { text: `▲+${fmtNum(n)}`, color: 'var(--trend-up)' }
    : { text: `-${fmtNum(Math.abs(n))}`, color: 'var(--trend-down)' };
}

interface DashboardProps {
  persona: string;
  gatewayStatus: string;
  apiDirect: boolean;
  agentRuntime: string;
  onNavigate: (page: Page) => void;
  onUseTopic: (title: string) => void;
}

const STATUS_LABEL: Record<string, string> = { idea: '选题', draft: '草稿', scheduled: '待发', published: '已发' };

export default function DashboardPage({ persona, onNavigate, onUseTopic }: DashboardProps) {
  const [trends, setTrends] = useState<TrendGroup[]>([]);
  const [schedule, setSchedule] = useState<ScheduleItem[]>([]);
  const [outputs, setOutputs] = useState<OutputNode[]>([]);
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [ideas, setIdeas] = useState<Idea[]>([]);
  // 归因层：账号创作数据
  const [anaPlats, setAnaPlats] = useState<AnalyticsPlatform[]>([]);
  const [anaSel, setAnaSel] = useState('');
  const [anaData, setAnaData] = useState<Record<string, AccountAnalytics | 'loading' | 'error'>>(() => {
    try {
      const cache = JSON.parse(localStorage.getItem('follvkit_analytics') || '{}') as Record<string, AccountAnalytics | 'loading' | 'error'>;
      return Object.fromEntries(Object.entries(cache).filter(([platform, value]) =>
        value && typeof value === 'object' && value.platform === platform
        && typeof value.loggedIn === 'boolean'));
    } catch { return {}; }
  });
  const anaPending = useRef(new Set<string>());
  const [anaErrors, setAnaErrors] = useState<Record<string, string>>({});
  const [anaWin, setAnaWin] = useState<'last' | 'day' | 'week' | 'month' | 'year'>('week');
  // whoami 自愈：登录态以真实 profile 为准（与账号页共享 localStorage 缓存）
  const [whoamiMap, setWhoamiMap] = useState<Record<string, AccountWhoami>>(() => getWhoamiCache());
  // 与 AccountsPage 同款：卸载后不再触发 setState（whoami 每个平台要起浏览器，最慢数秒）
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  useEffect(() => {
    // 今日热点直接渲染雷达页留下的快照，两个页面共用同一份，
    // 谁都不会为「进来看看」而触发一次采集。
    const cached = readLatestTrendSnapshot();
    if (cached) setTrends(cached.groups);
    // 有快照就只显示，不自动采集：首页也不该替用户决定「要不要更新」。
    if (!cached) {
      fetchTrends(undefined, 6).then((d) => {
        setTrends(d.trends);
        writeTrendSnapshot(d.trends.map((g) => g.platform), d);
      }).catch(() => {});
    }
    fetchSchedule().then(setSchedule).catch(() => {});
    fetchOutputs().then(setOutputs).catch(() => {});
    fetchAccounts().then(setAccounts).catch(() => {});
    fetchIdeas().then(setIdeas).catch(() => {});
    fetchAnalyticsPlatforms().then((ps) => {
      setAnaPlats(ps);
      const cache = getWhoamiCache();
      const isLog = (p: AnalyticsPlatform) => p.loggedIn || !!cache[p.platform]?.loggedIn;
      const first = ps.find(isLog);
      if (first) setAnaSel((s) => s || first.platform);
      // 开页后台自愈：对非 API 式的归因平台真校验（whoami），刷新登录态；
      // B 站走 cookie、公众号走凭证/官方 API 判定，都不起浏览器。
      const API_BASED = new Set(['bilibili', 'wechat-oa']);
      verifyStale(ps.filter((p) => !API_BASED.has(p.platform)).map((p) => p.platform), {
        alive: () => aliveRef.current,
        onUpdate: (platform, r) => {
          setWhoamiMap((m) => ({ ...m, [platform]: r }));
          if (r.loggedIn) setAnaSel((s) => s || platform);
        },
      });
    }).catch(() => {});
  }, []);

  const runAna = (platform: string) => {
    setAnaSel(platform);
    if (anaPending.current.has(platform)) return;
    anaPending.current.add(platform);
    setAnaErrors((errors) => ({ ...errors, [platform]: '' }));
    setAnaData((d) => ({ ...d, [platform]: 'loading' }));
    fetchAccountAnalytics(platform)
      .then((r) => setAnaData((d) => {
        const next = { ...d, [platform]: r };
        const cache = Object.fromEntries(Object.entries(next).filter(([, value]) =>
          value && typeof value === 'object'));
        try { localStorage.setItem('follvkit_analytics', JSON.stringify(cache)); } catch { /* quota */ }
        return next;
      }))
      .catch((error: unknown) => {
        setAnaErrors((errors) => ({ ...errors, [platform]: error instanceof Error
          ? error.message : '抓取失败，请稍后重试' }));
        setAnaData((d) => ({ ...d, [platform]: 'error' as const }));
      })
      .finally(() => anaPending.current.delete(platform));
  };

  const hour = new Date().getHours();
  const greet = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  // 本地日期（与日历页 ymd 一致）：toISOString 是 UTC，会把「今天」错判成昨天/明天
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const upcoming = [...schedule]
    .filter((s) => s.date >= todayStr && s.status !== 'published')
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 5);
  const recent = outputs.slice(0, 5);
  // 五态里「灵感池」和「已定题」都还没开工，工作台的「待做选题」两列都算
  const pendingIdeas = ideas.filter((i) => i.status === 'pending' || i.status === 'shortlisted');
  const loggedIn = accounts.filter((a) => a.loggedIn).length;

  const stats: { label: string; value: string; page: Page; Icon: typeof IconChat }[] = [
    { label: '待做选题', value: String(pendingIdeas.length), page: 'ideas', Icon: IconIdea },
    { label: '待发排期', value: String(upcoming.length), page: 'calendar', Icon: IconCalendar },
    { label: '内容项目', value: String(outputs.length), page: 'outputs', Icon: IconOutputs },
    { label: '已登录账号', value: `${loggedIn}/${accounts.length}`, page: 'accounts', Icon: IconAccounts },
  ];

  return (
    <div className={`${styles.page} page-canvas`}>
      <header className={styles.hero}>
        <h1 className={styles.title}>{greet}</h1>
        <p className={styles.subtitle}>
          {persona ? `围绕「${persona}」，开始今天的创作。` : '把灵感变成作品，开始今天的创作。'}
          从热点到发布，一站式搞定今天的内容。
        </p>
      </header>

      {/* 概览数字 */}
      <div className={styles.stats}>
        {stats.map((s) => (
          <button key={s.label} className={styles.stat} onClick={() => onNavigate(s.page)}>
            <span className={styles.statIcon}><s.Icon size={16} /></span>
            <span className={styles.statValue}>{s.value}</span>
            <span className={styles.statLabel}>{s.label}</span>
          </button>
        ))}
      </div>

      <div className={styles.grid}>
        {/* 今日热点 */}
        <ContentPanel className={styles.card} label="今日热点列表" header={<div className={styles.cardHead}>
            <span><IconFire size={16} /> 今日热点</span>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('trends')}>热点雷达</Button>
          </div>}>
          {trends.length === 0 && <div className={styles.empty}>暂无热点，请到热点雷达查看数据源状态。</div>}
          {trends.map((g) => (
            <div key={g.platform} className={styles.trendGroup}>
              <div className={styles.trendPlat}>{g.label}{g.stale ? ' · 过期缓存' : ''}</div>
              {g.error && <div className={styles.empty}>{g.error.message}</div>}
              {g.ok && g.items.length === 0 && <div className={styles.empty}>采集成功，暂无热点</div>}
              {g.items.slice(0, 3).map((it, i) => (
                <div key={i} className={styles.trendItem} title={`${it.title}（点击做成内容）`}>
                  <span className={styles.trendTitle} onClick={() => onUseTopic(it.title)}><AiMark /> {it.title}</span>
                </div>
              ))}
            </div>
          ))}
        </ContentPanel>

        {/* 选题库 */}
        <ContentPanel className={styles.card} label="待做选题列表" header={<div className={styles.cardHead}>
            <span><IconIdea size={16} /> 选题库 · 待做</span>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('ideas')}>全部</Button>
          </div>}>
          {pendingIdeas.length === 0 && <div className={styles.empty}>还没攒选题，去热点雷达收藏几个吧</div>}
          {pendingIdeas.slice(0, 5).map((it) => (
            <div key={it.id} className={styles.listItem} onClick={() => onUseTopic(it.title)} title="AI 做成内容"><AiMark />
              <span className={styles.listTitle}>{it.title}</span>
              {it.source && <Badge tone="neutral">{it.source}</Badge>}
            </div>
          ))}
        </ContentPanel>

        {/* 近期排期 */}
        <ContentPanel className={styles.card} label="近期排期列表" header={<div className={styles.cardHead}>
            <span><IconCalendar size={16} /> 近期排期</span>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('calendar')}>日历</Button>
          </div>}>
          {upcoming.length === 0 && <div className={styles.empty}>暂无排期，去日历安排一条吧</div>}
          {upcoming.map((s) => (
            <div key={s.id} className={styles.listItem} onClick={() => onNavigate('calendar')}>
              <span className={styles.listDate}>{s.date.slice(5)}</span>
              <span className={styles.listTitle}>{s.platform ? `[${s.platform}] ` : ''}{s.title}</span>
              <Badge tone="neutral">{STATUS_LABEL[s.status] || s.status}</Badge>
            </div>
          ))}
        </ContentPanel>

        {/* 最近产物 */}
        <ContentPanel className={styles.card} label="最近产物列表" header={<div className={styles.cardHead}>
            <span><IconOutputs size={16} /> 最近产物</span>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('outputs')}>内容</Button>
          </div>}>
          {recent.length === 0 && <div className={styles.empty}>还没有产物，去创作页新建或用 Skill 起草第一条吧</div>}
          {recent.map((g) => (
            <div key={g.name} className={styles.listItem} onClick={() => onNavigate('outputs')}>
              <span className={styles.listTitle}>{g.meta?.title || g.name}</span>
              <Badge tone="neutral">{g.meta?.platform || (g.type === 'dir' ? `${g.fileCount ?? 0} 文件` : '单文件')}</Badge>
            </div>
          ))}
        </ContentPanel>

        {/* 创作数据（归因层）：选平台自动拉取登录账号的粉丝/获赞/关注 + 多窗口增长 + 近7日环比 + 最新笔记 */}
        <ContentPanel className={styles.cardWide} label="创作数据" header={<div className={styles.cardHead}>
            <span><IconAccounts size={16} /> 创作数据</span>
            {anaSel && anaData[anaSel] && anaData[anaSel] !== 'loading' && (
              <Button variant="ghost" size="sm" onClick={() => runAna(anaSel)}>刷新</Button>
            )}
          </div>}>
          {(() => {
            const logged = anaPlats.filter((p) => p.loggedIn || whoamiMap[p.platform]?.loggedIn);
            if (anaPlats.length === 0) return <div className={styles.empty}>加载中 / 需配置代理</div>;
            if (logged.length === 0) {
              return (
                <div className={styles.empty} onClick={() => onNavigate('accounts')} style={{ cursor: 'pointer' }}>
                  去账号页登录后，这里看各平台粉丝 / 获赞 / 关注、增长趋势与最新笔记 →
                </div>
              );
            }
            const d = anaSel ? anaData[anaSel] : undefined;
            const WIN: [typeof anaWin, string][] = [
              ['last', '较上次'], ['day', '较昨日'], ['week', '较上周'], ['month', '较上月'], ['year', '较去年'],
            ];
            return (
              <>
                <div className={styles.anaPlats}>
                  {logged.map((p) => (
                    <button key={p.platform} className={[styles.anaChip, anaSel === p.platform ? styles.anaChipOn : ''].filter(Boolean).join(' ')}
                      onClick={() => runAna(p.platform)}>{p.name}</button>
                  ))}
                </div>
                {!d && <div className={styles.empty}>点上方平台查看该账号数据</div>}
                {d === 'loading' && (
                  <div className={styles.loading} style={{ padding: '28px 0' }}><span className={styles.spinner} />抓取中…正在校验登录态并读取平台数据</div>
                )}
                {d === 'error' && (
                  <div className={styles.empty} style={{ color: 'var(--red)' }}>{anaErrors[anaSel] || '抓取失败，请稍后重试'}；点平台重试</div>
                )}
                {d && d !== 'loading' && d !== 'error' && (!d.loggedIn ? (
                  <div className={styles.empty} onClick={() => onNavigate('accounts')} style={{ cursor: 'pointer' }}>
                    该平台登录态已失效，去账号页重登 →
                  </div>
                ) : (
                  <div className={styles.anaBody}>
                    {d.warning && <div className={styles.empty} role="status" style={{ gridColumn: '1 / -1' }}>{d.warning}</div>}
                    {/* 概览 + 增长对比 */}
                    <div className={styles.anaCol}>
                      <div className={styles.anaId}>{d.nickname ? `@${d.nickname}` : d.name}</div>
                      <div className={styles.anaOverview}>
                        {([['粉丝', 'followers'], ['获赞', 'likes'], ['关注', 'following']] as const).map(([label, key]) => {
                          const w = d.growth?.[anaWin] ?? null;
                          const g = w ? growthInfo(w[key as 'followers' | 'likes']) : null;
                          return (
                            <div key={key} className={styles.anaStat}>
                              <div className={styles.anaStatValue}>{fmtNum(d[key])}</div>
                              <div className={styles.anaStatLabel}>{label}</div>
                              {g ? <div className={styles.anaStatDelta} style={{ color: g.color }}>{g.text}</div>
                                 : <div className={styles.anaMuted}>—</div>}
                            </div>
                          );
                        })}
                      </div>
                      <div className={styles.anaWins}>
                        {WIN.map(([k, lab]) => (
                          <button key={k} className={[styles.anaWin, anaWin === k ? styles.anaWinOn : ''].filter(Boolean).join(' ')}
                            onClick={() => setAnaWin(k)}>{lab}</button>
                        ))}
                      </div>
                      <div className={styles.anaNote}>
                        {d.growth?.[anaWin]?.since_days != null
                          ? `对比 ${d.growth[anaWin]!.since_days} 天前的快照`
                          : '暂无该时段历史快照，多刷新几次即可积累对比'}
                      </div>
                    </div>

                    {/* 近7日平台指标 + 环比 */}
                    <div className={styles.anaCol}>
                      <div className={styles.anaSub}>近 7 日 · 环比</div>
                      {(d.metrics ?? []).length === 0 ? (
                        <div className={styles.empty}>该平台未提供近 7 日指标</div>
                      ) : (
                        <div className={styles.anaMetrics}>
                          {(d.metrics ?? []).map((m) => {
                            const vs = m.vs ?? '';
                            const up = vs.startsWith('+');
                            const has = vs && vs !== '-';
                            return (
                              <div key={m.label} className={styles.anaMetric}>
                                <div className={styles.anaMetricValue}>{m.value}</div>
                                <div className={styles.anaMetricLabel}>{m.label}</div>
                                {has && <div className={styles.anaMetricVs} style={{ color: up ? 'var(--trend-up)' : 'var(--trend-down)' }}>环比{vs}</div>}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* 最新笔记（可点进原文） */}
                    <div className={styles.anaCol}>
                      <div className={styles.anaSub}>最新笔记</div>
                      {(d.notes ?? []).length === 0 ? (
                        <div className={styles.empty}>该账号暂无可读取的已发布笔记</div>
                      ) : (
                        <div className={styles.anaNotes}>
                          {(d.notes ?? []).slice(0, 6).map((n, i) => (
                            <a key={i} className={styles.anaNoteRow} href={n.url} target="_blank" rel="noreferrer" title={n.title}>
                              {n.cover
                                ? <img className={styles.anaNoteCover} src={n.cover} alt="" referrerPolicy="no-referrer" />
                                : <span className={styles.anaNoteCoverPh}><IconText size={16} /></span>}
                              <span className={styles.anaNoteMain}>
                                <span className={styles.anaNoteTitle}>{n.title || '(无标题)'}</span>
                                {n.stat && <span className={styles.anaNoteStat}>{n.stat}</span>}
                              </span>
                              <span className={styles.anaNoteGo}><IconChevron size={13} /></span>
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </>
            );
          })()}
        </ContentPanel>
      </div>
    </div>
  );
}
