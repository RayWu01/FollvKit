import { useEffect, useRef, useState } from 'react';
import Modal from './ui/Modal';
import Button from './ui/Button';
import {
  PLANNING_PLATFORMS,
  createPlanningAccount,
  createPlanningProject,
  movePlanningAccount,
  previewPlanningMove,
} from '../lib/planning';
import type {
  MovePreview, PlanningAccount, PlanningOverview, PlanningProject,
} from '../lib/planning';
import { IconAlert } from './icons';
import styles from './PlanningDialogs.module.css';

const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');

const newKey = () =>
  (globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(16).slice(2)}`);

const errText = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

interface AddAccountProps {
  open: boolean;
  overview: PlanningOverview | null;
  onClose: () => void;
  onCreated: (account: PlanningAccount, project: PlanningProject | null) => void;
}

/** 添加经营账号：默认独立运营；「一起运营」才需要选项目。 */
export function AddAccountDialog({ open, overview, onClose, onCreated }: AddAccountProps) {
  const [platform, setPlatform] = useState(PLANNING_PLATFORMS[0]);
  const [displayName, setDisplayName] = useState('');
  const [mode, setMode] = useState<'independent' | 'undecided' | 'shared'>('independent');
  const [projectId, setProjectId] = useState('');
  const [style, setStyle] = useState('');
  const [audience, setAudience] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(newKey());

  useEffect(() => {
    if (!open) return;
    setPlatform(PLANNING_PLATFORMS[0]);
    setDisplayName('');
    setMode('independent');
    setProjectId(overview?.projects[0]?.id ?? '');
    setStyle('');
    setAudience('');
    setError('');
    setBusy(false);
    keyRef.current = newKey();
  }, [open, overview]);

  const submit = async () => {
    if (busy) return;   // 双击保护：按钮禁用 + 幂等键 + 服务端去重
    if (!displayName.trim()) { setError('请填写这个账号的昵称'); return; }
    if (mode === 'shared' && !projectId) { setError('请选择要加入的项目'); return; }
    setBusy(true);
    setError('');
    try {
      const result = await createPlanningAccount({
        platform,
        display_name: displayName.trim(),
        mode,
        project_id: mode === 'shared' ? projectId : null,
        style: style.trim(),
        audience: audience.trim(),
        idempotency_key: keyRef.current,
      });
      onCreated(result.account, result.project);
    } catch (e) {
      setError(errText(e, '添加账号失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="添加经营账号"
      description="规划账号只记录「谁在经营哪个方向」，不会登录或修改平台账号状态。"
      footer={(
        <div className={cx('dialog-foot')}>
          <Button variant="secondary" size="sm" onClick={onClose}>取消</Button>
          <Button variant="primary" size="sm" onClick={submit} disabled={busy}>
            {busy ? '添加中…' : '添加账号'}
          </Button>
        </div>
      )}
    >
      <div className={cx('field-row')}>
        <div className={cx('field-col')}>
          <label className={cx('field-label')} htmlFor="plan-platform">平台</label>
          <select id="plan-platform" className={cx('field')} value={platform}
            onChange={(e) => setPlatform(e.target.value)}>
            {PLANNING_PLATFORMS.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        <div className={cx('field-col')}>
          <label className={cx('field-label')} htmlFor="plan-name">账号昵称 *</label>
          <input id="plan-name" className={cx('field')} value={displayName}
            placeholder="这个账号叫什么" onChange={(e) => setDisplayName(e.target.value)} />
        </div>
      </div>

      <fieldset className={cx('mode-group')}>
        <legend className={cx('field-label')}>怎么经营</legend>
        {[
          { key: 'independent', label: '独立运营', hint: '新建一个同名独立项目，只属于这个账号' },
          { key: 'undecided', label: '暂时没想好', hint: '先按独立运营，之后可以在「管理归属」里调整' },
          { key: 'shared', label: '一起运营', hint: '加入已有项目，只自动参与「项目全部账号」的栏目' },
        ].map((option) => (
          <label key={option.key} className={cx('mode-option', mode === option.key && 'isActive')}>
            <input type="radio" name="plan-mode" value={option.key}
              checked={mode === option.key} onChange={() => setMode(option.key as typeof mode)} />
            <span>
              <strong>{option.label}</strong>
              <small>{option.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>

      {mode === 'shared' && (
        <>
          <label className={cx('field-label')} htmlFor="plan-project">加入哪个项目 *</label>
          <select id="plan-project" className={cx('field')} value={projectId}
            onChange={(e) => setProjectId(e.target.value)}>
            <option value="">选择项目</option>
            {overview?.projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}（{p.series_count} 个栏目）</option>
            ))}
          </select>
          <p className={cx('dialog-hint')}>
            加入后只自动看到项目里范围是「项目全部账号」的栏目；部分栏目需要单独指定。
          </p>
        </>
      )}

      <details className={cx('dialog-more')}>
        <summary>补充账号风格与受众（可选）</summary>
        <label className={cx('field-label')} htmlFor="plan-style">表达风格</label>
        <textarea id="plan-style" className={cx('field')} value={style}
          onChange={(e) => setStyle(e.target.value)} placeholder="如：口语化、先给结论" />
        <label className={cx('field-label')} htmlFor="plan-audience">受众覆盖</label>
        <textarea id="plan-audience" className={cx('field')} value={audience}
          onChange={(e) => setAudience(e.target.value)} placeholder="如：刚入行的独立开发者" />
      </details>

      {error && <p className={cx('notice-error')} role="alert">{error}</p>}
    </Modal>
  );
}

interface CreateProjectProps {
  open: boolean;
  onClose: () => void;
  onCreated: (project: PlanningProject) => void;
}

/** 新建内容项目：零账号也能建，便于先试方向。 */
export function CreateProjectDialog({ open, onClose, onCreated }: CreateProjectProps) {
  const [name, setName] = useState('');
  const [positioning, setPositioning] = useState('');
  const [audience, setAudience] = useState('');
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setName(''); setPositioning(''); setAudience(''); setGoal('');
    setBusy(false); setError('');
  }, [open]);

  const submit = async () => {
    if (busy) return;
    if (!name.trim()) { setError('请填写项目名称'); return; }
    setBusy(true);
    setError('');
    try {
      onCreated(await createPlanningProject({
        name: name.trim(), positioning: positioning.trim(),
        audience: audience.trim(), goal: goal.trim(),
      }));
    } catch (e) {
      setError(errText(e, '新建项目失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新建内容项目"
      description="项目是一个独立经营方向。没有账号也可以先建项目、建栏目、存题。"
      footer={(
        <div className={cx('dialog-foot')}>
          <Button variant="secondary" size="sm" onClick={onClose}>取消</Button>
          <Button variant="primary" size="sm" onClick={submit} disabled={busy}>
            {busy ? '创建中…' : '创建项目'}
          </Button>
        </div>
      )}
    >
      <label className={cx('field-label')} htmlFor="project-name">项目名称 *</label>
      <input id="project-name" className={cx('field')} value={name} autoFocus
        placeholder="如：A 科技" onChange={(e) => setName(e.target.value)} />
      <label className={cx('field-label')} htmlFor="project-positioning">一句话定位</label>
      <textarea id="project-positioning" className={cx('field')} value={positioning}
        placeholder="这个方向讲什么、给谁看" onChange={(e) => setPositioning(e.target.value)} />
      <label className={cx('field-label')} htmlFor="project-audience">目标受众</label>
      <input id="project-audience" className={cx('field')} value={audience}
        onChange={(e) => setAudience(e.target.value)} />
      <label className={cx('field-label')} htmlFor="project-goal">目标</label>
      <input id="project-goal" className={cx('field')} value={goal}
        placeholder="如：三个月做到 1 万粉" onChange={(e) => setGoal(e.target.value)} />
      {error && <p className={cx('notice-error')} role="alert">{error}</p>}
    </Modal>
  );
}

interface MoveAccountProps {
  open: boolean;
  account: PlanningAccount | null;
  overview: PlanningOverview | null;
  onClose: () => void;
  onMoved: () => void;
}

/** 管理归属：先预演来源/目标/受影响栏目与题，确认时带版本，失败整体回滚。 */
export function MoveAccountDialog({ open, account, overview, onClose, onMoved }: MoveAccountProps) {
  const [preview, setPreview] = useState<MovePreview | null>(null);
  const [target, setTarget] = useState<'new' | 'existing'>('new');
  const [projectId, setProjectId] = useState('');
  const [newName, setNewName] = useState('');
  const [resolve, setResolve] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const keyRef = useRef(newKey());

  useEffect(() => {
    if (!open || !account) return;
    setPreview(null);
    setTarget('new');
    setProjectId('');
    setNewName(`${account.display_name} 的独立方向`);
    setResolve('');
    setError('');
    setBusy(false);
    setLoading(true);
    keyRef.current = newKey();
    let alive = true;
    previewPlanningMove(account.id)
      .then((data) => { if (alive) setPreview(data); })
      .catch((e) => { if (alive) setError(errText(e, '读取账号归属失败')); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, account]);

  const candidates = (overview?.projects ?? []).filter((p) => p.id !== account?.project_id);

  const submit = async () => {
    if (!account || !preview || busy) return;
    if (target === 'existing' && !projectId) { setError('请选择目标项目'); return; }
    setBusy(true);
    setError('');
    try {
      await movePlanningAccount(account.id, {
        target,
        project_id: target === 'existing' ? projectId : null,
        new_project_name: target === 'new' ? newName.trim() : '',
        expected_account_revision: preview.account_revision,
        expected_planning_revision: preview.planning_revision,
        resolve,
        idempotency_key: keyRef.current,
      });
      onMoved();
    } catch (e) {
      setError(errText(e, '移动失败，请刷新后重试'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="管理账号归属"
      description="只调整规划关系，不合并登录身份、不删除项目、不改动已有选题与历史排期。"
      footer={(
        <div className={cx('dialog-foot')}>
          <Button variant="secondary" size="sm" onClick={onClose}>取消</Button>
          <Button variant="primary" size="sm" onClick={submit}
            disabled={busy || loading || !preview || (preview.requires_resolution && !resolve)}>
            {busy ? '移动中…' : '确认移动'}
          </Button>
        </div>
      )}
    >
      {loading && <p className={cx('dialog-hint')}>正在预演影响范围…</p>}
      {preview && (
        <>
          <div className={cx('move-summary')}>
            <p><span>当前账号</span><strong>{preview.account.platform} · {preview.account.display_name}</strong></p>
            <p><span>当前项目</span><strong>{preview.source_project?.name || '待整理'}</strong></p>
            <p><span>涉及的题</span><strong>{preview.ideas_in_source} 条</strong></p>
          </div>

          {preview.source_series.length > 0 && (
            <div className={cx('move-block')}>
              <p className={cx('move-block-title')}>会失去这些栏目的可见性</p>
              <p className={cx('move-block-body')}>
                {preview.source_series.map((s) => s.name).join('、')}
              </p>
              <p className={cx('dialog-hint')}>原项目的栏目、题和历史都会保留；重新加入时只继承「项目全部账号」的栏目。</p>
            </div>
          )}

          {preview.requires_resolution && (
            <div className={cx('move-block', 'isWarning')} role="alert">
              <p className={cx('move-block-title')}>
                <IconAlert size={14} /> 这些部分栏目只剩这一个账号
              </p>
              <p className={cx('move-block-body')}>
                {preview.series_without_members.map((s) => s.name).join('、')}
              </p>
              <label className={cx('resolve-option')}>
                <input type="radio" name="resolve" checked={resolve === 'make_all'}
                  onChange={() => setResolve('make_all')} />
                改成「项目全部账号」，允许继续移动
              </label>
              <p className={cx('dialog-hint')}>或者先取消，去栏目设置里指定其他账号。</p>
            </div>
          )}

          <fieldset className={cx('mode-group')}>
            <legend className={cx('field-label')}>移动到</legend>
            <label className={cx('mode-option', target === 'new' && 'isActive')}>
              <input type="radio" name="move-target" checked={target === 'new'}
                onChange={() => setTarget('new')} />
              <span><strong>拆出为独立项目</strong><small>新项目不继承原项目的栏目与题</small></span>
            </label>
            <label className={cx('mode-option', target === 'existing' && 'isActive')}>
              <input type="radio" name="move-target" checked={target === 'existing'}
                onChange={() => setTarget('existing')} />
              <span><strong>加入已有项目</strong><small>只自动参与目标项目「全部账号」的栏目</small></span>
            </label>
          </fieldset>

          {target === 'new' ? (
            <>
              <label className={cx('field-label')} htmlFor="move-new-name">新项目名称</label>
              <input id="move-new-name" className={cx('field')} value={newName}
                onChange={(e) => setNewName(e.target.value)} />
            </>
          ) : (
            <>
              <label className={cx('field-label')} htmlFor="move-project">目标项目</label>
              <select id="move-project" className={cx('field')} value={projectId}
                onChange={(e) => setProjectId(e.target.value)}>
                <option value="">选择项目</option>
                {candidates.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </>
          )}
        </>
      )}
      {error && <p className={cx('notice-error')} role="alert">{error}</p>}
    </Modal>
  );
}
