import json
import os
import time

import pytest
from follvkit.content_workspace import ContentStore, clean_imported_body


def test_import_and_independent_save(tmp_path):
    for name in ('one', 'two'):
        p = tmp_path / name
        p.mkdir()
        (p / 'meta.json').write_text(json.dumps({'title': name, 'image_order': [{'file': 'cover.png'}]}))
        (p / '正文.txt').write_text('original')
        (p / 'cover.png').write_bytes(b'image')
    store = ContentStore(tmp_path)
    a = store.get('one')
    assert a['body'] == 'original'
    assert a['media'] == ['one/cover.png']
    a['body'] = 'edited'
    saved = store.save('one', a)
    assert saved['revision'] == 1
    assert store.get('two')['body'] == 'original'
    # 唯一真相：保存要把正文写回项目自己的正文文件，而不是只留一份隐藏副本
    assert (tmp_path / 'one/正文.txt').read_text() == 'edited'
    with pytest.raises(ValueError, match='冲突'):
        store.save('one', a)


def test_paths_and_corrupt_data(tmp_path):
    store = ContentStore(tmp_path)
    for key in ('../escape', '_login', '.', '/tmp'):
        with pytest.raises(ValueError):
            store.get(key)
    doc = store.create()
    doc['media'] = ['../secret.png']
    with pytest.raises(ValueError):
        store.save(doc['id'], doc)


