# FollvKit 页面版式规范（Layout Spec）

> 适用范围：`web/frontend/src/components/*` 下所有页面级组件。
> 强制约束由 `tests/frontend/layoutSpec.test.mjs` 守护；改版式请先改这份文档，再改代码。

## 0. 为什么要有这份规范

改造前，13 个页面的标题左边缘落在 **4 条不同的竖线**上（1440×900 实测）：

| 左边缘 | 页面 |
| --- | --- |
| 248px | 发布中心 |
| 264px | 工作台 / 媒体库 / 内容库 |
| 271px | 工作台数据块 / 内容库画块 |
| 281px | 热点雷达 / 选题库 / 内容日历 / 爆款拆解 / 技能库 / 账号 / 画像 |

内容宽度也从 1100 / 1120 / 1160 / 1180 / 1320 各不相同。切页时标题左右乱跳，不是审美问题，是**没有唯一标尺**。

现在的口径只有一条：**所有页面 1360px 居中**。1440 宽时铺满可用区（约 1134），1920 宽时左右各留 156px，标题与内容永远落在同一条对称轴上。

## 1. 页面宽度：单档 1360，居中

| 项目 | 值 |
| --- | --- |
| 内容上限 | `--page-max` = **1360px** |
| 对齐 | **居中**（`margin-inline: auto`） |
| 页面左右留白 | `--page-gutter` = `clamp(16px, 2.2vw, 32px)` |
| 页面上下留白 | `--page-top` = `clamp(20px, 2.4vw, 32px)`；`--page-bottom` = `clamp(40px, 5vw, 64px)` |

规则：

1. **只有一档宽度。** 不设"宽版 / 阅读版"分支——一档才能保证任何两页之间同一元素落在同一条竖线上。
2. **居中，但受可用宽度约束。** 屏幕小于 1360 + 留白时自动退化为铺满，不做横向滚动。
3. **宽度只写在页面根上。** 内容区、页头、工具条都不再自己写 `max-width`，由 `.page-canvas > *` 统一收口。
4. 页面根若是 flex 容器，子项必须 `width: 100%` 才能撑满并被居中——`margin-inline: auto` 会让 flex 子项退化成内容宽度。这条已写进全局规则，不要在页面里重做。

## 2. 页面骨架

```html
<main>                                   <!-- appMain，overflow: hidden -->
  <div class="page-scroll page-canvas">  <!-- 页面根：滚动 + 宽度 + 居中 -->
    <header class="page-head">           <!-- 页头 -->
      <div>
        <h1 class="page-title">标题</h1>
        <p class="page-subtitle">一句话说明这页干什么</p>
      </div>
      <div class="page-head-actions">    <!-- 主操作，最多一个 primary -->
        <button class="btn btn-sm">次要</button>
        <button class="btn btn-sm btn-primary">主要</button>
      </div>
    </header>

    <!-- 工具条（可选）：搜索 / 筛选 chip / 计数 -->
    <!-- 内容区：卡片网格、看板、表格、列表，任一 -->
  </div>
</main>
```

要点：

- **页面根只有一个**，负责 `height:100%`、`overflow-y:auto`、页面留白、`page-canvas`（宽度 + 居中）。
- 页头、工具条、内容区**都是页面根的直接子元素**，因此统一被 `.page-canvas > *` 收口成 1360 并居中。
- 页头与首个内容块之间固定 `--space-5`（20px）；工具条到内容 `--space-4`（16px）。

### 新建页面模板

```tsx
<div className={cx('page-scroll page-canvas my-page')}>
  <div className={cx('page-head')}>
    <div>
      <h1 className={cx('page-title')}><IconXxx size={21} /> 页面名</h1>
      <p className={cx('page-subtitle')}>一句话说明。</p>
    </div>
    <div className={cx('page-head-actions')}>
      <button className={cx('btn btn-sm')}>次要动作</button>
    </div>
  </div>
  {/* 内容 */}
</div>
```

```css
/* 本页自己的 CSS Module：只写内部节奏，不写页面宽度、不写居中 */
.my-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: var(--space-4);
}
```

## 3. 尺寸令牌

全部定义在 `styles/tokens.css`，页面里只引用，不写魔数。

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `--page-max` | 1360px | 所有页面的内容上限 |
| `--page-gutter` | `clamp(16px, 2.2vw, 32px)` | 页面左右留白 |
| `--page-top` | `clamp(20px, 2.4vw, 32px)` | 页面顶部留白 |
| `--page-bottom` | `clamp(40px, 5vw, 64px)` | 页面底部留白（滚到底不贴边） |
| `--sidebar-width` | 232px | 侧栏 |
| `--reading-max` | 760px | 长文段落与对话正文的阅读宽度（组件内部用，不是页宽） |

字号、间距、圆角沿用 `tokens.css` 现有阶梯（`--fs-*` / `--space-*` / `--radius-*`），页面不得自造。

## 4. 间距节奏

| 位置 | 值 |
| --- | --- |
| 页头 → 内容 | `--space-5`（20px） |
| 工具条 → 内容 | `--space-4`（16px） |
| 区块之间 | `--space-6`（24px） |
| 卡片网格 gap | `--space-4`（16px）；密集看板可降到 `--space-2`（8px） |
| 卡片内边距 | `--space-2` ~ `--space-3` |
| 列表行内边距 | `8px 12px` |

## 5. 页头规范

- 标题用 `.page-title`（22px / 600），前面可带 20–21px 图标。
- 副标题用 `.page-subtitle`，一句话，说清"这页能干什么"，不写营销话术。
- 右上角操作区用 `.page-head-actions`：**最多一个 primary**，其余 `btn-sm`；窄屏自动换行。
- 页头与内容的 20px 由 `.page-head` 的 `margin-bottom` 负责，页面不要再补；宽度与居中由 `.page-canvas` 给，页头自己不要写 `max-width` 或 `margin: auto`。

