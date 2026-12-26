"""维度注册表、方案预设与状态常量。

维度定义对应「分析维度及最小材料」表。
``required`` 里每一项是一组「满足任意一个即可」的材料类型；缺任意一组即不可运行。
这样「正文或转写都行」「图组或视频都行」能被准确表达，而不是退化成「有正文才行」。
"""
from __future__ import annotations

# ---------------------------------------------------------------------------
# 材料类型
# ---------------------------------------------------------------------------

MATERIAL_KINDS = (
    "title", "body", "cover", "image", "video", "subtitle", "audio",
    "transcript", "comments", "metrics", "persona", "note",
)

KIND_LABELS = {
    "title": "标题",
    "body": "正文",
    "cover": "封面",
    "image": "图片",
    "video": "视频",
    "subtitle": "字幕",
    "audio": "音频",
    "transcript": "转写",
    "comments": "评论",
    "metrics": "数据",
    "persona": "画像",
    "note": "备注",
}

MATERIAL_STATUSES = ("available", "partial", "unavailable", "pending", "failed", "restricted")

MATERIAL_SOURCES = (
    "share_text", "webpage", "manual", "upload", "ocr", "asr", "platform", "profile", "fixture",
)

SOURCE_LABELS = {
    "share_text": "分享文本",
    "webpage": "网页正文",
    "manual": "手动补充",
    "upload": "上传原件",
    "ocr": "截图识别",
    "asr": "音频转写",
    "platform": "平台字段",
    "profile": "画像文件",
    "fixture": "本地验收样张",
}

STATUS_LABELS = {
    "available": "可用",
    "partial": "部分可用",
    "unavailable": "未获取",
    "pending": "处理中",
    "failed": "处理失败",
    "restricted": "访问受限",
}

# 收集状态（与运行状态分开，见 03 文档「持久化与执行」）
COLLECT_STATES = ("complete", "partial", "unavailable", "pending_confirm", "failed")
RUN_STATES = ("queued", "running", "success", "partial", "failed", "cancelled", "interrupted")
ITEM_STATES = ("queued", "running", "done", "failed", "blocked", "cancelled", "skipped")

MAX_TEXT_INPUT = 200_000
MAX_TITLE = 300
MAX_QUESTION = 2_000
MAX_COMMENTS = 5_000
MAX_IMAGES = 40
MAX_TOPICS = 12


# ---------------------------------------------------------------------------
# 维度注册表
# ---------------------------------------------------------------------------

