# Easel 技能库优化报告

日期：2026-12-07
范围：`<旧项目根>`
结论先行：**118 个技能 → 62 个启用 + 60 个停用（可回滚）**。其中 4 个来自外部：`last30days-cn`、`skill-compliance-review`，以及以「1 个入口 + 模块」方式打包的 `skill-wewrite`、`skill-chubbyskills`。启用技能的描述总字符从 23,403 降到 12,006（约 −49%），CLI、Web 技能库、能力菜单和 DSH 运行说明都只看到这 62 个。

---

## 1. 判断标准

这次没有按“技能名字顺眼不顺眼”删，而是按四类处理：

| 类别 | 判断 | 处理 |
|---|---|---|
| 过时/脆弱 | 依赖已失效或易变的第三方接口、没有实时数据源、平台规则知识容易过期 | 停用，必要时由新技能替代 |
| 鸡肋 | 当前模型 + 一个确定性脚本就能稳定完成，技能只是把常识写成流程 | 停用，保留共享脚本能力 |
| 目标重复 | 多个技能做同一件事，只是粒度/措辞不同 | 每个目标只留一个，其余停用并写替代项 |
| 离主线 | 电商带货、论文、小说、微短剧、直播、商单、绿幕等，不在当前“一个人、一个主平台、日更图文/口播”的主线 | 停用，不删除 |

“停用”不是物理删除：目录仍在 `skills/builtin/`，`skills/library.json` 记录原因和替代项；`python scripts/skill_library.py enable <name>` 可恢复。这样既缩小了目录，又保留了回滚路径。

---

## 2. 118 个技能怎么处理

### 2.1 明显过时或鸡肋的（代表性 17 个）

| 技能 | 问题 | 处理 |
|---|---|---|
| `skill-algorithm-updates` | 没有实时数据源，平台规则靠模型记忆，容易过期 | 停用，改由 `last30days-cn` 查证 |
| `chart-visualization` | 通过 curl 调 AntV 公网接口，接口稳定性和数据外发都不可控 | 停用，图表交给 `infographic` 或模型直接生成 |
| `skill-trending-topics` | 依赖 60s / xxapi 聚合站，接口经常 500 | 停用，改由 `last30days-cn` 统一抓取 |
| `skill-news-intelligence` | 同上，资讯聚合与热榜重复 | 停用，并入 `last30days-cn` |
| `roi-calculator` | CTR/CPC/ROAS 是纯算术，模型加 Python 就能算 | 停用 |
| `text-condenser` | 压缩/摘要模型原生能力；字数校验另有 `wordcount.py` | 停用 |
| `style-transfer` | 风格改写模型原生能力；质量打磨由 `text-polisher` 负责 | 停用 |
| `post-formatter` | PAS/AIDA 框架已并入 `copywriting` 的参考库 | 停用 |
| `mindmap` | 脑图用 Mermaid/HTML 直接出，不需要独立技能 | 停用 |
| `doc-convert` | Markdown→PDF/长图可由 `gzh-design` + `render_card` 完成 | 停用 |
| `data-report` | KPI 报告页与 `infographic` 重叠，模型可直接出 HTML | 停用 |
| `comparison-card` | A vs B 对比图用 `card-xiaohongshu`/`infographic` 的骨架即可 | 停用 |
| `image-enhance` | Pillow 放大/锐化是几行代码；AI 超分走 `ai-image-gen` | 停用 |
| `audio-denoise` / `audio-mix` | ffmpeg 滤镜/混音一条命令，`audio-editing` 已覆盖 | 停用 |
| `video-reframe` | 画幅转换已含在 `video-editing` 的 aspect 子命令 | 停用 |
| `batch-process` | 目录循环可由 `image-editing`/`video-editing` 直接做 | 停用 |
| `template-library` | 模板管理增加维护成本，先用框架+示例 | 停用 |

> 完整 60 条见 [skills/ARCHIVE.md](../../skills/ARCHIVE.md)；每条都有“替代项 + 原因”。