def test_publication_snapshot_is_idempotent(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    snapshot = dict(doc, body='published text')
    store.record_publish(doc['id'], 'xiaohongshu', 'event1', snapshot)
    store.record_publish(doc['id'], 'xiaohongshu', 'event1', snapshot)
    got = store.get(doc['id'])
    assert got['status'] == 'published'
    assert len(got['publications']) == 1
    assert got['publications'][0]['snapshot']['body'] == 'published text'


def test_api_and_linked_calendar(tmp_path, monkeypatch):
    from web import app as web
    from fastapi.testclient import TestClient
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    monkeypatch.setattr(web, 'SCHEDULE_FILE', tmp_path / '_schedule.json')
    client = TestClient(web.app, base_url='http://localhost:7860', headers={'Origin': 'http://localhost:7860'})
    response = client.post('/api/contents', json={})
    assert response.status_code == 200
    doc = response.json()
    schedule = client.post('/api/schedule', json=dict(title='draft', date='2026-12-07', content_id=doc['id'], platform='小红书', status='draft')).json()
    web._record_content_publish(doc['id'], 'event', '小红书', doc, 'published')
    web._record_content_publish(doc['id'], 'event', '小红书', doc, 'published')
    items = client.get('/api/schedule').json()
    assert len(items) == 1
    assert items[0]['id'] == schedule['id']
    assert items[0]['status'] == 'published'
    assert client.get('/api/contents/' + doc['id']).json()['status'] == 'published'


def _seed_logged_in(web, tmp_path, monkeypatch, platform: str) -> None:
    login_dir = tmp_path / '_login'
    login_dir.mkdir(parents=True, exist_ok=True)
    (login_dir / f'{platform}.json').write_text('{"state": "success"}', encoding='utf-8')
    monkeypatch.setattr(web, 'LOGIN_DIR', login_dir)
    monkeypatch.setattr(web, 'BROWSER_PROFILES', tmp_path / '_browser_profiles')


def test_publish_endpoint_uses_content_context(tmp_path, monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from web import app as web
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    monkeypatch.setattr(web, 'SCHEDULE_FILE', tmp_path / '_schedule.json')
    monkeypatch.setattr(web, '_require_automated_publishing', lambda: None)
    _seed_logged_in(web, tmp_path, monkeypatch, 'juejin')
    monkeypatch.setattr(web, '_publish_env', lambda: {})
    monkeypatch.setattr(web.subprocess, 'run', lambda *a, **k: SimpleNamespace(returncode=0, stdout='', stderr=''))
    doc = ContentStore(tmp_path).create()
    result = asyncio.run(web.api_publish('juejin', web.PublishRequest(title='test', body='body', content_id=doc['id'], content_revision=0)))
    assert result['ok']
    assert ContentStore(tmp_path).get(doc['id'])['status'] == 'published'


def test_account_status_does_not_depend_on_publish_request():
    from web import app as web
    assert isinstance(web._account_logged_in('unknown', {'backend':'unsupported'}), bool)


def test_malformed_document_is_one_error_row(tmp_path):
    p = tmp_path / 'broken'; p.mkdir()
    (p / '.follvkit-content.json').write_text('{}')
    docs = ContentStore(tmp_path).list()
    assert len(docs) == 1 and docs[0]['error']


def test_schedule_save_reuses_pending_item(tmp_path, monkeypatch):
    import asyncio
    from web import app as web
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    monkeypatch.setattr(web, 'SCHEDULE_FILE', tmp_path / '_schedule.json')
    doc = ContentStore(tmp_path).create()
    req = web.ScheduleItem(title='draft', date='2026-12-07', content_id=doc['id'], platform='小红书', status='draft')
    first = asyncio.run(web.api_schedule_create(req))
    second = asyncio.run(web.api_schedule_create(req))
    assert first['id'] == second['id']
    web._record_content_publish(doc['id'], 'event', '小红书', doc, 'published')
    assert len(web._read_schedule()) == 1


def test_successful_publish_survives_record_error(tmp_path, monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from web import app as web
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    monkeypatch.setattr(web, 'SCHEDULE_FILE', tmp_path / '_schedule.json')
    monkeypatch.setattr(web, '_require_automated_publishing', lambda: None)
    _seed_logged_in(web, tmp_path, monkeypatch, 'juejin')
    monkeypatch.setattr(web, '_publish_env', lambda: {})
    monkeypatch.setattr(web.subprocess, 'run', lambda *a, **k: SimpleNamespace(returncode=0, stdout='', stderr=''))
    def broken(*a): raise OSError('disk unavailable')
    monkeypatch.setattr(web, '_record_content_publish', broken)
    doc = ContentStore(tmp_path).create()
    result = asyncio.run(web.api_publish('juejin', web.PublishRequest(title='test', body='body', content_id=doc['id'], content_revision=0)))
    assert result['ok'] is True
    assert '勿重复发布' in result['message']


def test_legacy_nested_images_and_ambiguous_body(tmp_path):
    p = tmp_path/'legacy'; (p/'assets').mkdir(parents=True)
    (p/'assets/a.jpg').write_bytes(b'jpg')
    (p/'meta.json').write_text(json.dumps({'title':'历史稿件','image_order':[{'file':'assets/a.jpg'}]}))
    (p/'a.md').write_text('first'); (p/'b.md').write_text('second')
    doc = ContentStore(tmp_path).get('legacy')
    assert doc['media'] == ['legacy/assets/a.jpg']
    assert doc['body'] == '' and doc['import_warning']
    assert len(doc['source_files']) == 2


def test_failed_platform_publish_does_not_mark_published(tmp_path, monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from web import app as web
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    monkeypatch.setattr(web, 'SCHEDULE_FILE', tmp_path / '_schedule.json')
    monkeypatch.setattr(web, '_require_automated_publishing', lambda: None)
    _seed_logged_in(web, tmp_path, monkeypatch, 'juejin')
    monkeypatch.setattr(web, '_publish_env', lambda: {})
    monkeypatch.setattr(web.subprocess, 'run', lambda *a, **k: SimpleNamespace(returncode=1, stdout='', stderr='failed'))
    doc = ContentStore(tmp_path).create()
    result = asyncio.run(web.api_publish('juejin', web.PublishRequest(title='test', body='body', content_id=doc['id'], content_revision=0)))
    assert result['ok'] is False
    assert ContentStore(tmp_path).get(doc['id'])['status'] == 'draft'


def test_unlinked_legacy_calendar_record_is_preserved(tmp_path, monkeypatch):
    from web import app as web
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    monkeypatch.setattr(web, 'SCHEDULE_FILE', tmp_path/'_schedule.json')
    old={'id':'legacy','title':'same title','status':'draft','platform':'小红书'}
    web._write_schedule([old])
    store=ContentStore(tmp_path); doc=store.create();doc['title']='same title'
    web._record_content_publish(doc['id'],'event','小红书',doc,'published')
    assert web._read_schedule()[0] == old


def test_create_does_not_touch_disk_until_saved(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    assert not (tmp_path / doc['id']).exists()
    assert doc['revision'] == 0
    doc['title'] = '第一篇'
    doc['body'] = '正文'
    saved = store.save(doc['id'], doc)
    assert (tmp_path / doc['id']).is_dir()
    assert saved['revision'] == 1
    assert (tmp_path / doc['id'] / 'note.md').read_text() == '正文'


def test_save_writes_project_manifest_not_strict_meta(tmp_path):
    p = tmp_path / 'xhs'; p.mkdir()
    legacy = {'title': '旧', 'platform': '小红书', 'image_order': [{'file': 'assets/a.jpg'}],
              'hashtags': ['#a', '#b'], 'caption': 'x' * 120}
    (p / 'meta.json').write_text(json.dumps(legacy))
    (p / 'assets').mkdir()
    (p / 'assets/a.jpg').write_bytes(b'jpg')
    (p / 'note.md').write_text('# 旧\n\n正文\n\n#a #b')
    store = ContentStore(tmp_path)
    doc = store.get('xhs')
    assert doc['body'] == '正文'
    assert doc['tags'] == 'a,b'
    doc['title'] = '新标题'; doc['body'] = '新正文'; doc['tags'] = '甲,乙'; doc['status'] = 'ready'
    store.save('xhs', doc)
    manifest = json.loads((p / '.follvkit.json').read_text())
    assert manifest['title'] == '新标题'
    assert manifest['tags'] == ['甲', '乙']
    assert manifest['status'] == 'ready'
    assert manifest['deliverables'] == ['assets/a.jpg']
    # 严格 schema 的 meta.json 保持原样，不被编辑器改写
    assert json.loads((p / 'meta.json').read_text()) == legacy
    assert (p / 'note.md').read_text() == '新正文'


def test_body_file_is_updated_not_duplicated(tmp_path):
    p = tmp_path / 'p'; p.mkdir()
    (p / '文章.txt').write_text('旧正文')
    store = ContentStore(tmp_path)
    doc = store.get('p')
    doc['body'] = '新正文'
    store.save('p', doc)
    assert (p / '文章.txt').read_text() == '新正文'
    assert not (p / 'note.md').exists()


def test_platform_names_are_normalised_for_publishing(tmp_path):
    for name, expect in (('抖音', 'douyin'), ('公众号', 'wechat-oa'), ('哔哩哔哩', 'bilibili')):
        p = tmp_path / name; p.mkdir()
        (p / 'meta.json').write_text(json.dumps({'title': name, 'platform': name}))
        assert ContentStore(tmp_path).get(name)['platforms'] == [expect]


def test_unknown_platform_is_not_silently_kept(tmp_path):
    p = tmp_path / 'weird'; p.mkdir()
    (p / 'meta.json').write_text(json.dumps({'title': 'w', 'platform': '某新平台'}))
    doc = ContentStore(tmp_path).get('weird')
    assert doc['platforms'] == ['xiaohongshu']   # 回退到默认，而不是留着中文让发布页认不出


def test_imported_body_drops_heading_and_trailing_tags():
    assert clean_imported_body('# 标题\n\n正文', '标题') == '正文'
    assert clean_imported_body('正文\n\n#a #b') == '正文'
    assert clean_imported_body('# 不是标题行\n\n正文', '别的标题') == '# 不是标题行\n\n正文'


def test_legacy_doc_migrates_to_master_and_variants(tmp_path):
    p = tmp_path / 'legacy'; p.mkdir()
    (p / 'meta.json').write_text(json.dumps({'title': '旧稿', 'platform': '小红书'}))
    (p / 'note.md').write_text('# 旧稿\n\n正文')
    (p / 'cover.png').write_bytes(b'img')
    store = ContentStore(tmp_path)
    doc = store.get('legacy')
    assert doc['master']['title'] == '旧稿'
    assert doc['master']['body'] == '正文'
    assert [v['specId'] for v in doc['variants']] == ['xiaohongshu/image']
    assert doc['variants'][0]['media'] == ['legacy/cover.png']


def test_variant_save_mirrors_legacy_and_round_trips(tmp_path):
    p = tmp_path / 'p'; p.mkdir()
    (p / 'a.png').write_bytes(b'a'); (p / 'b.png').write_bytes(b'b')
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': '母版', 'body': '母版正文', 'tags': '甲', 'media': ['p/a.png'], 'version': 1}
    doc['variants'] = [
        {'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
         'title': '小红书', 'body': '小红书正文', 'tags': '甲,乙',
         'media': ['p/a.png'], 'status': 'draft', 'basedOn': 1},
        {'specId': 'douyin/video', 'platform': 'douyin', 'format': 'video',
         'title': '抖音', 'body': '抖音正文', 'tags': '丙',
         'media': ['p/b.png'], 'status': 'ready', 'basedOn': 1},
    ]
    saved = store.save(doc['id'], doc)
    assert saved['platforms'] == ['xiaohongshu', 'douyin']
    assert saved['title'] == '母版'
    assert saved['overrides'] == {'xiaohongshu': '小红书正文', 'douyin': '抖音正文'}
    again = store.get(doc['id'])
    assert [v['specId'] for v in again['variants']] == ['xiaohongshu/image', 'douyin/video']
    assert again['master']['version'] == 1


def test_variant_publish_records_spec_and_status(tmp_path):
    p = tmp_path / 'p'; p.mkdir()
    (p / 'a.png').write_bytes(b'a')
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': '母版', 'body': '正文', 'tags': '', 'media': ['p/a.png'], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': '标题', 'body': '正文', 'tags': '', 'media': ['p/a.png'],
        'status': 'ready', 'basedOn': 1,
    }]
    saved = store.save(doc['id'], doc)
    published = store.record_publish(
        saved['id'], 'xiaohongshu', 'evt', {'title': '标题', 'body': '正文', 'media': ['p/a.png']},
        'published', spec_id='xiaohongshu/image', format='image', url='https://example.com/a',
    )
    assert published['variants'][0]['status'] == 'published'
    assert published['publications'][-1]['specId'] == 'xiaohongshu/image'
    assert published['publications'][-1]['url'] == 'https://example.com/a'
    assert published['status'] == 'published'


def test_variant_media_outside_outputs_is_rejected(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': 'b', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': 't', 'body': 'b', 'tags': '', 'media': ['../secret.png'],
        'status': 'draft', 'basedOn': 1,
    }]
    with pytest.raises(ValueError, match='媒体'):
        store.save(doc['id'], doc)


def test_publication_endpoint_records_variant(tmp_path, monkeypatch):
    from web import app as web
    from fastapi.testclient import TestClient
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    client = TestClient(web.app, base_url='http://localhost:7860',
                        headers={'Origin': 'http://localhost:7860'})
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': 'b', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': 't', 'body': 'b', 'tags': '', 'media': [],
        'status': 'ready', 'basedOn': 1,
    }]
    saved = store.save(doc['id'], doc)
    response = client.post(f"/api/contents/{saved['id']}/publications",
                           json={'specId': 'xiaohongshu/image', 'url': 'https://example.com/p'})
    assert response.status_code == 200
    result = response.json()
    assert result['variants'][0]['status'] == 'published'
    assert result['publications'][-1]['specId'] == 'xiaohongshu/image'
    assert result['publications'][-1]['url'] == 'https://example.com/p'


