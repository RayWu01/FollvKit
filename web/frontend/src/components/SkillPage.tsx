import { useState, useEffect, useMemo } from 'react';
import styles from './SkillPage.module.css';
/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留。 */
const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');
import type { ComponentType } from 'react';
import {
  fetchSkills, fetchSkillOverview, toggleSkill, uninstallSkill,
} from '../lib/api';
import type { SkillItem, SkillOverview, SkillOrigin } from '../lib/api';
import SkillDrawer from './SkillDrawer';
import AddSkillDrawer from './AddSkillDrawer';
import Badge from './ui/Badge';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import { displayName } from '../lib/skillDisplayNames';
import {
  layerLabel,
  originLabel,
  originTone,
  SKILL_STORAGE_NOTE,
} from '../lib/skillImport';
import { planningSkillIcons } from './skillIconsPlanning';
import { produceSkillIcons } from './skillIconsProduce';
import { publishSkillIcons } from '../lib/skillIconsPublish';
import { brandSkillIcons } from './skillIconsBrand';
import {
  IconSearch, IconCompass, IconSkills, IconSend, IconChart, IconLayers,
  IconVideo, IconImage, IconMusic, IconMic, IconText, IconLayout, IconProfile, IconOutputs,
  IconPlus, IconTrash,
} from './icons';

interface SkillPageProps {
  persona: string;
}

type IconC = ComponentType<{ size?: number }>;
type LayerMeta = { key: string; label: string; Icon: IconC; color: string };

const LAYERS: LayerMeta[] = [
  { key: 'discover', label: '发现', Icon: IconSearch, color: 'var(--layer-discover)' },
  { key: 'plan', label: '策划', Icon: IconCompass, color: 'var(--layer-plan)' },
  { key: 'produce', label: '制作', Icon: IconSkills, color: 'var(--layer-produce)' },
  { key: 'publish', label: '发布', Icon: IconSend, color: 'var(--layer-publish)' },
  { key: 'attribute', label: '归因', Icon: IconChart, color: 'var(--layer-attribute)' },
  { key: 'general', label: '通用', Icon: IconLayers, color: 'var(--layer-general)' },
];
const LAYER_META: Record<string, LayerMeta> = Object.fromEntries(LAYERS.map((l) => [l.key, l]));
const OTHER: LayerMeta = { key: 'other', label: '其他', Icon: IconLayers, color: 'var(--layer-general)' };

const specific: Record<string, IconC> = {
    'skill-viral-breakdown': IconChart,
    ...planningSkillIcons,
    ...produceSkillIcons,
    ...publishSkillIcons,
    ...brandSkillIcons,
};

// 按 skill 名关键词映射线性图标（无匹配退回层图标）
function iconFor(name: string, LayerIcon: IconC): IconC {
  const n = name.toLowerCase();
  if (Object.hasOwn(specific, n)) return specific[n];
  const map: [RegExp, IconC][] = [
    [/video|clip|reframe|highlight|beat|slideshow|intro|chapter/, IconVideo],
    [/image|img|photo|poster|infographic|comparison|meme|remove-bg|green-screen|enhance/, IconImage],
    [/music|audio|bgm|mix|denoise/, IconMusic],
    [/voice|tts|clone|subtitle/, IconMic],
    [/card|xhs|xiaohongshu|note/, IconLayout],
    [/copy|writ|text|polish|condens|style|format|content/, IconText],
    [/chart|data|report|roi|analy|insight|scor/, IconChart],
    [/publish|upload|wechat|zhihu|bilibili|douyin|kuaishou|channel/, IconSend],
    [/rss|trend|news|discover|ugc|competitor|hot/, IconSearch],
    [/profile|persona|brand|position|audience/, IconProfile],
    [/schedul|calendar|plan|strategy|campaign|matrix/, IconCompass],
    [/asset|template|batch|doc|mindmap|link/, IconOutputs],
  ];
  for (const [re, C] of map) if (re.test(n)) return C;
  return LayerIcon;
}

const LAYER_DESC: Record<string, string> = {
  discover: '发现层技能', plan: '策划层技能', produce: '制作层技能',
  publish: '发布层技能', attribute: '归因层技能', general: '通用技能', other: '技能',
};

type SkillCardItem = {
  name: string;
  description: string;
  layer: string;
  origin: SkillOrigin;
  enabled: boolean;
  draft: boolean;
  needsApi: boolean;
  apiConfigured: boolean;
};

