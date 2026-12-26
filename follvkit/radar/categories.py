"""垂类词典与归类：把一条热点标题判到「它能服务哪些账号」。

为什么是关键词而不是模型：雷达要秒开、要能解释「为什么这条进了 AI 类」、要零 token。
漏词的风险由三层兜底：内置词典尽量全、用户能自己加词、没命中的条目仍然出现在全网视图。
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

MAX_CUSTOM_BYTES = 64 * 1024
MAX_CATEGORIES = 40
MAX_TERMS = 60


@dataclass(frozen=True)
class Category:
    id: str
    label: str
    keywords: tuple[str, ...]
    exclude: tuple[str, ...] = ()
    hint: str = ""


# 内置词典：只放「普通人能感知、且能长期产出内容」的方向。
BUILTIN: tuple[Category, ...] = (
    Category("ai", "AI / 大模型",
             ("AI", "人工智能", "大模型", "智能体", "AIGC", "GPT", "ChatGPT", "Claude", "Gemini",
              "DeepSeek", "豆包", "通义", "文心", "Kimi", "Sora", "Midjourney", "算力", "推理",
              "多模态", "开源模型", "具身智能", "AGI", "Agent", "提示词", "工作流", "模型",
              "OpenAI", "英伟达", "文生图", "文生视频", "语音克隆", "大厂"),
             ("股价", "基金", "股东大会"), "工具测评、能力实测、普通人怎么用"),
    Category("gadget", "数码 / 硬件",
             ("手机", "笔记本", "平板", "耳机", "相机", "显卡", "芯片", "发布会", "iPhone",
              "华为", "小米", "苹果", "骁龙", "屏幕", "折叠屏", "路由器", "NAS", "无人机"),
             ("股价",), "开箱实测、参数对比、值不值得买"),
    Category("film", "影视 / 娱乐",
             ("电影", "剧集", "票房", "上映", "首映", "预告片", "主演", "导演", "综艺", "演唱会",
              "热播", "剧透", "烂片", "豆瓣", "定档", "开播", "片段", "花絮", "剧照", "大结局",
              "明星", "演员", "歌手", "爱豆", "出道", "塌房", "恋情", "绯闻"),
             (), "解说、点评、行业观察（注意版权风险）"),
    Category("work", "职场 / 效率",
             ("职场", "上班", "打工", "裁员", "离职", "招聘", "面试", "加班", "副业", "效率",
              "办公", "汇报", "周报", "通勤", "跳槽", "内卷", "摸鱼"),
             (), "职场故事、效率方法、工具提效"),
    Category("edu", "教育 / 学习",
             ("学习", "作业", "考试", "高考", "中考", "考研", "升学", "学校", "老师", "家长",
              "孩子", "补课", "留学", "论文", "大学生", "毕业"),
             (), "家长焦虑、学习方法、教育政策解读"),
    Category("parenting", "母婴 / 育儿",
             ("宝宝", "育儿", "幼儿园", "奶粉", "母婴", "怀孕", "产后", "辅食", "早教", "儿童",
              "小学", "亲子"),
             (), "经验分享、避坑、好物"),
    Category("auto", "汽车 / 出行",
             ("汽车", "新能源", "智驾", "自动驾驶", "特斯拉", "比亚迪", "理想", "蔚来", "小米汽车",
              "充电", "车展", "上险量", "续航", "车主", "车祸"),
             (), "新车体验、用车成本、行业观察"),
    Category("game", "游戏 / 二次元",
             ("游戏", "手游", "主机", "Steam", "电竞", "开服", "版本更新", "玩家", "攻略",
              "联名", "抽卡", "二次元", "王者荣耀", "原神", "崩坏", "星穹铁道", "英雄联盟",
              "蛋仔", "和平精英", "我的世界", "魔兽", "单机", "联机", "服务器崩溃"),
             ("耳机", "显示器", "显卡", "键盘", "鼠标"), "测评、攻略、行业动态"),
    Category("business", "财经 / 商业",
             ("经济", "融资", "IPO", "财报", "营收", "消费", "电商", "品牌", "创业", "裁员",
              "关税", "房价", "就业", "物价", "降息", "出口", "市值", "并购", "招股", "盈利"),
             (), "商业解读、普通人影响"),
    Category("health", "健康 / 医疗",
             ("健康", "疾病", "医院", "医生", "药品", "手术", "体检", "就医", "疫苗", "睡眠",
              "减肥", "血压", "癌症", "流感", "中医", "肾脏", "肝脏", "心脏", "血糖", "血脂",
              "肿瘤", "抑郁", "焦虑症", "失眠", "猝死", "过敏", "牙医", "眼科", "骨科"),
             (), "科普、避坑（严格不做诊疗建议）"),
    Category("tech", "科技产业",
             ("半导体", "产业链", "开源", "发布会", "技术突破", "实验室", "数据中心", "操作系统",
              "鸿蒙", "量子", "机器人", "卫星", "6G", "专利", "代工", "光刻"),
             ("股价", "财报", "票房", "电影", "剧集", "综艺"), "产业新闻、技术科普"),
    Category("sports", "体育 / 赛事",
             ("足球", "篮球", "比赛", "夺冠", "奥运", "世界杯", "球队", "球员", "梅西", "C罗",
              "国足", "中超", "NBA", "CBA", "乒乓", "游泳", "田径", "网球", "拳击", "比分"),
             ("彩票",), "赛事解读、人物故事、项目科普"),
    Category("life", "生活 / 社会话题",
             ("消费", "旅游", "美食", "租房", "结婚", "生育", "养老", "社保", "医保", "天气",
              "出行", "假期", "调休", "外卖", "快递", "供暖", "停电", "停水", "燃气", "物业",
              "小区", "业主", "水电费", "奶茶", "咖啡", "餐饮", "火锅", "食堂", "菜价",
              "喜茶", "瑞幸", "蜜雪", "预制菜", "超市", "菜市场"),
             (), "民生视角、经验分享"),
)

BY_ID = {category.id: category for category in BUILTIN}

# 高风险：灾难 / 伤亡 / 案件 / 逝者。不是不能做，但蹭这类热点翻车一次抵十条。
RISK_HIGH = (
    "遇害", "遇难", "身亡", "死亡", "去世", "逝世", "离世", "轻生", "自杀", "坠亡",
    "地震", "洪水", "台风", "坍塌", "爆炸", "火灾", "矿难", "事故",
    "凶杀", "凶手", "命案", "判刑", "判决", "庭审", "逮捕", "刑拘", "警方通报", "落马",
    "审查调查", "双规", "受贿", "诈骗案", "拐卖", "宣判", "判赔", "起诉", "嫌犯", "通缉",
)
# 中风险：时政敏感、未证实、容易反转。
RISK_MEDIUM = (
    "网传", "网曝", "疑似", "据传", "传闻", "反转", "辟谣", "曝料", "知情人",
    "领导人", "总书记", "政治局", "国务院", "两会", "选举", "外交", "制裁",
)
# 广告法与平台规则：绝对化用语，选题可以做，宣传口径要注意。
RISK_AD = ("最", "第一", "唯一", "顶级", "永久", "根治", "包治")


@dataclass(frozen=True)
class Risk:
    level: str          # high / medium / none
    label: str
    reason: str


def _ascii_boundary(term: str) -> re.Pattern[str]:
    """英文词按词边界匹配：AI 不该命中 MAIL，但该命中 AI绘画 / AIGC。"""
    return re.compile(rf"(?<![A-Za-z]){re.escape(term)}(?![A-Za-z])", re.I)


_COMPILED: dict[str, list[re.Pattern[str]]] = {}


def _patterns(category: Category) -> list[re.Pattern[str]]:
    cached = _COMPILED.get(category.id)
    if cached is not None:
        return cached
    patterns = []
    for term in category.keywords:
        patterns.append(_ascii_boundary(term) if term.isascii() else re.compile(re.escape(term)))
    _COMPILED[category.id] = patterns
    return patterns


def _excluded(category: Category, title: str) -> bool:
    return any(term and term in title for term in category.exclude)


@dataclass
class Match:
    category: Category
    hits: list[str] = field(default_factory=list)

    @property
    def weight(self) -> float:
        """命中词越多越相关，但别让堆词把分数拉爆。"""
        return min(1.0, 0.55 + 0.15 * len(self.hits))


def classify(title: str, categories: tuple[Category, ...] = BUILTIN) -> list[Match]:
    """返回命中的类目（可能多个）。只按标题判，不含模型调用。"""
    if not title:
        return []
    matches: list[Match] = []
    for category in categories:
        if _excluded(category, title):
            continue
        hits = [term for term, pattern in zip(category.keywords, _patterns(category))
                if pattern.search(title)]
        if hits:
            matches.append(Match(category, hits))
    return matches


def risk_of(title: str) -> Risk:
    for term in RISK_HIGH:
        if term in title:
            return Risk("high", "高风险", f"命中「{term}」：灾难/伤亡/案件类，不建议蹭")
    for term in RISK_MEDIUM:
        if term in title:
            return Risk("medium", "需谨慎", f"命中「{term}」：时政或未证实信息，注意核实")
    return Risk("none", "", "")


def load_categories(custom_path: Path | None = None) -> tuple[Category, ...]:
    """内置词典 + 用户在 config/radar-categories.json 里加的自定义垂类。"""
    if custom_path is None or not custom_path.is_file():
        return BUILTIN
    try:
        raw = custom_path.read_bytes()
        if len(raw) > MAX_CUSTOM_BYTES:
            return BUILTIN
        document = json.loads(raw.decode("utf-8"))
    except (OSError, ValueError, UnicodeError):
        return BUILTIN
    rows = document.get("categories") if isinstance(document, dict) else None
    if not isinstance(rows, list):
        return BUILTIN
    merged = {category.id: category for category in BUILTIN}
    for row in rows[:MAX_CATEGORIES]:
        if not isinstance(row, dict):
            continue
        identifier, label = row.get("id"), row.get("label")
        keywords = row.get("keywords")
        if not isinstance(identifier, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,31}", identifier):
            continue
        if identifier in merged or not isinstance(label, str) or not label.strip():
            continue
        if not isinstance(keywords, list):
            continue
        terms = tuple(str(term).strip() for term in keywords[:MAX_TERMS]
                      if isinstance(term, (str, int, float)) and str(term).strip())
        if not terms:
            continue
        exclude = row.get("exclude") if isinstance(row.get("exclude"), list) else []
        merged[identifier] = Category(
            identifier, label.strip()[:40], terms,
            tuple(str(term).strip() for term in exclude[:MAX_TERMS] if str(term).strip()),
            str(row.get("hint", ""))[:80],
        )
    return tuple(merged.values())
