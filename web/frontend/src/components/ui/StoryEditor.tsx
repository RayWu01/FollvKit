import { useEffect, useMemo, useRef, useState } from 'react';
import Button from './Button';
import {
  IconBold, IconItalic, IconHeading, IconQuote, IconList, IconLink, IconImage,
  IconDivider, IconHash, IconChevron,
} from '../icons';
import styles from './StoryEditor.module.css';

export type EditorActionId =
  | 'bold' | 'italic' | 'heading' | 'quote' | 'list' | 'link'
  | 'image' | 'divider' | 'hashtags' | 'card'
  | 'polish' | 'adapt' | 'check' | 'outline';

interface ToolbarItem {
  id: EditorActionId;
  label: string;
  Icon: (p: { size?: number }) => React.ReactElement;
  shortcut?: string;
}

interface ToolbarGroup {
  label: string;
  items: ToolbarItem[];
  /** 超过这个数量的条目收进「更多」 */
  visible?: number;
}

const GROUPS: ToolbarGroup[] = [
  {
    label: '文本格式',
    visible: 4,
    items: [
      { id: 'bold', label: '加粗', Icon: IconBold, shortcut: 'B' },
      { id: 'italic', label: '斜体', Icon: IconItalic, shortcut: 'I' },
      { id: 'heading', label: '小标题', Icon: IconHeading },
      { id: 'quote', label: '引用', Icon: IconQuote },
      { id: 'list', label: '列表', Icon: IconList },
      { id: 'link', label: '链接', Icon: IconLink },
    ],
  },
  {
    label: '插入块',
    visible: 3,
    items: [
      { id: 'image', label: '图片', Icon: IconImage },
      { id: 'divider', label: '分割线', Icon: IconDivider },
      { id: 'hashtags', label: '话题标签', Icon: IconHash },
      { id: 'card', label: '金句卡片', Icon: IconCardInline },
    ],
  },
];

function IconCardInline({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 10h6M7 14h4" />
    </svg>
  );
}

export interface StoryEditorProps {
  title: string;
  onTitleChange: (v: string) => void;
  body: string;
  onBodyChange: (v: string) => void;
  /** 自动保存状态文案，例如「已保存 · 12:04」 */
  saveState?: string;
  /** 点击 AI 助手等动作；未提供时按钮禁用 */
  onAction?: (id: EditorActionId) => void;
  /** 正在执行的 AI 动作，用于显示进度 */
  busyAction?: EditorActionId | null;
  placeholder?: string;
  /** 右上角唯一的主行动，例如「用 Skill 辅助创作」 */
  primaryAction?: { label: string; onClick: () => void; disabled?: boolean; icon?: React.ReactNode };
  /** 标题下方的一行元信息（平台、状态等） */
  meta?: React.ReactNode;
}

/** 字数：中文字按字计，连续英文按词计 */
function countWords(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const words = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + words;
}

/**
 * 长文编辑器：顶部单行工具栏 + 中间 720px 纯白画布 + 底部状态栏。
 * 工具栏分组之间用细分割线，「更多」菜单收纳低频操作，永不换行挤压正文。
 */
export default function StoryEditor({
  title, onTitleChange, body, onBodyChange, saveState, onAction, busyAction,
  placeholder = '从这里开始写正文…', primaryAction, meta,
}: StoryEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const words = useMemo(() => countWords(body), [body]);
  const minutes = Math.max(1, Math.round(words / 400));

  // 点击外部关闭「更多」菜单
  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [openMenu]);

  /** 在光标处包裹/插入简单标记，保持纯文本编辑体验 */
  const applyMark = (before: string, after = before) => {
    const el = textareaRef.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e, value } = el;
    const next = value.slice(0, s) + before + value.slice(s, e) + after + value.slice(e);
    onBodyChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(s + before.length, e + before.length);
    });
  };

  const runAction = (id: EditorActionId) => {
    setOpenMenu(null);
    if (onAction) { onAction(id); return; }
    // 无外部处理器时的本地文本操作
    if (id === 'bold') applyMark('**');
    else if (id === 'italic') applyMark('*');
    else if (id === 'heading') applyMark('## ', '');
    else if (id === 'quote') applyMark('> ', '');
    else if (id === 'list') applyMark('- ', '');
    else if (id === 'divider') applyMark('\n\n---\n\n', '');
  };

  return (
    <div className={styles.editor}>
      <div className={styles.toolbar} role="toolbar" aria-label="编辑工具栏">
        <div className={styles.groups}>
          {GROUPS.map((group, gi) => {
            const visible = group.items.slice(0, group.visible ?? group.items.length);
            const hidden = group.items.slice(group.visible ?? group.items.length);
            return (
              <div className={styles.group} key={group.label}>
                {gi > 0 && <span className={styles.divider} aria-hidden="true" />}
                <span className={styles.groupLabel}>{group.label}</span>
                {visible.map((item) => (
                  <Button
                    key={item.id}
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label={item.label}
                    title={item.shortcut ? `${item.label}（${item.shortcut}）` : item.label}
                    disabled={busyAction === item.id}
                    onClick={() => runAction(item.id)}
                    icon={<item.Icon size={16} />}
                  />
                ))}
                {hidden.length > 0 && (
                  <div className={styles.more} ref={openMenu === group.label ? menuRef : undefined}>
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      aria-label={`${group.label}更多操作`}
                      aria-expanded={openMenu === group.label}
                      onClick={() => setOpenMenu((v) => (v === group.label ? null : group.label))}
                      icon={<IconChevron size={14} />}
                    />
                    {openMenu === group.label && (
                      <div className={styles.menu} role="menu">
                        {hidden.map((item) => (
                          <button key={item.id} role="menuitem" className={styles.menuItem} onClick={() => runAction(item.id)}>
                            <item.Icon size={15} />
                            <span>{item.label}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {primaryAction && (
          <div className={styles.toolbarEnd}>
            <Button variant="primary" size="sm" icon={primaryAction.icon} onClick={primaryAction.onClick} disabled={primaryAction.disabled}>
              {primaryAction.label}
            </Button>
          </div>
        )}
      </div>

      <div className={styles.canvas}>
        <div className={styles.canvasInner}>
          {meta && <div className={styles.meta}>{meta}</div>}
          <input
            className={styles.title}
            value={title}
            placeholder="未命名稿件"
            aria-label="标题"
            onChange={(e) => onTitleChange(e.target.value)}
          />
          <textarea
            ref={textareaRef}
            className={styles.body}
            value={body}
            placeholder={placeholder}
            aria-label="正文"
            spellCheck={false}
            onChange={(e) => onBodyChange(e.target.value)}
          />
        </div>
      </div>

      <div className={styles.statusbar}>
        <span>{words} 字</span>
        <span className={styles.dot} aria-hidden="true" />
        <span>约 {minutes} 分钟阅读</span>
        <span className={styles.statusEnd}>
          {busyAction ? <span className={styles.saving}>AI 处理中…</span> : saveState && <span className={styles.saved}>{saveState}</span>}
        </span>
      </div>
    </div>
  );
}
