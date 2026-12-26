import { useCallback, useEffect, useMemo, useState } from 'react';
import styles from './MediaLibraryPage.module.css';
import { fetchMediaLibrary, mediaUrl } from '../lib/api';
import type { MediaLibraryItem, MediaLibraryProject, MediaSource } from '../lib/api';
import {
  EMPTY_MEDIA_FILTERS, aspectOptionsOf, matchesMediaFilters, sortForUsage, summarizeUsage,
} from '../lib/mediaLibrary';
import {
  IconCheck, IconFolder, IconInbox, IconRefresh, IconSearch, IconVideo, IconX,
} from './icons';
import Button from './ui/Button';
import Badge from './ui/Badge';
import Card from './ui/Card';
import EmptyState from './ui/EmptyState';
import Skeleton from './ui/Skeleton';
import type { ContentStatus } from '../types/content';
import { STATUS_LABEL, STATUS_TONE, platformLabel } from '../types/content';

/** 来源：谁把这个文件放进来的。来源未标注就如实说，不猜。 */
const SOURCE_LABEL: Record<MediaSource, string> = {
  user: '用户上传',
  skills: '技能生成',
  unknown: '来源未标注',
};
const SOURCE_ORDER: MediaSource[] = ['user', 'skills', 'unknown'];
const SOURCE_TONE: Record<MediaSource, string> = {
  user: styles.roleUploaded,
  skills: styles.roleCover,
  unknown: '',
};

