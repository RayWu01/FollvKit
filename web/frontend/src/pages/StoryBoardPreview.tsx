import { useEffect, useMemo, useState } from 'react';
import { mediaUrl } from '../lib/api';
import type { ContentMedia, ContentVariant } from '../lib/api';
import type { PlatformSpec } from '../types/platform-spec';
import { IconImage, IconVideo } from '../components/icons';
import styles from './StoryBoard.module.css';

const TONES = ['#E8DCC8', '#D6E3DA', '#E3D9E8', '#E8D6D2', '#DCE4EC', '#E4E0D6'];

const splitTags = (raw: string) => raw.split(/[,，#]/).map((t) => t.trim().replace(/^#+/, '')).filter(Boolean);
const splitParagraphs = (raw: string) => raw.split(/\n+/).map((p) => p.trim()).filter(Boolean);

function toneFor(item: ContentMedia | undefined, index: number) {
  if (!item) return 'var(--bg-subtle)';
  if (item.role === 'cover') return TONES[0];
  return TONES[(index + 1) % TONES.length];
}

function PlayGlyph() {
  return <span className={styles.playGlyph} aria-hidden>▶</span>;
}

export default function StoryBoardPreview({
  spec, variant, pool, persona,
}: {
  spec: PlatformSpec;
  variant?: ContentVariant;
  pool: ContentMedia[];
  persona?: string;
}) {
  const [slide, setSlide] = useState(0);
  const media = useMemo(() => (variant?.media ?? []).map((path) => pool.find((item) => item.path === path)).filter((item): item is ContentMedia => Boolean(item)), [variant?.media, pool]);
  const images = media.filter((item) => item.kind === 'image');
  const videos = media.filter((item) => item.kind === 'video');

  useEffect(() => { setSlide(0); }, [spec.id, media.length]);

  if (!variant) {
    return <div className={styles.previewEmpty}>这一版还没有内容，先从母版创建。</div>;
  }

  const title = variant.title || '标题预览';
  const body = variant.body || '正文预览';
  const tags = splitTags(variant.tags);
  const paragraphs = splitParagraphs(body);
  const author = persona || '我的账号';
  const current = images.length ? Math.min(slide, images.length - 1) : 0;
  const cover = spec.format === 'video' ? videos[0] : (images[0] ?? media[0]);
  const go = (delta: number) => {
    if (images.length < 2) return;
    setSlide((prev) => (prev + delta + images.length) % images.length);
  };

  /* ───────── 图文：小红书 / 快手 ───────── */
  if (spec.format === 'image') {
    return (
      <>
        <div className={styles.phone}>
          <div className={styles.phoneScreen}>
            <div className={styles.noteTop}>
              <span className={styles.avatar}>{author.slice(0, 1)}</span>
              <span className={styles.noteUser}>{author}</span>
              <span className={styles.noteFollow}>关注</span>
            </div>
            <div className={styles.noteCover} style={{ background: toneFor(images[current], current) }}>
              {images.length ? (
                <>
                  <img className={styles.previewImage} src={mediaUrl(images[current].path)} alt={images[current].name} />
                  {images.length > 1 && <span className={styles.noteIndex}>{current + 1}/{images.length}</span>}
                  {images.length > 1 && (
                    <>
                      <button type="button" className={`${styles.noteNav} ${styles.noteNavPrev}`}
                        aria-label="上一张" onClick={() => go(-1)}>‹</button>
                      <button type="button" className={`${styles.noteNav} ${styles.noteNavNext}`}
                        aria-label="下一张" onClick={() => go(1)}>›</button>
                    </>
                  )}
                </>
              ) : <span className={styles.coverEmpty}><IconImage size={22} />未选素材</span>}
            </div>
            {images.length > 1 && (
              <div className={styles.noteDots}>
                {images.map((item, index) => (
                  <button key={item.path} type="button"
                    className={index === current ? styles.noteDotOn : styles.noteDot}
                    aria-label={`第 ${index + 1} 张`} onClick={() => setSlide(index)} />
                ))}
              </div>
            )}
            <h3 className={styles.noteTitle}>{title}</h3>
            <p className={styles.noteBody}>{body}</p>
            {!!tags.length && <div className={styles.noteTags}>{tags.map((tag) => <span key={tag}>#{tag}</span>)}</div>}
            <div className={styles.noteWhen}>今天 12:30 · {spec.platform}</div>
            <div className={styles.noteFooter}>
              <span className={styles.noteInput}>说点什么…</span>
              <span>♡ 128</span>
              <span>☆ 42</span>
              <span>评论 9</span>
            </div>
          </div>
        </div>
      </>
    );
  }

  /* ───────── 小红书视频：保留笔记结构 ───────── */
  if (spec.key === 'xiaohongshu' && spec.format === 'video') {
    return (
      <>
        <div className={styles.phone}>
          <div className={styles.phoneScreen}>
            <div className={styles.noteTop}>
              <span className={styles.avatar}>{author.slice(0, 1)}</span>
              <span className={styles.noteUser}>{author}</span>
              <span className={styles.noteFollow}>关注</span>
            </div>
            <div className={styles.noteVideo} style={{ background: cover ? `linear-gradient(160deg, ${toneFor(cover, 0)}, #4A4A52)` : 'var(--bg-subtle)' }}>
              {videos.length ? <PlayGlyph /> : <span className={styles.coverEmpty}><IconVideo size={22} />未选视频</span>}
              <span className={styles.noteDuration}>00:42</span>
            </div>
            <h3 className={styles.noteTitle}>{title}</h3>
            <p className={styles.noteBody}>{body}</p>
            {!!tags.length && <div className={styles.noteTags}>{tags.map((tag) => <span key={tag}>#{tag}</span>)}</div>}
            <div className={styles.noteFooter}>
              <span className={styles.noteInput}>说点什么…</span>
              <span>♡ 86</span>
              <span>☆ 31</span>
              <span>评论 5</span>
            </div>
          </div>
        </div>
      </>
    );
  }

  /* ───────── 竖版视频：抖音 / 快手 / 视频号 ───────── */
  if (spec.format === 'video' && spec.key !== 'bilibili') {
    return (
      <>
        <div className={styles.phone}>
          <div className={styles.dyScreen} style={{ background: cover ? `linear-gradient(165deg, ${toneFor(cover, 0)} 0%, #2C2C33 62%, #141418 100%)` : 'linear-gradient(165deg, #3A3A44, #141418)' }}>
            <div className={styles.dyTop}><span className={styles.dyTabOn}>推荐</span><span>关注</span><span className={styles.dySearch}>⌕</span></div>
            <div className={styles.dyCenter}>{videos.length ? <span className={styles.dyPlay}>▶</span> : <span className={styles.dyEmpty}>未选视频</span>}</div>
            <div className={styles.dySide}>
              <span>♡<small>1.2w</small></span>
              <span>评论<small>386</small></span>
              <span>分享<small>92</small></span>
            </div>
            <div className={styles.dyBottom}>
              <b>@{author}</b>
              <p className={styles.dyCaption}>{title}</p>
              {!!tags.length && <p className={styles.dyTags}>{tags.map((tag) => `#${tag}`).join(' ')}</p>}
              <div className={styles.dyMusic}>♫ 原声 · {author}</div>
            </div>
            <div className={styles.dyProgress}><span /></div>
          </div>
        </div>
      </>
    );
  }

  /* ───────── B站：横版视频 ───────── */
  if (spec.key === 'bilibili') {
    return (
      <>
        <div className={styles.videoWide} style={{ background: cover ? `linear-gradient(150deg, ${toneFor(cover, 0)}, #2A2A32)` : 'linear-gradient(150deg, #3A3A44, #141418)' }}>
          {videos.length ? <PlayGlyph /> : <span className={styles.coverEmpty}><IconVideo size={22} />未选视频</span>}
          <span className={styles.videoWideBadge}>B站 · 视频</span>
        </div>
        <div className={styles.videoWideBody}>
          <b>{title}</b>
          <p>{body}</p>
          {!!tags.length && <div className={styles.articleTags}>{tags.map((tag) => <span key={tag}>{tag}</span>)}</div>}
        </div>
      </>
    );
  }

  /* ───────── X：短帖 ───────── */
  if (spec.format === 'post') {
    return (
      <>
        <div className={styles.postCard}>
          <div className={styles.postHead}>
            <span className={styles.avatar}>{author.slice(0, 1)}</span>
            <div>
              <b>{author}</b>
              <span>@账号 · 现在</span>
            </div>
          </div>
          <p className={styles.postText}>{title && title !== body ? `${title}\n${body}` : body}</p>
          {cover && cover.kind === 'image' && (
            <img className={styles.postMedia} src={mediaUrl(cover.path)} alt={cover.name} />
          )}
          <div className={styles.postActions}><span>评论 12</span><span>转发 8</span><span>喜欢 96</span><span>查看 2,431</span></div>
        </div>
      </>
    );
  }

  /* ───────── 文章：公众号 / 头条 / 掘金 / 知乎 ───────── */
  const tone = spec.key === 'wechat-oa' ? styles.articleWx
    : spec.key === 'toutiao' ? styles.articleTt
      : spec.key === 'juejin' ? styles.articleJj : styles.articleZh;
  return (
    <>
      <div className={`${styles.article} ${tone}`}>
        <div className={styles.articleBar}>
          <span>{spec.platform}</span>
          <span>···</span>
        </div>
        <h2 className={styles.articleTitle}>{title}</h2>
        <div className={styles.articleMeta}>{author} · 今天 12:30</div>
        {cover && (
          <div className={styles.articleCover} style={{ background: toneFor(cover, 0) }}>
            {cover.kind === 'video' ? <PlayGlyph /> : <img className={styles.previewImage} src={mediaUrl(cover.path)} alt={cover.name} />}
          </div>
        )}
        {paragraphs.length ? paragraphs.map((text, index) => (
          <p className={styles.articleP} key={`${index}-${text.slice(0, 8)}`}>{text}</p>
        )) : <p className={styles.articleP}>正文预览</p>}
        {!!tags.length && <div className={styles.articleTags}>{tags.map((tag) => <span key={tag}>{tag}</span>)}</div>}
        <div className={styles.articleEnd}>· 完 ·</div>
      </div>
    </>
  );
}