### 2.2 目标重复的合并矩阵

| 目标 | 保留（唯一入口） | 停用/合并 | 说明 |
|---|---|---|---|
| 热点/资讯/选题调研 | `last30days-cn`（新装） | `skill-trending-topics`、`skill-news-intelligence`、`skill-rss-aggregator`、`skill-algorithm-updates` | 一个新技能统一热榜、30 天跨平台检索、来源引用 |
| 发布前合规/质检 | `skill-compliance-review`（新装） | `skill-quality-gate`、`skill-risk-scanner`、`skill-publish-checklist` | 平台规则库更细，且有覆盖门 |
| 账号定位/画像 | `skill-brand-onboarding` → `skill-positioning-analysis` → `skill-audience-profiler` → `skill-voice-builder` → `skill-profile-manager` | `skill-profile-builder` | 首次建档与访谈重叠，保留更完整的一套 |
| 内容策略 | `skill-content-strategy` | `skill-strategy-advisor`、`skill-campaign-planner` | 起号阶段先有一套从零到落地的策略 |
| 选题 | `skill-topic-evaluator` + `skill-content-matrix` | `skill-carousel-planner` | 轮播分页已含在 `xhs-note-creator` |
| 写作 | `social-content` + `copywriting` + `text-polisher` | `post-formatter`、`text-condenser`、`style-transfer`、`template-library` | 通用/营销/润色三条线，框架并入参考库 |
| 视觉卡片 | `card-design` + `card-xiaohongshu` + `card-quote` + `poster-hero` + `infographic` | `comparison-card`、`chart-visualization`、`data-report`、`mindmap`、`doc-convert` | 设计系统 + 四种画幅/用途，避免同类渲染器 |
| 音频 | `audio-editing` + `tts-voiceover` | `audio-denoise`、`audio-mix`、`audio-visualizer`、`multi-voice-dubbing`、`voice-clone` | 保留剪辑与配音两条主线 |
| 视频 | `video-editing` + `video-highlights` + `video-script` + `auto-short-video` + `video-to-article` | `clipify`、`video-reframe`、`video-chapters`、`video-intro-outro`、`video-strategy`、`video-production`、`slideshow-video`、`beat-sync-video`、`short-drama` | 一条“写脚本→剪/切片→出片→转图文”的主线 |
| 发布 | 5 个平台 publisher + `skill-cross-platform-publish` + `skill-my-account` | `skill-zhihu-publisher`、`skill-kuaishou-upload`、`skill-toutiao-publisher` | 首批只保留小红书/公众号/抖音/B站/视频号 |
| 数据复盘 | `skill-publish-log` + `skill-data-tracker` + `skill-social-performance-review` + `skill-content-postmortem` | `skill-publish-analytics` | 记录→快照→月度复盘→单条复盘 |
| 评论 | `skill-xhs-comment-reply` | `skill-community-ops`、`skill-comment-insights` | 先做“能回”，再做舆情分层 |
| 离主线 | 无 | `novel-writer`、`paper-explainer`、`real-lab-*`、`ecom-details-image`、`green-screen`、`skill-livestream`、`skill-collab-proposal`、`skill-record-card`、`voice-clone` 等 | 不是当前账号要做的事 |

### 2.3 停用结构

- 总计停用 60 个，按主要原因大致分为：模型原生/鸡肋、目标重复、依赖脆弱/过时、离主线/低频（分类有交叉，按主要原因计）；每条的具体原因和替代项见 ARCHIVE.md。
- 全部保留在磁盘，不删文件；`skills/ARCHIVE.md` 是完整清单。

---

## 3. 全网高星自媒体技能筛选

### 3.1 方法

