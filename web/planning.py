"""多账号、内容项目与栏目规划。

一个创作者可以同时经营多个彼此独立的方向；同一方向下也可以有多个平台的账号，
并且只让其中一部分账号共享某个栏目。本模块集中实现：

* 持久化（``outputs/_planning.json``，原子替换、版本号、幂等键）；
* 范围解析（全部 / 项目 / 账号），由服务端从账号反查项目，绝不信任前端传入的归属；
* 栏目、账号、项目之间的跨对象校验；
* 选题与栏目/项目的关联读写（选题本体仍存在 ``_ideas.json``，由 web.app 读写）；
* 迁移预演、执行、回滚（只动元数据，不碰用户正文/凭据/画像）；
* AI 候选（只产出候选，确认写入复用正式接口）。

设计约束（见 ``docs/superpowers/plans/2026-12-10-栏目规划/01-开发说明.md``）：

* 平台是渠道，账号是身份。账号 id 稳定，改名不换 id。
* 一个账号同时只属于一个项目。
* 栏目范围 ``all`` 动态包含未来账号；``selected`` 必须至少有一名同项目账号。
* 共享选题是同一个对象：编辑与状态同步影响所有可见账号。
* 储备只计 pending / shortlisted，且没排期。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Iterable

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

# ---------------------------------------------------------------------------
# 存储
# ---------------------------------------------------------------------------

# app.py 在导入时把它指向 OUTPUTS_DIR / "_planning.json"；测试直接改这个属性。
PLANNING_FILE: Path | None = None
BACKUP_FILE: Path | None = None

PLANNING_VERSION = 1
_LOCK = threading.RLock()

SERIES_STATUSES = ("active", "paused", "archived")
SERIES_SCOPES = ("all", "selected")
VISIBILITIES = ("internal", "public")
ACCOUNT_MODES = ("independent", "undecided", "shared")
RESERVE_STATUSES = ("pending", "shortlisted")

# 选题读写由 web.app 注入，避免循环导入。
_IDEAS_READ: Callable[[], list[dict]] | None = None
_IDEAS_WRITE: Callable[[list[dict]], None] | None = None
_IDEAS_LOCK: Any = None

# AI 调用由 web.app 注入（复用现有运行时/用量/错误处理）。测试注入替身。
_AI_RUNNER: Callable[[str, dict], str] | None = None

_IDEMPOTENCY_LIMIT = 300


class PlanningError(Exception):
    """带 HTTP 状态的领域错误：路由层统一翻译成可展示的中文说明。"""

    def __init__(self, status: int, message: str, **extra: Any):
        super().__init__(message)
        self.status = status
        self.message = message
        self.extra = extra


def bind_ideas(
    read: Callable[[], list[dict]],
    write: Callable[[list[dict]], None],
    lock: Any,
) -> None:
    global _IDEAS_READ, _IDEAS_WRITE, _IDEAS_LOCK
    _IDEAS_READ, _IDEAS_WRITE, _IDEAS_LOCK = read, write, lock


def bind_ai_runner(runner: Callable[[str, dict], str] | None) -> None:
    global _AI_RUNNER
    _AI_RUNNER = runner


def _file() -> Path:
    if PLANNING_FILE is None:
        raise RuntimeError("planning storage is not configured")
    return Path(PLANNING_FILE)


def _now() -> int:
    return int(time.time())


def _blank() -> dict:
    return {
        "version": PLANNING_VERSION,
        "revision": 0,
        "projects": [],
        "accounts": [],
        "series": [],
        "series_accounts": [],
        "idempotency": {},
        "suggestions": {},
    }


# ---------------------------------------------------------------------------
# 读取 / 写入
# ---------------------------------------------------------------------------


def _text(value: Any, limit: int = 2000) -> str:
    return value.strip() if isinstance(value, str) else ""


def _int_or_none(value: Any) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value


def _norm_frequency(raw: Any) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    times = raw.get("times")
    weeks = raw.get("weeks")
    times = times if isinstance(times, int) and not isinstance(times, bool) and times > 0 else 1
    weeks = weeks if isinstance(weeks, int) and not isinstance(weeks, bool) and weeks > 0 else 1
    return {"times": times, "weeks": weeks}


def _norm_project(raw: dict, now: int) -> dict:
    return {
        "id": _text(raw.get("id")) or f"p_{uuid.uuid4().hex[:10]}",
        "name": _text(raw.get("name")) or "未命名项目",
        "positioning": _text(raw.get("positioning")),
        "audience": _text(raw.get("audience")),
        "goal": _text(raw.get("goal")),
        "revision": _int_or_none(raw.get("revision")) or 1,
        "created": _int_or_none(raw.get("created")) or now,
        "updated": _int_or_none(raw.get("updated")) or now,
    }


def _norm_account(raw: dict, now: int) -> dict:
    return {
        "id": _text(raw.get("id")) or f"pa_{uuid.uuid4().hex[:10]}",
        "project_id": _text(raw.get("project_id")),
        "platform": _text(raw.get("platform"), 60),
        "display_name": _text(raw.get("display_name"), 120),
        "identity_ref": _text(raw.get("identity_ref"), 200),
        "mode": raw.get("mode") if raw.get("mode") in ACCOUNT_MODES else "independent",
        "style": _text(raw.get("style")),
        "audience": _text(raw.get("audience")),
        "revision": _int_or_none(raw.get("revision")) or 1,
        "created": _int_or_none(raw.get("created")) or now,
        "updated": _int_or_none(raw.get("updated")) or now,
    }


def _norm_series(raw: dict, now: int) -> dict:
    visibility = raw.get("visibility") if raw.get("visibility") in VISIBILITIES else "internal"
    status = raw.get("status") if raw.get("status") in SERIES_STATUSES else "active"
    scope_mode = raw.get("scope_mode") if raw.get("scope_mode") in SERIES_SCOPES else "all"
    target = raw.get("reserve_target")
    target = target if isinstance(target, int) and not isinstance(target, bool) and target >= 0 else None
    return {
        "id": _text(raw.get("id")) or f"s_{uuid.uuid4().hex[:10]}",
        "project_id": _text(raw.get("project_id")),
        "name": _text(raw.get("name"), 120),
        "positioning": _text(raw.get("positioning")),
        "audience": _text(raw.get("audience")),
        "direction": _text(raw.get("direction")),
        "visibility": visibility,
        "status": status,
        "scope_mode": scope_mode,
        "default_frequency": _norm_frequency(raw.get("default_frequency")),
        "reserve_target": target,
        "revision": _int_or_none(raw.get("revision")) or 1,
        "created": _int_or_none(raw.get("created")) or now,
        "updated": _int_or_none(raw.get("updated")) or now,
    }


def _norm_member(raw: dict) -> dict:
    overrides: dict[str, Any] = {}
    raw_over = raw.get("overrides") if isinstance(raw.get("overrides"), dict) else {}
    frequency = raw_over.get("frequency")
    if isinstance(frequency, dict):
        merged = {}
        for key in ("times", "weeks"):
            value = frequency.get(key)
            if isinstance(value, int) and not isinstance(value, bool) and value > 0:
                merged[key] = value
        if merged:
            overrides["frequency"] = merged
    for key in ("format", "style"):
        value = _text(raw_over.get(key))
        if value:
            overrides[key] = value
    return {
        "series_id": _text(raw.get("series_id")),
        "account_id": _text(raw.get("account_id")),
        "overrides": overrides,
    }


def read_planning() -> dict:
    """读取并收敛为完整形状。文件损坏时抛错，绝不把损坏当成空数据。"""
    with _LOCK:
        path = _file()
        if not path.is_file():
            return _blank()
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            raise PlanningError(500, f"规划数据文件无法读取：{exc}") from None
        if not isinstance(raw, dict):
            raise PlanningError(500, "规划数据文件格式不正确")
        now = _now()
        data = _blank()
        data["revision"] = _int_or_none(raw.get("revision")) or 0
        data["projects"] = [
            _norm_project(it, now) for it in raw.get("projects", []) if isinstance(it, dict)
        ]
        data["accounts"] = [
            _norm_account(it, now) for it in raw.get("accounts", []) if isinstance(it, dict)
        ]
        data["series"] = [
            _norm_series(it, now) for it in raw.get("series", []) if isinstance(it, dict)
        ]
        data["series_accounts"] = [
            _norm_member(it) for it in raw.get("series_accounts", []) if isinstance(it, dict)
        ]
        stored = raw.get("idempotency")
        data["idempotency"] = stored if isinstance(stored, dict) else {}
        tokens = raw.get("suggestions")
        data["suggestions"] = tokens if isinstance(tokens, dict) else {}
        return data


def _write(data: dict) -> None:
    with _LOCK:
        path = _file()
        path.parent.mkdir(parents=True, exist_ok=True)
        data["version"] = PLANNING_VERSION
        data["revision"] = int(data.get("revision") or 0) + 1
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)   # 原子替换：崩溃只会留下旧的完整文件或新的完整文件


# ---------------------------------------------------------------------------
# 幂等键
# ---------------------------------------------------------------------------


def _idem_take(data: dict, key: str) -> dict | None:
    if not key:
        return None
    slot = data.get("idempotency", {}).get(key)
    return slot if isinstance(slot, dict) else None


def _idem_put(data: dict, key: str, payload: dict) -> None:
    if not key:
        return
    store = data.setdefault("idempotency", {})
    store[key] = {"at": _now(), **payload}
    if len(store) > _IDEMPOTENCY_LIMIT:
        for old in sorted(store, key=lambda k: store[k].get("at", 0))[: len(store) - _IDEMPOTENCY_LIMIT]:
            store.pop(old, None)


# ---------------------------------------------------------------------------
# 查询辅助
# ---------------------------------------------------------------------------


def _find_project(data: dict, pid: str) -> dict | None:
    return next((p for p in data["projects"] if p["id"] == pid), None)


def _find_account(data: dict, aid: str) -> dict | None:
    return next((a for a in data["accounts"] if a["id"] == aid), None)


def _find_series(data: dict, sid: str) -> dict | None:
    return next((s for s in data["series"] if s["id"] == sid), None)


def project_accounts(data: dict, project_id: str) -> list[dict]:
    return [a for a in data["accounts"] if a["project_id"] == project_id]


def project_series(data: dict, project_id: str) -> list[dict]:
    return [s for s in data["series"] if s["project_id"] == project_id]


def series_member_ids(data: dict, series: dict) -> list[str]:
    if series["scope_mode"] == "all":
        return [a["id"] for a in project_accounts(data, series["project_id"])]
    return [m["account_id"] for m in data["series_accounts"] if m["series_id"] == series["id"]]


def series_applies_to(data: dict, series: dict, account_id: str) -> bool:
    account = _find_account(data, account_id)
    if not account or account["project_id"] != series["project_id"]:
        return False
    if series["scope_mode"] == "all":
        return True
    return account_id in {
        m["account_id"] for m in data["series_accounts"] if m["series_id"] == series["id"]
    }


def effective_frequency(data: dict, series: dict, account_id: str | None) -> dict:
    base = dict(series["default_frequency"])
    if account_id:
        member = next(
            (m for m in data["series_accounts"]
             if m["series_id"] == series["id"] and m["account_id"] == account_id),
            None,
        )
        if member:
            base.update(member.get("overrides", {}).get("frequency", {}))
    return base


def _canonical_url(value: str) -> str:
    """同一个来源链接的规范化键：仅用于去重比较，不改写已存储的原值。"""
    if not value:
        return ""
    try:
        from urllib.parse import urlsplit

        parts = urlsplit(value)
        if not parts.scheme or not parts.netloc:
            return value.strip()
        netloc = parts.netloc.lower()
        path = parts.path.rstrip("/")
        query = f"?{parts.query}" if parts.query else ""
        return f"{parts.scheme.lower()}://{netloc}{path}{query}"
    except Exception:  # noqa: BLE001
        return value.strip()


def reserve_eligible(idea: dict) -> bool:
    return (
        idea.get("status") in RESERVE_STATUSES
        and not idea.get("scheduled")
        and not idea.get("schedule_id")
    )


# ---------------------------------------------------------------------------
# 范围
# ---------------------------------------------------------------------------


class Scope:
    def __init__(self, kind: str, scope_id: str | None, project_id: str | None, label: str):
        self.kind = kind
        self.scope_id = scope_id
        self.project_id = project_id
        self.label = label


def resolve_scope(data: dict, scope: str | None, scope_id: str | None) -> Scope:
    kind = (scope or "all").strip() or "all"
    if kind not in ("all", "project", "account"):
        raise PlanningError(422, "范围必须是 all、project 或 account")
    if kind == "all":
        return Scope("all", None, None, "全部")
    if not scope_id:
        raise PlanningError(422, "缺少范围 ID")
    if kind == "project":
        project = _find_project(data, scope_id)
        if not project:
            raise PlanningError(404, "这个项目不存在或已被删除")
        return Scope("project", scope_id, project["id"], project["name"])
    account = _find_account(data, scope_id)
    if not account:
        raise PlanningError(404, "这个账号不存在或已被删除")
    project = _find_project(data, account["project_id"])
    label = account["display_name"] or account["platform"]
    if project:
        label = f"{label} · {project['name']}"
    return Scope("account", scope_id, account["project_id"], label)


def visible_series(data: dict, scope: Scope) -> list[dict]:
    if scope.kind == "all":
        return list(data["series"])
    if scope.kind == "project":
        return project_series(data, scope.project_id or "")
    return [
        s for s in project_series(data, scope.project_id or "")
        if s["scope_mode"] == "all" or series_applies_to(data, s, scope.scope_id or "")
    ]


def visible_idea_ids(data: dict, scope: Scope, ideas: list[dict]) -> set[str] | None:
    """返回当前范围可见的选题 id 集合；全部范围返回 None（表示不过滤）。"""
    if scope.kind == "all":
        return None
    project_id = scope.project_id or ""
    allowed_series: dict[str, bool] = {}
    if scope.kind == "account":
        aid = scope.scope_id or ""
        for series in project_series(data, project_id):
            allowed_series[series["id"]] = (
                series["scope_mode"] == "all" or series_applies_to(data, series, aid)
            )
    result = set()
    for idea in ideas:
        if idea.get("project_id") != project_id:
            continue
        series_id = idea.get("series_id") or ""
        if not series_id:
            result.add(idea["id"])
        elif scope.kind == "project" or allowed_series.get(series_id, False):
            result.add(idea["id"])
    return result


def filter_ideas_for_scope(data: dict, scope: Scope, ideas: list[dict]) -> list[dict]:
    ids = visible_idea_ids(data, scope, ideas)
    if ids is None:
        return list(ideas)
    return [it for it in ideas if it["id"] in ids]


# ---------------------------------------------------------------------------
# 序列化视图
# ---------------------------------------------------------------------------


def _account_view(data: dict, account: dict) -> dict:
    project = _find_project(data, account["project_id"])
    return {
        **account,
        "project_name": project["name"] if project else "",
        "project_short_id": account["project_id"][-6:] if account["project_id"] else "",
    }


def _project_view(data: dict, project: dict) -> dict:
    accounts = project_accounts(data, project["id"])
    series = [s for s in project_series(data, project["id"]) if s["status"] != "archived"]
    return {
        **project,
        "short_id": project["id"][-6:],
        "accounts": [_account_view(data, a) for a in accounts],
        "series_count": len(series),
    }


def _series_view(data: dict, series: dict, ideas: list[dict], account_id: str | None = None) -> dict:
    project = _find_project(data, series["project_id"])
    member_ids = series_member_ids(data, series)
    accounts = [
        _account_view(data, a) for a in project_accounts(data, series["project_id"])
        if a["id"] in member_ids
    ]
    attached = [it for it in ideas if it.get("series_id") == series["id"]]
    available = len([it for it in attached if reserve_eligible(it)])
    target = series["reserve_target"]
    gap = max(target - available, 0) if target else 0
    frequency = effective_frequency(data, series, account_id)
    return {
        **series,
        "project_name": project["name"] if project else "",
        "accounts": accounts,
        "account_count": len(accounts),
        "idea_count": len(attached),
        "available": available,
        "gap": gap,
        "frequency": frequency,
        "shared": series["scope_mode"] == "all" or len(accounts) > 1,
    }


def summary_for_scope(data: dict, scope: Scope, ideas: list[dict]) -> dict:
    series_list = [
        s for s in visible_series(data, scope) if s["status"] == "active"
    ]
    visible_ids = visible_idea_ids(data, scope, ideas)
    available_ids: set[str] = set()
    shortage = 0
    gap_total = 0
    for series in series_list:
        attached = [
            it for it in ideas
            if it.get("series_id") == series["id"] and reserve_eligible(it)
            and (visible_ids is None or it["id"] in visible_ids)
        ]
        available_ids.update(it["id"] for it in attached)
        target = series["reserve_target"]
        gap = max(target - len(attached), 0) if target else 0
        if gap:
            shortage += 1
            gap_total += gap
    return {
        "scope": scope.kind,
        "scope_id": scope.scope_id,
        "project_id": scope.project_id,
        "label": scope.label,
        "series_active": len(series_list),
        "available": len(available_ids),
        "shortage": shortage,
        "gap_total": gap_total,
    }


def overview(data: dict, ideas: list[dict], scope: Scope | None = None) -> dict:
    scope = scope or resolve_scope(data, "all", None)
    projects = [_project_view(data, p) for p in data["projects"]]
    unassigned = len([it for it in ideas if not it.get("project_id")])
    return {
        "scope": {
            "kind": scope.kind,
            "id": scope.scope_id,
            "project_id": scope.project_id,
            "label": scope.label,
        },
        "projects": projects,
        "accounts": [_account_view(data, a) for a in data["accounts"]],
        "unassigned": {"idea_count": unassigned},
        "summary": summary_for_scope(data, scope, ideas),
    }


# ---------------------------------------------------------------------------
# 校验
# ---------------------------------------------------------------------------


def _require_name(value: Any, label: str, limit: int = 120) -> str:
    name = _text(value, limit)
    if not name:
        raise PlanningError(422, f"{label}不能为空")
    return name


def _series_name_conflict(data: dict, project_id: str, name: str, ignore_id: str = "") -> bool:
    key = name.strip()
    return any(
        s["project_id"] == project_id and s["name"].strip() == key and s["id"] != ignore_id
        for s in data["series"]
    )


def _validate_members(data: dict, project_id: str, account_ids: Iterable[str]) -> list[str]:
    ids = list(dict.fromkeys(a for a in account_ids if a))
    seen = set()
    for aid in ids:
        account = _find_account(data, aid)
        if not account:
            raise PlanningError(422, "选择的账号不存在")
        if account["project_id"] != project_id:
            raise PlanningError(422, "只能选择同一项目里的账号")
        if aid in seen:
            continue
        seen.add(aid)
    return ids


# ---------------------------------------------------------------------------
# 项目
# ---------------------------------------------------------------------------


def create_project(data: dict, name: str, positioning: str = "", audience: str = "", goal: str = "") -> dict:
    now = _now()
    project = {
        "id": f"p_{uuid.uuid4().hex[:10]}",
        "name": _require_name(name, "项目名称"),
        "positioning": _text(positioning),
        "audience": _text(audience),
        "goal": _text(goal),
        "revision": 1,
        "created": now,
        "updated": now,
    }
    data["projects"].append(project)
    return project


def update_project(data: dict, project_id: str, patch: dict) -> dict:
    project = _find_project(data, project_id)
    if not project:
        raise PlanningError(404, "这个项目不存在")
    if "name" in patch:
        project["name"] = _require_name(patch.get("name"), "项目名称")
    for key in ("positioning", "audience", "goal"):
        if key in patch:
            project[key] = _text(patch.get(key))
    project["revision"] += 1
    project["updated"] = _now()
    return project


# ---------------------------------------------------------------------------
# 账号
# ---------------------------------------------------------------------------


def create_account(
    data: dict,
    platform: str,
    display_name: str,
    mode: str = "independent",
    project_id: str | None = None,
    identity_ref: str = "",
    style: str = "",
    audience: str = "",
    new_project_name: str = "",
) -> tuple[dict, dict | None]:
    """创建规划账号。

    ``independent`` / ``undecided``：自动创建同名独立项目。
    ``shared``：加入指定项目；项目必须已存在。
    返回 (账号, 新建的项目或 None)。
    """
    platform_name = _require_name(platform, "平台", 60)
    name = _require_name(display_name, "账号昵称", 120)
    if name == platform_name:
        raise PlanningError(422, "账号身份不能只用平台名，请填写这个账号的昵称")
    if mode not in ACCOUNT_MODES:
        raise PlanningError(422, "添加方式必须是独立运营、暂时没想好或一起运营")
    now = _now()
    created_project = None
    if mode == "shared":
        if not project_id:
            raise PlanningError(422, "一起运营需要选择要加入的项目")
        if not _find_project(data, project_id):
            raise PlanningError(404, "要加入的项目不存在")
        target_project_id = project_id
    else:
        project_name = _text(new_project_name, 120) or name
        created_project = create_project(data, project_name)
        target_project_id = created_project["id"]
    account = {
        "id": f"pa_{uuid.uuid4().hex[:10]}",
        "project_id": target_project_id,
        "platform": platform_name,
        "display_name": name,
        "identity_ref": _text(identity_ref, 200),
        "mode": mode,
        "style": _text(style),
        "audience": _text(audience),
        "revision": 1,
        "created": now,
        "updated": now,
    }
    data["accounts"].append(account)
    return account, created_project


def move_preview(data: dict, account_id: str) -> dict:
    account = _find_account(data, account_id)
    if not account:
        raise PlanningError(404, "这个账号不存在")
    source = _find_project(data, account["project_id"])
    source_series = project_series(data, account["project_id"])
    loses = []
    last_member = []
    for series in source_series:
        if not series_applies_to(data, series, account_id):
            continue
        members = series_member_ids(data, series)
        if series["scope_mode"] == "selected" and len([m for m in members if m == account_id]):
            remaining = [m for m in members if m != account_id]
            if not remaining:
                last_member.append({"id": series["id"], "name": series["name"]})
        loses.append({"id": series["id"], "name": series["name"],
                      "scope_mode": series["scope_mode"]})
    ideas = _IDEAS_READ() if _IDEAS_READ else []
    own_ideas = [it for it in ideas if it.get("project_id") == account["project_id"]
                 and it.get("series_id") and any(l["id"] == it["series_id"] for l in loses)]
    return {
        "account": _account_view(data, account),
        "source_project": {"id": source["id"], "name": source["name"]} if source else None,
        "source_series": loses,
        "series_without_members": last_member,
        "ideas_in_source": len(own_ideas),
        "planning_revision": data["revision"],
        "account_revision": account["revision"],
        "requires_resolution": bool(last_member),
    }


def move_account(
    data: dict,
    account_id: str,
    target: str = "new",
    project_id: str | None = None,
    new_project_name: str = "",
    expected_account_revision: int | None = None,
    expected_planning_revision: int | None = None,
    resolve: str = "",
    dry_run: bool = False,
) -> dict:
    """把账号移出/加入项目。

    只调整规划关系：不合并登录身份、不删除项目、不改动选题与历史排期。
    ``selected`` 栏目若会失去最后一名成员，必须显式 ``resolve="make_all"`` 或先重新指定。
    """
    account = _find_account(data, account_id)
    if not account:
        raise PlanningError(404, "这个账号不存在")
    if expected_account_revision is not None and expected_account_revision != account["revision"]:
        raise PlanningError(409, "账号归属已被修改，请刷新后重新预览")
    if expected_planning_revision is not None and expected_planning_revision != data["revision"]:
        raise PlanningError(409, "规划数据已变化，请刷新后重新预览")
    if target not in ("new", "existing"):
        raise PlanningError(422, "移动目标必须是新项目或已有项目")
    source_project_id = account["project_id"]
    if target == "existing":
        if not project_id:
            raise PlanningError(422, "缺少目标项目")
        dest = _find_project(data, project_id)
        if not dest:
            raise PlanningError(404, "目标项目不存在")
        if dest["id"] == source_project_id:
            raise PlanningError(422, "账号已经在这个项目里")
    else:
        dest = {"id": "", "name": _text(new_project_name, 120) or account["display_name"]}

    # 预检：selected 栏目是否会失去最后一名成员。
    blocked = []
    for series in project_series(data, source_project_id):
        if series["scope_mode"] != "selected":
            continue
        members = series_member_ids(data, series)
        if account_id in members and len(members) == 1:
            blocked.append({"id": series["id"], "name": series["name"]})
    if blocked and resolve != "make_all":
        names = "、".join(f"「{item['name']}」" for item in blocked)
        raise PlanningError(
            409,
            f"{names}只有这一个账号，直接移出会让栏目失去全部账号；"
            "先给这些栏目指定其他账号，或明确改成「项目全部账号」",
            series_without_members=blocked,
            resolution="先给这些栏目指定其他账号，或明确改成「项目全部账号」",
        )

    # 预演不再写入任何数据。
    target_project_id = dest["id"]
    created_project = None
    if not dry_run:
        if target == "new":
            created_project = create_project(data, dest["name"])
            target_project_id = created_project["id"]
        # 离开旧项目：丢弃该账号的栏目覆盖与成员关系，重新加入不会复活旧设置。
        old_ids = {s["id"] for s in project_series(data, source_project_id)}
        data["series_accounts"] = [
            m for m in data["series_accounts"]
            if not (m["account_id"] == account_id and m["series_id"] in old_ids)
        ]
        if resolve == "make_all":
            for series in project_series(data, source_project_id):
                if series["scope_mode"] == "selected" and not series_member_ids(data, series):
                    series["scope_mode"] = "all"
                    series["revision"] += 1
                    series["updated"] = _now()
        account["project_id"] = target_project_id
        account["revision"] += 1
        account["updated"] = _now()
    return {
        "ok": True,
        "dry_run": dry_run,
        "account": _account_view(data, account),
        "source_project_id": source_project_id,
        "target_project_id": target_project_id,
        "new_project": created_project,
        "series_without_members": blocked,
        "resolved": resolve,
    }


# ---------------------------------------------------------------------------
# 栏目
# ---------------------------------------------------------------------------


def create_series(
    data: dict,
    project_id: str,
    name: str,
    positioning: str = "",
    audience: str = "",
    direction: str = "",
    visibility: str = "internal",
    scope_mode: str = "all",
    account_ids: Iterable[str] = (),
    frequency: dict | None = None,
    reserve_target: int | None = None,
) -> dict:
    if not _find_project(data, project_id):
        raise PlanningError(404, "所属项目不存在")
    clean = _require_name(name, "栏目名称")
    if _series_name_conflict(data, project_id, clean):
        raise PlanningError(409, "同项目里已有同名栏目")
    if visibility not in VISIBILITIES:
        raise PlanningError(422, "可见性必须是内部栏目或公开系列")
    if scope_mode not in SERIES_SCOPES:
        raise PlanningError(422, "适用范围必须是项目全部账号或指定账号")
    if reserve_target is not None and (
        isinstance(reserve_target, bool) or not isinstance(reserve_target, int) or reserve_target < 0
    ):
        raise PlanningError(422, "储备目标必须是非负整数")
    members: list[str] = []
    if scope_mode == "selected":
        members = _validate_members(data, project_id, account_ids)
        if not members:
            raise PlanningError(422, "指定账号的栏目至少要选一个同项目账号")
    now = _now()
    series = {
        "id": f"s_{uuid.uuid4().hex[:10]}",
        "project_id": project_id,
        "name": clean,
        "positioning": _text(positioning),
        "audience": _text(audience),
        "direction": _text(direction),
        "visibility": visibility,
        "status": "active",
        "scope_mode": scope_mode,
        "default_frequency": _norm_frequency(frequency),
        "reserve_target": reserve_target,
        "revision": 1,
        "created": now,
        "updated": now,
    }
    data["series"].append(series)
    for aid in members:
        data["series_accounts"].append({"series_id": series["id"], "account_id": aid, "overrides": {}})
    return series


def update_series(
    data: dict,
    series_id: str,
    patch: dict,
    expected_revision: int | None = None,
) -> dict:
    series = _find_series(data, series_id)
    if not series:
        raise PlanningError(404, "这个栏目不存在")
    if expected_revision is not None and expected_revision != series["revision"]:
        raise PlanningError(409, "栏目已被修改，请刷新后重试")
    if "name" in patch:
        name = _require_name(patch.get("name"), "栏目名称")
        if _series_name_conflict(data, series["project_id"], name, series["id"]):
            raise PlanningError(409, "同项目里已有同名栏目")
        series["name"] = name
    for key in ("positioning", "audience", "direction"):
        if key in patch:
            series[key] = _text(patch.get(key))
    if "visibility" in patch:
        if patch["visibility"] not in VISIBILITIES:
            raise PlanningError(422, "可见性必须是内部栏目或公开系列")
        series["visibility"] = patch["visibility"]
    if "status" in patch:
        if patch["status"] not in SERIES_STATUSES:
            raise PlanningError(422, "状态必须是运营中、暂停或归档")
        series["status"] = patch["status"]
    if "reserve_target" in patch:
        target = patch["reserve_target"]
        if target is not None and (
            isinstance(target, bool) or not isinstance(target, int) or target < 0
        ):
            raise PlanningError(422, "储备目标必须是非负整数")
        series["reserve_target"] = target
    if "default_frequency" in patch:
        series["default_frequency"] = _norm_frequency(patch["default_frequency"])
    if "scope_mode" in patch or "account_ids" in patch:
        mode = patch.get("scope_mode", series["scope_mode"])
        if mode not in SERIES_SCOPES:
            raise PlanningError(422, "适用范围必须是项目全部账号或指定账号")
        if mode == "selected":
            ids = _validate_members(
                data, series["project_id"],
                patch.get("account_ids") if "account_ids" in patch else series_member_ids(data, series),
            )
            if not ids:
                raise PlanningError(422, "指定账号的栏目至少要选一个同项目账号")
            existing_overrides = {
                m["account_id"]: m["overrides"]
                for m in data["series_accounts"] if m["series_id"] == series_id
            }
            data["series_accounts"] = [
                m for m in data["series_accounts"] if m["series_id"] != series_id
            ]
            for aid in ids:
                data["series_accounts"].append({
                    "series_id": series_id,
                    "account_id": aid,
                    "overrides": existing_overrides.get(aid, {}),
                })
        series["scope_mode"] = mode
    if "overrides" in patch and isinstance(patch["overrides"], dict):
        aid = _text(patch["overrides"].get("account_id"))
        if aid:
            member = next(
                (m for m in data["series_accounts"]
                 if m["series_id"] == series_id and m["account_id"] == aid),
                None,
            )
            raw = patch["overrides"].get("frequency")
            frequency = {}
            if isinstance(raw, dict):
                for key in ("times", "weeks"):
                    value = raw.get(key)
                    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
                        frequency[key] = value
            if member is None and series["scope_mode"] == "all":
                # all 栏目也允许给单个账号留覆盖，不影响范围。
                member = {"series_id": series_id, "account_id": aid, "overrides": {}}
                data["series_accounts"].append(member)
            if member is not None:
                member["overrides"].pop("frequency", None)
                if frequency:
                    member["overrides"]["frequency"] = frequency
    series["revision"] += 1
    series["updated"] = _now()
    return series


# ---------------------------------------------------------------------------
# 选题归属
# ---------------------------------------------------------------------------


def assign_ideas(
    data: dict,
    idea_ids: Iterable[str],
    project_id: str,
    series_id: str | None,
    expected_revisions: dict | None = None,
    ideas: list[dict] | None = None,
) -> dict:
    """整批设置选题的项目与栏目；任何一条不合法则整批零写入。"""
    ideas = ideas if ideas is not None else (_IDEAS_READ() if _IDEAS_READ else [])
    ids = list(dict.fromkeys(i for i in idea_ids if i))
    if not ids:
        raise PlanningError(422, "没有选择选题")
    if not _find_project(data, project_id):
        raise PlanningError(404, "目标项目不存在")
    project_series_ids = {s["id"] for s in project_series(data, project_id)}
    if series_id and series_id not in project_series_ids:
        raise PlanningError(422, "栏目不属于目标项目")
    by_id = {it["id"]: it for it in ideas}
    expected_revisions = expected_revisions or {}
    for iid in ids:
        idea = by_id.get(iid)
        if not idea:
            raise PlanningError(404, "选题不存在或已被删除")
        expected = expected_revisions.get(iid)
        if expected is not None and int(expected) != int(idea.get("revision") or 1):
            raise PlanningError(409, "选题已被其他人修改，请刷新后重试")
        if idea.get("project_id") and idea["project_id"] != project_id:
            if series_id:
                # 不允许把别项目的题改挂到本项目，避免跨项目串数据。
                raise PlanningError(409, "选题属于其他项目，不能直接移入")
    # 待整理记录认领时检查目标项目内来源重复。
    for iid in ids:
        idea = by_id[iid]
        if idea.get("project_id"):
            continue
        canonical = _canonical_url(idea.get("source_url") or "")
        if canonical:
            clash = next(
                (it for it in ideas
                 if it["id"] not in ids and it.get("project_id") == project_id
                 and _canonical_url(it.get("source_url") or "") == canonical),
                None,
            )
            if clash:
                raise PlanningError(409, "目标项目里已有同一来源链接的选题，未做任何修改")
    changed = 0
    updated = []
    for iid in ids:
        idea = by_id[iid]
        new_project = idea.get("project_id") or project_id
        if new_project != project_id:
            continue
        if idea.get("project_id") != project_id or (idea.get("series_id") or "") != (series_id or ""):
            changed += 1
        idea["project_id"] = project_id
        idea["series_id"] = series_id or ""
        idea["updated"] = _now()
        idea["revision"] = int(idea.get("revision") or 1) + 1
        updated.append(idea)
    # 返回整份选题列表：调用方按现有惯例整文件原子替换，不能只写改动的那几条。
    return {"ok": True, "changed": changed, "ideas": ideas,
            "updated_ids": [it["id"] for it in updated]}


# ---------------------------------------------------------------------------
# AI 候选
# ---------------------------------------------------------------------------

_TREND_URL = re.compile(r"^https?://[^\s]+$")


def _safe_sources(raw: Any) -> list[dict]:
    out = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        title = _text(item.get("title"), 300)
        url = _text(item.get("url"), 2000)
        if not title:
            continue
        if url and _TREND_URL.match(url):
            out.append({"title": title, "url": url})
    return out


def _ai_context(data: dict, scope: Scope, series: dict | None, direction: str, materials: str) -> dict:
    project = _find_project(data, scope.project_id) if scope.project_id else None
    context: dict[str, Any] = {
        "scope": scope.kind,
        "direction": _text(direction, 2000),
        "materials": _text(materials, 4000),
        "project": {
            "name": project["name"] if project else "",
            "positioning": project["positioning"] if project else "",
            "audience": project["audience"] if project else "",
            "goal": project["goal"] if project else "",
        },
        # 项目级只带账号的名称与平台，不把任何账号的私有风格/受众传给模型。
        "accounts": [
            {"id": a["id"], "platform": a["platform"], "display_name": a["display_name"]}
            for a in project_accounts(data, scope.project_id or "")
        ],
    }
    if scope.kind == "account" and scope.scope_id:
        account = _find_account(data, scope.scope_id)
        if account:
            context["account"] = {
                "id": account["id"],
                "platform": account["platform"],
                "display_name": account["display_name"],
                "style": account["style"],
                "audience": account["audience"],
            }
            # 账号级只保留该账号，避免其他账号的资料进入提示词。
            context["accounts"] = [a for a in context["accounts"] if a["id"] == scope.scope_id]
    if series:
        context["series"] = {
            "name": series["name"],
            "positioning": series["positioning"],
            "audience": series["audience"],
            "direction": series["direction"],
        }
        context["existing_titles"] = [
            it["title"] for it in (_IDEAS_READ() if _IDEAS_READ else [])
            if it.get("series_id") == series["id"]
        ][:50]
    return context


def _build_prompt(kind: str, context: dict, count: int) -> str:
    if kind == "series":
        return (
            "你是内容策划。根据下面的项目资料，提出候选栏目。只输出 JSON 数组，不要解释。\n"
            '每个元素：{"name":"栏目名","positioning":"一句话定位","audience":"目标读者",'
            '"account_ids":["账号id"],"reason":"推荐理由"}\n'
            f"最多 {count} 条，必须基于资料，不要编造来源链接或数据。\n"
            f"资料：{json.dumps(context, ensure_ascii=False)}"
        )
    return (
        "你是内容策划。根据下面的栏目资料提出候选选题。只输出 JSON 数组，不要解释。\n"
        '每个元素：{"title":"选题标题","angle":"角度","reason":"理由",'
        '"sources":[{"title":"来源标题","url":"https://..."}]}\n'
        "sources 只能引用资料里真实出现的链接，没有就留空数组，不要编造。\n"
        f"最多 {count} 条。\n资料：{json.dumps(context, ensure_ascii=False)}"
    )


def _parse_candidates(kind: str, raw: str, count: int) -> list[dict]:
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    start, end = text.find("["), text.rfind("]")
    if start < 0 or end <= start:
        raise PlanningError(502, "AI 返回的内容不是候选列表，请重试或手动填写")
    try:
        payload = json.loads(text[start:end + 1])
    except Exception:
        raise PlanningError(502, "AI 返回的候选格式无法解析，请重试或手动填写") from None
    if not isinstance(payload, list):
        raise PlanningError(502, "AI 返回的候选格式不正确，请重试或手动填写")
    out = []
    for item in payload:
        if not isinstance(item, dict):
            continue
        if kind == "series":
            name = _text(item.get("name"), 120)
            if not name:
                continue
            out.append({
                "name": name,
                "positioning": _text(item.get("positioning"), 500),
                "audience": _text(item.get("audience"), 300),
                "account_ids": [a for a in item.get("account_ids", []) if isinstance(a, str)][:20]
                if isinstance(item.get("account_ids"), list) else [],
                "reason": _text(item.get("reason"), 500),
            })
        else:
            title = _text(item.get("title"), 300)
            if not title:
                continue
            sources = _safe_sources(item.get("sources"))
            out.append({
                "title": title,
                "angle": _text(item.get("angle"), 600),
                "reason": _text(item.get("reason"), 500),
                "source_url": sources[0]["url"] if sources else "",
                "sources": sources,
                "source_kind": "source" if sources else "creative",
            })
        if len(out) >= count:
            break
    return out


def _title_key(value: str) -> str:
    return re.sub(r"[\s\W_]+", "", value or "").lower()


def suggest(
    data: dict,
    kind: str,
    scope: Scope,
    count: int,
    series_id: str | None = None,
    direction: str = "",
    materials: str = "",
) -> dict:
    if kind not in ("series", "ideas"):
        raise PlanningError(422, "候选类型必须是 series 或 ideas")
    if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= 20:
        raise PlanningError(422, "数量必须是 1 到 20 的整数")
    if kind == "ideas":
        if not series_id:
            raise PlanningError(422, "补充选题需要指定栏目")
        series = _find_series(data, series_id)
        if not series:
            raise PlanningError(404, "栏目不存在")
        if scope.kind != "all" and series["project_id"] != scope.project_id:
            raise PlanningError(422, "栏目不在当前范围")
        if scope.kind == "account" and not series_applies_to(data, series, scope.scope_id or ""):
            raise PlanningError(422, "当前账号不参与这个栏目")
        if series["status"] != "active":
            raise PlanningError(409, "只有运营中的栏目可以补题")
    else:
        series = None
        if scope.kind == "all":
            raise PlanningError(422, "全部视图生成栏目需要先明确目标项目")
    if _AI_RUNNER is None:
        raise PlanningError(503, "AI 规划服务未配置，可先手动创建")
    context = _ai_context(data, scope, series, direction, materials)
    prompt = _build_prompt(kind, context, count)
    try:
        raw = _AI_RUNNER(prompt, context)
    except TimeoutError:
        raise PlanningError(504, "AI 规划超时，请重试或手动填写") from None
    except PlanningError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise PlanningError(502, f"AI 规划失败：{str(exc)[:200] or '未知错误'}") from None
    if not isinstance(raw, str) or not raw.strip():
        raise PlanningError(502, "AI 没有返回内容，请重试或手动填写")
    candidates = _parse_candidates(kind, raw, count)
    if not candidates:
        raise PlanningError(502, "AI 没有给出可用的候选，请调整描述后重试")
    ideas = _IDEAS_READ() if _IDEAS_READ else []
    if kind == "series":
        valid_accounts = {a["id"] for a in project_accounts(data, scope.project_id or "")}
        existing = {s["name"].strip() for s in project_series(data, scope.project_id or "")}
        for item in candidates:
            item["account_ids"] = [a for a in item["account_ids"] if a in valid_accounts]
            item["duplicate"] = item["name"].strip() in existing
    else:
        existing_urls = {
            _canonical_url(it.get("source_url") or "")
            for it in ideas if it.get("project_id") == series["project_id"]
        }
        existing_titles = {
            _title_key(it.get("title") or "")
            for it in ideas if it.get("project_id") == series["project_id"]
        }
        for item in candidates:
            url = item.get("source_url") or ""
            item["duplicate_source"] = bool(url) and _canonical_url(url) in existing_urls
            item["near_duplicate"] = _title_key(item["title"]) in existing_titles
    return {
        "kind": kind,
        "scope": {"kind": scope.kind, "id": scope.scope_id, "project_id": scope.project_id},
        "count": len(candidates),
        "candidates": candidates,
        "expires_in": SUGGESTION_TTL,
        "writes": 0,   # 确认前零写入
    }


# ---------------------------------------------------------------------------
# 迁移：预演 / 执行 / 回滚
# ---------------------------------------------------------------------------

MIGRATION_MANIFEST = "planning-migration.json"


def _ideas_file() -> Path:
    """选题文件由 web.app 注入的读函数决定；迁移通过环境变量/参数取真实路径。"""
    env = os.environ.get("FOLLVKIT_IDEAS_FILE")
    if env:
        return Path(env)
    try:
        import web.app as web_app  # 延迟导入，避免循环

        return Path(web_app.IDEAS_FILE)
    except Exception:  # noqa: BLE001
        raise PlanningError(500, "无法定位选题数据文件") from None


def _digest(path: Path) -> str:
    if not path.is_file():
        return ""
    return hashlib.sha256(path.read_bytes()).hexdigest()


def migration_preview(ideas_file: Path | None = None) -> dict:
    path = Path(ideas_file) if ideas_file else _ideas_file()
    if not path.is_file():
        return {"preview": True, "count": 0, "changes": [], "digest": "", "summary": {}}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        raise PlanningError(500, f"选题数据无法读取：{exc}") from None
    items = raw if isinstance(raw, list) else []
    changes = []
    for it in items:
        if not isinstance(it, dict):
            continue
        needs_project = "project_id" not in it
        needs_series = "series_id" not in it
        needs_revision = "revision" not in it
        if needs_project or needs_series or needs_revision:
            changes.append({
                "id": it.get("id") or "",
                "title": it.get("title") or "",
                "project_id": it.get("project_id", ""),
                "series_id": it.get("series_id", ""),
                "actions": [
                    name for name, flag in (
                        ("project_id", needs_project), ("series_id", needs_series),
                        ("revision", needs_revision),
                    ) if flag
                ],
            })
    return {
        "preview": True,
        "count": len(changes),
        "changes": changes,
        "digest": _digest(path),
        "summary": {
            "total": len(items),
            "unassigned": len([it for it in items if isinstance(it, dict) and not it.get("project_id")]),
        },
    }


def migration_apply(
    ideas_file: Path | None = None,
    backup_dir: Path | None = None,
) -> dict:
    path = Path(ideas_file) if ideas_file else _ideas_file()
    preview = migration_preview(path)
    if preview["count"] == 0:
        return {"applied": 0, "preview": preview, "backup": "", "idempotent": True}
    backup_dir = backup_dir or (path.parent / "_planning_backups")
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    backup = backup_dir / f"ideas-{stamp}-{preview['digest'][:8]}.json"
    backup.write_bytes(path.read_bytes())
    raw = json.loads(path.read_text(encoding="utf-8"))
    items = raw if isinstance(raw, list) else []
    changed_ids = {c["id"] for c in preview["changes"]}
    before: dict[str, dict] = {}
    written = {"project_id": "", "series_id": "", "revision": 1}
    for it in items:
        if not isinstance(it, dict):
            continue
        if it.get("id") in changed_ids:
            before[it["id"]] = {
                "present": {key: key in it for key in written},
                "values": {key: it.get(key) for key in written if key in it},
            }
        if "project_id" not in it:
            it["project_id"] = ""
        if "series_id" not in it:
            it["series_id"] = ""
        if "revision" not in it:
            it["revision"] = 1
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)   # 原子替换，崩溃不会留下半写的选题库
    after = _digest(path)
    manifest = {
        "backup": str(backup),
        "source_digest": preview["digest"],
        "result_digest": after,
        "changes": preview["changes"],
        "before": before,
        "written": written,
        "at": _now(),
    }
    (path.parent / MIGRATION_MANIFEST).write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8",
    )
    return {"applied": preview["count"], "preview": preview, "backup": str(backup),
            "idempotent": False, "digest": after}


def migration_rollback(ideas_file: Path | None = None) -> dict:
    path = Path(ideas_file) if ideas_file else _ideas_file()
    manifest_path = path.parent / MIGRATION_MANIFEST
    if not manifest_path.is_file():
        raise PlanningError(404, "没有可回滚的迁移记录")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    try:
        items = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        raise PlanningError(500, f"选题数据无法读取：{exc}") from None
    before = manifest.get("before", {})
    written = manifest.get("written", {"project_id": "", "series_id": "", "revision": 1})
    restored = 0
    conflicts = []
    for it in items if isinstance(items, list) else []:
        if not isinstance(it, dict) or it.get("id") not in before:
            continue
        snapshot = before[it["id"]]
        # 迁移之后用户又编辑过这条记录：报告冲突并保留现状，绝不覆盖。
        if any(it.get(key) != value for key, value in written.items()):
            conflicts.append({"id": it["id"], "title": it.get("title", "")})
            continue
        for key, present in snapshot.get("present", {}).items():
            if present:
                it[key] = snapshot.get("values", {}).get(key)
            else:
                it.pop(key, None)
        restored += 1
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)
    return {"restored": restored, "conflicts": conflicts, "digest": _digest(path)}


# ---------------------------------------------------------------------------
# FastAPI 路由
# ---------------------------------------------------------------------------

router = APIRouter(prefix="/api/planning", tags=["planning"])


def _raise(exc: PlanningError):
    raise HTTPException(exc.status, exc.message) from None


class ProjectIn(BaseModel):
    name: str = ""
    positioning: str = ""
    audience: str = ""
    goal: str = ""


class ProjectPatch(BaseModel):
    name: str | None = None
    positioning: str | None = None
    audience: str | None = None
    goal: str | None = None


class AccountIn(BaseModel):
    platform: str = ""
    display_name: str = ""
    mode: str = "independent"
    project_id: str | None = None
    new_project_name: str = ""
    identity_ref: str = ""
    style: str = ""
    audience: str = ""
    idempotency_key: str = ""


class MoveIn(BaseModel):
    target: str = "new"
    project_id: str | None = None
    new_project_name: str = ""
    expected_account_revision: int | None = None
    expected_planning_revision: int | None = None
    resolve: str = ""
    dry_run: bool = False
    idempotency_key: str = ""


class SeriesIn(BaseModel):
    project_id: str = ""
    name: str = ""
    positioning: str = ""
    audience: str = ""
    direction: str = ""
    visibility: str = "internal"
    scope_mode: str = "all"
    account_ids: list[str] = Field(default_factory=list)
    default_frequency: dict | None = None
    reserve_target: int | None = None
    idempotency_key: str = ""
    suggestion_token: str = ""


class SeriesPatch(BaseModel):
    name: str | None = None
    positioning: str | None = None
    audience: str | None = None
    direction: str | None = None
    visibility: str | None = None
    status: str | None = None
    scope_mode: str | None = None
    account_ids: list[str] | None = None
    default_frequency: dict | None = None
    reserve_target: int | None = None
    overrides: dict | None = None
    expected_revision: int | None = None


class AssignIn(BaseModel):
    idea_ids: list[str] = Field(default_factory=list)
    project_id: str = ""
    series_id: str | None = None
    expected_revisions: dict[str, int] = Field(default_factory=dict)
    idempotency_key: str = ""


class SuggestIn(BaseModel):
    kind: str = ""
    scope: str = "all"
    scope_id: str | None = None
    series_id: str | None = None
    count: int = 5
    direction: str = ""
    materials: str = ""

    @field_validator("count", mode="before")
    @classmethod
    def validate_count(cls, value):
        # bool 是 int 的子类，但 True/False 作为“数量”没有意义。
        if isinstance(value, bool):
            raise ValueError("数量必须是 1 到 20 的整数")
        return value


class CopyIn(BaseModel):
    name: str = ""


def _read_ideas_safe() -> list[dict]:
    if _IDEAS_READ is None:
        return []
    return _IDEAS_READ()


@router.get("/overview")
def api_overview(scope: str = "all", scope_id: str | None = None):
    try:
        with _LOCK:
            data = read_planning()
            current = resolve_scope(data, scope, scope_id)
            return overview(data, _read_ideas_safe(), current)
    except PlanningError as exc:
        _raise(exc)


@router.get("/summary")
def api_summary(scope: str = "all", scope_id: str | None = None):
    try:
        with _LOCK:
            data = read_planning()
            current = resolve_scope(data, scope, scope_id)
            return summary_for_scope(data, current, _read_ideas_safe())
    except PlanningError as exc:
        _raise(exc)


@router.get("/projects")
def api_projects():
    with _LOCK:
        data = read_planning()
    return [_project_view(data, p) for p in data["projects"]]


@router.post("/projects")
def api_project_create(req: ProjectIn):
    try:
        with _LOCK:
            data = read_planning()
            project = create_project(data, req.name, req.positioning, req.audience, req.goal)
            _write(data)
            return _project_view(data, project)
    except PlanningError as exc:
        _raise(exc)


@router.patch("/projects/{pid}")
def api_project_update(pid: str, req: ProjectPatch):
    try:
        with _LOCK:
            data = read_planning()
            project = update_project(data, pid, req.model_dump(exclude_unset=True))
            _write(data)
            return _project_view(data, project)
    except PlanningError as exc:
        _raise(exc)


@router.get("/accounts")
def api_accounts(scope: str = "all", scope_id: str | None = None):
    try:
        with _LOCK:
            data = read_planning()
            current = resolve_scope(data, scope, scope_id)
            accounts = data["accounts"]
            if current.kind == "project":
                accounts = [a for a in accounts if a["project_id"] == current.project_id]
            elif current.kind == "account":
                accounts = [a for a in accounts if a["id"] == current.scope_id]
            return [_account_view(data, a) for a in accounts]
    except PlanningError as exc:
        _raise(exc)


@router.post("/accounts")
def api_account_create(req: AccountIn):
    try:
        with _LOCK:
            data = read_planning()
            if req.idempotency_key:
                slot = _idem_take(data, req.idempotency_key)
                if slot:
                    return {**slot.get("result", {}), "replayed": True}
            account, project = create_account(
                data, req.platform, req.display_name, req.mode, req.project_id,
                req.identity_ref, req.style, req.audience, req.new_project_name,
            )
            result = {
                "account": _account_view(data, account),
                "project": _project_view(data, project) if project else None,
            }
            if req.idempotency_key:
                _idem_put(data, req.idempotency_key, {"result": result})
            _write(data)
            return result
    except PlanningError as exc:
        _raise(exc)


@router.post("/accounts/{aid}/move")
def api_account_move(aid: str, req: MoveIn):
    try:
        with _LOCK:
            data = read_planning()
            if req.idempotency_key:
                slot = _idem_take(data, req.idempotency_key)
                if slot:
                    return {**slot.get("result", {}), "replayed": True}
            if req.dry_run:
                return move_preview(data, aid)
            result = move_account(
                data, aid, req.target, req.project_id, req.new_project_name,
                req.expected_account_revision, req.expected_planning_revision,
                req.resolve, req.dry_run,
            )
            if not req.dry_run:
                if req.idempotency_key:
                    _idem_put(data, req.idempotency_key, {"result": result})
                _write(data)
            return result
    except PlanningError as exc:
        _raise(exc)


@router.get("/series")
def api_series_list(
    scope: str = "all",
    scope_id: str | None = None,
    q: str = "",
    status: str = "active",
):
    try:
        with _LOCK:
            data = read_planning()
            current = resolve_scope(data, scope, scope_id)
            ideas = _read_ideas_safe()
            items = visible_series(data, current)
            if status and status != "all":
                items = [s for s in items if s["status"] == status]
            query = q.strip().lower()
            if query:
                items = [
                    s for s in items
                    if query in s["name"].lower()
                    or query in s["positioning"].lower()
                    or query in s["direction"].lower()
                ]
            account_id = current.scope_id if current.kind == "account" else None
            if current.kind == "project":
                # 项目视图按“是否有缺口、再按名称”稳定排序，列表不跳。
                views = [_series_view(data, s, ideas) for s in items]
                views.sort(key=lambda s: (-s["gap"], s["name"]))
            elif current.kind == "account":
                views = [_series_view(data, s, ideas, account_id) for s in items]
                views.sort(key=lambda s: (-s["gap"], s["name"]))
            else:
                views = [_series_view(data, s, ideas) for s in items]
                project_order = {p["id"]: i for i, p in enumerate(data["projects"])}
                views.sort(key=lambda s: (project_order.get(s["project_id"], 99), -s["gap"], s["name"]))
            return {
                "items": views,
                "match_count": len(views),
                "summary": summary_for_scope(data, current, ideas),
                "scope": {
                    "kind": current.kind,
                    "id": current.scope_id,
                    "project_id": current.project_id,
                    "label": current.label,
                },
            }
    except PlanningError as exc:
        _raise(exc)


@router.post("/series")
def api_series_create(req: SeriesIn):
    try:
        with _LOCK:
            data = read_planning()
            if req.idempotency_key:
                slot = _idem_take(data, req.idempotency_key)
                if slot:
                    return {**slot.get("result", {}), "replayed": True}
            validate_suggestion_token(data, req.suggestion_token, "series")
            series = create_series(
                data, req.project_id, req.name, req.positioning, req.audience,
                req.direction, req.visibility, req.scope_mode, req.account_ids,
                req.default_frequency, req.reserve_target,
            )
            result = _series_view(data, series, _read_ideas_safe())
            if req.idempotency_key:
                _idem_put(data, req.idempotency_key, {"result": result})
            _write(data)
            return result
    except PlanningError as exc:
        _raise(exc)


@router.get("/series/{sid}")
def api_series_detail(sid: str, scope: str = "all", scope_id: str | None = None):
    try:
        with _LOCK:
            data = read_planning()
            current = resolve_scope(data, scope, scope_id)
            series = _find_series(data, sid)
            if not series:
                raise PlanningError(404, "这个栏目不存在")
            if current.kind != "all" and series["project_id"] != current.project_id:
                raise PlanningError(404, "这个栏目不存在")
            if current.kind == "account" and not series_applies_to(data, series, current.scope_id or ""):
                raise PlanningError(404, "这个栏目不存在")
            ideas = _read_ideas_safe()
            view = _series_view(
                data, series, ideas,
                current.scope_id if current.kind == "account" else None,
            )
            attached = [it for it in ideas if it.get("series_id") == sid]
            view["ideas"] = attached
            view["all_account_overrides"] = [
                m for m in data["series_accounts"] if m["series_id"] == sid
            ]
            return view
    except PlanningError as exc:
        _raise(exc)


@router.patch("/series/{sid}")
def api_series_update(sid: str, req: SeriesPatch):
    try:
        with _LOCK:
            data = read_planning()
            patch = req.model_dump(exclude_unset=True)
            expected = patch.pop("expected_revision", None)
            if "account_ids" in patch and patch["account_ids"] is None:
                patch["account_ids"] = []
            series = update_series(data, sid, patch, expected)
            _write(data)
            return _series_view(data, series, _read_ideas_safe())
    except PlanningError as exc:
        _raise(exc)


@router.post("/series/{sid}/copy")
def api_series_copy(sid: str, req: CopyIn):
    try:
        with _LOCK:
            data = read_planning()
            source = _find_series(data, sid)
            if not source:
                raise PlanningError(404, "这个栏目不存在")
            # 复制只复制配置：不带题、不带成员覆盖（避免把旧范围的覆盖带过去）。
            series = create_series(
                data, source["project_id"], req.name,
                source["positioning"], source["audience"], source["direction"],
                source["visibility"], source["scope_mode"],
                series_member_ids(data, source) if source["scope_mode"] == "selected" else [],
                source["default_frequency"], source["reserve_target"],
            )
            _write(data)
            return _series_view(data, series, _read_ideas_safe())
    except PlanningError as exc:
        _raise(exc)


@router.post("/ideas/assign")
def api_ideas_assign(req: AssignIn):
    try:
        with _LOCK:
            data = read_planning()
            if req.idempotency_key:
                slot = _idem_take(data, req.idempotency_key)
                if slot:
                    return {**slot.get("result", {}), "replayed": True}
            lock = _IDEAS_LOCK if _IDEAS_LOCK is not None else _NullLock()
            with lock:
                result = assign_ideas(
                    data, req.idea_ids, req.project_id, req.series_id,
                    req.expected_revisions, _read_ideas_safe(),
                )
                updated = result.pop("ideas")
                if _IDEAS_WRITE is not None:
                    _IDEAS_WRITE(updated)
            if req.idempotency_key:
                _idem_put(data, req.idempotency_key, {"result": result})
            _write(data)
            return result
    except PlanningError as exc:
        _raise(exc)


@router.post("/suggestions")
def api_suggestions(req: SuggestIn):
    try:
        with _LOCK:
            data = read_planning()
            current = resolve_scope(data, req.scope, req.scope_id)
            result = suggest(
                data, req.kind, current, req.count, req.series_id,
                req.direction, req.materials,
            )
            result["token"] = issue_suggestion_token(
                data, req.kind, current, req.series_id)
            _write(data)
            return result
    except PlanningError as exc:
        _raise(exc)


class _NullLock:
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


# ---------------------------------------------------------------------------
# 选题归属的服务端校验（供 web.app 的选题接口复用）
# ---------------------------------------------------------------------------


def resolve_idea_target(
    data: dict,
    scope: Scope | None,
    project_id: str = "",
    series_id: str = "",
) -> tuple[str, str]:
    """把前端传来的项目/栏目收敛成可信归属。

    * 给了栏目就由栏目反查项目，忽略前端手填的项目；
    * 没给项目且没有范围（旧入口）→ 待整理（project_id 为空）；
    * 有范围时项目必须与范围一致，账号范围还要求其参与该栏目。
    """
    series_id = (series_id or "").strip()
    project_id = (project_id or "").strip()
    if series_id:
        series = _find_series(data, series_id)
        if not series:
            raise PlanningError(422, "选择的栏目不存在")
        if project_id and project_id != series["project_id"]:
            raise PlanningError(422, "栏目不属于所选项目")
        project_id = series["project_id"]
        if scope is not None and scope.kind == "account":
            if not series_applies_to(data, series, scope.scope_id or ""):
                raise PlanningError(422, "当前账号不参与这个栏目")
    if not project_id:
        if scope is None:
            return "", ""      # 旧入口 / 热点 / 拆解：归入待整理
        if scope.kind == "all":
            raise PlanningError(422, "请先选择目标项目")
        project_id = scope.project_id or ""
    project = _find_project(data, project_id)
    if not project:
        raise PlanningError(404, "所属项目不存在")
    if scope is not None and scope.kind != "all" and project_id != scope.project_id:
        raise PlanningError(422, "目标项目不在当前范围")
    return project_id, series_id


def find_visible_duplicate(
    data: dict,
    scope: Scope | None,
    ideas: list[dict],
    project_id: str,
    source_url: str,
) -> tuple[dict | None, bool]:
    """返回（可见的重复题, 是否存在不可见冲突）。

    同一项目里同来源只保留一条；账号范围看不到的重复项只报告通用冲突，
    不泄露其他账号的标题和 ID。
    """
    key = _canonical_url(source_url or "")
    if not key:
        return None, False
    for idea in ideas:
        if (idea.get("project_id") or "") != (project_id or ""):
            continue
        if _canonical_url(idea.get("source_url") or "") != key:
            continue
        if scope is None or scope.kind == "all":
            return idea, False
        visible = visible_idea_ids(data, scope, [idea])
        if visible is not None and idea["id"] in visible:
            return idea, False
        return None, True
    return None, False


def idempotency_get(key: str) -> dict | None:
    if not key:
        return None
    with _LOCK:
        return _idem_take(read_planning(), key)


SUGGESTION_TTL = 900


def issue_suggestion_token(data: dict, kind: str, scope: Scope, series_id: str | None) -> str:
    token = f"st_{uuid.uuid4().hex[:16]}"
    store = data.setdefault("suggestions", {})
    store[token] = {
        "kind": kind,
        "scope": scope.kind,
        "scope_id": scope.scope_id,
        "project_id": scope.project_id,
        "series_id": series_id or "",
        "at": _now(),
    }
    if len(store) > 200:
        for old in sorted(store, key=lambda k: store[k].get("at", 0))[: len(store) - 200]:
            store.pop(old, None)
    return token


def validate_suggestion_token(data: dict, token: str, kind: str) -> None:
    """确认写入时校验候选是否仍然有效：过期或伪造的令牌一律拒绝。"""
    if not token:
        return
    slot = data.get("suggestions", {}).get(token)
    if not isinstance(slot, dict) or slot.get("kind") != kind:
        raise PlanningError(409, "这条候选结果已失效，请重新生成")
    if _now() - int(slot.get("at") or 0) > SUGGESTION_TTL:
        raise PlanningError(410, "这条候选结果已过期，请重新生成")


def idempotency_put(key: str, payload: dict) -> None:
    if not key:
        return
    with _LOCK:
        data = read_planning()
        _idem_put(data, key, payload)
        _write(data)


def all_series_for_project(project_id: str) -> list[dict]:
    with _LOCK:
        return project_series(read_planning(), project_id)
