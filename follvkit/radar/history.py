"""热点采样历史：算「上升」只能靠自己多次采样做差分。

平台给的都是当前排名，没有变化量；所以每次取数都记一笔，用最早一筆和当前比，
得到「几个小时里从第几名爬到第几名」以及「第一次出现在什么时候」。

存储是一个 JSON 文件，按平台追加快照：体积可控（每个平台每个时间片一行），
默认只保留 48 小时，读的时候只扫需要的窗口。
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

MAX_SNAPSHOTS = 1200          # 6 个平台 × 48h × 每 15 分钟 ≈ 1150
KEEP_SECONDS = 48 * 3600
BUCKET_SECONDS = 120          # 同一平台 2 分钟内只记一笔，避免刷新页面把历史刷稀
MAX_BYTES = 12 * 1024 * 1024


def _load(path: Path) -> list[dict]:
    try:
        if path.stat().st_size > MAX_BYTES:
            return []
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return []
    snapshots = raw.get("snapshots") if isinstance(raw, dict) else None
    return [row for row in snapshots if isinstance(row, dict)] if isinstance(snapshots, list) else []


def _save(path: Path, snapshots: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps({"version": 1, "snapshots": snapshots}, ensure_ascii=False),
                   encoding="utf-8")
    os.replace(tmp, path)


def record(path: Path, groups: list[dict], now: float | None = None) -> None:
    """把这一轮的排名记进历史。同一平台短时间内重复调用不会重复写。"""
    now = time.time() if now is None else now
    snapshots = _load(path)
    latest: dict[str, float] = {}
    for row in snapshots:
        platform, ts = row.get("platform"), row.get("ts")
        if isinstance(platform, str) and isinstance(ts, (int, float)):
            latest[platform] = max(latest.get(platform, 0), float(ts))

    added = False
    for group in groups:
        platform = group.get("platform")
        items = group.get("items")
        if not isinstance(platform, str) or not isinstance(items, list) or not items:
            continue
        if now - latest.get(platform, 0) < BUCKET_SECONDS:
            continue
        rows = []
        for index, item in enumerate(items, start=1):
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                continue
            heat = item.get("heat") or {}
            value = heat.get("value") if isinstance(heat, dict) else None
            rows.append([item["id"], index, value if isinstance(value, (int, float)) else None])
        if not rows:
            continue
        snapshots.append({"ts": round(now, 1), "platform": platform, "items": rows})
        latest[platform] = now
        added = True

    if not added:
        return
    cutoff = now - KEEP_SECONDS
    snapshots = [row for row in snapshots if isinstance(row.get("ts"), (int, float)) and row["ts"] >= cutoff]
    if len(snapshots) > MAX_SNAPSHOTS:
        snapshots = snapshots[-MAX_SNAPSHOTS:]
    _save(path, snapshots)


def traces(path: Path, window_seconds: int, now: float | None = None) -> dict[str, dict]:
    """算出每条热点的轨迹：{platform:id → 首次出现 / 起始名次 / 名次变化}。

    只扫窗口内的快照，所以页面打开时是毫秒级。没有任何历史就是空字典——
    界面上会显示「数据不足」，而不是假装它没在涨。
    """
    now = time.time() if now is None else now
    cutoff = now - window_seconds
    result: dict[str, dict] = {}
    for row in _load(path):
        ts = row.get("ts")
        platform, items = row.get("platform"), row.get("items")
        if not isinstance(ts, (int, float)) or ts < cutoff or not isinstance(platform, str):
            continue
        if not isinstance(items, list):
            continue
        for entry in items:
            if not isinstance(entry, list) or len(entry) < 2:
                continue
            item_id, rank = entry[0], entry[1]
            if not isinstance(item_id, str) or not isinstance(rank, int):
                continue
            key = f"{platform}:{item_id}"
            trace = result.get(key)
            if trace is None:
                result[key] = {"first_seen": float(ts), "first_rank": rank,
                               "last_rank": rank, "last_seen": float(ts), "samples": 1}
                continue
            trace["samples"] += 1
            if ts + 0.0001 < trace["first_seen"]:
                trace["first_seen"], trace["first_rank"] = float(ts), rank
            if ts >= trace["last_seen"]:
                trace["last_seen"], trace["last_rank"] = float(ts), rank
    return result