export default function SkillPage({ persona }: SkillPageProps) {
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [overview, setOverview] = useState<SkillOverview | null>(null);
  const [error, setError] = useState('');
  const [overviewError, setOverviewError] = useState('');
  const [managedError, setManagedError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [layerFilter, setLayerFilter] = useState('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [busyName, setBusyName] = useState('');
  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null);

  const loadSkills = () => {
    fetchSkills()
      .then((list) => { setSkills(list); setError(''); })
      .catch(() => setError('加载 SKILL 列表失败'));
  };
  const loadOverview = () => {
    fetchSkillOverview()
      .then((data) => { setOverview(data); setOverviewError(''); })
      .catch(() => setOverviewError('加载技能信息失败'));
  };
  const load = () => {
    loadSkills();
    loadOverview();
  };
  useEffect(load, []);

  const allSkills = useMemo<SkillCardItem[]>(() => {
    if (!overview) {
      return skills.map((s) => ({
        name: s.name,
        description: s.description,
        layer: s.layer,
        origin: s.origin ?? 'builtin',
        enabled: s.enabled ?? true,
        draft: s.draft ?? false,
        needsApi: s.needsApi,
        apiConfigured: s.apiConfigured,
      }));
    }
    const liveByName = new Map(skills.map((s) => [s.name, s]));
    const rows: SkillCardItem[] = [];
    for (const layer of overview.layers) {
      for (const item of layer.skills) {
        const live = liveByName.get(item.name);
        rows.push({
          name: item.name,
          description: live?.description || item.description,
          layer: live?.layer || item.layer,
          origin: item.origin,
          enabled: item.enabled,
          draft: item.draft,
          needsApi: live?.needsApi ?? false,
          apiConfigured: live?.apiConfigured ?? false,
        });
      }
    }
    const seen = new Set(rows.map((row) => row.name));
    for (const s of skills) {
      if (seen.has(s.name)) continue;
      rows.push({
        name: s.name,
        description: s.description,
        layer: s.layer,
        origin: s.origin ?? 'builtin',
        enabled: s.enabled ?? true,
        draft: s.draft ?? false,
        needsApi: s.needsApi,
        apiConfigured: s.apiConfigured,
      });
    }
    return rows;
  }, [overview, skills]);

  const availableLayers = useMemo(() => {
    const present = new Set(allSkills.map((s) => (Object.hasOwn(LAYER_META, s.layer) ? s.layer : 'other')));
    return [...LAYERS, OTHER].filter((layer) => present.has(layer.key));
  }, [allSkills]);

  const activeLayer = layerFilter === 'all' || availableLayers.some((layer) => layer.key === layerFilter)
    ? layerFilter
    : 'all';

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allSkills.filter((s) => {
      if (activeLayer !== 'all' && s.layer !== activeLayer) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q)
        || (s.description || '').toLowerCase().includes(q)
        || displayName(s.name).toLowerCase().includes(q);
    });
  }, [allSkills, query, activeLayer]);

  const managedCount = useMemo(
    () => allSkills.filter((s) => s.origin !== 'builtin').length,
    [allSkills],
  );
  const total = overview?.totals.total ?? allSkills.length;

  const handleToggle = async (name: string, enabled: boolean) => {
    setBusyName(name);
    setManagedError('');
    try {
      await toggleSkill(name, enabled);
      setNotice(enabled ? `已启用「${name}」` : `已停用「${name}」`);
      load();
    } catch (e) {
      setManagedError(e instanceof Error ? e.message : '切换启用状态失败');
    } finally {
      setBusyName('');
    }
  };

  const handleUninstall = async (name: string) => {
    setBusyName(name);
    setManagedError('');
    try {
      const res = await uninstallSkill(name);
      setConfirmUninstall(null);
      if (selected === name) setSelected(null);
      setNotice(res.backup
        ? `已卸载「${name}」。旧版本备份位置：${res.backup}`
        : `已卸载「${name}」。`);
      load();
    } catch (e) {
      setManagedError(e instanceof Error ? e.message : '卸载失败');
    } finally {
      setBusyName('');
    }
  };

  const hasFilter = query.trim() !== '' || activeLayer !== 'all';

  return (
    <div className={cx('page-scroll', 'skills-page', 'page-canvas')} title={SKILL_STORAGE_NOTE}>
      <header className={cx('skill-head')}>
        <div className={cx('skill-head-left')}>
          <h1 className={cx('skill-title')}>技能库</h1>
          <span className={cx('skill-count')}>
            共 {total} 个{managedCount > 0 ? ` · 含 ${managedCount} 个导入` : ''}
          </span>
        </div>
        <div className={cx('skill-head-right')}>
          <div className={cx('skill-search')}>
            <span className={cx('skill-search-ic')}><IconSearch size={15} /></span>
            <input
              className={cx('search-input')}
              placeholder="搜索技能名或描述…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="搜索技能"
            />
            {query && (
              <button
                type="button"
                className={cx('skill-search-clear')}
                onClick={() => setQuery('')}
                aria-label="清除搜索"
              >
                ×
              </button>
            )}
          </div>
          <Button variant="primary" size="sm" icon={<IconPlus size={14} />} onClick={() => setAddOpen(true)}>
            添加 Skill
          </Button>
        </div>
      </header>

      <div className={cx('skill-filters')} role="group" aria-label="按环节筛选">
        <button
          type="button"
          className={cx('skill-filter', activeLayer === 'all' && 'skill-filter-active')}
          aria-pressed={activeLayer === 'all'}
          onClick={() => setLayerFilter('all')}
        >
          全部
        </button>
        {availableLayers.map((layer) => (
          <button
            key={layer.key}
            type="button"
            className={cx('skill-filter', activeLayer === layer.key && 'skill-filter-active')}
            aria-pressed={activeLayer === layer.key}
            onClick={() => setLayerFilter(layer.key)}
          >
            {layer.label}
          </button>
        ))}
      </div>

      {error && <div className={cx('notice-error')}>{error}</div>}
      {overviewError && <div className={cx('notice-error')}>{overviewError}</div>}
      {managedError && <div className={cx('notice-error')} role="alert">{managedError}</div>}
      {notice && <div className={cx('notice-success')} role="status">{notice}</div>}

      <section className={cx('skills-body')} aria-label="技能与受管技能管理">
        {filtered.length === 0 && !error && (
          <EmptyState
            icon={<IconSearch size={22} />}
            title="没有匹配的技能"
            description={query.trim()
              ? `没有匹配「${query}」的技能，换个关键词试试。`
              : activeLayer !== 'all' ? '该分类下暂无技能。' : '技能列表为空。'}
            action={hasFilter ? (
              <Button variant="secondary" onClick={() => { setQuery(''); setLayerFilter('all'); }}>
                清除筛选
              </Button>
            ) : undefined}
          />
        )}

        <div className={cx('skill-grid')}>
          {filtered.map((s) => {
            const meta = Object.hasOwn(LAYER_META, s.layer) ? LAYER_META[s.layer] : OTHER;
            const Icon = iconFor(s.name, meta.Icon);
            const isManaged = s.origin !== 'builtin';
            const busy = busyName === s.name;
            return (
              <div
                key={s.name}
                className={cx('skill-card', !s.enabled && 'skill-card-disabled')}
                role="button"
                tabIndex={0}
                onClick={() => setSelected(s.name)}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelected(s.name); } }}
              >
                <div className={cx('skill-card-top')}>
                  <div className={cx('skill-card-icon')} style={{ color: meta.color }}><Icon size={22} /></div>
                  <div className={cx('skill-card-content')}>
                    <div className={cx('skill-card-head')}>
                      <div className={cx('skill-card-name')}>{displayName(s.name)}</div>
                      {isManaged && (
                        <Badge tone={originTone(s.origin, s.draft)}>{originLabel(s.origin, s.draft)}</Badge>
                      )}
                      {s.draft && <Badge tone="draft">草稿·不会自动执行</Badge>}
                    </div>
                    <div className={cx('skill-card-desc')}>{s.description?.trim() || LAYER_DESC[s.layer] || LAYER_DESC.other}</div>
                    <div className={cx('skill-card-meta')}>
                      <span className={cx('skill-card-layer')}>
                        <span className={cx('skill-card-dot')} style={{ background: meta.color }} />
                        {layerLabel(s.layer)}
                      </span>
                      {s.needsApi && (s.apiConfigured
                        ? <Badge tone="success">已配置</Badge>
                        : <Badge tone="draft">需 API</Badge>)}
                      {!s.enabled && <Badge tone="neutral">已停用</Badge>}
                    </div>
                  </div>
                </div>
                {isManaged && (
                  <div
                    className={cx('skill-card-actions')}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    {confirmUninstall === s.name ? (
                      <span className={cx('uninstall-confirm')}>
                        <span className={cx('uninstall-confirm-text')}>确认卸载？会先备份旧目录。</span>
                        <Button variant="danger" size="sm" disabled={busy} onClick={() => handleUninstall(s.name)}>
                          {busy ? '卸载中…' : '确认卸载'}
                        </Button>
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmUninstall(null)}>
                          取消
                        </Button>
                      </span>
                    ) : (
                      <>
                        <Button variant="secondary" size="sm" disabled={busy} onClick={() => handleToggle(s.name, !s.enabled)}>
                          {s.enabled ? '停用' : '启用'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<IconTrash size={14} />}
                          disabled={busy}
                          onClick={() => setConfirmUninstall(s.name)}
                        >
                          卸载
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {selected && (
        <SkillDrawer
          skillName={selected}
          persona={persona}
          onClose={() => setSelected(null)}
          onConfigured={load}
        />
      )}

      <AddSkillDrawer
        open={addOpen}
        persona={persona}
        onClose={() => setAddOpen(false)}
        onChanged={load}
      />
    </div>
  );
}
