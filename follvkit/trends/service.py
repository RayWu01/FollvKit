"""Shared caching, single-flight collection and public status for every transport.

Two behaviours share one cache:

* 页面加载（``refresh=False``）——只要缓存还在 ``max_stale`` 内就直接返回，绝不为了
  「更新」去打上游。没有可用缓存（从未采过 / 已过期）才采集。
* 用户主动刷新（``refresh=True``）——超过 ``refresh`` 窗口才真采集，失败按冷却时间退避。

缓存同时落盘（可选），FollvKit 重启后仍然「进来就有内容」，不必重新等一轮采集。
"""
from __future__ import annotations

import json
import os
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path

from follvkit.timeouts import TIMEOUT_TREND_BUSY_WAIT, TIMEOUT_TREND_BUSY_RETRY, TIMEOUT_TREND_FAILURE_RETRY

from .protocol import MAX_BYTES, CollectorError, timestamp, validate_payload
from .runner import collect
from .sources import Source, display_label

ERROR_MESSAGES = {
    "timeout": "采集超时，请检查数据源服务或脚本",
    "start_failed": "无法启动采集脚本，请检查脚本和 Python 解释器路径",
    "process_failed": "采集脚本执行失败，请在本地运行脚本检查日志",
    "invalid_response": "采集结果不符合热点数据协议 v1",
    "invalid_feed": "无法解析 RSS/Atom 订阅，请检查订阅地址和格式",
    "output_too_large": "采集输出超过 2 MiB 限制",
    "http_failed": "HTTP 数据源请求失败，请检查地址、鉴权和网络",
    "missing_environment": "数据源引用的环境变量未设置",
    "expired_data": "数据源返回的数据已超过最大保留时间",
    "collector_failed": "数据源采集失败，请检查采集配置",
    "resource_limit": "采集器超过资源限制或异常退出，其余来源不受影响",
    "isolation_failed": "无法建立采集隔离，已停止执行，请检查本地运行环境",
    "busy": "采集器正在工作，请稍后刷新",
    "invalid_script": "Python 脚本语法校验失败，请检查代码",
}

MAX_ENTRIES = 96
MAX_MEMORY_BYTES = 16 * 1024 * 1024
# 落盘只保留能在界面上直接展示的公共热榜数据；上限比内存更紧，避免文件无限膨胀。
MAX_DISK_BYTES = 8 * 1024 * 1024
CACHE_VERSION = 1


@dataclass
class _Entry:
    lock: threading.Lock = field(default_factory=threading.Lock)
    payload: dict | None = None
    attempted_at: float = 0
    error: str | None = None
    size: int = 0
    # 配置指纹（不含环境变量）：落盘缓存靠它跨重启匹配同一个来源。
    fingerprint: str = ""


def failure_group(source: Source, code: str = "collector_failed") -> dict:
    return {"platform": source.id, "label": display_label(source.label), "items": [], "ok": False,
            "status": "error", "stale": False, "fetched_at": None, "last_attempt_at": 0,
            "error": {"code": code, "message": ERROR_MESSAGES.get(code, ERROR_MESSAGES["collector_failed"])}}