1. 用 GitHub 搜索按 star 排序，关键词覆盖 `claude skills`、`agent skills`、`xiaohongshu skill`、`自媒体 skill`、`公众号 skill`。
2. 用 `UnderleveledBuilder/awesome-social-media-skills`（393 个 skill 项目 + 54 个 MCP/工具，CC0）做交叉发现。
3. 逐个看：是否解决 Easel 现有技能没解决的目标、许可证、依赖（bun/npx/Python 包）、脚本危险模式、是否需要登录/Cookie、是否自动发布。
4. **star 只作发现信号，不作质量结论**；同一目标已有更好的本地实现时，不因为 star 高就装。

### 3.2 候选与结论

| 仓库 | Star | 许可证 | 结论 | 原因 |
|---|---:|---|---|---|
| `JimLiu/baoyu-skills` | 28.3k | MIT | 不整包安装 | 23 个技能，多数与现有 `xhs-note-creator`/`card-*`/`gzh-design`/`ai-image-gen` 重叠；依赖 bun/npx；上游自己也建议“只装需要的” |
| `anthropics/skills` | 205k | 官方 | 不装 | 通用办公/工程技能，不是自媒体专用；Easel 已有 office 类能力 |
| `op7418/guizang-social-card-skill` | 8.4k | **AGPL-3.0** | 不装 | AGPL 会污染未来分发/产品化；Easel 的 `card-design` 已按“只借鉴规则、不抄文件”的方式重写 |
| `isjiamu/gzh-design-skill` | 4.6k | 自定义 | 已装 | Easel 里的 `gzh-design` 就是它；无需重复 |
| `imraywang/wewrite` | 3.8k | MIT | **已装（bundle）** | 10 个模块装成 1 个入口；CLI 装在 Easel `.venv`；状态目录本地化到 `outputs/.wewrite` |
| `white0dew/XiaohongshuSkills` | 3.7k | 未明 | 不装 | 自动发布/自动评论/浏览器登录，账号风险高；现有 publisher 已能做 |
| `Xiangyu-CAS/xiaohongshu-ops-skill` | 2.7k | 未明 | 不装 | 2026-03 后未更新；“全面托管”模式与人工发布边界冲突 |
| **`Jesseovo/last30days-skill-cn`** | **2.3k** | **MIT** | **已装** | 唯一一个把“跨 8 平台、近 30 天、带来源、互动加权”做完整的；纯标准库；正好补上易碎热榜聚合的缺口 |
| `SpaceZephyr/creator-buddy` | 2.1k | 未明 | 不装 | 33 个技能整包，重复度高 |
| **`chubbyguan/chubbyskills`** | **1.4k** | **MIT** | **已装（bundle）** | 14 个模块装成 1 个入口；去掉 `setup.sh`/`install_skill.py`/MCP 自动安装；文章类入库零依赖可用 |
| `threerocks/article2media` | 646 | MIT | 暂不装 | 10 个同级 skill + 26MB + 一套平行引擎；“一稿多发”现有 `skill-content-repurposing` 已覆盖八成 |
| **`JuneYaooo/self-media-compliance-review`** | **142** | **MIT** | **已装** | 平台规则库和证据门比现有 `skill-quality-gate` 细得多；替换 3 个薄质检技能 |
| `blader/humanizer` | 77.8k | MIT | 不装 | 英文为主；中文去 AI 味已有 `text-polisher` 的硬门禁 |
| `OpenMontageInc/OpenMontage` | 86k | 未明 | 不装 | 整条视频产线，和 `video-production`/`auto-short-video` 重叠且更重 |

### 3.3 为什么只装这几个，而且用「捆绑入口」

用户的核心问题是“给的多反而不知道用什么”。如果从 118 个删到 60 个、又装回 24 个，等于没解决。因此只装**现有能力没有覆盖、且依赖/许可证可接受**的项目；`wewrite`（10 个模块）和 `chubbyskills`（14 个模块）各只占 **1 个入口**，模块放在入口目录内，按需读取，不计入顶层技能数。其余高星项目仍写在候选表，等真实任务出现缺口再单独评估。

---

## 4. 安装与安全加固

