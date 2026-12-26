import { useEffect, useMemo, useState } from 'react';
import Drawer from './ui/Drawer';
import {
  archiveStudioPlan, duplicateStudioPlan, getStudioPlan, listStudioPlans, saveStudioPlan,
  updateStudioPlan,
} from '../lib/breakdownStudioApi';
import type { StudioPlan, StudioPlansResponse } from '../lib/breakdownStudioApi';
import {
  DIMENSION_LABELS, DIMENSION_ORDER, DIMENSION_REQUIREMENTS, FORM_LABELS, cx,
  dimensionLabel, fmtTime,
} from './breakdownStudioShared';
import {
  IconArchive, IconCheck, IconCopy, IconPlus, IconSave, IconTrash,
} from './icons';

interface PlansProps {
  showToast: (text: string, error?: boolean) => void;
}

interface Draft {
  name: string;
  description: string;
  form: string;
  dimensions: string[];
  prompt: string;
  topic_count: number;
  output: string;
  engine: string;
  isDefault: boolean;
}

const EMPTY: Draft = {
  name: '',
  description: '',
  form: 'any',
  dimensions: ['title', 'hook', 'structure', 'template', 'topics'],
  prompt: '',
  topic_count: 3,
  output: 'report',
  engine: 'local',
  isDefault: false,
};

function toDraft(plan: StudioPlan): Draft {
  return {
    name: plan.name,
    description: plan.description,
    form: plan.form || 'any',
    dimensions: [...plan.dimensions],
    prompt: plan.prompt,
    topic_count: plan.settings.topic_count ?? 3,
    output: plan.settings.output ?? 'report',
    engine: plan.settings.engine ?? 'local',
    isDefault: plan.isDefault,
  };
}

