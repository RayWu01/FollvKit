"""实验台独立 SQLite 存储。

设计口径（对应 03-开发与验收.md「持久化与执行」）：

- 作品、材料、材料版本、方案、方案版本、运行、维度项、发现、成果关联、采集记录
  各占一张表；运行里的证据指向**创建运行时的材料快照**，补料不会改写旧引用。
- 所有写操作走 ``BEGIN IMMEDIATE``，读走独立连接；ID 稳定，``revision`` 递增，
  修改请求可带 ``expected_revision`` 做乐观并发校验。
- 旧存档 ``outputs/_breakdowns_lab.json`` 不读也不写，互不影响。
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


class StudioStoreError(RuntimeError):
    pass


class NotFound(StudioStoreError):
    pass


class RevisionConflict(StudioStoreError):
    def __init__(self, current: int):
        super().__init__(f"记录已被修改（当前修订 {current}），请刷新后再试")
        self.current = current


class DuplicateKey(StudioStoreError):
    pass


def _now() -> float:
    return time.time()


def _id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def _json(value: Any, fallback: Any) -> Any:
    if isinstance(value, (dict, list)):
        return value
    if not isinstance(value, str) or not value:
        return fallback
    try:
        return json.loads(value)
    except (ValueError, TypeError):
        return fallback


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _row(row: sqlite3.Row | None, json_fields: Iterable[str] = ()) -> dict | None:
    if row is None:
        return None
    data = dict(row)
    for key in json_fields:
        data[key] = _json(data.get(key), {} if key in {"meta", "settings", "snapshot"} else [])
    return data


WORK_JSON: tuple[str, ...] = ("labels",)
MATERIAL_JSON: tuple[str, ...] = ("meta",)
PLAN_JSON: tuple[str, ...] = ("dimensions", "settings")
RUN_JSON: tuple[str, ...] = ("dimensions", "snapshot", "settings", "engine", "output")
ITEM_JSON: tuple[str, ...] = ("result",)
FINDING_JSON: tuple[str, ...] = ("payload",)
EXPORT_JSON: tuple[str, ...] = ("payload",)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS works (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  form TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  share_text TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  persona TEXT NOT NULL DEFAULT '',
  labels TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft',
  origin TEXT NOT NULL DEFAULT 'manual',
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS materials (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  slot TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'available',
  title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  sha256 TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  excluded INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL,
  UNIQUE(work_id, slot)
);
CREATE INDEX IF NOT EXISTS idx_materials_work ON materials(work_id);

CREATE TABLE IF NOT EXISTS material_versions (
  id TEXT PRIMARY KEY,
  material_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  sha256 TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_material_versions ON material_versions(material_id, version);

CREATE TABLE IF NOT EXISTS collect_events (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  final_url TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}',
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_collect_work ON collect_events(work_id, created_at);

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'personal',
  description TEXT NOT NULL DEFAULT '',
  form TEXT NOT NULL DEFAULT 'any',
  dimensions TEXT NOT NULL DEFAULT '[]',
  prompt TEXT NOT NULL DEFAULT '',
  settings TEXT NOT NULL DEFAULT '{}',
  order_hint INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  base_plan_id TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS plan_versions (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  snapshot TEXT NOT NULL DEFAULT '{}',
  note TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL,
  UNIQUE(plan_id, version)
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL DEFAULT '',
  plan_version INTEGER NOT NULL DEFAULT 0,
  parent_run_id TEXT NOT NULL DEFAULT '',
  dimensions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'queued',
  phase TEXT NOT NULL DEFAULT '',
  snapshot TEXT NOT NULL DEFAULT '{}',
  prompt TEXT NOT NULL DEFAULT '',
  persona TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL DEFAULT '',
  settings TEXT NOT NULL DEFAULT '{}',
  engine TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '',
  usage TEXT NOT NULL DEFAULT '{}',
  output TEXT NOT NULL DEFAULT '{}',
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL,
  started_at REAL NOT NULL DEFAULT 0,
  finished_at REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_runs_work ON runs(work_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_idem
  ON runs(work_id, idempotency_key) WHERE idempotency_key != '';

CREATE TABLE IF NOT EXISTS run_items (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  dimension_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  position INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT '{}',
  started_at REAL NOT NULL DEFAULT 0,
  finished_at REAL NOT NULL DEFAULT 0,
  updated_at REAL NOT NULL,
  UNIQUE(run_id, dimension_id)
);
CREATE INDEX IF NOT EXISTS idx_items_run ON run_items(run_id, position);

CREATE TABLE IF NOT EXISTS findings (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  dimension_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  position INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_findings_run ON findings(run_id, position);

CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  finding_id TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  target_id TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  source_key TEXT NOT NULL,
  idempotency_key TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL,
  UNIQUE(source_key)
);
CREATE INDEX IF NOT EXISTS idx_exports_work ON exports(work_id, created_at);
"""