def test_external_body_update_reaches_master_and_blocks_stale_save(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': '旧母版', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': 't', 'body': '旧平台稿', 'tags': '', 'media': [],
        'status': 'draft', 'basedOn': 1,
    }]
    saved = store.save(doc['id'], doc)
    body_file = tmp_path / doc['id'] / 'note.md'
    body_file.write_text('Agent 新写的正文')
    future = time.time() + 10
    os.utime(body_file, (future, future))
    again = store.get(doc['id'])
    assert again['body'] == 'Agent 新写的正文'
    assert again['master']['body'] == 'Agent 新写的正文'
    assert again['master']['version'] == 2
    with pytest.raises(ValueError, match='冲突'):
        store.save(doc['id'], saved)


def test_export_metadata_carries_variant_spec(tmp_path):
    import zipfile
    from follvkit.manual_publish import build_package
    media = tmp_path / 'p' / 'a.png'
    media.parent.mkdir(parents=True)
    media.write_bytes(b'png')
    package = build_package(tmp_path, 'xiaohongshu', '标题', '正文', '标签',
                            ['p/a.png'], True, spec_id='xiaohongshu/image', format='image')
    with zipfile.ZipFile(package) as archive:
        manifest = json.loads(archive.read('manifest.json'))
    assert manifest['specId'] == 'xiaohongshu/image'
    assert manifest['format'] == 'image'


