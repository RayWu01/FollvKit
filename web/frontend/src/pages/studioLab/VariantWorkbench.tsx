/**
 * 平台版本 Tab：版本列表 + 按制作模式编辑 + 复核 + 定稿 + 交付入口。
 *
 * 三种制作模式的共同约定：
 * - 编辑只改这一版，不动母稿和其它版本；
 * - 定稿前按平台规格检查标题、正文、必需成品；
 * - 视频没有成片、单图没有选中成图时，明确禁止交付；
 * - 技能结果只显示在发起它的目标旁边。
 */

import { useEffect, useMemo, useState } from 'react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import ContentPreview, { type PreviewImageItem } from '../../components/ui/ContentPreview';
import Drawer from '../../components/ui/Drawer';
import EmptyState from '../../components/ui/EmptyState';
import Modal from '../../components/ui/Modal';
import {
  IconAlert, IconCheck, IconImage, IconPlus, IconTrash, IconVideo,
} from '../../components/icons';
import {
  blockingIssues, countChars, formatSpecLabel, LAB_MODE_LABEL, makeId, modesForSpec,
  patchVariant, projectProgress, reviewState, SPEC_BY_ID, VARIANT_STATUS_LABEL, variantIssues, variantLabel,
  type LabAssetRef, type LabIssueField, type LabMode, type LabProject, type LabSkillRun, type LabVariant,
} from '../../lib/studioLab';
import type { PlatformSpec } from '../../types/platform-spec';
import {
  demoSkillForMode, LAYOUT_TEMPLATES, layoutTemplateName, SAMPLE_ASSETS,
  type DemoSkillDefinition, type LayoutTemplate,
} from '../../lib/studioLabSample';
import {
  buildStudioPreviewPlatforms, parsePreviewTags,
} from '../../lib/studioLabPreview';
import {
  AssetThumb, IssueList, MediaPickerDrawer, PlayableVideo, SaveStatusLine, SkillPanel,
} from './Shared';
import { useResolvedAssets, useResolvedUrl } from './useResolvedAssets';
import type { MediaPickerRequest } from './Shared';
import styles from '../StudioLab.module.css';

export interface VariantWorkbenchProps {
  project: LabProject;
  activeVariantId: string;
  saveStatus: string;
  saveMessage: string;
  onRetrySave: () => void;
  unreadable: string[];
  onAssetBroken: (id: string) => void;
  updateProject: (updater: (project: LabProject) => LabProject) => void;
  onSelectVariant: (variantId: string) => void;
  onCreateVariant: (specId: string, mode: LabMode) => void;
  notify: (message: string) => void;
  onStartSkill: (action: DemoSkillDefinition, variant: LabVariant, shotId?: string) => void;
  onAdoptRun: (runId: string) => void;
  onDiscardRun: (runId: string) => void;
  onCancelRun: (runId: string) => void;
  onRetryRun: (action: DemoSkillDefinition, run: LabSkillRun) => void;
  onFinalize: () => void;
  onRequestDeliver: () => void;
  onOpenReceipt: (receiptId: string) => void;
}

const TITLE_FIELD = 'variant-title-field';
const BODY_FIELD = 'variant-body-field';
const TAGS_FIELD = 'variant-tags-field';
const MEDIA_FIELD = 'variant-media-field';
const COVER_FIELD = 'variant-cover-field';
const FINAL_CUT_FIELD = 'variant-finalcut-field';
const POSTER_FIELD = 'variant-poster-field';
const SHOTS_FIELD = 'variant-shots-field';

function focusField(field: LabIssueField) {
  const id = field === 'title' ? TITLE_FIELD
    : field === 'body' ? BODY_FIELD
      : field === 'tags' ? TAGS_FIELD
        : field === 'media' ? MEDIA_FIELD
          : field === 'cover' ? COVER_FIELD
            : field === 'finalCut' ? FINAL_CUT_FIELD
              : field === 'poster' ? POSTER_FIELD
                : SHOTS_FIELD;
  const element = document.getElementById(id);
  if (!element) return;
  element.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const target = element.matches('input, textarea, button') ? element : element.querySelector('input, textarea, button');
  if (target instanceof HTMLElement) window.setTimeout(() => target.focus(), 200);
}

function TemplateChooser({
  options, value, onApply,
}: { options: LayoutTemplate[]; value: string; onApply: (id: string) => void }) {
  const [preview, setPreview] = useState('');
  const previewItem = options.find((item) => item.id === preview);
  return (
    <>
      <div className={styles.templateRow}>
        {options.map((item) => (
          <button key={item.id} type="button"
            className={value === item.id ? styles.templateCardActive : styles.templateCard}
            aria-pressed={value === item.id}
            onClick={() => setPreview(item.id)}>
            <b>{item.name}</b><span>{item.hint}</span>
            {value === item.id && <em className={styles.templateCurrent}>使用中</em>}
          </button>
        ))}
      </div>
      {previewItem && (
        <div className={styles.templatePreview}>
          <div className={styles.templatePreviewInfo}>
            <b>预览：{previewItem.name}</b>
            <p>{previewItem.hint}</p>
            <div className={styles.inlineActions}>
              <Button size="sm" variant="primary" onClick={() => { onApply(previewItem.id); setPreview(''); }}>
                应用这个模板
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPreview('')}>取消</Button>
            </div>
          </div>
          <div className={styles.templatePreviewStage} aria-hidden="true">
            <span className={styles.tpImage} />
            <span className={styles.tpLine} />
            <span className={styles.tpLineShort} />
            <span className={styles.tpImage} />
          </div>
        </div>
      )}
      <p className={styles.muted}>应用前先预览；应用只改这一版的排版标记，不影响母稿和其它版本。</p>
    </>
  );
}

function Count({ value, limit }: { value: string; limit: number | null }) {
  const length = countChars(value);
  return <span className={limit && length > limit ? styles.counterOver : styles.counter}>{length}{limit ? ` / ${limit}` : ''} 字</span>;
}