DIMENSIONS: tuple[dict, ...] = (
    {
        "id": "title",
        "label": "标题",
        "order": 10,
        "required": [["title"]],
        "optional": [],
        "executor": "title",
        "prompt_version": "title-v1",
        "contract": "标出具体字词、信息缺口和可能的阅读动机；只引用标题原文。",
    },
    {
        "id": "cover",
        "label": "封面",
        "order": 20,
        "required": [["cover"]],
        "optional": [["title"]],
        "executor": "cover",
        "prompt_version": "cover-v1",
        "contract": "文字层级、视觉焦点、构图与标题配合；定位到具体封面与文字区域。",
    },
    {
        "id": "hook",
        "label": "开头钩子",
        "order": 30,
        "required": [["body", "transcript"]],
        "optional": [["subtitle"]],
        "executor": "hook",
        "prompt_version": "hook-v1",
        "contract": "逐句或逐秒说明开头如何建立预期；节选只分析节选。",
    },
    {
        "id": "structure",
        "label": "内容结构",
        "order": 40,
        "required": [["body", "transcript"]],
        "optional": [["image", "subtitle"]],
        "executor": "structure",
        "prompt_version": "structure-v1",
        "contract": "分段、转折、信息顺序、段落功能；不得补写原文没有的内容。",
    },
    {
        "id": "visual",
        "label": "视觉与镜头",
        "order": 50,
        "required": [["image", "video"]],
        "optional": [["subtitle", "cover"]],
        "executor": "visual",
        "prompt_version": "visual-v1",
        "contract": "图序、景别、转场与节奏；静帧无法支持声音结论。",
    },
    {
        "id": "style",
        "label": "表达风格",
        "order": 60,
        "required": [["body", "transcript", "audio"]],
        "optional": [["subtitle"]],
        "executor": "style",
        "prompt_version": "style-v1",
        "contract": "举例说明口吻、句式、语速；语速必须有时间依据。",
    },
    {
        "id": "needs",
        "label": "用户需求",
        "order": 70,
        "required": [["body", "comments"]],
        "optional": [["title"]],
        "executor": "needs",
        "prompt_version": "needs-v1",
        "contract": "分开呈现作品声称解决的问题与评论实际提出的问题。",
    },
    {
        "id": "emotion",
        "label": "情绪设计",
        "order": 80,
        "required": [["body", "image", "video"]],
        "optional": [["title", "comments"]],
        "executor": "emotion",
        "prompt_version": "emotion-v1",
        "contract": "标出情绪线索和变化；感受属于判断，不是事实。",
    },
    {
        "id": "interaction",
        "label": "互动机制",
        "order": 90,
        "required": [["body", "comments"]],
        "optional": [["title"]],
        "executor": "interaction",
        "prompt_version": "interaction-v1",
        "contract": "区分作者引导与真实回应；缺评论时只谈引导。",
    },
    {
        "id": "performance",
        "label": "数据表现",
        "order": 100,
        "required": [["metrics"]],
        "optional": [["title"]],
        "executor": "performance",
        "prompt_version": "performance-v1",
        "contract": "展示指标、基线和偏差；无可比样本不判定「爆款」，缺分母不算比率。",
    },
    {
        "id": "comments",
        "label": "评论区",
        "order": 110,
        "required": [["comments"]],
        "optional": [["title"]],
        "executor": "comments",
        "prompt_version": "comments-v1",
        "contract": "高频疑问、异议、代表原话、样本量和采样局限；不得编造评论。",
    },
    {
        "id": "dialogue", "label": "读者追问与作者回应", "order": 115,
        "required": [["comments"]], "optional": [["metrics"], ["body"]],
        "executor": "dialogue", "prompt_version": "dialogue-v1",
        "contract": "区分读者提问、高赞共鸣和异议，逐条对应原评论与作者回应，列出未回答的需求和可验证的后续选题。只使用可见样本，不推断未展示的回复。",
    },
    {
        "id": "spread",
        "label": "传播假设",
        "order": 120,
        "required": [["metrics"], ["title", "body", "image", "video", "comments"]],
        "optional": [["cover"]],
        "executor": "spread",
        "prompt_version": "spread-v1",
        "contract": "列支持点、其他解释及验证所需数据；单条作品不能证明因果。",
    },
    {
        "id": "template",
        "label": "模板提炼",
        "order": 130,
        "required": [["title"]],
        "optional": [["body", "transcript", "image", "video"]],
        "executor": "template",
        "prompt_version": "template-v1",
        "contract": "抽象成带变量的步骤与适用范围；只有标题就只提标题模板。",
    },
    {
        "id": "persona_fit",
        "label": "账号适配",
        "order": 140,
        "required": [["persona"], ["title", "body", "transcript"]],
        "optional": [["comments", "metrics"]],
        "executor": "persona_fit",
        "prompt_version": "persona-v1",
        "contract": "逐条对照受众、口吻、资源和边界，指出不匹配，不美化。",
    },
    {
        "id": "topics",
        "label": "选题衍生",
        "order": 150,
        "required": [["title", "body", "transcript", "comments"]],
        "optional": [["metrics", "persona"]],
        "executor": "topics",
        "prompt_version": "topics-v1",
        "contract": "每条候选独立可追溯，带来源、目标受众、角度与风险；数量按设置。",
    },
)

DIMENSION_MAP = {item["id"]: item for item in DIMENSIONS}
DIMENSION_IDS = tuple(item["id"] for item in DIMENSIONS)


def dimension(id_: str) -> dict | None:
    return DIMENSION_MAP.get(id_)


def ordered(ids: list[str] | tuple[str, ...]) -> list[str]:
    """去重、丢弃未知维度，但保留调用方给的顺序。

    方案编辑器允许拖/上下移动维度；顺序是用户配置的一部分，不能在这里按注册表
    重排。执行时的依赖（如选题衍生用到标题发现）由服务层按顺序累积处理。
    """
    seen: set[str] = set()
    out: list[str] = []
    for dim_id in ids or ():
        if isinstance(dim_id, str) and dim_id in DIMENSION_MAP and dim_id not in seen:
            seen.add(dim_id)
            out.append(dim_id)
    return out


