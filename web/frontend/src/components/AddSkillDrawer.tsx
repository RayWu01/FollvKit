import { useEffect, useMemo, useRef, useState } from 'react';
import styles from './AddSkillDrawer.module.css';
/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留。 */
const cx = (...tokens: unknown[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => (styles as Record<string, string>)[t] ?? t).join(' ');
import {
  ApiError,
  analyzeSkill,
  cancelSkillAnalysis,
  createSkillDraft,
  installSkill,
} from '../lib/api';
import type {
  SkillAnalysisReport,
  SkillAnalysisResult,
  SkillInstallInfo,
  SkillInstallRecord,
} from '../lib/api';
import {
  SKILL_ADD_DRAWER_NOTE,
  SKILL_SOURCE_PLACEHOLDER,
  buildInstallPlan,
  candidateView,
  fitLabel,
  fitPersonaNote,
  fitReportPersona,
  fitTone,
  formatBytes,
  formatOverlap,
  layerLabel,
  originLabel,
  originTone,
  recommendationTone,
  riskLabel,
  riskSummaryItems,
  riskTone,
  shortSha,
  validateSkillNameSlug,
} from '../lib/skillImport';
import type { InstallOptionsPayload } from '../lib/skillImport';
import Drawer from './ui/Drawer';
import Badge from './ui/Badge';
import Button from './ui/Button';
import { IconCheck } from './icons';

interface AddSkillDrawerProps {
  open: boolean;
  persona: string;
  onClose: () => void;
  /** 安装/草稿/取消成功后通知父页面刷新总览与技能网格。 */
  onChanged: () => void;
}

type SavedState =
  | {
      kind: 'install';
      name: string;
      source: string;
      backup?: string;
      record?: SkillInstallRecord;
    }
  | {
      kind: 'draft';
      name: string;
    };

type InstallOverrides = Partial<Pick<
  SkillInstallInfo,
  'force_required' | 'same_name_exists' | 'replace_required' | 'builtin_conflict'
>>;

const EMPTY_OVERRIDES: InstallOverrides = {};

export default function AddSkillDrawer({ open, persona, onClose, onChanged }: AddSkillDrawerProps) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<SkillAnalysisResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingHint, setLoadingHint] = useState('正在分析…（仅读取与静态扫描，不执行任何脚本）');
  const [error, setError] = useState('');
  const [installError, setInstallError] = useState('');
  const [installing, setInstalling] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [analysisExpired, setAnalysisExpired] = useState(false);
  const [installOverrides, setInstallOverrides] = useState<InstallOverrides>(EMPTY_OVERRIDES);
  const [renameInput, setRenameInput] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftName, setDraftName] = useState('');
  const [draftSaving, setDraftSaving] = useState(false);
  const [draftError, setDraftError] = useState('');
  const [saved, setSaved] = useState<SavedState | null>(null);

  const analysisIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const id = analysisIdRef.current;
      analysisIdRef.current = null;
      if (id) void cancelSkillAnalysis(id).catch(() => {});
    };
  }, []);

  const discardPending = () => {
    const id = analysisIdRef.current;
    analysisIdRef.current = null;
    if (id) void cancelSkillAnalysis(id).catch(() => {});
  };

  const resetTransient = () => {
    setError('');
    setInstallError('');
    setAnalysisExpired(false);
    setInstallOverrides(EMPTY_OVERRIDES);
    setDraftError('');
    setRenameInput('');
  };

  const handleClose = () => {
    discardPending();
    resetTransient();
    setResult(null);
    setSaved(null);
    setQuery('');
    setDraftDesc('');
    setDraftName('');
    onClose();
  };

  const resetToInput = () => {
    discardPending();
    resetTransient();
    setResult(null);
    setSaved(null);
    setQuery('');
    setDraftDesc('');
    setDraftName('');
  };

  const runAnalyze = async (
    rawQuery: string,
    opts: { sourceType?: 'auto' | 'url' | 'path' | 'keywords'; confirmFetch?: boolean } = {},
  ) => {
    const q = rawQuery.trim();
    if (!q) {
      setError('请输入技能来源：GitHub 仓库 URL、本地目录/压缩包路径，或技能名/关键词');
      return;
    }
    discardPending();
    setLoading(true);
    setLoadingHint(opts.confirmFetch
      ? '正在拉取公开仓库并分析…（只下载，不会执行其中任何脚本或命令）'
      : '正在分析…（仅读取与静态扫描，不执行任何脚本）');
    setError('');
    setInstallError('');
    setAnalysisExpired(false);
    setInstallOverrides(EMPTY_OVERRIDES);
    setDraftError('');
    setSaved(null);
    setResult(null);
    setQuery(q);
    try {
      const res = await analyzeSkill(q, {
        sourceType: opts.sourceType,
        confirmFetch: opts.confirmFetch,
        persona: persona || undefined,
      });
      if (!mountedRef.current) {
        if (res.kind === 'analysis') void cancelSkillAnalysis(res.analysis_id).catch(() => {});
        return;
      }
      if (res.kind === 'analysis') {
        analysisIdRef.current = res.analysis_id;
        setRenameInput('');
      } else if (res.kind === 'not_found') {
        setDraftDesc(res.query || q);
        setDraftName('');
      }
      setResult(res);
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e.message : '分析失败，请重试');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  const handleCancelAnalysis = async () => {
    const id = analysisIdRef.current;
    analysisIdRef.current = null;
    setInstallError('');
    setAnalysisExpired(false);
    if (id) {
      setCancelling(true);
      try {
        await cancelSkillAnalysis(id);
      } catch (e) {
        if (mountedRef.current) setError(e instanceof Error ? e.message : '取消分析失败');
      } finally {
        if (mountedRef.current) setCancelling(false);
      }
    }
    if (!mountedRef.current) return;
    setResult(null);
    setRenameInput('');
    setInstallOverrides(EMPTY_OVERRIDES);
  };

  const handleInstall = async (options: InstallOptionsPayload) => {
    if (!result || result.kind !== 'analysis' || installing || cancelling) return;
    const report = result;
    setInstalling(true);
    setInstallError('');
    try {
      const res = await installSkill(report.analysis_id, options);
      analysisIdRef.current = null;
      if (!mountedRef.current) {
        onChanged();
        return;
      }
      const installed = res.skill;
      setSaved({
        kind: 'install',
        name: installed?.name || report.install.target_name || report.skill.name,
        source: installed?.source?.value || report.source.value,
        backup: installed?.backup || undefined,
        record: installed,
      });
      setResult(null);
      setRenameInput('');
      setInstallOverrides(EMPTY_OVERRIDES);
      onChanged();
    } catch (e) {
      if (!mountedRef.current) return;
      setInstallError(e instanceof Error ? e.message : '安装失败');
      if (e instanceof ApiError) {
        if (e.code === 'force_required') {
          setInstallOverrides((prev) => ({ ...prev, force_required: true }));
        } else if (e.code === 'same_name_exists') {
          setInstallOverrides((prev) => ({ ...prev, same_name_exists: true, replace_required: true }));
        } else if (e.code === 'builtin_conflict') {
          setInstallOverrides((prev) => ({ ...prev, builtin_conflict: true }));
        } else if (e.code === 'analysis_missing' || e.code === 'analysis_expired') {
          analysisIdRef.current = null;
          setAnalysisExpired(true);
        }
      }
    } finally {
      if (mountedRef.current) setInstalling(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!result || result.kind !== 'not_found' || draftSaving) return;
    const desc = draftDesc.trim();
    if (!desc) {
      setDraftError('请填写技能用途描述后再保存草稿');
      return;
    }
    const slug = validateSkillNameSlug(draftName);
    if (!slug.ok) {
      setDraftError(slug.error);
      return;
    }
    setDraftSaving(true);
    setDraftError('');
    try {
      const res = await createSkillDraft(desc, slug.value || undefined);
      if (!mountedRef.current) {
        onChanged();
        return;
      }
      setSaved({ kind: 'draft', name: res.skill?.name || '本地草稿' });
      setResult(null);
      onChanged();
    } catch (e) {
      if (mountedRef.current) setDraftError(e instanceof Error ? e.message : '保存草稿失败');
    } finally {
      if (mountedRef.current) setDraftSaving(false);
    }
  };

  const draftSlug = validateSkillNameSlug(draftName);

  const effectiveReportInfo = useMemo<SkillInstallInfo | null>(() => {
    if (!result || result.kind !== 'analysis') return null;
    return { ...result.install, ...installOverrides };
  }, [result, installOverrides]);

  const plan = useMemo(() => (
    effectiveReportInfo ? buildInstallPlan(effectiveReportInfo, renameInput) : null
  ), [effectiveReportInfo, renameInput]);

  const renderInput = () => (
    <form className={cx('input-step')} onSubmit={(e) => { e.preventDefault(); void runAnalyze(query); }}>
      <label className={cx('field-label')} htmlFor="skill-source-input">技能来源或关键词</label>
      <input
        id="skill-source-input"
        className={cx('text-input')}
        type="text"
        value={query}
        onChange={(e) => { setQuery(e.target.value); setError(''); }}
        placeholder={SKILL_SOURCE_PLACEHOLDER}
        autoComplete="off"
      />
      <p className={cx('muted')}>
        支持 GitHub 公开仓库 URL、本地目录或压缩包路径、技能名/关键词；本地路径与关键词只做只读分析。
      </p>
      <p className={cx('persona-note')}>{fitPersonaNote(persona)}</p>
      <div className={cx('actions')}>
        <Button variant="primary" type="submit" disabled={loading || !query.trim()}>
          {loading ? '分析中…' : '分析'}
        </Button>
        <Button variant="ghost" type="button" onClick={handleClose}>关闭</Button>
      </div>
    </form>
  );

  const renderNeedsFetch = (res: Extract<SkillAnalysisResult, { kind: 'needs_fetch_confirm' }>) => {
    const target = res.query || res.url || res.source?.value || query;
    return (
      <section className={cx('confirm-box')} aria-label="确认联网拉取">
        <div className={cx('panel-title')}>
          <Badge tone="draft">需要确认联网</Badge>
          <span>确认联网拉取</span>
        </div>
        <p className={cx('confirm-text')}>
          {res.message || '将联网拉取公开仓库，只下载不执行其中任何脚本或命令，需显式确认。'}
        </p>
        <p className={cx('muted')}>
          将联网拉取公开仓库内容，只下载不执行其中任何脚本/命令；确认前不会发起任何网络请求。
        </p>
        {res.source?.value && (
          <p className={cx('source-line')}>来源：<code>{res.source.value}</code></p>
        )}
        <div className={cx('actions')}>
          <Button
            variant="primary"
            disabled={loading}
            onClick={() => void runAnalyze(target, { confirmFetch: true })}
          >
            {loading ? '拉取中…' : '确认拉取'}
          </Button>
          <Button variant="secondary" disabled={loading} onClick={() => { setResult(null); setError(''); }}>
            取消
          </Button>
        </div>
      </section>
    );
  };

  const renderCandidates = (res: Extract<SkillAnalysisResult, { kind: 'candidates' }>) => (
    <section className={cx('result-panel')} aria-label="候选技能">
      <div className={cx('result-head')}>
        <Badge tone="neutral">候选技能</Badge>
        <p className={cx('confirm-text')}>{res.message}</p>
      </div>
      {res.network_note && <div className={cx('inline-note')}>{res.network_note}</div>}
      {res.candidates.length === 0 ? (
        <p className={cx('muted')}>没有可用候选，可换关键词或改为粘贴链接/本地路径。</p>
      ) : (
        <div className={cx('candidate-list')}>
          {res.candidates.map((candidate, index) => {
            const view = candidateView(candidate);
            return (
              <div key={`${candidate.name}-${index}`} className={cx('candidate-row')}>
                <div className={cx('candidate-head')}>
                  <strong className={cx('candidate-name')}>{candidate.name}</strong>
                  <Badge tone={view.originTone}>{view.originLabel}</Badge>
                  {candidate.installed && <Badge tone="success">已安装</Badge>}
                  <Badge tone="neutral">{view.layerLabel}</Badge>
                </div>
                {candidate.description && <p className={cx('candidate-desc')}>{candidate.description}</p>}
                {candidate.match_reason && (
                  <p className={cx('candidate-reason')}>匹配原因：{candidate.match_reason}</p>
                )}
                <div className={cx('candidate-foot')}>
                  <span className={cx('candidate-hint')}>{view.installHint}</span>
                  {view.canAnalyze && (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={loading}
                      onClick={() => void runAnalyze(view.analyzeQuery, { sourceType: view.analyzeSourceType })}
                    >
                      {view.analyzeLabel || '继续分析'}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className={cx('actions')}>
        <Button variant="secondary" disabled={loading} onClick={() => { setResult(null); setError(''); }}>
          换个关键词
        </Button>
        <Button variant="ghost" onClick={handleClose}>关闭</Button>
      </div>
      <p className={cx('muted')}>内置或已安装的候选无需重复安装；候选阶段不会安装或复制文件，需继续分析并确认安装。</p>
    </section>
  );

  const renderNotFound = (res: Extract<SkillAnalysisResult, { kind: 'not_found' }>) => (
    <section className={cx('result-panel')} aria-label="未找到原版技能">
      <div className={cx('result-head')}>
        <Badge tone="draft">未找到原版技能</Badge>
      </div>
      <p className={cx('confirm-text')}>
        未找到原版技能，可换关键词/粘贴来源，或按描述生成本地草稿。
      </p>
      {res.message && <p className={cx('muted')}>{res.message}</p>}
      {res.network_note && <div className={cx('inline-note')}>{res.network_note}</div>}
      <div className={cx('draft-box')}>
        <div className={cx('panel-title')}>按描述生成本地草稿</div>
        <p className={cx('muted')}>
          仅生成本地 SKILL.md 模板，不调用模型、不联网；草稿默认停用且不会自动执行。
        </p>
        <label className={cx('field-label')} htmlFor="skill-draft-desc">技能用途描述</label>
        <textarea
          id="skill-draft-desc"
          className={cx('textarea')}
          value={draftDesc}
          onChange={(e) => { setDraftDesc(e.target.value); setDraftError(''); }}
          placeholder="描述这个技能要解决什么问题、在什么场景使用…"
          rows={3}
        />
        <label className={cx('field-label')} htmlFor="skill-draft-name">草稿名称（可选）</label>
        <input
          id="skill-draft-name"
          className={cx('text-input')}
          value={draftName}
          onChange={(e) => { setDraftName(e.target.value); setDraftError(''); }}
          placeholder="例如 skill-my-workflow（字母/数字/点/下划线/短横线）"
        />
        {draftName.trim() && !draftSlug.ok && <div className={cx('inline-error')}>{draftSlug.error}</div>}
        {draftError && <div className={cx('notice-error')} role="alert">{draftError}</div>}
        <div className={cx('actions')}>
          <Button
            variant="primary"
            disabled={draftSaving || !draftDesc.trim() || !draftSlug.ok}
            onClick={() => void handleSaveDraft()}
          >
            {draftSaving ? '保存中…' : '保存本地草稿'}
          </Button>
          <Button variant="secondary" disabled={draftSaving} onClick={handleClose}>放弃</Button>
        </div>
        <p className={cx('muted')}>保存后标记：草稿·不会自动执行。</p>
      </div>
    </section>
  );

  const renderAnalysis = (report: SkillAnalysisReport) => {
    const activePlan = plan ?? buildInstallPlan(report.install, renameInput);
    const forceAction = activePlan.force;
    const replaceAction = activePlan.replace;
    const riskItems = riskSummaryItems(report.risks.summary);
    const licenseText = report.license.name || report.source.license || '未发现 LICENSE/未标注';
    const origin = report.skill.origin || 'imported';
    return (
      <section className={cx('report')} aria-label="分析报告">
        {/* 来源与许可 */}
        <div className={cx('report-section')}>
          <h3 className={cx('report-title')}>来源与许可</h3>
          <dl className={cx('meta-grid')}>
            <dt>名称</dt>
            <dd>{report.skill.name}</dd>
            <dt>来源</dt>
            <dd className={cx('meta-source')}>
              <Badge tone={originTone(origin)}>{originLabel(origin)}</Badge>
              <code>{report.source.value}</code>
            </dd>
            <dt>版本</dt>
            <dd>{report.source.version || '未标注'}</dd>
            <dt>许可</dt>
            <dd>{licenseText}</dd>
            <dt>文件</dt>
            <dd>{report.source.files} 个 · {formatBytes(report.source.sizeBytes)} · sha256 {shortSha(report.source.sha256)}</dd>
          </dl>
          {report.license.note && <p className={cx('muted')}>{report.license.note}</p>}
          {report.source.commit && (
            <p className={cx('muted')}>
              commit {shortSha(report.source.commit)}{report.source.ref ? ` · ref ${report.source.ref}` : ''}
            </p>
          )}
        </div>

        {/* 适配度 */}
        <div className={cx('report-section')}>
          <div className={cx('report-title-row')}>
            <h3 className={cx('report-title')}>适配度</h3>
            <Badge tone={fitTone(report.fit.level)}>适配度 {fitLabel(report.fit.level)}</Badge>
            <span className={cx('score')}>评分 {report.fit.score}</span>
          </div>
          <p className={cx('muted')}>{fitReportPersona(report.fit.persona)}</p>
          <p className={cx('verdict')}>{report.fit.verdict}</p>
          {report.fit.reasons.length > 0 && (
            <ul className={cx('plain-list')}>
              {report.fit.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
            </ul>
          )}
          {report.fit.scenes.length > 0 && (
            <p className={cx('muted')}>适用场景：{report.fit.scenes.join('、')}</p>
          )}
          {report.fit.level === 'low' && (
            <div className={cx('warn-box')}>
              适配度较低（low），仍可点击下方「仍要安装」强制安装。
            </div>
          )}
        </div>

        {/* 怎么用 */}
        <div className={cx('report-section')}>
          <h3 className={cx('report-title')}>怎么用</h3>
          {report.skill.description && <p className={cx('confirm-text')}>{report.skill.description}</p>}
          <pre className={cx('howto')}>{report.skill.how_to_use || 'SKILL.md 未提供「怎么用」说明'}</pre>
          {report.skill.bodyPreview && (
            <details className={cx('preview-details')}>
              <summary>查看正文预览（前 400 字）</summary>
              <pre className={cx('howto')}>{report.skill.bodyPreview}</pre>
            </details>
          )}
        </div>

        {/* 同类对比 */}
        <div className={cx('report-section')}>
          <div className={cx('report-title-row')}>
            <h3 className={cx('report-title')}>同类对比</h3>
            <Badge tone={recommendationTone(report.comparison.recommendation)}>
              {report.comparison.recommendation}
            </Badge>
          </div>
          {report.comparison.reasons.length > 0 && (
            <ul className={cx('plain-list')}>
              {report.comparison.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
            </ul>
          )}
          {report.comparison.similar.length === 0 ? (
            <p className={cx('muted')}>未发现相似技能</p>
          ) : (
            <ul className={cx('similar-list')}>
              {report.comparison.similar.map((item) => (
                <li key={`${item.name}-${item.kind}`} className={cx('similar-row')}>
                  <strong>{item.name}</strong>
                  <Badge tone={originTone(item.origin)}>{originLabel(item.origin)}</Badge>
                  <span className={cx('muted')}>{layerLabel(item.layer)}</span>
                  <span className={cx('muted')}>重合度 {formatOverlap(item.overlap)}</span>
                  <span className={cx('muted')}>{item.kind}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* 风险与安全扫描 */}
        <div className={cx('report-section')}>
          <div className={cx('report-title-row')}>
            <h3 className={cx('report-title')}>风险与安全扫描</h3>
            <Badge tone={riskTone(report.risks.level)}>风险 {riskLabel(report.risks.level)}</Badge>
          </div>
          <div className={cx('risk-summary')}>
            {riskItems.map((item) => (
              <div key={item.key} className={cx('risk-item')}>
                <span className={cx('risk-label')}>{item.label}</span>
                <Badge tone={item.tone}>{item.value}</Badge>
              </div>
            ))}
          </div>
          {report.risks.findings.length === 0 ? (
            <p className={cx('muted')}>未发现风险项</p>
          ) : (
            <ul className={cx('findings')}>
              {report.risks.findings.map((finding, index) => (
                <li key={index} className={cx('finding-row')}>
                  <Badge tone={riskTone(finding.level)}>{riskLabel(finding.level)}</Badge>
                  <span className={cx('finding-kind')}>{finding.kind}</span>
                  <code className={cx('finding-file')}>
                    {finding.file}{typeof finding.line === 'number' ? `:${finding.line}` : ''}
                  </code>
                  <span className={cx('finding-message')}>{finding.message}</span>
                </li>
              ))}
            </ul>
          )}
          <p className={cx('muted')}>{report.risks.note || '静态扫描，未执行任何脚本'}</p>
        </div>

        {/* 安装操作 */}
        <div className={cx('report-section', 'install-section')}>
          <h3 className={cx('report-title')}>安装</h3>
          {activePlan.hints.conflict && (
            <div className={cx('warn-box')}>{activePlan.hints.conflict}</div>
          )}
          {activePlan.requiresRename && (
            <div className={cx('field-block')}>
              <label className={cx('field-label')} htmlFor="skill-rename-input">
                新的技能名称（rename）
              </label>
              <input
                id="skill-rename-input"
                className={cx('text-input')}
                value={renameInput}
                onChange={(e) => { setRenameInput(e.target.value); setInstallError(''); }}
                placeholder="例如 my-imported-skill（字母/数字/点/下划线/短横线）"
              />
              {(activePlan.renameError || activePlan.hints.primary) && (
                <div className={cx('inline-error')}>
                  {activePlan.renameError || activePlan.hints.primary}
                </div>
              )}
            </div>
          )}
          {forceAction && <div className={cx('warn-box')}>{activePlan.hints.force}</div>}
          {replaceAction && <div className={cx('info-box')}>{activePlan.hints.replace}</div>}
          {installError && <div className={cx('notice-error')} role="alert">{installError}</div>}
          {analysisExpired && (
            <div className={cx('actions')}>
              <Button
                variant="secondary"
                disabled={loading}
                onClick={() => void runAnalyze(query || report.source.value)}
              >
                重新分析
              </Button>
            </div>
          )}
          <div className={cx('actions')}>
            <Button
              variant="primary"
              disabled={installing || cancelling || activePlan.primary.disabled}
              onClick={() => void handleInstall(activePlan.primary.options)}
            >
              {installing ? '安装中…' : (activePlan.primary.label || '确认安装')}
            </Button>
            {forceAction && (
              <Button
                variant="secondary"
                disabled={installing || cancelling || forceAction.disabled}
                onClick={() => void handleInstall(forceAction.options)}
              >
                {forceAction.label || '仍要安装'}
              </Button>
            )}
            {replaceAction && (
              <Button
                variant="secondary"
                disabled={installing || cancelling || replaceAction.disabled}
                onClick={() => void handleInstall(replaceAction.options)}
              >
                {replaceAction.label || '替换安装'}
              </Button>
            )}
            <Button
              variant="ghost"
              disabled={installing || cancelling}
              onClick={() => void handleCancelAnalysis()}
            >
              {cancelling ? '取消中…' : '取消'}
            </Button>
          </div>
          <p className={cx('muted')}>
            安装前不会执行技能中的任何脚本或命令；确认后仅复制到受管目录并写入 installed.json。
          </p>
        </div>
      </section>
    );
  };

  const renderSaved = (state: SavedState) => (
    <section className={cx('result-panel', 'success-panel')} aria-label="添加结果">
      <div className={cx('panel-title')}>
        <Badge tone="success"><IconCheck size={12} />已保存</Badge>
        <span>{state.kind === 'install' ? '安装成功' : '草稿已保存'}</span>
      </div>
      {state.kind === 'install' ? (
        <>
          <p className={cx('confirm-text')}>已安装「{state.name}」。</p>
          <p className={cx('muted')}>来源：{state.source || '—'}</p>
          <p className={cx('muted')}>位置：受管技能目录（~/.follvkit/skills/{state.name}）</p>
          {state.backup && <p className={cx('muted')}>旧版本备份：{state.backup}</p>}
          <p className={cx('muted')}>原技能来源目录未修改；暂存分析文件已清理。</p>
        </>
      ) : (
        <>
          <p className={cx('confirm-text')}>已保存本地草稿「{state.name}」。</p>
          <div className={cx('saved-badges')}>
            <Badge tone="draft">草稿·不会自动执行</Badge>
            <Badge tone="neutral">generated</Badge>
          </div>
          <p className={cx('muted')}>草稿默认停用，可在受管技能管理区查看或启用；不会自动执行。</p>
        </>
      )}
      <div className={cx('actions')}>
        <Button variant="primary" onClick={resetToInput}>继续添加</Button>
        <Button variant="secondary" onClick={handleClose}>关闭</Button>
      </div>
    </section>
  );

  const renderResult = (res: SkillAnalysisResult) => {
    if (res.kind === 'needs_fetch_confirm') return renderNeedsFetch(res);
    if (res.kind === 'candidates') return renderCandidates(res);
    if (res.kind === 'not_found') return renderNotFound(res);
    return renderAnalysis(res);
  };

  return (
    <Drawer
      open={open}
      onClose={handleClose}
      width={600}
      title="添加 Skill"
      description={SKILL_ADD_DRAWER_NOTE}
    >
      <div className={cx('add-skill')}>
        {error && <div className={cx('notice-error')} role="alert">{error}</div>}
        {saved ? (
          renderSaved(saved)
        ) : loading ? (
          <div className={cx('loading-box')} role="status">
            <span className={cx('spinner')} />
            <span>{loadingHint}</span>
          </div>
        ) : result ? (
          renderResult(result)
        ) : (
          renderInput()
        )}
      </div>
    </Drawer>
  );
}
