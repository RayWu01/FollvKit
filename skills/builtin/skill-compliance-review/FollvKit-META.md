# FollvKit 安装记录：skill-compliance-review

| 项 | 值 |
|---|---|
| 上游 | https://github.com/JuneYaooo/self-media-compliance-review |
| 上游提交 | `8121d4835fabafc36e4a8bb7bc7c8cf73b293d79`（2026-10-12） |
| 许可证 | MIT（见 `LICENSE`） |
| 安装日期 | 2026-12-07 |
| 安装范围 | `SKILL.md`、`references/`、`schemas/`、`docs/`、4 个本地工具、`LICENSE`、`README.md` |

## 对上游做的改动

1. **Frontmatter 本地化**：`name: skill-compliance-review`、`layer: publish`、中文 description；保留 `metadata` 记录来源与许可证。
2. **移除自动采集链**：未安装上游的自动采集工具（`mediacrawler` 目录、`mediacrawler_search.py`、`tikhub` 目录、`xhs_dynamic_evidence.py`）。上游 `mediacrawler_search.py` 会用 `git clone` + `pip install` 自动落地 MediaCrawler，属于高风险供应链与账号风险，本副本不提供。
3. **移除实时检索指引**：删除 `references/live-evidence-workflow.md` 的爬虫/付费 API 内容，换成「只用用户提供的截图/链接」的安全边界；`SKILL.md` 中 TikHub/MediaCrawler/opencli 段落同步删除。
4. **视频证据本地化**：重写 `references/video-evidence-integrity.md`，只保留本地文件抽帧、证据账本、覆盖门与多模态授权原则，不再包含远程抓取命令。
5. **文档边界**：新增「FollvKit 安全默认」，明确不联网、不登录、不上传、不自动安装；证据不足一律 `待核验`。

## 保留的本地工具

- `tools/search_local_evidence.py`：只搜随技能发布的 Markdown，不联网。
- `tools/extract_claims.py`：本地文本声明抽取。
- `tools/analyze_video.py`：本机 ffmpeg 抽帧/音轨，`subprocess` 用参数列表、无 shell。
- `tools/compare_product_link.py`：本地结构化商品数据比对，不联网。

## 安全审查结论

- 无 `eval/exec`、无 `shell=True`、无自动安装、无硬编码密钥、无 base64 混淆。
- `analyze_video.py` 依赖 `ffmpeg/ffprobe`；当前机器未装 ffmpeg 时该工具会明确报错，不会静默通过。
- 规则库是静态 Markdown，可能滞后于平台最新规则；报告中必须标注证据日期，不把「通过」说成平台保证。

## 已验证

```bash
.venv/bin/python skills/builtin/skill-compliance-review/tools/search_local_evidence.py --query "绝对化用语" --format markdown
```
