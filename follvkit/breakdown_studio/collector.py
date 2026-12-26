"""受控采集：分享文本解析 + 链接抓取 + 登录页/空壳识别。

安全边界（对应 03 文档「持久化与执行」）：

- 只允许 http/https；禁止带凭据的 URL。
- 每次跳转重新校验目标地址；默认拒绝私网、回环、链路本地与保留地址。
- 唯一例外：本地验收样张路径（``/api/breakdown-studio/fixtures/``）允许回环，
  但它只用于本地验收，材料来源会标成「本地验收样张」。
- 超时、最大字节数、最多 2 次网络尝试、最多 5 次跳转；只接受文本/HTML/JSON。
- 页面文本只当数据，后续分析器不会执行其中的任何指令。
"""
from __future__ import annotations

import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from html.parser import HTMLParser
from ipaddress import ip_address, ip_network

MAX_BYTES = 2 * 1024 * 1024
TIMEOUT = 8.0
MAX_REDIRECTS = 5
MAX_ATTEMPTS = 2
MAX_IMAGES = 24
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/125.0 Safari/537.36 FollvKitBreakdownStudio/1.0"
)

_PRIVATE_NETS = [ip_network(net) for net in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
    "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16",
    "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4",
    "240.0.0.0/4", "::1/128", "fc00::/7", "fe80::/10", "ff00::/8", "2001:db8::/32",
)]

PLATFORMS = {
    "xiaohongshu.com": "小红书",
    "xhslink.com": "小红书",
    "douyin.com": "抖音",
    "iesdouyin.com": "抖音",
    "bilibili.com": "B站",
    "b23.tv": "B站",
    "weibo.com": "微博",
    "weibo.cn": "微博",
    "zhihu.com": "知乎",
    "mp.weixin.qq.com": "公众号",
    "weixin.qq.com": "公众号",
    "toutiao.com": "头条",
    "kuaishou.com": "快手",
}

LOGIN_MARKERS = (
    "登录后查看", "请先登录", "请登录", "扫码登录", "登录/注册", "立即登录",
    "安全验证", "验证码", "访问过于频繁", "操作频繁", "内容无法查看",
    "笔记不存在", "页面不存在", "你访问的页面不见了", "打开小红书App",
)
CAPTCHA_MARKERS = ("验证码", "安全验证", "滑动验证", "人机验证", "captcha", "verify")
EMPTY_MARKERS = ("暂无内容", "内容为空", "加载失败")


@dataclass
class PageResult:
    url: str
    final_url: str = ""
    status: str = "unavailable"      # complete | partial | unavailable | restricted | login | captcha | empty | failed
    reason: str = ""
    attempts: int = 0
    http_status: int = 0
    bytes: int = 0
    title: str = ""
    author: str = ""
    description: str = ""
    body: str = ""
    cover: str = ""
    images: list[str] = field(default_factory=list)
    videos: list[str] = field(default_factory=list)
    platform: str = ""
    content_type: str = ""
    source: str = "webpage"
    error: str = ""
    engagement: dict = field(default_factory=dict)
    comment_limit: int = 0

    @property
    def readable(self) -> bool:
        return bool((self.title or "").strip() or (self.body or "").strip())


