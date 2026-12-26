"""平台规格唯一真相（后端侧）的回归。

背景：MEDIA_REQUIRED / VIDEO_ONLY_PUBLISH 曾经是手写的 set，与前端
PLATFORM_SPECS、ContentWorkspace 的三元表达式各写一份。现在统一从
config/platforms.json 派生，这里守住派生规则本身。

运行：pytest tests/test_platform_specs.py -q
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))
sys.path.insert(0, str(PROJECT_ROOT / 'web'))

import app as web  # noqa: E402

SPEC_FILE = PROJECT_ROOT / 'config' / 'platforms.json'


def test_spec_file_loads_and_covers_expected_platforms():
    data = json.loads(SPEC_FILE.read_text(encoding='utf-8'))
    keys = {spec['key'] for spec in data['specs']}
    # 内容页可选平台就是这些；少一个意味着发布校验会放行不该放行的平台
    assert keys == {
        'xiaohongshu', 'douyin', 'kuaishou', 'weixin-channels', 'zhihu',
        'juejin', 'toutiao', 'twitter-x', 'bilibili', 'wechat-oa',
    }
    # web/app.py 里加载出来的必须和文件一致（防止解析分支走偏）
    assert {spec['key'] for spec in web.PLATFORM_SPECS} == keys


def test_media_required_is_any_form_needs_media():
    """只要该平台有一种形态需要附件，就要求附件。"""
    expected = {spec['key'] for spec in web.PLATFORM_SPECS if spec.get('mediaRequired')}
    assert web.MEDIA_REQUIRED == expected
    # 图文平台里，小红书/公众号必须带图；知乎这类长文平台不强制
    assert 'xiaohongshu' in web.MEDIA_REQUIRED
    assert 'zhihu' not in web.MEDIA_REQUIRED


def test_video_only_requires_every_form_to_be_video():
    """小红书、快手有图文形态，不能被当成「只能发视频」。"""
    assert 'douyin' in web.VIDEO_ONLY_PUBLISH
    assert 'weixin-channels' in web.VIDEO_ONLY_PUBLISH
    assert 'bilibili' in web.VIDEO_ONLY_PUBLISH
    assert 'xiaohongshu' not in web.VIDEO_ONLY_PUBLISH
    assert 'kuaishou' not in web.VIDEO_ONLY_PUBLISH


def test_changing_the_json_changes_derived_sets(tmp_path):
    """单一真相的实际效果：改文件 → 加载器读出来的派生集合跟着变。"""
    data = json.loads(SPEC_FILE.read_text(encoding='utf-8'))
    for spec in data['specs']:
        if spec['key'] == 'zhihu':
            spec['mediaRequired'] = True

    copy = tmp_path / 'platforms.json'
    copy.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')

    specs = web._load_platform_specs(copy)
    assert specs, '应能读到临时规格文件'
    media_required = {spec['key'] for spec in specs if spec.get('mediaRequired')}
    assert 'zhihu' in media_required, '改了 JSON 的 mediaRequired，派生结果必须跟着变'
    # 原文件没动，说明这确实是「读文件」而不是「读内存里的常量」
    assert 'zhihu' not in web.MEDIA_REQUIRED


def test_spec_loader_survives_missing_or_broken_file(tmp_path, capsys):
    """文件缺失或损坏都不能抛异常，只报警告；调用方会走兜底集合。"""
    assert web._load_platform_specs(tmp_path / 'nope.json') == []
    assert '平台规格读取失败' in capsys.readouterr().err

    broken = tmp_path / 'broken.json'
    broken.write_text('{ not json', encoding='utf-8')
    assert web._load_platform_specs(broken) == []
    assert '平台规格读取失败' in capsys.readouterr().err

    no_specs = tmp_path / 'empty.json'
    no_specs.write_text('{"foo": 1}', encoding='utf-8')
    assert web._load_platform_specs(no_specs) == []
    assert '缺少 specs 数组' in capsys.readouterr().err


def test_title_and_body_over_limit_is_not_rejected_by_backend():
    """字数超限只在前端提示，后端不做硬拒绝（用户明确要求）。

    这里固定「后端没有按字数拒绝发布」这一行为：源码里不应出现
    针对 req.title / req.body 长度的 HTTPException。
    """
    source = (PROJECT_ROOT / 'web' / 'app.py').read_text(encoding='utf-8')
    for line in source.splitlines():
        stripped = line.strip()
        if stripped.startswith('raise HTTPException'):
            assert 'len(req.title)' not in stripped, '标题超字数不应由后端硬拒绝'
            assert 'len(req.body)' not in stripped, '正文超字数不应由后端硬拒绝'
