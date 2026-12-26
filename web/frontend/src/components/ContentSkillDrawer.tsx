import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiMark } from './AiMark';
import BreakdownResultView from './BreakdownResultView';
import Drawer from './ui/Drawer';
import Button from './ui/Button';
import Badge from './ui/Badge';
import type { BadgeTone } from './ui/Badge';
import {
  IconAlert, IconCheck, IconClock, IconCopy, IconPlus, IconRefresh, IconSearch, IconSparkle,
} from './icons';
import { fetchSkillDetail } from '../lib/api';
import type { ContentDocument, SkillDetail } from '../lib/api';
import type { StudioResult } from '../lib/breakdownStudioApi';
import { renderMarkdown } from '../lib/sanitize';
import {
  CONTENT_STAGE_TABS,
  estimateContentSkillTokens,
  extractComplianceHighlight,
  extractWritableBody,
  filterStageSkills,
  formatSkillFileCategory,
  formatSkillOriginLabel,
  pickDefaultStageSkill,
  resolveContentSkillPhase,
  resultFromSkillRun,
  skillRunStatusMeta,
  stageLabelOf,
} from '../lib/contentSkills';
import type {
  ContentSkillAgentInfo,
  ContentSkillRunRecord,
  ContentSkillStage,
  StageMetaItem,
  StageSkillItem,
} from '../lib/contentSkills';
import { fetchStageSkills, runContentSkill } from '../lib/contentSkillsApi';
import styles from './ContentSkillDrawer.module.css';

export interface ContentSkillContext {
  contentId?: string;
  specId?: string;
  title: string;
  body: string;
  tags?: string;
  platform?: string;
  platformLabel?: string;
  persona?: string;
}

export interface ContentSkillDrawerProps {
  open: boolean;
  onClose: () => void;
  /** content = 内容编辑页「用 Skill」；compliance = 发布前「合规审核」 */
  mode?: 'content' | 'compliance';
  initialStage?: ContentSkillStage;
  initialTab?: 'pick' | 'history';
  context: ContentSkillContext;
  /** 该条内容的既有 Skill 执行历史 */
  skillRuns?: ContentSkillRunRecord[];
  /** 执行完成后同步最新 doc 或新增 run */
  onRunRecorded?: (run: ContentSkillRunRecord, updatedDoc: ContentDocument | null) => void;
  /** 一键写回正文（内容编辑页提供） */
  onWriteBack?: (markdown: string, run: ContentSkillRunRecord) => void | Promise<void>;
  /** 一键另存为新版本（内容编辑页提供） */
  onSaveAsVersion?: (markdown: string, run: ContentSkillRunRecord) => void | Promise<void>;
}

function statusToBadgeTone(tone: 'success' | 'warning' | 'danger' | 'neutral'): BadgeTone {
  if (tone === 'success') return 'success';
  if (tone === 'warning') return 'progress';
  if (tone === 'danger') return 'danger';
  return 'neutral';
}