def test_publish_endpoint_uses_variant_snapshot(tmp_path, monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from web import app as web
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    monkeypatch.setattr(web, 'SCHEDULE_FILE', tmp_path / '_schedule.json')
    monkeypatch.setattr(web, '_require_automated_publishing', lambda: None)
    _seed_logged_in(web, tmp_path, monkeypatch, 'xiaohongshu')
    monkeypatch.setattr(web, '_publish_env', lambda: {})
    monkeypatch.setattr(web.subprocess, 'run', lambda *a, **k: SimpleNamespace(returncode=0, stdout='', stderr=''))
    assets = tmp_path / 'c' / 'assets'
    assets.mkdir(parents=True)
    (assets / 'a.png').write_bytes(b'png')
    (assets / 'v.mp4').write_bytes(b'mp4')
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': '母版', 'body': '母版正文', 'tags': '母版', 'media': [], 'version': 1}
    doc['variants'] = [
        {'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
         'title': '图文标题', 'body': '图文正文', 'tags': '图文',
         'media': ['c/assets/a.png'], 'status': 'ready', 'basedOn': 1},
        {'specId': 'xiaohongshu/video', 'platform': 'xiaohongshu', 'format': 'video',
         'title': '视频标题', 'body': '视频正文', 'tags': '视频',
         'media': ['c/assets/v.mp4'], 'status': 'ready', 'basedOn': 1},
    ]
    saved = store.save(doc['id'], doc)
    result = asyncio.run(web.api_publish('xiaohongshu', web.PublishRequest(
        title='WRONG', body='WRONG', media=[], tags='WRONG',
        content_id=doc['id'], content_revision=saved['revision'],
        specId='xiaohongshu/video', format='video',
    )))
    assert result['ok']
    after = store.get(doc['id'])
    statuses = {variant['specId']: variant['status'] for variant in after['variants']}
    assert statuses['xiaohongshu/video'] == 'published'
    assert statuses['xiaohongshu/image'] == 'ready'
    event = after['publications'][-1]
    assert event['specId'] == 'xiaohongshu/video'
    assert event['snapshot']['title'] == '视频标题'
    assert event['snapshot']['body'] == '视频正文'


def test_migration_marks_mixed_media_as_needs_review(tmp_path):
    p = tmp_path / 'mixed'; p.mkdir()
    (p / 'meta.json').write_text(json.dumps({'title': '混合素材', 'platform': '小红书'}))
    (p / 'note.md').write_text('正文')
    (p / 'a.png').write_bytes(b'png')
    (p / 'b.mp4').write_bytes(b'mp4')
    doc = ContentStore(tmp_path).get('mixed')
    assert doc['variants'][0]['specId'] == 'xiaohongshu/image'
    assert doc['variants'][0]['needsReview'] is True


def test_update_publication_format_clears_inferred_flag(tmp_path):
    p = tmp_path / 'p'; p.mkdir()
    (p / 'a.png').write_bytes(b'png')
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': 'b', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': 't', 'body': 'b', 'tags': '', 'media': ['p/a.png'],
        'status': 'draft', 'basedOn': 1,
    }]
    saved = store.save(doc['id'], doc)
    store.record_publish(
        saved['id'], '小红书', 'evt', {'title': 't', 'body': 'b', 'media': ['p/a.png']}, 'published')
    published = store.get(saved['id'])
    event = published['publications'][-1]
    assert event['specId'] == 'xiaohongshu/image'
    assert event['formatInferred'] is True
    corrected = store.update_publication(saved['id'], 'evt', 'xiaohongshu/video', 'video')
    event = corrected['publications'][-1]
    assert event['specId'] == 'xiaohongshu/video'
    assert event['format'] == 'video'
    assert 'formatInferred' not in event


def test_legacy_save_reconciles_variants(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': '旧母版', 'body': '旧正文', 'tags': '旧标签', 'media': [], 'version': 1}
    doc['variants'] = [
        {'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
         'title': '旧母版', 'body': '旧正文', 'tags': '旧标签', 'media': [],
         'status': 'draft', 'basedOn': 1},
        {'specId': 'douyin/video', 'platform': 'douyin', 'format': 'video',
         'title': '抖音专属', 'body': '抖音专属正文', 'tags': '抖音', 'media': [],
         'status': 'ready', 'basedOn': 1},
    ]
    saved = store.save(doc['id'], doc)
    payload = store.get(doc['id'])
    payload['title'] = '新母版'
    payload['body'] = '新正文'
    payload['tags'] = '新标签'
    payload['platforms'] = ['xiaohongshu']
    updated = store.save(doc['id'], payload)
    variants = {variant['specId']: variant for variant in updated['variants']}
    assert variants['xiaohongshu/image']['title'] == '新母版'
    assert variants['xiaohongshu/image']['body'] == '新正文'
    # 旧页移除的平台不再留下孤岛稿，正文归档到 removedVariants 以免丢内容
    assert 'douyin/video' not in variants
    removed = updated['removedVariants'][-1]
    assert removed['specId'] == 'douyin/video'
    assert removed['title'] == '抖音专属'
    assert removed['body'] == '抖音专属正文'


def test_variant_files_are_agent_visible_and_adopted(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': '母版', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': 't', 'body': '平台稿正文', 'tags': '', 'media': [],
        'status': 'draft', 'basedOn': 1,
    }]
    saved = store.save(doc['id'], doc)
    target = tmp_path / doc['id'] / 'variants' / 'xiaohongshu-image.md'
    assert target.read_text() == '平台稿正文'
    target.write_text('Agent 改的平台稿')
    future = time.time() + 10
    os.utime(target, (future, future))
    again = store.get(doc['id'])
    assert again['variants'][0]['body'] == 'Agent 改的平台稿'
    assert again['variants'][0]['bodyUpdatedExternally'] is True
    with pytest.raises(ValueError, match='平台稿'):
        store.save(doc['id'], saved)