const KIND_OPTIONS = [
  { value: 'all', label: '全部类型' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
] as const;

/** 收起状态下每个内容最多露出的缩略图数量 */
const COLLAPSED_COUNT = 6;

function formatSize(bytes: number) {
  if (!bytes) return '—';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function formatDate(ts: number) {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return d.getFullYear() === new Date().getFullYear() ? date : `${d.getFullYear()}-${date}`;
}
const statusOf = (s: string): ContentStatus =>
  (Object.keys(STATUS_LABEL) as ContentStatus[]).includes(s as ContentStatus) ? (s as ContentStatus) : 'unknown';

/**
 * 媒体库：所有内容的图片和视频按内容分组聚合。
 * 搜索与筛选沿用内容页的工具栏规格（同样的搜索框、下拉、计数位置）。
 */
export default function MediaLibraryPage({
  onOpenContent,
  embedded = false,
}: {
  onOpenContent?: (id: string) => void;
  embedded?: boolean;
}) {
  const [projects, setProjects] = useState<MediaLibraryProject[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video'>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | MediaSource>('all');
  const [aspectFilter, setAspectFilter] = useState('all');
  /** 使用情况：只看被内容选用的，或只看没被任何内容引用的（可清理候选） */
  const [usageFilter, setUsageFilter] = useState<'all' | 'used' | 'unused'>('all');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [preview, setPreview] = useState<MediaLibraryItem | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    fetchMediaLibrary()
      .then((data) => { setProjects(data.projects); setTotal(data.total); })
      .catch((err) => setError(err instanceof Error ? err.message : '媒体库读取失败'))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPreview(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [preview]);

  const filtersActive = kindFilter !== 'all' || sourceFilter !== 'all'
    || aspectFilter !== 'all' || usageFilter !== 'all' || query.trim() !== '';
  const resetFilters = () => {
    setQuery(''); setKindFilter('all'); setSourceFilter('all');
    setAspectFilter('all'); setUsageFilter('all');
  };

  const filters = useMemo(() => ({
    ...EMPTY_MEDIA_FILTERS,
    query,
    kind: kindFilter,
    source: sourceFilter,
    aspect: aspectFilter,
    usage: usageFilter,
  }), [query, kindFilter, sourceFilter, aspectFilter, usageFilter]);

  /** 命中规则见 matchesMediaFilters：关键词命中所属内容标题时整组保留。 */
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects
      .map((project) => {
        const titleHit = Boolean(q) && project.title.toLowerCase().includes(q);
        const items = project.items.filter((item) => matchesMediaFilters(item, filters, titleHit));
        return { ...project, items: sortForUsage(items, usageFilter) };
      })
      .filter((project) => project.items.length > 0);
  }, [projects, filters, query, usageFilter]);

  const shownCount = visible.reduce((sum, project) => sum + project.items.length, 0);

  /** 全库未被任何内容引用的素材：技能产物堆积时最先要看的数字 */
  const { unused: unusedCount, unusedBytes: unusedSize } = useMemo(
    () => summarizeUsage(projects.flatMap((project) => project.items)),
    [projects],
  );

  /** 画幅筛选的选项来自实际数据，避免出现一堆空选项 */
  const aspectOptions = useMemo(
    () => aspectOptionsOf(projects.flatMap((project) => project.items)),
    [projects],
  );

  return (
    <div className={embedded ? styles.embedded : `${styles.page} page-canvas`}>
      <header className={styles.head}>
        <div>
          {!embedded && <h1 className={styles.heading}>媒体库</h1>}
          <p className={styles.subheading}>
            {projects.length} 篇内容 · {total} 个素材，按内容分组聚合；文件仍存在各自项目里
            {unusedCount > 0 && (
              <>
                {' · '}
                <button type="button" className={styles.unusedLink}
                  onClick={() => setUsageFilter(usageFilter === 'unused' ? 'all' : 'unused')}>
                  {unusedCount} 个未被选用（{formatSize(unusedSize)}）
                </button>
              </>
            )}
          </p>
        </div>
        <div className={styles.headActions}>
          <Button variant="ghost" size="sm" icon={<IconRefresh size={15} />} onClick={load} disabled={loading}>
            刷新
          </Button>
        </div>
      </header>

      {error && <div role="alert" className={styles.error}>{error}</div>}

      <div className={styles.toolbar}>
        <label className={styles.search}>
          <IconSearch size={15} />
          <input
            value={query}
            placeholder="搜索文件名或内容标题"
            aria-label="搜索素材"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select className={styles.select} aria-label="按类型筛选" value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value as typeof kindFilter)}>
          {KIND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <select className={styles.select} aria-label="按来源筛选" value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value as 'all' | MediaSource)}>
          <option value="all">全部来源</option>
          {SOURCE_ORDER.map((source) => (
            <option key={source} value={source}>{SOURCE_LABEL[source]}</option>
          ))}
        </select>
        <select className={styles.select} aria-label="按画幅筛选" value={aspectFilter}
          onChange={(e) => setAspectFilter(e.target.value)}>
          <option value="all">全部画幅</option>
          {aspectOptions.map((aspect) => <option key={aspect} value={aspect}>{aspect}</option>)}
        </select>
        <select className={styles.select} aria-label="按使用情况筛选" value={usageFilter}
          onChange={(e) => setUsageFilter(e.target.value as typeof usageFilter)}>
          <option value="all">全部使用情况</option>
          <option value="used">已被内容选用</option>
          <option value="unused">未被选用{unusedCount > 0 ? `（${unusedCount}）` : ''}</option>
        </select>
        <span className={styles.count}>{shownCount} / {total}</span>
      </div>

      {loading ? (
        <Card padded={false} className={styles.listCard}>
          <Skeleton variant="list" lines={4} />
        </Card>
      ) : visible.length === 0 ? (
        <Card padded={false} className={styles.listCard}>
          {usageFilter === 'unused' && projects.length > 0 ? (
            // 区分两种情况：真的没有未使用素材（好消息），
            // 还是叠加了别的筛选才为空（那就该提示放宽条件）。
            unusedCount === 0 ? (
              <EmptyState
                icon={<IconCheck size={22} />}
                title="所有素材都在使用中"
                description="没有未被任何内容引用的文件，暂时不需要清理。"
                action={<Button variant="secondary" onClick={resetFilters}>返回全部素材</Button>}
              />
            ) : (
              <EmptyState
                icon={<IconInbox size={22} />}
                title="这个条件下没有未使用的素材"
                description={`全库还有 ${unusedCount} 个未使用素材，放宽筛选就能看到。`}
                action={<Button variant="secondary" onClick={resetFilters}>重置筛选</Button>}
              />
            )
          ) : (
            <EmptyState
              icon={<IconInbox size={22} />}
              title={projects.length ? '没有符合条件的素材' : '还没有素材'}
              description={projects.length
                ? '换个关键词或筛选条件试试。'
                : '先在内容里上传图片或视频，或让技能生成后再回来。'}
              action={filtersActive
                ? <Button variant="secondary" onClick={resetFilters}>重置筛选</Button>
                : undefined}
            />
          )}
        </Card>
      ) : (
        <div className={styles.groups}>
          {visible.map((project) => {
            const open = expanded === project.id;
            const shown = open ? project.items : project.items.slice(0, COLLAPSED_COUNT);
            const status = statusOf(project.status);
            const toggle = () => setExpanded(open ? null : project.id);
            return (
              <Card key={project.id} padded={false} className={styles.group}>
                {/*
                  整行可点用于鼠标操作；但不能把 role="button" 放在这一行上——
                  它内部还有「去编辑」按钮，会形成嵌套交互控件（屏幕阅读器与自动化都会误判）。
                  键盘可达性交给右侧真正的「展开/收起」按钮。
                */}
                <div className={styles.groupHead} onClick={toggle}>
                  <div className={styles.groupTitle}>
                    <span className={styles.groupName}>{project.title}</span>
                    <span className={styles.meta}>
                      {project.platform && (
                        <span className={styles.tag}>{platformLabel(project.platform)}</span>
                      )}
                      {project.status && <Badge tone={STATUS_TONE[status]} dot>{STATUS_LABEL[status]}</Badge>}
                      <span>{project.items.length} 个素材</span>
                      {project.updated ? <span>· {formatDate(project.updated)}</span> : null}
                    </span>
                  </div>
                  <div className={styles.groupActions} onClick={(e) => e.stopPropagation()}>
                    {onOpenContent && (
                      <Button variant="ghost" size="sm" icon={<IconFolder size={15} />}
                        onClick={() => onOpenContent(project.id)}>去编辑</Button>
                    )}
                    <button type="button" className={styles.toggle} onClick={toggle} aria-expanded={open}>
                      {open ? '收起' : '展开'}
                    </button>
                  </div>
                </div>
                <div className={styles.thumbs}>
                  {shown.map((item) => (
                    <button
                      type="button"
                      key={item.path}
                      className={[styles.thumb, item.inContent ? '' : styles.thumbUnused].filter(Boolean).join(' ')}
                      onClick={() => setPreview(item)}
                      title={`${item.path} · ${formatSize(item.size)}`}
                      aria-label={[item.name, SOURCE_LABEL[item.source], item.aspect, item.isCover ? '封面' : '']
                        .filter(Boolean).join('，')}
                    >
                      {item.kind === 'image'
                        ? <img src={mediaUrl(item.path)} alt="" loading="lazy" />
                        : (
                          <span className={styles.video}>
                            <IconVideo size={18} />
                            <span>{item.name}</span>
                          </span>
                        )}
                      <span className={[styles.role, SOURCE_TONE[item.source]].filter(Boolean).join(' ')}>
                        {SOURCE_LABEL[item.source]}
                      </span>
                      {item.aspect && <span className={styles.aspect}>{item.aspect}</span>}
                      {item.isCover && <span className={styles.coverMark}>封面</span>}
                    </button>
                  ))}
                  {!open && project.items.length > shown.length && (
                    <button type="button" className={styles.more} onClick={() => setExpanded(project.id)}>
                      +{project.items.length - shown.length}
                    </button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {preview && (
        <div className={styles.previewMask} onClick={() => setPreview(null)}>
          <div
            className={styles.preview}
            role="dialog"
            aria-modal="true"
            aria-label={preview.name}
            onClick={(e) => e.stopPropagation()}
          >
            <header className={styles.previewHead}>
              <div>
                <b>{preview.name}</b>
                <div className={styles.previewMeta}>
                  {preview.path} · {formatSize(preview.size)} · {SOURCE_LABEL[preview.source]}
                  {preview.aspect ? ` · ${preview.aspect}` : ''}
                  {preview.isCover ? ' · 封面' : ''}
                </div>
              </div>
              <Button variant="ghost" size="sm" iconOnly aria-label="关闭预览"
                onClick={() => setPreview(null)} icon={<IconX size={16} />} />
            </header>
            <div className={styles.previewBody}>
              {preview.kind === 'image'
                ? <img src={mediaUrl(preview.path)} alt={preview.name} />
                : <video src={mediaUrl(preview.path)} controls />}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
