"""Interactive local Chrome session shared by Xiaohongshu readers."""
from pathlib import Path
from threading import Lock
from time import monotonic
from urllib.parse import urlsplit
import re

_lock = Lock()
HOME = "https://www.xiaohongshu.com/explore"


def allowed(url):
    try:
        u = urlsplit(url)
        return (u.scheme in ("http", "https") and not u.username and not u.password
                and u.port in (None, 443) and u.hostname in {
                    "www.xiaohongshu.com", "xiaohongshu.com", "xhslink.com",
                    "www.xhslink.com", "xhslink.cn", "www.xhslink.cn"})
    except ValueError:
        return False


def needs_browser(result):
    if result.comment_limit and allowed(result.url) and result.http_status == 200 and result.status in ("complete", "partial"):
        return True
    return (allowed(result.url) and not result.body and result.http_status in (0, 200, 401)
            and (result.status in ("empty", "partial") or result.http_status == 401
                 or (result.status == "restricted" and
                     any(s in result.reason for s in ("登录", "验证")))))


def read_note(page, result, seconds=180):
    deadline = monotonic() + seconds
    expected = re.search(r"/(?:explore|discovery/item|search_result)/([\da-f]{24})", result.url)
    retried = False
    image_deadline = None
    while monotonic() < deadline:
        if page.is_closed():
            return "已关闭浏览器，未读取到正文"
        page.wait_for_timeout(650)
        if not allowed(page.url):
            continue
        path = urlsplit(page.url).path
        if path in ("/", "/explore", "/explore/") and not retried and page.locator(".user.side-bar-component, .reds-user-avatar").count():
            retried = True
            page.goto(result.url, wait_until="domcontentloaded")
            continue
        note = re.fullmatch(r"/(?:explore|discovery/item|search_result)/([\da-f]{24})/?", path)
        if not note or (expected and expected[1] != note[1]):
            continue
        data = page.evaluate("""() => {
          const visible = s => [...document.querySelectorAll(s)].find(e => e.getClientRects().length)
          if (visible('.login-container, .login-modal, .captcha-container')) return null
          const body = visible('#detail-desc, .note-content .desc, #noteContainer .desc')
          const root = body?.closest('#noteContainer, .note-container') || visible('#noteContainer,.note-container')
          if (!root || (!body && !root.querySelector('.collect-wrapper'))) return null
          const slides = new Map()
          for (const img of root.querySelectorAll('.note-slider-img img, img.note-slider-img, .swiper-slide img, video[poster]')) {
            const slide = img.closest('.swiper-slide')
            if (slide?.classList.contains('swiper-slide-duplicate')) continue
            const src = img.poster || img.currentSrc || img.src
            if (!src || !src.startsWith('https://')) continue
            const host = new URL(src).hostname
            if (!host.endsWith('.xhscdn.com') || host.includes('avatar')) continue
            const index = Number(slide?.dataset.swiperSlideIndex ?? slides.size)
            if (!slides.has(index)) slides.set(index, src)
          }
          const images = slides.has(0) ? [...new Set([...slides].sort((a,b)=>a[0]-b[0]).map(x=>x[1]))] : []
          return [location.href, body?.innerText.trim() || '', visible('#detail-title, .note-content .title')?.innerText.trim(), images]
        }""")
        if data and data[0] == page.url and (data[1] or data[2] or data[3]):
            if not data[3] or not data[1]:
                image_deadline = image_deadline or monotonic() + 4
                if monotonic() < min(image_deadline, deadline - 0.7):
                    continue
            result.final_url, body, title, result.images = data
            result.body = body or result.body
            result.cover = result.images[0] if result.images else ""
            result.title = title or result.title
            result.status, result.source, result.http_status = "complete", "browser", 200
            if result.comment_limit:
                from follvkit.breakdown_studio.engagement import sample
                try:
                    result.engagement = sample(page, result.comment_limit)
                except Exception:
                    return "笔记已读取，评论区读取中断"
            return ""
    return "等待 3 分钟仍未读到正文，请确认笔记可见后重新获取"


def session(result=None):
    if result is not None and not needs_browser(result):
        return result.reason
    if not _lock.acquire(False):
        return "小红书窗口正在使用，请先完成当前操作"
    try:
        from playwright.sync_api import sync_playwright
        profile = Path.home() / ".follvkit" / "browser" / "xiaohongshu"
        profile.mkdir(mode=0o700, parents=True, exist_ok=True)
        with sync_playwright() as pw:
            ctx = pw.chromium.launch_persistent_context(str(profile), channel="chrome", headless=False,
                                                        no_viewport=True)
            try:
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
                page.route("**/*", lambda route: route.abort() if (
                    route.request.is_navigation_request() and route.request.frame == page.main_frame
                    and not allowed(route.request.url)) else route.continue_())
                page.goto(result.url if result else HOME, wait_until="domcontentloaded")
                if result:
                    return read_note(page, result)
                page.wait_for_event("close", timeout=180000)
                return "账号窗口已关闭"
            finally:
                ctx.close()
    except ImportError:
        return "本机缺少 Playwright，无法打开登录窗口"
    except Exception as exc:
        if "closed" in str(exc).lower():
            return "浏览器已关闭" if result is None else "浏览器已关闭，未读取到正文"
        return "浏览器打开或读取失败，请检查本机 Chrome 和网络后重试"
    finally:
        _lock.release()
