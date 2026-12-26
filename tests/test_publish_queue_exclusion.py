"""发布队列「移出 / 恢复」的回归。

背景：小红书对自动发布做了风控提醒后，人工发布成了主路径。用户会把一些
「已经进到发布中心、但决定不发了」的平台稿移出队列——但**不能删内容**，
稿子还得留在内容库里，随时可以恢复。

这里守住三件事：
  1. 移出后队列不再出现该平台稿；
  2. 内容本身完好（平台稿还在、正文没丢）；
  3. 能恢复回来。
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))
sys.path.insert(0, str(PROJECT_ROOT / 'web'))

import app as web  # noqa: E402
from follvkit.content_workspace import ContentStore  # noqa: E402


@pytest.fixture()
def client(tmp_path, monkeypatch):
    """把内容库指到临时目录，避免碰到真实 outputs。"""
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    # 登录态探测会去读真实账号目录，这里统一当成已登录，避免 5xx
    monkeypatch.setattr(web, '_account_logged_in', lambda *a, **k: True)
    monkeypatch.setattr(web, '_account_login_state', lambda *a, **k: 'logged_in')
    # local_write_guard 会把「非本机写请求」判 403，这里伪装成本机来源
    local = 'http://127.0.0.1:7860'
    return TestClient(web.app, base_url=local, client=('127.0.0.1', 51234),
                      headers={'Origin': local}), tmp_path


def make_content(root: Path, spec_id: str = 'xiaohongshu/image') -> str:
    """建一篇带单个平台稿的内容，返回内容 id。

    create() 只生成草稿不落盘，所以这里显式 save 一次把目录建出来。
    """
    store = ContentStore(root)
    doc = store.create()
    key = doc['id']
    doc['title'] = '演示稿'
    doc['variants'] = [{
        'specId': spec_id, 'platform': spec_id.split('/')[0],
        'format': spec_id.split('/')[1], 'title': '标题', 'body': '正文',
        'tags': '', 'media': [], 'status': 'draft', 'basedOn': 0,
    }]
    store.save(key, doc)
    return key


def queue_spec_ids(client) -> list[str]:
    return [row['specId'] for row in client.get('/api/publish/queue').json()['rows']]


def test_excluding_a_variant_hides_it_from_the_queue(client):
    c, root = client
    key = make_content(root)
    assert 'xiaohongshu/image' in queue_spec_ids(c)

    resp = c.post('/api/publish/queue/exclusion', json={
        'contentId': key, 'specId': 'xiaohongshu/image', 'excluded': True, 'reason': '选题不合适',
    })
    assert resp.status_code == 200
    assert 'xiaohongshu/image' not in queue_spec_ids(c)


def test_exclusion_keeps_the_content_and_its_body(client):
    c, root = client
    key = make_content(root)
    c.post('/api/publish/queue/exclusion', json={
        'contentId': key, 'specId': 'xiaohongshu/image', 'excluded': True, 'reason': '先不发',
    })
    doc = ContentStore(root).get(key)
    variant = next(v for v in doc['variants'] if v['specId'] == 'xiaohongshu/image')
    assert variant['title'] == '标题', '内容不能被删或清空'
    assert variant['body'] == '正文'
    assert variant['excludedFromQueue'] is True
    assert variant['excludedReason'] == '先不发'


def test_restoring_puts_it_back_on_the_queue(client):
    c, root = client
    key = make_content(root)
    c.post('/api/publish/queue/exclusion', json={
        'contentId': key, 'specId': 'xiaohongshu/image', 'excluded': True,
    })
    assert 'xiaohongshu/image' not in queue_spec_ids(c)

    c.post('/api/publish/queue/exclusion', json={
        'contentId': key, 'specId': 'xiaohongshu/image', 'excluded': False,
    })
    assert 'xiaohongshu/image' in queue_spec_ids(c)
    doc = ContentStore(root).get(key)
    variant = next(v for v in doc['variants'] if v['specId'] == 'xiaohongshu/image')
    assert 'excludedReason' not in variant, '恢复后不该残留移出原因'


def test_unknown_variant_is_rejected(client):
    c, root = client
    key = make_content(root)
    resp = c.post('/api/publish/queue/exclusion', json={
        'contentId': key, 'specId': 'douyin/video', 'excluded': True,
    })
    assert resp.status_code == 404


def test_reason_is_bounded(client):
    c, root = client
    key = make_content(root)
    resp = c.post('/api/publish/queue/exclusion', json={
        'contentId': key, 'specId': 'xiaohongshu/image',
        'excluded': True, 'reason': 'x' * 500,
    })
    assert resp.status_code == 422, '超长原因应被 pydantic 拦下，而不是写进文件'


def test_excluded_list_shows_reason_and_disappears_after_restore(client):
    """移出后要能在「已移出」里看到原因，恢复后两边都干净。

    这条守的是可逆性：只给「移出」不给「看得到 + 恢复」，
    用户就不敢按那个按钮。
    """
    c, root = client
    key = make_content(root)
    assert c.get('/api/publish/queue/excluded').json()['count'] == 0

    c.post('/api/publish/queue/exclusion', json={
        'contentId': key, 'specId': 'xiaohongshu/image', 'excluded': True, 'reason': '等改图',
    })
    excluded = c.get('/api/publish/queue/excluded').json()
    assert excluded['count'] == 1
    row = excluded['rows'][0]
    assert row['excludedReason'] == '等改图'
    assert row['contentId'] == key
    assert row['title'] == '标题', '已移出列表也要能读到内容，便于判断要不要恢复'
    assert c.get('/api/publish/queue').json()['count'] == 0, '主队列里不该再有它'

    c.post('/api/publish/queue/exclusion', json={
        'contentId': key, 'specId': 'xiaohongshu/image', 'excluded': False,
    })
    assert c.get('/api/publish/queue/excluded').json()['count'] == 0
    assert c.get('/api/publish/queue').json()['count'] == 1
