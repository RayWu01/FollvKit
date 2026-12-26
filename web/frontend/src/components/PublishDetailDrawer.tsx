import { useMemo, useState } from 'react';
import { mediaUrl } from '../lib/api';
import type { ContentMedia, ContentVariant, PublishQueueRow } from '../lib/api';
import { SPEC_BY_ID, defaultSpecForPlatform } from '../types/platform-spec';
import StoryBoardPreview from '../pages/StoryBoardPreview';
import Drawer from './ui/Drawer';
import Button from './ui/Button';
import Badge from './ui/Badge';
import ContentSkillDrawer from './ContentSkillDrawer';
import { extractComplianceHighlight } from '../lib/contentSkills';
import type { ContentSkillRunRecord } from '../lib/contentSkills';
import { IconCopy, IconCheck, IconSparkle, IconTrash, IconExternal, IconVideo } from './icons';
import styles from './PublishDetailDrawer.module.css';

/** 判定素材类型：队列里只有路径，没有宽高元信息。 */
const isVideoPath = (path: string) => /\.(mp4|mov|webm|m4v)$/i.test(path);

/**
 * 把队列行拼成预览组件需要的形状。
 *
 * StoryBoardPreview 原本吃 ContentVariant + 素材池，这里从队列行反推一份最小结构，
 * 避免为了看一眼预览再请求一次内容详情。
 */
function toVariant(row: PublishQueueRow): ContentVariant {
  return {
    specId: row.specId,
    platform: row.platform,
    format: row.format as ContentVariant['format'],
    title: row.title,
    body: row.body,
    tags: row.tags,
    media: row.media,
    status: (row.status === 'published' ? 'published' : 'draft') as ContentVariant['status'],
    basedOn: 0,
  };
}

function toPool(media: string[]): ContentMedia[] {
  return media.map((path) => {
    const name = path.split('/').pop() || path;
    const video = isVideoPath(path);
    return {
      name,
      path,
      kind: video ? 'video' : 'image',
      source: 'unknown',
      width: null,
      height: null,
      aspect: null,
      inContent: true,
      isCover: false,
      role: 'asset',
      size: 0,
      mtime: 0,
    };
  });
}

/** 逐字段复制的行：字段名 + 内容预览 + 复制按钮。 */
function FieldRow({
  label, value, hint, onCopied,
}: { label: string; value: string; hint?: string; onCopied: () => void }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      onCopied();
      window.setTimeout(() => setDone((v) => (v ? false : v)), 1500);
    } catch {
      /* 浏览器拒绝写剪贴板时保持原样，用户仍可手动选中 */
    }
  };
  return (
    <div className={styles.field}>
      <div className={styles.fieldHead}>
        <span className={styles.fieldLabel}>
          {label}
          {hint && <span className={styles.fieldHint}>{hint}</span>}
        </span>
        <Button variant="ghost" size="sm"
          icon={done ? <IconCheck size={13} /> : <IconCopy size={13} />}
          disabled={!value.trim()} onClick={() => void copy()}>
          {done ? '已复制' : '复制'}
        </Button>
      </div>
      <p className={styles.fieldValue}>{value.trim() || <span className={styles.empty}>（空）</span>}</p>
    </div>
  );
}

export interface PublishDetailDrawerProps {
  row: PublishQueueRow | null;
  onClose: () => void;
  /** 逐张保存素材 */
  onSaveMedia?: (path: string) => void;
  /** 标记为已发布（填链接） */
  onMarkPublished?: (row: PublishQueueRow, url: string) => Promise<void> | void;
  /** 从发布队列移出（内容仍保留） */
  onRemoveFromQueue?: (row: PublishQueueRow, reason: string) => Promise<void> | void;
  persona?: string;
}

/**
 * 手动发布的详情抽屉。
 *
 * 因为平台用人工发布，这里的目标是「看得见、拿得走」：
 * 先看清发出去是什么样，再把标题/正文/话题分开复制，素材逐张存到本地，
 * 最后回到这里记一笔「已发布」或「移出队列」。
 */