def test_skill_run_is_persisted_and_deduped(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    run = {'id': 'r1', 'skill': 'xhs-note-creator', 'specId': 'xiaohongshu/image',
           'summary': '改写标题', 'before': {'title': 'a', 'body': 'b', 'tags': ''}}
    store.record_skill_run(doc['id'], run)
    again = store.record_skill_run(doc['id'], {**run, 'summary': '改写标题（重跑）'})
    assert len(again['skillRuns']) == 1
    assert again['skillRuns'][0]['summary'] == '改写标题（重跑）'
    assert store.get(doc['id'])['skillRuns'][0]['id'] == 'r1'


def test_legacy_save_does_not_fan_out_placeholder_platforms(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': 'b', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': 'm', 'body': 'b', 'tags': '', 'media': [],
        'status': 'draft', 'basedOn': 1,
    }]
    saved = store.save(doc['id'], doc)
    payload = store.get(doc['id'])
    # 旧页面把平台占位写成 6 个，但没有为它们写正文
    payload['platforms'] = ['xiaohongshu', 'douyin', 'kuaishou', 'zhihu', 'juejin', 'toutiao']
    payload['overrides'] = {}
    updated = store.save(doc['id'], payload)
    assert [v['specId'] for v in updated['variants']] == ['xiaohongshu/image']


def test_legacy_save_does_not_collapse_same_platform_formats(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': '母版', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [
        {'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
         'title': 'm', 'body': '母版', 'tags': '', 'media': [],
         'status': 'draft', 'basedOn': 1},
        {'specId': 'xiaohongshu/video', 'platform': 'xiaohongshu', 'format': 'video',
         'title': '视频标题', 'body': '视频正文', 'tags': '', 'media': [],
         'status': 'draft', 'basedOn': 1},
    ]
    saved = store.save(doc['id'], doc)
    payload = store.get(doc['id'])
    payload['body'] = '母版改过'
    payload['platforms'] = ['xiaohongshu']
    payload['overrides'] = {'xiaohongshu': '旧页写的正文'}
    updated = store.save(doc['id'], payload)
    variants = {v['specId']: v for v in updated['variants']}
    # 图片版跟随母版；视频版保留自己的正文，不被旧页的 overrides 覆盖
    assert variants['xiaohongshu/image']['body'] == '母版改过'
    assert variants['xiaohongshu/video']['body'] == '视频正文'


def test_new_editor_delete_archives_variant_body(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': '母版', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [
        {'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
         'title': '图文', 'body': '重要正文', 'tags': '甲', 'media': [],
         'status': 'draft', 'basedOn': 1},
        {'specId': 'douyin/video', 'platform': 'douyin', 'format': 'video',
         'title': '抖音', 'body': '抖音正文', 'tags': '乙', 'media': [],
         'status': 'draft', 'basedOn': 1},
    ]
    saved = store.save(doc['id'], doc)
    # 新编辑器删除抖音版：只发回剩下的 variants
    updated = store.save(doc['id'], {
        **saved,
        'variants': [saved['variants'][0]],
        'revision': saved['revision'],
    })
    assert [v['specId'] for v in updated['variants']] == ['xiaohongshu/image']
    archived = updated['removedVariants'][-1]
    assert archived['specId'] == 'douyin/video'
    assert archived['body'] == '抖音正文'
    # 再次保存同一状态不应重复归档
    again = store.save(doc['id'], {
        **updated,
        'variants': [updated['variants'][0]],
        'revision': updated['revision'],
    })
    assert len(again['removedVariants']) == 1


def test_blank_master_title_is_normalized(tmp_path):
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': '', 'body': '', 'tags': '', 'media': [], 'version': 0}
    doc['variants'] = []
    saved = store.save(doc['id'], doc)
    assert saved['master']['title'] == '未命名内容'
    assert saved['title'] == '未命名内容'


def _schedule_doc(store):
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': 'b', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': 't', 'body': 'b', 'tags': '', 'media': [],
        'status': 'draft', 'basedOn': 1,
    }]
    return store.save(doc['id'], doc)


def test_schedule_freezes_snapshot_and_can_be_cleared(tmp_path):
    store = ContentStore(tmp_path)
    saved = _schedule_doc(store)
    out = store.set_schedule(saved['id'], 'xiaohongshu/image', 1_800_000_000)
    variant = out['doc']['variants'][0]
    assert variant['scheduledStatus'] == 'pending'
    assert variant['scheduledSnapshot']['title'] == 't'
    # 排期后改正文，快照不动
    edited = store.get(saved['id'])
    edited['variants'][0]['body'] = '改过的正文'
    store.save(saved['id'], edited)
    again = store.get(saved['id'])['variants'][0]
    assert again['scheduledSnapshot']['body'] == 'b'
    cleared = store.set_schedule(saved['id'], 'xiaohongshu/image', None)
    assert 'scheduledAt' not in cleared['doc']['variants'][0]


