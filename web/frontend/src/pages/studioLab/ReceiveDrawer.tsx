/**
 * 接收策划摘要。
 *
 * 两个来源：
 * - 手工 / 示例：直接填字段；
 * - 选题库：只读拉取真实 Idea，按字段映射；选题库没有的字段在面板里逐条列出降级方式。
 *
 * 接收使用稳定 topicId 幂等：同一条策划再接收一次会定位原项目，不会覆盖编辑。
 */

import { useEffect, useMemo, useState } from 'react';
import Button from '../../components/ui/Button';
import Drawer from '../../components/ui/Drawer';
import { IconAlert, IconRefresh } from '../../components/icons';
import { fetchIdeas } from '../../lib/api';
import type { Idea } from '../../lib/api';
import { formatSpecLabel, SPEC_BY_ID, type LabPlanInput, type LabPlanMaterial } from '../../lib/studioLab';
import { SAMPLE_PLAN, UPSTREAM_GAPS } from '../../lib/studioLabSample';
import styles from '../StudioLab.module.css';

export interface ReceiveDrawerProps {
  initialTab?: SourceTab;
  open: boolean;
  onClose: () => void;
  onReceive: (input: LabPlanInput) => void;
}

type SourceTab = 'manual' | 'ideas';

interface FormState {
  topicId: string;
  name: string;
  title: string;
  summary: string;
  audience: string;
  angle: string;
  dueDate: string;
  targetSpecs: string[];
  materials: LabPlanMaterial[];
  degraded: string[];
  origin: LabPlanInput['origin'];
  upstream: LabPlanInput['upstream'];
  note?: string;
}

const EMPTY_FORM: FormState = {
  topicId: '',
  name: '',
  title: '',
  summary: '',
  audience: '',
  angle: '',
  dueDate: '',
  targetSpecs: [],
  materials: [],
  degraded: [],
  origin: 'manual',
  upstream: 'none',
};

