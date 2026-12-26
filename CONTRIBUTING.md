# 贡献指南

感谢参与 FollvKit。项目以 Apache-2.0 开源，欢迎通过 Issue 和 PR 反馈问题或改进。

FollvKit 目前是个人维护的早期项目，Issue 与 PR 的响应和合并不保证及时，也无法承诺固定 SLA；请不要把这当作成熟的商业支持。项目基于 [ZJU-REAL/Easel](https://github.com/ZJU-REAL/Easel)（Apache-2.0）二次开发，与上游团队不存在隶属关系。

## 怎么提 Issue

- **Bug 报告**：使用 [Bug 模板](.github/ISSUE_TEMPLATE/bug_report.md)，写明发生了什么、期待结果、复现步骤、环境（OS、Python、Node.js、浏览器）以及脱敏后的日志或截图。提交前先查 [已知问题](docs/known-issues.md)。
- **功能建议 / 新技能**：使用 [功能建议模板](.github/ISSUE_TEMPLATE/feature_request.md)，先说明使用场景与预期产物，确认方向后再动手，避免大改撞车。
- **安全或隐私问题**：不要公开贴出敏感细节，请按 [安全与隐私说明](SECURITY.md) 的方式私下报告。
- Issue 中请附**脱敏**后的日志或截图，并删除 API Key、Cookie、账号信息、二维码登录令牌、代理凭证和私人内容；不要粘贴任何密钥或个人数据。

## 怎么跑测试与门禁

公开可复现的核心门禁命令、预期输出与环境要求见 [docs/testing.md](docs/testing.md)。提交前至少运行与你改动相关的门禁，并在 PR 中说明跑了哪些：

```bash
python3 scripts/validate_document_paths.py
python3 scripts/validate_skills.py
python3 scripts/validate_skill_commands.py
node --test tests/frontend/*.test.mjs
```

核心 pytest 子集、前端 `npm ci && npm run lint && npm run build` 以及本机全量测试的已知环境失败清单也记录在 [docs/testing.md](docs/testing.md)。请勿把未实际跑过的门禁写成已通过。

路径校验覆盖根文档、`docs/`、`agents/` 和 `skills/` 下的 Markdown，以及画像模板和前端说明，包括深层参考文档和 Agent 提示材料。命令里的 `skills/...` 相对项目根，技能资源名相对技能目录，Markdown 链接与显式 `../` 相对当前文档；占位符和运行时生成的产物不要求预先存在。

仅更新 OpenClaw 已同步的提示文档时可运行 `bash agents/sync.sh --docs-only`：更新内置技能与共享 Markdown、身份文档和运行时路径说明，不清空 `MEMORY.md`、不删除 `USER.md` 或自定义技能、不修改脚本和产物链接。其它原生执行引擎直接读取 `agents/workspace/`，不需要这一步。

## 怎么提 PR

- **基于 `main`**：从最新 `main` 开分支，一个 PR 只做一件事，范围聚焦，避免混入无关格式化或重构。
- **不要提交本机数据**：`.env`、`outputs/`、`output/`、`输出/`、`profiles/`（除模板）、`config/trend-*`、浏览器登录态和真实用户素材都不要入库，提交前检查 `git status`。
- **写清验证**：在描述里说明动机、改动范围、实际跑过的门禁及结果，以及尚未验证的点或已知限制。
- **commit 信息简洁**：标题用 `feat: / fix: / docs: / chore: / polish:` 前缀，例如 `docs: 补充测试门禁说明`；需要时在正文解释原因与影响。
- **改动行为时附示例**：涉及技能行为改动时附上触发示例；第三方素材或技能引入需在 [ACKNOWLEDGMENTS](docs/ACKNOWLEDGMENTS.md) 登记来源与许可。
- **许可**：项目基于 ZJU-REAL/Easel（Apache-2.0）；贡献即视为同意按 Apache-2.0 许可发布你的贡献。请勿引入与 Apache-2.0 不兼容的第三方代码、素材或数据。

## 行为准则

参与讨论与贡献时请保持尊重：不骚扰、不人身攻击、不歧视，不公开他人隐私、账号信息或凭据。请围绕问题和代码本身讨论；维护者可以关闭违反这些基本准则或包含敏感信息的 Issue / PR。

## Skill 约定

- 遵循 [SKILL 接口规范](docs/SKILL-SPEC.md)：frontmatter 含 `name / description / layer`，SKILL.md 精简（< 200 行），领域知识进 `references/`，可执行脚本进 `scripts/`。
- 产物统一写入 `outputs/<项目>/`，路径经 `skills/shared/scripts/output_paths.py` 校验；不要在技能里散落写其他目录。
- 发布类技能保持门禁语义：先预览与发布前检查，真实发布由用户确认后执行。
- 技能内的账号画像只从 `profiles/<画像>/` 读取，不写全局 `MEMORY.md`（见 [提示词分层](docs/prompt-stack.md)）。

## 代码约定

- Python ≥ 3.10；Web 为 FastAPI + React（`web/`），CLI 入口在 `follvkit/`。
- 超时只改 [`follvkit/timeouts.py`](follvkit/timeouts.py) 单一真相源，不要在调用处各写各的。
- OpenClaw 的缺陷跟随上游修复，不在本仓库内置补丁；环境问题沉淀到 `follvkit doctor` 或 [known-issues](docs/known-issues.md)。
- 凭证不进仓库：`.env` 不入库；测试不得调用真实模型、真实平台或外部消息渠道。测试与验证使用隔离副本、临时 `HOME`、临时端口与合成数据。
- 本地优先与发布门禁见 [安全与隐私说明](SECURITY.md)。
