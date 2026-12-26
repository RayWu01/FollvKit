> 历史迁移文档（2026-12-09 执行）：本文件是当时交给执行代理的改名规格。
> 执行结果、未完成项与回滚方式见同目录 `Rilooo-改名验收报告.md`。
> 文中的旧名称与旧路径是迁移说明的一部分，不应作为当前开发身份。

> **2026-12-09 品牌大小写更正**：产品展示名统一为 **Rilooo**；本文件按更正后的显示名记录。技术标识保持约定：Python 包/CLI `rilooo`、环境变量前缀 `RILOOO_`、目录路径 `.../RILOOO`。

# Rilooo 本地项目改名执行指南

> 交付给 DeepSeek harness：这是执行任务，不只是修改建议。按阶段完成迁移、验证和交接。可用执行计划技能时按其逐项执行；不依赖特定厂商的子代理工具。禁止在未验证时宣称彻底完成。

**目标：** 将当前二次开发的工作台统一为 Rilooo，保留全部现有功能、数据和用户修改，使后续开发只有一个明确的项目根目录与品牌身份。

**架构：** 原地逻辑改名，配套一次性数据迁移；最后切换物理目录和外部启动入口。产品代码不长期维护双品牌。版权来源、不可改写的历史与迁移记录设精确例外。

**技术栈：** Python ≥3.10、setuptools、FastAPI、React 19、TypeScript、Vite 8；支持 api/openclaw/opencode/codex/dsh/acp/hermes 执行引擎。

**需求依据：** 用户已确定新名字 Rilooo；要求彻底更新本地项目，避免继续优化时误认项目。此文件就是本次改名的规格与执行计划；未授权购买域名、发布网站、创建远端仓库或向上游推送。

## 1. 名字与边界（所有阶段共同遵守）

| 用途 | 唯一新值 |
|---|---|
| 产品展示名 | `Rilooo`（末尾三个 O） |
| Python 分发包、import 包、CLI | `rilooo` |
| 环境变量前缀 | `RILOOO_` |
| 项目目录 | `<旧项目根>` |
| Python 包目录 | `RILOOO/rilooo/` |
| 前端 package name | `rilooo-frontend` |
| 技能元数据文件 | `Rilooo-META.md` |
| 内容元数据 | `.rilooo.json`、`.rilooo-content.json` |
| 项目专用 OpenClaw 默认状态目录 | `~/.openclaw-rilooo`（原有显式自定义目录另行核对） |
| 项目自有预算插件 | `rilooo-tool-budget`、`@rilooo/tool-budget` |
| 产品自有日志、事件、缓存键 | 按原分隔符将前缀统一为 `rilooo` |

域名还没有确定或购买，不得把 rilooo.com、rilooo.ai 写成已上线官网，不得将旧上游 GitHub 地址机械替换成不存在的新仓库。

“彻底”的可验收定义：**日常界面、运行代码、活动配置、启动入口、包名、当前开发文档不再使用旧产品身份。** 不等于删除上游版权，也不等于篡改用户作品、历史聊天、Git 历史或审计记录。

原项目为 Apache 2.0。保留 LICENSE 及适用的版权、署名、NOTICE（如存在），保留第三方组件自身许可。在 `docs/UPSTREAM-NOTICES.md` 集中说明源自 `ZJU-REAL/Easel`，保留真实来源链接；若文件头依法需要保留署名，就在原处保留并标记本地修改。不得声称从零原创。原作者姓名、第三方产品名 OpenClaw/Codex/DeepSeek 等不改为 Rilooo。正式条款：https://www.apache.org/licenses/LICENSE-2.0

## 2. 已核实的本地情况（2026-12-09，执行时重新确认）

