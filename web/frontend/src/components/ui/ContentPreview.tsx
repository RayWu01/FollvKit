import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import styles from './ContentPreview.module.css';

export interface PreviewPlatform {
  key: string;
  label: string;
  titleLimit?: number;
  bodyLimit?: number;
}

export interface PreviewImageItem {
  id?: string;
  src: string | null;
  alt?: string;
  loading?: boolean;
  missing?: boolean;
}

export type PreviewImage = string | PreviewImageItem;

const DEFAULT_PLATFORMS: PreviewPlatform[] = [
  { key: 'xiaohongshu', label: '小红书', titleLimit: 20, bodyLimit: 1000 },
  { key: 'wechat-oa', label: '公众号', titleLimit: 64, bodyLimit: 20000 },
  { key: 'douyin', label: '抖音', titleLimit: 55, bodyLimit: 55 },
  { key: 'zhihu', label: '知乎', bodyLimit: 5000 },
];

const DRAG_THRESHOLD_PX = 36;

export interface ContentPreviewProps {
  title: string;
  body: string;
  tags: string[];
  platforms?: PreviewPlatform[];
  /** 已选图片，顺序即轮播顺序（支持 URL 字符串或带状态的图片项） */
  images?: PreviewImage[];
  author?: string;
  /** 同步/默认激活的平台 key（如工作台切换平台版本时同步） */
  activePlatform?: string;
  /** 切换稿件或版本时重置轮播页码与破图状态的标识 */
  resetKey?: string;
  /** 嵌入侧栏卡片样式（如作品工作台预览列），避免双层边框与固定满高 */
  embedded?: boolean;
  /** 无图时占位提示文案 */
  emptyMediaText?: string;
  /** 无图时是否显示占位框（默认 true） */
  showEmptyMedia?: boolean;
  /** 自定义顶部媒体区（例如视频播放器或单图海报画布），仍复用统一平台预览壳 */
  mediaSlot?: ReactNode;
  /** 正文/标签下方附加展示区（例如视频分镜摘要） */
  extraBody?: ReactNode;
  /** 隐藏标题与标题上限统计（如单图模式不使用平台标题） */
  hideTitle?: boolean;
  /** 图片加载失败回调 */
  onImageError?: (index: number, item: PreviewImage) => void;
  /** 面板底部补充信息（如母稿版本、修订号等） */
  footerNote?: ReactNode;
  /** 预览容器的无障碍标签 */
  ariaLabel?: string;
  className?: string;
}

function normalizeImages(images: PreviewImage[]): PreviewImageItem[] {
  return images.map((item, index) => (
    typeof item === 'string'
      ? { id: `${item || 'empty'}-${index}`, src: item || null, alt: `预览图 ${index + 1}` }
      : {
        id: item.id ?? `${item.src ?? 'empty'}-${index}`,
        src: item.src,
        alt: item.alt ?? `预览图 ${index + 1}`,
        loading: item.loading,
        missing: item.missing,
      }
  ));
}

/**
 * 平台化实时预览：小红书等平台手机样式。
 * 图片区支持左右箭头、圆点、拖动和键盘方向键四种轮播方式，无图或破图时展示占位。
 */
