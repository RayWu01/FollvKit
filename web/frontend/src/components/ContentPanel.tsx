import type { ReactNode } from 'react';
import styles from './ContentPanel.module.css';

interface ContentPanelProps {
  className?: string;
  header: ReactNode;
  children: ReactNode;
  label: string;
  /** 面板内容区最大高度（默认 250px，首页宽卡可传更大值） */
  maxHeight?: number;
}

/** 首页/工作台通用卡片：白色表面 + 细边 + 可键盘滚动的内部区域。 */
export default function ContentPanel({ className = '', header, children, label, maxHeight }: ContentPanelProps) {
  return (
    <section className={[styles.panel, className].filter(Boolean).join(' ')}>
      {header}
      <div
        className={styles.body}
        role="region"
        aria-label={label}
        tabIndex={0}
        style={maxHeight ? { maxHeight } : undefined}
      >
        {children}
      </div>
    </section>
  );
}
