"""素材元信息：来源判定与画幅标注的回归。

背景：媒体库过去只有一个 `role` 枚举，把「哪来的」（uploaded/source/generated）
和「拿来干什么」（cover）混在一起，靠文件名 if 链猜测，导致标签说不清、也无法
表达「不同平台要不同画幅的封面」。现在拆成正交的两维：

  source —— user / skills / unknown，只认确定事实，认不出就 unknown
  画幅   —— 读图片宽高后化简，例如 1080x1440 -> 3:4

运行：pytest tests/test_media_metadata.py -q
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))
sys.path.insert(0, str(PROJECT_ROOT / "web"))

import app as web  # noqa: E402


@pytest.mark.parametrize('name, parts, expected', [
    # 我们的上传接口固定产出 upload-<时间戳>-<序号>，这是确定事实，不是猜测
    ('upload-20261207-212028-1.jpg', ('assets',), 'user'),
    ('whatever.png', ('assets', 'upload'), 'user'),
    # 原始素材目录 / raw- 前缀 / 原图 都算用户自己的料
    ('raw-cover.jpg', ('assets',), 'user'),
    ('照片原图.png', ('assets',), 'user'),
    ('x.png', ('source',), 'user'),
    # 技能按约定产出：封面、卡片、海报、图表
    ('01_封面.jpg', ('assets',), 'skills'),
    ('cover-xhs.png', ('assets',), 'skills'),
    ('card-3.jpg', ('assets',), 'skills'),
    ('海报.png', ('assets',), 'skills'),
    ('chart.png', ('assets',), 'skills'),
    # 两类都对不上就如实说不知道，不硬猜
    ('内页_英语闯关.jpg', ('assets',), 'unknown'),
    ('IMG_0042.jpg', ('assets',), 'unknown'),
])
def test_media_source_only_claims_what_it_can_prove(name, parts, expected):
    assert web._media_source(Path(name), parts) == expected


@pytest.mark.parametrize('width, height, expected', [
    (1080, 1440, '3:4'),      # 小红书竖图
    (1080, 1920, '9:16'),     # 抖音 / 视频号
    (1920, 1080, '16:9'),     # 公众号头图、B站
    (1080, 1080, '1:1'),
    (1080, 1350, '4:5'),      # 小红书的另一种常见竖图
    (1280, 720, '16:9'),
    (777, 888, '7:8'),        # 化简后仍是小数字，保留比值
])
def test_aspect_label_uses_standard_ratios(width, height, expected):
    assert web._aspect_label(width, height) == expected


def test_aspect_label_avoids_noise_for_free_ratios():
    """266:305 这种互质大数字对人没有意义，改成 0.87:1。"""
    label = web._aspect_label(798, 915)
    assert label == '0.87:1'
    assert ':' in label


def test_media_usage_marks_first_selected_as_cover():
    order = ['a/1.jpg', 'a/2.jpg']
    assert web._media_usage('a/1.jpg', order) == (True, True)
    assert web._media_usage('a/2.jpg', order) == (True, False)
    assert web._media_usage('a/3.jpg', order) == (False, False)
    # 没有选用任何素材时，谁都不是封面
    assert web._media_usage('a/1.jpg', []) == (False, False)


def test_image_size_reads_real_file_and_survives_broken_ones(tmp_path):
    good = tmp_path / 'good.png'
    Image.new('RGB', (1080, 1440), 'white').save(good)
    assert web._image_size(good) == (1080, 1440)

    broken = tmp_path / 'broken.png'
    broken.write_bytes(b'not really a png')
    assert web._image_size(broken) is None

    # 视频读不到不是错误，返回 None 让上层标「未知」
    video = tmp_path / 'clip.mp4'
    video.write_bytes(b'\x00' * 32)
    assert web._image_size(video) is None


def test_media_details_reports_source_and_aspect_together(tmp_path):
    image = tmp_path / '01_封面.jpg'
    Image.new('RGB', (1080, 1440), 'white').save(image)
    detail = web._media_details(image, ('assets',))
    assert detail['kind'] == 'image'
    assert detail['source'] == 'skills'
    assert (detail['width'], detail['height']) == (1080, 1440)
    assert detail['aspect'] == '3:4'


def test_media_details_leaves_video_aspect_unknown(tmp_path):
    video = tmp_path / 'upload-20261207-1.mp4'
    video.write_bytes(b'\x00' * 32)
    detail = web._media_details(video, ('assets',))
    assert detail['kind'] == 'video'
    assert detail['source'] == 'user'
    assert detail['aspect'] is None
    assert detail['width'] is None
