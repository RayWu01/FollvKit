# 浏览器存储迁移与恢复

FollvKit 把浏览器持久化键前缀统一为 `follvkit`。历史上项目先后使用过 `easel`（上游）与 `rilooo`（2026-12-09 改名），一次性迁移会把这两个旧前缀的键迁移/归并到 `follvkit`。为了不要求用户清空浏览器数据，迁移分两层：

## 1. 应用内置的一次性迁移

- 入口：`web/frontend/src/lib/browserStorageMigration.ts`，在 `src/main.tsx` 渲染前调用。
- 主题例外：`web/frontend/index.html` 的预加载脚本在样式加载前读取新主题键；若只有旧主题键（`rilooo_theme` 或 `easel_theme`），会先复制到 `follvkit_theme`，避免首屏闪白/闪黑。
- 截止日期：`2027-06-30T00:00:00Z`。过期后模块变为 no-op，旧键原样保留。
- 标记与报告：迁移完成后写入 `localStorage["follvkit_browser_migrated_v2"]` 与 `localStorage["follvkit_browser_migration_report"]`（只含键名与计数，不含值）。
- 行为：
  - 新键不存在 → 复制旧值、校验写入成功、删除旧键；
  - 新键已存在且相同 → 删除旧键；
  - 新键已存在且不同 → 保留新值，保留旧键作恢复副本，不静默选边；
  - 旧值是损坏 JSON → 照原样复制一份，但保留旧键，记录为 `invalid`；
  - 两个旧前缀映射到同一目标键时，较新的 `rilooo` 先迁移；`easel` 值相同则去重，值不同则保留旧键并记录冲突。
- 范围：`localStorage` + `sessionStorage`。本项目没有使用 IndexedDB、cookie 登录态或 service worker 保存用户数据。

旧前缀字串只允许出现在迁移模块、迁移测试、`scripts/browser_storage_migration.js`、`web/frontend/index.html` 的主题预加载一次性兼容段与历史/迁移白名单文档中。

## 2. 独立恢复工具

如果内置迁移已过期、被隐私模式阻止，或需要重跑：

1. 打开 FollvKit 页面（保持原 origin，默认 `http://localhost:7860/`）。
2. 打开浏览器开发者工具 → Console。
3. 粘贴 `scripts/browser_storage_migration.js` 的全部内容并回车。
4. 控制台会打印 `[FollvKit] browser storage recovery {...}`，包含 migrated / deduped / conflicts / invalid 计数。

工具不会删除有冲突或损坏的值；如需回滚，可从 `localStorage` 里保留的旧键手工恢复。

## 3. 本次验收的验证方式

- 单元测试：`tests/frontend/browserStorageMigration.test.mjs`（`easel`/`rilooo` 两代旧键、仅旧数据、仅新数据、新旧冲突、双旧前缀冲突与去重、损坏数据、重复执行、过期、写入失败、标记与报告）。
- 浏览器验收：在 `http://localhost:7860` 同源预置旧键，加载 FollvKit，确认新键存在、旧键被清理、主题无闪变；结果写入新验收报告。

## 4. 未覆盖的浏览器

只对 FollvKit 自身的 origin（`http://localhost:7860`）做迁移。其它浏览器、其它 origin、无头发布用的 `~/.follvkit-browser-profiles` 平台登录态不在此列；平台登录态是独立目录，随本地数据迁移脚本 `scripts/migrate_to_follvkit.py` 按需改名（旧的 `~/.rilooo-browser-profiles` 目录不自动删除，由迁移脚本 dry-run/apply 或用户处理）。

## 5. 历史记录

2026-12-09 的 `easel` → `rilooo` 迁移验收记录保留在 `docs/rename/Rilooo-改名验收报告.md`、`docs/rename/browser-acceptance-v2.json` 与既有 `docs/rename/remaining-references.json`，属于不可改写的历史证据。
