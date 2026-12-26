"""媒体能力：OCR、关键帧、音频检测、转写、字幕与评论解析。

原则：能力探测真实执行，缺依赖/失败都把原因交回给调用方，不返回假文本。
- OCR：``rapidocr_onnxruntime``（本机已装，中文可用）。
- 关键帧/视频元信息：``opencv-python``。
- 音轨检测：``av``（PyAV）。
- 转写：``faster-whisper``（模型缓存可用时）；耗时任务由调用方放后台线程。
- 字幕：原生 SRT/VTT 解析，不依赖外部服务。
"""
from __future__ import annotations

import json
import re
import threading
from pathlib import Path

MAX_VIDEO_SECONDS = 15 * 60
MAX_FRAMES = 8

_OCR_LOCK = threading.Lock()
_OCR_ENGINE = None
_ASR_LOCK = threading.Lock()
_ASR_ENGINE = None


def capabilities() -> dict:
    """返回本机真实可用的媒体能力（不做付费调用）。"""
    import importlib.util

    def has(name: str) -> bool:
        try:
            return bool(importlib.util.find_spec(name))
        except (ImportError, ValueError):
            return False

    models = []
    try:
        cache = Path.home() / ".cache" / "huggingface" / "hub"
        if cache.is_dir():
            models = sorted(p.name for p in cache.glob("models--Systran--faster-whisper-*"))
    except OSError:
        models = []
    return {
        "ocr": {"available": has("rapidocr_onnxruntime"), "engine": "RapidOCR (onnxruntime)",
                "note": "本地识别截图/封面文字，可人工校正"},
        "frames": {"available": has("cv2"), "engine": "OpenCV",
                   "note": "按时间均匀抽关键帧；不是镜头切分"},
        "audio": {"available": has("av"), "engine": "PyAV",
                  "note": "检测视频是否含音轨"},
        "asr": {"available": has("faster_whisper") and bool(models),
                "engine": "faster-whisper",
                "models": [m.replace("models--Systran--faster-whisper-", "") for m in models],
                "note": "本地 CPU 转写，首次加载较慢；可用字幕文件替代"},
        "subtitles": {"available": True, "engine": "内置 SRT/VTT 解析"},
        "paid_calls": False,
    }


def _ocr():
    global _OCR_ENGINE
    if _OCR_ENGINE is not None:
        return _OCR_ENGINE
    with _OCR_LOCK:
        if _OCR_ENGINE is None:
            from rapidocr_onnxruntime import RapidOCR
            _OCR_ENGINE = RapidOCR()
    return _OCR_ENGINE


def ocr_image(path: str | Path) -> dict:
    """识别一张图，返回按阅读顺序拼接的文字和带框的行。失败抛 RuntimeError。"""
    try:
        engine = _ocr()
        result, _ = engine(str(path))
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"OCR 失败：{exc}") from exc
    lines: list[dict] = []
    for item in result or []:
        try:
            box, text, score = item[0], str(item[1]).strip(), float(item[2])
        except (IndexError, TypeError, ValueError):
            continue
        if not text or score < 0.35:
            continue
        xs = [float(point[0]) for point in box]
        ys = [float(point[1]) for point in box]
        lines.append({
            "text": text,
            "confidence": round(score, 4),
            "box": [round(min(xs)), round(min(ys)), round(max(xs)), round(max(ys))],
            "height": round(max(ys) - min(ys), 1),
        })
    lines.sort(key=lambda item: (item["box"][1], item["box"][0]))
    text = "\n".join(item["text"] for item in lines)
    if not lines:
        raise RuntimeError("没有识别到文字（图片可能过小、模糊或没有文字）")
    return {"text": text, "lines": lines, "engine": "RapidOCR", "version": "1"}


def image_info(path: str | Path) -> dict:
    from PIL import Image
    with Image.open(path) as image:
        width, height = image.size
        return {"width": width, "height": height, "format": image.format or "",
                "aspect": round(width / height, 3) if height else 0}


