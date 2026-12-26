# FollvKit SKILL 接口规范 v0.3

> 所有 FollvKit SKILL 遵循此规范。SKILL 是独立可调的原子能力单元。

## 目录结构

```
skills/
├── builtin/               五层内置 SKILL（发现/策划/制作/发布/归因），供各 Agent 底座执行
└── shared/                跨 SKILL 共享工具（脚本、配置、依赖）
```

每个 SKILL 是一个独立目录：

```
skill-xxx/
├── SKILL.md               必须 — 执行流程（精简，< 200 行）
├── references/            可选 — 领域知识（按需加载，不常驻 prompt）
│   └── *.md
├── scripts/               可选 — 可执行脚本（运行时调用，代码不进 prompt）
│   └── *.py / *.sh
└── tests/                 可选 — 测试用例
    ├── test1.prompt           输入
    └── test1.expected         期望输出（关键字匹配）
```

### 三层加载机制

| 层 | 内容 | 加载时机 | token 开销 |
|---|---|---|---|
| Metadata | frontmatter（name, description） | 常驻，用于 SKILL 路由 | 极小 |
| Instructions | SKILL.md 主体 | SKILL 被触发时 | 中等 |
| Resources | references/ + scripts/ | SKILL 执行中按需读取 | 按需 |

**核心原则：SKILL.md 只写"怎么做"，领域知识写在 references/ 里。**

### 共享工具层

`skills/shared/` 存放多个 SKILL 共用的工具脚本和配置（如 ffmpeg 封装、API client、通用模板）。SKILL 通过相对路径引用。

## SKILL.md 格式

```markdown
---
name: skill-xxx
description: >-
  用中文说明本 SKILL 做什么、用户在什么场景或用哪些说法时应触发，以及与相邻 SKILL 的边界。
layer: discover / plan / produce / publish / attribute / general
---

# SKILL 名称

> 一句话描述

## 输入

描述接受什么输入

## 输出

描述输出格式（字段说明，不写具体值）

## 执行步骤

1. 步骤（引用 references/ 下的文件获取领域知识）
2. ...

## Profile 感知

有 Profile 时怎么用，没有时怎么退
```

**frontmatter 规则：**
- 只保留 `name`、`description`、`layer` 三个常规字段，减少常驻路由上下文和无效元数据
- `description` 是 Agent 的主要触发依据，必须用中文同时写清能力、触发场景/用户说法和相邻 SKILL 边界；可使用 YAML 块标量
- `layer` 标明所属层：五个流水线层 `discover / plan / produce / publish / attribute`，外加 `general`（跨切面基础设施，如画像管理、产物管理、模板库——不属于任一流水线阶段）
- 仅在 OpenClaw 需要判断操作系统、二进制、环境变量或安装方式时，允许增加 `metadata.openclaw` 运行时清单
- 禁止 `version`、`profile_aware`、`self_developed`、普通 `metadata.trigger/impl/source`、`allowed-tools`、`tags`；来源信息放 `FollvKit-META.md`，执行约束和 Profile 行为写正文
- SKILL.md 主体控制在 200 行以内

全库校验：

```bash
python scripts/validate_skills.py
python scripts/validate_skill_commands.py
```

第一条检查 frontmatter、资源链接、输出和发布安全契约；第二条解析 Skill 中的 Python 命令，对照脚本的 argparse 定义检查路径与参数漂移。

## 调用方式

```bash
follvkit skill check-compliance -i "内容"
follvkit skill check-compliance -i "内容" -p 画像名
```

所有调用统一走 OpenClaw agent，由 OpenClaw 读对应 SKILL、按 AGENTS.md 规则自己执行。

## SKILL 同步

`agents/workspace/` 是各执行引擎共用的工作区说明。OpenClaw 用 `agents/sync.sh`
把工作区说明、`skills/builtin/` 与 `skills/shared/` 同步到其实际运行的隔离工作区；
原生 stdio 引擎按现有协议注入同一份说明，直接读取项目技能目录，不使用脚本副本。

## 用户导入技能（受管目录，RI-017 一期）

用户导入/生成的技能不写入仓库，统一落在本机受管目录：

