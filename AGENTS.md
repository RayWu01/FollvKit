# AGENTS.md — FollvKit 开发约定

本文件是所有进入本仓库的 Agent 的入口说明。先读它，再读 `PROJECT_IDENTITY.md` 与 `docs/UPSTREAM-NOTICES.md`。

## 项目定位

FollvKit 是面向社交媒体创作者的本地内容工作台，源自上游 [`ZJU-REAL/Easel`](https://github.com/ZJU-REAL/Easel)（Apache-2.0），由社区独立维护，与上游团队不存在隶属关系。上游来源、版权与第三方署名以 `docs/UPSTREAM-NOTICES.md`、`LICENSE`、`docs/ACKNOWLEDGMENTS.md` 为准。

## 快速命令

```bash
git clone <仓库地址> FollvKit
cd FollvKit
bash setup.sh                     # Windows 原生：.\setup.ps1
source .venv/bin/activate         # 将项目虚拟环境与 FFmpeg 加入 PATH
.venv/bin/follvkit doctor         # 环境自检
.venv/bin/follvkit web            # 启动 Web（默认 http://localhost:7860）
.venv/bin/python -m pytest tests/ -q
node --test tests/frontend/*.test.mjs
cd web/frontend && npm run build && npm run lint
```

路径校验与技能校验：

```bash
.venv/bin/python scripts/validate_document_paths.py
.venv/bin/python scripts/validate_skills.py
.venv/bin/python scripts/validate_skill_commands.py
```

## 目录地图

| 路径 | 作用 |
|---|---|
| `follvkit/` | Python 包与 CLI（入口 `follvkit.cli:main`） |
| `follvkit/harnesses/` | api / openclaw / opencode / codex / dsh / acp / hermes 执行引擎适配 |
| `web/app.py` | FastAPI 后端（页面、内容、发布、账号、用量、雷达等 API） |
| `web/frontend/` | React 19 + TypeScript + Vite 前端（package name `follvkit-frontend`） |
| `skills/builtin/`、`skills/shared/` | 内置技能与共享脚本；技能元数据文件为 `FollvKit-META.md` |
| `agents/workspace/` | 注入各 Agent 底座的 `AGENTS.md` / `SOUL.md` 模板 |
| `agents/tool-budget/` | 预算插件 `follvkit-tool-budget` / `@follvkit/tool-budget` |
| `outputs/`、`output/`、`输出/` | 用户内容与运行数据（三个目录同时存在，不要合并/删除） |
| `profiles/` | 账号画像（用户数据，不做品牌全文替换） |
| `config/` | 平台、雷达、技能适用性等本地配置 |
| `docs/rename/` | 改名迁移记录、验收报告、剩余旧名清单、浏览器存储恢复 |

## 品牌与命名规则

- 产品展示名：`FollvKit`；Python 包/CLI：`follvkit`；环境变量前缀：`FOLLVKIT_`。
- 前端包名：`follvkit-frontend`；内容元数据：`.follvkit.json`、`.follvkit-content.json`；技能元数据：`FollvKit-META.md`。
- OpenClaw profile：`follvkit`；默认状态目录：`~/.openclaw-follvkit`；浏览器登录状态：`~/.follvkit-browser-profiles`。
- 新代码不要引入旧品牌字串（`Easel` / `EASEL_` / `easel_`）。旧字串只允许出现在：
  - `scripts/migrate_to_follvkit.py`、`scripts/migrate_to_rilooo.py` 等一次性数据迁移工具及其测试；
  - `web/frontend/src/lib/browserStorageMigration.ts`、`tests/frontend/browserStorageMigration.test.mjs`、`scripts/browser_storage_migration.js`、`web/frontend/index.html` 的主题兼容段；
  - `docs/rename/`、`docs/history/`、`CHANGELOG.md`、`docs/ACKNOWLEDGMENTS.md`、第三方 `NOTICE`/`LICENSE`、上游 URL、用户原始内容，以及仓外的历史过程记录归档（若存在）。
- 保留版权与来源：`LICENSE`、`docs/ACKNOWLEDGMENTS.md`、`docs/UPSTREAM-NOTICES.md`、各技能 `FollvKit-META.md` 里的作者/许可/上游链接不得删除或改写为 FollvKit。
- 第三方名称（OpenClaw、Codex、OpenCode、DeepSeek Harness、Hermes、Claude、各平台名）不改。

## 数据与迁移纪律

- 用户内容（`outputs/`、`output/`、`输出/`、`profiles/`、`outputs/_sessions/`、历史日志）不做品牌全文替换；只允许迁移元数据文件名与已知路径字段。
- 不得读取、打印或提交真实用户数据与凭据（`.env`、`outputs/`、`profiles/`、`config/trend-*`、`~/.openclaw-follvkit`、`~/.follvkit*`）。测试、截图与验证使用隔离副本、临时 HOME、临时端口与合成数据。
- 浏览器键从 `easel*` 迁移到 `follvkit*` 由一次性模块完成，不要要求用户清空浏览器数据。
- 任何数据迁移都必须可 dry-run、可回滚、幂等、冲突不覆盖。
- 发布相关功能默认只做 mock / dry-run；真实发布、付费模型调用、账号状态修改必须取得用户明确同意。
- 不要用上游 clone 覆盖本仓库未提交修改，不重写 Git 历史，不提交被 `.gitignore` 忽略的本机数据。

## 上游署名与许可

- 上游归属：`ZJU-REAL/Easel`，Apache-2.0，见 `docs/UPSTREAM-NOTICES.md` 与 `LICENSE`。
- 第三方技能、组件与机构标识的来源、作者、许可与链接保留在 `docs/ACKNOWLEDGMENTS.md`、`skills/builtin/*/FollvKit-META.md`、第三方 `LICENSE`/`NOTICE` 与 `assets/readme/logos/`，不得改写为 FollvKit。

## 相关文档

- `PROJECT_IDENTITY.md`：项目身份、页面 key 与运行时结构。
- `docs/UPSTREAM-NOTICES.md`：上游来源、版权、第三方名称。
- `docs/rename/FollvKit-改名验收报告.md` 与 `docs/rename/remaining-references-follvkit.json`：改名结果与逐条旧名残留说明（路径已脱敏）。
