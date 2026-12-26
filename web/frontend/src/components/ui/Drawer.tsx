import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Button from './Button';
import { IconX } from '../icons';
import styles from './Drawer.module.css';
import { isTopOverlay, nextOverlayId, popOverlay, pushOverlay } from '../../lib/overlayStack';

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /** 标题下方的一句话说明 */
  description?: ReactNode;
  /** 头部右侧、关闭按钮之前的操作 */
  headerActions?: ReactNode;
  /** 底部固定操作区 */
  footer?: ReactNode;
  width?: number;
  /** 可选自定义 body 类名（如需要内部自管 flex 滚动区） */
  bodyClassName?: string;
  children: ReactNode;
}

/**
 * 右侧抽屉：承载详情、历史版本与复杂配置，避免把信息堆进列表行。
 * Esc 关闭，点击遮罩关闭，打开时锁定背景滚动。
 */
export default function Drawer({
  open, onClose, title, description, headerActions, footer, width = 520, bodyClassName, children,
}: DrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const overlayId = useRef(nextOverlayId());
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // 打开前记下触发元素，关闭后把焦点还回去：键盘用户不会在关闭详情后丢失位置。
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const id = overlayId.current;
    pushOverlay(id);
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !isTopOverlay(id)) return;
      onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();
    return () => {
      popOverlay(id);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
      const restore = restoreRef.current;
      restoreRef.current = null;
      if (restore?.isConnected) restore.focus();
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div className={styles.overlay} onClick={onClose}>
      <aside
        ref={panelRef}
        className={styles.drawer}
        style={{ width }}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className={styles.header}>
          <div className={styles.heading}>
            <h2 className={styles.title}>{title}</h2>
            {description && <p className={styles.description}>{description}</p>}
          </div>
          <div className={styles.headerActions}>
            {headerActions}
            <Button variant="ghost" size="sm" iconOnly aria-label="关闭" onClick={onClose} icon={<IconX size={16} />} />
          </div>
        </header>
        <div className={bodyClassName ? `${styles.body} ${bodyClassName}` : styles.body}>{children}</div>
        {footer && <footer className={styles.footer}>{footer}</footer>}
      </aside>
    </div>,
    document.body,
  );
}
