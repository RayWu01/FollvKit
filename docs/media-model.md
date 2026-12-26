# 媒体与素材模型

记录媒体库、素材来源、画幅与封面的归属规则。讨论过程中的取舍也一并留在这里，
避免后来者重新踩一遍。

## 1. 一句话结论

**素材属于内容，没有独立的素材池。** 媒体库是只读索引，写操作一律回内容里做。

早期讨论过「素材池 + 文件夹 + 自由上传」，最后否掉了：文件没有归属就会变成
无主垃圾，媒体库反而更难解释。现状是：

```
outputs/
├── <内容 id>/
│   ├── note.md
│   ├── assets/            ← 上传与派生素材
│   └── .follvkit-content.json
└── _inbox/                ← 聊天附件临时区，媒体库与内容都不会读
```

## 2. 三个正交的维度

早期只有一个 `role` 枚举（`uploaded` / `cover` / `source` / `generated` / `asset`），
把「哪来的」和「拿来干什么」混在一起，靠文件名 if 链猜测。现在拆成三件事：

| 维度 | 取值 | 何时确定 | 回答什么 |
| --- | --- | --- | --- |
| `source` 来源 | `user` / `skills` / `unknown` | 写入/读取时判定 | 这个文件哪来的 |
| `aspect` 画幅 | `3:4`、`9:16`、`16:9` … | 读到宽高后化简 | 能用作哪个平台的封面 |
| `usage` 用途 | `inContent` / `isCover` | 由内容的选用顺序推出 | 拿来干什么 |

### 来源判定（`web/app.py: _media_source`）

只认**确定的事实**，认不出来就返回 `unknown`，界面显示「来源未标注」：

- `user`：上传接口固定产出 `upload-<时间戳>-<序号>`；或位于 `upload/`、`source/`；
  或命名带 `raw-`、`原图`。
- `skills`：`cover*`、`封面`、`首图`、`card`、`poster`、`chart`、`gen-`、`卡片`、`海报`、`图表`。
- `unknown`：其余。

**为什么宁可是 unknown**：猜错比不猜更糟——用户看到「技能生成」会以为是自己生成的，
找不到来源时无从下手。当前存量里 `02_内页_xxx.jpg` 这类会显示「来源未标注」，
因为命名里没有可确认归属的线索。要治本需技能写入时显式声明（未做）。

### 画幅（`_image_size` / `_video_size` / `_aspect_label`）

- 图片：Pillow 只读文件头，不解码像素。
- 视频：`.venv/bin/ffprobe`（yt-dlp 自带，不在 PATH，故优先取「当前解释器同目录」），
  超时 8s，按 `(路径, mtime, 大小)` 缓存，避免整盘扫描时逐个起子进程。
- 化简：命中常见画幅（2% 容差）直接给标准比值；否则约分，约分后仍是大数字
  （如 266×305）就用 `0.87:1`，不显示 `266:305` 这种噪音。
- 读不到（SVG、损坏文件、缺 ffprobe）→ `null`，界面不显示徽章，也不参与画幅提醒。

### 用途

`inContent` 表示被所属内容选用；`isCover` 表示是选用顺序里的第一张。
注意：**第一张即封面**是现行约定，没有显式字段。

## 3. 封面归属：默认共用，按平台可覆盖

一个内容可以发多个平台，各平台画幅要求不同（小红书 3:4、抖音 9:16、公众号 16:9）。

- 默认：所有平台共用同一组图，第一张作封面。
- 覆盖：新模型为每个平台稿（variant）保留了独立的 `media` 列表，
  发布时若请求带 `specId`，`api_publish` 会以该平台稿的 `media` / `title` / `body`
  覆盖请求内容，再走发布脚本。

> 这块正由另一条工作线在推进：`follvkit/content_workspace.py` 已有
> `master + variants`，`PublishRequest.specId` 已接入。旧的顶层 `media` 是所有
> 平台稿的并集（见 `_legacy_from_model`），**直接拿它发布会把别的平台的图一起发出去**，
> 所以发布路径必须带 `specId`。

## 4. 画幅提醒

编辑器里，已选平台要求的画幅与该平台封面不一致时，在平台行下方给一行提示：

```
当前封面是 16:9，但 小红书要 3:4、抖音要 9:16，发布时平台会自动居中裁剪，可能切到主体。  就这样发
```

- **只提示，不阻断**：点「就这样发」收起，不写任何持久状态。
- 换封面后重新提醒（旧的忽略属于上一次选择）。
- 封面画幅未知（视频读不到、文件损坏）时不提醒，避免误报。
- 判定逻辑在 `web/frontend/src/lib/mediaAspect.ts`，纯函数、有单测。

## 5. 媒体库的定位

**只读索引 + 体检视图**，不做上传入口，也不做裁剪。

上传发生在内容里；从媒体库点「去编辑」跳到该内容的发布设置（并聚焦到图片区）。

当前提供的体检信息：

- 按来源 / 类型 / 画幅 / 使用情况筛选
- 页头统计「N 个未被选用（x MB）」，可一键筛到清理视角
- 未使用素材在清理视角按体积从大到小
- 缩略图标记来源、画幅、封面

## 6. 平台规格的唯一真相

`config/platforms.json`，前端与后端共读：

- 前端：`types/platform-spec.ts` 读 `specs`，`types/content.ts` 读 `shortLabels`
- 后端：`web/app.py` 的 `_load_platform_specs()`，并据此派生
  `MEDIA_REQUIRED` / `VIDEO_ONLY_PUBLISH`
- 文件缺失或损坏时：加载器报警告并返回空，后端退回旧的硬编码集合（不静默放行）

派生规则：

- `MEDIA_REQUIRED` = 该平台**任一**形态需要附件
- `VIDEO_ONLY_PUBLISH` = 该平台**所有**形态都只发视频
  （小红书、快手有图文形态，因此不算）

字数超限**只在前端提示**，后端不做硬拒绝（`tests/test_platform_specs.py` 固定了这一行为）。

## 7. 相关代码与测试

| 位置 | 作用 |
| --- | --- |
| `web/app.py` · `_media_source` / `_image_size` / `_video_size` / `_aspect_label` | 来源与画幅 |
| `follvkit/content_workspace.py` | 内容存储、`master + variants`、媒体路径校验 |
| `web/frontend/src/lib/mediaAspect.ts` | 画幅提醒判定 |
| `web/frontend/src/lib/mediaLibrary.ts` | 媒体库筛选与统计 |
| `web/frontend/src/components/MediaLibraryPage.tsx` | 媒体库界面 |
| `tests/test_media_metadata.py` | 来源/画幅/封面判定 |
| `tests/frontend/mediaLibrary.test.mjs` | 筛选与「未使用」统计 |
| `tests/frontend/mediaAspect.test.mjs` | 画幅提醒 |
| `tests/frontend/platformSpecs.test.mjs` | 平台规格唯一性 |

## 8. 未完成

- 按平台换封面 / 换图组的 **UI**（后端已就绪）
- 画幅裁剪（人工裁剪生成派生文件并自动绑定为该平台封面）
- 技能写入时显式声明来源，消除「来源未标注」
