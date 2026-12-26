import { useState } from 'react';
import type { ComponentType } from 'react';
import type { ChatSession } from '../lib/store';
import {
  IconChat, IconSkills, IconOutputs, IconAccounts, IconProfile,
  IconNewChat, IconEdit, IconArchive, IconUnarchive, IconTrash, IconChevron,
  IconDashboard, IconDots, IconSettings,
  IconFire, IconIdea, IconCalendar, IconPublish, IconChart, IconLayers,
} from './icons';
import ThemeToggle from './ThemeToggle';
import Button from './ui/Button';
import styles from './Sidebar.module.css';

const cxSidebar = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');

export type Page = 'dashboard' | 'trends' | 'watchlist' | 'breakdown' | 'ideas' | 'series' | 'outputs' | 'publish' | 'calendar' | 'review' | 'chat' | 'skills' | 'accounts' | 'profile' | 'usage';

interface SidebarProps {
  currentPage: Page;
  onPageChange: (page: Page) => void;
  sessions: ChatSession[];
  activeSessionId: string | null;
  onSessionSelect: (id: string) => void;
  onSessionDelete: (id: string) => void;
  onSessionRename: (id: string, title: string) => void;
  onSessionArchive: (id: string, archived: boolean) => void;
  onNewChat: () => void;
  gatewayStatus: string;
  apiDirect: boolean;
  agentRuntime: string;
  onOpenSettings: () => void;
  /** 页面表单未保存时把侧栏抬到遮罩之上，让切页仍可触发未保存确认。 */
  elevated?: boolean;
}

type NavIcon = ComponentType<{ size?: number }>;
interface NavLeaf { page: Page; Icon: NavIcon; label: string }
interface NavGroup { key: string; label: string; Icon: NavIcon; children: NavLeaf[] }
type NavEntry = NavLeaf | NavGroup;

const isGroup = (entry: NavEntry): entry is NavGroup => 'children' in entry;

const NAV: NavEntry[] = [
  // 一级「工作台」：唯一入口，固定在侧栏最上方；dashboard 深链保持不变。
  { page: 'dashboard', Icon: IconDashboard, label: '工作台' },
  {
    key: 'discover',
    label: '发现',
    Icon: IconFire,
    children: [
      { page: 'trends', Icon: IconFire, label: '热点雷达' },
      { page: 'watchlist', Icon: IconLayers, label: '对标账号' },
      { page: 'breakdown', Icon: IconChart, label: '爆款拆解' },
    ],
  },
  {
    key: 'plan',
    label: '选题',
    Icon: IconIdea,
    children: [
      { page: 'ideas', Icon: IconIdea, label: '选题库' },
      { page: 'series', Icon: IconLayers, label: '栏目规划' },
    ],
  },
  { page: 'outputs', Icon: IconOutputs, label: '创作' },
  {
    key: 'release',
    label: '发布',
    Icon: IconPublish,
    children: [
      { page: 'publish', Icon: IconPublish, label: '发布中心' },
      { page: 'calendar', Icon: IconCalendar, label: '内容日历' },
    ],
  },
  { page: 'review', Icon: IconChart, label: '复盘' },
  {
    key: 'other',
    label: '其他',
    Icon: IconLayers,
    children: [
      { page: 'chat', Icon: IconChat, label: '对话' },
      { page: 'skills', Icon: IconSkills, label: '技能库' },
      { page: 'accounts', Icon: IconAccounts, label: '账号' },
      { page: 'profile', Icon: IconProfile, label: '画像' },
      { page: 'usage', Icon: IconChart, label: '模型用量' },
    ],
  },
];

/** 二级分组的展开状态：记住用户的选择，没选过就默认展开。 */
const NAV_GROUPS_KEY = 'follvkit_nav_groups';

function loadGroupsOpen(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(NAV_GROUPS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, boolean> : {};
  } catch {
    return {};   // 隐私模式 / 配额满：退回默认展开
  }
}