export default function ReceiveDrawer({ initialTab = 'manual', open, onClose, onReceive }: ReceiveDrawerProps) {
  const [tab, setTab] = useState<SourceTab>('manual');
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [error, setError] = useState('');
  const [ideas, setIdeas] = useState<{ loading: boolean; error: string; items: Idea[] }>({ loading: false, error: '', items: [] });
  const [ideaQuery, setIdeaQuery] = useState('');
  const [selectedIdea, setSelectedIdea] = useState('');

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setForm(EMPTY_FORM);
    setError('');
    setSelectedIdea('');
    setIdeaQuery('');
  }, [open, initialTab]);

  const filteredIdeas = useMemo(() => {
    const query = ideaQuery.trim().toLowerCase();
    if (!query) return ideas.items;
    return ideas.items.filter((idea) => `${idea.title} ${idea.note}`.toLowerCase().includes(query));
  }, [ideas.items, ideaQuery]);

  const loadIdeas = () => {
    setIdeas({ loading: true, error: '', items: [] });
    fetchIdeas()
      .then((items) => setIdeas({ loading: false, error: '', items }))
      .catch((reason: unknown) => setIdeas({
        loading: false,
        error: `读取选题库失败：${reason instanceof Error ? reason.message : String(reason)}。可以切回手工填写，不影响实验。`,
        items: [],
      }));
  };

  useEffect(() => {
    if (tab === 'ideas' && !ideas.items.length && !ideas.error && !ideas.loading) loadIdeas();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const patch = (value: Partial<FormState>) => setForm((previous) => ({ ...previous, ...value }));

  const toggleSpec = (specId: string) => {
    setForm((previous) => ({
      ...previous,
      targetSpecs: previous.targetSpecs.includes(specId)
        ? previous.targetSpecs.filter((id) => id !== specId)
        : [...previous.targetSpecs, specId],
    }));
  };

  const useSample = () => {
    setForm({
      topicId: SAMPLE_PLAN.topicId ?? '',
      name: SAMPLE_PLAN.name,
      title: SAMPLE_PLAN.title ?? SAMPLE_PLAN.name,
      summary: SAMPLE_PLAN.summary ?? '',
      audience: SAMPLE_PLAN.audience ?? '',
      angle: SAMPLE_PLAN.angle ?? '',
      dueDate: SAMPLE_PLAN.dueDate ?? '',
      targetSpecs: SAMPLE_PLAN.targetSpecs ?? [],
      materials: SAMPLE_PLAN.materials ?? [],
      degraded: [],
      origin: 'sample',
      upstream: 'sample',
      note: SAMPLE_PLAN.note,
    });
    setError('');
  };

  const applyIdea = (idea: Idea) => {
    setSelectedIdea(idea.id);
    setForm({
      topicId: `idea:${idea.id}`,
      name: idea.title,
      title: idea.title,
      summary: idea.note,
      audience: '',
      angle: '',
      dueDate: idea.scheduled || '',
      targetSpecs: [],
      materials: idea.source_url ? [{ label: '原选题链接', source: idea.source || '选题库', url: idea.source_url }] : [],
      degraded: [
        '选题库没有「目标读者 / 切入角度」，接收后为空，可手填。',
        '选题库没有「计划平台与形式」，默认不预选，接收后手动勾选。',
        '选题库没有参考材料出处结构，只带入链接与来源字段。',
      ],
      origin: 'idea',
      upstream: 'ideas',
      note: `选题库状态：${idea.status}`,
    });
    setError('');
  };

  const submit = () => {
    if (!form.name.trim()) {
      setError('先给项目起一个名字');
      return;
    }
    if (!form.summary.trim()) {
      setError('策划摘要不能为空；至少写一句这条选题要讲什么');
      return;
    }
    if (!form.targetSpecs.length) {
      setError('至少选择一个计划平台与形式；之后也能在项目里增减');
      return;
    }
    onReceive({
      topicId: form.topicId.trim() || null,
      name: form.name.trim(),
      title: form.title.trim() || form.name.trim(),
      summary: form.summary.trim(),
      audience: form.audience.trim(),
      angle: form.angle.trim(),
      materials: form.materials.filter((item) => item.label.trim()),
      targetSpecs: form.targetSpecs,
      dueDate: form.dueDate,
      origin: form.origin,
      upstream: form.upstream,
      degraded: form.degraded,
      note: form.note,
    });
    onClose();
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="接收策划摘要"
      description="接收一条策划，建立项目。同一个来源 ID 重复接收会回到原项目，不覆盖已有编辑。"
      width={600}
      footer={(
        <div className={styles.drawerFooter}>
          <Button variant="ghost" onClick={useSample}>填入示例策划</Button>
          <span className={styles.spacer} />
          <Button variant="secondary" onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={submit}>接收并建立项目</Button>
        </div>
      )}
    >
      <div className={styles.pickerTabs} role="tablist" aria-label="策划来源">
        <button type="button" role="tab" aria-selected={tab === 'manual'}
          className={tab === 'manual' ? styles.pickerTabActive : styles.pickerTab} onClick={() => setTab('manual')}>手工 / 示例</button>
        <button type="button" role="tab" aria-selected={tab === 'ideas'}
          className={tab === 'ideas' ? styles.pickerTabActive : styles.pickerTab} onClick={() => setTab('ideas')}>从选题库</button>
      </div>

      {tab === 'manual' ? (
        <div className={styles.formStack}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>项目名 *</span>
            <input className={styles.input} value={form.name} aria-label="项目名"
              placeholder="例如：看房时怎么判断房间吵不吵"
              onChange={(event) => patch({ name: event.target.value })} />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>策划摘要 *</span>
            <textarea className={styles.textarea} rows={4} value={form.summary} aria-label="策划摘要"
              placeholder="这条选题讲什么、为什么现在做、参考了什么"
              onChange={(event) => patch({ summary: event.target.value })} />
          </label>
          <div className={styles.formGrid}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>目标读者</span>
              <input className={styles.input} value={form.audience} aria-label="目标读者"
                onChange={(event) => patch({ audience: event.target.value })} />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>切入角度</span>
              <input className={styles.input} value={form.angle} aria-label="切入角度"
                onChange={(event) => patch({ angle: event.target.value })} />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>目标日期</span>
              <input className={styles.input} type="date" value={form.dueDate} aria-label="目标日期"
                onChange={(event) => patch({ dueDate: event.target.value })} />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>稳定来源 ID（可选）</span>
              <input className={styles.input} value={form.topicId} aria-label="来源 ID"
                placeholder="用于重复接收去重"
                onChange={(event) => patch({ topicId: event.target.value })} />
            </label>
          </div>

          <div className={styles.materialsEditor}>
            <div className={styles.fieldCardHead}>
              <span className={styles.fieldLabel}>参考材料与出处</span>
              <Button size="sm" variant="ghost" onClick={() => patch({ materials: [...form.materials, { label: '', source: '' }] })}>＋ 添加</Button>
            </div>
            {form.materials.length === 0 && <p className={styles.muted}>没有材料也可以；来源不明的链接不要填。</p>}
            {form.materials.map((material, index) => (
              <div key={index} className={styles.materialRow}>
                <input className={styles.input} value={material.label} aria-label={`材料 ${index + 1} 名称`}
                  placeholder="材料名" onChange={(event) => patch({
                    materials: form.materials.map((item, itemIndex) => (itemIndex === index ? { ...item, label: event.target.value } : item)),
                  })} />
                <input className={styles.input} value={material.source} aria-label={`材料 ${index + 1} 出处`}
                  placeholder="出处 / 说明" onChange={(event) => patch({
                    materials: form.materials.map((item, itemIndex) => (itemIndex === index ? { ...item, source: event.target.value } : item)),
                  })} />
                <input className={styles.input} value={material.url ?? ''} aria-label={`材料 ${index + 1} 链接`}
                  placeholder="链接（可选）" onChange={(event) => patch({
                    materials: form.materials.map((item, itemIndex) => (itemIndex === index ? { ...item, url: event.target.value } : item)),
                  })} />
                <Button size="sm" variant="ghost" aria-label={`删除材料 ${index + 1}`}
                  onClick={() => patch({ materials: form.materials.filter((_, itemIndex) => itemIndex !== index) })}>删除</Button>
              </div>
            ))}
          </div>

          <div className={styles.specPicker}>
            <span className={styles.fieldLabel}>计划平台与形式 *（可多选）</span>
            <div className={styles.specGrid}>
              {Object.values(SPEC_BY_ID).map((spec) => (
                <label key={spec.id} className={form.targetSpecs.includes(spec.id) ? styles.specChipActive : styles.specChip}>
                  <input type="checkbox" checked={form.targetSpecs.includes(spec.id)} onChange={() => toggleSpec(spec.id)} />
                  <span>{formatSpecLabel(spec.id)}</span>
                </label>
              ))}
            </div>
            <p className={styles.muted}>计划版本会以「计划中」出现在项目里，开始制作时才从母稿复制。</p>
          </div>
        </div>
      ) : (
        <div className={styles.ideasPane}>
          <p className={styles.muted}>只读取选题库的标题、备注、来源和日期；不会修改选题状态。选题库缺少的字段会在下方列出。</p>
          <div className={styles.toolbarInline}>
            <input className={styles.input} value={ideaQuery} placeholder="搜索选题标题或备注" aria-label="搜索选题"
              onChange={(event) => setIdeaQuery(event.target.value)} />
            <Button size="sm" variant="ghost" icon={<IconRefresh size={13} />} onClick={loadIdeas}>刷新</Button>
          </div>
          {ideas.loading && <p className={styles.muted} role="status">正在读取选题库…</p>}
          {ideas.error && (
            <div className={styles.inlineError} role="alert"><IconAlert size={14} /> {ideas.error}
              <Button size="sm" variant="ghost" onClick={loadIdeas}>重试</Button>
            </div>
          )}
          {!ideas.loading && !ideas.error && filteredIdeas.length === 0 && (
            <p className={styles.muted}>选题库里没有可接收的条目。可以切回「手工 / 示例」。</p>
          )}
          <ul className={styles.ideaList}>
            {filteredIdeas.map((idea) => (
              <li key={idea.id}>
                <button type="button" className={selectedIdea === idea.id ? styles.ideaRowActive : styles.ideaRow}
                  onClick={() => applyIdea(idea)}>
                  <b>{idea.title}</b>
                  <span>{idea.note || '（无备注）'}</span>
                  <small>{idea.source || '来源未标注'} · {idea.scheduled || '未排期'} · {idea.status}</small>
                </button>
              </li>
            ))}
          </ul>
          {selectedIdea && (
            <div className={styles.degradedBox}>
              <span className={styles.fieldLabel}>已选中；这些字段需要你补</span>
              <ul>{form.degraded.map((item) => <li key={item}>{item}</li>)}</ul>
              <p className={styles.muted}>目标平台请在「手工 / 示例」页勾选，或接收后在项目里增加版本。</p>
              <Button size="sm" variant="secondary" onClick={() => setTab('manual')}>去勾选平台与形式</Button>
            </div>
          )}
        </div>
      )}

      {error && <p className={styles.inlineError} role="alert"><IconAlert size={14} /> {error}</p>}

      <details className={styles.degraded}>
        <summary>真实系统当前不能提供的字段与降级方式</summary>
        <ul>{UPSTREAM_GAPS.map((gap) => <li key={gap.field}><b>{gap.field}</b>：{gap.fallback}</li>)}</ul>
      </details>
    </Drawer>
  );
}
