"""对标账号主页链接与分享文本解析（RI-026）。

安全与合规边界：
- 只用本地规则与受控公开网页读取（复用 breakdown_studio.collector.fetch_page 的 SSRF/跳转/字节数限制）；
- 绝不绕过登录墙或验证码；遇到 401/403/登录页/人机验证立即停止，如实返回状态与说明，
  保留已解析出的平台/名称等局部信息，交由用户手动补充；
- 绝不采集或存储评论区。
"""
from __future__ import annotations

import re
import urllib.parse
from typing import Any, Callable

from follvkit.breakdown_studio import collector

SUPPORTED_PLATFORMS: tuple[str, ...] = (
    "小红书",
    "抖音",
    "B站",
    "微博",
    "知乎",
    "公众号",
    "快手",
    "头条",
    "其他",
)

_URL_RE = re.compile(r"https?://[^\s<>\"'）)】\]，。；]+")
_PLATFORM_KEYWORDS: tuple[tuple[str, str], ...] = (
    ("小红书", "小红书"),
    ("xiaohongshu", "小红书"),
    ("xhslink", "小红书"),
    ("抖音", "抖音"),
    ("douyin", "抖音"),
    ("哔哩哔哩", "B站"),
    ("bilibili", "B站"),
    ("b站", "B站"),
    ("微博", "微博"),
    ("weibo", "微博"),
    ("知乎", "知乎"),
    ("zhihu", "知乎"),
    ("公众号", "公众号"),
    ("微信公众", "公众号"),
    ("快手", "快手"),
    ("kuaishou", "快手"),
    ("今日头条", "头条"),
    ("头条", "头条"),
)

_HANDLE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("小红书", re.compile(r"xiaohongshu\.com/user/profile/([A-Za-z0-9_-]+)", re.I)),
    ("抖音", re.compile(r"douyin\.com/user/([A-Za-z0-9_-]+)", re.I)),
    ("B站", re.compile(r"space\.bilibili\.com/(\d+)", re.I)),
    ("微博", re.compile(r"weibo\.(?:com|cn)/(?:u|n)/([A-Za-z0-9_%-]+)", re.I)),
    ("知乎", re.compile(r"zhihu\.com/(?:people|org)/([A-Za-z0-9_.-]+)", re.I)),
    ("快手", re.compile(r"kuaishou\.com/profile/([A-Za-z0-9_-]+)", re.I)),
)

_METRIC_PATTERNS: dict[str, re.Pattern[str]] = {
    "followers": re.compile(r"(?:粉丝(?:数)?|关注者)\s*[:：]?\s*([0-9]+(?:\.[0-9]+)?\s*[万亿wWkK+]?)"),
    "works_count": re.compile(r"(?:作品(?:数)?|笔记(?:数)?|投稿(?:数)?|文章(?:数)?)\s*[:：]?\s*([0-9]+(?:\.[0-9]+)?\s*[万wWkK+]?)"),
    "likes_total": re.compile(r"(?:获赞(?:与收藏)?|总点赞|点赞(?:数)?)\s*[:：]?\s*([0-9]+(?:\.[0-9]+)?\s*[万亿wWkK+]?)"),
}

_BIO_RE = re.compile(r"(?:简介|签名|个人介绍|介绍|bio)\s*[:：]\s*(.+)", re.I)
_CLEAN_SITE_SUFFIX = re.compile(
    r"\s*(?:[-–—_|｜·]\s*(?:小红书|抖音|哔哩哔哩|bilibili|B站|微博|知乎|快手|今日头条|个人主页|主页|的个人空间|的微博).*|"
    r"的(?:小红书|抖音|个人主页|主页|个人空间|微博|知乎).*)$",
    re.I,
)
_TRAILING_PROFILE_SUFFIX = re.compile(
    r"(?:的)?(?:小红书|抖音|微博|知乎|B站|哔哩哔哩)?(?:个人主页|用户主页|个人空间|主页)$",
    re.I,
)
_GENERIC_PLATFORM_PREFIX_RE = re.compile(
    r"^(?:小红书|xiaohongshu|抖音|douyin|哔哩哔哩|bilibili|b站|微博|weibo|知乎|zhihu|快手|kuaishou|今日头条|公众号|微信公众平台)"
    r"(?:\s*(?:[-–—_|｜·:：,，(\（].*|\s+.*|官网|网页版|短视频|app|首页|主页|登录|安全验证))?$",
    re.I,
)
_GENERIC_SITE_SLOGANS: tuple[str, ...] = (
    "你的生活兴趣社区",
    "你的生活指南",
    "标记我的生活",
    "记录美好生活",
    "随时随地发现新鲜事",
    "有问题，就会有答案",
    "有问题就会有答案",
    "拥抱每一种生活",
    "发现更多精彩",
    "干杯~",
    "抖音网页版",
    "小红书网页版",
    "Sina Visitor System",
    "安全验证",
    "验证码",
    "页面不存在",
    "访问受限",
    "内容无法查看",
    "请先登录",
    "扫码登录",
    "登录/注册",
)
_NOISE_NAME_RE = re.compile(
    r"(?:小红书|抖音|哔哩哔哩|bilibili|微博|知乎|快手|登录|安全验证|验证码|你的生活指南|你的生活兴趣社区|打开.*App)",
    re.I,
)


