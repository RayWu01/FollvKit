import type { ReactNode } from 'react';
import styles from './Badge.module.css';

/** 与内容稿件状态一一对应；neutral 用于「未标记」等无明确语义的场景。 */
export type BadgeTone = 'success' | 'draft' | 'progress' | 'danger' | 'neutral';

export interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  /** 左侧小圆点，用于状态标识 */
  dot?: boolean;
  className?: string;
}

/**
 * 状态徽章：柔和底色 + 深色文字，圆角取 --radius-sm。
 * 草稿 / AI 生成中 / 待发布 / 已发布 四态分别映射 draft / progress / draft / success。
 */
export default function Badge({ tone = 'neutral', children, dot, className }: BadgeProps) {
  return (
    <span className={[styles.badge, styles[tone], className ?? ''].filter(Boolean).join(' ')}>
      {dot && <span className={styles.dot} aria-hidden="true" />}
      {children}
    </span>
  );
}
