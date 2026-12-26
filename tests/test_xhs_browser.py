from follvkit.xhs_browser import allowed, needs_browser
from follvkit.breakdown_studio.collector import PageResult

def test_scope():
    assert allowed("https://xhslink.com/a/abc")
    assert allowed("https://www.xiaohongshu.com/explore/abc")
    for url in ["https://www.xiaohongshu.com.evil.org/", "https://localhost/", "https://www.xiaohongshu.com:8888/"]:
        assert not allowed(url)

def test_fallback():
    r = PageResult(url="https://www.xiaohongshu.com/explore/abc",status="restricted",reason="页面返回登录/验证页")
    assert needs_browser(r)
    r.http_status = 429
    assert not needs_browser(r)
    r.http_status, r.body = 200, "已有正文"
    assert not needs_browser(r)


def test_browser_replaces_login_page_art():
    from follvkit.xhs_browser import read_note

    class Page:
        url = "https://www.xiaohongshu.com/explore/" + "a" * 24
        def is_closed(self): return False
        def wait_for_timeout(self, ms): pass
        def evaluate(self, script):
            return [self.url, "正文", "标题", ["https://sns-webpic-qc.xhscdn.com/first.jpg"]]

    r = PageResult(url=Page.url, cover="logo.png", images=["logo.png"])
    assert read_note(Page(), r, 1) == ""
    assert r.images == ["https://sns-webpic-qc.xhscdn.com/first.jpg"]
    assert r.cover == r.images[0]