def test_due_schedules_only_returns_pending_past(tmp_path):
    store = ContentStore(tmp_path)
    saved = _schedule_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_000)
    due = store.due_schedules(now=2_000)
    assert len(due) == 1 and due[0]['specId'] == 'xiaohongshu/image'
    assert store.due_schedules(now=500) == []
    store.mark_schedule(saved['id'], 'xiaohongshu/image', 'done')
    assert store.due_schedules(now=2_000) == []


def test_mark_missed_only_marks_without_publishing(tmp_path):
    store = ContentStore(tmp_path)
    saved = _schedule_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_000)
    marked = store.mark_missed(now=5_000)
    assert len(marked) == 1
    variant = store.get(saved['id'])['variants'][0]
    assert variant['scheduledStatus'] == 'missed'
    assert variant['status'] == 'draft'
    assert store.get(saved['id'])['publications'] == []


def test_schedule_does_not_publish_on_missed(tmp_path):
    store = ContentStore(tmp_path)
    saved = _schedule_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_000)
    store.mark_missed(now=2_000)
    doc = store.get(saved['id'])
    assert doc['publications'] == []
    assert doc['variants'][0]['scheduledStatus'] == 'missed'


def test_schedule_state_machine_only_allows_known_states(tmp_path):
    store = ContentStore(tmp_path)
    saved = _schedule_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_800_000_000)
    with pytest.raises(ValueError, match='排期状态'):
        store.mark_schedule(saved['id'], 'xiaohongshu/image', 'whatever')
    done = store.mark_schedule(saved['id'], 'xiaohongshu/image', 'failed', '账号未登录')
    variant = done['variants'][0]
    assert variant['scheduledStatus'] == 'failed'
    assert '账号' in variant['scheduledMessage']
    # 失败后不再进入 due，避免重复执行
    assert store.due_schedules(now=1_900_000_000) == []


def test_scheduled_publish_prefers_frozen_snapshot(tmp_path):
    """排期后改稿，发布必须用排期时冻结的快照，而不是最新稿。"""
    store = ContentStore(tmp_path)
    d = tmp_path / 'p'; d.mkdir()
    (d / 'a.png').write_bytes(b'png')
    doc = store.create()
    doc['master'] = {'title': 'm', 'body': 'b', 'tags': '', 'media': ['p/a.png'], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': '排期时的标题', 'body': '排期时的正文', 'tags': '甲',
        'media': ['p/a.png'], 'status': 'draft', 'basedOn': 1,
    }]
    saved = store.save(doc['id'], doc)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1000)

    edited = store.get(saved['id'])
    edited['variants'][0]['title'] = '后来改的标题'
    edited['variants'][0]['body'] = '后来改的正文'
    store.save(saved['id'], edited)

    due = store.due_schedules(now=2000)
    assert len(due) == 1
    assert due[0]['snapshot']['title'] == '排期时的标题'
    assert due[0]['snapshot']['body'] == '排期时的正文'


def test_recently_due_schedule_is_not_treated_as_missed(tmp_path):
    """刚过点 1 分钟内的排期不应被判成漏发，应留给常驻扫描正常执行。"""
    store = ContentStore(tmp_path)
    saved = _schedule_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_000)
    # 到点 30 秒：不该标 missed
    assert store.mark_missed(now=1_030) == []
    assert store.get(saved['id'])['variants'][0]['scheduledStatus'] == 'pending'
    # 到点 5 分钟：算漏发
    assert len(store.mark_missed(now=1_300)) == 1
    assert store.get(saved['id'])['variants'][0]['scheduledStatus'] == 'missed'


def test_clear_pending_schedule_only_touches_pending(tmp_path):
    store = ContentStore(tmp_path)
    saved = _schedule_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_800_000_000)
    cleared = store.clear_pending_schedule(saved['id'], 'xiaohongshu/image')
    assert 'scheduledAt' not in cleared['variants'][0]
    # 已完成的排期不动
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_800_000_000)
    store.mark_schedule(saved['id'], 'xiaohongshu/image', 'done')
    again = store.clear_pending_schedule(saved['id'], 'xiaohongshu/image')
    assert again['variants'][0]['scheduledStatus'] == 'done'


def test_stuck_running_is_marked_failed_not_republished(tmp_path):
    """执行中途进程崩了：状态停在 running，必须收成 failed，不能自动重发。"""
    store = ContentStore(tmp_path)
    saved = _schedule_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_000)
    store.mark_schedule(saved['id'], 'xiaohongshu/image', 'running', at=1_000)

    # 刚开始卡住：不处理，避免把正在跑的判成死掉
    assert store.recover_stuck_running(now=1_100) == []
    assert store.get(saved['id'])['variants'][0]['scheduledStatus'] == 'running'

    # 超过阈值：收成 failed，且不产生发布记录
    recovered = store.recover_stuck_running(now=2_000)
    assert len(recovered) == 1
    doc = store.get(saved['id'])
    variant = doc['variants'][0]
    assert variant['scheduledStatus'] == 'failed'
    assert '核对' in variant['scheduledMessage']
    assert doc['publications'] == []
    # 卡住过的不能被 due_schedules 再捡起来重发
    assert store.due_schedules(now=9_999_999) == []