# ---------------------------------------------------------------------------
# 方案预设
# ---------------------------------------------------------------------------

ALL_RUNNABLE = [d["id"] for d in DIMENSIONS]

PLAN_PRESETS: tuple[dict, ...] = (
    {
        "id": "system-quick",
        "name": "快速拆解",
        "description": "先看标题、开头和结构，3 项以内，适合刚拿到一条作品时摸底。",
        "form": "any",
        "dimensions": ["title", "hook", "structure"],
        "prompt": "先判断作品在用什么方式建立预期，再看信息如何展开。结论要短，没有材料的部分直接说缺什么。",
        "settings": {"topic_count": 3, "output": "brief", "engine": "local"},
        "order": 10,
    },
    {
        "id": "system-deep",
        "name": "深度拆解",
        "description": "在材料允许的范围里跑满全部维度；不可运行的维度保留原因，不伪造结果。",
        "form": "any",
        "dimensions": ALL_RUNNABLE,
        "prompt": "完整拆解。先材料后判断，逐条给依据；事实、判断、假设分开写。",
        "settings": {"topic_count": 6, "output": "report", "engine": "local"},
        "order": 20,
    },
    {
        "id": "system-title-cover",
        "name": "标题与封面研究",
        "description": "只研究第一眼：标题字词、信息缺口，以及封面文字层级和视觉焦点。",
        "form": "graphic",
        "dimensions": ["title", "cover"],
        "prompt": "把标题与封面当成一个整体看：谁先吸引注意、谁补足信息、哪里互相打架。",
        "settings": {"topic_count": 3, "output": "brief", "engine": "local"},
        "order": 30,
    },
    {
        "id": "system-graphic",
        "name": "图文拆解",
        "description": "图序、文案、需求和收藏动机；有评论时对照真实提问。",
        "form": "graphic",
        "dimensions": ["title", "hook", "structure", "visual", "needs", "emotion", "template", "topics"],
        "prompt": "重点是图组的信息节奏和收藏理由，不要只总结文案。",
        "settings": {"topic_count": 4, "output": "report", "engine": "local"},
        "order": 40,
    },
    {
        "id": "system-video",
        "name": "视频拆解",
        "description": "钩子、结构、视觉、声音和表达；无声视频会自动排除声音结论。",
        "form": "video",
        "dimensions": ["hook", "structure", "visual", "style", "emotion", "template", "topics"],
        "prompt": "按时间轴看：前 3 秒、第一次转折、结尾引导。",
        "settings": {"topic_count": 4, "output": "report", "engine": "local"},
        "order": 50,
    },
    {
        "id": "system-comments",
        "name": "评论区挖掘",
        "description": "评论样本、用户需求和衍生选题；先交代样本量与采样局限。",
        "form": "any",
        "dimensions": ["comments", "dialogue", "needs", "interaction", "performance", "topics"],
        "prompt": "以评论原话为主，不替用户补全意思；区分作者引导和真实回应。",
        "settings": {"topic_count": 6, "output": "report", "engine": "local"},
        "order": 60,
    },
    {
        "id": "system-competitor",
        "name": "竞品研究",
        "description": "表现、基线、传播假设和账号适配；没有可比样本就不下爆款结论。",
        "form": "any",
        "dimensions": ["title", "performance", "spread", "persona_fit", "template"],
        "prompt": "把「看起来火」拆成可核对的数据和可验证的解释，明确还缺哪些数据。",
        "settings": {"topic_count": 3, "output": "report", "engine": "local"},
        "order": 70,
    },
    {
        "id": "system-tutorial",
        "name": "教程研究",
        "description": "可编辑示例：关注新手痛点、降低理解成本的步骤、画面与可转化选题。",
        "form": "any",
        "dimensions": ["title", "hook", "structure", "style", "needs", "visual", "template", "topics"],
        "prompt": (
            "重点回答：新手卡在哪一步、作者用什么顺序降低理解成本、"
            "哪些画面/步骤可以迁移到我的账号、能转化出什么选题。"
        ),
        "settings": {"topic_count": 5, "output": "report", "engine": "local"},
        "order": 80,
    },
)

PLAN_MAP = {item["id"]: item for item in PLAN_PRESETS}

DEFAULT_PLAN_ID = "system-quick"
