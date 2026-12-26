/**
 * 母稿 Tab：策划摘要 → 母稿草稿 → 保存状态 → 技能候选 → 确认基线 → 受影响版本。
 *
 * 「确认母稿」不是普通保存：它推进 master.version，把已有的平台稿标为待复核，
 * 但不会覆盖任何平台稿的内容。确认入口由父级弹出版本选择。
 */

import { useState } from 'react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { IconAlert, IconCheck, IconExternal, IconTrash } from '../../components/icons';
import {
  countChars, masterBaselineText, masterDirty, masterInputRevision, reviewState, variantLabel,
  type LabProject, type LabSkillRun,
} from '../../lib/studioLab';
import {
  demoSkillForMode, STRUCTURE_TEMPLATES, type DemoSkillDefinition,
} from '../../lib/studioLabSample';
import {
  AssetThumb, MediaPickerDrawer, PlanSummary, SaveStatusLine, SkillPanel,
} from './Shared';
import type { MediaPickerRequest } from './Shared';
import styles from '../StudioLab.module.css';

export interface MasterTabProps {
  project: LabProject;
  saveStatus: string;
  saveMessage: string;
  onRetrySave: () => void;
  updateProject: (updater: (project: LabProject) => LabProject) => void;
  notify: (message: string) => void;
  onOpenConfirm: () => void;
  onOpenVariant: (variantId: string) => void;
  onStartSkill: (action: DemoSkillDefinition) => void;
  onAdoptRun: (runId: string) => void;
  onDiscardRun: (runId: string) => void;
  onCancelRun: (runId: string) => void;
  onRetryRun: (action: DemoSkillDefinition, run: LabSkillRun) => void;
  unreadable: string[];
  onAssetBroken: (id: string) => void;
}

