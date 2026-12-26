import type { ReactNode } from 'react';
import styles from './EmptyState.module.css';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** 引导行动：一般 1 个 primary 按钮 */
  action?: ReactNode;
  compact?: boolean;
}

/** 空状态：简洁线性图标 + 一句引导 + 一个主按钮。 */
export default function EmptyState({ icon, title, description, action, compact }: EmptyStateProps) {
  return (
    <div className={[styles.empty, compact ? styles.compact : ''].filter(Boolean).join(' ')}>
      {icon && <div className={styles.icon} aria-hidden="true">{icon}</div>}
      <p className={styles.title}>{title}</p>
      {description && <p className={styles.description}>{description}</p>}
      {action && <div className={styles.action}>{action}</div>}
    </div>
  );
}
