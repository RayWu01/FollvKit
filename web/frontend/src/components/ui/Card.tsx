import type { ReactNode } from 'react';
import styles from './Card.module.css';

export interface CardProps {
  children: ReactNode;
  /** 卡片抬头：标题 + 可选右侧操作 */
  title?: ReactNode;
  actions?: ReactNode;
  /** 点击整卡时传入（会自动加 hover 与键盘可达性） */
  onClick?: () => void;
  padded?: boolean;
  className?: string;
}

/** 通用容器：纯白表面 + 1px 细边 + 极克制阴影；圆角取 --radius-md。 */
export default function Card({ children, title, actions, onClick, padded = true, className }: CardProps) {
  const interactive = Boolean(onClick);
  return (
    <section
      className={[styles.card, interactive ? styles.interactive : '', padded ? styles.padded : '', className ?? ''].filter(Boolean).join(' ')}
      onClick={onClick}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick?.(); } } : undefined}
    >
      {(title || actions) && (
        <header className={styles.header}>
          {title && <h3 className={styles.title}>{title}</h3>}
          {actions && <div className={styles.actions}>{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}
