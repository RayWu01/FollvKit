import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createSchedule, exportManualPackage, fetchContentMedia, mediaUrl, saveContent,
  uploadContentMedia,
} from '../../lib/api';
import type { ContentDocument, ContentMedia, MediaSource } from '../../lib/api';
import { IconCheck, IconCopy, IconImage, IconPlus, IconCalendar, IconTrash, IconExternal, IconAlert } from '../icons';
import Button from './Button';
import Badge from './Badge';
import styles from './PublishSettings.module.css';
import { CONTENT_PLATFORMS } from '../../types/content';
import { defaultSpecForPlatform } from '../../types/platform-spec';
import { coverAspectWarnings } from '../../lib/mediaAspect';

/** 来源标签：说明这张图是谁产生的，不再用它暗示用途。 */
const SOURCE_LABEL: Record<MediaSource, string> = {
  user: '上传',
  skills: '生成',
  unknown: '未标注',
};

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface PublishSettingsProps {
  doc: ContentDocument;
  /** 当前编辑中的标题与正文（保存与导出用） */
  title: string;
  body: string;
  onSaved: (doc: ContentDocument) => void;
  /** 已选图片（按顺序），由编辑器与预览共用 */
  selectedMedia: string[];
  onSelectedMediaChange: (paths: string[]) => void;
  onNotice: (message: string) => void;
  /** 从媒体库跳进来时置 true：挂载后把「图片与视频」区滚到视野中间 */
  focusMedia?: boolean;
}

/**
 * 发布设置：跟在正文编辑器下面的同一列，不再单独占一个页面。
 * 负责平台选择、话题标签、图片排序、导出与排期。
 */