export default function MasterTab({
  project, saveStatus, saveMessage, onRetrySave, updateProject, notify, onOpenConfirm,
  onOpenVariant, onStartSkill, onAdoptRun, onDiscardRun, onCancelRun, onRetryRun, unreadable, onAssetBroken,
}: MasterTabProps) {
  const [picker, setPicker] = useState<MediaPickerRequest | null>(null);
  const [template, setTemplate] = useState(STRUCTURE_TEMPLATES[0]?.id ?? '');
  const draft = project.master.draft;
  const dirty = masterDirty(project);
  const saveBlocked = saveStatus === 'saving' || saveStatus === 'error' || saveStatus === 'conflict';
  const disabledReason = !draft.title.trim()
    ? '先写标题'
    : !draft.body.trim()
      ? '先写正文或提纲'
      : saveBlocked
        ? '内容还没保存成功；保存后才能确认母稿'
        : '';
  const masterRuns = project.skillRuns.filter((run) => run.target.zone === 'master');
  const reviewVariants = project.variants.filter((variant) => variant.status !== 'planned' && reviewState(project, variant).stale);
  const outlineAction = demoSkillForMode('master-outline', 'graphic');
  const tightenAction = demoSkillForMode('master-tighten', 'graphic');

  function patch(patchValue: Partial<typeof draft>) {
    updateProject((current) => ({
      ...current,
      master: { ...current.master, draft: { ...current.master.draft, ...patchValue }, updatedAt: new Date().toISOString() },
    }));
  }

  function applyTemplate() {
    const item = STRUCTURE_TEMPLATES.find((entry) => entry.id === template);
    if (!item) return;
    if (draft.body.trim() && !window.confirm('套用结构模板会替换当前正文草稿。母稿已确认的内容不会自动改动，确认后才会推进基线。继续？')) return;
    patch({ body: item.build(draft.title || project.name, project.source.summary) });
    notify(`已套用「${item.name}」，可以继续手改`);
  }

  return (
    <div className={styles.masterTab}>
      <PlanSummary project={project} />

      {project.legacy && (
        <div className={styles.legacyBanner} role="status">
          <IconAlert size={15} />
          <div>
            <b>旧实验草稿（v1）· 类型「{project.legacy.kind}」</b>
            <p>类型不能推断平台，请先「新建平台版本」选择平台与形式。旧稿 ID <code>{project.legacy.v1Id}</code> 与原始键都保留。</p>
            {project.legacy.visuals.filter(Boolean).length > 0 && (
              <details>
                <summary>视觉说明（{project.legacy.visuals.filter(Boolean).length} 条，只作说明，不是素材）</summary>
                <ul>{project.legacy.visuals.filter(Boolean).map((visual, index) => <li key={`${visual}-${index}`}>{visual}</li>)}</ul>
              </details>
            )}
          </div>
        </div>
      )}

      {project.importedFrom && (
        <div className={styles.legacyBanner} role="status">
          <IconAlert size={15} />
          <div>
            <b>正式稿件只读副本</b>
            <p>
              源稿件 <code>{project.importedFrom.contentId}</code>（rev {project.importedFrom.revision}，{project.importedFrom.title}）。
              这里的保存不会写回正式内容目录；媒体用原路径只读引用，不复制、不改写。
            </p>
            {(!!project.importedFrom.removedVariants || !!project.importedFrom.publications
              || !!project.importedFrom.missingMedia?.length || !!Object.keys(project.importedFrom.legacyOverrides ?? {}).length) && (
              <p>
                原稿还有：{project.importedFrom.removedVariants ?? 0} 个已移除平台稿、
                {project.importedFrom.publications ?? 0} 条历史发布、
                {project.importedFrom.missingMedia?.length ?? 0} 个缺失媒体、
                {Object.keys(project.importedFrom.legacyOverrides ?? {}).length} 条 legacy override；
                这些没有导入，保留在原稿，替换前需逐项确认。
              </p>
            )}
          </div>
        </div>
      )}

      <section className={styles.fieldCard}>
        <div className={styles.fieldCardHead}>
          <span className={styles.fieldLabel}>母稿</span>
          <div className={styles.masterStatus}>
            <Badge tone={project.master.confirmed ? 'success' : 'draft'}>
              {project.master.confirmed ? `已确认 v${project.master.version}` : '未确认'}
            </Badge>
            <span className={styles.muted}>{masterBaselineText(project)}</span>
            {dirty && <span className={styles.flagReview}>有未确认的修改</span>}
          </div>
        </div>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>标题</span>
          <input className={styles.input} value={draft.title} aria-label="母稿标题"
            placeholder="这条选题的标题"
            onChange={(event) => patch({ title: event.target.value })} />
          <span className={styles.counter}>{countChars(draft.title)} 字</span>
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>共用正文 / 提纲</span>
          <textarea className={styles.textarea} rows={14} value={draft.body} aria-label="母稿正文"
            placeholder="一段提纲也算有效母稿；平台版本会从这里起步。"
            onChange={(event) => patch({ body: event.target.value })} />
          <span className={styles.counter}>{countChars(draft.body)} 字</span>
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>标签 / 话题</span>
          <input className={styles.input} value={draft.tags} aria-label="母稿标签"
            placeholder="租房,看房,噪声"
            onChange={(event) => patch({ tags: event.target.value })} />
        </label>

        <div className={styles.masterRefs}>
          <div className={styles.fieldCardHead}>
            <span className={styles.fieldLabel}>参考素材</span>
            <span className={styles.muted}>{draft.references.length} 个 · 只作母稿参考，不会自动进平台稿</span>
          </div>
          {draft.references.length === 0 && <p className={styles.muted}>可以从示例素材、正式媒体库或上传里引用。</p>}
          <ul className={styles.refList}>
            {draft.references.map((asset) => (
              <li key={asset.id}>
                <AssetThumb asset={asset} compact onBroken={onAssetBroken} />
                <span className={styles.refName}>{asset.name}<small>{asset.sourceLabel}</small></span>
                <Button size="sm" variant="ghost" icon={<IconTrash size={13} />} aria-label={`移除参考素材 ${asset.name}`}
                  onClick={() => patch({ references: draft.references.filter((item) => item.id !== asset.id) })} />
              </li>
            ))}
          </ul>
          <Button size="sm" variant="ghost" onClick={() => setPicker({
            title: '引用参考素材', kind: 'both', multiple: true,
            onPick: (assets) => {
              const fresh = assets.filter((asset) => !draft.references.some((item) => item.id === asset.id));
              patch({ references: [...draft.references, ...fresh] });
              notify(`已引用 ${fresh.length} 个参考素材`);
            },
          })}>＋ 引用素材</Button>
          {unreadable.some((id) => draft.references.some((asset) => asset.id === id)) && (
            <p className={styles.inlineError} role="alert"><IconAlert size={14} /> 有参考素材文件读不到，请替换或移除。</p>
          )}
        </div>

        <div className={styles.templateApply}>
          <span className={styles.fieldLabel}>从结构模板起草</span>
          <div className={styles.inlineActions}>
            <select className={styles.select} value={template} aria-label="结构模板"
              onChange={(event) => setTemplate(event.target.value)}>
              {STRUCTURE_TEMPLATES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <Button size="sm" variant="secondary" onClick={applyTemplate}>套用到正文</Button>
            <span className={styles.muted}>{STRUCTURE_TEMPLATES.find((item) => item.id === template)?.hint}</span>
          </div>
        </div>

        <div className={styles.masterSaveRow}>
          <SaveStatusLine status={saveStatus} message={saveMessage} onRetry={onRetrySave} />
          {saveStatus === 'saved' && <span className={styles.saveLine} role="status"><IconCheck size={14} /> {saveMessage}</span>}
          <span className={styles.spacer} />
          <span className={styles.muted}>{dirty ? '确认后会推进母稿基线' : '内容与上次确认一致'}</span>
          <Button variant="primary" disabled={!!disabledReason}
            title={disabledReason || '确认后选择要制作的平台版本'} onClick={onOpenConfirm}>
            确认母稿并制作版本
          </Button>
        </div>
        {disabledReason && <p className={styles.muted}>{disabledReason}</p>}
      </section>

      <SkillPanel
        project={project}
        variant={null}
        zone="master"
        actions={[outlineAction, tightenAction].filter((item): item is DemoSkillDefinition => !!item)}
        runs={masterRuns}
        currentCopy={{ title: draft.title, body: draft.body, tags: draft.tags }}
        onRun={onStartSkill}
        onAdopt={onAdoptRun}
        onDiscard={onDiscardRun}
        onCancel={onCancelRun}
        onRetry={onRetryRun}
        disabledReason={!draft.body.trim() ? '正文为空时没有可整理的素材。' : undefined}
      />

      {reviewVariants.length > 0 && (
        <section className={styles.reviewListCard} aria-label="受影响的平台版本">
          <div className={styles.fieldCardHead}>
            <span className={styles.fieldLabel}><IconAlert size={13} /> 母稿更新后需要复核的版本</span>
            <span className={styles.muted}>{reviewVariants.length} 个 · 只提示，不覆盖现稿</span>
          </div>
          <ul>
            {reviewVariants.map((variant) => (
              <li key={variant.id}>
                <span>{variantLabel(variant)} · 依据 v{variant.basedOn}</span>
                <span className={styles.spacer} />
                <Button size="sm" variant="secondary" onClick={() => onOpenVariant(variant.id)}>去复核</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {project.master.confirmed && (
        <details className={styles.confirmedDetails}>
          <summary>上次确认的内容（v{project.master.version}）</summary>
          <p className={styles.receiptTitle}>{project.master.confirmed.title}</p>
          <p className={styles.receiptBody}>{project.master.confirmed.body}</p>
          <p className={styles.muted}>确认时间 {new Date(project.master.confirmed.at).toLocaleString('zh-CN', { hour12: false })} · 输入指纹 {masterInputRevision(project)}</p>
        </details>
      )}

      <p className={styles.capabilityNote}>
        <IconExternal size={13} /> 这里保存的是实验库里的母稿草稿；正式内容库、发布队列和账号都不受影响。
      </p>

      <MediaPickerDrawer request={picker} onClose={() => setPicker(null)} />
    </div>
  );
}
