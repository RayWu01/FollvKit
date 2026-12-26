# PROJECT_IDENTITY — FollvKit

## 身份

| 项 | 值 |
|---|---|
| 产品名 | **FollvKit** |
| Python 分发名 / import 包 / CLI | `follvkit` |
| 版本 | `0.3.0` |
| 源码位置 | 当前仓库根目录（`git clone` 后的 `FollvKit/` 目录） |
| Web 地址 | `http://localhost:7860` |
| 前端包名 | `follvkit-frontend` |
| 环境变量前缀 | `FOLLVKIT_` |
| 上游 | `ZJU-REAL/Easel`，Apache-2.0，见 `docs/UPSTREAM-NOTICES.md` |

## 启动与测试

```bash
cd FollvKit
source .venv/bin/activate
.venv/bin/follvkit web          # 启动工作台
.venv/bin/follvkit doctor       # 环境自检
.venv/bin/follvkit ping         # gateway 连通性
.venv/bin/python -m pytest tests/ -q
node --test tests/frontend/*.test.mjs
cd web/frontend && npm run build && npm run lint
```

## 功能地图（前端页面 key）

| 页面 | key | 说明 |
|---|---|---|
| 工作台 | `dashboard` | 今日工作、未来七天、最近编辑、运营概览；只读汇总 |
| 热点雷达 | `trends` | 多平台热点采集与快照（旧 `#/nicheTrends` 自动重定向至此） |
| 对标账号 | `watchlist` | 关注/对标账号与样本观察 |
| 爆款拆解 | `breakdown` | 两阶段拆解（阶段 A 脚本零 AI 抓取 + 阶段 B 确认后 AI 分析）、四块结论卡与只读旧版存档；旧 `#/breakdownStudio` 路由自动重定向 |
| 选题库 | `ideas` | 选题收集、筛选、栏目归类、直接建稿转内容 |
| 栏目规划 | `series` | 多账号/项目范围、栏目、储备与 AI 候选 |
| 创作（内容） | `outputs` | 内容库、文件视图、内容工作区、页内「用 Skill」、媒体库轻入口与合并后的作品工作台（实验）；旧 `#/media`、`#/studioLab`、`#/templates` 自动重定向至此 |
| 发布中心 | `publish` | 发布队列、平台发布（真实发布需人工确认）与合并后的工作台视图；旧 `#/publishLab` 自动重定向至 `#/publish/workbench` |
| 内容日历 | `calendar` | 排期与内容日历 |
| 复盘 | `review` | 单入口复盘页，页内 Tab 切换数据总览 / 作品复盘 / 复盘笔记（建设中）；旧 `#/analytics`、`#/postReview`、`#/reviewNotes` 自动重定向 |
| 对话 | `chat` | 位于「其他」，用于开放式脑暴与自由对话，支持 SSE/恢复/问答卡片 |
| 技能库 | `skills` | 技能索引、元数据、运行记录 |
| 账号 | `accounts` | 平台账号与登录态 |
| 画像 | `profile` | 账号画像（`profiles/`） |
| 模型用量 | `usage` | 位于「其他」，用量与成本统计 |

## 运行时结构

- 执行引擎：`api`、`openclaw`、`opencode`、`codex`、`dsh`、`acp`、`hermes`，设置保存在 `outputs/_harness/config.json`。
- OpenClaw 隔离 profile：`follvkit`；状态目录默认 `~/.openclaw-follvkit`；gateway 端口由 profile 哈希解析，统一由 `follvkit/gateway_endpoint.py` 计算，不要写死。
- 会话绑定：`outputs/_sessions/harness/<sha256>.json`（native_id + runtime）。
- 内容元数据：每个内容目录下的 `.follvkit.json` 与 `.follvkit-content.json`。
- 浏览器持久化：`localStorage` / `sessionStorage` 的 `follvkit*` 键；旧 `easel*` 键由一次性迁移模块处理，见 `docs/rename/browser-storage-recovery.md`。

## 边界与禁止事项

- 不得用上游 clone、reset 或 clean 覆盖本地未提交修改。
- 不得恢复旧品牌可运行副本或创建旧 CLI 别名。
- 不得把用户作品、历史聊天、Git 历史、审计记录做品牌全文替换。
- 不得真实发布内容、付费调用模型或修改账号状态，除非用户明确授权。
- 不得把上游 GitHub 地址替换成不存在的 FollvKit 仓库；不虚构仓库、官网或下载入口。

## 相关文档

- `AGENTS.md`：开发约定、旧名例外白名单与验证要求
- `docs/UPSTREAM-NOTICES.md`：来源、版权、第三方名称
- `docs/ACKNOWLEDGMENTS.md`：技能库上游项目与方法论致谢
- `docs/rename/FollvKit-改名验收报告.md`：改名结果
- `docs/rename/remaining-references-follvkit.json`：逐条旧名残留与保留理由
- `docs/rename/remaining-references.json`：历史迁移旧名清单
- `docs/rename/` 下历史迁移执行指南与验收报告：旧名作为历史证据保留