def test_login_state_distinguishes_unknown_from_logged_out(tmp_path, monkeypatch):
    """没有标记文件但 profile 有痕迹 → unknown；什么都没有 → logged_out。

    这条钉住的是：不能因为标记文件被删就断言账号未登录。
    """
    from web import app as web

    profiles = tmp_path / 'profiles'
    (profiles / 'XiaohongshuProfile' / 'Default').mkdir(parents=True)
    login_dir = tmp_path / '_login'
    login_dir.mkdir()
    monkeypatch.setattr(web, 'BROWSER_PROFILES', profiles)
    monkeypatch.setattr(web, 'LOGIN_DIR', login_dir)
    cfg = {'backend': 'xhs', 'name': '小红书', 'profile': 'XiaohongshuProfile'}

    # 没有标记文件，但 profile 里登录过 → unknown（不是 logged_out）
    assert web._account_login_state('xiaohongshu', cfg) == web.LOGIN_UNKNOWN
    assert web._account_logged_in('xiaohongshu', cfg) is False

    # 标记文件写 success → logged_in
    (login_dir / 'xiaohongshu.json').write_text('{"state": "success"}', encoding='utf-8')
    assert web._account_login_state('xiaohongshu', cfg) == web.LOGIN_OK
    assert web._account_logged_in('xiaohongshu', cfg) is True

    # 标记文件写 expired → logged_out
    (login_dir / 'xiaohongshu.json').write_text('{"state": "expired"}', encoding='utf-8')
    assert web._account_login_state('xiaohongshu', cfg) == web.LOGIN_OUT

    # profile 也不存在 → logged_out（从没登录过）
    empty = tmp_path / 'empty-profiles'
    empty.mkdir()
    monkeypatch.setattr(web, 'BROWSER_PROFILES', empty)
    (login_dir / 'xiaohongshu.json').unlink()
    assert web._account_login_state('xiaohongshu', cfg) == web.LOGIN_OUT


def test_successful_schedule_clears_previous_failure_message(tmp_path):
    """失败后重试成功，旧失败原因必须清掉。

    否则队列里会出现「已发布 · 账号未登录」这种自相矛盾的组合，
    用户容易以为没发成功而重复发布。
    """
    store = ContentStore(tmp_path)
    saved = _schedule_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_000)
    store.mark_schedule(saved['id'], 'xiaohongshu/image', 'failed', '小红书账号未登录或登录已失效')
    assert store.get(saved['id'])['variants'][0]['scheduledMessage'] == '小红书账号未登录或登录已失效'

    store.mark_schedule(saved['id'], 'xiaohongshu/image', 'done')
    variant = store.get(saved['id'])['variants'][0]
    assert variant['scheduledStatus'] == 'done'
    assert 'scheduledMessage' not in variant


# ---- 回收站 --------------------------------------------------------------

def _trash_doc(store, title='待放弃的内容'):
    doc = store.create()
    doc['master'] = {'title': title, 'body': '正文', 'tags': '', 'media': [], 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': 't', 'body': 'b', 'tags': '', 'media': [], 'status': 'draft', 'basedOn': 1,
    }]
    return store.save(doc['id'], doc)


def test_archive_moves_whole_content_into_trash(tmp_path):
    store = ContentStore(tmp_path)
    saved = _trash_doc(store)
    meta = store.archive(saved['id'])

    assert meta['title'] == '待放弃的内容'
    # 原目录不在了，回收站里有完整副本
    assert not (tmp_path / saved['id']).exists()
    assert (tmp_path / '_trash' / saved['id'] / '.follvkit-content.json').is_file()
    # 列表里消失，回收站列表里出现
    assert all(item['id'] != saved['id'] for item in store.list())
    assert [item['id'] for item in store.list_trash()] == [saved['id']]


def test_archive_cancels_pending_schedule(tmp_path):
    store = ContentStore(tmp_path)
    saved = _trash_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_800_000_000)

    meta = store.archive(saved['id'])
    assert meta['cancelledSchedules'] == 1
    # 归档后不应再被扫描器捡起来发布
    assert store.due_schedules(now=1_900_000_000) == []


def test_archive_rejects_running_publish(tmp_path):
    store = ContentStore(tmp_path)
    saved = _trash_doc(store)
    store.set_schedule(saved['id'], 'xiaohongshu/image', 1_000)
    store.mark_schedule(saved['id'], 'xiaohongshu/image', 'running')
    with pytest.raises(ValueError, match='正在发布'):
        store.archive(saved['id'])
    # 拒绝后内容仍在原位
    assert (tmp_path / saved['id']).is_dir()


def test_archive_does_not_touch_other_contents(tmp_path):
    store = ContentStore(tmp_path)
    keep = _trash_doc(store, '保留的')
    drop = _trash_doc(store, '丢弃的')
    store.archive(drop['id'])
    assert [item['title'] for item in store.list()] == ['保留的']
    assert store.get(keep['id'])['title'] == '保留的'


def test_restore_brings_content_back_without_schedule(tmp_path):
    store = ContentStore(tmp_path)
    saved = _trash_doc(store)
    store.archive(saved['id'])

    restored = store.restore(saved['id'])
    assert restored['title'] == '待放弃的内容'
    assert (tmp_path / saved['id']).is_dir()
    assert store.list_trash() == []
    # 排期是“在这个时间发出去”的承诺，恢复旧稿不该顺带恢复它
    assert 'scheduledAt' not in restored['variants'][0]
    assert 'scheduledStatus' not in restored['variants'][0]


