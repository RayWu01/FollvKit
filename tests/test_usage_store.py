from follvkit.usage_store import UsageStore, normalize_usage


def test_unknown_and_idempotent(tmp_path):
    store = UsageStore(tmp_path / 'usage.db')
    row = dict(id='one', started_at='2026-12-09T00:00:00+00:00', task_id='t', model='m', status='failed')
    store.save(row)
    store.save(row)
    data = store.query('2026-12-08', '2026-12-10')
    assert len(data) == 1
    assert data[0]['input_tokens'] is None
    assert store.query('2026-12-10', '2026-12-11') == []


def test_normalize_does_not_double_count():
    assert normalize_usage({'prompt_tokens': 10, 'completion_tokens': 3, 'prompt_tokens_details': {'cached_tokens': 4}}) == (10, 3, 4)
    assert normalize_usage({'inputTokens': True, 'outputTokens': -1}) == (None, None, None)


def test_tracker_storage_failure_never_breaks_generation(tmp_path, monkeypatch):
    from follvkit.usage_tracking import UsageTracker
    tracker = UsageTracker(tmp_path / 'usage.db', task_id='t', session='s', runtime='api', model='m')
    def broken(*args):
        raise OSError('disk full')
    monkeypatch.setattr(tracker.store, 'save', broken)
    tracker.observe('request', {'model': 'm', 'history_messages': 4})
    tracker.observe('usage', {'prompt_tokens': 10, 'completion_tokens': 2})
    assert '10' in tracker.finish('cancelled')


def test_engine_snapshot_is_not_task_consumption(tmp_path):
    from follvkit.usage_tracking import UsageTracker
    tracker = UsageTracker(tmp_path / 'usage.db', task_id='t', session='s', runtime='codex', model='m')
    tracker.begin()
    tracker.observe('usage', {'total': {'inputTokens': 100, 'outputTokens': 20}})
    tracker.finish('failed')
    row = tracker.store.query('2020', '2100')[0]
    assert row['input_tokens'] is None
    assert row['session_total']['input_tokens'] == 100
    assert row['status'] == 'failed'


def test_usage_api_date_validation_and_records(tmp_path, monkeypatch):
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'web'))
    import app as web
    from fastapi.testclient import TestClient
    monkeypatch.setattr(web, 'OUTPUTS_DIR', tmp_path)
    store = UsageStore(tmp_path / '_usage' / 'usage.sqlite3')
    store.save(dict(id='a', task_id='t', started_at='2026-12-08T17:00:00+00:00'))
    # TrustedHostMiddleware 只放行 localhost/127.0.0.1；默认的 testserver 会被判
    # Invalid host header（400），那样断言 200 永远不可能成立。
    with TestClient(web.app, base_url='http://localhost:7860',
                    client=('127.0.0.1', 12345)) as client:
        assert client.get('/api/usage', params={'start': 'bad', 'end': 'bad'}).status_code == 400
        response = client.get('/api/usage', params={'start': '2026-12-09T00:00:00+08:00', 'end': '2026-12-10T00:00:00+08:00'})
        assert response.status_code == 200
        assert len(response.json()['records']) == 1
