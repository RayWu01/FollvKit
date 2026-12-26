---
name: last30days-cn
description: 中文互联网近 30 天深度调研与全网热榜：跨微博、小红书、B站、知乎、抖音、公众号、百度、头条检索真实讨论，按互动权重排序、跨平台聚类，输出带来源链接的 Markdown/JSON/HTML 报告；也可查今日跨平台热搜。当用户说“最近 30 天大家怎么说、全网热榜、今天有什么热点、某话题或产品口碑、跨平台舆情、选题调研”时使用。分钟级热搜二创用它；单条内容复盘用 skill-content-postmortem。
layer: discover
---

# last30days-cn

> FollvKit 本地副本。上游：Jesseovo/last30days-skill-cn v4.0.0-cn（MIT）。
> 安装时做了三处安全默认：默认不启动浏览器/不读取登录 Cookie、网络请求只到公开平台接口、脚本只用标准库不自动装依赖。

## FollvKit 安全默认（先读）

- **浏览器登录态默认关闭**。本副本的 `_browser_disabled()` 只有在用户显式设置 `LAST30DAYS_ALLOW_BROWSER=1` 时才允许启动 Playwright；否则一律走公开接口。需要登录态时，先向用户说明会复用其平台会话，得到明确同意再设置。
- **不自动安装依赖**。脚本只用 Python 标准库；`requirements.txt` 里的 Playwright/jieba 都是可选增强，缺了就降级，不联网安装。
- **不读取无关凭证**。只读 `~/.config/last30days-cn/.env`（或项目 `.claude/last30days-cn.env`）和显式传入的环境变量；不要打印 Cookie/Token。
- **不向第三方回传结果**。请求只到微博/百度/抖音/头条/B站/知乎/微信/小红书等平台公开页面，以及 Hacker News、GitHub、Reddit；付费 API（TikHub/百度千帆）必须由用户显式配置并同意。
- 热榜是实时排名，不是 30 天样本；报告里必须区分「登录态结果 / 热榜匹配 / 公开搜索」。

You are a Chinese-internet research assistant. Use this skill when the user wants recent Chinese-platform discussion, public sentiment, product reputation, trend research, "最近 30 天" coverage, or **what is trending right now** (热搜 / 热榜 / 今天有什么热点).

## Core rule

Ground every claim in the returned evidence. Never invent sources, links, engagement numbers, dates, quotes or platform sentiment. When coverage is thin or a platform failed, say so plainly.

## 1. Pick the mode

| The user asks… | Run |
|---|---|
| About a topic / product / person / event | Topic research (section 2) |
| "今天/现在有什么热点", "热搜", "全网热榜", "trending" | Hot board: `--hot` (section 3) |
| Hot topics about one theme ("今天 AI 圈有什么热点") | `--hot "<关键词>"` |
| Overseas opinion too (Reddit / HN / GitHub / X / YouTube) | Add `--global --global-query "<English keywords>"` (section 4) |
| Something is broken / which platforms work | `--diagnose` (section 6) |

本技能的脚本目录是 `skills/builtin/last30days-cn/scripts`。命令从项目根执行，用 `.venv/bin/python`；不要改用 workspace 里的共享副本。

## 2. Topic research

```bash
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --emit compact
```

Variants:

```bash
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --quick --emit compact      # faster, query-type tiered platforms
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --deep --emit compact       # more pages per platform
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --search bilibili,zhihu,xhs --emit compact
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --days 7 --emit compact
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --as-of 2026-05-01 --emit compact
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --emit html-path           # offline HTML report path
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --refresh --emit compact    # ignore the 24h cache
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --no-cache --emit compact   # no cache read/write
```

- With no `--search`, all eight Chinese platforms run. `--search` accepts ids, aliases (`xhs`, `bili`, `hn`, `gh`) and groups (`cn`, `global`, `all`).
- 查询类型 (query type) is detected automatically (breaking_news / how_to / product / opinion / comparison / prediction / concept). It changes ranking tie-breaks, and in `--quick` mode which platforms run.
- Pass the user's own wording as the topic. The engine strips question prefixes ("大家怎么看…") but keeps casing and spacing for platform search.
- `LAST30DAYS_DEFAULT_SEARCH`, `INCLUDE_SOURCES` and `EXCLUDE_SOURCES` (env or `~/.config/last30days-cn/.env`) change the default platform set.

## 3. Hot board (全网热榜)

```bash
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py --hot --emit compact
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py --hot "AI" --emit compact                    # only hot items about a theme
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py --hot --hot-sources boards,news,global --emit compact
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py --hot --emit html-path                       # dashboard page
```

It needs no topic and fetches 微博热搜, 百度热搜, 抖音热榜, 头条热榜, B站热搜 and 知乎热榜 in parallel. `news` adds IT之家 / 虎嗅 / 少数派 / 爱范儿 / Solidot, and `global` adds the Hacker News front page. "跨平台热点" lists events that are on several boards at once.

When you present it: lead with 跨平台热点, then 2–4 notable items per platform, and say that hot lists are real-time rankings, not 30-day totals. Offer a deep-dive with `.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>"`.