export default function BreakdownStudioPlans({ showToast }: PlansProps) {
  const [data, setData] = useState<StudioPlansResponse | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState('');
  const [loading, setLoading] = useState(true);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<{ version: number; note: string; createdAt: number; snapshot: Record<string, unknown> }[]>([]);
  const [versionBusy, setVersionBusy] = useState(false);

  const load = async (keepId?: string) => {
    setLoading(true);
    try {
      const res = await listStudioPlans();
      setData(res);
      const target = keepId || selectedId || res.defaultId || res.items[0]?.id || '';
      const plan = res.items.find((item) => item.id === target);
      if (plan) {
        setSelectedId(plan.id);
        setDraft(toDraft(plan));
        setDirty(false);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '方案加载失败', true);
    } finally {
      setLoading(false);
    }
  };

  // 首屏只加载一次；load 内部会按当前选中项回填草稿，不需要把它放进依赖。
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, []);

  const selected = useMemo(
    () => data?.items.find((item) => item.id === selectedId) || null,
    [data, selectedId]);
  const systemOnly = selected?.kind === 'system';

  const pick = (plan: StudioPlan) => {
    if (dirty && !window.confirm('当前修改还没保存，切换方案会丢掉。继续？')) return;
    setSelectedId(plan.id);
    setDraft(toDraft(plan));
    setDirty(false);
  };

  const startNew = () => {
    if (dirty && !window.confirm('当前修改还没保存，新建会丢掉。继续？')) return;
    setSelectedId('new');
    setDraft({ ...EMPTY });
    setDirty(true);
  };

  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setDirty(true);
  };

  const toggleDimension = (id: string) => {
    const current = draft.dimensions;
    if (current.includes(id)) {
      if (current.length <= 1) { showToast('至少保留一个维度', true); return; }
      update('dimensions', current.filter((x) => x !== id));
    } else {
      // 按注册表顺序插入；用户之后可上下移动
      const next = [...current, id].sort((a, b) => DIMENSION_ORDER.indexOf(a) - DIMENSION_ORDER.indexOf(b));
      update('dimensions', next);
    }
  };

  const moveDimension = (id: string, direction: -1 | 1) => {
    const current = [...draft.dimensions];
    const index = current.indexOf(id);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return;
    [current[index], current[nextIndex]] = [current[nextIndex], current[index]];
    update('dimensions', current);
  };

  const save = async () => {
    if (!draft.name.trim()) { showToast('方案名称不能为空', true); return; }
    if (draft.dimensions.length === 0) { showToast('至少选择一个维度', true); return; }
    setSaving('save');
    try {
      let saved: StudioPlan;
      if (selectedId && selectedId !== 'new') {
        saved = await updateStudioPlan(selectedId, {
          ...draft,
          settings: { topic_count: draft.topic_count, output: draft.output, engine: draft.engine },
          revision: selected?.revision,
          isDefault: draft.isDefault,
        });
      } else {
        saved = await saveStudioPlan({
          ...draft,
          settings: { topic_count: draft.topic_count, output: draft.output, engine: draft.engine },
          isDefault: draft.isDefault,
        });
      }
      showToast('方案已保存');
      setSelectedId(saved.id);
      setDirty(false);
      await load(saved.id);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存失败', true);
    } finally {
      setSaving('');
    }
  };

  const duplicate = async () => {
    if (!selectedId || selectedId === 'new') return;
    setSaving('duplicate');
    try {
      const copy = await duplicateStudioPlan(selectedId);
      showToast(`已复制为「${copy.name}」`);
      await load(copy.id);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '复制失败', true);
    } finally {
      setSaving('');
    }
  };

  const archive = async (plan: StudioPlan) => {
    if (plan.kind === 'system') { showToast('系统预设不能归档', true); return; }
    if (!window.confirm(`归档「${plan.name}」？已生成的报告仍能查看当次配置。`)) return;
    setSaving('archive');
    try {
      await archiveStudioPlan(plan.id, !plan.archived);
      showToast(plan.archived ? '已恢复' : '已归档');
      await load(plan.id);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '操作失败', true);
    } finally {
      setSaving('');
    }
  };

  const setDefault = async () => {
    if (!selected || systemOnly) { showToast('请先保存为个人方案，再设为默认', true); return; }
    setSaving('default');
    try {
      await updateStudioPlan(selected.id, {
        name: selected.name,
        description: selected.description,
        form: selected.form,
        dimensions: selected.dimensions,
        prompt: selected.prompt,
        settings: selected.settings,
        isDefault: true,
        revision: selected.revision,
      });
      showToast('已设为默认方案');
      await load(selected.id);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '设置失败', true);
    } finally {
      setSaving('');
    }
  };

  const openVersions = async () => {
    if (!selectedId || selectedId === 'new') return;
    setVersionBusy(true);
    setVersionsOpen(true);
    try {
      const res = await getStudioPlan(selectedId);
      setVersions(res.versions);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '版本加载失败', true);
    } finally {
      setVersionBusy(false);
    }
  };

  const loadVersion = (snapshot: Record<string, unknown>) => {
    setDraft({
      ...draft,
      name: String(snapshot.name || draft.name),
      description: String(snapshot.description || ''),
      form: String(snapshot.form || 'any'),
      dimensions: Array.isArray(snapshot.dimensions) ? snapshot.dimensions as string[] : draft.dimensions,
      prompt: String(snapshot.prompt || ''),
      topic_count: Number((snapshot.settings as Record<string, unknown> | undefined)?.topic_count || 3),
      output: String((snapshot.settings as Record<string, unknown> | undefined)?.output || 'report'),
      engine: String((snapshot.settings as Record<string, unknown> | undefined)?.engine || 'local'),
    });
    setDirty(true);
    setVersionsOpen(false);
    showToast('已载入历史版本，保存后会生成新版本');
  };

  return (
    <div className={cx('plansGrid')}>
      <aside className={cx('planSide')}>
        <div className={cx('cardHead')}>
          <h2 className={cx('cardTitle')}>方案</h2>
          <button className={cx('btn btn-sm btn-ghost')} onClick={startNew}><IconPlus size={12} /> 新建</button>
        </div>
        {loading && <div className={cx('centerState small')}><div className={cx('spinner')} /> 加载…</div>}
        {data && (
          <>
            <span className={cx('planGroupLabel')}>系统预设</span>
            <ul className={cx('planList')}>
              {data.presets.map((plan) => (
                <li key={plan.id}>
                  <button className={cx('planItem', selectedId === plan.id && 'isActive')} onClick={() => pick(plan)}>
                    <span>{plan.name}</span>
                    <small>{plan.dimensions.length} 维{plan.isDefault ? ' · 默认' : ''}</small>
                  </button>
                </li>
              ))}
            </ul>
            <span className={cx('planGroupLabel')}>个人方案 · {data.personal.length}</span>
            {data.personal.length === 0 && <p className={cx('mutedText')}>还没有个人方案。系统预设可复制后编辑。</p>}
            <ul className={cx('planList')}>
              {data.personal.map((plan) => (
                <li key={plan.id}>
                  <button className={cx('planItem', selectedId === plan.id && 'isActive')} onClick={() => pick(plan)}>
                    <span>{plan.name}</span>
                    <small>v{plan.version} · {plan.dimensions.length} 维{plan.isDefault ? ' · 默认' : ''}</small>
                  </button>
                </li>
              ))}
            </ul>
            {data.archived.length > 0 && (
              <>
                <span className={cx('planGroupLabel')}>已归档 · {data.archived.length}</span>
                <ul className={cx('planList')}>
                  {data.archived.map((plan) => (
                    <li key={plan.id}>
                      <button className={cx('planItem', selectedId === plan.id && 'isActive')} onClick={() => pick(plan)}>
                        <span>{plan.name}</span>
                        <small>已归档</small>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </aside>

      <section className={cx('planMain')}>
        <div className={cx('studioCard')}>
          <div className={cx('cardHead')}>
            <div>
              <h2 className={cx('cardTitle')}>{selectedId === 'new' ? '新建个人方案' : selected?.name || '方案'}</h2>
              <p className={cx('cardHint')}>
                {selected?.kind === 'system'
                  ? '系统预设只读；复制为个人方案后可自由修改。'
                  : selected?.archived
                    ? '已归档；报告仍保留当次方案版本。'
                    : '个人方案可编辑、另存、设默认；每次保存都会留下版本。'}
              </p>
            </div>
            <div className={cx('headActions')}>
              {selected && selected.kind === 'system' && (
                <button className={cx('btn btn-sm')} onClick={() => void duplicate()} disabled={saving === 'duplicate'}>
                  <IconCopy size={12} /> 复制为个人方案
                </button>
              )}
              {selected && selected.kind === 'personal' && !selected.archived && (
                <button className={cx('btn btn-sm btn-ghost')} onClick={() => void setDefault()} disabled={saving === 'default' || selected.isDefault}>
                  <IconCheck size={12} /> {selected.isDefault ? '已默认' : '设为默认'}
                </button>
              )}
              {selected && selected.kind === 'personal' && (
                <button className={cx('btn btn-sm btn-ghost')} onClick={() => void archive(selected)} disabled={saving === 'archive'}>
                  <IconArchive size={12} /> {selected.archived ? '恢复' : '归档'}
                </button>
              )}
            </div>
          </div>

          {systemOnly && (
            <div className={cx('readonlyBanner')}>
              当前是系统预设，直接点击下方「复制为个人方案」再改；不会影响已有报告。
            </div>
          )}

          <div className={cx('planForm')}>
            <label className={cx('fieldLabel')}>方案名称</label>
            <input className={cx('field')} value={draft.name} disabled={systemOnly}
              onChange={(event) => update('name', event.target.value)} />
            <label className={cx('fieldLabel')}>一句话说明</label>
            <input className={cx('field')} value={draft.description} disabled={systemOnly}
              onChange={(event) => update('description', event.target.value)} />
            <div className={cx('settingsRow')}>
              <label>适用形式
                <select className={cx('field')} value={draft.form} disabled={systemOnly}
                  onChange={(event) => update('form', event.target.value)}>
                  {Object.entries(FORM_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
              <label>选题数量
                <input className={cx('field')} type="number" min={1} max={12} value={draft.topic_count}
                  disabled={systemOnly}
                  onChange={(event) => update('topic_count', Math.max(1, Math.min(12, Number(event.target.value) || 3)))} />
              </label>
              <label>输出
                <select className={cx('field')} value={draft.output} disabled={systemOnly}
                  onChange={(event) => update('output', event.target.value)}>
                  <option value="report">完整报告</option>
                  <option value="brief">简短结论</option>
                </select>
              </label>
              <label>引擎
                <select className={cx('field')} value={draft.engine} disabled={systemOnly}
                  onChange={(event) => update('engine', event.target.value)}>
                  <option value="local">本地规则</option>
                  <option value="agent">AI 分析（已配置 Agent）</option>
                </select>
              </label>
            </div>

            <label className={cx('fieldLabel')}>维度开关与顺序（{draft.dimensions.length} 项）</label>
            <div className={cx('dimEditor')}>
              {draft.dimensions.map((id, index) => (
                <div key={id} className={cx('dimEditorRow')}>
                  <span className={cx('dimDrag')}>{index + 1}</span>
                  <div>
                    <strong>{dimensionLabel(id)}</strong>
                    <p>最低材料：{DIMENSION_REQUIREMENTS[id] || '—'}</p>
                  </div>
                  <button className={cx('iconButton')} aria-label="上移" title="上移" disabled={systemOnly}
                    onClick={() => moveDimension(id, -1)}>↑</button>
                  <button className={cx('iconButton')} aria-label="下移" title="下移" disabled={systemOnly}
                    onClick={() => moveDimension(id, 1)}>↓</button>
                  <button className={cx('iconButton')} aria-label="移除" disabled={systemOnly}
                    onClick={() => toggleDimension(id)}><IconTrash size={12} /></button>
                </div>
              ))}
            </div>
            <details className={cx('details')}>
              <summary>添加维度</summary>
              <div className={cx('dimPicker')}>
                {DIMENSION_ORDER.filter((id) => !draft.dimensions.includes(id)).map((id) => (
                  <button key={id} className={cx('chip')} disabled={systemOnly}
                    onClick={() => toggleDimension(id)}
                    title={`最低材料：${DIMENSION_REQUIREMENTS[id]}`}>
                    <IconPlus size={11} /> {DIMENSION_LABELS[id]}
                  </button>
                ))}
              </div>
            </details>

            <label className={cx('fieldLabel')}>业务提示词（每个维度仍受材料与证据约束）</label>
            <textarea className={cx('field')} rows={5} value={draft.prompt} disabled={systemOnly}
              onChange={(event) => update('prompt', event.target.value)}
              placeholder="例如：重点回答新手卡在哪一步，以及哪些画面可以迁移到我的账号。" />
            <p className={cx('hintText')}>
              提示词只决定「关注什么」，不能要求模型补写原文、数据或评论；证据校验仍会把无依据的发现挡掉。
            </p>

            <div className={cx('planPreview')}>
              <span className={cx('sectionLabel')}>本次会执行</span>
              <p>{draft.dimensions.map((id) => dimensionLabel(id)).join(' → ')}</p>
              <p className={cx('mutedText')}>
                适用形式：{FORM_LABELS[draft.form] || draft.form} · 选题 {draft.topic_count} 条 ·
                引擎：{draft.engine === 'agent' ? 'AI 分析（需授权）' : '本地规则'}
              </p>
            </div>

            <div className={cx('headActions planActions')}>
              {!systemOnly && (
                <button className={cx('btn btn-primary')} onClick={() => void save()} disabled={saving === 'save'}>
                  <IconSave size={13} /> {saving === 'save' ? '保存中…' : selectedId === 'new' ? '创建方案' : '保存'}
                </button>
              )}
              {selectedId !== 'new' && selected && (
                <button className={cx('btn btn-sm btn-ghost')} onClick={() => void openVersions()}>版本历史</button>
              )}
            </div>
          </div>
        </div>
      </section>

      <Drawer open={versionsOpen} onClose={() => setVersionsOpen(false)} title="方案版本"
        description="历史报告引用的是当次版本；载入旧版本只会改当前草稿，保存后才生成新版本。"
        width={560}>
        {versionBusy && <div className={cx('centerState small')}><div className={cx('spinner')} /> 加载…</div>}
        <ul className={cx('versionList')}>
          {versions.map((version) => (
            <li key={version.version}>
              <div>
                <strong>v{version.version} · {version.note}</strong>
                <p>{fmtTime(version.createdAt)} · {String(version.snapshot.name || '')}</p>
              </div>
              <button className={cx('btn btn-sm')} onClick={() => loadVersion(version.snapshot)}>载入</button>
            </li>
          ))}
        </ul>
      </Drawer>
    </div>
  );
}
