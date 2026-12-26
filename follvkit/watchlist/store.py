"""对标账号独立 SQLite 存储（RI-026）。

两张核心表：
- ``accounts``：对标账号轻量档案（名称、平台、主页链接、公开简介、公开数据、最近更新记录、备注）；
- ``analyses``：历史深度分析记录（支持单账号与 1–5 账号对比、通用 Skill 结果、回看/复制/重跑、送选题库追踪）。

所有写操作使用 ``BEGIN IMMEDIATE``，WAL 模式开启；测试时传入临时目录即可完全隔离。
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Iterable

SCHEMA_VERSION = 1


class WatchlistStoreError(RuntimeError):
    pass


class WatchlistNotFound(WatchlistStoreError):
    pass


def _now() -> float:
    return time.time()


def _id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _loads(value: Any, fallback: Any) -> Any:
    if isinstance(value, (dict, list)):
        return value
    if not isinstance(value, str) or not value:
        return fallback
    try:
        return json.loads(value)
    except (ValueError, TypeError):
        return fallback


ACCOUNT_JSON_DICT: tuple[str, ...] = ("metrics",)
ACCOUNT_JSON_LIST: tuple[str, ...] = ("tags", "recent_updates")
ANALYSIS_JSON_DICT: tuple[str, ...] = ("result", "token_estimate")
ANALYSIS_JSON_LIST: tuple[str, ...] = ("account_ids", "account_names", "exported_ideas")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  handle TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  share_text TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  niche TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  metrics TEXT NOT NULL DEFAULT '{}',
  recent_updates TEXT NOT NULL DEFAULT '[]',
  fetch_status TEXT NOT NULL DEFAULT 'manual',
  fetch_note TEXT NOT NULL DEFAULT '',
  last_refreshed_at REAL NOT NULL DEFAULT 0,
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS analyses (
  id TEXT PRIMARY KEY,
  account_ids TEXT NOT NULL DEFAULT '[]',
  account_names TEXT NOT NULL DEFAULT '[]',
  mode TEXT NOT NULL DEFAULT 'single',
  skill_name TEXT NOT NULL DEFAULT '',
  skill_display_name TEXT NOT NULL DEFAULT '',
  engine TEXT NOT NULL DEFAULT 'local',
  runtime TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  persona TEXT NOT NULL DEFAULT '',
  focus TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'done',
  fallback_used INTEGER NOT NULL DEFAULT 0,
  fallback_notice TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT '{}',
  markdown TEXT NOT NULL DEFAULT '',
  prompt_chars INTEGER NOT NULL DEFAULT 0,
  token_estimate TEXT NOT NULL DEFAULT '{}',
  exported_ideas TEXT NOT NULL DEFAULT '[]',
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watchlist_accounts_updated ON accounts(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_watchlist_analyses_created ON analyses(created_at DESC);
"""


def _row_to_dict(
    row: sqlite3.Row | None,
    *,
    dict_fields: Iterable[str] = (),
    list_fields: Iterable[str] = (),
) -> dict | None:
    if row is None:
        return None
    data = dict(row)
    for key in dict_fields:
        data[key] = _loads(data.get(key), {})
    for key in list_fields:
        data[key] = _loads(data.get(key), [])
    return data


