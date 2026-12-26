import { useEffect, useRef, useState } from 'react';
import styles from './HarnessSettings.module.css';
/** 把空格分隔的类名映射到 CSS Module；未命中的 token 原样保留。 */
const cx = (...tokens: (string | false | null | undefined)[]) =>
  tokens.filter(Boolean).flatMap((t) => String(t).split(/\s+/)).filter(Boolean)
    .map((t) => styles[t] ?? t).join(' ');
import { fetchHarnessModels, fetchHarnessSettings, saveHarnessSettings } from '../lib/api';
import type { HarnessModel, HarnessSettingsResponse } from '../lib/api';
import SettingsSelect from './SettingsSelect';
import CodexConnection from './CodexConnection';

export default function HarnessSettings({ onChange, onSelect, previewRequest, onPreviewHandled }: {
  onChange: (runtime: string) => void;
  onSelect: (runtime: string) => void;
  previewRequest?: { runtime: string };
  onPreviewHandled?: () => void;
}) {
  const [settings, setSettings] = useState<HarnessSettingsResponse | null>(null);
  const [runtime, setRuntime] = useState('api');
  const [model, setModel] = useState('');
  const [sandbox, setSandbox] = useState('workspace-write');
  const [autoApprove, setAutoApprove] = useState(false);
  const [effort, setEffort] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [catalogs, setCatalogs] = useState<Record<string, HarnessModel[]>>({});
  const [modelLoading, setModelLoading] = useState(false);
  const [modelNote, setModelNote] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const modelRequest = useRef(0);
  const handledPreview = useRef<{ runtime: string } | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    setSettingsLoading(true);
    setNote('');
    fetchHarnessSettings().then((value) => {
      if (!alive) return;
      setSettings(value);
      // Zero-config: a single detected engine is preselected; saving is still explicit.
      const initial = value.runtime === 'api' && value.suggested ? value.suggested : value.runtime;
      setRuntime(initial);
      setModel(value.models[initial] || '');
      setSandbox(value.sandbox);
      setAutoApprove(value.codex_auto_approve ?? false);
      setEffort(value.codex_effort || '');
      onChange(initial);
      onSelect(initial);
      if (initial !== value.runtime) {
        const label = value.agents.find((agent) => agent.id === initial)?.label || initial;
        setNote(`检测到 ${label}，已为你选中；点「保存底座」即可使用。`);
      }
    }).catch((error) => {
      if (alive) setNote(`读取失败：${error instanceof Error ? error.message : String(error)}`);
    }).finally(() => {
      if (alive) setSettingsLoading(false);
    });
    return () => { alive = false; modelRequest.current += 1; };
  }, [onChange, onSelect, refresh]);

  // A detected local CLI opens a preview here; saving remains the only mutation.
  useEffect(() => {
    if (!previewRequest || previewRequest === handledPreview.current || settingsLoading || !settings || busy) return;
    handledPreview.current = previewRequest;
    onPreviewHandled?.();
    if (settings.locked) {
      setNote('启动环境已固定底座，无法切换执行引擎。');
      return;
    }
    const agent = settings.agents.find((item) => item.id === previewRequest.runtime);
    if (!agent) return;
    setRuntime(agent.id);
    setModel(settings.models[agent.id] || '');
    setEffort(settings.codex_effort || '');
    modelRequest.current += 1;
    setModelLoading(false);
    setModelNote('');
    setNote('');
    onSelect(agent.id);
  }, [previewRequest, settingsLoading, settings, busy, onSelect, onPreviewHandled]);

  const selected = settings?.agents.find((agent) => agent.id === runtime);
  const nativeModels = catalogs[runtime] || [];
  const pullModels = async () => {
    const requested = runtime;
    const sequence = ++modelRequest.current;
    setModelLoading(true);
    setModelNote('');
    try {
      const result = await fetchHarnessModels(requested);
      if (modelRequest.current !== sequence) return;
      setCatalogs((previous) => ({ ...previous, [requested]: result.models }));
      if (!result.models.length) setModelNote('原生 CLI 没有返回模型，可使用默认模型或手动填写。');
    } catch (error) {
      if (modelRequest.current === sequence) {
        setModelNote(`读取失败：${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      if (modelRequest.current === sequence) setModelLoading(false);
    }
  };
  const save = async () => {
    setBusy(true);
    setNote('');
    try {
      const value = await saveHarnessSettings(runtime, model, sandbox, runtime === 'codex' ? autoApprove : undefined,
        runtime === 'codex' ? effort : undefined);
      setSettings(value);
      onChange(value.runtime);
      setNote('已保存，请新建对话；旧对话仍保留在原底座，不迁移历史。');
    } catch (error) {
      setNote(`保存失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={cx('st-panel active harness-settings')} aria-label="Agent 底座设置">
      <div className={cx('panel-top')}>
        <strong>Agent 底座</strong>
        <span className={cx('desc')}>使用大模型 API 直连（原生支持全部 Skill），或按需启用本机 Agent 工具</span>
        <span className={cx('spacer')} />
        <button className={cx('btn btn-sm')} disabled={!settings || settingsLoading || busy || settings.locked || !selected?.installed}
          onClick={() => void save()}>{busy ? '保存中…' : '保存底座'}</button>
        <button className={cx('btn btn-sm')} disabled={settingsLoading || busy}
          onClick={() => setRefresh((previous) => previous + 1)}>{settingsLoading ? '读取中…' : '重新读取'}</button>
      </div>
      <div className={cx('settings-field')}>
        <span className={cx('settings-field-label')}>执行引擎</span>
        <div className={cx('settings-field-body')}>
          <div className={cx('settings-engine-control')}>
            <SettingsSelect label="执行引擎" value={runtime} disabled={!settings || settingsLoading || busy || settings.locked}
              options={(settings?.agents || [{ id: 'api', label: '仅聊天模式', installed: true }])
                .map((agent) => ({
                value: agent.id,
                label: `${agent.label}${agent.installed ? '' : '（未安装 / 未配置）'}`,
              }))}
              onChange={(value) => {
                setRuntime(value);
                setModel(settings?.models[value] || '');
                setEffort(settings?.codex_effort || '');
                modelRequest.current += 1;
                setModelLoading(false);
                setModelNote('');
                setNote('');
                onSelect(value);
              }} />
            <span className={cx('settings-help')}>
              <button type="button" className={cx('settings-help-trigger')} aria-label="仅聊天模式说明"
                aria-describedby="chat-only-help">ⓘ</button>
              <span id="chat-only-help" className={cx('settings-help-tooltip')} role="tooltip">
                模型 API 直连模式直接调用大模型 API，无需安装 OpenClaw 即可支持对话、爆款拆解、对标分析、
                内容页用 Skill 与合规审核等全部 Skill；不启动本机 Agent，因此不能操作本机文件、运行命令或使用浏览器。
                请在下方配置模型、API 地址和 Key；需要本机文件/命令工具时再按需切换到检测到的 DeepSeek Harness、Codex、OpenCode、Hermes 或 OpenClaw。
                切换后请新建对话，旧历史保留。
              </span>
            </span>
          </div>
          <p className={cx('desc')}>{runtime === 'api' ? '模型 API 直连 · 无需安装 Agent 或 OpenClaw，配置大模型 API Key 即可运行全部 Skill'
            : runtime === 'openclaw' ? 'OpenClaw 的模型、API 地址和 Key 在下方配置，保存后同步到 gateway'
            : `${selected?.protocol || ''} · 连接由适配器管理，无需另选连接方式`}</p>
          <p className={cx('desc')}>无需安装 OpenClaw 即可通过下方大模型 API Key 原生执行全部 Skill；需要本机文件/命令工具时，也可选择已安装的其它引擎。选择引擎可查看对应配置，只有「保存底座」才切换；认证沿用各引擎自身配置。</p>
          {runtime === 'hermes' && <p className={cx('desc')}>Hermes 使用独立的 follvkit profile；请按安装提示创建并配置它。FollvKit 不复制默认 profile 的配置或凭证。</p>}
          {runtime === 'dsh' && <p className={cx('desc')}>DeepSeek Harness 通过 `dsh acp` 运行，会自动复用本机 DSH 的模型供应商与凭证，无需在这里填地址或 Key。
            只有 DSH 自身走官方 DeepSeek、且凭证库里没有可用 Key 时，才需要在 FollvKit 的 .env 加一行 DEEPSEEK_API_KEY=… 再重启。</p>}
          {selected && !selected.installed && (
            <p className={cx('desc')} role="status">未检测到 {selected.label}。请确认 CLI 已安装在运行 Web 的服务器账户下，并检查启动 PATH；
              安装或调整路径后重启 Web。原有配置未删除，安装前不能保存为执行引擎。
              {selected.install_hint ? `安装提示：${selected.install_hint}` : ''}</p>
          )}
          {(settings?.agents || []).filter((agent) => agent.installed
            && !['api', 'openclaw'].includes(agent.id)).length > 0 && (
            <p className={cx('desc')} role="status">
              已检测到：
              {(settings?.agents || []).filter((agent) => agent.installed && !['api', 'openclaw'].includes(agent.id))
                .map((agent) => agent.label).join('、')}
              。选一个再点「保存底座」即可，无需手动填路径。
            </p>
          )}
          {runtime !== settings?.runtime && <p className={cx('desc')}>当前为配置预览；请先「保存底座」，再保存下方 API 配置。旧对话不迁移。</p>}
        </div>
      </div>
      {runtime !== 'openclaw' && runtime !== 'api' && (
        <>
          <div className={cx('settings-field')}>
            <label className={cx('settings-field-label')} htmlFor="harness-model">模型覆盖</label>
            <div className={cx('settings-field-body')}>
              {(runtime === 'codex' || runtime === 'opencode' || runtime === 'hermes') && (
                <div className={cx('settings-native-models')}>
                  <SettingsSelect label="原生模型" value={model} disabled={busy || settings?.locked}
                    options={[
                      { value: '', label: '使用原生默认模型' },
                      ...nativeModels.map((item) => ({ value: item.id,
                        label: `${item.label}${item.default ? '（原生默认）' : ''}` })),
                      ...(model && !nativeModels.some((item) => item.id === model)
                        ? [{ value: model, label: `${model}（当前 / 自定义）` }] : []),
                    ]} onChange={(value) => { setModel(value); setEffort(''); }} />
                  <button className={cx('btn btn-sm')} disabled={modelLoading || busy || !selected?.installed}
                    onClick={() => void pullModels()}>{modelLoading ? '读取中…' : '拉取模型'}</button>
                </div>
              )}
              <input id="harness-model" className={cx('mock')} value={model} disabled={busy || settings?.locked} maxLength={240}
              onChange={(event) => { setModel(event.target.value); setEffort(''); }}
              placeholder={runtime === 'codex' ? '留空使用 Codex 原生配置'
                : runtime === 'hermes' ? '留空使用 Hermes 原生配置' : 'provider/model；留空使用原生配置'} />
              <p className={cx('desc')}>可从原生 CLI 列表选择，也可手动填写；留空沿用原生默认模型，不修改其它底座的供应商配置。
                模型是否可用仍取决于当前账号、供应商和原生 CLI 支持。</p>
              {modelNote && <p className={cx('desc')} role="status">{modelNote}</p>}
            </div>
          </div>
          {runtime === 'codex' && (
            <>
            <div className={cx('settings-field')}>
              <span className={cx('settings-field-label')}>推理强度</span>
              <div className={cx('settings-field-body')}>
                <SettingsSelect label="Codex 推理强度" value={effort} disabled={busy || settings?.locked}
                  options={[
                    { value: '', label: '使用原生默认强度' },
                    ...((nativeModels.find(item => model ? item.id === model : item.default)?.efforts || [])
                      .map(value => ({ value, label: value }))),
                    ...(effort && !(nativeModels.find(item => model ? item.id === model : item.default)?.efforts || []).includes(effort)
                      ? [{ value: effort, label: `${effort}（已保存，请拉取模型核对）` }] : []),
                  ]} onChange={setEffort} />
                <p className={cx('desc')}>拉取模型后显示该模型支持的强度；更换模型时恢复默认，避免沿用不兼容的选项。</p>
              </div>
            </div>
            <CodexConnection model={model} effort={effort} disabled={!selected?.installed || settingsLoading} />
            <div className={cx('settings-field')}>
              <span className={cx('settings-field-label')}>Codex 沙箱</span>
              <div className={cx('settings-field-body')}>
                <SettingsSelect label="Codex 沙箱" value={sandbox} disabled={busy || settings?.locked}
                  options={[
                    { value: 'workspace-write', label: '项目工作区写入' },
                    { value: 'read-only', label: '只读' },
                  ]}
                  onChange={setSandbox} />
                <p className={cx('desc')}>保留所选沙箱边界，不授予系统完全访问权限。</p>
              </div>
            </div>
            <div className={cx('settings-field')}>
              <label className={cx('settings-field-label')} htmlFor="codex-auto-approve">永久通过授权</label>
              <div className={cx('settings-field-body')}>
                <button id="codex-auto-approve" type="button" role="switch"
                  aria-checked={autoApprove} aria-label="永久通过授权"
                  aria-describedby="codex-auto-approve-help" className={cx('settings-permission-switch')}
                  disabled={busy || settingsLoading || !settings || settings.locked}
                  onClick={() => setAutoApprove((previous) => !previous)}>
                  <span className={cx('settings-permission-switch__thumb')} />
                </button>
                <p id="codex-auto-approve-help" className={cx('desc')}>保存后持续生效，仅影响 FollvKit 的 Codex：
                  自动批准普通文件读取、搜索、Git 查看/拉取，以及项目工作区内的文件修改授权。
                  sudo、删除、系统修改、执行脚本及无法判断安全性的操作仍需确认；不是无限权限，可随时关闭。</p>
              </div>
            </div>
            </>
          )}
          <p className={cx('desc')}>认证由原生 CLI 管理，FollvKit 不迁移密钥。未自动批准的额外权限需在对话中确认；
            OpenCode / 通用 ACP 使用其原生权限策略，不是 Codex 沙箱。</p>
          {!selected?.installed && <p className={cx('desc')}><code>{selected?.install_hint}</code></p>}
          {runtime === 'hermes' && <p className={cx('desc')}>FollvKit 固定使用 Hermes 的独立 follvkit profile；认证仍由 Hermes 管理。请先创建并配置该 profile，再把 FollvKit 技能同步到它的 HERMES_HOME。</p>}
          <p className={cx('desc')}>{runtime === 'codex'
            ? '登录后可点击「测试连接」确认模型可用，再保存底座并新建对话。'
            : '“已安装”仅表示找到 CLI，不代表模型已登录；保存后请发送消息验证。'}</p>
        </>
      )}
      {settings?.locked && <p className={cx('desc')}>启动环境 FOLLVKIT_AGENT_RUNTIME 已固定底座，请修改启动环境后重启。</p>}
      {note && <div className={cx('save-note', note.includes('失败') && ' err')} role="status">{note}</div>}
    </section>
  );
}