class _Extractor(HTMLParser):
    """轻量正文抽取：不引第三方解析库，避免新增依赖。"""

    _SKIP = {"script", "style", "noscript", "svg", "nav", "header", "footer", "aside", "form"}
    _BLOCK = {"p", "div", "section", "article", "main", "br", "li", "h1", "h2", "h3",
              "h4", "blockquote", "tr", "figcaption"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title = ""
        self.meta: dict[str, str] = {}
        self.text_parts: list[str] = []
        self.article_parts: list[str] = []
        self.images: list[str] = []
        self.videos: list[str] = []
        self._skip_depth = 0
        self._in_title = False
        self._article_depth = 0
        self._jsonld: list[str] = []
        self._in_jsonld = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        values = {k.lower(): (v or "") for k, v in attrs}
        if tag == "script":
            if "ld+json" in (values.get("type") or "").lower():
                self._in_jsonld = True
            else:
                self._skip_depth += 1
            return
        if tag in self._SKIP:
            self._skip_depth += 1
            return
        if tag == "title":
            self._in_title = True
        if tag == "meta":
            key = (values.get("property") or values.get("name") or "").lower()
            content = values.get("content") or ""
            if key and content:
                self.meta.setdefault(key, content)
        if tag in {"article", "main"}:
            self._article_depth += 1
        if tag in self._BLOCK:
            self.text_parts.append("\n")
            if self._article_depth:
                self.article_parts.append("\n")
        if tag == "img":
            src = values.get("src") or values.get("data-src") or values.get("data-original") or ""
            if src:
                self.images.append(src)
        if tag in {"video", "source"}:
            src = values.get("src") or ""
            if src:
                self.videos.append(src)
            if tag == "video" and values.get("poster"):
                self.images.append(values["poster"])

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag == "script":
            if self._in_jsonld:
                self._in_jsonld = False
            elif self._skip_depth:
                self._skip_depth -= 1
            return
        if tag in self._SKIP and self._skip_depth:
            self._skip_depth -= 1
            return
        if tag == "title":
            self._in_title = False
        if tag in {"article", "main"} and self._article_depth:
            self._article_depth -= 1
        if tag in self._BLOCK:
            self.text_parts.append("\n")
            if self._article_depth:
                self.article_parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._in_jsonld:
            self._jsonld.append(data)
            return
        if self._in_title:
            self.title += data
            return
        if self._skip_depth:
            return
        text = data.strip()
        if not text:
            return
        self.text_parts.append(text)
        if self._article_depth:
            self.article_parts.append(text)

    @property
    def body(self) -> str:
        raw = "".join(self.article_parts) if len("".join(self.article_parts).strip()) > 40 \
            else "".join(self.text_parts)
        return _clean_text(raw)

    @property
    def jsonld(self) -> str:
        return "".join(self._jsonld)


def _clean_text(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = [re.sub(r"[ \t\u3000]+", " ", line).strip() for line in text.split("\n")]
    kept: list[str] = []
    for line in lines:
        if not line:
            if kept and kept[-1] != "":
                kept.append("")
            continue
        kept.append(line)
    return "\n".join(kept).strip()


def _platform_for(url: str) -> str:
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    for domain, label in PLATFORMS.items():
        if host == domain or host.endswith("." + domain):
            return label
    return ""


def _is_fixture_url(url: str) -> bool:
    parts = urllib.parse.urlsplit(url)
    host = (parts.hostname or "").lower()
    return host in {"127.0.0.1", "localhost", "::1"} and \
        parts.path.startswith("/api/breakdown-studio/fixtures/")


def validate_url(url: str, *, allow_fixture: bool = True) -> str:
    """返回规范化 URL；不合法直接抛 ValueError（附可行动原因）。"""
    raw = (url or "").strip()
    if not raw:
        raise ValueError("链接为空")
    parts = urllib.parse.urlsplit(raw)
    if parts.scheme not in {"http", "https"}:
        raise ValueError("只支持 http/https 链接")
    if parts.username or parts.password:
        raise ValueError("链接不能包含账号密码")
    host = (parts.hostname or "").strip()
    if not host:
        raise ValueError("链接缺少域名")
    if allow_fixture and _is_fixture_url(raw):
        return raw
    try:
        infos = socket.getaddrinfo(host, parts.port or (443 if parts.scheme == "https" else 80),
                                   type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"域名解析失败：{host}") from exc
    for info in infos:
        address = info[4][0]
        try:
            ip = ip_address(address)
        except ValueError:
            continue
        if any(ip in net for net in _PRIVATE_NETS):
            raise ValueError("该地址指向本机或内网，已阻止访问")
    return raw


class _RedirectGuard(urllib.request.HTTPRedirectHandler):
    def __init__(self, allow_fixture: bool) -> None:
        super().__init__()
        self.allow_fixture = allow_fixture
        self.count = 0

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        self.count += 1
        if self.count > MAX_REDIRECTS:
            raise urllib.error.HTTPError(newurl, code, "跳转次数过多", headers, fp)
        validate_url(newurl, allow_fixture=self.allow_fixture)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _decode(raw: bytes, content_type: str) -> str:
    charset = ""
    match = re.search(r"charset=([\w-]+)", content_type, re.I)
    if match:
        charset = match.group(1)
    for candidate in (charset, "utf-8", "gb18030"):
        if not candidate:
            continue
        try:
            return raw.decode(candidate, errors="replace")
        except LookupError:
            continue
    return raw.decode("utf-8", errors="replace")


_STRONG_LOGIN = ("登录后查看", "请先登录", "扫码登录", "安全验证", "验证码", "访问过于频繁",
                 "内容无法查看", "笔记不存在", "页面不存在")


def _login_state(title: str, text: str) -> str:
    haystack = f"{title}\n{text}".lower()
    if any(marker.lower() in haystack for marker in CAPTCHA_MARKERS):
        # 长正文里偶尔出现「验证码」不一定是墙；只在文本很短时判成验证页
        if len(text) < 800 or any(m.lower() in title.lower() for m in CAPTCHA_MARKERS):
            return "captcha"
    if any(marker.lower() in haystack for marker in _STRONG_LOGIN):
        return "login"
    if len(text) < 400 and any(marker.lower() in haystack for marker in LOGIN_MARKERS):
        return "login"
    return ""


def classify_page(html_text: str, *, title_hint: str = "") -> PageResult:
    parser = _Extractor()
    try:
        parser.feed(html_text)
        parser.close()
    except Exception:  # noqa: BLE001 —— 畸形 HTML 按已解析部分处理
        pass
    og_title = parser.meta.get("og:title") or parser.meta.get("twitter:title") or ""
    title = _clean_text(og_title or parser.title or title_hint)
    author = (parser.meta.get("author") or parser.meta.get("article:author")
              or parser.meta.get("og:article:author") or "")
    description = _clean_text(
        parser.meta.get("og:description") or parser.meta.get("description") or "")
    body = parser.body
    jsonld = parser.jsonld
    if jsonld:
        m = re.search(r'"articleBody"\s*:\s*"(.+?)"', jsonld, re.S)
        if m and len(m.group(1)) > len(body):
            body = _clean_text(m.group(1).encode("utf-8").decode("unicode_escape", "ignore"))
        if not author:
            m = re.search(r'"author"\s*:\s*\{[^}]*"name"\s*:\s*"(.+?)"', jsonld, re.S)
            if m:
                author = m.group(1)
    state = _login_state(title, f"{description}\n{body}")
    if state in {"login", "captcha"}:
        # 登录页/验证码常把整页壳文本当正文；保留标题，正文不冒充原文
        return PageResult(
            url="", status="restricted",
            reason=("页面返回登录/验证页，正文不可读" if state == "login"
                    else "页面要求人机验证，正文不可读"),
            title=title, author=author, description=description, body="",
            cover=_absolute_image(parser.meta.get("og:image") or "", ""),
            images=[],
            source="fixture" if title_hint else "webpage",
        )
    if not title and not body:
        return PageResult(url="", status="empty", reason="页面没有可读标题和正文，可能是空壳页",
                          description=description, source="webpage")
    if len(body) < 60 and not title:
        return PageResult(url="", status="empty", reason="页面正文过短，未识别到作品内容",
                          title=title, description=description, source="webpage")
    images = []
    for src in [parser.meta.get("og:image") or ""] + parser.images:
        absolute = _absolute_image(src, "")
        if absolute and absolute not in images and not absolute.startswith("data:"):
            images.append(absolute)
    return PageResult(
        url="", status="complete" if len(body) >= 60 else "partial",
        reason="" if len(body) >= 60 else "只取到标题/摘要，正文偏短",
        title=title[:300], author=author[:120], description=description,
        body=body[:120_000], cover=images[0] if images else "", images=images[:MAX_IMAGES],
        videos=parser.videos[:8], source="webpage",
    )


def _absolute_image(src: str, base: str) -> str:
    if not src:
        return ""
    try:
        return urllib.parse.urljoin(base, src) if base else src
    except ValueError:
        return ""


# ---------------------------------------------------------------------------
# 本地验收样张：只用于演示「标题能从分享文本拿到、正文返回登录页」这条真实路径
# ---------------------------------------------------------------------------

FIXTURES = {
    "xhs-login-wall": {
        "title": "我感觉营养挺均衡的呀……",
        "author": "小满的日常",
        "html": """<!doctype html><html><head><meta charset="utf-8">
<title>我感觉营养挺均衡的呀…… - 小红书</title>
<meta property="og:title" content="我感觉营养挺均衡的呀……">
<meta property="og:description" content="登录后查看完整笔记">
<meta name="author" content="小满的日常">
</head><body>
<div class="login-panel"><h1>登录后查看完整内容</h1>
<p>请先登录，扫码或手机号登录后即可查看笔记正文、图片与评论。</p>
<button>登录 / 注册</button></div>
</body></html>""",
    },
}


def fetch_fixture(name: str) -> PageResult:
    fixture = FIXTURES.get(name)
    if not fixture:
        return PageResult(url="", status="failed", reason="未知的本地样张", source="fixture")
    result = classify_page(fixture["html"], title_hint=fixture["title"])
    result.url = f"fixture://xhs/{name}"
    result.final_url = "https://www.xiaohongshu.com/explore/fixture-login-wall"
    result.attempts = 1
    result.http_status = 200
    result.bytes = len(fixture["html"].encode("utf-8"))
    result.platform = "小红书"
    result.author = result.author or fixture["author"]
    result.source = "fixture"
    result.reason = "本地验收样张：页面结构与小红书登录页一致；正文不可读，未伪造"
    return result


def fetch_page(url: str, *, allow_fixture: bool = True,
               opener_factory=None) -> PageResult:
    """抓取一条链接，最多 2 次网络尝试。任何异常都收敛成 PageResult。"""
    if allow_fixture and url.startswith("fixture://"):
        return fetch_fixture(url.rsplit("/", 1)[-1])
    try:
        validate_url(url, allow_fixture=allow_fixture)
    except ValueError as exc:
        return PageResult(url=url, status="failed", reason=str(exc), source="webpage")

    attempts = 0
    last_error = ""
    for attempt in range(MAX_ATTEMPTS):
        attempts += 1
        redirect = _RedirectGuard(allow_fixture)
        opener = opener_factory(redirect) if opener_factory else urllib.request.build_opener(redirect)
        request = urllib.request.Request(url, headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.5",
        })
        try:
            with opener.open(request, timeout=TIMEOUT) as response:
                content_type = response.headers.get("Content-Type", "")
                raw = response.read(MAX_BYTES + 1)
                if len(raw) > MAX_BYTES:
                    return PageResult(url=url, final_url=response.geturl(),
                                      status="restricted", reason="页面超过 2MB，已停止读取",
                                      attempts=attempts, http_status=response.status,
                                      bytes=len(raw), source="webpage")
                if not any(k in content_type.lower() for k in
                           ("text/", "html", "json", "xml", "javascript")):
                    return PageResult(url=url, final_url=response.geturl(),
                                      status="restricted",
                                      reason=f"返回的不是网页文本（{content_type or '未知类型'}）",
                                      attempts=attempts, http_status=response.status,
                                      bytes=len(raw), source="webpage")
                text = _decode(raw, content_type)
                parsed = classify_page(text)
                parsed.url = url
                parsed.final_url = response.geturl()
                parsed.http_status = response.status
                parsed.attempts = attempts
                parsed.bytes = len(raw)
                parsed.platform = _platform_for(parsed.final_url)
                parsed.content_type = content_type
                parsed.source = "webpage"
                parsed.cover = _absolute_image(parsed.cover, parsed.final_url)
                parsed.images = [_absolute_image(src, parsed.final_url) for src in parsed.images]
                parsed.images = [src for src in parsed.images if src][:MAX_IMAGES]
                return parsed
        except urllib.error.HTTPError as exc:
            last_error = f"HTTP {exc.code}"
            if exc.code in {401, 403, 404, 410, 429}:
                reason = {
                    401: "页面要求登录（HTTP 401）",
                    403: "平台拒绝访问（HTTP 403），可能需要登录",
                    404: "页面不存在或已删除（HTTP 404）",
                    410: "页面已失效（HTTP 410）",
                    429: "访问过于频繁（HTTP 429），请稍后再试",
                }[exc.code]
                return PageResult(url=url, status="restricted" if exc.code != 404 else "empty",
                                  reason=reason, attempts=attempts, http_status=exc.code,
                                  source="webpage", error=reason)
            if attempt + 1 < MAX_ATTEMPTS:
                time.sleep(0.4)
                continue
        except (urllib.error.URLError, TimeoutError, socket.timeout, OSError) as exc:
            last_error = str(getattr(exc, "reason", exc))
            if attempt + 1 < MAX_ATTEMPTS:
                time.sleep(0.4)
                continue
        except Exception as exc:  # noqa: BLE001 —— 采集失败不能拖垮接口
            last_error = str(exc)
            break
    return PageResult(url=url, status="failed",
                      reason=f"抓取失败：{last_error or '网络不可用'}", attempts=attempts,
                      source="webpage", error=last_error)


# ---------------------------------------------------------------------------
# 分享文本解析
# ---------------------------------------------------------------------------

_URL_RE = re.compile(r"https?://[^\s<>\"'）)】\]]+")
_TITLE_WRAP_RE = re.compile(r"[《「【“\"]([^》」】”\"]{2,120})[》」】”\"]")


def _detect_platform_from_text(text: str) -> str:
    for label in ("小红书", "抖音", "B站", "哔哩哔哩", "微博", "知乎", "公众号", "快手"):
        if label in text:
            return "B站" if label == "哔哩哔哩" else label
    match = _URL_RE.search(text)
    if match:
        return _platform_for(match.group(0))
    return ""


def _clean_title(value: str) -> str:
    value = value.strip()
    value = re.sub(r"\s*[-|｜]\s*(小红书|抖音|微博|B站|哔哩哔哩).*$", "", value)
    value = re.sub(r"^[【\[]|[】\]]$", "", value).strip()
    value = re.sub(r"\s+", " ", value)
    return value[:MAX_TITLE] if value else ""


def parse_share_text(text: str) -> dict:
    """把分享文本/正文拆成平台、标题、正文、作者、链接、标签与噪音判定。

    不猜测正文：如果输入只有链接，body 为空；如果输入是整段正文，第一行当标题，
    其余保留为正文，并在 ``body_source`` 里标明。用户可以在界面里再校正。
    """
    raw = (text or "").strip()
    urls = []
    for match in _URL_RE.findall(raw):
        cleaned = match.rstrip(".,;，。；、")
        if cleaned not in urls:
            urls.append(cleaned)
    url = urls[0] if urls else ""
    platform = _detect_platform_from_text(raw)

    without_urls = _URL_RE.sub(" ", raw)
    without_urls = re.sub(r"(复制本条信息|打开APP|打开App|查看精彩内容|长按复制|"
                          r"点击链接|复制链接|分享自|来自小红书|来自抖音)", " ", without_urls)
    lines = [line.strip() for line in without_urls.splitlines()]
    lines = [line for line in lines if line and line not in {"-", "—", "|"}]

    title = ""
    author = ""
    # 1) 分享卡片最常见的「【标题 - 作者 | 平台】」
    bracket = re.search(r"【([^】]{2,200})】", without_urls)
    if bracket:
        inner = bracket.group(1)
        inner = re.sub(r"\s*[|｜]\s*(小红书|抖音|微博|B站|哔哩哔哩).*$", "", inner).strip()
        parts = re.split(r"\s+[-—]\s+", inner, maxsplit=1)
        if len(parts) == 2 and 2 <= len(parts[0]) <= 120:
            title, author = parts[0].strip(), parts[1].strip()
        elif 2 <= len(inner) <= 120:
            title = inner
    # 2) 书名号/引号包裹的标题
    if not title:
        match = _TITLE_WRAP_RE.search(without_urls)
        if match:
            title = _clean_title(match.group(1))
    # 3) 第一行
    if not title and lines:
        candidate = lines[0]
        candidate = re.sub(r"^[\d\s.、]+", "", candidate)
        if len(candidate) <= 120 and not re.search(r"^(作者|by|@)", candidate, re.I):
            title = _clean_title(candidate)
    if not author:
        match = re.search(r"(?:作者|by)[:：\s]+([^\s|｜,，。]{1,40})", without_urls, re.I)
        if match:
            author = match.group(1).strip()
        else:
            match = re.search(r"@([^\s|｜,，。]{1,30})", without_urls)
            if match:
                author = match.group(1).strip()

    # 正文：分享文本里的平台提示绝不能当正文（旧拆解就是在这里凭空拿到「正文」）。
    body = ""
    body_source = ""
    share_noise = re.compile(
        r"(复制本条信息|打开.{0,6}(?:App|APP|app)|查看精彩内容|长按复制|点击链接|"
        r"复制链接|分享自|来自小红书|来自抖音|小红书\s*[-|｜]|扫码|"
        r"你的生活指南|超好用的|笔记|打开看看)", re.I)
    share_like_input = bool(url) or bool(re.search(
        r"(复制本条信息|打开.{0,6}(?:App|APP|app)|查看精彩内容|分享自)", raw))
    candidates = lines[1:]
    if share_like_input:
        candidates = [line for line in candidates if not share_noise.search(line)]
    candidates = [line for line in candidates if len(line.strip()) >= 2]
    candidate_text = "\n".join(candidates).strip()
    if not url:
        if len(candidate_text) >= 20:
            body = candidate_text
            body_source = "manual"
        elif len(raw) > 160 and title and not share_like_input:
            # 单段较长：整段保留，避免把正文误当标题
            body = raw
            body_source = "manual"
    elif len(candidate_text) >= 80:
        # 分享文本里夹带大段正文的情况（用户手动粘贴）
        body = candidate_text
        body_source = "manual"

    hashtags = re.findall(r"#([^#\s]{1,30})", raw)
    share_like = bool(url) and platform in {"小红书", "抖音", "微博", "B站", "快手", "知乎"}
    return {
        "url": url,
        "urls": urls,
        "platform": platform,
        "title": title,
        "author": author,
        "body": body[:120_000],
        "body_source": body_source,
        "hashtags": hashtags[:20],
        "share_like": share_like,
        "raw": raw[:200_000],
        "has_url": bool(url),
        "has_readable_text": bool(title or body),
    }