export default function ContentPreview({
  title,
  body,
  tags,
  platforms = DEFAULT_PLATFORMS,
  images = [],
  author,
  activePlatform,
  resetKey,
  embedded = false,
  emptyMediaText = '暂无配图',
  showEmptyMedia = true,
  mediaSlot,
  extraBody,
  hideTitle = false,
  onImageError,
  footerNote,
  ariaLabel = '实时预览',
  className,
}: ContentPreviewProps) {
  const [active, setActive] = useState(activePlatform || platforms[0]?.key || 'xiaohongshu');
  const [slide, setSlide] = useState(0);
  const [brokenIndices, setBrokenIndices] = useState<Record<number, boolean>>({});
  const dragStartX = useRef<number | null>(null);

  const normalizedImages = useMemo(() => normalizeImages(images), [images]);
  const imagesSignature = normalizedImages
    .map((img) => `${img.id ?? ''}:${img.src ?? ''}:${img.missing ? 1 : 0}`)
    .join('|');
  const firstImageSrc = normalizedImages[0]?.src ?? '';

  useEffect(() => {
    if (activePlatform) setActive(activePlatform);
  }, [activePlatform]);

  useEffect(() => {
    setSlide(0);
    setBrokenIndices({});
  }, [resetKey]);

  useEffect(() => {
    setSlide(0);
  }, [normalizedImages.length, firstImageSrc]);

  useEffect(() => {
    setBrokenIndices({});
  }, [imagesSignature]);

  const platform = platforms.find((p) => p.key === active) ?? platforms[0] ?? DEFAULT_PLATFORMS[0];
  const headNote = platform.key === 'xiaohongshu' ? '小红书手机版' : `${platform.label}预览`;

  const stats = useMemo(() => {
    const chars = body.replace(/\s/g, '').length;
    const cjk = (body.match(/[\u4e00-\u9fa5]/g) || []).length;
    const words = (body.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
    return { chars, words: cjk + words };
  }, [body]);

  const titleOver = !hideTitle && Boolean(platform.titleLimit && title.length > platform.titleLimit);
  const bodyOver = Boolean(platform.bodyLimit && stats.chars > platform.bodyLimit);
  const total = normalizedImages.length;
  const current = total ? Math.min(slide, total - 1) : 0;

  const go = (delta: number) => {
    if (total < 2) return;
    setSlide((prev) => (prev + delta + total) % total);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (total < 2) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    const target = e.target as { closest?: (selector: string) => unknown } | null;
    if (target?.closest?.('button')) return;
    dragStartX.current = e.clientX;
    if (typeof e.pointerId === 'number') {
      try { e.currentTarget?.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    }
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (typeof e.pointerId === 'number' && e.currentTarget?.hasPointerCapture?.(e.pointerId)) {
      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    if (dragStartX.current === null) return;
    const dx = e.clientX - dragStartX.current;
    dragStartX.current = null;
    if (Math.abs(dx) >= DRAG_THRESHOLD_PX) {
      go(dx < 0 ? 1 : -1);
    }
  };

  const onPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    if (typeof e.pointerId === 'number' && e.currentTarget?.hasPointerCapture?.(e.pointerId)) {
      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    dragStartX.current = null;
  };

  const markBroken = (index: number) => {
    setBrokenIndices((prev) => (prev[index] ? prev : { ...prev, [index]: true }));
    onImageError?.(index, images[index]);
  };

  const paneClasses = [
    styles.pane,
    embedded ? styles.paneEmbedded : '',
    className ?? '',
  ].filter(Boolean).join(' ');

  return (
    <aside className={paneClasses} aria-label={ariaLabel} data-platform={platform.key}>
      <header className={styles.head}>
        <span className={styles.headTitle}>实时预览</span>
        <span className={styles.headNote}>{headNote}</span>
      </header>

      <div className={styles.platforms} role="tablist" aria-label="预览平台">
        {platforms.map((p) => (
          <button
            key={p.key}
            type="button"
            role="tab"
            aria-selected={p.key === platform.key}
            className={[styles.platform, p.key === platform.key ? styles.platformOn : ''].filter(Boolean).join(' ')}
            onClick={() => setActive(p.key)}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className={styles.device}>
        <article className={styles.phone} data-platform={platform.key}>
          {mediaSlot ? (
            <div className={styles.mediaSlotWrap}>{mediaSlot}</div>
          ) : total > 0 ? (
            <>
              {/* 图片轮播：>1 张时显示箭头、计数与圆点，支持箭头/圆点/拖动/键盘方向键 */}
              <div
                className={styles.carousel}
                tabIndex={0}
                role="group"
                aria-label={`图片 ${current + 1} / ${total}，使用左右方向键或拖动切换`}
                onKeyDown={onKeyDown}
                onPointerDown={onPointerDown}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
              >
                <div className={styles.track} style={{ transform: `translateX(-${current * 100}%)` }}>
                  {normalizedImages.map((img, index) => {
                    const isBroken = Boolean(img.missing || !img.src || brokenIndices[index]);
                    return (
                      <div className={styles.slide} key={img.id ?? `${img.src ?? 'slide'}-${index}`}>
                        {img.loading ? (
                          <div className={styles.slidePlaceholder} role="status">
                            <span>图片读取中…</span>
                          </div>
                        ) : isBroken ? (
                          <div className={styles.slidePlaceholder} role="img" aria-label="图片不可读">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
                              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <rect x="3" y="4" width="18" height="16" rx="2" />
                              <circle cx="9" cy="10" r="1.5" />
                              <path d="m21 16-5-5-4 4-2-2-5 5" />
                            </svg>
                            <span>图片不可读，请替换或重新上传</span>
                          </div>
                        ) : (
                          <img
                            src={img.src ?? ''}
                            alt={img.alt ?? ''}
                            loading="lazy"
                            draggable={false}
                            onError={() => markBroken(index)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                {total > 1 && (
                  <>
                    <button
                      type="button"
                      className={`${styles.arrow} ${styles.arrowPrev}`}
                      onClick={() => go(-1)}
                      aria-label="上一张"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
                        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m15 18-6-6 6-6" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`${styles.arrow} ${styles.arrowNext}`}
                      onClick={() => go(1)}
                      aria-label="下一张"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
                        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m9 18 6-6-6-6" />
                      </svg>
                    </button>
                    <span className={styles.counter}>{current + 1}/{total}</span>
                  </>
                )}
              </div>

              {total > 1 && (
                <div className={styles.dots} role="group" aria-label="切换图片">
                  {normalizedImages.map((img, i) => (
                    <button
                      key={img.id ?? `${img.src ?? 'dot'}-${i}`}
                      type="button"
                      className={[styles.dot, i === current ? styles.dotOn : ''].filter(Boolean).join(' ')}
                      onClick={() => setSlide(i)}
                      aria-label={`第 ${i + 1} 张`}
                      aria-current={i === current}
                    />
                  ))}
                </div>
              )}
            </>
          ) : showEmptyMedia ? (
            <div className={styles.mediaEmpty} role="img" aria-label={emptyMediaText}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <circle cx="9" cy="10" r="1.5" />
                <path d="m21 16-5-5-4 4-2-2-5 5" />
              </svg>
              <span>{emptyMediaText}</span>
            </div>
          ) : null}

          <div className={styles.phoneBody}>
            {!hideTitle && (
              <p className={[styles.title, titleOver ? styles.over : ''].filter(Boolean).join(' ')}>
                {title || <span className={styles.placeholder}>标题会显示在这里</span>}
              </p>
            )}

            <div className={styles.text}>
              {body
                ? body.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)
                : <p className={styles.placeholder}>正文会实时出现在这里，边写边看排版效果。</p>}
            </div>

            {tags.length > 0 && (
              <div className={styles.tags}>
                {tags.map((t, i) => <span key={`${t}-${i}`} className={styles.tag}>#{t}</span>)}
              </div>
            )}

            {extraBody}
          </div>

          <footer className={styles.phoneFoot}>
            <span className={styles.avatar}>{author ? author.slice(0, 1) : '我'}</span>
            <span className={styles.author}>{author || '我的账号'}</span>
            <span className={styles.footIcon} aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20.8 8.6a5 5 0 0 0-8.8-3.2 5 5 0 0 0-8.8 3.2c0 5 8.8 10.4 8.8 10.4s8.8-5.4 8.8-10.4Z" />
              </svg>
            </span>
          </footer>
        </article>
      </div>

      <footer className={styles.stats}>
        <span className={styles.stat}>
          <span className={styles.statValue}>{stats.words}</span>
          <span className={styles.statLabel}>字</span>
        </span>
        {!hideTitle && (
          <>
            <span className={styles.statDivider} aria-hidden="true" />
            <span className={styles.stat}>
              <span className={[styles.statValue, titleOver ? styles.over : ''].filter(Boolean).join(' ')}>
                {title.length}{platform.titleLimit ? `/${platform.titleLimit}` : ''}
              </span>
              <span className={styles.statLabel}>标题</span>
            </span>
          </>
        )}
        <span className={styles.statDivider} aria-hidden="true" />
        <span className={styles.stat}>
          <span className={[styles.statValue, bodyOver ? styles.over : ''].filter(Boolean).join(' ')}>
            {stats.chars}{platform.bodyLimit ? `/${platform.bodyLimit}` : ''}
          </span>
          <span className={styles.statLabel}>正文</span>
        </span>
      </footer>

      {(titleOver || bodyOver) && (
        <p className={styles.warn} role="status">
          {titleOver && `标题超出 ${platform.label} 上限 ${platform.titleLimit} 字`}
          {titleOver && bodyOver && '；'}
          {bodyOver && `正文超出上限 ${platform.bodyLimit} 字`}
        </p>
      )}

      {footerNote && <div className={styles.footerNote}>{footerNote}</div>}
    </aside>
  );
}
