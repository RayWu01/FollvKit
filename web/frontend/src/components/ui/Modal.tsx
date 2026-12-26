import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Button from './Button';
import { IconX } from '../icons';
import styles from './Modal.module.css';
import { isTopOverlay, nextOverlayId, popOverlay, pushOverlay } from '../../lib/overlayStack';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** 底部操作区：一般 1 个 primary + 1 个 secondary */
  footer?: ReactNode;
  size?: 'sm' | 'md';
  children: ReactNode;
}

/**
 * 居中弹窗：用于确认、单表单配置等不适合抽屉的短流程。
 *
 * 注意：effect 只依赖 `open`，最新 onClose 走 ref。此前依赖 `[open, onClose]`，
 * 而调用方几乎都传内联箭头函数——于是弹窗里每敲一个字都会触发父组件重渲染、
 * onClose 变成新函数、effect 清理后重跑并 `panelRef.focus()`，把焦点从输入框抢走。
 * 中文输入法表现为「只能输一个字母」，删除也「只能删一个字符」。Drawer 早已用
 * onCloseRef 规避，这里与它保持一致。
 */
export default function Modal({ open, onClose, title, description, footer, size = 'sm', children }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const overlayId = useRef(nextOverlayId());
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // 关闭后把焦点还给触发元素：键盘用户不会在关掉弹窗后丢失位置。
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
      <div
        ref={panelRef}
        className={`${styles.modal} ${styles[size]}`}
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
          <Button variant="ghost" size="sm" iconOnly aria-label="关闭" onClick={onClose} icon={<IconX size={16} />} />
        </header>
        <div className={styles.body}>{children}</div>
        {footer && <footer className={styles.footer}>{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}
