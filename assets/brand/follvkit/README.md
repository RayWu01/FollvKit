# FollvKit 品牌资产

本目录仅保留 FollvKit 品牌说明；可执行图标与 README 字标文件位置：

- `assets/readme/brand.png` / `assets/readme/brand-dark.png`：README 浅色与深色模式字标（1500×380，透明底）。
- `assets/icon.png`：纸白底应用图标（1024×1024）。
- `assets/icon-transparent.png`：透明底应用图标（1024×1024）。
- `assets/icon-noword.png`：无字标简化标记（1024×1024，透明底）。
- `web/static/follvkit-icon.png`、`web/static/follvkit-icon-transparent.png`：Web 页面引用的同款图标副本。
- `web/frontend/public/favicon.svg`、`web/static/favicon.svg`：Web 矢量 Favicon（黑底圆角方块 + 纸白 F + 砖橙小点，与 PNG 图标同几何比例）。

## 色彩

| 名称 | 色值 |
|---|---|
| 墨蓝 | `#14202B` |
| 砖橙 | `#C2410C` |
| 纸白 | `#F7F7F4` |

## 生成方式

字标与图标由 Pillow 使用系统自带 Avenir Next 粗体与几何矩形绘制，未使用外部图片、渐变或位图模板。字标文字为 `FollvKit`，右侧砖橙方块为品牌标记。

图标与 Favicon 共用同一套几何比例：黑底圆角方块、纸白字母 F 与砖橙小点。RI-023 起将 F 与圆点按原中心等比放大至 1.70 倍（F 高约占 1024 画布的 53%、黑底方块内的 60%，小点边长占画布约 13.6%），四周保留约 15%–20% 安全边距，兼顾 16/32/48 像素标签页缩略图与常规 Logo 尺寸的清晰度和留白。`favicon.svg` 使用同比例矢量路径，`icon*.png` 与 `web/static/follvkit-icon*.png` 保持像素一致。

## 来源

FollvKit 是面向社媒创作者的本地内容工作台，源自上游 `ZJU-REAL/Easel`（Apache-2.0）。上游来源与第三方署名见 `docs/UPSTREAM-NOTICES.md` 与 `docs/ACKNOWLEDGMENTS.md`。