export default function ContentSkillDrawer({
  open,
  onClose,
  mode = 'content',
  initialStage,
  initialTab = 'pick',
  context,
  skillRuns = [],
  onRunRecorded,
  onWriteBack,
  onSaveAsVersion,
}: ContentSkillDrawerProps) {
  const isCompliance = mode === 'compliance';
  const defaultStage: ContentSkillStage = isCompliance ? 'compliance' : (initialStage ?? 'all');

  const [tab, setTab] = useState<'pick' | 'history'>('pick');
  const [stage, setStage] = useState<ContentSkillStage>(defaultStage);
  const [query, setQuery] = useState('');
  const [skills, setSkills] = useState<StageSkillItem[]>([]);
  const [stageMeta, setStageMeta] = useState<StageMetaItem[]>([]);
  const [agentInfo, setAgentInfo] = useState<ContentSkillAgentInfo | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [selectedName, setSelectedName] = useState('');
  const [extraInstruction, setExtraInstruction] = useState('');

  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState('');
  const [activeRun, setActiveRun] = useState<ContentSkillRunRecord | null>(null);
  const [activeResult, setActiveResult] = useState<StudioResult | null>(null);
  const [localRuns, setLocalRuns] = useState<ContentSkillRunRecord[]>([]);
  const [actionBusy, setActionBusy] = useState<'' | 'write' | 'version'>('');
  const [actionNotice, setActionNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const resultWrapRef = useRef<HTMLDivElement>(null);

  // 选中 Skill 的详情/逻辑折叠面板（默认折叠、按需拉取、轻量缓存）
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailData, setDetailData] = useState<SkillDetail | null>(null);
  const detailCacheRef = useRef<Map<string, SkillDetail>>(new Map());
  const detailReqSeqRef = useRef(0);

  // React StrictMode 安全生命周期标志：mount 时必须显式置 true，仅在 unmount 时置 false。
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const loadSkills = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await fetchStageSkills({
        stage: isCompliance ? 'compliance' : 'all',
        platform: context.platform || '',
      });
      if (!aliveRef.current) return;
      const items = Array.isArray(res.items) ? res.items : (Array.isArray(res.skills) ? res.skills : []);
      setSkills(items);
      setStageMeta(Array.isArray(res.stages) ? res.stages : []);
      setAgentInfo(res.agent || null);
      setLoaded(true);
    } catch (err) {
      if (!aliveRef.current) return;
      setLoadError(err instanceof Error ? err.message : '可用 Skill 列表加载失败');
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [isCompliance, context.platform]);

  useEffect(() => {
    setActiveRun(null);
    setActiveResult(null);
    setLocalRuns([]);
    setExtraInstruction('');
    setSelectedName('');
    setRunError('');
    setActionNotice('');
  }, [context.contentId, context.specId, mode]);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setStage(defaultStage);
    setRunError('');
    setActionNotice('');
    void loadSkills();
  }, [open, initialTab, defaultStage, loadSkills]);

  const mergedRuns = useMemo(() => {
    const byId = new Map<string, ContentSkillRunRecord>();
    for (const run of localRuns) {
      if (run?.id) byId.set(run.id, run);
    }
    for (const run of skillRuns) {
      if (run?.id && !byId.has(run.id)) byId.set(run.id, run);
    }
    const all = [...byId.values()];
    if (!isCompliance) return all;
    return all.filter((run) => run.stage === 'compliance' || /compliance|risk|quality|persona/i.test(run.skill));
  }, [localRuns, skillRuns, isCompliance]);

  const visibleSkills = useMemo(
    () => filterStageSkills(skills, isCompliance ? 'compliance' : stage, query),
    [skills, isCompliance, stage, query],
  );

  const selectedSkill = useMemo(
    () => pickDefaultStageSkill(visibleSkills, selectedName, isCompliance),
    [visibleSkills, selectedName, isCompliance],
  );

  const selectedSkillName = selectedSkill?.name || '';

  // 切换选中 Skill 或关闭抽屉时自动收起详情折叠区，避免残留上一个 Skill 的详情
  useEffect(() => {
    detailReqSeqRef.current += 1;
    setDetailOpen(false);
    setDetailLoading(false);
    setDetailError('');
    setDetailData(selectedSkillName ? (detailCacheRef.current.get(selectedSkillName) ?? null) : null);
  }, [selectedSkillName, open]);

  const loadSkillDetail = useCallback(async (skillName: string, force = false) => {
    if (!skillName) return;
    if (!force && detailCacheRef.current.has(skillName)) {
      setDetailData(detailCacheRef.current.get(skillName) ?? null);
      setDetailError('');
      setDetailLoading(false);
      return;
    }
    const seq = ++detailReqSeqRef.current;
    setDetailLoading(true);
    setDetailError('');
    try {
      const detail = await fetchSkillDetail(skillName);
      if (!aliveRef.current || detailReqSeqRef.current !== seq) return;
      detailCacheRef.current.set(skillName, detail);
      setDetailData(detail);
    } catch (err) {
      if (!aliveRef.current || detailReqSeqRef.current !== seq) return;
      setDetailError(err instanceof Error ? err.message : '加载 Skill 详情失败');
    } finally {
      if (aliveRef.current && detailReqSeqRef.current === seq) {
        setDetailLoading(false);
      }
    }
  }, []);

  const toggleSkillDetail = useCallback(() => {
    if (!selectedSkillName) return;
    setDetailOpen((prev) => {
      const next = !prev;
      if (next) {
        void loadSkillDetail(selectedSkillName);
      }
      return next;
    });
  }, [selectedSkillName, loadSkillDetail]);

  const phase = resolveContentSkillPhase({
    loaded,
    loading,
    error: loadError,
    count: skills.length,
  });

  const tokenEstimate = useMemo(
    () => estimateContentSkillTokens({
      title: context.title,
      body: context.body,
      tags: context.tags,
      extraInstruction,
      skillDescription: selectedSkill?.description,
    }),
    [context.title, context.body, context.tags, extraInstruction, selectedSkill?.description],
  );

  const complianceHighlight = useMemo(
    () => (isCompliance && activeResult
      ? extractComplianceHighlight(activeResult, Boolean(activeRun?.degraded))
      : null),
    [isCompliance, activeResult, activeRun?.degraded],
  );

  const executeSkill = useCallback(async (skillOverride?: StageSkillItem | null) => {
    const target = skillOverride ?? selectedSkill;
    if (!target || running) return;
    setRunning(true);
    setRunError('');
    setActionNotice('');
    try {
      const response = await runContentSkill({
        skill_name: target.name,
        content_id: context.contentId || '',
        spec_id: context.specId || '',
        stage: isCompliance ? 'compliance' : (stage === 'all' ? (target.primaryStage || 'create') : stage),
        title: context.title,
        body: context.body,
        tags: context.tags || '',
        platform: context.platform || '',
        persona: context.persona || undefined,
        extra_instruction: extraInstruction.trim(),
        confirm_ai: true,
      });
      if (!aliveRef.current) return;
      if (response.agent) setAgentInfo(response.agent);
      setActiveRun(response.run);
      setActiveResult(response.result);
      setLocalRuns((prev) => [response.run, ...prev.filter((item) => item.id !== response.run.id)].slice(0, 30));
      onRunRecorded?.(response.run, response.doc ?? null);
      requestAnimationFrame(() => {
        resultWrapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      if (response.status === 'failed' && response.error) {
        setRunError(response.error);
      } else if (response.warning) {
        setActionNotice(response.warning);
      }
    } catch (err) {
      if (!aliveRef.current) return;
      setRunError(err instanceof Error ? err.message : 'Skill 执行失败，请稍后重试');
    } finally {
      if (aliveRef.current) setRunning(false);
    }
  }, [
    selectedSkill, running, context, isCompliance, stage, extraInstruction, onRunRecorded,
  ]);

  const writableMarkdown = useMemo(() => extractWritableBody(activeResult), [activeResult]);

  const handleCopy = async () => {
    if (!writableMarkdown) return;
    try {
      await navigator.clipboard.writeText(writableMarkdown);
      setCopied(true);
      window.setTimeout(() => {
        if (aliveRef.current) setCopied(false);
      }, 1500);
    } catch {
      setRunError('浏览器拒绝写剪贴板，请手动选中结果复制');
    }
  };

  const handleWriteBack = async () => {
    if (!onWriteBack || !writableMarkdown || !activeRun || actionBusy) return;
    setActionBusy('write');
    setActionNotice('');
    try {
      await onWriteBack(writableMarkdown, activeRun);
      if (aliveRef.current) setActionNotice('已写回当前正文，请检查并保存。');
    } catch (err) {
      if (aliveRef.current) setRunError(err instanceof Error ? err.message : '写回正文失败');
    } finally {
      if (aliveRef.current) setActionBusy('');
    }
  };

  const handleSaveAsVersion = async () => {
    if (!onSaveAsVersion || !writableMarkdown || !activeRun || actionBusy) return;
    setActionBusy('version');
    setActionNotice('');
    try {
      await onSaveAsVersion(writableMarkdown, activeRun);
      if (aliveRef.current) setActionNotice('已另存为新版本草稿，原稿保持不变。');
    } catch (err) {
      if (aliveRef.current) setRunError(err instanceof Error ? err.message : '另存为新版本失败');
    } finally {
      if (aliveRef.current) setActionBusy('');
    }
  };

  const openHistoryRun = (run: ContentSkillRunRecord) => {
    setActiveRun(run);
    setActiveResult(resultFromSkillRun(run));
    setRunError('');
    setActionNotice('');
    const matched = skills.find((item) => item.name === run.skill);
    if (matched) setSelectedName(matched.name);
  };

  const stageCountOf = (key: ContentSkillStage) => {
    if (key === 'all') return skills.length;
    const hit = stageMeta.find((item) => item.key === key);
    return hit?.count ?? filterStageSkills(skills, key, '').length;
  };

  const drawerTitle = isCompliance ? '发布前合规审核' : '用 Skill';
  const drawerDesc = isCompliance
    ? '按需调用已启用的合规审核 Skill，仅展示风险点与修改建议，绝不自动发布。'
    : '按需挑选当前环节已启用的内置或受管 Skill，确认 Token 预估后执行。';

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={660}
      title={drawerTitle}
      description={drawerDesc}
      bodyClassName={styles.drawerBody}
      headerActions={
        <Button variant="ghost" size="sm" icon={<IconRefresh size={13} />}
          disabled={loading} onClick={() => void loadSkills()}>
          刷新列表
        </Button>
      }
    >
      <div className={styles.body}>
        <div className={styles.topControls}>
          <div className={styles.topBar}>
            <div className={styles.tabs} role="tablist" aria-label="Skill 抽屉视图">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'pick'}
                className={tab === 'pick' ? styles.tabOn : styles.tab}
                onClick={() => setTab('pick')}
              >
                {isCompliance ? '合规审核' : '选 Skill'}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'history'}
                className={tab === 'history' ? styles.tabOn : styles.tab}
                onClick={() => setTab('history')}
              >
                {isCompliance ? '审核历史' : '执行历史'}（{mergedRuns.length}）
              </button>
            </div>
            <div className={styles.contextMeta}>
              <span>稿件：{context.title || '未命名内容'}</span>
              {context.platformLabel && <Badge tone="neutral">{context.platformLabel}</Badge>}
            </div>
          </div>

          {tab === 'pick' && !isCompliance && (
            <div className={styles.stageBar} role="group" aria-label="按创作阶段筛选">
              {CONTENT_STAGE_TABS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={stage === item.key ? styles.stageChipOn : styles.stageChip}
                  onClick={() => setStage(item.key)}
                >
                  {item.label}
                  <span>{stageCountOf(item.key)}</span>
                </button>
              ))}
            </div>
          )}

          {tab === 'pick' && (
            <div className={styles.searchRow}>
              <label className={styles.searchWrap}>
                <span className={styles.searchIcon}><IconSearch size={14} /></span>
                <input
                  className={styles.searchInput}
                  value={query}
                  placeholder={isCompliance ? '搜索合规审核 Skill…' : '搜索 Skill 名称、简介或标签…'}
                  aria-label="搜索可用 Skill"
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
            </div>
          )}
        </div>

        <div className={styles.scrollArea}>
          {tab === 'pick' && (
            <>
              {phase === 'loading' && (
                <div className={styles.stateBox} role="status">
                  <strong>正在加载可用 Skill…</strong>
                  <span>正在扫描内置技能库与 ~/.follvkit/skills/ 受管目录中已启用的 Skill。</span>
                </div>
              )}

              {phase === 'error' && (
                <div className={styles.errorBox} role="alert">
                  <strong>可用 Skill 列表加载失败</strong>
                  <span>{loadError}</span>
                  <div>
                    <Button variant="secondary" size="sm" icon={<IconRefresh size={13} />}
                      onClick={() => void loadSkills()}>
                      重试
                    </Button>
                  </div>
                </div>
              )}

              {phase === 'empty' && (
                <div className={styles.stateBox} role="status">
                  <strong>{isCompliance ? '暂无可用的合规审核 Skill' : '当前环节暂无可用 Skill'}</strong>
                  <span>
                    请前往「技能库」启用内置 Skill，或导入/创建新的受管 Skill 后刷新列表。
                  </span>
                </div>
              )}

              {phase === 'ready' && (
                visibleSkills.length === 0 ? (
                  <div className={styles.stateBox} role="status">
                    <span>没有匹配当前筛选条件的 Skill，换个关键词或阶段试试。</span>
                  </div>
                ) : (
                  <div className={styles.skillGrid} role="listbox" aria-label="可用 Skill 列表">
                    {visibleSkills.map((item) => {
                      const active = selectedSkill?.name === item.name;
                      return (
                        <button
                          key={item.name}
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={active ? styles.skillCardSelected : styles.skillCard}
                          onClick={() => {
                            setSelectedName(item.name);
                            setRunError('');
                          }}
                        >
                          <div className={styles.skillCardHead}>
                            <span className={styles.skillTitle} title={item.displayName || item.name}>
                              {item.displayName || item.name}
                            </span>
                            <span className={styles.skillBadges}>
                              {item.isDefault && <Badge tone="progress">推荐</Badge>}
                              <Badge tone={item.origin === 'builtin' ? 'neutral' : 'success'}>
                                {formatSkillOriginLabel(item.origin)}
                              </Badge>
                            </span>
                          </div>
                          <p className={styles.skillDesc}>{item.description || '暂无简介'}</p>
                          <span className={styles.skillRawName}>{item.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )
              )}
            </>
          )}

          {tab === 'history' && (
            mergedRuns.length === 0 ? (
              <div className={styles.stateBox} role="status">
                <strong>{isCompliance ? '还没有合规审核记录' : '这条内容还没有 Skill 执行记录'}</strong>
                <span>每次执行都会写入本条内容的 skillRuns，可随时回查摘要与完整输出。</span>
              </div>
            ) : (
              <ul className={styles.historyList}>
                {mergedRuns.map((run) => {
                  const statusInfo = skillRunStatusMeta(run.status);
                  const selected = activeRun?.id === run.id;
                  return (
                    <li
                      key={run.id}
                      className={`${styles.historyItem} ${selected ? styles.historyItemActive : ''}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => openHistoryRun(run)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openHistoryRun(run);
                        }
                      }}
                    >
                      <div className={styles.historyHead}>
                        <span className={styles.historyTitle}>
                          <span>{run.displayName || run.label || run.skill}</span>
                          <Badge tone={statusToBadgeTone(statusInfo.tone)}>{statusInfo.label}</Badge>
                          {run.stage && <Badge tone="neutral">{stageLabelOf(run.stage)}</Badge>}
                        </span>
                        <span className={styles.historyTime}>
                          <IconClock size={12} /> {run.at || '刚刚'}
                        </span>
                      </div>
                      {run.summary && <p className={styles.historySummary}>{run.summary}</p>}
                    </li>
                  );
                })}
              </ul>
            )
          )}

          {runError && (
            <div className={styles.errorBox} role="alert">
              <span>{runError}</span>
            </div>
          )}

          {actionNotice && (
            <div className={styles.noticeBanner} role="status">
              <span>{actionNotice}</span>
            </div>
          )}

          {activeResult && (
            <div ref={resultWrapRef} className={styles.resultWrap}>
              {complianceHighlight && (
                <div className={styles.complianceBanner} role="status" aria-label="合规审核结论">
                  <div className={styles.complianceBannerHead}>
                    <strong>合规审核结论</strong>
                    <Badge tone={statusToBadgeTone(complianceHighlight.tone)} dot>
                      {complianceHighlight.label}
                    </Badge>
                  </div>
                  <p className={styles.complianceSummary}>{complianceHighlight.summary}</p>
                  <p className={styles.complianceRule}>
                    审核结果仅供参考，不替代法务意见；请结合风险点修改后，再由你人工确认发布（系统绝不自动发布）。
                  </p>
                </div>
              )}

              <div className={styles.resultActions}>
                {onWriteBack && (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<IconCheck size={13} />}
                    disabled={!writableMarkdown || Boolean(actionBusy) || running}
                    onClick={() => void handleWriteBack()}
                  >
                    {actionBusy === 'write' ? '写入中…' : '写回正文'}
                  </Button>
                )}
                {onSaveAsVersion && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<IconPlus size={13} />}
                    disabled={!writableMarkdown || Boolean(actionBusy) || running}
                    onClick={() => void handleSaveAsVersion()}
                  >
                    {actionBusy === 'version' ? '保存中…' : '另存为新版本'}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  icon={copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
                  disabled={!writableMarkdown}
                  onClick={() => void handleCopy()}
                >
                  {copied ? '已复制' : '复制'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<IconRefresh size={13} />}
                  disabled={running || !selectedSkill}
                  onClick={() => void executeSkill()}
                >
                  重做
                </Button>
              </div>

              <BreakdownResultView
                result={activeResult}
                compact
                heading={isCompliance ? '合规审核报告' : 'Skill 输出结果'}
                subtitleSuffix={isCompliance ? '风险点与修改建议' : '通用分节渲染'}
              />
            </div>
          )}
        </div>

        {tab === 'pick' && phase === 'ready' && selectedSkill && (
          <section className={styles.bottomDock} aria-label="执行确认">
            <div className={styles.confirmHead}>
              <div className={styles.confirmHeadMain}>
                <div className={styles.confirmTitle}>
                  <IconSparkle size={14} /> {selectedSkill.displayName || selectedSkill.name}
                </div>
                {selectedSkill.description && (
                  <p className={styles.confirmDesc}>{selectedSkill.description}</p>
                )}
              </div>
              <div className={styles.confirmHeadActions}>
                <button
                  type="button"
                  className={styles.detailToggle}
                  aria-expanded={detailOpen}
                  onClick={toggleSkillDetail}
                >
                  {detailOpen ? '收起详情' : '查看 Skill 详情 / 逻辑'}
                </button>
                <Badge tone={selectedSkill.origin === 'builtin' ? 'neutral' : 'success'}>
                  {formatSkillOriginLabel(selectedSkill.origin)}
                </Badge>
              </div>
            </div>

            {detailOpen && (
              <div className={styles.detailPanel} aria-label="Skill 详情与逻辑说明">
                {detailLoading && (
                  <div className={styles.detailStatus} role="status">
                    <span>正在加载 Skill 详情与逻辑…</span>
                  </div>
                )}

                {!detailLoading && detailError && (
                  <div className={styles.errorBox} role="alert">
                    <span>{detailError}</span>
                    <div>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<IconRefresh size={12} />}
                        onClick={() => void loadSkillDetail(selectedSkill.name, true)}
                      >
                        重试
                      </Button>
                    </div>
                  </div>
                )}

                {!detailLoading && !detailError && detailData && (
                  <>
                    {Array.isArray(detailData.files) && detailData.files.length > 0 && (
                      <div className={styles.detailFiles}>
                        <span className={styles.detailSectionLabel}>
                          附带脚本 / 参考文件（{detailData.files.length}）
                        </span>
                        <ul className={styles.detailFileList}>
                          {detailData.files.map((file) => (
                            <li key={file.path} className={styles.detailFileItem}>
                              <Badge tone={file.category === 'script' ? 'progress' : 'neutral'}>
                                {formatSkillFileCategory(file.category)}
                              </Badge>
                              <code>{file.path}</code>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className={styles.detailSectionLabel}>SKILL.md 核心说明与逻辑</div>
                    <div
                      className={styles.detailMarkdown}
                      dangerouslySetInnerHTML={{
                        __html: renderMarkdown(
                          detailData.body?.trim()
                            || detailData.how_to_use?.trim()
                            || detailData.description?.trim()
                            || '该 Skill 暂无详细正文说明。',
                        ),
                      }}
                    />
                  </>
                )}
              </div>
            )}

            <div className={styles.estimateRow}>
              <span className={styles.estimatePill}>
                <AiMark /> 预估 {tokenEstimate.formatted} tokens
              </span>
              <span>
                模型 / 运行时：{agentInfo?.available
                  ? `${agentInfo.runtime}${agentInfo.model && agentInfo.model !== '未提供' ? ` · ${agentInfo.model}` : ''}`
                  : '未配置大模型 API Key'}
              </span>
            </div>

            {agentInfo && !agentInfo.available && (
              <div className={styles.degradedBox} role="status">
                <IconAlert size={14} />
                <span>
                  {isCompliance
                    ? `请先在设置中配置大模型 API Key（${agentInfo.note}）。继续执行将明确降级为本地基础极限词/引流词预检（零模型消耗），结果仅供人工复核。`
                    : `请先在设置中配置大模型 API Key（${agentInfo.note}）。无需安装 OpenClaw；继续执行将返回明确降级说明，不会静默失败。`}
                </span>
              </div>
            )}

            <textarea
              className={styles.extraInput}
              rows={2}
              value={extraInstruction}
              placeholder={
                isCompliance
                  ? '补充审核重点（可选，例如：是否含医疗功效暗示、重点查标题和评论引导）'
                  : '补充要求（可选，例如：语气更克制、保留原结构、压缩到 500 字内）'
              }
              aria-label="补充要求"
              onChange={(e) => setExtraInstruction(e.target.value)}
            />

            <div className={styles.confirmActions}>
              <span className={styles.manualNote}>
                {isCompliance
                  ? '仅输出风险点与建议，不会修改原稿，也不会自动发布。'
                  : '执行结果先展示在上方，由你决定写回正文或另存为新版本。'}
              </span>
              <Button
                variant="primary"
                size="sm"
                disabled={running}
                onClick={() => void executeSkill()}
              >
                <AiMark />{' '}
                {running
                  ? (isCompliance ? '审核中…' : '执行中…')
                  : (isCompliance
                    ? (agentInfo?.available === false ? '本地降级预检' : '开始合规审核')
                    : '开始执行')}
              </Button>
            </div>
          </section>
        )}
      </div>
    </Drawer>
  );
}