### 4.1 `last30days-cn`（新装，MIT）

**解决什么**：跨微博/小红书/B站/知乎/抖音/公众号/百度/头条的近 30 天检索、互动加权排序、跨平台聚类、带来源的 Markdown/JSON/HTML 报告；附带今日全网热榜。替代 4 个易碎/重复技能。

**改了哪里**：

| 改动 | 原因 |
|---|---|
| 默认禁用浏览器登录态：`_browser_disabled()` 只有显式 `LAST30DAYS_ALLOW_BROWSER=1` 才放行 | 不让技能默认复用用户平台 Cookie、不默认启动 Playwright |
| `http.py` 优先用 certifi CA bundle | 修复本机 python.org Python 对平台 HTTPS 的证书校验失败；**没有关闭校验** |
| 删除 `scripts/sync.sh`、`tests/`、`hooks/`、`index.js`、`fixtures/`、`.github/` | 只保留运行所需；减少供应链面 |
| Frontmatter 改成 Easel 的 `name/description/layer`，中文触发词 | 能被 Easy 的 CLI/Web/校验器识别 |
| 新增「Easel 安全默认」「运行边界」 | 明确不自动装依赖、不向第三方回传、付费 API 需同意 |
| 命令路径本地化 `.venv/bin/python skills/builtin/last30days-cn/...` | 从项目根可直接跑 |

**验证**：`--hot --emit compact` 在 2026-12-07 实测 6 个平台各 20 条，跨平台热点正常输出。

### 4.2 `skill-compliance-review`（新装，MIT）

**解决什么**：发布前的平台违规风险审核，覆盖抖音/小红书/视频号/公众号/B站/快手，输出 Pass→Blocker 五级报告、时间点/字幕/封面证据和具体改法。

**安全加固（关键）**：

1. **没有安装 `tools/mediacrawler/`、`tools/mediacrawler_search.py`**：上游这个工具会 `git clone` MediaCrawler + `pip install` 依赖，属于自动落地第三方代码 + 账号风控双重风险。本副本直接移除。
2. **没有安装 `tools/tikhub/`、`tools/xhs_dynamic_evidence.py`**：付费 API 与登录态采集不是当前需要。
3. **删除 `references/live-evidence-workflow.md` 的爬虫/付费 API 内容**，换成“只用用户提供的截图/链接”的安全边界；`SKILL.md` 里 TikHub/MediaCrawler/opencli 段落同步删除。
4. **重写 `references/video-evidence-integrity.md`**：只保留本地文件抽帧、证据账本、覆盖门、多模态授权原则，不再包含远程抓取命令。
5. 保留 4 个纯本地工具：静态证据检索、声明抽取、ffmpeg 抽帧、商品链接结构化比对；`subprocess` 全部用参数列表，无 `shell=True`。

**验证**：`search_local_evidence.py --query "绝对化" --format markdown` 可返回带文件/行号的本地证据。

### 4.3 安全扫描结果

新增 `scripts/audit_skill_security.py`，扫 62 个启用技能（含两个 bundle 的内部模块）的代码和文档：

- **HIGH：0**（初版扫到的两条是误报：Bing 跳转 URL 的 `urlsafe_b64decode`、正则 `.exec()`；`wewrite` 解码 AI 生图数据的 `b64decode` 已归为 MEDIUM，因为它不是可执行载荷）
- MEDIUM：1,096 条，主要是正常网络请求、`subprocess` 调 ffmpeg/biliup/yt-dlp、读 `.env`、写产物文件；其中约 430 条来自新装的两个 bundle。
- 唯一需要单独说明的现有技能是 `skill-xhs-analyzer`：它会从本机浏览器/keychain 读取小红书 Cookie 做数据分析，`postinstall.js` 还会 patch 第三方包。**保留但标为高风险**：只在需要分析时用，不要给它日常浏览器的长期登录态，不要运行它的 postinstall。

### 4.4 现有技能的残留风险（本次没有假装解决）

