# 前端迁移规范（CSS Modules + tokens）

本文件是给后续批量迁移用的硬约束。所有页面模块必须按此执行，不允许例外。

> 页面级版式（宽度、留白、页头、断点）另有专门规范：**`docs/layout-spec.md`**。
> 所有页面只挂 `page-canvas` 一个类：内容宽 1360、居中；不要再写 `page-wide` /
> `page-read`，也不要在模块里写死 1100/1120/1160/1180/1320/1400 这类页宽。

## 1. 令牌

唯一来源是 `src/styles/tokens.css`。**禁止**在页面 CSS 里写色值、圆角像素、阴影。

| 用途 | 变量 |
| --- | --- |
| 画布底 | `--bg-app` |
| 卡片/弹窗/编辑器表面 | `--bg-surface` |
| 侧栏、表头、次级面板 | `--bg-subtle` |
| 悬停 | `--bg-hover` |
| 分割线 | `--border-default` |
| 输入控件/激活边框 | `--border-strong` |
| 卡片阴影 | `--shadow-card` |
| 弹层阴影 | `--shadow-pop` |
| 主文字 | `--text-primary` |
| 次级文字 | `--text-secondary` |
| 占位/时间戳 | `--text-muted` |
| 主色 / 悬停 / 浅底 | `--accent-primary` / `--accent-hover` / `--accent-soft` |
| 状态色 | `--status-{success,draft,progress,danger}-{fg,bg}` |
| 圆角 | `--radius-sm`(6) / `--radius-md`(10) / `--radius-lg`(14) |
| 间距 | `--space-1..16`（4/8/12/16/20/24/32/40/48/64） |
| 字号 | `--fs-display`28 / `--fs-h1`22 / `--fs-h2`18 / `--fs-h3`16 / `--fs-body`14 / `--fs-small`13 / `--fs-caption`12 |
| 行高 | `--lh-tight` / `--lh-snug` / `--lh-body` / `--lh-reading`1.75 |
| 字重 | `--fw-regular/medium/semibold` |
| 字体 | `--font-sans` / `--font-mono` |

## 2. CSS Modules

- 每个迁移的页面：`Component.module.css`，类名用 camelCase。
- 组件里 `import styles from './X.module.css'`，用 `className={styles.foo}`。
- 多个类：``[styles.a, cond ? styles.b : ''].filter(Boolean).join(' ')``。
- **不要**再往 `styles/legacy.css` 里加东西；迁移完一个页面就从 legacy 删掉对应段。

## 3. 原语组件（`src/components/ui/`）

必须先看这些文件，能复用就复用，不要另写：

- `Button` — `variant`: primary | secondary | ghost | danger；`size`: sm | md；`icon` / `trailingIcon` / `iconOnly` / `block`
- `Badge` — `tone`: success | draft | progress | danger | neutral；`dot`
- `Card` — `title` / `actions` / `onClick` / `padded={false}`
- `Drawer` — 右侧详情、历史版本、复杂配置
- `Modal` — 短流程确认、单表单
- `EmptyState` — `icon` / `title` / `description` / `action`
- `Skeleton` — `variant`: text | list | block
- `TextField` / `TextAreaField` — `label` / `hint` / `error`
- `StoryEditor` — 长文编辑器（工具栏 + 720px 画布 + 状态栏）

## 4. 按钮层级

- 每个局部区块**最多 1 个 primary**。多出来的主行动降级为 secondary。
- 行内、工具栏、图标按钮一律 `ghost`。
- 删除/清空：默认收进 `...` 菜单，或用 `danger` 且需要二次确认。

## 5. 列表三段式

`左侧（封面/图标 40px） + 中间（标题 + 单行摘要 + 标签，min-width:0 省略号） + 右侧（Badge + 时间 + 1~2 个 ghost 图标按钮）`

- 长内容（完整正文、AI 提示词、平台设置、历史）进 `Drawer`，不进列表行。
- 列表行高 60–72px，不再堆成大卡片。

## 6. 文案与图标

- 不使用 Emoji。图标一律 `src/components/icons.tsx` 里的 1.5px 线性 SVG。
- 数字列加 `font-variant-numeric: tabular-nums`。

## 7. 自测

迁移完在浏览器里跑（服务已在 http://127.0.0.1:7860）：

1. 页面无 console 错误；
2. 无横向溢出（`document.documentElement.scrollWidth <= innerWidth`）；
3. 没有 <12px 的文字；
4. 每个区块 primary 按钮 ≤ 1；
5. 换到暗色主题不塌；
6. 601 / 1440 两个宽度都不破版。
