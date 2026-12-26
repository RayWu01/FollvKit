import styles from './Skeleton.module.css';

export interface SkeletonProps {
  /** 行数；每行宽度按最后一行略短处理，接近真实文本块 */
  lines?: number;
  /** 行高 */
  height?: number;
  /** 列表形态：左封面 + 两行文本 */
  variant?: 'text' | 'list' | 'block';
  className?: string;
}

/** 骨架屏：加载时占位，避免布局跳动与空白闪烁。 */
export default function Skeleton({ lines = 3, height = 14, variant = 'text', className }: SkeletonProps) {
  if (variant === 'list') {
    return (
      <div className={[styles.list, className ?? ''].filter(Boolean).join(' ')} aria-hidden="true">
        {Array.from({ length: Math.max(1, lines) }).map((_, i) => (
          <div className={styles.listRow} key={i}>
            <div className={styles.thumb} />
            <div className={styles.listMain}>
              <div className={styles.bar} style={{ width: `${58 - (i % 3) * 6}%` }} />
              <div className={styles.bar} style={{ width: `${38 - (i % 2) * 8}%`, height: 10 }} />
            </div>
            <div className={styles.bar} style={{ width: 64, height: 20 }} />
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'block') {
    return <div className={[styles.block, className ?? ''].filter(Boolean).join(' ')} aria-hidden="true" />;
  }

  return (
    <div className={[styles.text, className ?? ''].filter(Boolean).join(' ')} aria-hidden="true">
      {Array.from({ length: Math.max(1, lines) }).map((_, i) => (
        <div
          key={i}
          className={styles.bar}
          style={{ height, width: i === lines - 1 && lines > 1 ? '62%' : '100%' }}
        />
      ))}
    </div>
  );
}