class WatchlistStore:
    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self._lock = threading.RLock()
        self._ready = False

    def _connect(self) -> sqlite3.Connection:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), timeout=10.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def ensure_schema(self) -> None:
        if self._ready:
            return
        with self._lock:
            if self._ready:
                return
            conn = self._connect()
            try:
                conn.executescript(_SCHEMA)
                conn.execute(
                    "INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', ?)",
                    (str(SCHEMA_VERSION),),
                )
            finally:
                conn.close()
            self._ready = True

    def _write(self, fn):
        self.ensure_schema()
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                value = fn(conn)
                conn.execute("COMMIT")
                return value
            except Exception:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
            finally:
                conn.close()

    def _read(self, fn):
        self.ensure_schema()
        conn = self._connect()
        try:
            return fn(conn)
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # 账号 CRUD
    # ------------------------------------------------------------------

    def list_accounts(self, *, query: str = "", platform: str = "") -> list[dict]:
        q = (query or "").strip()
        p = (platform or "").strip()

        def _query(conn: sqlite3.Connection) -> list[dict]:
            clauses: list[str] = []
            params: list[Any] = []
            if q:
                like = f"%{q}%"
                clauses.append(
                    "(name LIKE ? OR bio LIKE ? OR niche LIKE ? OR notes LIKE ? OR url LIKE ? OR handle LIKE ?)"
                )
                params.extend([like, like, like, like, like, like])
            if p:
                clauses.append("platform = ?")
                params.append(p)
            where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            rows = conn.execute(
                f"SELECT * FROM accounts {where} ORDER BY updated_at DESC, created_at DESC",
                params,
            ).fetchall()
            return [
                _row_to_dict(r, dict_fields=ACCOUNT_JSON_DICT, list_fields=ACCOUNT_JSON_LIST)
                for r in rows
            ]

        return self._read(_query)

    def get_account(self, account_id: str) -> dict | None:
        def _query(conn: sqlite3.Connection) -> dict | None:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
            return _row_to_dict(row, dict_fields=ACCOUNT_JSON_DICT, list_fields=ACCOUNT_JSON_LIST)

        return self._read(_query)

    def get_accounts_by_ids(self, account_ids: list[str]) -> list[dict]:
        cleaned = [str(aid).strip() for aid in account_ids if str(aid).strip()]
        if not cleaned:
            return []

        def _query(conn: sqlite3.Connection) -> list[dict]:
            placeholders = ",".join("?" for _ in cleaned)
            rows = conn.execute(
                f"SELECT * FROM accounts WHERE id IN ({placeholders})",
                cleaned,
            ).fetchall()
            by_id = {
                row["id"]: _row_to_dict(
                    row, dict_fields=ACCOUNT_JSON_DICT, list_fields=ACCOUNT_JSON_LIST
                )
                for row in rows
            }
            return [by_id[aid] for aid in cleaned if aid in by_id]

        return self._read(_query)

    def find_account_by_url(self, url: str) -> dict | None:
        cleaned = (url or "").strip()
        if not cleaned:
            return None

        def _query(conn: sqlite3.Connection) -> dict | None:
            row = conn.execute("SELECT * FROM accounts WHERE url = ?", (cleaned,)).fetchone()
            return _row_to_dict(row, dict_fields=ACCOUNT_JSON_DICT, list_fields=ACCOUNT_JSON_LIST)

        return self._read(_query)

    def create_account(self, data: dict) -> dict:
        now = _now()
        account_id = data.get("id") or _id("acc")

        def _insert(conn: sqlite3.Connection) -> dict:
            conn.execute(
                """
                INSERT INTO accounts (
                  id, name, platform, handle, url, share_text, bio, niche, tags, notes,
                  metrics, recent_updates, fetch_status, fetch_note, last_refreshed_at,
                  created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    account_id,
                    str(data.get("name") or ""),
                    str(data.get("platform") or ""),
                    str(data.get("handle") or ""),
                    str(data.get("url") or ""),
                    str(data.get("share_text") or ""),
                    str(data.get("bio") or ""),
                    str(data.get("niche") or ""),
                    _dumps(data.get("tags") or []),
                    str(data.get("notes") or ""),
                    _dumps(data.get("metrics") or {}),
                    _dumps(data.get("recent_updates") or []),
                    str(data.get("fetch_status") or "manual"),
                    str(data.get("fetch_note") or ""),
                    float(data.get("last_refreshed_at") or 0),
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
            return _row_to_dict(row, dict_fields=ACCOUNT_JSON_DICT, list_fields=ACCOUNT_JSON_LIST) or {}

        return self._write(_insert)

    def update_account(self, account_id: str, patch: dict) -> dict:
        allowed = {
            "name", "platform", "handle", "url", "share_text", "bio", "niche", "tags",
            "notes", "metrics", "recent_updates", "fetch_status", "fetch_note", "last_refreshed_at",
        }
        now = _now()

        def _update(conn: sqlite3.Connection) -> dict:
            existing = conn.execute("SELECT id FROM accounts WHERE id = ?", (account_id,)).fetchone()
            if not existing:
                raise WatchlistNotFound("对标账号不存在")
            sets: list[str] = []
            params: list[Any] = []
            for key, value in patch.items():
                if key not in allowed:
                    continue
                sets.append(f"{key} = ?")
                if key in {"tags", "recent_updates", "metrics"}:
                    params.append(_dumps(value))
                else:
                    params.append(value)
            sets.append("updated_at = ?")
            params.append(now)
            params.append(account_id)
            conn.execute(f"UPDATE accounts SET {', '.join(sets)} WHERE id = ?", params)
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)).fetchone()
            return _row_to_dict(row, dict_fields=ACCOUNT_JSON_DICT, list_fields=ACCOUNT_JSON_LIST) or {}

        return self._write(_update)

    def delete_account(self, account_id: str) -> bool:
        def _delete(conn: sqlite3.Connection) -> bool:
            cur = conn.execute("DELETE FROM accounts WHERE id = ?", (account_id,))
            return cur.rowcount > 0

        return self._write(_delete)

    # ------------------------------------------------------------------
    # 历史分析记录
    # ------------------------------------------------------------------

    def create_analysis(self, data: dict) -> dict:
        now = _now()
        analysis_id = data.get("id") or _id("wa")

        def _insert(conn: sqlite3.Connection) -> dict:
            conn.execute(
                """
                INSERT INTO analyses (
                  id, account_ids, account_names, mode, skill_name, skill_display_name,
                  engine, runtime, model, persona, focus, status, fallback_used,
                  fallback_notice, error, result, markdown, prompt_chars,
                  token_estimate, exported_ideas, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    analysis_id,
                    _dumps(data.get("account_ids") or []),
                    _dumps(data.get("account_names") or []),
                    str(data.get("mode") or "single"),
                    str(data.get("skill_name") or ""),
                    str(data.get("skill_display_name") or ""),
                    str(data.get("engine") or "local"),
                    str(data.get("runtime") or ""),
                    str(data.get("model") or ""),
                    str(data.get("persona") or ""),
                    str(data.get("focus") or ""),
                    str(data.get("status") or "done"),
                    1 if data.get("fallback_used") else 0,
                    str(data.get("fallback_notice") or ""),
                    str(data.get("error") or ""),
                    _dumps(data.get("result") or {}),
                    str(data.get("markdown") or ""),
                    int(data.get("prompt_chars") or 0),
                    _dumps(data.get("token_estimate") or {}),
                    _dumps(data.get("exported_ideas") or []),
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM analyses WHERE id = ?", (analysis_id,)).fetchone()
            return _row_to_dict(row, dict_fields=ANALYSIS_JSON_DICT, list_fields=ANALYSIS_JSON_LIST) or {}

        return self._write(_insert)

    def get_analysis(self, analysis_id: str) -> dict | None:
        def _query(conn: sqlite3.Connection) -> dict | None:
            row = conn.execute("SELECT * FROM analyses WHERE id = ?", (analysis_id,)).fetchone()
            return _row_to_dict(row, dict_fields=ANALYSIS_JSON_DICT, list_fields=ANALYSIS_JSON_LIST)

        return self._read(_query)

    def list_analyses(self, *, account_id: str = "", limit: int = 30) -> list[dict]:
        lim = max(1, min(100, int(limit or 30)))
        wanted = (account_id or "").strip()

        def _query(conn: sqlite3.Connection) -> list[dict]:
            rows = conn.execute(
                "SELECT * FROM analyses ORDER BY created_at DESC LIMIT ?",
                (lim * 3 if wanted else lim,),
            ).fetchall()
            items = [
                _row_to_dict(r, dict_fields=ANALYSIS_JSON_DICT, list_fields=ANALYSIS_JSON_LIST)
                for r in rows
            ]
            if wanted:
                items = [it for it in items if it and wanted in (it.get("account_ids") or [])][:lim]
            return [it for it in items if it]

        return self._read(_query)

    def update_analysis(self, analysis_id: str, patch: dict) -> dict:
        allowed = {"exported_ideas", "status", "error", "result", "markdown"}
        now = _now()

        def _update(conn: sqlite3.Connection) -> dict:
            existing = conn.execute("SELECT id FROM analyses WHERE id = ?", (analysis_id,)).fetchone()
            if not existing:
                raise WatchlistNotFound("分析记录不存在")
            sets: list[str] = []
            params: list[Any] = []
            for key, value in patch.items():
                if key not in allowed:
                    continue
                sets.append(f"{key} = ?")
                if key in {"exported_ideas", "result"}:
                    params.append(_dumps(value))
                else:
                    params.append(value)
            sets.append("updated_at = ?")
            params.append(now)
            params.append(analysis_id)
            conn.execute(f"UPDATE analyses SET {', '.join(sets)} WHERE id = ?", params)
            row = conn.execute("SELECT * FROM analyses WHERE id = ?", (analysis_id,)).fetchone()
            return _row_to_dict(row, dict_fields=ANALYSIS_JSON_DICT, list_fields=ANALYSIS_JSON_LIST) or {}

        return self._write(_update)

    def delete_analysis(self, analysis_id: str) -> bool:
        def _delete(conn: sqlite3.Connection) -> bool:
            cur = conn.execute("DELETE FROM analyses WHERE id = ?", (analysis_id,))
            return cur.rowcount > 0

        return self._write(_delete)