/** 左侧导航：温润浅灰底 + 白色激活块，会话列表可重命名/归档/删除。 */
export default function Sidebar({
  currentPage, onPageChange, sessions, activeSessionId, onSessionSelect, onSessionDelete,
  onSessionRename, onSessionArchive, onNewChat, gatewayStatus, apiDirect, onOpenSettings,
  elevated,
}: SidebarProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [groupsOpen, setGroupsOpen] = useState<Record<string, boolean>>(loadGroupsOpen);

  const groupOpen = (group: NavGroup) => groupsOpen[group.key] ?? true;
  const toggleGroup = (group: NavGroup) => setGroupsOpen((prev) => {
    const next = { ...prev, [group.key]: !(prev[group.key] ?? true) };
    try { localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(next)); } catch { /* 存储失败不影响本次展开 */ }
    return next;
  });

  const navButton = (leaf: NavLeaf, sub = false) => (
    <button
      key={leaf.page}
      className={[styles.navItem, sub ? styles.navSub : '', currentPage === leaf.page ? styles.navActive : '']
        .filter(Boolean).join(' ')}
      aria-current={currentPage === leaf.page ? 'page' : undefined}
      title={leaf.label}
      onClick={() => onPageChange(leaf.page)}
    >
      <span className={styles.navIcon}><leaf.Icon size={sub ? 16 : 17} /></span>
      <span className={styles.navLabel}>{leaf.label}</span>
    </button>
  );

  const navGroup = (group: NavGroup) => {
    const open = groupOpen(group);
    const containsActive = group.children.some((leaf) => leaf.page === currentPage);
    return (
      <div key={group.key} className={styles.navGroup}>
        <button
          type="button"
          className={[styles.navItem, containsActive ? styles.navGroupActive : ''].filter(Boolean).join(' ')}
          aria-expanded={open}
          aria-controls={`nav-group-${group.key}`}
          onClick={() => toggleGroup(group)}
        >
          <span className={styles.navIcon}><group.Icon size={17} /></span>
          <span className={styles.navGroupLabel}>{group.label}</span>
          <span className={[styles.chevron, open ? styles.chevronOpen : ''].filter(Boolean).join(' ')}>
            <IconChevron size={12} />
          </span>
        </button>
        {open && (
          <div id={`nav-group-${group.key}`} className={styles.navChildren} role="group" aria-label={group.label}>
            {group.children.map((leaf) => navButton(leaf, true))}
          </div>
        )}
      </div>
    );
  };

  const commitRename = () => {
    if (renamingId) onSessionRename(renamingId, renameValue);
    setRenamingId(null);
  };

  const active = sessions.filter((s) => !s.archived && (s.messages.length > 0 || s.id === activeSessionId));
  const archived = sessions.filter((s) => s.archived);

  const renderSession = (s: ChatSession, isArchived: boolean) => {
    if (renamingId === s.id) {
      return (
        <div className={styles.session} key={s.id}>
          <input
            className={styles.renameInput}
            value={renameValue}
            autoFocus
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename();
              else if (e.key === 'Escape') setRenamingId(null);
            }}
            onBlur={commitRename}
          />
        </div>
      );
    }
    const isActive = s.id === activeSessionId;
    return (
      <div
        key={s.id}
        className={[styles.session, isActive ? styles.sessionActive : ''].filter(Boolean).join(' ')}
        onClick={() => onSessionSelect(s.id)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter') onSessionSelect(s.id); }}
      >
        <span className={styles.sessionTitle}>{s.title}</span>
        <div className={styles.sessionMenuWrap}>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label="会话操作"
            className={styles.sessionMenuBtn}
            onClick={(e) => { e.stopPropagation(); setMenuId(menuId === s.id ? null : s.id); }}
            icon={<IconDots size={14} />}
          />
          {menuId === s.id && (
            <div className={styles.sessionMenu} role="menu" onClick={(e) => e.stopPropagation()}>
              <button role="menuitem" className={styles.menuItem}
                onClick={() => { setMenuId(null); setRenamingId(s.id); setRenameValue(s.title); }}>
                <IconEdit size={14} />重命名
              </button>
              <button role="menuitem" className={styles.menuItem}
                onClick={() => { setMenuId(null); onSessionArchive(s.id, !isArchived); }}>
                {isArchived ? <IconUnarchive size={14} /> : <IconArchive size={14} />}
                {isArchived ? '取消归档' : '归档'}
              </button>
              <button role="menuitem" className={`${styles.menuItem} ${styles.menuDanger}`}
                onClick={() => { setMenuId(null); onSessionDelete(s.id); }}>
                <IconTrash size={14} />删除
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <aside className={cxSidebar(styles.sidebar, elevated && styles.elevated)}>
      <div className={styles.brand}>
        <img className={styles.brandIcon} src="./static/follvkit-icon-transparent.png" alt="" />
        <span className={styles.brandName}>FollvKit</span>
        <ThemeToggle />
      </div>

      <nav className={styles.nav} aria-label="主导航">
        {NAV.map((entry) => (isGroup(entry) ? navGroup(entry) : navButton(entry)))}
      </nav>

      <div className={styles.sessions}>
        <div className={styles.sectionHead}>
          <span className={styles.sectionTitle}>对话</span>
          <Button variant="ghost" size="sm" icon={<IconNewChat size={13} />} onClick={onNewChat}>新对话</Button>
        </div>
        <div className={styles.sessionList}>
          {active.length === 0 && <p className={styles.sessionEmpty}>还没有对话</p>}
          {active.map((s) => renderSession(s, false))}
        </div>

        {archived.length > 0 && (
          <>
            <button className={styles.archivedToggle} onClick={() => setShowArchived((v) => !v)}>
              <span className={[styles.chevron, showArchived ? styles.chevronOpen : ''].filter(Boolean).join(' ')}>
                <IconChevron size={12} />
              </span>
              已归档 · {archived.length}
            </button>
            {showArchived && archived.map((s) => renderSession(s, true))}
          </>
        )}
      </div>

      <div className={styles.footer}>
        <span className={[styles.statusDot, gatewayStatus === 'connected' ? '' : styles.offline].filter(Boolean).join(' ')} />
        <span className={styles.statusText}>
          {gatewayStatus === 'connected'
            ? (apiDirect ? '文字对话' : '创作助手')
            : gatewayStatus === 'disconnected' ? '请检查设置' : '加载中…'}
        </span>
        <Button variant="ghost" size="sm" icon={<IconSettings size={14} />} onClick={onOpenSettings} title="设置">
          设置
        </Button>
      </div>
    </aside>
  );
}
