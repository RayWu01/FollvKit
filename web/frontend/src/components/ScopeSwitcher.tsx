import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlanningOverview, PlanningScope } from '../lib/planning';
import { scopeLabel } from '../lib/planning';
import {
  IconChevron, IconAccounts, IconPlus, IconEdit, IconCheck,
} from './icons';
import styles from './ScopeSwitcher.module.css';

const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');

interface ScopeSwitcherProps {
  scope: PlanningScope;
  overview: PlanningOverview | null;
  loading: boolean;
  error: string;
  notice?: string;
  onSelect: (scope: PlanningScope) => void;
  onAddAccount: () => void;
  onCreateProject: () => void;
  onManageOwnership: () => void;
  onRetry: () => void;
}

/**
 * 页内顶部的「全部 / 项目 / 账号」三级范围筛选器（用于选题库、栏目规划、账号页）。
 * 账号按项目分组；零账号项目也能选；账号身份显示「平台 · 昵称」。
 */
export default function ScopeSwitcher({
  scope, overview, loading, error, notice,
  onSelect, onAddAccount, onCreateProject, onManageOwnership, onRetry,
}: ScopeSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = useCallback((restore = true) => {
    setOpen(false);
    if (restore) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key === 'Tab' && panelRef.current) {
        // 面板是页内筛选弹出层：Tab 不得把焦点丢到面板背后。
        const focusables = panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) close(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, close]);

  const choose = (next: PlanningScope) => {
    close(false);
    onSelect(next);
  };

  const item = (next: PlanningScope, className?: string) => {
    const active = scope.kind === next.kind && scope.id === next.id;
    return (
      <button
        key={`${next.kind}-${next.id ?? 'all'}`}
        type="button"
        role="radio"
        aria-checked={active}
        data-scope-kind={next.kind}
        data-scope-id={next.id ?? ''}
        className={cx('scope-item', active && 'isActive', className)}
        onClick={() => choose(next)}
      >
        <span className={cx('scope-item-label')}>{scopeLabel(next, overview)}</span>
        {active && <span className={cx('scope-item-check')}><IconCheck size={12} /></span>}
      </button>
    );
  };

  return (
    <div ref={rootRef} className={cx('scope-switcher')}>
      <button
        ref={triggerRef}
        type="button"
        className={cx('scope-trigger', open && 'isOpen')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="切换内容范围"
      >
        <span className={cx('scope-trigger-caption')}>范围</span>
        <span className={cx('scope-trigger-label')}>{scopeLabel(scope, overview)}</span>
        <span className={cx('scope-trigger-chevron')}><IconChevron size={12} /></span>
      </button>

      {notice && <p className={cx('scope-notice')} role="status">{notice}</p>}
      {error && (
        <p className={cx('scope-notice', 'isError')} role="alert">
          {error}
          <button type="button" className={cx('scope-retry')} onClick={onRetry}>重试</button>
        </p>
      )}

      {open && (
        <div
          ref={panelRef}
          className={cx('scope-panel')}
          role="dialog"
          aria-label="选择内容范围"
        >
          <div className={cx('scope-panel-head')}>
            <span>内容范围</span>
            <button type="button" className={cx('scope-close')} onClick={() => close()} aria-label="关闭范围选择">
              ×
            </button>
          </div>

          {loading && <p className={cx('scope-loading')}><span className={cx('scope-spinner')} />正在读取项目与账号…</p>}

          {!loading && (
            <div className={cx('scope-list')} role="radiogroup" aria-label="全部、项目或账号">
              {item({ kind: 'all', id: null, label: '全部' })}

              {overview?.projects.map((project) => {
                const projectScope: PlanningScope = { kind: 'project', id: project.id, label: project.name };
                return (
                  <div key={project.id} className={cx('scope-group')}>
                    {item(projectScope, 'scope-project')}
                    {project.accounts.length === 0 && (
                      <p className={cx('scope-empty-account')}>这个项目还没有账号，也可以先规划栏目</p>
                    )}
                    {project.accounts.map((account) => item({
                      kind: 'account', id: account.id, label: `${account.platform} · ${account.display_name}`,
                    }, 'scope-account'))}
                  </div>
                );
              })}

              {overview && overview.projects.length === 0 && (
                <p className={cx('scope-empty')}>还没有项目或账号。可以从下面开始。</p>
              )}
            </div>
          )}

          <div className={cx('scope-actions')}>
            <button type="button" className={cx('scope-action')} onClick={() => { close(false); onAddAccount(); }}>
              <IconAccounts size={14} /> 添加账号
            </button>
            <button type="button" className={cx('scope-action')} onClick={() => { close(false); onCreateProject(); }}>
              <IconPlus size={14} /> 新建项目
            </button>
            <button type="button" className={cx('scope-action')} onClick={() => { close(false); onManageOwnership(); }}>
              <IconEdit size={14} /> 管理归属
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