export default function VariantWorkbench(props: VariantWorkbenchProps) {
  const {
    project, activeVariantId, saveStatus, saveMessage, onRetrySave, unreadable,
    onAssetBroken, updateProject, onSelectVariant, onCreateVariant,
    notify, onStartSkill, onAdoptRun, onDiscardRun, onCancelRun, onRetryRun, onFinalize, onRequestDeliver,
    onOpenReceipt,
  } = props;
  const variant = project.variants.find((item) => item.id === activeVariantId)
    ?? project.variants.find((item) => item.status !== 'planned')
    ?? project.variants[0]
    ?? null;
  const spec = variant ? SPEC_BY_ID[variant.specId] ?? null : null;
  const [createOpen, setCreateOpen] = useState(false);
  const [draftSpec, setDraftSpec] = useState('xiaohongshu/image');
  const [draftMode, setDraftMode] = useState<LabMode>('graphic');
  const [picker, setPicker] = useState<MediaPickerRequest | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const progress = projectProgress(project);

  const issues = useMemo(() => (
    variant && spec ? variantIssues(spec, variant, unreadable) : []
  ), [variant, spec, unreadable]);
  const blocking = blockingIssues(issues);
  const review = variant ? reviewState(project, variant) : null;
  const runs = project.skillRuns;
  const copyRuns = runs.filter((run) => run.target.zone === 'copy' && run.target.variantId === variant?.id);
  const visualRuns = runs.filter((run) => run.target.zone === 'visual' && run.target.variantId === variant?.id);
  const shotRuns = runs.filter((run) => run.target.zone === 'shots' && run.target.variantId === variant?.id);

  function patch(patchValue: Partial<LabVariant>) {
    if (!variant) return;
    // 统一走 patchVariant：内容变化时 revision +1，已定稿/已交付的稿退回制作中。
    updateProject((current) => patchVariant(current, variant.id, patchValue));
  }

  function openCreateDrawer() {
    const first = project.variants.find((item) => item.status !== 'planned');
    setDraftSpec(first?.specId ?? 'xiaohongshu/image');
    setDraftMode(first?.mode ?? 'graphic');
    setCreateOpen(true);
  }

  function openNewSpec(specId: string) {
    const item = SPEC_BY_ID[specId];
    setDraftSpec(specId);
    if (item) setDraftMode(modesForSpec(item)[0]);
  }

  const createSpec = SPEC_BY_ID[draftSpec];
  const createExisting = project.variants.find((item) => item.specId === draftSpec);

  return (
    <div className={styles.workbench}>
      <aside className={styles.variantRail} aria-label="平台版本列表">
        <div className={styles.railHead}>
          <span className={styles.railTitle}>平台版本</span>
          <span className={styles.railHeadActions}>
            <Button size="sm" variant="ghost" disabled={!project.variants.some((item) => item.status !== 'planned')}
              onClick={() => {
                setBatchIds(project.variants.filter((item) => item.status !== 'planned').map((item) => item.id));
                setBatchOpen(true);
              }}>批量改写</Button>
            <Button size="sm" variant="secondary" icon={<IconPlus size={13} />} onClick={openCreateDrawer}>新建</Button>
          </span>
        </div>
        <ul className={styles.variantList}>
          {project.variants.length === 0 && (
            <li className={styles.railEmpty}>还没有平台版本。先在母稿确认时选择目标，或点「新建」。</li>
          )}
          {project.variants.map((item) => {
            const itemIssues = SPEC_BY_ID[item.specId] ? blockingIssues(variantIssues(SPEC_BY_ID[item.specId], item, unreadable)) : [];
            const active = variant?.id === item.id;
            const running = project.skillRuns.some((run) => run.target.variantId === item.id && run.status === 'running');
            const pendingResults = project.skillRuns.filter((run) => run.target.variantId === item.id && run.status === 'done').length;
            return (
              <li key={item.id}>
                <button type="button" className={active ? styles.variantRowActive : styles.variantRow}
                  aria-current={active ? 'true' : undefined}
                  onClick={() => onSelectVariant(item.id)}>
                  <span className={styles.variantRowTop}>
                    <span className={styles.variantRowLabel}>{variantLabel(item)}</span>
                    <Badge tone={item.status === 'delivered' ? 'success' : item.status === 'ready' ? 'progress' : item.status === 'planned' ? 'neutral' : 'draft'}>
                      {item.status === 'planned' ? '计划中' : VARIANT_STATUS_LABEL[item.status]}
                    </Badge>
                  </span>
                  <span className={styles.variantRowMeta}>
                    {LAB_MODE_LABEL[item.mode]} · 依据母稿 v{item.basedOn}
                    {item.status !== 'planned' && ` · rev ${item.revision}`}
                  </span>
                  <span className={styles.variantRowFlags}>
                    {item.needsReview && <span className={styles.flagReview}>需复核</span>}
                    {running && <span className={styles.flagRunning}>技能运行中</span>}
                    {pendingResults > 0 && <span className={styles.flagRunning}>{pendingResults} 个结果待采用</span>}
                    {item.status !== 'planned' && itemIssues.length > 0 && <span className={styles.flagIssue}>{itemIssues.length} 项待补</span>}
                    {item.status === 'delivered' && <span className={styles.flagDone}>已交付 {item.deliveryCount} 次</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {progress.chips.length > 0 && (
          <div className={styles.railProgress}>
            <span className={styles.fieldLabel}>项目进度</span>
            <p>{progress.mixed}</p>
          </div>
        )}
      </aside>

      <div className={styles.variantMain}>
        {!variant ? (
          <EmptyState
            title="还没有可编辑的平台版本"
            description="从母稿确认时选择目标平台，或在这里新建一个版本。"
            action={<Button variant="primary" icon={<IconPlus size={14} />} onClick={openCreateDrawer}>新建平台版本</Button>}
          />
        ) : variant.status === 'planned' ? (
          <div className={styles.plannedPanel}>
            <EmptyState
              title={`${variantLabel(variant)} 还没开始`}
              description="这是策划里的计划版本，还没有内容。开始后会从母稿复制标题、正文和标签；母稿更新时这一版也会提示复核。"
              action={<Button variant="primary" onClick={() => onCreateVariant(variant.specId, variant.mode)}>从母稿开始这一版</Button>}
            />
          </div>
        ) : (
          <>
            <header className={styles.editorHead}>
              <div>
                <div className={styles.editorTitleRow}>
                  <h2>{variantLabel(variant)}</h2>
                  <Badge tone={variant.status === 'delivered' ? 'success' : variant.status === 'ready' ? 'progress' : 'draft'}>
                    {VARIANT_STATUS_LABEL[variant.status]}
                  </Badge>
                  <span className={styles.muted}>{LAB_MODE_LABEL[variant.mode]} · 依据母稿 v{variant.basedOn} · rev {variant.revision}</span>
                </div>
                <p className={styles.editorSub}>
                  {project.master.confirmed
                    ? `母稿基线 v${project.master.version}（${project.master.confirmed.at.slice(0, 10)} 确认）`
                    : '母稿尚未确认：可以先生成版本，但确认母稿后要回来复核。'}
                  {' · '}
                  上次保存 {new Date(variant.updatedAt).toLocaleString('zh-CN', { hour12: false })}
                </p>
              </div>
              <div className={styles.editorHeadActions}>
                {variant.deliveryCount > 0 && project.receipts.some((item) => item.variantId === variant.id) && (
                  <Button size="sm" variant="ghost" onClick={() => {
                    const receipt = project.receipts.find((item) => item.variantId === variant.id);
                    if (receipt) onOpenReceipt(receipt.id);
                  }}>查看交付回执</Button>
                )}
                <SaveStatusLine status={saveStatus} message={saveMessage} onRetry={onRetrySave} />
              </div>
            </header>

            {review?.stale && (
              <section className={styles.reviewBanner} aria-label="母稿更新提示">
                <div className={styles.reviewBannerHead}>
                  <IconAlert size={16} />
                  <b>母稿已更新到 v{review.masterVersion}，这一版依据 v{review.basedOn}</b>
                  <span className={styles.spacer} />
                  <Button size="sm" variant="ghost" onClick={() => setReviewOpen(!reviewOpen)}>
                    {reviewOpen ? '收起差异' : '查看差异'}
                  </Button>
                </div>
                <p>打开页面不会清掉提醒；采纳母稿或保留现稿并确认复核后才会消失。</p>
                {reviewOpen && (
                  <div className={styles.reviewDiff}>
                    {review.fields.map((field) => (
                      <div key={field.key} className={styles.reviewDiffRow}>
                        <div className={styles.reviewDiffHead}>
                          <span className={styles.fieldLabel}>{field.label}</span>
                          {field.changed && (
                            <Button size="sm" variant="ghost" onClick={() => {
                              updateProject((current) => {
                                const confirmed = current.master.confirmed;
                                const live = current.variants.find((item) => item.id === variant.id);
                                if (!confirmed || !live) return current;
                                const patchValue = field.key === 'title' ? { title: confirmed.title }
                                  : field.key === 'body' ? { body: confirmed.body }
                                    : { tags: confirmed.tags };
                                return patchVariant(current, variant.id, {
                                  ...patchValue,
                                  needsReview: true,
                                  reviewNote: `已采纳母稿的${field.label}，其余差异仍需核对`,
                                });
                              });
                              notify(`已采纳母稿的${field.label}；其余差异仍保留`);
                            }}>采纳这一项</Button>
                          )}
                        </div>
                        <div className={styles.reviewDiffCols}>
                          <div><span className={styles.diffLabel}>母稿 v{review.masterVersion}</span><p>{field.master || '（空）'}</p></div>
                          <div><span className={styles.diffLabel}>这一版</span><p>{field.variant || '（空）'}</p></div>
                        </div>
                      </div>
                    ))}
                    {variant.mode === 'graphic' && <p className={styles.muted}>图片顺序和版式不随母稿更新；采纳只覆盖标题、正文和标签。</p>}
                  </div>
                )}
                <div className={styles.reviewActions}>
                  <Button size="sm" variant="secondary" onClick={() => {
                    updateProject((current) => ({
                      ...current,
                      variants: current.variants.map((item) => (
                        item.id === variant.id
                          ? {
                            ...item,
                            title: project.master.confirmed?.title ?? item.title,
                            body: project.master.confirmed?.body ?? item.body,
                            tags: project.master.confirmed?.tags ?? item.tags,
                            basedOn: project.master.version,
                            needsReview: false,
                            reviewNote: '',
                            reviewedAt: new Date().toISOString(),
                            revision: item.revision + 1,
                            status: 'draft',
                          }
                          : item
                      )),
                      updatedAt: new Date().toISOString(),
                    }));
                    notify('已采纳母稿的标题、正文和标签；需要重新定稿');
                  }}>采纳母稿内容</Button>
                  <Button size="sm" variant="secondary" onClick={() => {
                    updateProject((current) => ({
                      ...current,
                      variants: current.variants.map((item) => (
                        item.id === variant.id
                          ? { ...item, basedOn: project.master.version, needsReview: false, reviewedAt: new Date().toISOString(), reviewNote: `已复核，保留本稿内容（依据母稿 v${project.master.version}）` }
                          : item
                      )),
                      updatedAt: new Date().toISOString(),
                    }));
                    notify('已记录本稿的复核结果，正文保持不变');
                  }}>保留现稿并确认已复核</Button>
                  <Button size="sm" variant="ghost" onClick={() => setReviewOpen(true)}>逐项查看</Button>
                </div>
              </section>
            )}

            {variant.needsReview && !review?.stale && (
              <section className={styles.reviewBanner} aria-label="原稿待确认标记">
                <div className={styles.reviewBannerHead}>
                  <IconAlert size={16} />
                  <b>这一版带着原稿的待确认标记</b>
                </div>
                <p>{variant.reviewNote || '导入时原稿标记为待复核；请对照原稿核对后再定稿。'}</p>
                <div className={styles.reviewActions}>
                  <Button size="sm" variant="secondary" onClick={() => {
                    updateProject((current) => ({
                      ...current,
                      variants: current.variants.map((item) => (
                        item.id === variant.id
                          ? {
                            ...item,
                            needsReview: false,
                            reviewedAt: new Date().toISOString(),
                            reviewNote: `已核对导入标记（依据母稿 v${project.master.version}）`,
                          }
                          : item
                      )),
                      updatedAt: new Date().toISOString(),
                    }));
                    notify('已确认导入标记；内容没有改动');
                  }}>确认已核对</Button>
                </div>
              </section>
            )}

            <section className={styles.checkPanel} aria-label="定稿检查">
              <div className={styles.checkHead}>
                <span className={styles.fieldLabel}>定稿检查</span>
                <span className={styles.muted}>
                  {blocking.length ? `${blocking.length} 项必须先处理` : '必需项已齐'}
                  {issues.some((issue) => !issue.blocking) ? ' · 另有建议项' : ''}
                </span>
              </div>
              <IssueList issues={issues} onLocate={focusField} />
            </section>

            <div className={styles.editorGrid}>
              <div className={styles.editorColumn}>
                {variant.mode === 'graphic' && (
                  <GraphicEditor project={project} variant={variant} spec={spec} patch={patch}
                    openPicker={setPicker} notify={notify} onAssetBroken={onAssetBroken} />
                )}
                {variant.mode === 'video' && (
                  <VideoEditor project={project} variant={variant} patch={patch} openPicker={setPicker}
                    notify={notify} onAssetBroken={onAssetBroken}
                    copyRuns={copyRuns}
                    coverRuns={visualRuns.filter((run) => !run.target.shotId)}
                    shotsRuns={shotRuns}
                    runsForShot={(shotId) => visualRuns.filter((run) => run.target.shotId === shotId)}
                    onStartVariantSkill={(action) => onStartSkill(action, variant)}
                    onStartCoverSkill={(action) => onStartSkill(action, variant)}
                    onStartShotSkill={(shotId) => {
                      const action = demoSkillForMode('shot-visual', 'video');
                      if (action) onStartSkill(action, variant, shotId);
                    }}
                    onStartShotsSkill={(action) => onStartSkill(action, variant)}
                    onAdoptRun={onAdoptRun} onDiscardRun={onDiscardRun} onCancelRun={onCancelRun} onRetryRun={onRetryRun} />
                )}
                {variant.mode === 'single' && (
                  <SingleEditor project={project} variant={variant} spec={spec} patch={patch}
                    openPicker={setPicker} notify={notify} onAssetBroken={onAssetBroken}
                    posterRuns={visualRuns}
                    onStartPosterSkill={(action) => onStartSkill(action, variant)}
                    videoVariant={project.variants.find((item) => item.mode === 'video' && item.status !== 'planned') ?? null}
                    onUseAsVideoCover={(asset) => {
                      const video = project.variants.find((item) => item.mode === 'video' && item.status !== 'planned');
                      if (!video) return;
                      updateProject((current) => patchVariant(current, video.id, { cover: asset }));
                      notify(`已把这张图设为「${variantLabel(video)}」的封面`);
                    }}
                    onAdoptRun={onAdoptRun} onDiscardRun={onDiscardRun} onCancelRun={onCancelRun} onRetryRun={onRetryRun} />
                )}

                {variant.mode !== 'single' && (
                  <SkillPanel
                    project={project}
                    variant={variant}
                    zone="copy"
                    actions={[demoSkillForMode('variant-rewrite', variant.mode)].filter((item): item is DemoSkillDefinition => !!item)}
                    runs={copyRuns}
                    currentCopy={{ title: variant.title, body: variant.body, tags: variant.tags }}
                    onRun={(action) => onStartSkill(action, variant)}
                    onAdopt={onAdoptRun}
                    onDiscard={onDiscardRun}
                    onCancel={onCancelRun}
                    onRetry={(action, run) => onRetryRun(action, run)}
                    disabledReason={!variant.body.trim() ? '正文为空时没有可改写的输入；先写母稿或正文。' : undefined}
                  />
                )}
              </div>

              <PreviewColumn variant={variant} project={project} spec={spec} onAssetBroken={onAssetBroken} />
            </div>

            <footer className={styles.editorFooter}>
              <div className={styles.footerHint}>
                {variant.status === 'delivered' && (
                  <span><IconCheck size={14} /> 已交付 rev {variant.deliveredRevision}；继续修改会回到制作中，旧回执仍可查。</span>
                )}
                {variant.status === 'ready' && (
                  <span><IconCheck size={14} /> 已定稿 rev {variant.finalizedRevision}；可以交付到实验接收端。</span>
                )}
                {variant.status === 'draft' && (
                  <span>{blocking.length ? `还有 ${blocking.length} 项必须先处理，才能定稿。` : '检查通过后可以定稿。'}</span>
                )}
              </div>
              <div className={styles.footerActions}>
                {variant.mode === 'video' && (
                  <Button variant="ghost" size="sm" onClick={() => setPicker({
                    title: '选择封面图',
                    kind: 'image',
                    onPick: (assets) => {
                      if (assets[0]) patch({ cover: assets[0] });
                    },
                  })}>换封面</Button>
                )}
                {variant.status === 'ready' ? (
                  <Button variant="primary"
                    disabled={variant.finalizedRevision !== variant.revision || blocking.length > 0}
                    title={blocking.length ? blocking[0].message : '生成实验交付回执，不会真实发布'}
                    onClick={onRequestDeliver}>
                    交给发布
                  </Button>
                ) : variant.status === 'delivered' ? (
                  <Button variant="secondary" disabled>已交付（继续修改后再定稿）</Button>
                ) : (
                  <Button variant="primary" disabled={blocking.length > 0} title={blocking.length ? blocking[0].message : '定稿这一版'}
                    onClick={onFinalize}>
                    定稿
                  </Button>
                )}
              </div>
            </footer>
          </>
        )}
      </div>

      <Drawer
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        title="批量按平台改写"
        description="每个勾选的版本各生成一份候选；候选绑定各自版本，采用一个不会改另一个。此处为演示。"
        width={560}
        footer={(
          <div className={styles.drawerFooter}>
            <span className={styles.muted}>已选 {batchIds.length} 个版本</span>
            <span className={styles.spacer} />
            <Button variant="secondary" onClick={() => setBatchOpen(false)}>取消</Button>
            <Button variant="primary" disabled={!batchIds.length} onClick={() => {
              const action = demoSkillForMode('variant-rewrite', 'graphic');
              if (!action) return;
              for (const id of batchIds) {
                const target = project.variants.find((item) => item.id === id);
                if (target) onStartSkill(action, target);
              }
              notify(`已为 ${batchIds.length} 个版本各生成一份候选；分别打开版本采用或重试`);
              setBatchOpen(false);
            }}>运行演示候选</Button>
          </div>
        )}
      >
        <ul className={styles.batchList}>
          {project.variants.filter((item) => item.status !== 'planned').map((item) => {
            const selected = batchIds.includes(item.id);
            return (
              <li key={item.id}>
                <label className={styles.batchRow}>
                  <input type="checkbox" checked={selected} onChange={() => setBatchIds((previous) => (
                    selected ? previous.filter((id) => id !== item.id) : [...previous, item.id]
                  ))} />
                  <span>
                    <b>{variantLabel(item)}</b>
                    <small>rev {item.revision} · 依据母稿 v{item.basedOn} · {VARIANT_STATUS_LABEL[item.status]}</small>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <p className={styles.capabilityNote}>
          批量只负责「各版生成候选」，不会自动采用、不会覆盖手改稿；每份候选仍可在各自版本里对照、采用、放弃或重试。
        </p>
      </Drawer>

      <MediaPickerDrawer request={picker} onClose={() => setPicker(null)} />

      <Drawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建平台版本"
        description="选择平台 + 形式。已有同一组合会直接打开原稿，不会重复建稿。"
        width={600}
        footer={(
          <div className={styles.drawerFooter}>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>取消</Button>
            <span className={styles.spacer} />
            <Button variant="primary" onClick={() => {
              if (createExisting) {
                onSelectVariant(createExisting.id);
                notify('这个平台 + 形式已有稿件，已打开原稿');
              } else {
                onCreateVariant(draftSpec, draftMode);
                notify(`已按母稿创建 ${formatSpecLabel(draftSpec)}`);
              }
              setCreateOpen(false);
            }}>
              {createExisting ? '打开已有原稿' : '创建这一版'}
            </Button>
          </div>
        )}
      >
        <div className={styles.createGrid}>
          {Object.values(SPEC_BY_ID).map((item) => {
            const existing = project.variants.find((variantItem) => variantItem.specId === item.id);
            return (
              <button key={item.id} type="button"
                className={draftSpec === item.id ? styles.createCardActive : styles.createCard}
                aria-pressed={draftSpec === item.id} onClick={() => openNewSpec(item.id)}>
                <span className={styles.createCardLabel}>{item.label}</span>
                <span className={styles.muted}>
                  {item.titleLimit ? `标题 ${item.titleLimit} 字` : '标题不限'} · 正文 {item.bodyLimit} 字
                </span>
                {existing && <span className={styles.createExisting}>{existing.status === 'planned' ? '计划中' : '已有稿件'}</span>}
              </button>
            );
          })}
        </div>
        {createSpec && modesForSpec(createSpec).length > 1 && (
          <div className={styles.modePicker}>
            <span className={styles.fieldLabel}>制作模式</span>
            {modesForSpec(createSpec).map((mode) => (
              <button key={mode} type="button" className={draftMode === mode ? styles.modeChipActive : styles.modeChip}
                aria-pressed={draftMode === mode} onClick={() => setDraftMode(mode)}>
                {LAB_MODE_LABEL[mode]}
              </button>
            ))}
            <p className={styles.muted}>图文按多图顺序发布；单图只交付一张选中成图和配文。</p>
          </div>
        )}
      </Drawer>
    </div>
  );
}

interface EditorBaseProps {
  project: LabProject;
  variant: LabVariant;
  spec: PlatformSpec | null;
  patch: (patchValue: Partial<LabVariant>) => void;
  openPicker: (request: MediaPickerRequest) => void;
  notify: (message: string) => void;
  onAssetBroken: (id: string) => void;
}

function GraphicEditor({ project, variant, spec, patch, openPicker, notify, onAssetBroken }: EditorBaseProps) {
  function move(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= variant.media.length) return;
    const next = [...variant.media];
    [next[index], next[target]] = [next[target], next[index]];
    patch({ media: next });
    notify(delta < 0 ? '已上移一张' : '已下移一张');
  }
  const templates = LAYOUT_TEMPLATES.filter((item) => item.id.startsWith('xhs'));
  return (
    <>
      <section className={styles.fieldCard} id={MEDIA_FIELD}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}><IconImage size={14} /> 配图（按发布顺序）</span>
          <span className={styles.muted}>{variant.media.length} 张 · 第一张是封面{spec?.aspect ? ` · 平台建议 ${spec.aspect}` : ''}</span>
        </div>
        {variant.media.length === 0 && <p className={styles.muted}>还没有配图。可以从示例素材、正式媒体库只读引用，或上传本地文件。</p>}
        <ol className={styles.mediaList}>
          {variant.media.map((asset, index) => (
            <li key={asset.id} className={styles.mediaItem}>
              <span className={styles.mediaIndex}>{index + 1}</span>
              <AssetThumb asset={asset} compact onBroken={onAssetBroken} />
              <div className={styles.mediaInfo}>
                <b>{asset.name}</b>
                <span className={styles.muted}>{asset.aspect ?? '画幅未知'} · {asset.sourceLabel}</span>
                {index === 0 && <Badge tone="draft">封面</Badge>}
              </div>
              <div className={styles.mediaActions}>
                <Button size="sm" variant="ghost" disabled={index === 0} onClick={() => move(index, -1)} aria-label="上移">↑</Button>
                <Button size="sm" variant="ghost" disabled={index === variant.media.length - 1} onClick={() => move(index, 1)} aria-label="下移">↓</Button>
                <Button size="sm" variant="ghost" disabled={index === 0} onClick={() => {
                  patch({ media: [asset, ...variant.media.filter((item) => item.id !== asset.id)] });
                  notify('已设为封面');
                }}>设为封面</Button>
                <Button size="sm" variant="ghost" icon={<IconTrash size={13} />} aria-label={`移除 ${asset.name}`}
                  onClick={() => {
                    patch({ media: variant.media.filter((item) => item.id !== asset.id) });
                    notify('已移除本稿的图片关联，原文件还在素材来源里');
                  }} />
              </div>
            </li>
          ))}
        </ol>
        <div className={styles.inlineActions}>
          <Button size="sm" variant="secondary" icon={<IconPlus size={13} />} onClick={() => openPicker({
            title: '添加配图',
            kind: 'image',
            multiple: true,
            onPick: (assets) => {
              const fresh = assets.filter((asset) => !variant.media.some((item) => item.id === asset.id));
              patch({ media: [...variant.media, ...fresh] });
              notify(`已加入 ${fresh.length} 张图；第一张仍是封面`);
            },
          })}>添加配图</Button>
          <Button size="sm" variant="ghost" onClick={() => openPicker({
            title: '上传并替换封面',
            kind: 'image',
            onPick: (assets) => {
              if (!assets[0]) return;
              patch({ media: [assets[0], ...variant.media] });
              notify('已把新图放到第一位作为封面');
            },
          })}>上传新封面</Button>
        </div>
      </section>

      <section className={styles.fieldCard}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}>版式模板</span>
          <span className={styles.muted}>{layoutTemplateName(variant.templateId)}</span>
        </div>
        <TemplateChooser options={templates} value={variant.templateId} onApply={(id) => patch({ templateId: id })} />
      </section>

      <section className={styles.fieldCard}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}>标题、正文与标签</span>
          <span className={styles.muted}>平台限制来自 config/platforms.json</span>
        </div>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>平台标题</span>
          <input id={TITLE_FIELD} className={styles.input} value={variant.title} aria-label="平台标题"
            onChange={(event) => patch({ title: event.target.value })} />
          <Count value={variant.title} limit={spec?.titleLimit ?? null} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>正文</span>
          <textarea id={BODY_FIELD} className={styles.textarea} rows={10} value={variant.body} aria-label="正文"
            onChange={(event) => patch({ body: event.target.value })} />
          <Count value={variant.body} limit={spec?.bodyLimit ?? null} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>标签 / 话题</span>
          <input id={TAGS_FIELD} className={styles.input} value={variant.tags} aria-label="标签"
            placeholder="租房,看房,噪声" onChange={(event) => patch({ tags: event.target.value })} />
        </label>
      </section>
      {project.master.confirmed && (
        <p className={styles.muted}>母稿 v{project.master.version} 的标题和正文已复制到这一版；之后的修改只影响这一版。</p>
      )}
    </>
  );
}

function VideoEditor({
  project, variant, patch, openPicker, notify, onAssetBroken,
  copyRuns, coverRuns, shotsRuns, runsForShot, onStartVariantSkill, onStartCoverSkill,
  onStartShotSkill, onStartShotsSkill, onAdoptRun, onDiscardRun, onCancelRun, onRetryRun,
}: Omit<EditorBaseProps, 'spec'> & {
  copyRuns: LabSkillRun[];
  coverRuns: LabSkillRun[];
  shotsRuns: LabSkillRun[];
  runsForShot: (shotId: string) => LabSkillRun[];
  onStartVariantSkill: (action: DemoSkillDefinition) => void;
  onStartCoverSkill: (action: DemoSkillDefinition) => void;
  onStartShotSkill: (shotId: string) => void;
  onStartShotsSkill: (action: DemoSkillDefinition) => void;
  onAdoptRun: (runId: string) => void;
  onDiscardRun: (runId: string) => void;
  onCancelRun: (runId: string) => void;
  onRetryRun: (action: DemoSkillDefinition, run: LabSkillRun) => void;
}) {
  const [shotToDelete, setShotToDelete] = useState<string | null>(null);
  const shotAction = demoSkillForMode('shot-visual', 'video');
  const splitAction = demoSkillForMode('split-shots', 'video');
  const coverAction = demoSkillForMode('cover-candidates', 'video');
  const rewriteAction = demoSkillForMode('variant-rewrite', 'video');
  const orphanRuns = project.skillRuns.filter((run) => (
    run.target.variantId === variant.id
    && !!run.target.shotId
    && !variant.shots.some((shot) => shot.id === run.target.shotId)
  ));

  function moveShot(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= variant.shots.length) return;
    const next = [...variant.shots];
    [next[index], next[target]] = [next[target], next[index]];
    patch({ shots: next });
    notify(delta < 0 ? '镜头上移' : '镜头下移');
  }

  return (
    <>
      <section className={styles.fieldCard}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}>标题、发布文案与标签</span>
        </div>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>平台标题</span>
          <input id={TITLE_FIELD} className={styles.input} value={variant.title} aria-label="平台标题"
            onChange={(event) => patch({ title: event.target.value })} />
          <Count value={variant.title} limit={SPEC_BY_ID[variant.specId]?.titleLimit ?? null} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>发布文案 / 口播底稿</span>
          <textarea id={BODY_FIELD} className={styles.textarea} rows={8} value={variant.body} aria-label="发布文案"
            onChange={(event) => patch({ body: event.target.value })} />
          <Count value={variant.body} limit={SPEC_BY_ID[variant.specId]?.bodyLimit ?? null} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>标签 / 话题</span>
          <input id={TAGS_FIELD} className={styles.input} value={variant.tags} aria-label="标签"
            onChange={(event) => patch({ tags: event.target.value })} />
        </label>
      </section>

      <section className={styles.fieldCard} id={FINAL_CUT_FIELD}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}><IconVideo size={14} /> 成片</span>
          <span className={styles.muted}>{variant.finalCut ? '成片已接入，可播放预览' : '还没有成片，脚本与分镜只能存草稿'}</span>
        </div>
        {variant.finalCut ? (
          <div className={styles.finalCutRow}>
            <PlayableVideo asset={variant.finalCut} className={styles.finalCutVideo} />
            <div className={styles.finalCutInfo}>
              <b>{variant.finalCut.name}</b>
              <span className={styles.muted}>{variant.finalCut.aspect ?? '画幅未知'} · {variant.finalCut.sourceLabel}</span>
              <div className={styles.inlineActions}>
                <Button size="sm" variant="secondary" onClick={() => openPicker({
                  title: '替换成片', kind: 'video', onPick: (assets) => {
                    if (assets[0]) patch({ finalCut: assets[0] });
                    notify('已替换成片，需要重新定稿');
                  },
                })}>替换成片</Button>
                <Button size="sm" variant="ghost" onClick={() => patch({ finalCut: null })}>移除成片</Button>
              </div>
            </div>
          </div>
        ) : (
          <div className={styles.finalCutMissing}>
            <IconAlert size={16} />
            <div>
              <b>没有可播放的成片</b>
              <p>可以继续写脚本、拆镜头，但这一版不能定稿交付。已有剪好的成片可直接接入。</p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => openPicker({
              title: '选择已剪好的成片', kind: 'video', onPick: (assets) => {
                if (assets[0]) patch({ finalCut: assets[0] });
                notify('已接入成片；镜头清单仍可继续编辑');
              },
            })}>直接添加成片</Button>
          </div>
        )}
        {!variant.finalCut && (
          <p className={styles.muted}>示例成片：<button type="button" className={styles.linkButton} onClick={() => {
            patch({ finalCut: SAMPLE_ASSETS.finalCut });
            notify('已使用内置示例成片（演示素材）');
          }}>使用内置示例成片</button>（明确标为示例，不是真实拍摄）</p>
        )}
      </section>

      <section className={styles.fieldCard} id={COVER_FIELD}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}>视频封面</span>
          <span className={styles.muted}>{variant.cover ? '封面已选' : '还没有选封面'}</span>
        </div>
        <div className={styles.coverRow}>
          {variant.cover ? <AssetThumb asset={variant.cover} onBroken={onAssetBroken} /> : <div className={styles.coverEmpty}><IconImage size={20} /><span>未选封面</span></div>}
          <div className={styles.coverInfo}>
            <p>{variant.cover?.name ?? '封面会影响点击率；交付清单会单独列出它。'}</p>
            <div className={styles.inlineActions}>
              <Button size="sm" variant="secondary" onClick={() => openPicker({
                title: '选择视频封面', kind: 'image', onPick: (assets) => {
                  if (assets[0]) patch({ cover: assets[0] });
                  notify('已选择封面');
                },
              })}>从素材库选择</Button>
              {coverAction && <Button size="sm" variant="ghost" onClick={() => onStartCoverSkill(coverAction)}>生成封面候选（演示）</Button>}
              {variant.cover && <Button size="sm" variant="ghost" onClick={() => patch({ cover: null })}>移除封面</Button>}
            </div>
          </div>
        </div>
        <SkillPanel
          project={project}
          variant={variant}
          zone="visual"
          actions={[]}
          runs={coverRuns}
          currentCopy={{ title: variant.title, body: variant.body, tags: variant.tags }}
          onRun={() => {}}
          onAdopt={onAdoptRun}
          onDiscard={onDiscardRun}
          onCancel={onCancelRun}
          onRetry={onRetryRun}
          retryAction={coverAction ?? undefined}
        />
      </section>

      <section className={styles.fieldCard} id={SHOTS_FIELD}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}>镜头清单</span>
          <span className={styles.muted}>{variant.shots.length} 个镜头 · 脚本可存草稿，但只有成片能交付</span>
        </div>
        <div className={styles.inlineActions}>
          <Button size="sm" variant="secondary" icon={<IconPlus size={13} />} onClick={() => {
            patch({
              shots: [...variant.shots, { id: makeId('shot'), spoken: '', visual: '', assets: [] }],
            });
            notify('已添加镜头');
          }}>添加镜头</Button>
        </div>
        <ol className={styles.shotList}>
          {variant.shots.length === 0 && <li className={styles.muted}>还没有镜头。可以先按脚本拆，再逐个补口播和画面。</li>}
          {variant.shots.map((shot, index) => (
            <li key={shot.id} className={styles.shotCard}>
              <div className={styles.shotHead}>
                <span className={styles.shotNumber}>镜头 {index + 1}</span>
                <span className={styles.spacer} />
                <Button size="sm" variant="ghost" disabled={index === 0} onClick={() => moveShot(index, -1)} aria-label="镜头上移">↑</Button>
                <Button size="sm" variant="ghost" disabled={index === variant.shots.length - 1} onClick={() => moveShot(index, 1)} aria-label="镜头下移">↓</Button>
                <Button size="sm" variant="ghost" icon={<IconTrash size={13} />} aria-label={`删除镜头 ${index + 1}`}
                  onClick={() => setShotToDelete(shot.id)} />
              </div>
              <div className={styles.shotBody}>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>口播</span>
                  <textarea className={styles.textarea} rows={2} value={shot.spoken} aria-label={`镜头 ${index + 1} 口播`}
                    placeholder="这一镜说什么"
                    onChange={(event) => patch({
                      shots: variant.shots.map((item) => (item.id === shot.id ? { ...item, spoken: event.target.value } : item)),
                    })} />
                </label>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>画面说明</span>
                  <input className={styles.input} value={shot.visual} aria-label={`镜头 ${index + 1} 画面说明`}
                    placeholder="拍什么、怎么拍、保留什么声音"
                    onChange={(event) => patch({
                      shots: variant.shots.map((item) => (item.id === shot.id ? { ...item, visual: event.target.value } : item)),
                    })} />
                </label>
              </div>
              <div className={styles.shotMedia}>
                {shot.assets[0] ? <AssetThumb asset={shot.assets[0]} compact onBroken={onAssetBroken} /> : <div className={styles.shotMediaEmpty}><IconImage size={16} /><span>无素材</span></div>}
                <div className={styles.shotMediaInfo}>
                  <span>{shot.assets[0]?.name ?? '这一镜还没选素材'}</span>
                  <div className={styles.inlineActions}>
                    <Button size="sm" variant="ghost" onClick={() => openPicker({
                      title: `镜头 ${index + 1} 换素材`, kind: 'both', onPick: (assets) => {
                        if (!assets[0]) return;
                        patch({
                          shots: variant.shots.map((item) => (item.id === shot.id ? { ...item, assets: [assets[0]] } : item)),
                        });
                        notify(`镜头 ${index + 1} 已换素材`);
                      },
                    })}>换素材</Button>
                    {shotAction && <Button size="sm" variant="ghost" onClick={() => onStartShotSkill(shot.id)}>找画面候选（演示）</Button>}
                    {shot.assets.length > 0 && <Button size="sm" variant="ghost" onClick={() => patch({
                      shots: variant.shots.map((item) => (item.id === shot.id ? { ...item, assets: [] } : item)),
                    })}>移除素材</Button>}
                  </div>
                </div>
              </div>
              {shotAction && (
                <SkillPanel
                  project={project}
                  variant={variant}
                  zone="visual"
                  actions={[]}
                  runs={runsForShot(shot.id)}
                  currentCopy={{ title: variant.title, body: variant.body, tags: variant.tags }}
                  shotLabel={() => `镜头 ${index + 1}`}
                  onRun={() => {}}
                  onAdopt={onAdoptRun}
                  onDiscard={onDiscardRun}
                  onCancel={onCancelRun}
                  onRetry={onRetryRun}
                  retryAction={shotAction ?? undefined}
                />
              )}
            </li>
          ))}
        </ol>
        {orphanRuns.length > 0 && (
          <div className={styles.orphanRuns} role="status">
            <span className={styles.fieldLabel}><IconAlert size={13} /> 目标镜头已删除</span>
            <ul>
              {orphanRuns.map((run) => (
                <li key={run.id}>
                  <span>{run.actionLabel} · 结果不能采用回已删除的镜头，请重试或放弃。</span>
                  <Button size="sm" variant="ghost" onClick={() => onDiscardRun(run.id)}>放弃结果</Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {splitAction && (
          <SkillPanel
            project={project}
            variant={variant}
            zone="shots"
            actions={[splitAction]}
            runs={shotsRuns}
            currentCopy={{ title: variant.title, body: variant.body, tags: variant.tags }}
            onRun={onStartShotsSkill}
            onAdopt={onAdoptRun}
            onDiscard={onDiscardRun}
            onCancel={onCancelRun}
            onRetry={(action, run) => onRetryRun(action, run)}
            disabledReason={!variant.body.trim() ? '先把口播底稿写进「发布文案 / 口播底稿」，再拆分镜。' : undefined}
          />
        )}
        {rewriteAction && (
          <SkillPanel
            project={project}
            variant={variant}
            zone="copy"
            actions={[rewriteAction]}
            runs={copyRuns}
            currentCopy={{ title: variant.title, body: variant.body, tags: variant.tags }}
            onRun={onStartVariantSkill}
            onAdopt={onAdoptRun}
            onDiscard={onDiscardRun}
            onRetry={onRetryRun}
          />
        )}
      </section>

      <section className={styles.fieldCard}>
        <div className={styles.fieldCardHead}><span className={styles.fieldLabel}>分镜模板</span></div>
        <TemplateChooser options={LAYOUT_TEMPLATES.filter((item) => item.id.startsWith('video'))}
          value={variant.templateId} onApply={(id) => patch({ templateId: id })} />
        <p className={styles.muted}>模板只记录结构选择，不生成成片。</p>
      </section>

      <Modal open={!!shotToDelete} onClose={() => setShotToDelete(null)} title="删除这个镜头？"
        description="镜头会从这一版移除，已生成的候选结果仍保留在记录里。"
        footer={(
          <>
            <Button variant="secondary" onClick={() => setShotToDelete(null)}>取消</Button>
            <Button variant="danger" onClick={() => {
              patch({ shots: variant.shots.filter((item) => item.id !== shotToDelete) });
              setShotToDelete(null);
              notify('已删除镜头');
            }}>删除镜头</Button>
          </>
        )}>
        <p className={styles.muted}>如果只是临时不用，可以先把素材移除，保留口播和说明。</p>
      </Modal>
    </>
  );
}

function SingleEditor({
  project, variant, spec, patch, openPicker, notify, onAssetBroken, posterRuns,
  onStartPosterSkill, videoVariant, onUseAsVideoCover, onAdoptRun, onDiscardRun, onCancelRun, onRetryRun,
}: EditorBaseProps & {
  posterRuns: LabSkillRun[];
  onStartPosterSkill: (action: DemoSkillDefinition) => void;
  videoVariant: LabVariant | null;
  onUseAsVideoCover: (asset: LabAssetRef) => void;
  onAdoptRun: (runId: string) => void;
  onDiscardRun: (runId: string) => void;
  onCancelRun: (runId: string) => void;
  onRetryRun: (action: DemoSkillDefinition, run: LabSkillRun) => void;
}) {
  const posterAction = demoSkillForMode('poster-candidates', 'single');
  return (
    <>
      <section className={styles.fieldCard} id={POSTER_FIELD}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}><IconImage size={14} /> 画面文字与成图</span>
          <span className={styles.muted}>{variant.posterSelected ? '已选定一张成图' : '还没有选定成图'}</span>
        </div>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>画面文字</span>
          <input className={styles.input} value={variant.posterText} maxLength={40}
            aria-label="画面文字" placeholder="不超过 14 字最稳"
            onChange={(event) => patch({ posterText: event.target.value })} />
          <Count value={variant.posterText} limit={40} />
        </label>
        <div className={styles.candidateBlock}>
          <div className={styles.candidateHead}>
            <span className={styles.fieldLabel}>候选图</span>
            <span className={styles.muted}>{variant.posterCandidates.length} 张 · 选定一张后才进入交付</span>
          </div>
          <div className={styles.pickGrid}>
            {variant.posterCandidates.map((asset) => {
              const selected = variant.posterSelected?.id === asset.id;
              return (
                <div key={asset.id} className={selected ? styles.posterCardActive : styles.posterCard}>
                  <AssetThumb asset={asset} onBroken={onAssetBroken} />
                  <div className={styles.posterCardFoot}>
                    <span>{asset.name}</span>
                    <div className={styles.inlineActions}>
                      <Button size="sm" variant={selected ? 'secondary' : 'primary'} onClick={() => {
                        patch({ posterSelected: asset });
                        notify('已选定这张成图；交付只包含它一张');
                      }}>{selected ? '已选中' : '选用'}</Button>
                      {selected && videoVariant && (
                        <Button size="sm" variant="ghost" onClick={() => onUseAsVideoCover(asset)}>
                          设为视频封面
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" icon={<IconTrash size={13} />} aria-label={`移除 ${asset.name}`}
                        onClick={() => {
                          patch({
                            posterCandidates: variant.posterCandidates.filter((item) => item.id !== asset.id),
                            posterSelected: selected ? null : variant.posterSelected,
                          });
                        }} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className={styles.inlineActions}>
            <Button size="sm" variant="secondary" icon={<IconPlus size={13} />} onClick={() => openPicker({
              title: '添加海报成图', kind: 'image', onPick: (assets) => {
                const fresh = assets.filter((asset) => !variant.posterCandidates.some((item) => item.id === asset.id));
                patch({ posterCandidates: [...variant.posterCandidates, ...fresh] });
                notify('已加入候选；选定后才算成图');
              },
            })}>上传或引用一张图</Button>
            {posterAction && <Button size="sm" variant="ghost" onClick={() => onStartPosterSkill(posterAction)}>生成两张候选（演示）</Button>}
          </div>
        </div>
        {posterAction && (
          <SkillPanel
            project={project}
            variant={variant}
            zone="visual"
            actions={[]}
            runs={posterRuns}
            currentCopy={{ title: variant.title, body: variant.body, tags: variant.tags }}
            onRun={() => {}}
            onAdopt={onAdoptRun}
            onDiscard={onDiscardRun}
            onCancel={onCancelRun}
            onRetry={onRetryRun}
            retryAction={posterAction ?? undefined}
          />
        )}
      </section>

      <section className={styles.fieldCard}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}>配文与标签</span>
          <span className={styles.muted}>交付只含选中成图和配文</span>
        </div>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>配文</span>
          <textarea id={BODY_FIELD} className={styles.textarea} rows={7} value={variant.body}
            aria-label="配文" onChange={(event) => patch({ body: event.target.value })} />
          <Count value={variant.body} limit={spec?.bodyLimit ?? null} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>标签 / 话题</span>
          <input className={styles.input} value={variant.tags} aria-label="标签"
            onChange={(event) => patch({ tags: event.target.value })} />
        </label>
        <p className={styles.muted}>单图不使用平台标题；画面文字会写进回执，方便下游核对。</p>
      </section>

      <section className={styles.fieldCard}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}>海报版式</span>
          <span className={styles.muted}>{layoutTemplateName(variant.templateId)}</span>
        </div>
        <TemplateChooser options={LAYOUT_TEMPLATES.filter((item) => item.id.startsWith('poster'))}
          value={variant.templateId} onApply={(id) => patch({ templateId: id })} />
      </section>
    </>
  );
}

export function PreviewColumn({
  variant, project, spec, onAssetBroken,
}: {
  variant: LabVariant;
  project: LabProject;
  spec: PlatformSpec | null;
  onAssetBroken: (id: string) => void;
}) {
  const graphicMedia = useMemo(
    () => (variant.mode === 'graphic' ? variant.media : []),
    [variant.mode, variant.media],
  );
  const resolvedGraphicMedia = useResolvedAssets(graphicMedia);
  const resolvedVideoCover = useResolvedUrl(variant.mode === 'video' ? variant.cover : null);
  const tags = useMemo(() => parsePreviewTags(variant.tags), [variant.tags]);
  const platforms = useMemo(
    () => (spec ? buildStudioPreviewPlatforms(spec, project.variants) : []),
    [spec, project.variants],
  );

  useEffect(() => {
    for (const item of resolvedGraphicMedia) {
      if (item.missing) onAssetBroken(item.asset.id);
    }
  }, [resolvedGraphicMedia, onAssetBroken]);

  if (!spec) return null;

  const resetKey = `${variant.id}:${variant.mode}`;
  const footerNote = (
    <div className={styles.previewMetaFoot}>
      <p className={styles.previewNote}>示意排版，实际以平台为准；预览使用真实文件。</p>
      <p className={styles.muted}>
        母稿 v{project.master.version || 0} · 本版 rev {variant.revision} · {layoutTemplateName(variant.templateId)}
      </p>
    </div>
  );

  if (variant.mode === 'single') {
    const posterStage = (
      <div className={styles.posterPreview}>
        {variant.posterSelected ? (
          <div className={styles.posterStage}>
            <AssetThumb asset={variant.posterSelected} onBroken={onAssetBroken} />
            <span className={styles.posterOverlay}>{variant.posterText || '画面文字'}</span>
          </div>
        ) : (
          <div className={styles.previewMissing}>
            <IconImage size={18} />
            <b>还没有选定成图</b>
            <span>选一张成图后，这里显示最终海报</span>
          </div>
        )}
      </div>
    );
    return (
      <ContentPreview
        embedded
        ariaLabel="平台预览"
        className={styles.previewColumn}
        title=""
        hideTitle
        body={variant.body}
        tags={tags}
        platforms={platforms}
        activePlatform={spec.key}
        resetKey={resetKey}
        mediaSlot={posterStage}
        footerNote={footerNote}
      />
    );
  }

  if (variant.mode === 'video') {
    const videoStage = (
      <div className={styles.videoPreview}>
        {variant.finalCut ? (
          <PlayableVideo
            asset={variant.finalCut}
            className={styles.previewVideo}
            poster={resolvedVideoCover.url ?? undefined}
          />
        ) : (
          <div className={styles.previewVideoEmpty}>
            {variant.cover && (
              <div className={styles.previewVideoCoverFallback}>
                <AssetThumb asset={variant.cover} onBroken={onAssetBroken} />
                <span className={styles.previewVideoBadge}>未接成片 · 仅展示封面</span>
              </div>
            )}
            <div className={styles.previewMissing}>
              <IconAlert size={16} />
              <b>还没有可播放的成片</b>
              <span>预览只能展示封面与分镜；交付会被拦下。</span>
            </div>
          </div>
        )}
      </div>
    );
    const videoExtraBody = (
      <>
        {variant.finalCut && variant.cover && (
          <div className={styles.previewCover}>
            <AssetThumb asset={variant.cover} compact onBroken={onAssetBroken} />
            <span>{variant.title || '视频标题待写'}</span>
          </div>
        )}
        {variant.shots.length > 0 && (
          <div className={styles.previewShots}>
            {variant.shots.map((shot, index) => (
              <span key={shot.id} className={styles.previewShot}>
                镜头 {index + 1} · {shot.spoken.slice(0, 14) || '待写'}
              </span>
            ))}
          </div>
        )}
      </>
    );
    return (
      <ContentPreview
        embedded
        ariaLabel="平台预览"
        className={styles.previewColumn}
        title={variant.title}
        body={variant.body}
        tags={tags}
        platforms={platforms}
        activePlatform={spec.key}
        resetKey={resetKey}
        mediaSlot={videoStage}
        extraBody={videoExtraBody}
        footerNote={footerNote}
      />
    );
  }

  const previewImages: PreviewImageItem[] = resolvedGraphicMedia.map(({ asset, url, loading, missing }) => ({
    id: asset.id,
    src: url,
    alt: asset.name,
    loading,
    missing,
  }));

  return (
    <ContentPreview
      embedded
      ariaLabel="平台预览"
      className={styles.previewColumn}
      title={variant.title}
      body={variant.body}
      tags={tags}
      platforms={platforms}
      activePlatform={spec.key}
      resetKey={resetKey}
      images={previewImages}
      emptyMediaText="还没有配图，添加后会在这里轮播预览"
      onImageError={(index) => {
        const asset = variant.media[index];
        if (asset) onAssetBroken(asset.id);
      }}
      footerNote={footerNote}
    />
  );
}