## 6. 内容区

- **卡片网格**：`repeat(auto-fill, minmax(240px, 1fr))`，gap 16，列数随宽度自动增减，不写死。
- **看板**：5 列 → 3 列 → 2 列 → 1 列逐级换行，**不允许横向滚动**。
- **表格**：占满内容宽度，`overflow-x: auto` 交给表格容器，不要让整页横滚。
- **空状态 / 加载 / 报错条**：放在页面根的直接子级，跟随同一宽度与居中轴。
- 组件内部若确实需要更窄的阅读宽度（如爆款拆解的结果区 900px），可以在组件自己的容器上设上限，但**必须同时给 `margin-inline: auto`**，否则会在 1360 里偏左。

## 7. 浮层（抽屉 / 弹窗）

浮层不参与页面宽度体系，按类型取固定档：

| 类型 | 宽度 | 用途 |
| --- | --- | --- |
| 抽屉（详情） | 520px | 单条记录查看/编辑 |
| 抽屉（编辑器） | 560–600px | 带预览的编辑 |
| 弹窗（表单） | 460px | 新建、排期等短表单 |
| 弹窗（窄确认） | 400px | 二次确认、单一选择 |
| 弹窗（管理双栏） | 720px | 数据源管理等复杂配置 |
| 设置面板 | 1180 × 680，最大 94% / 92% | 全局设置 |
| 浮层最大高度 | 90vh（移动端 92%） | 内容可滚动 |

圆角 `--radius-lg`，阴影 `--shadow-pop`，遮罩 `rgba(29,33,41,.45)`。

## 8. 断点

| 断点 | 变化 |
| --- | --- |
| ≥ 1240px | 五列看板 / 多列网格按设计值展开 |
| 1240–900px | 看板降为 3 列；画廊 `auto-fill` 自然减列 |
| 900–640px | 看板 2 列；页头操作区占满一行；搜索框占满一行 |
| < 640px | 单列；表单双列改单列；抽屉/弹窗最大宽度 100% |

## 9. 例外（明确允许，但要写进注释）

| 页面 / 区域 | 例外 | 理由 |
| --- | --- | --- |
| 对话（`ChatPage`） | 不加 `page-canvas`，消息与输入框内部按 `--reading-max`（760）居中 | 输入框要贴底，滚动由消息区自己管；正文本来就该窄 |
| 设置面板 | 浮层，独立宽度 | 不属于页面流 |
| 抽屉 / 弹窗 | 固定档宽度 | 见第 7 节 |

## 10. 页面清单一览

| 页面 | 组件 |
| --- | --- |
| 工作台 | `WorkbenchPage`（旧 `DashboardPage` 已不再路由） |
| 对话 | `ChatPage`（例外，见第 9 节） |
| 选题库 | `IdeasPage` |
| 栏目规划 | `SeriesPage` |
| 热点雷达 | `TrendsPage` |
| 对标账号 | `WatchlistPage` |
| 爆款拆解 | `BreakdownStudioPage`（新建 / 档案 / 历史旧版拆解 / 方案四 Tab；旧 `BreakdownPage` 与实验台入口已合并移除） |
| 内容日历 | `CalendarPage` |
| 发布中心 | `PublishingQueuePage` |
| 发布工作台（实验版） | `PublishLab` |
| 技能库 | `SkillPage` |
| 内容（库 / 编辑器） | `ContentWorkspace` |
| 作品工作台（实验版） | `pages/StudioLab.tsx` |
| 媒体库 | `MediaLibraryPage` |
| 账号 | `AccountsPage` |
| 画像 | `ProfilePage` |
| 模型用量 | `UsagePage` |

以上除对话页外，全部挂 `page-canvas`，宽度 1360、居中。

## 11. 改版式的检查清单

1. 页面根是否带 `page-canvas`？
2. 有没有在子元素上写死页宽（1100/1120/1160/1180/1320/1400）？
3. 有没有把 `margin-inline` 写回 0，破坏居中？
4. 页面根是 flex 容器时，子项是否被 `width: 100%` 撑满？
5. 有没有自造 `padding: 30px 32px 60px`？（用 `--page-*` 令牌）
6. 看板/网格在最窄宽度会不会横向滚动？
7. 空状态、错误条、加载态是否落在同一居中轴上？
8. 抽屉/弹窗宽度是否落在第 7 节的档位里？
9. 跑 `node --test tests/frontend/layoutSpec.test.mjs`。

## 12. 迁移记录

**2026-12-08 · 第一轮（已废弃）**
建立三档宽度（1120 / 1360 / 760）+ 左对齐。左对齐是为了在多档宽度下保持左基线一致。

**2026-12-08 · 第二轮（当前口径）**
按要求收敛为单档 **1360 居中**：

- 删除 `--page-max-wide` / `--page-max-read`，`--page-max` 改为 1360；`--reading-max` 回到 760（只服务对话正文与编辑器）。
- `.page-canvas > *` 改为 `width:100%; max-width: var(--page-max); margin-inline: auto`。
- 11 处页面根去掉 `page-wide`；4 个模块里 19 处 `var(--page-max-wide)` 收敛为 `var(--page-max)`，并补上居中覆盖（SkillPage / OutputsPage / MediaLibraryPage / ContentStudio）。
- 删除 `legacy.css` 里重复的 `.page-head` / `.notice-error` 声明——它把 `margin-inline` 写回 0，是居中失效的直接原因。
- 实测：1440 下所有页面内容宽 1134（铺满可用区）、1920 下统一 1360 且标题同在 391px；13 个页面零控制台报错、无横向溢出。