def normalize_platform(value: str) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    if raw in SUPPORTED_PLATFORMS:
        return raw
    lowered = raw.lower()
    for token, label in _PLATFORM_KEYWORDS:
        if token.lower() in lowered:
            return label
    return raw[:32]


def detect_platform(url: str = "", text: str = "") -> str:
    if url:
        host = (urllib.parse.urlsplit(url).hostname or "").lower()
        for domain, label in collector.PLATFORMS.items():
            if host == domain or host.endswith("." + domain):
                return label
        if "space.bilibili.com" in host:
            return "B站"
    haystack = f"{url}\n{text}".lower()
    for token, label in _PLATFORM_KEYWORDS:
        if token.lower() in haystack:
            return label
    return ""


def extract_handle(url: str) -> str:
    if not url:
        return ""
    for _platform, pattern in _HANDLE_PATTERNS:
        match = pattern.search(url)
        if match:
            return urllib.parse.unquote(match.group(1))[:80]
    return ""


def _clean_account_name(value: str) -> str:
    text = (value or "").strip()
    text = re.sub(r"^[【\[《「@]+|[】\]》」]+$", "", text).strip()
    # 先去站点后缀（如 " - 小红书"），再去残留的 "的主页 / 的个人空间"
    text = _CLEAN_SITE_SUFFIX.sub("", text).strip()
    text = _TRAILING_PROFILE_SUFFIX.sub("", text).strip()
    text = re.sub(r"\s+", " ", text)
    if not text or len(text) > 80:
        return text[:80]
    return text


def _is_generic_site_title(value: str) -> bool:
    raw = (value or "").strip()
    if not raw or len(raw) < 2:
        return True
    lowered = raw.lower()
    if _GENERIC_PLATFORM_PREFIX_RE.fullmatch(raw):
        return True
    if any(slogan.lower() in lowered for slogan in _GENERIC_SITE_SLOGANS):
        return True
    cleaned = _clean_account_name(raw)
    if not cleaned or len(cleaned) < 2:
        return True
    if cleaned.lower() in {
        "小红书", "抖音", "哔哩哔哩", "bilibili", "b站", "微博", "知乎", "快手",
        "今日头条", "头条", "公众号", "登录", "注册", "首页", "主页", "的主页",
        "个人主页", "用户主页", "个人空间",
    }:
        return True
    if _GENERIC_PLATFORM_PREFIX_RE.fullmatch(cleaned):
        return True
    return False


def _is_generic_site_bio(value: str) -> bool:
    text = (value or "").strip()
    if not text:
        return True
    lowered = text.lower()
    return any(
        marker.lower() in lowered
        for marker in (
            "登录后查看",
            "请先登录",
            "扫码登录",
            "你的生活兴趣社区",
            "你的生活指南",
            "标记我的生活",
            "记录美好生活",
            "随时随地发现新鲜事",
            "有问题，就会有答案",
            "拥抱每一种生活",
        )
    )


def extract_public_metrics(text: str) -> dict[str, str]:
    """仅抽取公开可见的粉丝/作品/获赞数字，不碰评论区。"""
    source = (text or "").strip()
    if not source:
        return {}
    out: dict[str, str] = {}
    for key, pattern in _METRIC_PATTERNS.items():
        match = pattern.search(source)
        if match:
            out[key] = re.sub(r"\s+", "", match.group(1))
    return out


def parse_account_text(raw_text: str) -> dict[str, Any]:
    """纯本地规则解析粘贴的账号主页链接或平台分享文本。"""
    raw = (raw_text or "").strip()
    urls = [m.rstrip(".,;，。；、") for m in _URL_RE.findall(raw)]
    url = urls[0] if urls else ""
    platform = detect_platform(url, raw)
    handle = extract_handle(url)

    without_url = _URL_RE.sub(" ", raw)
    without_noise = re.sub(
        r"(复制本条信息|打开.{0,8}(?:App|APP|app)|查看(?:他的|她的|Ta的|TA的)?主页|查看精彩内容|"
        r"长按复制|点击链接|复制链接|分享自|我在小红书发现了(?:一个)?宝藏博主|"
        r"快来看看这个博主|关注(?:他|她|TA)?的(?:主页|账号))",
        " ",
        without_url,
    )

    name = ""
    # 1) 「【xxx的主页】」或「【博主名 - 平台】」
    bracket = re.search(r"【([^】]{1,80})】", without_url)
    if bracket:
        candidate = _clean_account_name(bracket.group(1))
        if candidate and not _is_generic_site_title(candidate):
            name = candidate

    # 2) 「博主/账号/作者：xxx」
    if not name:
        m = re.search(r"(?:博主|账号|作者|UP主|达人|名称)\s*[:：]\s*([^\s|｜,，。\n]{1,50})", without_noise)
        if m:
            candidate = _clean_account_name(m.group(1))
            if candidate and not _is_generic_site_title(candidate):
                name = candidate

    # 3) 「@账号名」
    if not name:
        m = re.search(r"@([^\s|｜,，。\n]{1,40})", without_noise)
        if m:
            candidate = _clean_account_name(m.group(1))
            if candidate and not _is_generic_site_title(candidate):
                name = candidate

    # 4) 纯文字首行（无链接或链接外有干净名称）
    if not name:
        lines = [line.strip() for line in without_noise.splitlines() if line.strip()]
        for line in lines:
            if _BIO_RE.match(line) or any(p.search(line) for p in _METRIC_PATTERNS.values()):
                continue
            candidate = _clean_account_name(line)
            if candidate and 1 <= len(candidate) <= 40 and not _NOISE_NAME_RE.fullmatch(candidate):
                if not _is_generic_site_title(candidate):
                    name = candidate
                    break

    bio = ""
    bio_match = _BIO_RE.search(without_url)
    if bio_match:
        bio = bio_match.group(1).strip()[:500]

    metrics = extract_public_metrics(without_url)

    return {
        "url": url,
        "platform": platform,
        "handle": handle,
        "name": name,
        "bio": bio,
        "metrics": metrics,
        "raw": raw[:4000],
    }