- 默认目录：`~/.follvkit/skills/<name>/`（每个技能一个目录，含 `SKILL.md`）
- 环境变量覆盖：`FOLLVKIT_SKILLS_DIR` 覆盖受管根；`FOLLVKIT_SKILLS_BACKUP_DIR` 覆盖备份根（默认 `~/.follvkit/skills-backup`）
- 安装清单：受管根下 `installed.json`（`{"version":1,"installed":{...}}`），原子写入；损坏时 fail-safe 返回空清单与可读错误，不使服务崩溃。
- 清单记录字段：`name`、`origin`（固定 `builtin` / `imported` / `generated`）、`source`（`type` 为 `url` / `path` / `archive` / `generated`，含 `value` / `commit` / `ref`）、`version`、`license`、`installedAt`（ISO8601 UTC）、`sha256`（目录树稳定哈希，忽略 `.git` 与 `__pycache__`）、`enabled`、`layer`（`discover` / `plan` / `produce` / `publish` / `attribute` / `general`）、`description`、`draft`。
- 暂存：分析阶段写入 `<受管根>/.staging/<analysis_id>/skill/`，保留到安装或取消；`install` 与 `cancel` 后删除；`.staging` 不进入列表、清单与总览。分析元数据保存在暂存目录 `analysis.json`（默认 24 小时过期）。
- 卸载/替换备份：旧目录复制到 `<备份根>/<name>-<timestamp>/` 后再移除原目录（重名自动加序号），接口返回 backup 路径；备份不会自动删除，写失败不破坏原目录；备份根始终位于用户目录（默认 `~/.follvkit/skills-backup`），不会写入仓库目录。
- 安全边界：在线拉取（URL 来源）必须显式 `confirm_fetch=true` 才发起网络请求；只读下载并安全解压（拒绝绝对路径、`..` 路径穿越与符号链接，限制文件数与解压大小）；分析/安装只做文本读取与静态风险扫描，不执行导入内容里的脚本或命令、不自动安装依赖；风险等级 `high` 不阻止安装但报告醒目提示；内置技能与 `skills/library.json` 只读不修改。
- 关键词候选：只读取内置目录、受管记录与本机常见 skill 目录（可用 `FOLLVKIT_SKILL_CANDIDATE_DIRS` 覆盖）的 `SKILL.md` 做只读候选展示，不自动安装或复制；安装必须先按候选 `source_path` 进入分析暂存、展示报告，再由用户 `confirm`（必要时 `force`）确认。
- 本地草稿：仅生成本地可编辑 `SKILL.md` 模板（`metadata.origin: generated`、`metadata.draft: true`、`enabled=false`），不调用模型、不联网、不执行命令。
- 内置兼容：`skills/builtin/` 仅保留并启用 12 个高频精品内置技能（无停用项，`skills/library.json` 的 `disabled` 为空）；`GET /api/skills` 保留这 12 个内置技能的字段与顺序，并在其后追加启用的 imported/generated 技能。历史精简移除的 111 个冗余技能已从仓库物理删除，来源与许可致谢仍保留在 `docs/UPSTREAM-NOTICES.md`、`docs/ACKNOWLEDGMENTS.md` 与 `LICENSE`。

管理/导入 API 摘要（路径前缀 `/api`）：

| 方法与路径 | 说明 |
|---|---|
| `GET /api/skills/overview` | 受管根、总数与各来源计数、六层角色与技能分布 |
| `GET /api/skills` | 启用内置技能 + 启用的 imported/generated（新增 `origin` / `enabled` / `draft` / `version` / `license` / `source`） |
| `GET /api/skill/{name}` | 内置与受管技能详情（保留原字段，新增 `executable` / `how_to_use` / `source` / `sha256` 等） |
| `POST /api/skills/analyze` | 分析 URL / 本地路径 / 关键词线索；返回 `needs_fetch_confirm` / `candidates` / `not_found` / `analysis` |
| `POST /api/skills/install` | 确认安装暂存技能（支持 `force`、`replace` 与可选 `rename`） |
| `POST /api/skills/cancel` | 清理暂存分析 |
| `POST /api/skills/draft` | 生成本地草稿（不调模型） |
| `POST /api/skills/{name}/toggle` | 启用/停用受管技能（内置拒绝） |
| `DELETE /api/skills/{name}` | 卸载受管技能并返回备份路径（内置拒绝） |

管理接口错误响应使用 `HTTPException`，`detail` 为 `{message, code, ...}`（如 `needs_confirm`、`force_required`、`same_name_exists`、`builtin_conflict`）。

## Profile 注入

- OpenClaw 直接读取 Profile 文件夹，按 AGENTS.md 凝练后用于产出。
- 检测标记：`=== FollvKit ACCOUNT PROFILE ===`

## 产物管理

