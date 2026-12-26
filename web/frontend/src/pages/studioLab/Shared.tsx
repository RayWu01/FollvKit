/**
 * 作品工作台（实验版）的共享控件：素材缩略图、素材选择器、策划摘要、
 * 问题清单、演示技能面板与交付回执。
 *
 * 组件只负责展示与本地交互，所有写入都通过父级传进来的回调完成，
 * 这样「结果只回到原目标」「保存失败不假装成功」这些规则只有一处实现。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Drawer from '../../components/ui/Drawer';
import Modal from '../../components/ui/Modal';
import {
  IconAlert, IconCheck, IconChevron, IconCopy, IconExternal, IconImage, IconPlus,
  IconRefresh, IconVideo,
} from '../../components/icons';
import { fetchMediaLibrary, mediaUrl } from '../../lib/api';
import type { MediaLibraryItem } from '../../lib/api';
import {
  formatSpecLabel, hashText, runInputStale, SPEC_BY_ID,
  type LabAssetRef, type LabIssue, type LabProject, type LabReceipt, type LabReceiptFile,
  type LabSkillCopy, type LabSkillRun, type LabVariant,
} from '../../lib/studioLab';
import { getLabFile, putUploadFile } from '../../lib/studioLabFiles';
import { useResolvedUrl } from './useResolvedAssets';
import type { DemoSkillDefinition } from '../../lib/studioLabSample';
import { SAMPLE_ASSET_LIST, SKILL_CAPABILITY_NOTE } from '../../lib/studioLabSample';
import styles from '../StudioLab.module.css';

/* ------------------------------------------------------------------ */
/* 素材                                                                */
/* ------------------------------------------------------------------ */

export function AssetThumb({
  asset, compact = false, onBroken,
}: { asset: LabAssetRef; compact?: boolean; onBroken?: (id: string) => void }) {
  const { url, missing } = useResolvedUrl(asset);
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [asset.id, url]);
  const failed = missing || broken;
  useEffect(() => {
    if (failed) onBroken?.(asset.id);
  }, [failed, asset.id, onBroken]);
  return (
    <div className={[styles.thumb, compact ? styles.thumbCompact : '', failed ? styles.thumbBroken : ''].filter(Boolean).join(' ')}>
      {url && !failed ? (
        asset.mediaKind === 'video' ? (
          <video src={url} muted preload="metadata" playsInline aria-label={asset.name} />
        ) : (
          <img src={url} alt={asset.name} onError={() => setBroken(true)} />
        )
      ) : (
        <span className={styles.thumbFallback}>
          {asset.mediaKind === 'video' ? <IconVideo size={18} /> : <IconImage size={18} />}
          <small>{failed ? '文件不可读' : '读取中'}</small>
        </span>
      )}
    </div>
  );
}

/** 可播放的视频（上传文件也要能拿到 object URL）。 */
export function PlayableVideo({
  asset, className, poster,
}: { asset: LabAssetRef; className?: string; poster?: string }) {
  const { url, missing } = useResolvedUrl(asset);
  if (missing || !url) {
    return <div className={[styles.previewMissing, className ?? ''].filter(Boolean).join(' ')}>视频文件读不到，请重新上传或替换</div>;
  }
  return <video className={className} src={url} controls preload="metadata" playsInline poster={poster} />;
}