def resolve_account_input(
    raw_text: str,
    *,
    fetch: bool = True,
    fetcher: Callable[..., collector.PageResult] | None = None,
) -> dict[str, Any]:
    """解析链接/分享文本，并在有 http(s) 链接且允许时做一次受控公开元信息读取。

    遇到登录墙、验证码或网络失败时立即停止，绝不绕过，保留已解析的字段并说明原因。
    """
    parsed = parse_account_text(raw_text)
    url = parsed["url"]
    name = parsed["name"]
    platform = parsed["platform"]
    handle = parsed["handle"]
    bio = parsed["bio"]
    metrics = dict(parsed["metrics"])
    fetch_status = "manual"
    fetch_note = ""

    if url and fetch:
        run_fetch = fetcher or collector.fetch_page
        page = run_fetch(url, allow_fixture=False)
        if page.platform and not platform:
            platform = normalize_platform(page.platform)
        if page.final_url and not handle:
            handle = extract_handle(page.final_url)

        if page.status in {"restricted", "login", "captcha"}:
            fetch_status = "restricted"
            fetch_note = (
                f"{page.reason or '该平台主页需要登录或触发安全验证'}；"
                "已停止自动读取（不绕过登录/验证码），已保留本地解析结果，可手动补充名称与简介。"
            )
        elif page.status == "failed":
            fetch_status = "failed"
            fetch_note = (
                f"{page.reason or '公开主页读取失败'}；已保留链接与本地解析信息，请手动填写账号名称或稍后重试。"
            )
        elif page.status == "empty":
            fetch_status = "partial"
            fetch_note = "页面未返回公开元信息，请手动确认账号名称与简介。"
        else:
            # 公开页面可读：只读取公开标题、简介与文本中可见公开数字，绝不读评论区
            raw_candidates = [v.strip() for v in (page.author, page.title) if (v or "").strip()]
            extracted_from_page = False
            if not name:
                for raw_title in raw_candidates:
                    if _is_generic_site_title(raw_title):
                        continue
                    candidate = _clean_account_name(raw_title)
                    if candidate and not _is_generic_site_title(candidate):
                        name = candidate
                        extracted_from_page = True
                        break
            generic_title_only = bool(raw_candidates) and not extracted_from_page and all(
                _is_generic_site_title(raw_title) for raw_title in raw_candidates
            )
            if not bio and page.description:
                desc = page.description.strip()
                if not _is_generic_site_bio(desc):
                    bio = desc[:500]
            page_metrics = extract_public_metrics(f"{page.description}\n{page.body[:4000]}")
            for k, v in page_metrics.items():
                metrics.setdefault(k, v)
            fetch_status = "ok" if (name or bio or metrics) else "partial"
            if generic_title_only and not name:
                fetch_status = "partial"
                fetch_note = (
                    "页面仅返回平台通用标题，未能提取真实昵称；"
                    "已保留平台与链接，请手动填写账号昵称。"
                )
            elif fetch_status == "ok":
                fetch_note = "已从公开主页读取基础信息（未读取评论区）。"
            else:
                fetch_note = "已连通主页，但未识别出更多公开字段，可手动补充。"
    elif url and not fetch:
        fetch_status = "partial"
        fetch_note = "已按本地规则解析链接（未联网抓取）。"
    elif name or bio or metrics:
        fetch_status = "ok"
        fetch_note = "已按本地规则从分享文本解析基础信息。"
    else:
        fetch_status = "manual"
        fetch_note = "未识别到链接或账号名，可直接手动填写名称、平台与备注。"

    return {
        "name": name,
        "platform": platform or ("其他" if url else ""),
        "handle": handle,
        "url": url,
        "bio": bio,
        "metrics": metrics,
        "fetchStatus": fetch_status,
        "fetchNote": fetch_note,
        "parsed": bool(name or platform or url or bio or metrics),
    }