export default function PublishDetailDrawer({
  row, onClose, onSaveMedia, onMarkPublished, onRemoveFromQueue, persona,
}: PublishDetailDrawerProps) {
  const [publishedUrl, setPublishedUrl] = useState('');
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [complianceOpen, setComplianceOpen] = useState(false);
  const [lastCompliance, setLastCompliance] = useState<{
    key: string;
    run: ContentSkillRunRecord;
  } | null>(null);

  const spec = useMemo(
    () => (row ? SPEC_BY_ID[row.specId] ?? defaultSpecForPlatform(row.platform) : null),
    [row],
  );
  const pool = useMemo(() => (row ? toPool(row.media) : []), [row]);
  const variant = useMemo(() => (row ? toVariant(row) : undefined), [row]);

  if (!row || !spec) return null;

  const counts = (() => {
    const titleOver = spec.titleLimit != null && row.title.length > spec.titleLimit;
    const bodyOver = row.body.length > spec.bodyLimit;
    const titleHint = spec.titleLimit != null ? `${row.title.length}/${spec.titleLimit}` : `${row.title.length} 字`;
    const bodyHint = `${row.body.length}/${spec.bodyLimit}`;
    return { titleOver, bodyOver, titleHint, bodyHint };
  })();

  const markPublished = async () => {
    if (!onMarkPublished) return;
    setBusy(true);
    try { await onMarkPublished(row, publishedUrl.trim()); } finally { setBusy(false); }
  };

  const removeFromQueue = async () => {
    if (!onRemoveFromQueue) return;
    setBusy(true);
    try { await onRemoveFromQueue(row, reason.trim()); } finally { setBusy(false); }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width={600}
      title={row.contentTitle || '(未命名内容)'}
      description={`${row.platformName} · ${spec.label.split('·').pop()?.trim() || spec.label}`}
      headerActions={
        <>
          <Button variant="secondary" size="sm" icon={<IconSparkle size={12} />}
            onClick={() => setComplianceOpen(true)}>
            合规审核
          </Button>
          {row.officialUrl && (
            <a className={styles.official} href={row.officialUrl} target="_blank" rel="noopener noreferrer">
              官方发布页<IconExternal size={12} />
            </a>
          )}
        </>
      }
      footer={
        removing ? (
          <div className={styles.footerRow}>
            <input className={styles.input} value={reason} placeholder="移出原因（可选，例如：选题不合适）"
              aria-label="移出原因" onChange={(e) => setReason(e.target.value)} />
            <Button variant="ghost" size="sm" onClick={() => setRemoving(false)}>取消</Button>
            <Button variant="danger" size="sm" icon={<IconTrash size={14} />}
              disabled={busy} onClick={() => void removeFromQueue()}>确认移出</Button>
          </div>
        ) : (
          <div className={styles.footerRow}>
            <Button variant="ghost" size="sm" icon={<IconTrash size={14} />}
              onClick={() => setRemoving(true)}>移出队列</Button>
            <span className={styles.spacer} />
            <input className={styles.input} value={publishedUrl} placeholder="作品链接 https://…"
              aria-label="作品链接" onChange={(e) => setPublishedUrl(e.target.value)} />
            <Button variant="primary" size="sm"
              disabled={busy || (publishedUrl.trim() !== '' && !publishedUrl.trim().startsWith('https://'))}
              onClick={() => void markPublished()}>标记已发布</Button>
          </div>
        )
      }
    >
      <div className={styles.body}>
        {lastCompliance && lastCompliance.key === `${row.contentId}::${row.specId}` && (() => {
          const highlight = extractComplianceHighlight(
            lastCompliance.run.result,
            Boolean(lastCompliance.run.degraded),
          );
          const tone = highlight.tone === 'danger' ? 'danger'
            : highlight.tone === 'warning' ? 'progress'
              : highlight.tone === 'success' ? 'success' : 'neutral';
          return (
            <div className={styles.done} role="status">
              <Badge tone={tone} dot>{highlight.label}</Badge>
              <span> {highlight.summary}</span>
              <Button variant="ghost" size="sm" onClick={() => setComplianceOpen(true)}>查看报告</Button>
            </div>
          );
        })()}

        <section className={styles.previewWrap} aria-label="平台预览">
          <StoryBoardPreview spec={spec} variant={variant} pool={pool} persona={persona} />
        </section>

        <section className={styles.fields}>
          <FieldRow label="标题" value={row.title}
            hint={counts.titleOver ? `${counts.titleHint} 超出上限` : counts.titleHint}
            onCopied={() => {}} />
          <FieldRow label="正文" value={row.body}
            hint={counts.bodyOver ? `${counts.bodyHint} 超出上限` : counts.bodyHint}
            onCopied={() => {}} />
          <FieldRow label="话题" value={row.tags} onCopied={() => {}} />
        </section>

        <section className={styles.mediaSection}>
          <div className={styles.mediaHead}>
            <span className={styles.fieldLabel}>素材 · {row.media.length} 个</span>
            {row.media.length > 0 && onSaveMedia && (
              <Button variant="ghost" size="sm"
                onClick={() => row.media.forEach((path) => onSaveMedia(path))}>
                全部保存
              </Button>
            )}
          </div>
          {row.media.length === 0
            ? <p className={styles.empty}>这一版没有素材。{spec.mediaRequired ? '该平台必须带素材。' : ''}</p>
            : (
              <ul className={styles.mediaGrid}>
                {row.media.map((path, index) => {
                  const name = path.split('/').pop() || path;
                  const video = isVideoPath(path);
                  return (
                    <li key={path} className={styles.mediaItem}>
                      <span className={styles.mediaThumb}>
                        {video
                          ? <span className={styles.videoMark}><IconVideo size={16} /></span>
                          : <img src={mediaUrl(path)} alt="" loading="lazy" />}
                        <span className={styles.mediaIndex}>{index + 1}</span>
                      </span>
                      <span className={styles.mediaName} title={name}>{name}</span>
                      {onSaveMedia && (
                        <Button variant="ghost" size="sm" onClick={() => onSaveMedia(path)}>保存</Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          <p className={styles.hint}>
            保存后到平台的上传框里多选即可。素材文件仍在内容目录下，保存只是复制一份到下载目录。
          </p>
        </section>

        {row.status === 'published' && (
          <p className={styles.done}>
            <Badge tone="success" dot>已发布</Badge>
            {row.scheduledMessage ? ` ${row.scheduledMessage}` : ' 这条已经记录过发布。'}
          </p>
        )}
      </div>

      <ContentSkillDrawer
        open={complianceOpen}
        onClose={() => setComplianceOpen(false)}
        mode="compliance"
        context={{
          contentId: row.contentId,
          specId: row.specId,
          title: row.title,
          body: row.body,
          tags: row.tags,
          platform: row.platform,
          platformLabel: row.platformName,
          persona,
        }}
        skillRuns={lastCompliance && lastCompliance.key === `${row.contentId}::${row.specId}`
          ? [lastCompliance.run]
          : []}
        onRunRecorded={(run) => setLastCompliance({ key: `${row.contentId}::${row.specId}`, run })}
      />
    </Drawer>
  );
}