export function AssetMeta({ asset }: { asset: LabAssetRef }) {
  return (
    <span className={styles.assetMeta}>
      <span className={styles.assetName}>{asset.name}</span>
      <span className={styles.muted}>{asset.aspect ?? '画幅未知'} · {asset.sourceLabel}</span>
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* 保存状态                                                            */
/* ------------------------------------------------------------------ */

export function SaveStatusLine({
  status, message, onRetry,
}: { status: string; message: string; onRetry?: () => void }) {
  if (status === 'saved' || status === 'idle') return null;
  if (status === 'saving') {
    return <span className={styles.saveLine} role="status"><span className={styles.spinner} aria-hidden /> 保存中…</span>;
  }
  return (
    <span className={styles.saveLineError} role="alert">
      <IconAlert size={14} /> {message || '保存失败'}
      {onRetry && <Button size="sm" variant="ghost" onClick={onRetry}>重试保存</Button>}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* 策划摘要                                                            */
/* ------------------------------------------------------------------ */

export function PlanSummary({ project }: { project: LabProject }) {
  const [open, setOpen] = useState(true);
  const source = project.source;
  const badges: { label: string; value: string }[] = [
    { label: '来源', value: source.upstream === 'sample' ? '示例策划' : source.upstream === 'ideas' ? '选题库' : source.origin === 'v1' ? '旧实验草稿' : source.origin === 'imported' ? '正式稿件副本' : '手工新建' },
    { label: '读者', value: source.audience || '未填写' },
    { label: '角度', value: source.angle || '未填写' },
    { label: '目标日期', value: source.dueDate || '未填写' },
  ];
  return (
    <section className={styles.planCard} aria-label="策划摘要">
      <button type="button" className={styles.planHead} onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={styles.planTitle}>策划摘要</span>
        {!open && <span className={styles.planCollapsedText}>{source.title || project.name}</span>}
        <span className={styles.spacer} />
        <span className={styles.muted}>{open ? '收起' : '展开'}</span>
        <IconChevron size={14} className={open ? styles.chevOpen : ''} />
      </button>
      {open && (
        <div className={styles.planBody}>
          <p className={styles.planSummary}>{source.summary || '这份策划没有摘要，可以在这里补写母稿。'}</p>
          <dl className={styles.planFacts}>
            {badges.map((item) => (
              <div key={item.label} className={styles.planFact}>
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
            <div className={styles.planFact}>
              <dt>计划版本</dt>
              <dd className={styles.chipRow}>
                {source.targetSpecs.length ? source.targetSpecs.map((specId) => (
                  <Badge key={specId} tone="neutral">{formatSpecLabel(specId)}</Badge>
                )) : <span className={styles.muted}>未指定，确认母稿时再选</span>}
              </dd>
            </div>
          </dl>
          {source.materials.length > 0 && (
            <div className={styles.planMaterials}>
              <span className={styles.fieldLabel}>参考材料与出处</span>
              <ul>
                {source.materials.map((material, index) => (
                  <li key={`${material.label}-${index}`}>
                    {material.url ? (
                      <a href={material.url} target="_blank" rel="noreferrer">{material.label} <IconExternal size={12} /></a>
                    ) : material.label}
                    <span className={styles.muted}> · {material.source}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!!source.degraded?.length && (
            <details className={styles.degraded}>
              <summary>真实系统缺少哪些字段，怎么降级</summary>
              <ul>{source.degraded.map((item) => <li key={item}>{item}</li>)}</ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 素材选择器                                                          */
/* ------------------------------------------------------------------ */

export type PickerKind = 'image' | 'video' | 'both';

export interface MediaPickerRequest {
  title: string;
  kind: PickerKind;
  /** 是否允许多选；默认单选 */
  multiple?: boolean;
  onPick: (assets: LabAssetRef[]) => void;
}

function matchesKind(asset: { mediaKind: 'image' | 'video' }, kind: PickerKind): boolean {
  return kind === 'both' || asset.mediaKind === kind;
}

function assetFromLibrary(item: MediaLibraryItem, projectTitle: string): LabAssetRef {
  return {
    id: `lib_${hashText(item.path)}`,
    kind: 'library',
    name: item.name,
    mediaKind: item.kind,
    aspect: item.aspect ?? undefined,
    sourceLabel: `正式媒体库（只读） · ${projectTitle}`,
    path: item.path,
    mtime: item.mtime,
    bytes: item.size,
  };
}

function simplifyAspect(width: number, height: number): string | undefined {
  if (!width || !height) return undefined;
  const ratio = width / height;
  const known: [string, number][] = [['3:4', 3 / 4], ['9:16', 9 / 16], ['16:9', 16 / 9], ['1:1', 1], ['4:3', 4 / 3]];
  for (const [label, value] of known) {
    if (Math.abs(ratio - value) < 0.02) return label;
  }
  return undefined;
}

async function probeFile(file: File): Promise<{ aspect?: string; mediaKind: 'image' | 'video' }> {
  const isVideo = file.type.startsWith('video/');
  const url = URL.createObjectURL(file);
  try {
    if (isVideo) {
      const meta = await new Promise<{ width: number; height: number } | null>((resolve) => {
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.onloadedmetadata = () => resolve({ width: video.videoWidth, height: video.videoHeight });
        video.onerror = () => resolve(null);
        video.src = url;
      });
      return { mediaKind: 'video', aspect: meta ? simplifyAspect(meta.width, meta.height) : undefined };
    }
    const meta = await new Promise<{ width: number; height: number } | null>((resolve) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve(null);
      image.src = url;
    });
    return { mediaKind: 'image', aspect: meta ? simplifyAspect(meta.width, meta.height) : undefined };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function MediaPickerDrawer({
  request, onClose,
}: { request: MediaPickerRequest | null; onClose: () => void }) {
  const [tab, setTab] = useState<'sample' | 'library' | 'upload'>('sample');
  const [library, setLibrary] = useState<{ loading: boolean; error: string; items: { asset: LabAssetRef; title: string }[] }>({
    loading: false, error: '', items: [],
  });
  const [uploadError, setUploadError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!request) return;
    setTab('sample');
    setSelected([]);
    setUploadError('');
  }, [request]);

  const loadLibrary = () => {
    if (library.loading) return;
    setLibrary((previous) => ({ ...previous, loading: true, error: '' }));
    fetchMediaLibrary()
      .then((data) => {
        const items: { asset: LabAssetRef; title: string }[] = [];
        const seen = new Set<string>();
        for (const project of data.projects) {
          for (const item of project.items) {
            if (seen.has(item.path)) continue;
            seen.add(item.path);
            items.push({ asset: assetFromLibrary(item, project.title), title: project.title });
          }
        }
        setLibrary({ loading: false, error: '', items });
      })
      .catch((error: unknown) => {
        setLibrary({
          loading: false,
          error: `读取正式媒体库失败：${error instanceof Error ? error.message : String(error)}。示例素材与上传仍可用。`,
          items: [],
        });
      });
  };

  useEffect(() => {
    if (tab === 'library' && !library.items.length && !library.error && !library.loading) loadLibrary();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  if (!request) return null;
  const kind = request.kind;
  const sampleAssets = SAMPLE_ASSET_LIST.filter((asset) => matchesKind(asset, kind));
  const libraryAssets = library.items.filter((item) => matchesKind(item.asset, kind));
  const allVisible = tab === 'sample' ? sampleAssets : tab === 'library' ? libraryAssets.map((item) => item.asset) : [];

  const toggle = (asset: LabAssetRef) => {
    setSelected((previous) => (
      previous.includes(asset.id) ? previous.filter((id) => id !== asset.id) : [...previous, asset.id]
    ));
  };

  const confirm = () => {
    const assets = allVisible.filter((asset) => selected.includes(asset.id));
    if (!assets.length) return;
    request.onPick(assets);
    onClose();
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    setUploadError('');
    try {
      for (const file of Array.from(files)) {
        const mediaKind = file.type.startsWith('video/') ? 'video' : 'image';
        if (kind !== 'both' && mediaKind !== kind) {
          throw new Error(kind === 'image' ? `「${file.name}」不是图片` : `「${file.name}」不是视频`);
        }
        const stored = await putUploadFile(file);
        const meta = await probeFile(file);
        const asset: LabAssetRef = {
          id: `asset_${stored.id}`,
          kind: 'upload',
          name: file.name,
          mediaKind: meta.mediaKind,
          aspect: meta.aspect,
          sourceLabel: '本次上传 · 存在实验文件区',
          fileId: stored.id,
          mime: stored.mime,
          bytes: stored.bytes,
        };
        request.onPick([asset]);
      }
      onClose();
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={request.title}
      description="示例素材随仓库提供；媒体库只读引用正式文件；上传的文件存在隔离文件区，不写正式目录。"
      width={560}
      footer={(
        <div className={styles.drawerFooter}>
          <span className={styles.muted}>已选 {selected.length} 个</span>
          <span className={styles.spacer} />
          <Button variant="secondary" onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!selected.length} onClick={confirm}>
            {request.multiple ? '加入所选素材' : '使用所选素材'}
          </Button>
        </div>
      )}
    >
      <div className={styles.pickerTabs} role="tablist" aria-label="素材来源">
        {([
          ['sample', '示例素材'],
          ['library', '现有媒体库'],
          ['upload', '上传文件'],
        ] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key}
            className={tab === key ? styles.pickerTabActive : styles.pickerTab} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'sample' && (
        <div className={styles.pickGrid}>
          {sampleAssets.map((asset) => (
            <button key={asset.id} type="button" className={selected.includes(asset.id) ? styles.pickCardActive : styles.pickCard}
              aria-pressed={selected.includes(asset.id)} onClick={() => toggle(asset)}>
              <AssetThumb asset={asset} />
              <span className={styles.pickName}>{asset.name}</span>
              <span className={styles.muted}>{asset.mediaKind === 'video' ? '视频' : '图片'} · {asset.aspect}</span>
              {selected.includes(asset.id) && <span className={styles.pickCheck}><IconCheck size={14} /></span>}
            </button>
          ))}
        </div>
      )}

      {tab === 'library' && (
        <div>
          {library.loading && <p className={styles.muted} role="status">正在读取正式媒体库…</p>}
          {library.error && (
            <div className={styles.inlineError} role="alert">
              <IconAlert size={14} /> {library.error}
              <Button size="sm" variant="ghost" onClick={loadLibrary}>重试读取</Button>
            </div>
          )}
          {!library.loading && !library.error && !libraryAssets.length && (
            <p className={styles.muted}>正式媒体库里没有符合条件的文件；可以改用示例素材或上传。</p>
          )}
          <div className={styles.pickGrid}>
            {libraryAssets.map(({ asset }) => (
              <button key={asset.id} type="button" className={selected.includes(asset.id) ? styles.pickCardActive : styles.pickCard}
                aria-pressed={selected.includes(asset.id)} onClick={() => toggle(asset)}>
                <AssetThumb asset={asset} />
                <span className={styles.pickName}>{asset.name}</span>
                <span className={styles.muted}>{asset.mediaKind === 'video' ? '视频' : '图片'} · 只读引用</span>
                {selected.includes(asset.id) && <span className={styles.pickCheck}><IconCheck size={14} /></span>}
              </button>
            ))}
          </div>
        </div>
      )}

      {tab === 'upload' && (
        <div className={styles.uploadPanel}>
          <p className={styles.muted}>文件存在浏览器的实验文件区（IndexedDB），刷新后仍可用；交付时会再复制一份不可变副本。不会写入正式内容目录。</p>
          <input ref={fileInput} type="file" multiple={false} accept={kind === 'video' ? 'video/*' : kind === 'image' ? 'image/*' : 'image/*,video/*'}
            className={styles.fileInput} onChange={(event) => void upload(event.target.files)} disabled={uploading} />
          <Button variant="secondary" icon={<IconPlus size={14} />} disabled={uploading}
            onClick={() => fileInput.current?.click()}>
            {uploading ? '正在保存文件…' : '选择文件'}
          </Button>
          {uploadError && <div className={styles.inlineError} role="alert"><IconAlert size={14} /> {uploadError}</div>}
        </div>
      )}
    </Drawer>
  );
}

/* ------------------------------------------------------------------ */
/* 编辑器问题清单                                                      */
/* ------------------------------------------------------------------ */

export function IssueList({
  issues, onLocate,
}: { issues: LabIssue[]; onLocate: (field: LabIssue['field']) => void }) {
  if (!issues.length) {
    return (
      <div className={styles.checkOk} role="status">
        <IconCheck size={15} /> 标题、正文、成品和平台限制都通过，可以定稿。
      </div>
    );
  }
  return (
    <ul className={styles.issueList}>
      {issues.map((issue) => (
        <li key={issue.key} className={issue.blocking ? styles.issueBlocking : styles.issueAdvisory}>
          <span>{issue.message}</span>
          <button type="button" className={styles.linkButton} onClick={() => onLocate(issue.field)}>定位</button>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* 技能面板                                                            */
/* ------------------------------------------------------------------ */

function CopyDiff({ before, after, title }: { before: LabSkillCopy; after: LabSkillCopy; title: string }) {
  const changed = before.title !== after.title || before.body !== after.body || before.tags !== after.tags;
  return (
    <div className={styles.diffBlock}>
      <div className={styles.diffHead}>
        <span>{title}</span>
        {!changed && <span className={styles.muted}>与当前内容相同</span>}
      </div>
      <div className={styles.diffGrid}>
        <div>
          <span className={styles.diffLabel}>当前</span>
          <p className={styles.diffText}>{before.title || '（空标题）'}</p>
          <p className={styles.diffTextMuted}>{before.body.slice(0, 160) || '（空正文）'}</p>
        </div>
        <div>
          <span className={styles.diffLabel}>候选</span>
          <p className={styles.diffText}>{after.title || '（空标题）'}</p>
          <p className={styles.diffTextMuted}>{after.body.slice(0, 160) || '（空正文）'}</p>
        </div>
      </div>
    </div>
  );
}

export interface SkillPanelProps {
  project: LabProject;
  variant: LabVariant | null;
  zone: 'master' | 'copy' | 'shots' | 'visual';
  actions: DemoSkillDefinition[];
  runs: LabSkillRun[];
  currentCopy: LabSkillCopy;
  shotLabel?: (run: LabSkillRun) => string;
  onRun: (action: DemoSkillDefinition) => void;
  onAdopt: (runId: string) => void;
  onDiscard: (runId: string) => void;
  onCancel?: (runId: string) => void;
  onRetry: (action: DemoSkillDefinition, run: LabSkillRun) => void;
  /** 视觉类结果面板没有常驻动作按钮，但仍要能重试 */
  retryAction?: DemoSkillDefinition;
  onGoToTarget?: (run: LabSkillRun) => void;
  disabledReason?: string;
}

export function SkillPanel({
  project, variant, zone, actions, runs, currentCopy, shotLabel,
  onRun, onAdopt, onDiscard, onCancel, onRetry, retryAction, onGoToTarget, disabledReason,
}: SkillPanelProps) {
  const [confirming, setConfirming] = useState<DemoSkillDefinition | null>(null);
  const visibleRuns = runs.filter((run) => run.target.zone === zone);
  if (!actions.length && !visibleRuns.length) return null;
  return (
    <section className={styles.skillPanel} aria-label="技能（实验演示）">
      <div className={styles.skillHead}>
        <span className={styles.fieldLabel}>技能</span>
        <span className={styles.demoBadge}>演示</span>
      </div>
      <div className={styles.skillActions}>
        {actions.map((action) => (
          <Button key={action.key} size="sm" variant="secondary" disabled={!!disabledReason}
            title={disabledReason || action.description} onClick={() => setConfirming(action)}>
            {action.label}
          </Button>
        ))}
      </div>
      {disabledReason && <p className={styles.muted}>{disabledReason}</p>}
      {visibleRuns.length > 0 && (
        <ul className={styles.runList}>
          {visibleRuns.map((run) => {
            const candidate = run.candidate;
            const stale = runInputStale(project, run);
            const belongsElsewhere = !!variant && run.target.variantId !== variant.id;
            return (
              <li key={run.id} className={styles.runCard} data-run-status={run.status}>
                <div className={styles.runHead}>
                  <span className={styles.runTitle}>{run.actionLabel}</span>
                  <span className={styles.muted}>{shotLabel ? shotLabel(run) : run.inputSummary}</span>
                  <span className={styles.spacer} />
                  <Badge tone={run.status === 'adopted' ? 'success' : run.status === 'running' ? 'progress' : run.status === 'failed' || run.status === 'interrupted' ? 'danger' : 'draft'}>
                    {run.status === 'running' ? '运行中' : run.status === 'done' ? '待采用' : run.status === 'adopted' ? '已采用' : run.status === 'discarded' ? '已放弃' : run.status === 'interrupted' ? '已中断' : '失败'}
                  </Badge>
                </div>
                {run.status === 'running' && (
                  <p className={styles.runNote} role="status">
                    <span className={styles.spinner} aria-hidden /> 正在运行演示技能；结果绑定发起时的目标，切页不会丢。
                  </p>
                )}
                {(run.status === 'failed' || run.status === 'interrupted') && (
                  <div className={styles.inlineError} role="alert">
                    <IconAlert size={14} /> {run.error || '运行失败'}
                  </div>
                )}
                {candidate && run.status !== 'running' && (
                  <div className={styles.runBody}>
                    {candidate.copy && <CopyDiff before={currentCopy} after={candidate.copy} title={candidate.label} />}
                    {candidate.assets && candidate.assets.length > 0 && (
                      <div className={styles.candidateAssets}>
                        {candidate.assets.map((asset) => (
                          <figure key={asset.id} className={styles.candidateAsset}>
                            <AssetThumb asset={asset} />
                            <figcaption>{asset.name}</figcaption>
                          </figure>
                        ))}
                      </div>
                    )}
                    {candidate.shots && candidate.shots.length > 0 && (
                      <ol className={styles.candidateShots}>
                        {candidate.shots.map((shot, index) => (
                          <li key={`${shot.spoken}-${index}`}><b>{index + 1}.</b> {shot.spoken}<span className={styles.muted}> — {shot.visual}</span></li>
                        ))}
                      </ol>
                    )}
                    <ul className={styles.runNotes}>{candidate.notes.map((note) => <li key={note}>{note}</li>)}</ul>
                    {stale && run.status === 'done' && (
                      <p className={styles.staleNote} role="status">
                        发起后输入已变化，这份结果可能过时；采用前请对照上面的「当前 / 候选」，或重试。
                      </p>
                    )}
                    {belongsElsewhere && onGoToTarget && (
                      <button type="button" className={styles.linkButton} onClick={() => onGoToTarget(run)}>
                        这个结果属于另一版，去原目标查看
                      </button>
                    )}
                  </div>
                )}
                <div className={styles.runActions}>
                  {run.status === 'done' && (
                    <>
                      <Button size="sm" variant="primary" disabled={belongsElsewhere} onClick={() => onAdopt(run.id)}>采用</Button>
                      <Button size="sm" variant="ghost" onClick={() => onDiscard(run.id)}>放弃</Button>
                    </>
                  )}
                  {(run.status === 'failed' || run.status === 'interrupted' || run.status === 'discarded')
                    && (retryAction || actions.some((action) => action.key === run.actionKey)) && (
                    <Button size="sm" variant="secondary" icon={<IconRefresh size={13} />}
                      onClick={() => onRetry(retryAction ?? (actions.find((action) => action.key === run.actionKey) as DemoSkillDefinition), run)}>
                      重试
                    </Button>
                  )}
                  {run.status === 'running' && onCancel && (
                    <Button size="sm" variant="ghost" onClick={() => onCancel(run.id)}>取消运行</Button>
                  )}
                  {run.status === 'adopted' && <span className={styles.muted}>已采用；旧结果仍保留可回看</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Modal
        open={!!confirming}
        onClose={() => setConfirming(null)}
        title={confirming ? `${confirming.label}（演示运行）` : ''}
        description="先看清读取范围、目标和预计产物，再决定是否运行。"
        footer={confirming ? (
          <>
            <Button variant="secondary" onClick={() => setConfirming(null)}>取消</Button>
            <Button variant="primary" onClick={() => { onRun(confirming); setConfirming(null); }}>开始运行</Button>
          </>
        ) : null}
      >
        {confirming && (
          <dl className={styles.confirmList}>
            <div><dt>读取范围</dt><dd>{confirming.reads}</dd></div>
            <div><dt>目标</dt><dd>{variant ? `${formatSpecLabel(variant.specId)} · ${runningTargetText(confirming)}` : '母稿草稿（不自动确认）'}</dd></div>
            <div><dt>预计产物</dt><dd>{confirming.produces}</dd></div>
            <div><dt>执行方式</dt><dd>约 1.5 秒后展示演示候选。</dd></div>
            <div><dt>技能标识</dt><dd><code>{confirming.skill}</code>（演示适配，不写正式技能记录）</dd></div>
          </dl>
        )}
      </Modal>
      <p className={styles.capabilityNote}>{SKILL_CAPABILITY_NOTE}</p>
    </section>
  );
}

function runningTargetText(action: DemoSkillDefinition): string {
  if (action.key === 'shot-visual') return '指定镜头';
  if (action.key === 'cover-candidates') return '视频封面';
  if (action.key === 'poster-candidates') return '海报候选';
  if (action.key === 'split-shots') return '镜头清单';
  return '当前版本文案';
}

/* ------------------------------------------------------------------ */
/* 交付回执                                                            */
/* ------------------------------------------------------------------ */

function useReceiptUrls(files: LabReceiptFile[]): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let active = true;
    const created: string[] = [];
    const next: Record<string, string> = {};
    for (const file of files) {
      if (file.path) next[file.id] = mediaUrl(file.path);
    }
    setUrls(next);
    const copies = files.filter((file) => file.copyId);
    void Promise.all(copies.map(async (file) => {
      try {
        const stored = await getLabFile(file.copyId as string);
        if (!stored) return;
        const url = URL.createObjectURL(stored.blob);
        created.push(url);
        next[file.id] = url;
      } catch {
        // 副本读不到时保留空 URL，界面会明确写「副本不可用」
      }
    })).then(() => {
      if (active) setUrls({ ...next });
    });
    return () => {
      active = false;
      for (const url of created) URL.revokeObjectURL(url);
    };
  }, [files]);
  return urls;
}

export function ReceiptDrawer({
  open, receipt, project, variant, onClose, onOpenVariant,
}: {
  open: boolean;
  receipt: LabReceipt | null;
  project: LabProject | null;
  variant: LabVariant | null;
  onClose: () => void;
  onOpenVariant?: (variantId: string) => void;
}) {
  const files = useMemo(() => receipt?.snapshot.files ?? [], [receipt]);
  const urls = useReceiptUrls(files);
  const [copied, setCopied] = useState(false);
  if (!receipt || !project) return null;
  const spec = SPEC_BY_ID[receipt.specId];
  const dialog = (
    <Drawer
      open={open}
      onClose={onClose}
      title="实验交付回执"
      description="交给发布模块的只是实验接收端；没有创建发布任务，也没有对外发布。"
      width={600}
      footer={(
        <div className={styles.drawerFooter}>
          <Button variant="secondary" onClick={onClose}>关闭</Button>
          <span className={styles.spacer} />
          <Button variant="ghost" icon={<IconCopy size={14} />} onClick={() => {
            void navigator.clipboard?.writeText(JSON.stringify(receipt, null, 2)).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            }).catch(() => setCopied(false));
          }}>{copied ? '已复制' : '复制回执 JSON'}</Button>
          {variant && onOpenVariant && (
            <Button variant="primary" onClick={() => onOpenVariant(variant.id)}>打开原平台稿</Button>
          )}
        </div>
      )}
    >
      <div className={styles.receiptStatus}>
        <Badge tone="success" dot>已交付到实验接收端</Badge>
        <span className={styles.muted}>不代表已发布、未排期、未改账号</span>
      </div>
      <dl className={styles.receiptFacts}>
        <div><dt>回执编号</dt><dd><code>{receipt.id}</code></dd></div>
        <div><dt>项目</dt><dd>{project.name}</dd></div>
        <div><dt>平台版本</dt><dd>{receipt.mode === 'single' ? `${receipt.specLabel} · 单图` : receipt.specLabel}</dd></div>
        <div><dt>母稿基线</dt><dd>v{receipt.masterVersion}</dd></div>
        <div><dt>平台稿修订</dt><dd>rev {receipt.variantRevision} · 第 {receipt.attempt} 次交付</dd></div>
        <div><dt>交付时间</dt><dd>{new Date(receipt.deliveredAt).toLocaleString('zh-CN', { hour12: false })}</dd></div>
        <div><dt>幂等键</dt><dd><code>{receipt.idempotencyKey}</code></dd></div>
      </dl>

      <section className={styles.receiptSection}>
        <h3>交付时的内容</h3>
        <p className={styles.receiptTitle}>{receipt.snapshot.title || '（无标题）'}</p>
        <p className={styles.receiptBody}>{receipt.snapshot.body}</p>
        {receipt.snapshot.posterText && <p className={styles.muted}>画面文字：{receipt.snapshot.posterText}</p>}
        {receipt.snapshot.tags && <p className={styles.muted}>标签：{receipt.snapshot.tags}</p>}
        {!!receipt.snapshot.shots?.length && (
          <details>
            <summary>镜头清单（{receipt.snapshot.shots.length} 个）</summary>
            <ol className={styles.candidateShots}>
              {receipt.snapshot.shots.map((shot, index) => (
                <li key={`${shot.spoken}-${index}`}><b>{index + 1}.</b> {shot.spoken}<span className={styles.muted}> — {shot.visual}{shot.assetName ? ` · ${shot.assetName}` : ''}</span></li>
              ))}
            </ol>
          </details>
        )}
      </section>

      <section className={styles.receiptSection}>
        <h3>成品清单（{files.length} 个文件）</h3>
        {!files.length && <p className={styles.muted}>这一版没有媒体文件，内容以文字快照交付。</p>}
        <ul className={styles.receiptFiles}>
          {files.map((file) => (
            <li key={file.id}>
              {urls[file.id] ? (
                file.mediaKind === 'video'
                  ? <video className={styles.receiptMedia} src={urls[file.id]} controls preload="metadata" />
                  : <img className={styles.receiptMedia} src={urls[file.id]} alt={file.name} />
              ) : (
                <div className={styles.receiptMediaMissing}>副本不可用（浏览器存储已清理）</div>
              )}
              <div>
                <b>{file.name}</b>
                <p className={styles.muted}>
                  {file.mediaKind === 'video' ? '视频' : '图片'} · {file.copyId ? '不可变副本' : file.path ? '正式库只读引用' : '引用'}
                </p>
                <p className={styles.monoSmall}>{file.contentId}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.receiptSection}>
        <h3>旧发布适配器核对</h3>
        <p className={receipt.adapter.ok ? styles.checkOk : styles.inlineError}>
          {receipt.adapter.ok ? <IconCheck size={14} /> : <IconAlert size={14} />} {receipt.adapter.note}
        </p>
        <table className={styles.adapterTable}>
          <thead><tr><th>字段</th><th>旧适配器载荷</th><th>实验回执</th><th>一致</th></tr></thead>
          <tbody>
            {receipt.adapter.fields.map((field) => (
              <tr key={field.key}>
                <td>{field.label}</td>
                <td className={styles.monoSmall}>{shortenCell(field.legacy)}</td>
                <td className={styles.monoSmall}>{shortenCell(field.receipt)}</td>
                <td>{field.equal ? <IconCheck size={14} /> : <IconAlert size={14} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className={styles.muted}>
          旧适配器读取时使用实验媒体标识代替 outputs 路径；本次没有调用保存、排期、发布或账号接口。
          {spec?.officialUrl && <> 平台官方入口：<a href={spec.officialUrl} target="_blank" rel="noreferrer">仅查看</a></>}
        </p>
      </section>
    </Drawer>
  );
  return dialog;
}

function shortenCell(value: string): string {
  if (!value) return '（空）';
  return value.length > 60 ? `${value.slice(0, 60)}…` : value;
}
