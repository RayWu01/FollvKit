# FollvKit 安装记录：last30days-cn

| 项 | 值 |
|---|---|
| 上游 | https://github.com/Jesseovo/last30days-skill-cn |
| 版本 | v4.0.0-cn |
| 上游提交 | `f560345767af3ff89733d2c2b15714eac6a8f436`（2026-11-17） |
| 许可证 | MIT（见 `LICENSE`） |
| 安装日期 | 2026-12-07 |
| 安装范围 | 仅 `SKILL.md`、`scripts/`、`docs/`、`assets/`、`LICENSE`、`SECURITY.md`、`requirements.txt`；未安装 tests/hooks/Node 入口 |

## 对上游做的改动

1. **Frontmatter 本地化**：改成 FollvKit 要求的 `name / description / layer / metadata`，中文 description 覆盖触发词；删除 `allowed-tools`、`argument-hint` 等宿主相关键。
2. **默认禁用浏览器登录态**：`scripts/lib/crawler_bridge.py::_browser_disabled()` 现在要求显式 `LAST30DAYS_ALLOW_BROWSER=1` 才允许 Playwright；默认走公开接口，不读取/复用平台 Cookie。
3. **TLS 兼容**：`scripts/lib/http.py` 优先使用 certifi CA bundle，修复 python.org 版 Python 在本机对平台 HTTPS 的证书校验失败；校验本身没有关闭。
4. **路径与命令本地化**：`{{SKILL_DIR}}` 换成 `skills/builtin/last30days-cn`，命令统一从项目根用 `.venv/bin/python` 执行。
5. **文档边界**：新增「FollvKit 安全默认」与「运行边界」，明确不自动安装依赖、不向第三方回传、付费 API 需显式同意。
6. **移除**：上游发布脚本 `sync.sh`、`tests/`、`hooks/`、`index.js`、`fixtures/`、`.github/`。

## 安全审查结论

- 无 `eval/exec`、无 `os.system`、无 `shell=True`、无 `curl|bash`、无 base64 混淆、无硬编码密钥。
- 唯一的外部执行面是可选 Playwright 浏览器；本副本默认关闭。
- 网络请求落在平台公开页面与 GitHub/HN/Reddit/Baidu；付费 API 只在用户显式配置 key 时启用。
- 会读取 `~/.config/last30days-cn/.env` 中的可选 Cookie/Token；不要提交、不要打印。建议用独立、可吊销的 key。

## 已验证

```bash
.venv/bin/python skills/builtin/last30days-cn/scripts/last30days.py --hot --emit compact
# 2026-12-07：六个平台均返回 20 条，跨平台热点正常输出
```
