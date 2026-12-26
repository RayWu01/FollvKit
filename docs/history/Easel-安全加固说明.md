# Easel 本地安全加固说明

> 2026-12-07 的技能库精简、外部技能安全审查与回滚方式见 [Easel-技能库优化报告.md](Easel-技能库优化报告.md)。

加固时间：2026-12-07
项目目录：`<旧项目根>`

## 一、已经改掉了什么

| # | 位置 | 改动 | 解决的风险 |
|---|---|---|---|
| 1 | `web/app.py` 末尾 | 默认监听地址从 `0.0.0.0` 改为 `127.0.0.1`；新增 `EASEL_HOST` 环境变量可显式放开；非回环时启动打印警告 | 同一局域网的人能打开无鉴权工作台，借你的 Agent 执行命令、读内容 |
| 2 | `web/app.py` 末尾 | 启动时设 `umask 077`，并把 `.env`、`cookies.json`、`outputs/`、`outputs/_login/`、`~/.easel-browser-profiles/` 收紧为 600/700 | 模型 Key、平台 Cookie、公众号 AppSecret 被同机其他进程读取 |
| 3 | `easel/cli.py` 的 `main()` | 同样设 `umask 077` | 用 `easel skill` 等 CLI 入口运行时新生成的凭证文件默认 644 |
| 4 | `.env` | `EASEL_PUBLISH_MODE=automated` → `manual` | Agent 不再自动代你提交到平台，只排版/导出，发布由你人工完成 |
| 5 | 文件系统 | 现有 `.env`、`outputs/`、`outputs/_login/` 权限立即收紧 | 同 #2，覆盖已经写出来的旧文件 |

## 二、怎么验证

```bash
cd <旧项目根>
source .venv/bin/activate
easel web            # 另开终端确认
lsof -nP -iTCP:7860 -sTCP:LISTEN   # 应显示 127.0.0.1:7860，而不是 *:7860
ls -l .env           # 应为 -rw-------（600）
```

发布模式：

```bash
python -c "from easel.direct_api import read_settings; from easel.manual_publish import publishing_mode; from pathlib import Path; print(publishing_mode(read_settings(Path('.env'))))"
# manual
```

已跑过的测试：`tests/test_local_write_guard.py`、`tests/test_web_model_config_parity.py`、`tests/test_manual_publishing.py`、`tests/test_web_stale_dist.py`，全部通过。

注意：上游部分发布类测试假定默认是自动发布，`.env` 改成 manual 后它们会按人工模式拒绝提交。跑全量测试时用
`EASEL_PUBLISH_MODE=automated .venv/bin/python -m pytest` 覆盖，线上行为不受影响。

## 三、升级 Easel 时怎么保留改动

改动落在两个被 git 跟踪的文件里（`web/app.py`、`easel/cli.py`），`git pull` 可能冲突。

```bash
git stash push -m "local security hardening" web/app.py easel/cli.py
git pull
git stash pop        # 若冲突，保留：host 变量、_harden_local_credentials、umask 两处
```

`.env` 不在版本控制里，不会被覆盖。

## 四、代码改不掉、只能靠使用习惯的风险

1. **Agent 权限 = 你的权限。** 一旦接上 OpenClaw / Codex / OpenCode，模型（以及被它读到的网页、热榜、RSS、文档）都能触发本机命令。Codex 至少自带 `workspace-write` 沙箱；OpenClaw 没有 OS 级沙箱。用 Codex 时不要关沙箱；不要在工作目录放身份证、合同、客户名单、私钥。
2. **内容一定会离开本机。** 发给模型供应商是必然的；内置热榜还走第三方聚合站（`60s.viki.moe`、`v2.xxapi.cn`），不是平台官方 API；AI 图/视频/配音等能力会把素材发到对应云服务。敏感内容先脱敏。
3. **平台自动化本身有风控风险。** 小红书会检测自动化，仓库里还有伪装 headless UA 的逻辑来避免会话被踢。这类操作与多数平台的用户条款冲突，账号可能被限流或封禁。建议只在小号上试，用专用浏览器 profile。
4. **依赖供应链。** 118 个技能 + 几十个 PyPI/npm 包，安装即执行包内代码；官方安装器默认还会 `npm i -g openclaw`（全局）。本项目安装时用了 `--skip-openclaw`，没有动全局 Node。之后如果要装 OpenClaw，先确认来源与版本。
5. **没有遥测。** 仓库内未发现 posthog / sentry / umami 之类的上报代码，数据默认留在本地；但模型与云服务调用不在这个范围内。

## 五、推荐配置

```dotenv
EASEL_PUBLISH_MODE=manual   # 已设置
EASEL_HOST=127.0.0.1        # 代码默认值，无需写；Docker 才需要改
```

- 只在家里 / 可信网络使用，不要把 7860 映射到公网。
- 平台账号用独立小号；登录后用 `~/.easel-browser-profiles/<平台>/` 专用 profile，不和日常浏览器混用。
- `outputs/` 不要放进 iCloud / 坚果云 / Git 仓库。
- 模型 Key 用独立、可限额、可吊销的 Key。
