# 上游来源、版权与许可声明 / Upstream notices

本文件是 FollvKit 的唯一上游来源声明入口。FollvKit 是本地二次开发版，**不是**从零原创项目，也没有自有的公开仓库、官网或下载站。

## 1. 上游项目

| 项目 | 值 |
|---|---|
| 上游名称 | Easel |
| 上游仓库 | https://github.com/ZJU-REAL/Easel |
| 上游许可 | Apache License 2.0（https://www.apache.org/licenses/LICENSE-2.0） |
| 本地分叉起点 | 本地 `main` 分支，提交 `3294244`（2026-12-07），保留全部本地未提交修改 |
| 本地项目名 | FollvKit |
| 本地根目录 | 当前仓库根目录（以实际 clone 位置为准） |

## 2. 保留的版权与许可材料

以下文件/记录**未被改写**，并继续适用：

- [`LICENSE`](../LICENSE)：Apache License 2.0 全文。
- [`docs/ACKNOWLEDGMENTS.md`](ACKNOWLEDGMENTS.md)：技能库的上游项目、作者与方法论致谢；其中的 GitHub 链接保持上游原样。
- `skills/builtin/*/FollvKit-META.md`（原 `EASEL-META.md`）：逐技能的来源、作者、许可与本地化记录。文件名随产品改名，**来源事实、作者姓名、上游链接与许可条款原样保留**。
- `skills/builtin/real-lab-paper-promotion/` 与 `skills/builtin/real-lab-paper2video-v1/` 下的 `NOTICE`、`FollvKit-META.md`、第三方许可文本：属于法定署名/来源记录，内容未做品牌替换。
- 各技能目录内第三方组件自身的 `LICENSE` / `NOTICE` 文件。
- Git 历史与不可改写的历史记录：`git log`、`CHANGELOG.md`、`docs/history/`、`outputs/_sessions/`、`outputs/_publish.log`，以及已迁至仓外归档的历史报告与计划目录（位于 `<仓外归档目录>` 下，目录名含旧名，属于仓外历史记录）等。

若需要依法在源文件头保留 "Easel" 署名，原处保留并视为本地修改之外的合法署名；本次改名没有删除任何上游版权行。

## 3. 第三方名称与商标

以下名称属于第三方产品/项目，**不改为 FollvKit**，也不暗示隶属关系：

- OpenClaw、OpenClaw Gateway
- Codex / OpenAI Codex
- OpenCode
- DeepSeek Harness (DSH)、DeepSeek
- Hermes Agent / ACP (Agent Client Protocol)
- Claude Code、Anthropic、Claude
- 小红书、抖音、快手、B 站、视频号、知乎、今日头条、微信公众号等平台
- 各上游技能作者、实验室与大学（见 `docs/ACKNOWLEDGMENTS.md`）

## 4. 历史素材与公开版说明

- `assets/readme/` 下的界面预览截图由 FollvKit 实际运行界面在隔离副本中配合合成演示数据生成，不含真实账号、密钥或私人内容；旧上游演示视频、旧品牌海报与历史案例媒体已从当前工作树移除，相关历史记录保留在 `docs/history/` 与 `docs/rename/`。
- `assets/readme/logos/` 为第三方/合作机构署名标识，按来源保留；`docs/ACKNOWLEDGMENTS.md`、`LICENSE` 与各技能 `FollvKit-META.md` 保留上游署名与许可信息。
- `docs/history/`、`docs/rename/` 等历史记录保留事实，其中本机绝对路径已脱敏为通用占位符。

## 5. 本次改名范围

- Python 分发名 / import 包 / CLI：`follvkit`
- 产品展示名：`FollvKit`
- 环境变量前缀：`FOLLVKIT_`
- 前端包名：`follvkit-frontend`
- 技能元数据文件：`FollvKit-META.md`
- 内容元数据：`.follvkit.json`、`.follvkit-content.json`
- OpenClaw 隔离 profile：`follvkit`；默认状态目录：`~/.openclaw-follvkit`
- 浏览器登录状态目录：`~/.follvkit-browser-profiles`
- 预算插件：`follvkit-tool-budget` / `@follvkit/tool-budget`
- 本地 UI 地址保持原端口与 origin：`http://localhost:7860`