def video_info(path: str | Path) -> dict:
    import cv2
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        raise RuntimeError("无法读取视频（编码不支持或文件损坏）")
    try:
        fps = float(capture.get(cv2.CAP_PROP_FPS) or 0)
        frames = float(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        duration = round(frames / fps, 3) if fps > 0 else 0.0
        return {"fps": round(fps, 3), "frame_count": int(frames), "width": width,
                "height": height, "duration": duration}
    finally:
        capture.release()


def extract_keyframes(path: str | Path, out_dir: str | Path, count: int = 6) -> list[dict]:
    """按时间均匀抽帧（不是镜头切分），返回时间点与文件。"""
    import cv2
    count = max(2, min(MAX_FRAMES, int(count or 6)))
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        raise RuntimeError("无法读取视频，抽帧失败")
    frames: list[dict] = []
    try:
        fps = float(capture.get(cv2.CAP_PROP_FPS) or 0)
        total = float(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        duration = total / fps if fps > 0 else 0
        if duration > MAX_VIDEO_SECONDS:
            duration = MAX_VIDEO_SECONDS
        for index in range(count):
            # 避开片头片尾 3%：第一帧经常是黑场
            at = duration * (0.03 + 0.94 * index / max(1, count - 1))
            capture.set(cv2.CAP_PROP_POS_MSEC, at * 1000)
            ok, frame = capture.read()
            if not ok or frame is None:
                continue
            target = out_dir / f"frame_{index + 1:02d}.jpg"
            cv2.imwrite(str(target), frame, [int(cv2.IMWRITE_JPEG_QUALITY), 86])
            if target.is_file():
                frames.append({"index": index, "time": round(at, 2), "path": str(target),
                               "width": int(frame.shape[1]), "height": int(frame.shape[0])})
    finally:
        capture.release()
    if not frames:
        raise RuntimeError("没有抽到可用画面")
    return frames


def has_audio(path: str | Path) -> tuple[bool, str]:
    try:
        import av
        with av.open(str(path)) as container:
            streams = list(container.streams.audio)
            return bool(streams), "" if streams else "视频没有音轨"
    except Exception as exc:  # noqa: BLE001
        return False, f"音轨检测失败：{exc}"


def _asr_engine(model_size: str = "small"):
    global _ASR_ENGINE
    if _ASR_ENGINE is not None:
        return _ASR_ENGINE
    with _ASR_LOCK:
        if _ASR_ENGINE is None:
            from faster_whisper import WhisperModel
            _ASR_ENGINE = WhisperModel(model_size, device="cpu", compute_type="int8")
    return _ASR_ENGINE


def transcribe(path: str | Path, model_size: str = "small") -> dict:
    """本地转写。长视频截断到 15 分钟，避免一次任务跑飞。"""
    try:
        engine = _asr_engine(model_size)
        segments, info = engine.transcribe(str(path), language="zh", vad_filter=True,
                                           condition_on_previous_text=False)
        rows = []
        chars = 0
        cursor = 0
        for segment in segments:
            text = (segment.text or "").strip()
            if not text:
                continue
            rows.append({"start": round(float(segment.start), 2),
                         "end": round(float(segment.end), 2), "text": text,
                         "start_char": cursor, "end_char": cursor + len(text)})
            cursor += len(text) + 1
            chars += len(text)
            if segment.end > MAX_VIDEO_SECONDS:
                break
        if not rows:
            raise RuntimeError("没有识别到语音内容")
        return {"segments": rows, "text": "\n".join(row["text"] for row in rows),
                "language": getattr(info, "language", "zh"),
                "duration": round(float(getattr(info, "duration", 0) or 0), 2),
                "engine": "faster-whisper", "model": model_size, "chars": chars}
    except RuntimeError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"转写失败：{exc}") from exc


_TIMECODE_RE = re.compile(
    r"(?P<h>\d{1,2}):(?P<m>\d{2}):(?P<s>\d{2})[.,](?P<ms>\d{1,3})")


def _seconds(value: str) -> float:
    match = _TIMECODE_RE.search(value)
    if not match:
        return 0.0
    return (int(match.group("h")) * 3600 + int(match.group("m")) * 60
            + int(match.group("s")) + int(match.group("ms").ljust(3, "0")) / 1000)


def parse_subtitle(raw: str) -> dict:
    """解析 SRT/VTT，保留字符区间，证据可按段落定位到时间码。"""
    text = (raw or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        raise RuntimeError("字幕文件为空")
    blocks = re.split(r"\n{2,}", text)
    segments = []
    for block in blocks:
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        if not lines:
            continue
        time_index = next((i for i, line in enumerate(lines) if "-->" in line), -1)
        if time_index < 0:
            continue
        start_raw, _, end_raw = lines[time_index].partition("-->")
        start = _seconds(start_raw)
        end = _seconds(end_raw)
        content = " ".join(lines[time_index + 1:]).strip()
        if content:
            segments.append({"start": round(start, 2), "end": round(end, 2), "text": content})
    if not segments:
        raise RuntimeError("没有解析到字幕段落（需要 SRT/VTT 时间轴）")
    parts: list[str] = []
    cursor = 0
    for segment in segments:
        segment["start_char"] = cursor
        parts.append(segment["text"])
        cursor += len(segment["text"]) + 1
        segment["end_char"] = cursor - 1
    return {"text": "\n".join(parts), "segments": segments, "engine": "SRT/VTT"}


def parse_comments(raw: str) -> dict:
    """解析评论样本：JSON 数组/对象，或逐行文本。保留真实原话与序号。"""
    text = (raw or "").strip()
    if not text:
        raise RuntimeError("评论内容为空")
    comments: list[dict] = []
    parsed_json = None
    try:
        parsed_json = json.loads(text)
    except (ValueError, TypeError):
        parsed_json = None
    if isinstance(parsed_json, dict):
        parsed_json = parsed_json.get("comments") or parsed_json.get("data")
    if isinstance(parsed_json, list):
        for index, item in enumerate(parsed_json):
            if isinstance(item, str):
                content = item.strip()
                user = ""
                likes = 0
                cid = f"c{index + 1}"
                created = ""
            elif isinstance(item, dict):
                content = str(item.get("text") or item.get("content") or item.get("comment") or "").strip()
                user = str(item.get("user") or item.get("nickname") or item.get("author") or "").strip()
                try:
                    likes = int(item.get("likes") or item.get("like_count") or 0)
                except (TypeError, ValueError):
                    likes = 0
                cid = str(item.get("id") or f"c{index + 1}")
                created = str(item.get("time") or item.get("created_at") or "")
            else:
                continue
            if content:
                comments.append({"id": cid, "user": user, "text": content, "likes": likes,
                                 "time": created})
    if not comments:
        for index, line in enumerate(text.splitlines()):
            line = line.strip()
            if not line:
                continue
            likes = 0
            like_match = re.search(r"[（(]?\s*(\d+)\s*(?:赞|likes?)[）)]?\s*$", line, re.I)
            if like_match:
                likes = int(like_match.group(1))
                line = line[:like_match.start()].strip()
            user = ""
            content = line
            match = re.match(r"^(?:\[(\w+)\]\s*)?@?([^\s:：]{1,30})[:：]\s*(.+)$", line)
            if match:
                user = match.group(2).strip()
                content = match.group(3).strip()
            if content:
                comments.append({"id": f"c{index + 1}", "user": user, "text": content,
                                 "likes": likes, "time": ""})
    if not comments:
        raise RuntimeError("没有解析到评论；可按「@用户：内容」每行一条粘贴，或上传 JSON")
    return {
        "comments": comments,
        "sample_size": len(comments),
        "source": "manual",
        "sampling": "用户提供的样本，非平台全量；按提供顺序编号",
    }


def parse_metrics(meta: dict) -> dict:
    """把手工/采集到的指标收敛成可计算形状。缺分母就不算比率。"""
    values = meta.get("values") if isinstance(meta.get("values"), dict) else meta
    clean: dict[str, float] = {}
    for key in ("views", "likes", "comments", "collects", "shares", "followers"):
        value = values.get(key) if isinstance(values, dict) else None
        if value in (None, ""):
            continue
        try:
            number = float(str(value).replace(",", "").replace("w", "0000").replace("万", "0000"))
        except (TypeError, ValueError):
            continue
        if number >= 0:
            clean[key] = number
    baseline = meta.get("baseline") if isinstance(meta.get("baseline"), dict) else {}
    baseline_clean = {}
    for key in ("views", "likes", "comments", "collects", "shares"):
        value = baseline.get(key)
        if value in (None, ""):
            continue
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if number > 0:
            baseline_clean[key] = number
    return {
        "values": clean,
        "baseline": baseline_clean,
        "baseline_sample_size": int(meta.get("baseline_sample_size") or 0),
        "sampled_at": meta.get("sampled_at") or "",
        "window": meta.get("window") or "",
        "platform": meta.get("platform") or "",
        "definition": meta.get("definition") or "",
        "source": meta.get("source") or "manual",
    }