**目录布局规约**（一个内容项目 = `outputs/<主题>/` 一个目录）：
```
outputs/<主题>/
├── note.md / final.mp4 / card_1.png   成品（用户要发/读的最终文件，放项目根）
├── assets/                            中间件：frames/ clips/ 构建脚本 原始素材 草稿 重复文件
└── .follvkit.json                    唯一元数据：展示头 + 层间产物契约（隐藏）
```
- **成品放项目根、中间件进 `assets/`**：前端「内容库」据此把成品与素材分区展示。
- 项目名用人类可读主题（中文可），禁泛名（xhs/test）；测试/临时产物写 `outputs/_scratch/`。
- 任何新脚本在创建产物前必须调用 `skills/shared/scripts/output_paths.py` 的 `validate_output_path()`；系统写入需显式传 `allow_system=True`，且只能使用已注册的 `_` 路径。
- 系统状态一律 `_` 前缀目录（`_login/_publish/_analytics/_profile_build/_scratch`）；
  **内容库只展示项目目录**，忽略根目录散文件与系统目录。

### 元数据契约（`.follvkit.json`）

单一元数据文件（隐藏），由 `skills/shared/scripts/manifest.py` 读写（带 selftest），含两部分：

**① 展示头**（供前端「内容库」富展示：标题/平台/状态/封面/标签 + 成品高亮）。收尾登记：
```bash
python skills/shared/scripts/manifest.py meta --topic <主题> \
  --title "<人类可读标题>" --platform 小红书 --kind cards --status draft \
  --tags "标签1,标签2" --cover cover.png --deliverables card_1.png,card_2.png
```
`kind` 取 `article/xhs-note/video/cards/poster/audio/other`；`status` 取 `draft/ready/published`。
`meta` 为 upsert：只改传入字段、其余保留；缺省有兜底（title→topic、cover→首张成品媒体）。

**② 层间产物契约 steps[]**：纵向编排跨层时，上游产物路径与关键结论通过 manifest 结构化传递，下游无需重新推导。
```bash
# 上游每步产出后登记（失败也登记 --status failed，供断点续跑）
python skills/shared/scripts/manifest.py record --topic <主题> \
  --layer plan --skill xhs-note-creator --profile <画像> \
  --outputs script.md,brief.md --summary "3 幕结构，钩子在前 3s"

# 下游步骤前取上游最近一步作为输入
python skills/shared/scripts/manifest.py latest --topic <主题> [--layer plan]
python skills/shared/scripts/manifest.py read   --topic <主题>   # 看全链路
```

Schema：`{topic, profile, created, updated, title, summary, platform, kind, status, tags[], cover, deliverables[], steps:[{layer, skill, at, status, outputs[], upstream[], summary}]}`。
`layer` 取 `discover/plan/produce/publish/attribute/general`；step `status` 取 `done/failed`（默认 done）。契约稳定、可被任一层消费。

> 存量目录用 `scripts/migrate_outputs.py`（dry-run→apply 回填展示头，`--reorganize` 归整中间件进 assets/）收敛；测试残渣用 `scripts/cleanup_outputs.sh` 清理。

## 出站内容安全闸门（发布/评论类 SKILL 契约）

任何把文本**发到公开平台**的脚本（xhs/douyin/web_publisher/xhs_comment/zhihu_answer 等），在真发（`--exec`）前**必须**过 `skills/shared/scripts/content_guard.py` 的 `guard_or_die(...)`。**分两级**（见 `BLOCK_CATEGORIES`）：**BLOCK 级**=真·敏感信息（API key、内部 URL/域名、代理 IP、内部路径、env 名 + `.env` 真值）→ **fail-closed 退出码 7 阻止发布**；**WARN 级**=AI 措辞（由 AI 生成/OpenClaw/Claude/system prompt/大模型）与模型名（claude-*/gpt-image-2）→ 论文解读、AI 科普里可能是正常内容，**只提醒不拦截**。dry-run 全部只告警。放行硬拦须显式 `--allow-unsafe`。新增发布类脚本照此接入。

**有界编排约定**：manifest 只当**薄索引**（`summary` 一行给编排层路由 + `outputs[]` 指路径），**不复制内容**。跨层要传的东西分两类，都落 `outputs/<主题>/` 成文件，不留在对话里：
- **产物（载荷）**：脚本/图/视频/文案 → 写文件，`--outputs` 指过去，下游按路径读全文。
- **决策/意图**（基调、受众、钩子、do/don't 等不体现在产物里的）→ 写进 `outputs/<主题>/brief.md`（策划层的创作简报），同样列入 `--outputs`。

## 测试

SKILL 可带 `tests/` 目录，用低成本模型验证基本功能：
- `test1.prompt` — 测试输入
- `test1.expected` — 期望输出关键字/pattern

## 设计约束

1. **独立可调** — 不依赖其他 SKILL
2. **无 Profile 也能用** — Profile 是加持不是前提
3. **接口一致** — 输出格式稳定，可被下游消费
4. **SKILL.md 精简** — 执行流程在主文件，领域知识放 references/
5. **泛化** — 定义规则和模式，不给具体 case 示例