- 当前源码根是 `<旧项目根>`，不是它的父目录，也不是旁边的 `实验台`。
- `git status` 有大量已修改、删除与未跟踪文件。不得 reset、clean、checkout 覆盖，不得重新下载上游替代本地。
- `pyproject.toml` 当前分发名为 easel，入口为 `easel.cli:main`，包发现 include 为 `easel*`。
- `web/frontend/package.json` 当前 name 为 frontend，有 build/lint 脚本；不要假设有 npm test。
- `.env` 存在。本指南未读取其密钥；迁移只改变量名及确认属于本项目的路径，不得输出变量值。
- `output`、`outputs`、`输出`、`profiles` 同时存在，不能合并、删除或仅迁移其中一个。
- 已找到 `.easel.json`、`.easel-content.json`、`EASEL-META.md`、浏览器 `easel_theme`、`easel-skill-runs:*`、`easel-storyboard-content` 和事件 `easel-before-page-change`。
- `easel/harnesses/store.py` 使用 `.openclaw-easel` 默认目录；执行引擎设置实际保存于 `outputs/_harness/config.json`，会话还有 native_id 绑定。
- `scripts/gateway.sh` / `.ps1`、`setup.sh` / `.ps1`、agents 同步和预算插件均涉及旧标识。
- 父目录有旧品牌命名的评审/设计文件；`docs`、`实验台` 内的 Markdown/HTML 也引用旧名称。实验台是辅助原型，不是第二份生产项目。
- 当前 README 记录默认 Web 地址 `http://localhost:7860`。保持现有实际端口及浏览器 origin，避免同时改名和改地址造成登录、缓存失效。

## 3. 优先复查的风险

1. 只改源码却未重装 Python 包，命令仍启动旧目录。
2. 元数据文件或浏览器存储键改名后，界面看似数据清空。
3. 外部 harness 仍绑定旧 cwd、会话或权限目录，修改到旧副本。
4. 直接移动虚拟环境，导致 console script 的绝对 shebang 失效。
5. 机械替换用户文章、远端资源 URL 或第三方标识，造成内容损坏或失效。

## 4. 阶段 A：盘点、备份、基线

- [ ] 读取执行范围内适用的 AGENTS.md；先确认 `pwd` 和 `git rev-parse --show-toplevel`。
- [ ] 记录 git 状态与差异，不输出密钥；盘点隐藏文件、软链接、忽略文件和外部引用。不要把仅 Git patch 当成完整备份。
- [ ] 在生产根之外建立带时间戳、受限权限的备份，保存未跟踪文件、配置、用户数据、Git 元数据及项目专属外部状态。记录恢复步骤并抽样验证；不要把备份提交到 Git。
- [ ] 记录现有解释器、pip editable 安装路径、CLI 实际位置、端口、进程 cwd、运行引擎和会话状态；识别执行当前改名任务的 harness 本身是否依赖旧目录。
- [ ] 运行现有测试和前端构建作为基线，记录原有失败，不要求先修复与改名无关的缺陷。先检查测试的外部副作用；禁止以回归验证为由真实发布内容或付费调用模型。
- [ ] 只输出命中文件与变量名的盘点报告，秘密文件不输出命中整行。按“产品代码/当前配置/用户内容/法定署名/历史/构建物”分类。

安全盘点示例（路径以实际为准；不是替换命令）：

```bash
cd '<旧项目根>'
git status --short
rg --files --hidden -g '!.git/**' -g '!node_modules/**' -g '!.venv/**' -g '!**/node_modules/**'
rg -l -i --hidden 'easel' . -g '!.git/**' -g '!**/node_modules/**' -g '!**/.venv/**' -g '!**/dist/**' -g '!**/.env*'
```

另做大小写不敏感的文件名扫描，以及旧根目录绝对路径扫描。上述排除项必须单独登记检查，不能据此宣称全项目零残留。

## 5. 阶段 B：源码、构建与 CLI

主要文件：`pyproject.toml`、`easel/`、`web/app.py`、`conftest.py`、`tests/`、`scripts/`、`setup.sh`、`setup.ps1`、`examples/`。

- [ ] 将 Python 包目录改成 `rilooo/`；更新 imports、动态 import、模块字符串、subprocess 参数、测试 monkeypatch 目标、setuptools 配置。
- [ ] 分发名及命令改为 rilooo，入口改为 `rilooo.cli:main`，包发现改为 `rilooo*`；更新 `python -m rilooo`、安装帮助、错误提示、日志 logger 名。
- [ ] 更新所有产品自有环境变量的读写两端与白名单：`RILOOO_ROOT`、`RILOOO_AGENT_RUNTIME`、`RILOOO_<NAME>_BIN`、模型、网关、发布等，不漏子进程环境传递和 shell/PowerShell。
- [ ] 更新 `agents/tool-budget/package.json`、`openclaw.plugin.json`、注册代码、插件 allow/entries、验证脚本；避免旧插件和新插件同时加载。
- [ ] 技能 `EASEL-META.md` 改为 `Rilooo-META.md`，同步更新 `skill_library.py`、审计/验证工具、技能目录索引和测试；不要改第三方包本名。
- [ ] 前端 package 与 lockfile 根信息同步；不无故升级依赖。最终目录确定后重建环境/重装 editable 包，不能直接假设移动的 .venv 可用。旧 egg-info、pycache、dist 等在确认可再生后定向清理重建，禁止广泛递归删除。
- [ ] 补充有意义的回归测试：新 CLI/import 工作、新 env 生效、插件与技能元数据被发现；不通过删除测试来获得通过结果。