export default function PublishSettings({
  doc, title, body, onSaved, selectedMedia, onSelectedMediaChange, onNotice, focusMedia = false,
}: PublishSettingsProps) {
  const [platforms, setPlatforms] = useState<string[]>(doc.platforms.length ? doc.platforms : ['xiaohongshu']);
  const [tags, setTags] = useState(doc.tags || '');
  const [media, setMedia] = useState<ContentMedia[]>([]);
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState('');
  const [saving, setSaving] = useState(false);
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const mediaBlockRef = useRef<HTMLDivElement | null>(null);
  // 画幅提醒被「就这样发」暂时忽略；换封面后重新提醒一次
  const [aspectAck, setAspectAck] = useState(false);

  // 从媒体库点「去编辑」进来：这段在编辑器下方，直接滚到图片区，省一次找。
  // 等一拍再滚，让 StoryEditor 与右侧预览先完成首屏布局，否则位置会偏。
  useEffect(() => {
    if (!focusMedia) return;
    const timer = window.setTimeout(() => {
      mediaBlockRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [focusMedia]);

  useEffect(() => {
    if (!doc.id) return;
    fetchContentMedia(doc.id)
      .then((r) => setMedia(r.items))
      .catch(() => setMedia([]));
  }, [doc.id]);

  /** 封面画幅：取选用顺序里的第一张。视频现在也能读到宽高，所以一律适用。 */
  const coverAspect = useMemo(() => {
    const cover = selectedMedia[0];
    if (!cover) return null;
    return media.find((item) => item.path === cover)?.aspect ?? null;
  }, [selectedMedia, media]);

  /** 已选平台里，画幅要求与封面不一致的（只提示，不阻断发布）。 */
  const aspectWarnings = useMemo(
    () => coverAspectWarnings(platforms, coverAspect, (key) => {
      const spec = defaultSpecForPlatform(key);
      const label = CONTENT_PLATFORMS.find((item) => item.key === key)?.label ?? key;
      return { label, aspect: spec.aspect };
    }),
    [platforms, coverAspect],
  );

  // 换了封面就重新提醒：这是新的一次选择，旧的「就这样发」不该继续生效
  const coverKey = selectedMedia[0] ?? '';
  useEffect(() => { setAspectAck(false); }, [coverKey]);

  const togglePlatform = (key: string) =>
    setPlatforms((prev) => (prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key]));

  /** 点图片切换「选中 / 取消」，选中顺序即发布顺序 */
  const toggleMedia = (path: string) =>
    onSelectedMediaChange(
      selectedMedia.includes(path) ? selectedMedia.filter((p) => p !== path) : [...selectedMedia, path],
    );

  const persist = async () => {
    setSaving(true);
    try {
      const saved = await saveContent({
        ...doc, title, body, platforms, tags, media: selectedMedia,
      });
      onSaved(saved);
      onNotice('已保存');
      return saved;
    } catch (e) {
      onNotice(e instanceof Error ? e.message : '保存失败');
      throw e;
    } finally { setSaving(false); }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      const saved = await uploadContentMedia(doc.id, Array.from(files));
      setMedia((prev) => [...saved, ...prev]);
      onSelectedMediaChange([...selectedMedia, ...saved.map((m) => m.path)]);
      onNotice(`已上传 ${saved.length} 个文件`);
    } catch (e) {
      onNotice(e instanceof Error ? e.message : '上传失败');
    } finally {
      setUploading(false);
      if (uploadRef.current) uploadRef.current.value = '';
    }
  };

  const exportPackage = async () => {
    const key = platforms[0] || 'xiaohongshu';
    setExporting(key);
    try {
      await persist();
      const result = await exportManualPackage(key, { title, body, tags, media: selectedMedia, reviewed: true });
      const a = window.document.createElement('a');
      a.href = mediaUrl(result.path);
      a.download = result.filename;
      window.document.body.appendChild(a); a.click(); a.remove();
      onNotice('已生成稿件包并下载');
    } catch (e) {
      onNotice(e instanceof Error ? e.message : '导出失败');
    } finally { setExporting(''); }
  };

  const addToCalendar = async () => {
    try {
      await persist();
      await createSchedule({
        content_id: doc.id,
        title: title.trim() || body.slice(0, 20),
        date: today(), time: '',
        platform: CONTENT_PLATFORMS.find((p) => p.key === platforms[0])?.label || '',
        status: 'draft',
        note: body,
      });
      onNotice('已存为日历草稿，不会自动发布');
    } catch (e) {
      onNotice(e instanceof Error ? e.message : '排期失败');
    }
  };

  const publishUrl = CONTENT_PLATFORMS.find((p) => p.key === platforms[0])?.key === 'wechat-oa'
    ? 'https://mp.weixin.qq.com/'
    : 'https://creator.xiaohongshu.com/publish/publish?source=official';

  return (
    <section className={styles.settings} aria-label="发布设置">
      <header className={styles.head}>
        <h3 className={styles.title}>发布设置</h3>
        <span className={styles.hint}>最终提交仍在官方页面完成，这里只做整理与导出。</span>
      </header>

      {/* 目标平台 */}
      <div className={styles.field}>
        <span className={styles.label}>目标平台</span>
        <div className={styles.chips}>
          {CONTENT_PLATFORMS.map((p) => (
            <button
              key={p.key}
              className={[styles.chip, platforms.includes(p.key) ? styles.chipOn : ''].filter(Boolean).join(' ')}
              onClick={() => togglePlatform(p.key)}
              aria-pressed={platforms.includes(p.key)}
            >
              {p.label}
            </button>
          ))}
        </div>

        {coverAspect && aspectWarnings.length > 0 && !aspectAck && (
          <p className={styles.aspectNotice} role="status">
            <IconAlert size={13} aria-hidden="true" />
            <span>
              当前封面是 {coverAspect}，但
              {aspectWarnings.map((item) => ` ${item.label}要 ${item.need}`).join('、')}
              ，发布时平台会自动居中裁剪，可能切到主体。
            </span>
            <button type="button" className={styles.aspectAck} onClick={() => setAspectAck(true)}>
              就这样发
            </button>
          </p>
        )}
      </div>

      {/* 话题标签 */}
      <label className={styles.field}>
        <span className={styles.label}>话题标签</span>
        <input
          className={styles.input}
          value={tags}
          placeholder="用逗号分隔，例如：职场,效率,复盘"
          onChange={(e) => setTags(e.target.value)}
        />
        {tags.trim() && (
          <span className={styles.tagPreview}>
            {tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean).map((t) => (
              <span key={t} className={styles.tag}>#{t.replace(/^#/, '')}</span>
            ))}
          </span>
        )}
      </label>

      {/* 图片 */}
      <div className={styles.field} ref={mediaBlockRef}>
        <div className={styles.mediaHead}>
          <span className={styles.label}>
            图片与视频
            <span className={styles.count}>{selectedMedia.length} / {media.length}</span>
          </span>
          <div className={styles.mediaActions}>
            <Button variant="secondary" size="sm" icon={<IconPlus size={13} />}
              disabled={uploading} onClick={() => uploadRef.current?.click()}>
              {uploading ? '上传中…' : '上传'}
            </Button>
            <input ref={uploadRef} type="file" accept="image/*,video/*" multiple hidden
              onChange={(e) => void upload(e.target.files)} />
            {selectedMedia.length > 0 && (
              <Button variant="ghost" size="sm" icon={<IconTrash size={13} />}
                onClick={() => onSelectedMediaChange([])}>清空</Button>
            )}
          </div>
        </div>

        {media.length === 0 ? (
          <p className={styles.empty}>
            <IconImage size={16} />
            这篇还没有图片。上传后会按选中顺序出现在右侧预览里。
          </p>
        ) : (
          <ul className={styles.mediaGrid}>
            {media.map((item) => {
              const index = selectedMedia.indexOf(item.path);
              return (
                <li key={item.path}>
                  <button
                    className={[styles.thumb, index >= 0 ? styles.thumbOn : ''].filter(Boolean).join(' ')}
                    onClick={() => toggleMedia(item.path)}
                    title={[item.name, SOURCE_LABEL[item.source], item.aspect].filter(Boolean).join(' · ')}
                    aria-pressed={index >= 0}
                  >
                    {item.kind === 'image'
                      ? <img src={mediaUrl(item.path)} alt={item.name} loading="lazy" />
                      : <span className={styles.videoTag}>视频</span>}
                    {index >= 0 && <span className={styles.order}>{index + 1}</span>}
                    <span className={styles.role}>
                      {SOURCE_LABEL[item.source]}{item.aspect ? ` · ${item.aspect}` : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 动作 */}
      <div className={styles.actions}>
        <Button variant="secondary" size="sm" icon={<IconCalendar size={14} />} onClick={() => void addToCalendar()}>
          存为日历草稿
        </Button>
        <Button variant="secondary" size="sm" icon={<IconCopy size={14} />}
          disabled={!!exporting} onClick={() => void exportPackage()}>
          {exporting ? '打包中…' : '导出稿件包'}
        </Button>
        <a className={styles.link} href={publishUrl} target="_blank" rel="noopener noreferrer">
          <IconExternal size={14} />打开官方发布页
        </a>
        <span className={styles.saveState}>
          {saving ? '保存中…' : <><IconCheck size={13} />已同步</>}
        </span>
      </div>

      {platforms.length > 1 && (
        <p className={styles.note}>
          已选 {platforms.length} 个平台，导出时按
          {' '}
          <Badge tone="neutral">{CONTENT_PLATFORMS.find((p) => p.key === platforms[0])?.label}</Badge>
          {' '}
          生成；其余平台请在官方页分别粘贴。
        </p>
      )}
    </section>
  );
}
