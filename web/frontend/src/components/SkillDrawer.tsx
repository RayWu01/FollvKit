import { AiMark } from './AiMark';
import SettingsSelect from './SettingsSelect';
import styles from './SkillDrawer.module.css';
/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留。 */
const cx = (...tokens: (string | false | null | undefined)[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => styles[t] ?? t).join(' ');
import { useState, useEffect, useMemo, useRef } from 'react';
import { fetchSkillDetail, executeSkill, saveEnv } from '../lib/api';
import type { SkillDetail } from '../lib/api';
import { renderMarkdown } from '../lib/sanitize';
import { displayName } from '../lib/skillDisplayNames';
import { originLabel, originTone } from '../lib/skillImport';
import { IconCheck, IconAlert, IconKey, IconBook } from './icons';
import Drawer from './ui/Drawer';
import Badge from './ui/Badge';
import Button from './ui/Button';

interface SkillDrawerProps {
  skillName: string;
  persona: string;
  onClose: () => void;
  onConfigured: () => void;   // 保存 API 后通知父组件刷新卡片状态
}

export default function SkillDrawer({ skillName, persona, onClose, onConfigured }: SkillDrawerProps) {
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [loadErr, setLoadErr] = useState('');

  // API 配置输入（env -> 明文，只提交非空项）
  const [envInputs, setEnvInputs] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');

  // 执行区
  const [input, setInput] = useState('');
  const [result, setResult] = useState('');
  const [running, setRunning] = useState(false);
  const [runErr, setRunErr] = useState('');
  const reqSeq = useRef(0);

  const loadDetail = () => {
    let ignore = false;
    fetchSkillDetail(skillName)
      .then((d) => { if (!ignore) { setDetail(d); setLoadErr(''); } })
      .catch(() => { if (!ignore) setLoadErr('加载 SKILL 详情失败'); });
    return () => { ignore = true; };
  };

  useEffect(loadDetail, [skillName]);

  const bodyHtml = useMemo(() => renderMarkdown(detail?.body || ''), [detail?.body]);
  const resultHtml = useMemo(() => renderMarkdown(result), [result]);

  const handleSaveEnv = async () => {
    const updates = Object.fromEntries(
      Object.entries(envInputs).filter(([, v]) => v.trim() !== '')
    );
    if (Object.keys(updates).length === 0) { setSavedMsg('没有填写新值'); return; }
    setSaving(true);
    setSavedMsg('');
    try {
      await saveEnv(updates);
      setEnvInputs({});
      const seq = ++reqSeq.current;
      const fresh = await fetchSkillDetail(skillName);
      if (seq === reqSeq.current) setDetail(fresh);
      setSavedMsg('已保存');
      onConfigured();
      setTimeout(() => setSavedMsg(''), 2500);
    } catch (e) {
      setSavedMsg(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const nonExecutable = detail?.executable === false;

  const handleRun = async () => {
    if (nonExecutable || !input.trim()) return;
    const seq = ++reqSeq.current;
    setRunning(true);
    setRunErr('');
    setResult('');
    try {
      const res = await executeSkill(skillName, input.trim(), persona || undefined);
      if (seq === reqSeq.current) setResult(res.response);
    } catch (e) {
      if (seq === reqSeq.current) setRunErr(e instanceof Error ? e.message : '执行失败');
    } finally {
      if (seq === reqSeq.current) setRunning(false);
    }
  };

  const blocked = detail?.needsApi && !detail.apiConfigured;

  return (
    <Drawer open onClose={onClose} width={560} title={displayName(skillName)}>
      <div className={cx('skill-detail-rawname')}>{skillName}</div>
      <div className={cx('skill-detail-meta')}>
        {detail?.layer && (
          <Badge tone="neutral">
            {{discover:'发现',plan:'策划',produce:'制作',publish:'发布',attribute:'归因',general:'通用'}[detail.layer] || detail.layer}
          </Badge>
        )}
        {detail?.needsApi && (
          detail.apiConfigured
            ? <Badge tone="success"><IconCheck size={12} />已配置</Badge>
            : <Badge tone="draft"><IconAlert size={12} />需配置 API</Badge>
        )}
        {detail?.origin === 'builtin' && detail?.enabled !== false && (
          <Badge tone="success"><IconCheck size={12} />内置 · 已启用</Badge>
        )}
        {detail?.origin && detail.origin !== 'builtin' && (
          <Badge tone={originTone(detail.origin, detail.draft)}>
            {originLabel(detail.origin, detail.draft)}
          </Badge>
        )}
        {detail?.draft && <Badge tone="draft">草稿·不会自动执行</Badge>}
        {detail?.enabled === false && <Badge tone="neutral">已停用</Badge>}
      </div>
      {(detail?.version || detail?.license) && (
        <div className={cx('skill-detail-rawname')}>
          {detail?.version && `版本：${detail.version}`}
          {detail?.version && detail?.license && ' · '}
          {detail?.license && `License：${detail.license}`}
        </div>
      )}

      <div className={cx('drawer-body')}>
        {loadErr && <div className={cx('load-error')}>{loadErr}</div>}

        {skillName === 'skill-viral-breakdown' && (
          <div className={cx('non-exec-note')} role="note">
            <Badge tone="success">默认启用</Badge>
            <span>
              本技能是「爆款拆解」页阶段 B 的默认内置 Skill，已默认启用；
              在左侧「爆款拆解」页抓取材料后点击「开始分析」时会自动列出并默认勾选，无需在技能库手动启用。
            </span>
          </div>
        )}

          {/* API 配置 */}
          {detail?.needsApi && detail.apiSpec && (
            <div className={cx('panel')}>
              <div className={cx('panel-title')}><IconKey size={14} />{detail.apiSpec.label} · API 配置
                <span style={{ fontWeight: 400, color: 'var(--text-secondary)', fontSize: 12 }}>
                  （任选一个服务商填齐即可用）
                </span>
              </div>
              {detail.apiSpec.settings.length > 0 && (
                <div className={cx('provider-block')}>
                  <div className={cx('provider-head')}><strong style={{ fontSize: 14 }}>默认选择与能力</strong></div>
                  {detail.apiSpec.settings.map((k) => (
                    <div key={k.env}>
                      <label className={cx('field-label')}>
                        {k.label} · 可选
                        {k.configured && <span style={{ color: 'var(--green)', marginLeft: 6 }}>
                          已配置{k.masked ? `：${k.masked}` : ''}
                        </span>}
                      </label>
                      {k.choices.length > 0 ? (
                        <SettingsSelect label={k.label} value={envInputs[k.env] ?? ''}
                          options={[{ value: '', label: k.configured ? `当前：${k.masked}` : `请选择 ${k.env}` },
                            ...k.choices.map(choice => ({ value: choice, label: choice }))]}
                          onChange={(value) => setEnvInputs(p => ({ ...p, [k.env]: value }))} />
                      ) : (
                        <input
                          className={cx('field')}
                          type={k.secret ? 'password' : 'text'}
                          placeholder={k.configured ? '留空则保持不变，输入以覆盖' : `请输入 ${k.env}`}
                          value={envInputs[k.env] || ''}
                          onChange={(e) => setEnvInputs((p) => ({ ...p, [k.env]: e.target.value }))}
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
              {detail.apiSpec.providers.map((prov) => {
                const provOk = prov.keys.filter(k => k.required).every(k => k.configured);
                return (
                  <div key={prov.id} className={cx('provider-block', provOk && 'configured')}>
                    <div className={cx('provider-head')}>
                      <strong style={{ fontSize: 14 }}>{prov.name}</strong>
                      {provOk
                        ? <Badge tone="success"><IconCheck size={12} />就绪</Badge>
                        : <Badge tone="neutral">未配置</Badge>}
                    </div>
                    {prov.keys.map((k) => (
                      <div key={k.env}>
                        <label className={cx('field-label')}>
                          {k.label}{k.required ? '' : ' · 可选'}
                          {k.configured && <span style={{ color: 'var(--green)', marginLeft: 6 }}>
                            已配置{k.secret && k.masked ? `（${k.masked}）` : k.masked ? `：${k.masked}` : ''}
                          </span>}
                        </label>
                        {k.choices.length > 0 ? (
                          <SettingsSelect label={k.label} value={envInputs[k.env] ?? ''}
                          options={[{ value: '', label: k.configured ? `当前：${k.masked}` : `请选择 ${k.env}` },
                            ...k.choices.map(choice => ({ value: choice, label: choice }))]}
                          onChange={(value) => setEnvInputs(p => ({ ...p, [k.env]: value }))} />
                        ) : (
                          <input
                            className={cx('field')}
                            type={k.secret ? 'password' : 'text'}
                            placeholder={k.configured ? '留空则保持不变，输入以覆盖' : `请输入 ${k.env}`}
                            value={envInputs[k.env] || ''}
                            onChange={(e) => setEnvInputs((p) => ({ ...p, [k.env]: e.target.value }))}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                );
              })}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
                <Button variant="primary" size="sm" onClick={handleSaveEnv} disabled={saving}>
                  {saving ? '保存中…' : '保存到 .env'}
                </Button>
                {savedMsg && <span style={{ fontSize: 14, color: 'var(--status-success-fg)' }}>{savedMsg}</span>}
              </div>
            </div>
          )}

          {/* 执行 */}
          <div className={cx('panel')}>
            <div className={cx('panel-title')}>▶ 运行</div>
            {nonExecutable ? (
              <div className={cx('non-exec-note')}>
                <Badge tone="neutral">仅查看</Badge>
                <span>
                  该技能为受管导入或本地草稿技能，当前版本不提供在线运行：不会调用执行接口，也不会执行其脚本或命令。
                  可在技能库「受管技能管理」中启用/停用或卸载。
                </span>
              </div>
            ) : (
              <>
                {blocked && (
                  <div style={{ fontSize: 14, color: 'var(--amber)', marginBottom: 10 }}>
                    该 SKILL 需要先配置上面的 API 才能运行。
                  </div>
                )}
                <textarea
                  className={cx('field')}
                  placeholder="输入内容，例如主题 / 素材 / 要求…"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  style={{ minHeight: 100 }}
                />
                <div style={{ marginTop: 10 }}>
                  <Button variant="primary" onClick={handleRun} disabled={running || !input.trim() || blocked}>
                    {running
                      ? <><span className={cx('spinner')} style={{ width: 14, height: 14, margin: 0 }} />执行中…</>
                      : <><AiMark /> 执行</>}
                  </Button>
                </div>
                {runErr && <div style={{ color: 'var(--red)', fontSize: 14, marginTop: 10 }}>{runErr}</div>}
                {resultHtml && (
                  <div className={cx('skill-result')} dangerouslySetInnerHTML={{ __html: resultHtml }} />
                )}
              </>
            )}
          </div>

          {detail?.how_to_use && (
            <div className={cx('panel')}>
              <div className={cx('panel-title')}><IconBook size={14} />怎么用</div>
              <pre className={cx('howto')}>{detail.how_to_use}</pre>
            </div>
          )}

          {/* 描述 */}
          <div className={cx('panel')}>
            <div className={cx('panel-title')}><IconBook size={14} />说明</div>
            {detail
              ? <div className={cx('skill-body-md')} dangerouslySetInnerHTML={{ __html: bodyHtml }} />
              : !loadErr && <div className={cx('loading')}><span className={cx('spinner')} />加载中…</div>}
          </div>
        </div>
    </Drawer>
  );
}