## 6. 阶段 C：持久化数据迁移（先做迁移器，再切换）

主要文件：`rilooo/content_workspace.py`、`run_store.py`、`harnesses/store.py`、`openclaw_workspace.py`、`installation.py`、元数据读写模块、`scripts/migrate_outputs.py`、前端缓存读写模块。

- [ ] 建立一次性迁移工具，支持 dry-run、显式 apply、日志脱敏、冲突报告与回滚；相同迁移执行两次不应重复创建或损坏数据。
- [ ] 迁移 `.env` 变量名，保留原值、注释和权限；新旧变量同时存在且值不同时不得静默选边。
- [ ] 停止本项目相关写入后再迁移磁盘数据；包括所有输出目录的 `.easel.json` / `.easel-content.json`、项目专属状态目录、配置内绝对路径、软链接目标。
- [ ] JSON/数据库按 schema 更新已知身份和路径字段，保留作品标题、正文、ID、时间戳、历史聊天及第三方 URL。SQLite 等如存在需事务和备份，不能对二进制做文本替换。
- [ ] 新旧目标文件均存在时逐项比较并报告冲突，不覆盖。迁移前后核对记录数、内容文件哈希、引用完整性、会话 native_id 和运行引擎；路径参与哈希的索引须一致重建。
- [ ] 浏览器存储在相同 origin 先迁移再删除旧键，包含 localStorage、sessionStorage，盘点 IndexedDB/cookies/service worker/cache（如存在）。新键已有值时保留新值并报告，JSON 损坏时提供恢复途径。
- [ ] 浏览器迁移在主题初始化前处理 `easel_theme`，同时更新页面缓存、技能运行记录及事件发送/监听两端。不能要求清空所有浏览器数据来“完成改名”。
- [ ] 浏览器旧键读取逻辑仅放入有截止条件的一次性迁移模块；旧字串只允许在该模块/迁移测试内。当前浏览器数据迁移成功后移除正常运行包中的迁移逻辑，保留独立恢复工具。其他未迁移浏览器明确列为未完成，不谎称零残留。
- [ ] 测试覆盖：仅旧数据、仅新数据、新旧冲突、损坏数据、重复执行、中断恢复、权限不足；任何失败都不能让原数据消失。

## 7. 阶段 D：界面、资产和 Agent 身份

主要文件：`web/frontend/index.html`、`src/App.tsx`、Sidebar/Onboarding/Settings/ErrorBoundary 等组件、`src/lib/`、`src/pages/`、`assets/`、前端 public/static 资源、`agents/workspace/AGENTS.md`、`SOUL.md`、各 harness 工作区注入模板。

- [ ] 全部展示统一 Rilooo：标题、菜单、帮助、错误、空状态、通知、导出默认名、下载名、alt/title/aria-label、页面元信息、API 文档标题。
- [ ] 图标引用 `easel-icon-transparent.png` 等同步改名并检查真实图像内容；旧 Logo、文字水印不能只改文件名。无新 Logo 时用简洁 Rilooo 字标，不借用第三方品牌。
- [ ] 修正所有 harness 的系统提示、工作区说明、工具描述、cwd 与根路径注入，尤其 `harnesses/workspace.py`、`rpc.py`、`dsh.py`、`discovery.py`；共享外部底座的名称和账户不改。
- [ ] 重建技能同步产物，查明 `easel-profiles` 等链接的创建与消费位置并同步迁移；不能修改本项目外所有 OpenClaw/Codex 工作区。
- [ ] 浏览器实测亮暗主题、首页、内容工作区、素材、选题、雷达、账号、发布队列/日历、设置、用量、错误状态；检查标签页和图标是否仍缓存旧资源。

## 8. 阶段 E：目录切换与后续开发防混淆

