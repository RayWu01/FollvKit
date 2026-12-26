import { useState } from 'react';
import type { ReactNode } from 'react';
import { mediaUrl } from '../lib/api';
import type { LabEntry } from '../lib/publishLab';
import {
  formatLabel, plannedTimeText, taskStatusText, timeZoneLabel,
} from '../lib/publishLab';
import Drawer from './ui/Drawer';
import Badge from './ui/Badge';
import { IconAlert, IconCheckCircle, IconClock, IconExternal, IconImage, IconVideo } from './icons';
import styles from './PublishLabDetailDrawer.module.css';

const RAW_STATUS: Record<string, string> = {
  draft: '草稿',
  ready: '待发布',
  published: '已发布',
  empty: '未创建',
  unknown: '状态未知',
};

const isVideoPath = (path: string) => /\.(mp4|mov|webm|m4v)$/i.test(path);
const isSampleMedia = (path: string) => path.startsWith('sample://');

/** 图片可能已被外部删除：加载失败时退化成占位块，不把浏览器破图图标露出来。 */
function ImageThumb({ path, name }: { path: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className={styles.videoThumb} aria-label={`配图缺失：${name}`}>
        <IconImage size={16} />
      </span>
    );
  }
  return (
    <img
      className={styles.thumb}
      src={mediaUrl(path)}
      alt={`配图 ${name}`}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

/** 媒体按稿内顺序展示，序号就是粘贴/上传时的顺序。 */
function MediaList({ media }: { media: string[] }) {
  if (!media.length) {
    return <p className={styles.empty}>这一版没有配图或视频。</p>;
  }
  return (
    <ol className={styles.mediaList}>
      {media.map((path, index) => {
        const name = path.split('/').pop() || path;
        return (
          <li key={`${path}-${index}`} className={styles.mediaItem}>
            <span className={styles.mediaIndex} aria-hidden="true">{index + 1}</span>
            {isSampleMedia(path)
              ? (
                <span className={styles.sampleMedia} aria-label={`样稿配图 ${index + 1}`}>
                  <span>样稿图片</span>
                </span>
              )
              : isVideoPath(path)
                ? (
                  <span className={styles.videoThumb} aria-label={`视频 ${name}`}>
                    <IconVideo size={18} />
                  </span>
                )
                : <ImageThumb path={path} name={name} />}
            <span className={styles.mediaName} title={name}>{isSampleMedia(path) ? `样稿配图 ${index + 1}` : name}</span>
          </li>
        );
      })}
    </ol>
  );
}

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.metaRow}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Meta({ entry }: { entry: LabEntry }) {
  const rows: ReactNode[] = [];
  rows.push(<MetaRow key="platform" label="平台">{entry.specLabel || entry.platformName}</MetaRow>);
  if (entry.kind === 'event') {
    rows.push(<MetaRow key="type" label="类型">{entry.eventType || '平台活动'}</MetaRow>);
    rows.push(<MetaRow key="date" label="日期">{entry.date}{entry.endDate && entry.endDate !== entry.date ? ` 至 ${entry.endDate}` : ''}</MetaRow>);
    return <dl className={styles.meta}>{rows}</dl>;
  }
  if (entry.rawStatus) {
    rows.push(<MetaRow key="raw" label="平台稿状态">{RAW_STATUS[entry.rawStatus] || entry.rawStatus}</MetaRow>);
  }
  if (entry.kind === 'published') {
    rows.push(<MetaRow key="actual" label="实际发布">{entry.actualDate || '日期未知'}{entry.actualTime ? ` ${entry.actualTime}` : entry.actualTimeKnown === false ? '（记录未保存具体时刻）' : ''}</MetaRow>);
    rows.push(<MetaRow key="plan" label="原计划">{entry.planDate ? `${entry.planDate}${entry.planTime ? ` ${entry.planTime}` : ''}` : '记录中没有可靠的原计划日期'}</MetaRow>);
    rows.push(<MetaRow key="source" label="记录来源">{entry.sourceLabel}</MetaRow>);
    return <dl className={styles.meta}>{rows}</dl>;
  }
  if (entry.kind === 'plan') {
    rows.push(<MetaRow key="plan" label="计划日期">{entry.date || '未定日期'}{entry.time ? ` ${entry.time}` : '（未定具体时刻）'}</MetaRow>);
    rows.push(<MetaRow key="source" label="记录来源">{entry.sourceLabel}</MetaRow>);
    return <dl className={styles.meta}>{rows}</dl>;
  }
  if (entry.method === 'auto') {
    rows.push(<MetaRow key="at" label="执行时间">{plannedTimeText(entry)}</MetaRow>);
    rows.push(<MetaRow key="tz" label="时区">{timeZoneLabel()}</MetaRow>);
    rows.push(<MetaRow key="account" label="发布账号">{entry.scheduledAccount || '记录未保存账号'}</MetaRow>);
    rows.push(<MetaRow key="task" label="任务状态">{taskStatusText(entry)}</MetaRow>);
  } else if (entry.method === 'unknown') {
    rows.push(<MetaRow key="method" label="发布方式">未确认</MetaRow>);
    rows.push(<MetaRow key="at" label="记录时间">{plannedTimeText(entry)}</MetaRow>);
    rows.push(<MetaRow key="hint" label="说明">旧记录缺少可靠的任务状态，时间仅作参考。</MetaRow>);
  } else {
    rows.push(<MetaRow key="method" label="发布方式">手动发布</MetaRow>);
    rows.push(<MetaRow key="plan" label="计划时间">{plannedTimeText(entry)}</MetaRow>);
    rows.push(<MetaRow key="account" label="发布账号">{entry.scheduledAccount || '未指定账号（按平台默认账号）'}</MetaRow>);
  }
  if (entry.kind === 'review') {
    rows.push(<MetaRow key="raw-state" label="不一致原因">{entry.reviewReason}</MetaRow>);
    rows.push(<MetaRow key="task-time" label="任务时间">{entry.date ? `${entry.date}${entry.time ? ` ${entry.time}` : ''}` : '记录未保存时间'}</MetaRow>);
  }
  rows.push(<MetaRow key="state" label="当前状态">
    <Badge tone={entry.tone} dot>{entry.stateLabel}</Badge>
  </MetaRow>);
  return <dl className={styles.meta}>{rows}</dl>;
}