class StudioStore:
    def __init__(self, db_path: str | Path):
        self.db_path = Path(db_path)
        self._lock = threading.RLock()
        self._schema_lock = threading.Lock()
        self._schema_ready = False

    # -- 基础 ---------------------------------------------------------------

    def _connect(self) -> sqlite3.Connection:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), timeout=15, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=15000")
        return conn

    def ensure_schema(self) -> None:
        if self._schema_ready:
            return
        with self._schema_lock:
            if self._schema_ready:
                return
            conn = self._connect()
            try:
                conn.execute("PRAGMA journal_mode=WAL")
                conn.executescript(_SCHEMA)
                columns = {row[1] for row in conn.execute("PRAGMA table_info(runs)")}
                if "output" not in columns:
                    conn.execute("ALTER TABLE runs ADD COLUMN output TEXT NOT NULL DEFAULT '{}'")
                conn.execute(
                    "INSERT INTO meta(key, value) VALUES('schema_version', ?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (str(SCHEMA_VERSION),),
                )
            finally:
                conn.close()
            self._schema_ready = True

    def _read(self, sql: str, params: tuple = ()) -> list[dict]:
        self.ensure_schema()
        conn = self._connect()
        try:
            return [dict(r) for r in conn.execute(sql, params).fetchall()]
        finally:
            conn.close()

    def _read_one(self, sql: str, params: tuple = ()) -> dict | None:
        rows = self._read(sql, params)
        return rows[0] if rows else None

    def _write(self, fn):
        self.ensure_schema()
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                result = fn(conn)
                conn.execute("COMMIT")
                return result
            except BaseException:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
            finally:
                conn.close()

    # -- 作品 ---------------------------------------------------------------

    def create_work(self, **fields) -> dict:
        now = _now()
        work = {
            "id": fields.get("id") or _id("w"),
            "title": (fields.get("title") or "")[:300],
            "platform": fields.get("platform") or "",
            "form": fields.get("form") or "",
            "author": fields.get("author") or "",
            "author_id": fields.get("author_id") or "",
            "url": fields.get("url") or "",
            "share_text": (fields.get("share_text") or "")[:200_000],
            "note": fields.get("note") or "",
            "persona": fields.get("persona") or "",
            "labels": fields.get("labels") or [],
            "status": fields.get("status") or "draft",
            "origin": fields.get("origin") or "manual",
            "created_at": now,
            "updated_at": now,
            "revision": 1,
        }

        def run(conn: sqlite3.Connection):
            conn.execute(
                "INSERT INTO works(id,title,platform,form,author,author_id,url,share_text,note,"
                "persona,labels,status,origin,created_at,updated_at,revision) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (work["id"], work["title"], work["platform"], work["form"], work["author"],
                 work["author_id"], work["url"], work["share_text"], work["note"],
                 work["persona"], _dumps(work["labels"]), work["status"], work["origin"],
                 now, now, 1),
            )
            return work

        return self._write(run)

    def get_work(self, work_id: str) -> dict | None:
        data = self._read_one("SELECT * FROM works WHERE id=?", (work_id,))
        if data:
            data["labels"] = _json(data.get("labels"), [])
        return data

    def work_links(self) -> list[dict]:
        return self._read("""
            SELECT id, url FROM works WHERE url != ''
            UNION ALL
            SELECT work_id AS id, final_url AS url FROM collect_events
            WHERE final_url != '' AND status IN ('complete','partial')
        """)

    def list_works(self, *, query: str = "", platform: str = "", form: str = "",
                   status: str = "", limit: int = 50, offset: int = 0) -> list[dict]:
        where = ["1=1"]
        params: list[Any] = []
        if query:
            where.append("(title LIKE ? OR share_text LIKE ? OR author LIKE ? OR url LIKE ?)")
            like = f"%{query}%"
            params += [like, like, like, like]
        if platform:
            where.append("platform=?")
            params.append(platform)
        if form:
            where.append("form=?")
            params.append(form)
        if status:
            where.append("status=?")
            params.append(status)
        sql = ("SELECT * FROM works WHERE " + " AND ".join(where)
               + " ORDER BY updated_at DESC LIMIT ? OFFSET ?")
        params += [max(1, min(200, limit)), max(0, offset)]
        rows = self._read(sql, tuple(params))
        for row in rows:
            row["labels"] = _json(row.get("labels"), [])
        return rows

    def update_work(self, work_id: str, patch: dict, expected_revision: int | None = None) -> dict:
        allowed = {"title", "platform", "form", "author", "author_id", "url", "share_text",
                   "note", "persona", "labels", "status", "origin"}

        def run(conn: sqlite3.Connection):
            current = conn.execute("SELECT * FROM works WHERE id=?", (work_id,)).fetchone()
            if current is None:
                raise NotFound("作品不存在")
            if expected_revision is not None and int(current["revision"]) != int(expected_revision):
                raise RevisionConflict(int(current["revision"]))
            changes = {k: v for k, v in patch.items() if k in allowed}
            if not changes:
                return dict(current)
            if "labels" in changes:
                changes["labels"] = _dumps(changes["labels"] or [])
            if "title" in changes:
                changes["title"] = (changes["title"] or "")[:300]
            assignment = ", ".join(f"{k}=?" for k in changes)
            values = list(changes.values())
            conn.execute(
                f"UPDATE works SET {assignment}, updated_at=?, revision=revision+1 WHERE id=?",
                (*values, _now(), work_id),
            )
            return dict(conn.execute("SELECT * FROM works WHERE id=?", (work_id,)).fetchone())

        out = self._write(run)
        if "labels" in out and isinstance(out["labels"], str):
            out["labels"] = _json(out["labels"], [])
        return out

    def archive_work(self, work_id: str) -> dict:
        return self.update_work(work_id, {"status": "archived"})

    # -- 材料 ---------------------------------------------------------------

    def list_materials(self, work_id: str) -> list[dict]:
        rows = self._read(
            "SELECT * FROM materials WHERE work_id=? ORDER BY created_at, id", (work_id,))
        for row in rows:
            row["meta"] = _json(row.get("meta"), {})
        return rows

    def get_material(self, material_id: str) -> dict | None:
        row = self._read_one("SELECT * FROM materials WHERE id=?", (material_id,))
        if row:
            row["meta"] = _json(row.get("meta"), {})
        return row

    def get_material_by_slot(self, work_id: str, slot: str) -> dict | None:
        row = self._read_one(
            "SELECT * FROM materials WHERE work_id=? AND slot=?", (work_id, slot))
        if row:
            row["meta"] = _json(row.get("meta"), {})
        return row

    def get_material_versions(self, material_id: str) -> list[dict]:
        rows = self._read(
            "SELECT * FROM material_versions WHERE material_id=? ORDER BY version DESC",
            (material_id,))
        for row in rows:
            row["meta"] = _json(row.get("meta"), {})
        return rows

    def upsert_material(
        self,
        work_id: str,
        *,
        slot: str,
        kind: str,
        source: str,
        text: str = "",
        title: str = "",
        status: str = "available",
        meta: dict | None = None,
        sha256: str = "",
        force: bool = False,
        confirmed: bool = False,
        excluded: bool | None = None,
    ) -> dict:
        """按 slot 写入材料。

        合并策略：
        - 手动补充/已确认的材料不会被网页采集或分享文本覆盖；
        - 采集失败（unavailable/restricted）不会清空已有正文；
        - 文本真的变化时才递增 version，并把旧值写进 material_versions。
        """
        meta = meta or {}
        now = _now()

        def run(conn: sqlite3.Connection):
            nonlocal status, text
            current = conn.execute(
                "SELECT * FROM materials WHERE work_id=? AND slot=?", (work_id, slot)
            ).fetchone()
            if current is None:
                new_id = _id("m")
                conn.execute(
                    "INSERT INTO materials(id,work_id,slot,kind,source,status,title,text,meta,"
                    "sha256,version,excluded,confirmed,created_at,updated_at) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (new_id, work_id, slot, kind, source, status, title[:300], text,
                     _dumps(meta), sha256, 1, 0 if excluded is None else int(excluded),
                     int(confirmed), now, now),
                )
                return self._material_in(conn, new_id)

            old = dict(current)
            old_meta = _json(old.get("meta"), {})
            old_text = old.get("text") or ""
            old_source = old.get("source") or ""
            manual_locked = bool(old.get("confirmed")) or old_source == "manual"
            collector = source in {"webpage", "share_text", "fixture", "platform"}
            if manual_locked and collector and not force:
                # 采集只补空白项/更新元信息，不覆盖人工校正过的正文或标题
                merged_meta = {**old_meta, **meta}
                conn.execute(
                    "UPDATE materials SET meta=?, updated_at=? WHERE id=?",
                    (_dumps(merged_meta), now, old["id"]),
                )
                return self._material_in(conn, old["id"])
            if not text and old_text:
                # 抓取失败不清空已有内容
                text = old_text
            if text == old_text and title == (old.get("title") or "") and not force:
                merged_meta = {**old_meta, **meta}
                keep_status = status
                if old.get("status") == "available" and status in {"unavailable", "restricted"}:
                    keep_status = "available"
                conn.execute(
                    "UPDATE materials SET status=?, source=?, meta=?, updated_at=? WHERE id=?",
                    (keep_status, source, _dumps(merged_meta), now, old["id"]),
                )
                return self._material_in(conn, old["id"])

            if text != old_text:
                conn.execute(
                    "INSERT OR REPLACE INTO material_versions(id,material_id,work_id,version,source,"
                    "status,title,text,meta,sha256,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                    (_id("mv"), old["id"], work_id, int(old.get("version") or 1), old_source,
                     old.get("status") or "", old.get("title") or "", old_text,
                     _dumps(old_meta), old.get("sha256") or "", now),
                )
            version = int(old.get("version") or 1) + (1 if text != old_text else 0)
            if text != old_text:
                # 收到新正文后，旧的失败状态不再成立
                if status in {"unavailable", "restricted", "failed"} and text:
                    status = "available"
            merged_meta = {**old_meta, **meta}
            conn.execute(
                "UPDATE materials SET source=?,status=?,title=?,text=?,meta=?,sha256=?,version=?,"
                "excluded=?,confirmed=?,updated_at=? WHERE id=?",
                (source, status, title[:300], text, _dumps(merged_meta), sha256, version,
                 int(old.get("excluded") if excluded is None else excluded),
                 int(bool(old.get("confirmed")) or confirmed), now, old["id"]),
            )
            return self._material_in(conn, old["id"])

        out = self._write(run)
        out["meta"] = _json(out.get("meta"), {})
        return out

    @staticmethod
    def _material_in(conn: sqlite3.Connection, material_id: str) -> dict:
        return dict(conn.execute("SELECT * FROM materials WHERE id=?", (material_id,)).fetchone())

    def patch_material(self, material_id: str, patch: dict) -> dict:
        allowed = {"text", "title", "status", "excluded", "confirmed", "meta", "source", "kind"}
        now = _now()

        def run(conn: sqlite3.Connection):
            current = conn.execute("SELECT * FROM materials WHERE id=?", (material_id,)).fetchone()
            if current is None:
                raise NotFound("材料不存在")
            old = dict(current)
            changes = {k: v for k, v in patch.items() if k in allowed}
            if not changes:
                return old
            if "text" in changes:
                text = changes["text"] or ""
                if text != (old.get("text") or ""):
                    conn.execute(
                        "INSERT OR REPLACE INTO material_versions(id,material_id,work_id,version,"
                        "source,status,title,text,meta,sha256,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                        (_id("mv"), material_id, old["work_id"], int(old.get("version") or 1),
                         old.get("source") or "", old.get("status") or "",
                         old.get("title") or "", old.get("text") or "",
                         old.get("meta") or "{}", old.get("sha256") or "", now),
                    )
                    changes["version"] = int(old.get("version") or 1) + 1
            if "meta" in changes:
                changes["meta"] = _dumps({**_json(old.get("meta"), {}), **(changes["meta"] or {})})
            if "excluded" in changes:
                changes["excluded"] = int(bool(changes["excluded"]))
            if "confirmed" in changes:
                changes["confirmed"] = int(bool(changes["confirmed"]))
            assignment = ", ".join(f"{k}=?" for k in changes)
            conn.execute(
                f"UPDATE materials SET {assignment}, updated_at=? WHERE id=?",
                (*changes.values(), now, material_id),
            )
            return self._material_in(conn, material_id)

        out = self._write(run)
        out["meta"] = _json(out.get("meta"), {})
        return out

    # -- 采集记录 -----------------------------------------------------------

    def add_collect_event(self, work_id: str, **event) -> dict:
        now = _now()
        row = {
            "id": _id("ce"),
            "work_id": work_id,
            "url": event.get("url") or "",
            "status": event.get("status") or "unknown",
            "attempts": int(event.get("attempts") or 0),
            "http_status": int(event.get("http_status") or 0),
            "bytes": int(event.get("bytes") or 0),
            "final_url": event.get("final_url") or "",
            "reason": event.get("reason") or "",
            "detail": _dumps(event.get("detail") or {}),
            "created_at": now,
        }

        def run(conn: sqlite3.Connection):
            conn.execute(
                "INSERT INTO collect_events(id,work_id,url,status,attempts,http_status,bytes,"
                "final_url,reason,detail,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (row["id"], row["work_id"], row["url"], row["status"], row["attempts"],
                 row["http_status"], row["bytes"], row["final_url"], row["reason"],
                 row["detail"], row["created_at"]),
            )
            return row

        return self._write(run)

    def list_collect_events(self, work_id: str) -> list[dict]:
        rows = self._read(
            "SELECT * FROM collect_events WHERE work_id=? ORDER BY created_at DESC", (work_id,))
        for row in rows:
            row["detail"] = _json(row.get("detail"), {})
        return rows

    # -- 方案 ---------------------------------------------------------------

    def list_plans(self, include_archived: bool = False) -> list[dict]:
        sql = "SELECT * FROM plans"
        if not include_archived:
            sql += " WHERE archived=0"
        sql += " ORDER BY CASE kind WHEN 'system' THEN 0 ELSE 1 END, order_hint, created_at"
        rows = self._read(sql)
        for row in rows:
            row["dimensions"] = _json(row.get("dimensions"), [])
            row["settings"] = _json(row.get("settings"), {})
        return rows

    def get_plan(self, plan_id: str) -> dict | None:
        row = self._read_one("SELECT * FROM plans WHERE id=?", (plan_id,))
        if row:
            row["dimensions"] = _json(row.get("dimensions"), [])
            row["settings"] = _json(row.get("settings"), {})
        return row

    def _insert_plan(self, conn: sqlite3.Connection, **fields) -> dict:
        now = _now()
        plan = {
            "id": fields.get("id") or _id("pl"),
            "name": fields.get("name") or "未命名方案",
            "kind": fields.get("kind") or "personal",
            "description": fields.get("description") or "",
            "form": fields.get("form") or "any",
            "dimensions": list(fields.get("dimensions") or []),
            "prompt": fields.get("prompt") or "",
            "settings": fields.get("settings") or {},
            "order_hint": int(fields.get("order_hint") or 0),
            "archived": int(bool(fields.get("archived"))),
            "is_default": int(bool(fields.get("is_default"))),
            "base_plan_id": fields.get("base_plan_id") or "",
            "version": int(fields.get("version") or 1),
            "revision": 1,
            "created_at": now,
            "updated_at": now,
        }
        conn.execute(
            "INSERT INTO plans(id,name,kind,description,form,dimensions,prompt,settings,order_hint,"
            "archived,is_default,base_plan_id,version,revision,created_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (plan["id"], plan["name"], plan["kind"], plan["description"], plan["form"],
             _dumps(plan["dimensions"]), plan["prompt"], _dumps(plan["settings"]),
             plan["order_hint"], plan["archived"], plan["is_default"], plan["base_plan_id"],
             plan["version"], 1, now, now),
        )
        conn.execute(
            "INSERT INTO plan_versions(id,plan_id,version,snapshot,note,created_at) "
            "VALUES(?,?,?,?,?,?)",
            (_id("pv"), plan["id"], plan["version"],
             _dumps({"name": plan["name"], "dimensions": plan["dimensions"],
                     "prompt": plan["prompt"], "settings": plan["settings"],
                     "form": plan["form"], "description": plan["description"]}),
             "创建", now),
        )
        return plan

    def seed_system_plans(self, presets: Iterable[dict]) -> None:
        """系统预设随代码更新；不覆盖个人方案。"""
        def run(conn: sqlite3.Connection):
            now = _now()
            for preset in presets:
                exists = conn.execute(
                    "SELECT id FROM plans WHERE id=?", (preset["id"],)).fetchone()
                values = (
                    preset["name"], preset["description"], preset["form"],
                    _dumps(preset["dimensions"]), preset["prompt"],
                    _dumps(preset["settings"]), int(preset.get("order", 0)), now,
                )
                if exists is None:
                    conn.execute(
                        "INSERT INTO plans(id,name,kind,description,form,dimensions,prompt,settings,"
                        "order_hint,archived,is_default,base_plan_id,version,revision,created_at,"
                        "updated_at) VALUES(?,?,'system',?,?,?,?,?,?,0,0,'',1,1,?,?)",
                        (preset["id"], *values, now),
                    )
                    conn.execute(
                        "INSERT INTO plan_versions(id,plan_id,version,snapshot,note,created_at) "
                        "VALUES(?,?,1,?,'系统预设',?)",
                        (_id("pv"), preset["id"],
                         _dumps({"name": preset["name"], "dimensions": preset["dimensions"],
                                 "prompt": preset["prompt"], "settings": preset["settings"],
                                 "form": preset["form"], "description": preset["description"]}),
                         now),
                    )
                else:
                    conn.execute(
                        "UPDATE plans SET name=?, description=?, form=?, dimensions=?, prompt=?, "
                        "settings=?, order_hint=?, updated_at=? WHERE id=? AND kind='system'",
                        (*values, preset["id"]),
                    )
            return None

        self._write(run)

    def create_plan(self, **fields) -> dict:
        is_default = bool(fields.get("is_default"))
        plan = self._write(lambda conn: self._insert_plan(conn, **fields))
        if is_default:
            self.set_default_plan(plan["id"])
        return self.get_plan(plan["id"]) or plan

    def update_plan(self, plan_id: str, patch: dict, expected_revision: int | None = None,
                    note: str = "保存") -> dict:
        allowed = {"name", "description", "form", "dimensions", "prompt", "settings",
                   "archived", "is_default"}
        now = _now()

        def run(conn: sqlite3.Connection):
            current = conn.execute("SELECT * FROM plans WHERE id=?", (plan_id,)).fetchone()
            if current is None:
                raise NotFound("方案不存在")
            if current["kind"] == "system":
                raise StudioStoreError("系统预设不能直接修改，请先复制为个人方案")
            if expected_revision is not None and int(current["revision"]) != int(expected_revision):
                raise RevisionConflict(int(current["revision"]))
            old = dict(current)
            changes = {k: v for k, v in patch.items() if k in allowed}
            if not changes:
                return old
            if "dimensions" in changes:
                changes["dimensions"] = _dumps(changes["dimensions"] or [])
            if "settings" in changes:
                changes["settings"] = _dumps(changes["settings"] or {})
            if "archived" in changes:
                changes["archived"] = int(bool(changes["archived"]))
            if "is_default" in changes:
                changes["is_default"] = int(bool(changes["is_default"]))
            version = int(old.get("version") or 1) + 1
            changes["version"] = version
            assignment = ", ".join(f"{k}=?" for k in changes)
            conn.execute(
                f"UPDATE plans SET {assignment}, revision=revision+1, updated_at=? WHERE id=?",
                (*changes.values(), now, plan_id),
            )
            snapshot = {
                "name": changes.get("name", old["name"]),
                "dimensions": _json(changes.get("dimensions", old["dimensions"]), []),
                "prompt": changes.get("prompt", old["prompt"]),
                "settings": _json(changes.get("settings", old["settings"]), {}),
                "form": changes.get("form", old["form"]),
                "description": changes.get("description", old["description"]),
            }
            conn.execute(
                "INSERT INTO plan_versions(id,plan_id,version,snapshot,note,created_at) "
                "VALUES(?,?,?,?,?,?)",
                (_id("pv"), plan_id, version, _dumps(snapshot), note, now),
            )
            return dict(conn.execute("SELECT * FROM plans WHERE id=?", (plan_id,)).fetchone())

        self._write(run)
        if patch.get("is_default"):
            self.set_default_plan(plan_id)
        return self.get_plan(plan_id)

    def set_default_plan(self, plan_id: str) -> None:
        def run(conn: sqlite3.Connection):
            conn.execute("UPDATE plans SET is_default=0 WHERE is_default=1")
            conn.execute("UPDATE plans SET is_default=1 WHERE id=?", (plan_id,))
            return None

        self._write(run)

    def archive_plan(self, plan_id: str, archived: bool = True) -> dict:
        return self.update_plan(plan_id, {"archived": archived}, note="归档" if archived else "恢复")

    def plan_versions(self, plan_id: str) -> list[dict]:
        rows = self._read(
            "SELECT * FROM plan_versions WHERE plan_id=? ORDER BY version DESC", (plan_id,))
        for row in rows:
            row["snapshot"] = _json(row.get("snapshot"), {})
        return rows

    # -- 运行 ---------------------------------------------------------------

    def create_run(self, **fields) -> dict:
        now = _now()
        dimensions = list(fields.get("dimensions") or [])
        run_id = fields.get("id") or _id("run")
        idem = fields.get("idempotency_key") or ""
        if idem:
            existing = self._read_one(
                "SELECT * FROM runs WHERE work_id=? AND idempotency_key=?",
                (fields["work_id"], idem))
            if existing:
                existing["dimensions"] = _json(existing.get("dimensions"), [])
                existing["snapshot"] = _json(existing.get("snapshot"), {})
                existing["settings"] = _json(existing.get("settings"), {})
                existing["engine"] = _json(existing.get("engine"), {})
                existing["usage"] = _json(existing.get("usage"), {})
                existing["output"] = _json(existing.get("output"), {})
                existing["deduplicated"] = True
                return existing

        def run(conn: sqlite3.Connection):
            conn.execute(
                "INSERT INTO runs(id,work_id,plan_id,plan_version,parent_run_id,dimensions,status,"
                "phase,snapshot,prompt,persona,question,settings,engine,error,usage,output,"
                "cancel_requested,idempotency_key,created_at,started_at,finished_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,0)",
                (run_id, fields["work_id"], fields.get("plan_id") or "",
                 int(fields.get("plan_version") or 0), fields.get("parent_run_id") or "",
                 _dumps(dimensions), "queued", "已排队", _dumps(fields.get("snapshot") or {}),
                 fields.get("prompt") or "", fields.get("persona") or "",
                 fields.get("question") or "", _dumps(fields.get("settings") or {}),
                 _dumps(fields.get("engine") or {}), "", "{}",
                 _dumps(fields.get("output") or {}), 0, idem, now),
            )
            for pos, dim_id in enumerate(dimensions):
                conn.execute(
                    "INSERT INTO run_items(id,run_id,dimension_id,status,position,error,result,"
                    "started_at,finished_at,updated_at) VALUES(?,?,?,'queued',?,'','{}',0,0,?)",
                    (_id("ri"), run_id, dim_id, pos, now),
                )
            return run_id

        self._write(run)
        return self.get_run(run_id) or {}

    def get_run(self, run_id: str) -> dict | None:
        row = self._read_one("SELECT * FROM runs WHERE id=?", (run_id,))
        if not row:
            return None
        for key in RUN_JSON:
            row[key] = _json(row.get(key), {} if key in {"snapshot", "settings", "engine", "output"} else [])
        row["usage"] = _json(row.get("usage"), {})
        row["items"] = self.run_items(run_id)
        return row

    def list_runs(self, work_id: str, limit: int = 50) -> list[dict]:
        rows = self._read(
            "SELECT * FROM runs WHERE work_id=? ORDER BY created_at DESC LIMIT ?",
            (work_id, max(1, min(200, limit))))
        for row in rows:
            for key in RUN_JSON:
                row[key] = _json(row.get(key), {} if key in {"snapshot", "settings", "engine", "output"} else [])
            row["usage"] = _json(row.get("usage"), {})
        return rows

    def update_run(self, run_id: str, patch: dict) -> None:
        allowed = {"status", "phase", "error", "usage", "started_at", "finished_at",
                   "cancel_requested", "engine", "output"}
        changes = {k: v for k, v in patch.items() if k in allowed}
        if not changes:
            return

        def guard(conn: sqlite3.Connection) -> None:
            current = conn.execute(
                "SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()
            # 取消是终态：迟到的执行线程不能再把它写回 running/success。
            if current and current["status"] == "cancelled" and changes.get("status") != "cancelled":
                changes.pop("status", None)
                changes.pop("phase", None)

        if "usage" in changes:
            changes["usage"] = _dumps(changes["usage"] or {})
        if "engine" in changes:
            changes["engine"] = _dumps(changes["engine"] or {})
        if "output" in changes:
            changes["output"] = _dumps(changes["output"] or {})
        if "cancel_requested" in changes:
            changes["cancel_requested"] = int(bool(changes["cancel_requested"]))
        if not changes:
            return
        assignment = ", ".join(f"{k}=?" for k in changes)
        def run(conn: sqlite3.Connection) -> None:
            guard(conn)
            if not changes:
                return
            conn.execute(f"UPDATE runs SET {assignment} WHERE id=?",
                         (*changes.values(), run_id))
        self._write(run)

    def run_items(self, run_id: str) -> list[dict]:
        rows = self._read(
            "SELECT * FROM run_items WHERE run_id=? ORDER BY position", (run_id,))
        for row in rows:
            row["result"] = _json(row.get("result"), {})
        return rows

    def update_item(self, run_id: str, dimension_id: str, **patch) -> None:
        allowed = {"status", "error", "result", "started_at", "finished_at"}
        changes = {k: v for k, v in patch.items() if k in allowed}
        if not changes:
            return
        if "result" in changes:
            changes["result"] = _dumps(changes["result"] or {})
        changes["updated_at"] = _now()
        assignment = ", ".join(f"{k}=?" for k in changes)
        self._write(lambda conn: conn.execute(
            f"UPDATE run_items SET {assignment} WHERE run_id=? AND dimension_id=?",
            (*changes.values(), run_id, dimension_id)))

    def add_findings(self, run_id: str, item_id: str, dimension_id: str,
                     findings: list[dict]) -> None:
        now = _now()

        def run(conn: sqlite3.Connection):
            for pos, finding in enumerate(findings):
                # 服务层已把运行短码写进 ID；保留它，保证 item.result 与这里一致。
                fid = finding.get("id") or _id("f")
                payload = {**finding, "id": fid}
                conn.execute(
                    "INSERT INTO findings(id,run_id,item_id,dimension_id,kind,text,payload,"
                    "position,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                    (fid, run_id, item_id, dimension_id,
                     payload.get("kind") or "fact", payload.get("text") or "",
                     _dumps(payload), pos, now),
                )
            return None

        self._write(run)

    def list_findings(self, run_id: str, dimension_id: str | None = None) -> list[dict]:
        sql = "SELECT * FROM findings WHERE run_id=?"
        params: list[Any] = [run_id]
        if dimension_id:
            sql += " AND dimension_id=?"
            params.append(dimension_id)
        sql += " ORDER BY position"
        rows = self._read(sql, tuple(params))
        for row in rows:
            row["payload"] = _json(row.get("payload"), {})
        return rows

    def get_finding(self, finding_id: str) -> dict | None:
        row = self._read_one("SELECT * FROM findings WHERE id=?", (finding_id,))
        if row:
            row["payload"] = _json(row.get("payload"), {})
        return row

    def run_cancelled(self, run_id: str) -> bool:
        row = self._read_one("SELECT status, cancel_requested FROM runs WHERE id=?", (run_id,))
        return bool(row and (row["cancel_requested"] or row["status"] == "cancelled"))

    def cancel_run(self, run_id: str) -> dict:
        now = _now()

        def run(conn: sqlite3.Connection):
            current = conn.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if current is None:
                raise NotFound("运行不存在")
            if current["status"] in {"success", "partial", "failed", "cancelled", "interrupted"}:
                return dict(current)
            conn.execute(
                "UPDATE runs SET cancel_requested=1, status='cancelled', phase='已取消', "
                "finished_at=?, error=CASE WHEN error='' THEN '用户取消' ELSE error END WHERE id=?",
                (now, run_id))
            conn.execute(
                "UPDATE run_items SET status='cancelled', finished_at=?, updated_at=? "
                "WHERE run_id=? AND status IN ('queued','running')",
                (now, now, run_id))
            return dict(conn.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone())

        self._write(run)
        return self.get_run(run_id) or {}

    def mark_orphans_interrupted(self) -> int:
        now = _now()

        def run(conn: sqlite3.Connection):
            rows = conn.execute(
                "SELECT id FROM runs WHERE status IN ('queued','running')").fetchall()
            ids = [r["id"] for r in rows]
            for run_id in ids:
                conn.execute(
                    "UPDATE runs SET status='interrupted', phase='服务重启中断', "
                    "finished_at=?, error=CASE WHEN error='' THEN "
                    "'服务重启，运行被中断；可点「重试失败项」继续' ELSE error END WHERE id=?",
                    (now, run_id))
                conn.execute(
                    "UPDATE run_items SET status='failed', error='服务重启中断', "
                    "finished_at=?, updated_at=? WHERE run_id=? AND status IN ('queued','running')",
                    (now, now, run_id))
            return len(ids)

        return int(self._write(run) or 0)

    # -- 成果关联 -----------------------------------------------------------

    def list_exports(self, **filters) -> list[dict]:
        where = ["1=1"]
        params: list[Any] = []
        for key in ("work_id", "run_id", "status", "target"):
            value = filters.get(key)
            if value:
                where.append(f"{key}=?")
                params.append(value)
        rows = self._read(
            "SELECT * FROM exports WHERE " + " AND ".join(where) + " ORDER BY created_at DESC",
            tuple(params))
        for row in rows:
            row["payload"] = _json(row.get("payload"), {})
        return rows

    def get_export(self, export_id: str) -> dict | None:
        row = self._read_one("SELECT * FROM exports WHERE id=?", (export_id,))
        if row:
            row["payload"] = _json(row.get("payload"), {})
        return row

    def find_export_by_source(self, source_key: str) -> dict | None:
        row = self._read_one("SELECT * FROM exports WHERE source_key=?", (source_key,))
        if row:
            row["payload"] = _json(row.get("payload"), {})
        return row

    def create_export(self, **fields) -> tuple[dict, bool]:
        now = _now()
        source_key = fields["source_key"]
        existing = self.find_export_by_source(source_key)
        if existing:
            return existing, False
        row = {
            "id": _id("ex"),
            "run_id": fields["run_id"],
            "work_id": fields["work_id"],
            "finding_id": fields.get("finding_id") or "",
            "target": fields["target"],
            "payload": fields.get("payload") or {},
            "status": fields.get("status") or "pending",
            "target_id": fields.get("target_id") or "",
            "error": fields.get("error") or "",
            "source_key": source_key,
            "idempotency_key": fields.get("idempotency_key") or "",
            "created_at": now,
            "updated_at": now,
        }

        def run(conn: sqlite3.Connection):
            conn.execute(
                "INSERT INTO exports(id,run_id,work_id,finding_id,target,payload,status,target_id,"
                "error,source_key,idempotency_key,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (row["id"], row["run_id"], row["work_id"], row["finding_id"], row["target"],
                 _dumps(row["payload"]), row["status"], row["target_id"], row["error"],
                 row["source_key"], row["idempotency_key"], now, now),
            )
            return None

        self._write(run)
        return self.get_export(row["id"]) or row, True

    def update_export(self, export_id: str, **patch) -> dict:
        allowed = {"status", "target_id", "error", "payload"}
        changes = {k: v for k, v in patch.items() if k in allowed}
        if "payload" in changes:
            changes["payload"] = _dumps(changes["payload"] or {})
        changes["updated_at"] = _now()
        assignment = ", ".join(f"{k}=?" for k in changes)
        self._write(lambda conn: conn.execute(
            f"UPDATE exports SET {assignment} WHERE id=?", (*changes.values(), export_id)))
        return self.get_export(export_id) or {}