详见 [`docs/rename/FollvKit-改名验收报告.md`](rename/FollvKit-改名验收报告.md) 与 [`docs/rename/remaining-references-follvkit.json`](rename/remaining-references-follvkit.json)；2026-12-09 的旧名改名验收报告、执行指南与 `remaining-references.json` 已作为历史迁移记录保留在同目录。

## 6. 新增第三方技能（2026-12-07 安装）

以下 4 个技能于 2026-12-07 装入 `skills/builtin/`。各技能的本地化改动、未复制文件与安全边界见各自 `FollvKit-META.md`；`LICENSE` 与版权/署名不改为 FollvKit。

| 本地技能 | 上游仓库 | 版本 / 提交 | 许可 | 版权/署名记录 | 核对与保留说明 |
|---|---|---|---|---|---|
| [`skills/builtin/last30days-cn/`](../skills/builtin/last30days-cn/FollvKit-META.md) | <https://github.com/Jesseovo/last30days-skill-cn>（上游项目的上游：<https://github.com/mvanhorn/last30days-skill>） | `v4.0.0-cn` / `f560345767af3ff89733d2c2b15714eac6a8f436`（2026-11-17） | MIT（[本地 LICENSE](../skills/builtin/last30days-cn/LICENSE)） | `Copyright (c) 2026 Matt Van Horn (Original last30days-skill)`；`Copyright (c) 2026 Jesse (Chinese localization fork: last30days-skill-cn)` | 本地许可与 META 记录一致，保留原作者与中文分叉作者署名；本地安全默认与路径改动见 META |
| [`skills/builtin/skill-chubbyskills/`](../skills/builtin/skill-chubbyskills/FollvKit-META.md) | <https://github.com/chubbyguan/chubbyskills> | `0.15.0` / `d066d7694d23045a39f8c3efc1b51ebb9ca7f867`（2026-10-14） | MIT（[本地 LICENSE](../skills/builtin/skill-chubbyskills/LICENSE)） | `Copyright (c) 2026 Chubby` | 本地许可与 META 记录一致；1 个入口 + 14 个模块的打包与未复制项见 META |
| [`skills/builtin/skill-wewrite/`](../skills/builtin/skill-wewrite/FollvKit-META.md) | <https://github.com/imraywang/wewrite> | `4.2.1` / `944034756a732e1cead895b5bf4c38559560a1f6`（2026-11-30） | MIT（[本地 LICENSE](../skills/builtin/skill-wewrite/LICENSE)） | 上游原文与本地均为 `Copyright (c) 2026 OpenClaw` | 上游固定提交原始 LICENSE 与本地逐字节一致（SHA-256 `ed8ea90fab43dd04ee896edd4b24e6a3e61dd946d6b0b43b67db23b5e58c23f9`）；该版权行属上游原文，按原文保留，不改写为 FollvKit |
| [`skills/builtin/skill-compliance-review/`](../skills/builtin/skill-compliance-review/FollvKit-META.md) | <https://github.com/JuneYaooo/self-media-compliance-review> | 提交 `8121d4835fabafc36e4a8bb7bc7c8cf73b293d79`（2026-10-12） | MIT（[本地 LICENSE](../skills/builtin/skill-compliance-review/LICENSE)） | 上游原文与本地均为 `Copyright (c) 2026`（权利人字段空白） | 上游固定提交原始 LICENSE 与本地逐字节一致（SHA-256 `1126322e2cc8d165adc4c792eeb195717de2bcc7b39be1ce77959d78e87ef685`）；权利人空白属上游原文，来源为 `JuneYaooo/self-media-compliance-review`，保留原文并在此登记来源，不改写为 FollvKit |

补充说明：

- `skill-wewrite` 的 `Copyright (c) 2026 OpenClaw` 是上游仓库在固定提交 `9440347` 的原始 `LICENSE` 原文；`OpenClaw` 为第三方 Agent 名称，按本文件第 3 节保留，不改为 FollvKit。
- `skill-compliance-review` 的 `Copyright (c) 2026` 权利人字段在上游原始 `LICENSE` 中即为空白，本地副本未删改。若后续由权利人补全署名，应在取得依据后按上游作者 `JuneYaooo` 记录，不得改写为 FollvKit。
- 上游核对原文入口：<https://raw.githubusercontent.com/imraywang/wewrite/944034756a732e1cead895b5bf4c38559560a1f6/LICENSE>、<https://raw.githubusercontent.com/JuneYaooo/self-media-compliance-review/8121d4835fabafc36e4a8bb7bc7c8cf73b293d79/LICENSE>。