export interface PublishLabDetailDrawerProps {
  entry: LabEntry;
  onClose: () => void;
  footer?: ReactNode;
  /** 样稿模式下的额外说明或操作提示 */
  notice?: ReactNode;
}

/**
 * 发布工作台详情抽屉。只读展示，不提供定稿、排期、发布或记录操作；
 * 样稿模式需要的按钮由页面通过 footer 传入。
 */
export default function PublishLabDetailDrawer({
  entry, onClose, footer, notice,
}: PublishLabDetailDrawerProps) {
  const isAutoEntry = entry.kind === 'auto'
    || ((entry.kind === 'queue' || entry.kind === 'review') && entry.method === 'auto');
  const frozen = isAutoEntry && entry.snapshot ? entry.snapshot : null;
  const title = frozen?.title || entry.title;
  const body = frozen?.body ?? entry.body ?? '';
  const tags = frozen?.tags ?? entry.tags ?? '';
  const media = frozen?.media ?? entry.media;
  const currentTitleDiff = Boolean(frozen && frozen.title !== entry.title);
  const currentBodyDiff = Boolean(frozen && frozen.body !== (entry.body || ''));
  const snapshotMissing = isAutoEntry && !entry.snapshot;
  const showDanger = entry.tone === 'danger' && (entry.kind === 'review' || entry.kind === 'queue');

  return (
    <Drawer
      open
      onClose={onClose}
      width={560}
      title={entry.title}
      description={[entry.specLabel, entry.stateLabel].filter(Boolean).join(' · ')}
      headerActions={entry.officialUrl
        ? (
          <a className={styles.official} href={entry.officialUrl} target="_blank" rel="noopener noreferrer">
            官方发布页<IconExternal size={12} />
          </a>
        )
        : undefined}
      footer={footer}
    >
      <div className={styles.body}>
        {(showDanger || entry.kind === 'review') && (
          <div className={`${styles.callout} ${styles.calloutDanger}`} role="note">
            <IconAlert size={16} />
            <div>
              <strong>{entry.reviewReason || entry.stateLabel}</strong>
              {entry.scheduledMessage && <p>{entry.scheduledMessage}</p>}
              {entry.kind === 'review' && <p>实验版只读：不会取消、重建或重试这条定时任务。</p>}
            </div>
          </div>
        )}

        {isAutoEntry && (
          <div className={`${styles.callout} ${styles.calloutInfo}`} role="note">
            <IconClock size={16} />
            <div>
              <strong>展示的是定时版本</strong>
              <p>
                执行时间 {plannedTimeText(entry)}（{timeZoneLabel()}）。
                {entry.currentDiffers || currentTitleDiff || currentBodyDiff
                  ? ' 当前稿件在定时后又被编辑过，实际发布使用排队时冻结的版本；下面是冻结稿。'
                  : ' 当前稿件与排队时一致。'}
              </p>
            </div>
          </div>
        )}

        {snapshotMissing && (
          <div className={`${styles.callout} ${styles.calloutWarning}`} role="note">
            <IconAlert size={16} />
            <div>
              <strong>缺少定时快照</strong>
              <p>这条旧记录没有保存排队时的正文和媒体，下面显示的是当前稿件，不能当作已冻结版本。</p>
            </div>
          </div>
        )}

        {entry.kind === 'published' && (
          <div className={`${styles.callout} ${styles.calloutSuccess}`} role="note">
            <IconCheckCircle size={16} />
            <div>
              <strong>已发布记录 · 只读</strong>
              <p>
                实际发布日期按 {entry.actualDate || '记录日期'} 展示
                {entry.planDate ? `，原计划 ${entry.planDate} 仅作保留。` : '。'}
              </p>
            </div>
          </div>
        )}

        <Meta entry={entry} />

        {entry.officialUrl && (
          <p className={styles.hint}>
            官方发布页需要在该平台自己的登录状态下操作；FollvKit 不会迁移或使用这里的登录态。
          </p>
        )}

        <section className={styles.section} aria-labelledby="plab-detail-title">
          <h3 id="plab-detail-title">标题</h3>
          <p className={styles.titleText}>{title || <span className={styles.empty}>（空）</span>}</p>
          {entry.masterTitle && entry.masterTitle !== entry.title && (
            <p className={styles.masterTitle}>母稿标题：{entry.masterTitle}</p>
          )}
          {currentTitleDiff && <p className={styles.diffHint}>当前稿标题与定时版本不同。</p>}
        </section>

        <section className={styles.section}>
          <h3>正文</h3>
          <p className={styles.bodyText}>{body.trim() || <span className={styles.empty}>（空）</span>}</p>
          {currentBodyDiff && <p className={styles.diffHint}>当前稿正文已和定时版本不同。</p>}
        </section>

        <section className={styles.section}>
          <h3>标签</h3>
          <p className={styles.bodyText}>{tags.trim() || <span className={styles.empty}>（无）</span>}</p>
        </section>

        <section className={styles.section}>
          <h3>媒体 · {media.length} 个 <small>{formatLabel(entry.format)}</small></h3>
          <MediaList media={media} />
        </section>

        {entry.nextStep && (
          <section className={styles.nextStep}>
            <h3>下一步</h3>
            <p>{entry.nextStep}</p>
          </section>
        )}

        {entry.kind === 'queue' && entry.method === 'manual' && (
          <p className={styles.hint}>
            查看这个抽屉不会领取材料、不会记录发布，也不会改变排期。
            真正的办理请走原发布中心或官方页面。
          </p>
        )}

        {notice}
      </div>
    </Drawer>
  );
}