class TrendService:
    """缓存 + 单飞采集。``cache_path`` 为空时退化成纯内存缓存（测试与临时实例用）。"""

    def __init__(self, cache_path: Path | str | None = None):
        self._entries: OrderedDict[str, _Entry] = OrderedDict()
        self._lock = threading.Lock()
        self._slots = threading.BoundedSemaphore(4)
        self._cache_path = Path(cache_path) if cache_path is not None else None
        self._load_lock = threading.Lock()
        self._persist_lock = threading.Lock()
        self._loaded = False
        self._restored: dict[str, dict] = {}

    def get(self, source: Source, environment: dict[str, str], limit: int = 12, *,
            refresh: bool = False) -> dict:
        """取一个数据源的结果。

        ``refresh=False`` 是页面加载路径：有可用缓存就给，不主动采集。
        ``refresh=True`` 是用户点了刷新：过了 refresh 窗口才真采集，并遵守失败冷却。
        """
        try:
            return self._get(source, environment, max(1, min(int(limit), 30)), refresh)
        except Exception:
            return failure_group(source)

    def _get(self, source: Source, environment: dict[str, str], limit: int, refresh: bool) -> dict:
        key = source.cache_key(environment)
        entry = self._entry(key, source.config_key())
        if not entry.lock.acquire(timeout=TIMEOUT_TREND_BUSY_WAIT):
            return self._render(source, entry, limit, "busy")
        try:
            if self._should_collect(source, entry, refresh):
                self._collect(source, environment, entry)
                self._flush()
            return self._render(source, entry, limit)
        finally:
            entry.lock.release()

    def _should_collect(self, source: Source, entry: _Entry, refresh: bool) -> bool:
        now = time.time()
        if not refresh:
            # 页面加载：有可用缓存就用，哪怕已经过了 refresh 窗口——更新是用户的决定。
            payload = entry.payload
            return payload is None or now - timestamp(payload["fetched_at"]) > source.max_stale
        # 主动刷新是明确的意图，一律尊重（并发点击由 entry.lock 单飞，不会重复采集）。
        # 只对「上次就失败了」的来源保留冷却，免得对着一个坏掉的地址连点把上游打满。
        if not entry.attempted_at or not entry.error:
            return True
        cooldown = TIMEOUT_TREND_BUSY_RETRY if entry.error == "busy" else min(source.refresh, TIMEOUT_TREND_FAILURE_RETRY)
        return now - entry.attempted_at >= cooldown

    def _collect(self, source: Source, environment: dict[str, str], entry: _Entry) -> None:
        try:
            if not self._slots.acquire(timeout=TIMEOUT_TREND_BUSY_WAIT):
                raise CollectorError("busy")
            try:
                payload = validate_payload(collect(source, environment))
            finally:
                self._slots.release()
            now = time.time()
            fetched = timestamp(payload["fetched_at"])
            if fetched > now + 300:
                raise CollectorError("invalid_response")
            if now - fetched > source.max_stale:
                raise CollectorError("expired_data")
            size = len(json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8"))
            if size > MAX_BYTES:
                raise CollectorError("output_too_large")
            entry.payload, entry.error, entry.size = payload, None, size
            self._trim()
        except CollectorError as error:
            entry.error = error.code
        except Exception:
            # Never return exception strings containing headers, tokens or stderr.
            entry.error = "collector_failed"
        entry.attempted_at = time.time()

    def _entry(self, key: str, fingerprint: str) -> _Entry:
        self._ensure_loaded()
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                entry = _Entry(fingerprint=fingerprint)
                # 换终端重启后环境变量指纹会变，但配置没变——仍然用上次落盘的那份。
                saved = self._restored.pop(fingerprint, None)
                if saved is not None:
                    entry.payload, entry.attempted_at, entry.error = saved["payload"], saved["attempted_at"], saved["error"]
                    entry.size = saved["size"]
                self._entries[key] = entry
            self._entries.move_to_end(key)
            # Bound memory when a local config or environment is edited repeatedly.
            if len(self._entries) > MAX_ENTRIES:
                self._entries.popitem(last=False)
        return entry

    def _trim(self) -> None:
        with self._lock:
            total = sum(item.size for item in self._entries.values())
            for old_key, old in list(self._entries.items()):
                if total <= MAX_MEMORY_BYTES:
                    break
                if not old.lock.locked():
                    total -= old.size
                    self._entries.pop(old_key, None)

    def _render(self, source: Source, entry: _Entry, limit: int, override: str | None = None) -> dict:
        now = time.time()
        payload = entry.payload
        fetched = timestamp(payload["fetched_at"]) if payload else None
        usable = payload is not None and now - fetched <= source.max_stale
        stale = usable and (override is not None or entry.error is not None or now - fetched >= source.refresh)
        # 「busy」只说明上一次没抢到采集槽，不是这个源有问题。手上有可用数据时继续报它，
        # 会让人看到一个永远好不了的红字（下次进入也不会再采集，标记就一直挂着）。
        problem = None if (entry.error == "busy" and payload is not None) else entry.error
        error = override or problem or ("expired_data" if payload and not usable else None)
        return {"platform": source.id, "label": display_label(source.label), "items": payload["items"][:limit] if usable else [],
                "ok": usable, "status": "stale" if stale else "fresh" if usable else "error",
                "stale": bool(stale), "fetched_at": payload["fetched_at"] if payload else None,
                "last_attempt_at": int(entry.attempted_at),
                "error": {"code": error, "message": ERROR_MESSAGES.get(error, ERROR_MESSAGES["collector_failed"])}
                if error else None}

    # ---- 落盘：让「重启后进来就有内容」成立 ----------------------------------
    # 只写经过 validate_payload 的热榜数据（标题/链接/热度），不写环境变量或请求头；
    # 缓存键本身就是 sha256 摘要，落盘内容里没有凭证。

    def _ensure_loaded(self) -> None:
        if self._loaded or self._cache_path is None:
            return
        # 并发首屏：几个来源同时进来，必须等落盘恢复完成后才放行，否则先到的线程
        # 会看到一个空缓存并各自触发一次采集（「重启后又要等」就是这么来的）。
        with self._load_lock:
            if self._loaded:
                return
            self._restore()
            self._loaded = True

    def _restore(self) -> None:
        try:
            raw = self._cache_path.read_bytes()
        except OSError:
            return
        if len(raw) > MAX_DISK_BYTES:
            return
        try:
            document = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeError):
            return
        if (not isinstance(document, dict) or document.get("version") != CACHE_VERSION
                or not isinstance(document.get("entries"), dict)):
            return
        restored: dict[str, dict] = {}
        for key, row in list(document["entries"].items())[-MAX_ENTRIES:]:
            if not isinstance(key, str) or not isinstance(row, dict):
                continue
            try:
                payload = validate_payload(row.get("payload"))
            except CollectorError:
                continue
            attempted = row.get("attempted_at")
            error = row.get("error")
            restored[key] = {
                "payload": payload,
                "attempted_at": float(attempted) if type(attempted) in (int, float) else 0.0,
                "error": error if isinstance(error, str) and error in ERROR_MESSAGES else None,
                "size": len(json.dumps(payload, ensure_ascii=False).encode("utf-8")),
            }
        with self._lock:
            self._restored.update(restored)

    def _flush(self) -> None:
        if self._cache_path is None:
            return
        # 串行写入：并发采集时每个来源各 flush 一次，后写的一定包含先写的，最终文件完整。
        # 文件只有 KB 级、且每个来源每个刷新周期最多写一次，不值得为它引入后台线程，
        # 更不能「抢不到锁就跳过」——那会把刚采到的条目丢掉。
        with self._persist_lock:
            try:
                entries, total = {}, 0
                for entry in list(self._entries.values()):
                    if entry.payload is None or not entry.fingerprint:
                        continue
                    if total + entry.size > MAX_DISK_BYTES:
                        continue
                    total += entry.size
                    entries[entry.fingerprint] = {"payload": entry.payload,
                                                  "attempted_at": entry.attempted_at,
                                                  "error": entry.error}
                document = json.dumps({"version": CACHE_VERSION, "entries": entries}, ensure_ascii=False)
                path = self._cache_path
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.with_suffix(path.suffix + ".tmp")
                tmp.write_text(document, encoding="utf-8")
                os.replace(tmp, path)
            except Exception:
                # 缓存落盘失败不影响本次结果；下次采集会再试。
                pass