def test_restore_rejects_when_id_already_exists(tmp_path):
    store = ContentStore(tmp_path)
    saved = _trash_doc(store)
    store.archive(saved['id'])
    # 模拟同名内容又被建出来
    (tmp_path / saved['id']).mkdir()
    with pytest.raises(ValueError, match='已有同 ID'):
        store.restore(saved['id'])


def test_purge_only_works_inside_trash(tmp_path):
    store = ContentStore(tmp_path)
    saved = _trash_doc(store)
    # 不在回收站的内容不能永久删除，必须先归档
    with pytest.raises(FileNotFoundError):
        store.purge(saved['id'])
    assert (tmp_path / saved['id']).is_dir()

    store.archive(saved['id'])
    store.purge(saved['id'])
    assert not (tmp_path / '_trash' / saved['id']).exists()
    assert store.list_trash() == []


def test_trash_index_ignores_missing_dirs(tmp_path):
    store = ContentStore(tmp_path)
    saved = _trash_doc(store)
    store.archive(saved['id'])
    # 手工删掉目录但留下索引：列表应过滤掉这条悬空记录
    import shutil as _shutil
    _shutil.rmtree(tmp_path / '_trash' / saved['id'])
    assert store.list_trash() == []


def test_trash_list_exposes_usable_cover_path(tmp_path):
    """回收站条目要能给出缩略图路径：目录搬到 _trash 后，稿件里的素材路径已失效。"""
    from PIL import Image
    store = ContentStore(tmp_path)
    doc = store.create()
    assets = tmp_path / doc['id'] / 'assets'
    assets.mkdir(parents=True)
    Image.new('RGB', (20, 20)).save(assets / 'cover.jpg')
    media = [f"{doc['id']}/assets/cover.jpg"]
    doc['master'] = {'title': '带图稿', 'body': 'b', 'tags': '', 'media': media, 'version': 1}
    doc['variants'] = [{
        'specId': 'xiaohongshu/image', 'platform': 'xiaohongshu', 'format': 'image',
        'title': 't', 'body': 'b', 'tags': '', 'media': media, 'status': 'draft', 'basedOn': 1,
    }]
    saved = store.save(doc['id'], doc)
    store.archive(saved['id'])

    item = store.list_trash()[0]
    assert item['cover'] == f"_trash/{saved['id']}/assets/cover.jpg"
    # 这个路径必须真的能读到文件，否则前端拿到的是会 404 的地址
    assert (tmp_path / item['cover']).is_file()
    # 稿件里记录的原始素材路径保持不变，恢复后仍然有效
    restored = store.restore(saved['id'])
    assert restored['media'] == media


def test_trash_cover_is_empty_without_images(tmp_path):
    store = ContentStore(tmp_path)
    saved = _trash_doc(store)          # 该夹具有平台稿但没有素材
    store.archive(saved['id'])
    assert store.list_trash()[0]['cover'] == ''


# ---- 名字一致性 ----------------------------------------------------------

def _doc_json(key, title):
    """构造一份通过 validate 的最小稿件 JSON。"""
    return {
        'id': key, 'title': title, 'body': '', 'tags': '', 'status': 'draft',
        'revision': 1, 'updated': 1_700_000_000.0, 'media': [], 'platforms': [],
        'overrides': {}, 'publications': [], 'source_files': [], 'import_warning': '',
        'master': {'title': title, 'body': '', 'tags': '', 'media': [], 'version': 1},
        'variants': [],
    }

def test_placeholder_title_falls_back_to_folder_name(tmp_path):
    """标题是历史占位名时，用目录名——目录名才是用户认得的名字。

    这条保证：内容列表、回收站、媒体库看到的是同一个名字。
    """
    store = ContentStore(tmp_path)
    d = tmp_path / '家族群转发核实3步'
    d.mkdir()
    (d / '.follvkit-content.json').write_text(json.dumps(_doc_json(
        '家族群转发核实3步', '未命名内容')), encoding='utf-8')

    doc = store.get('家族群转发核实3步')
    assert doc['title'] == '家族群转发核实3步'
    assert doc['master']['title'] == '家族群转发核实3步'


def test_real_title_is_never_replaced_by_folder_name(tmp_path):
    store = ContentStore(tmp_path)
    d = tmp_path / '家族群转发核实3步'
    d.mkdir()
    (d / '.follvkit-content.json').write_text(json.dumps(_doc_json(
        '家族群转发核实3步', '我自己起的标题')), encoding='utf-8')
    assert store.get('家族群转发核实3步')['title'] == '我自己起的标题'


def test_auto_generated_key_keeps_placeholder(tmp_path):
    """目录名是自动生成的 content-<uuid> 时，没有更好的名字，保持占位名。"""
    store = ContentStore(tmp_path)
    doc = store.create()
    doc['master'] = {'title': '', 'body': '', 'tags': '', 'media': [], 'version': 1}
    saved = store.save(doc['id'], doc)
    assert saved['title'] == ContentStore.PLACEHOLDER_TITLE


def test_trash_and_list_show_the_same_name(tmp_path):
    """归档前后名字必须一致：归档不能把列表里的名字换成占位名。"""
    store = ContentStore(tmp_path)
    d = tmp_path / '家族群转发核实3步'
    d.mkdir()
    (d / '.follvkit-content.json').write_text(json.dumps(_doc_json(
        '家族群转发核实3步', '未命名内容')), encoding='utf-8')

    listed = {item['id']: item['title'] for item in store.list()}
    store.archive('家族群转发核实3步')
    trashed = {item['id']: item['title'] for item in store.list_trash()}
    assert listed['家族群转发核实3步'] == trashed['家族群转发核实3步'] == '家族群转发核实3步'