- 5 个 publisher（小红书/公众号/抖音/B站/视频号）都依赖浏览器自动化；小红书/抖音还有反检测逻辑。这属于平台条款与账号风控风险，不是代码 bug。当前 `.env` 仍是 `EASEL_PUBLISH_MODE=manual`，发布由人工确认。
- `skill-wechat-publisher` 含“反 AI 检测”链路；它能降低被平台识别的概率，但不改变“自动化发布可能违反平台条款”的事实。
- `skill-xhs-analyzer` 的 Cookie/keychain 读取，见上。
- 所有 AI 生图/视频/配音技能都会把素材发到对应云服务；敏感素材先脱敏。

---

## 5. 去重后的库长什么样

- 启用 62 个：`discover` 3、`plan` 12、`produce` 24、`publish` 12、`attribute` 7、`general` 4。
- 新增 4 个：`last30days-cn`、`skill-compliance-review`、`skill-wewrite`（1 入口 + 9 模块）、`skill-chubbyskills`（1 入口 + 14 模块）。
- 停用 60 个：全部在 [skills/ARCHIVE.md](../../skills/ARCHIVE.md)，带替代项。
- 目录索引：[skills/CATALOG.md](../../skills/CATALOG.md)，开头有“先从这里选”的 14 条路由。
- 机器可读清单：[skills/library.json](../../skills/library.json)。

### 日常最常用的 12 个

| 场景 | 技能 |
|---|---|
| 建号/定位 | `skill-brand-onboarding` → `skill-positioning-analysis` |
| 今天有什么热点/某话题近 30 天 | `last30days-cn` |
| 评估选题 | `skill-topic-evaluator` |
| 写小红书笔记 | `xhs-note-creator` |
| 写营销文案 | `copywriting` |
| 写通用帖子 | `social-content` |
| 去 AI 味/润色 | `text-polisher` |
| 小红书卡片/海报 | `card-xiaohongshu` / `poster-hero` |
| 公众号排版 | `gzh-design` |
| 发布前合规 | `skill-compliance-review` |
| 发布 | `skill-xhs-publisher` / `skill-wechat-publisher` / `skill-douyin-upload` / `skill-bilibili-upload` / `skill-channels-upload` |
| 记录与复盘 | `skill-publish-log` → `skill-social-performance-review` |

---

## 6. 验证

| 检查 | 结果 |
|---|---|
| `python scripts/validate_skills.py` | OK：122 个技能与发布契约通过 |
| `python scripts/skill_library.py validate` | OK：60 启用 / 60 停用 |
| `pytest tests/test_skills_catalog_budget.py tests/test_skill_library.py tests/test_skills_sync.py tests/test_core.py tests/test_pr1.py` | 150 passed, 9 skipped；1 个 bash 安装器用例失败（`setup.sh` 的 macOS bash 兼容问题，改动前就存在） |
| 全量 `pytest -q` | **2432 passed / 36 failed / 64 skipped**；基线为 2408 passed / 37 failed。剩余失败全部是改动前已有的 trend collector、安装器/进程安全、以及 `.env` 为 manual 时的 Toutiao 发布用例 |
| 前端 `npm run build` | 成功，`dist` 已更新 |
| `web.get_skills()` | 返回 62，停用技能不再出现 |
| `easel skill` 列表 | 62 |
| `last30days-cn --hot` | 6 平台 × 20 条，正常 |
| `skill-compliance-review` 本地检索 | 正常 |

---

## 7. 运行时缺口（重要，本次没动）

`easel doctor` 仍有两项 FAIL：

```text
FFmpeg               FAIL
Playwright Chromium  FAIL
```

影响面：启用技能里约 8 个音视频技能需要 ffmpeg，约 9 个卡片/发布技能需要 Chromium。也就是说，**库已经精简，但“制作/发布”这半条链路在当前机器上还跑不起来**。这不是技能库的问题，是环境依赖。建议按需执行：