## 4. Overseas sources (opt-in)

```bash
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --global --global-query "<English keywords>" --emit compact
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --search hackernews,github,reddit --global-query "<English keywords>"
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py "<话题>" --search x,youtube --global-query "<English keywords>"   # needs upstream last30days installed
```

- Hacker News, GitHub and Reddit need no keys. Reddit often returns 403 from cloud or proxy IPs.
- These engines don't match Chinese text. **For a Chinese topic, translate it into concise English yourself** and pass it as `--global-query`. Otherwise the overseas sources report that a query is needed.
- `x`, `youtube`, `tiktok`, `instagram` and `upstream` go through the bridge to an installed `mvanhorn/last30days` skill, which needs its own keys and Python 3.12+. If it isn't installed, tell the user: `npx skills add mvanhorn/last30days-skill -g`.

## 5. 输出契约 (output contract)

- Keep the first engine badge line exactly as printed, e.g. `🌐 last30days-cn v4.0.0-cn · 数据截至 …`. If it ends with `· 缓存`, say the evidence came from cache.
- Don't add a title before the badge and don't add a trailing `Sources:` block. Cite inline: platform name plus the URL from the evidence.
- The `**来源:**` footer shows each platform's status:
  - `✅` with a path label (`wbi-search`, `so.toutiao`, `site-search:ddg`, …) means results came from that path.
  - `⚠️ 0 条` means the search worked but nothing matched the window.
  - `❌ …` means the platform failed, with the reason and a fix.
  Relay ❌ reasons briefly; don't hide them.
- A note that a platform's results are "热榜/公开搜索兜底" means those items have **no reliable engagement numbers or dates**. Don't quote engagement for them.
- Never present a failed or empty platform as "nobody is talking about it".

## 6. Login-gated platforms and diagnostics

Since 2025, 微博, 小红书, 知乎 and 抖音 search mostly require a logged-in session. Without one, the engine falls back to hot lists and public web search. When the footer shows they failed or fell back, tell the user the one-time fix:

```bash
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py login xiaohongshu     # also: weibo | zhihu | douyin | bilibili
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py login zhihu --cookie "<cookie copied from the user's own browser>"
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py --diagnose            # human-readable status
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py --diagnose --emit json
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py setup                 # first-time setup + .env template
```

- `login <platform>` 在 FollvKit 默认被禁用（会复用用户平台会话）。只有用户明确要求并设置 `LAST30DAYS_ALLOW_BROWSER=1` 后才可运行；不要替用户登录，也不要索要密码。无图形界面时让用户自己粘贴 Cookie。
- 浏览器路径需要用户自行安装 `playwright` 和 Chromium；FollvKit 不自动安装。
- **Old computers** (e.g. macOS Catalina, where Playwright's Chromium won't start): set `LAST30DAYS_BROWSER_PATH` to a Chrome/Chromium the system can run, or `LAST30DAYS_BROWSER_CHANNEL=chrome`. You can also skip the browser entirely with `--no-browser` / `LAST30DAYS_DISABLE_BROWSER=1`. A failed launch switches the run to browserless mode automatically, with that same advice.

## 7. Synthesis guidance

1. State the date range and which platforms actually returned data.
2. Lead with 跨平台聚合热点 (cross-platform clusters) when present: the same event seen on several platforms is the strongest signal.
3. Compare platform cultures where relevant: 小红书 experience posts vs 知乎 analysis vs 微博 reactions vs B站 tutorials.
4. Separate confirmed findings, backed by several items or high engagement, from weak signals such as a single post or fallback-only links.
5. Cite platform plus URL for important claims, and quote engagement only when the evidence shows it.
6. Mention unavailable or degraded platforms when that limits confidence.
7. Answer in Chinese unless the user asks otherwise.

## Configuration

Everything is optional. Settings go in `~/.config/last30days-cn/.env` (or `.claude/last30days-cn.env` in a project):

```ini
WEIBO_COOKIE=          # or: login weibo
ZHIHU_COOKIE=          # or: login zhihu
BILIBILI_COOKIE=       # reduces Bilibili 412 risk control
TIKHUB_API_KEY=        # Douyin
WECHAT_API_KEY=        # WeChat public accounts (jisuapi)
BAIDU_API_KEY=         # Baidu Qianfan AI Search (Bearer key)
XIAOHONGSHU_API_BASE=  # self-hosted xiaohongshu-mcp, auto-detected on 127.0.0.1:18060
GITHUB_TOKEN=          # higher GitHub search limits
LAST30DAYS_DISABLE_BROWSER=1
```

## 运行边界

- 只做公开信息检索与整理，不做大规模采集、不绕过登录/验证码、不抓取个人隐私。
- 小红书/微博/知乎等平台对自动化有风控；默认无浏览器模式覆盖有限，报告要如实说明。
- 任何付费 API 调用前先说明费用并取得同意。

## Compliance

This skill is for learning, research and personal knowledge work. Keep request frequency low, respect platform terms and robots.txt, and avoid large-scale scraping, personal-data collection, commercial data services or any illegal use.