- [ ] 这是最后的运行切换点：先保存修改与会话交接，停止本项目进程，保证有可独立执行的恢复路径，再将 `Easel/` 改为 `RILOOO/`。如果当前 harness 依赖旧 cwd，分两次会话完成，不能边运行边假定移动安全。
- [ ] 不保留两个可运行生产副本，不保留常驻旧目录软链接或旧 CLI 别名。回滚备份放在明确标识的归档位置，不能作为默认开发入口。
- [ ] 核对 launchd/plist、登录启动项、桌面脚本、shell alias、编辑器 workspace、任务调度、终端工作目录、harness 信任/权限路径、应用中的项目关联。只修改确认指向此项目的条目，权限受限项在最终报告列明。
- [ ] 新建根目录 `AGENTS.md`（如存在则合并）和 `PROJECT_IDENTITY.md`：产品 Rilooo、唯一根目录、Python 包/CLI、启动/测试命令、当前功能地图、上游来源文档位置、禁止回退到旧副本。
- [ ] 父目录增加简短 `Rilooo-项目入口.md`，明确唯一源码路径和实验台用途，避免下个 agent 误入原型目录。
- [ ] 更新父目录两份旧名称评审文件的文件名及活动引用、父级 docs 和实验台索引；历史截图和旧备份保留为历史证据，移出当前产品展示入口并注明日期，不篡改原始历史。
- [ ] Git remote 的上游链接不得伪造替换。明确标记 upstream 来源与推送目标；未提供自己的远端时不配置新 origin、不推送，避免把本地二创误发给上游。
- [ ] 更换项目目录后重新绑定本地应用/编辑器项目入口；无法操作的外部入口要给出精确人工步骤，不宣称已处理。

## 9. 阶段 F：验收命令与运行证据

在最终根目录和实际项目解释器下执行。安装依赖按已有锁文件/安装流程，不重跑会重置用户配置的向导。

```bash
cd '<旧项目根>'
python -c "import rilooo; print(rilooo.__file__)"
python -m pip show rilooo
rilooo --help
python -m rilooo --help
python -m pytest tests/
```

前端：在 `web/frontend` 运行 `npm run build`、`npm run lint`；检查 `tests/frontend` 现有执行器和 README 后按真实命令运行 Node 测试，不凭空写 npm test。有既存失败时给出基线对比，不能把未执行标为通过。

- [ ] `rilooo` 实际命令位置、import 文件路径、运行进程 cwd 都指向新根，旧 `easel` 命令不再指向本项目；如属于其他安装，不擅自卸载。
- [ ] 使用 `rilooo web` 启动并访问原有 origin，确认全新安装与既有数据升级两种路径均可运行。
- [ ] 核对内容、画像、素材、账号配置、会话、模型设置、日历/队列、技能索引、用量统计迁移前后数量与可访问性。发布功能仅做 mock/dry-run，不真实发布。
- [ ] 以测试夹具验证 DeepSeek harness 的 cwd、环境变量、续聊绑定和工具路径；实际模型测试若需要费用另列，不能假装已测。
- [ ] 独立验证预算插件、网关启动和技能同步；确保没有重复启动旧实例。
- [ ] 重新扫描源码文本、文件名、配置键、绝对路径、构建后的 JS/CSS/HTML、网页 DOM、截图与外部启动配置。

生成 `docs/rename/remaining-references.json`，每条旧名称命中都记录路径、位置、类别、理由，不包含秘密。允许例外仅为：法定署名/来源、只用于迁移的工具与测试、不可篡改的历史/用户原始内容、生产目录外回滚备份。不能把整个源码目录或整份 README 加入白名单。品牌展示和正常运行逻辑的未解释命中必须为零。

本指南本身包含旧名称用于迁移说明，完成后移入 `docs/rename/` 并登记为历史迁移文档，不作为日常开发身份说明。

## 10. 最终交付与完成条件

提交给用户：

1. 唯一新根路径、打开入口、启动命令、当前运行地址。
2. 分阶段变更清单和迁移统计；密钥、cookie、token 不出现在报告中。
3. 测试命令、实际结果、基线已有失败和仍未覆盖的能力。
4. 旧名称残留清单及逐条保留理由；不能只说“全局替换完成”。
5. 外部入口更新结果、没有权限处理的项目与准确操作步骤。
6. 备份位置、恢复命令与已验证的恢复范围。

建议输出 `docs/rename/Rilooo-改名验收报告.md`。如未完成浏览器数据迁移、目录切换、外部入口更新或关键回归，状态必须写“部分完成”，明确阻塞项。**没有证据，不承诺绝对无残留或功能绝对无回归。**

##