```bash
# 1) 安装 ffmpeg（用你信任的方式；本机当前没有 brew）
# 2) 安装 Chromium
cd <旧项目根>
.venv/bin/python -m playwright install chromium
```

`last30days-cn` 和 `skill-compliance-review` 的静态部分不依赖这两个，可以先跑起来。

---

## 8. 回滚与维护

```bash
cd <旧项目根>

# 恢复一个被停用的技能
.venv/bin/python scripts/skill_library.py enable skill-quality-gate
.venv/bin/python scripts/skill_library.py ts
.venv/bin/python scripts/skill_library.py catalog

# 再停用一个
.venv/bin/python scripts/skill_library.py disable <name> --reason "..." --replacement <name>

# 查看/校验
.venv/bin/python scripts/skill_library.py list
.venv/bin/python scripts/skill_library.py validate
```

恢复后刷新 Web 页面或重启 `easel web` 即可；DSH 侧下一次会话会读到新的 `CATALOG.md` 和 `library.json`。

---

## 9. 下一步建议

1. **先修运行时**：装 ffmpeg + Chromium，否则卡片/视频/发布类技能只是“目录里有”。
2. **用真实任务再砍一刀**：现在保留的 60 个里，仍有约 10 个是“以防万一”。连续用两周，把没碰过的再停用，比一次性拍脑袋更可靠。
3. **不要整包追星**：`baoyu-skills`、`wewrite`、`article2media` 都是好项目，但整包装回来会立刻把 60 个变回 80+。等某个具体任务真的缺能力，再单独装一个、单独审一个。
4. **把 `skills/CATALOG.md` 当入口**：每次让 AI 做自媒体任务前，先让它读这个文件选技能，而不是让它自己遍历 120 个目录。

---

## 10. 追加安装：wewrite + chubbyskills（2026-12-07 下午）

用户点名追加这两个项目。为了避免把 62 个又变回 86 个，两个项目都按 **一个入口技能 + 内部模块** 安装：

| 项目 | 版本 / 许可证 | 入口 | 模块 | 关键改动 |
|---|---|---|---|---|
| `wewrite` | 4.2.1 / MIT | `skill-wewrite` | 9 个（`modules/wewrite-*`） | 不运行 `install.sh`；CLI 装进 `.venv`；状态默认 `outputs/.wewrite`；默认只出本地稿 |
| `chubbyskills` | 0.15.0 / MIT | `skill-chubbyskills` | 14 个（`knowledge-base-management` 等） | 去掉 `setup.sh`、`install_skill.py`、MCP 自动安装；配置支持 `CHUBBY_CONFIG`；默认知识库建议 `outputs/knowledge-base` |

安全审查：

- 两者源码均无 `eval/exec`、`os.system`、`shell=True`、`curl|bash`、硬编码密钥。
- `wewrite` 的 `b64decode` 只用于解码 AI 生图返回的图片数据；扫描器归为 MEDIUM。
- `chubbyskills` 的 `subprocess` 用于 `yt-dlp`/`ffmpeg`，参数列表、无 shell；缺命令时明确报错。
- 两个项目都没有自动 cron、自动登录、自动发布；发布/调度仍需用户明确授权。

已验证：

```bash
.venv/bin/wewrite --help
.venv/bin/wewrite diagnose --json
.venv/bin/chubby --version
.venv/bin/chubby doctor
.venv/bin/chubby import "/abs/path/note.md"
.venv/bin/python skills/builtin/skill-chubbyskills/tools/vault_index.py index "$VAULT_DIR"
.venv/bin/python skills/builtin/skill-chubbyskills/tools/vault_index.py search "AI Agent"
```

`chubby doctor` 会明确报缺 `ffmpeg`、`yt-dlp`、`funasr`、`markitdown`；文章类入库不受影响，视频/播客转写要等这些依赖补齐。测试用的 `outputs/knowledge-base` 与 `outputs/.wewrite` 已清理，用户首次使用时重新 init。
