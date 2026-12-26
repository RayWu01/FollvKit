"""One-time local data migration from the old Easel identity to Rilooo.

This tool is intentionally self-contained: it is the only place outside tests that
may name the legacy metadata files, state directories and environment prefix.

Usage (from the project root, with the project interpreter):

    python scripts/migrate_to_rilooo.py --dry-run
    python scripts/migrate_to_rilooo.py --apply
    python scripts/migrate_to_rilooo.py --rollback <manifest.json>

Design rules:
- dry-run is the default; nothing changes without --apply.
- never overwrite an existing new file/directory: conflicts are reported.
- running the same migration twice is a no-op (idempotent).
- secrets are never written to the log (only key names).
- every applied operation is recorded in a manifest so it can be rolled back.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import stat
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
OUTPUT_DIRS = ("outputs", "output", "输出")
OLD_META = (".easel.json", ".easel-content.json")
NEW_META = (".rilooo.json", ".rilooo-content.json")
OLD_ENV_PREFIX = "EASEL_"
NEW_ENV_PREFIX = "RILOOO_"
OLD_STATE_DIRS = (".openclaw-easel", ".easel-browser-profiles", ".easel")
NEW_STATE_DIRS = (".openclaw-rilooo", ".rilooo-browser-profiles", ".rilooo")
MANIFEST_DIR = PROJECT_ROOT / "docs" / "rename"
DEFAULT_LOG = MANIFEST_DIR / "migration-log.json"


@dataclass
class Operation:
    kind: str
    detail: dict = field(default_factory=dict)
    status: str = "planned"  # planned | applied | skipped | conflict


def _record(ops: list[Operation], kind: str, **detail) -> Operation:
    op = Operation(kind=kind, detail=detail)
    ops.append(op)
    return op


def _is_within(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except (ValueError, OSError):
        return False


def discover_metadata_files() -> list[Path]:
    found: list[Path] = []
    for directory in OUTPUT_DIRS:
        base = PROJECT_ROOT / directory
        if not base.is_dir():
            continue
        for old_name in OLD_META:
            found.extend(sorted(base.rglob(old_name)))
    return found


def plan_env(ops: list[Operation]) -> tuple[list[str] | None, list[str]]:
    """Return (new_lines, conflicts) for .env, preserving comments and order."""
    env_path = PROJECT_ROOT / ".env"
    if not env_path.is_file():
        return None, []
    lines = env_path.read_text(encoding="utf-8-sig").splitlines()
    existing: dict[str, str] = {}
    for line in lines:
        key, sep, value = line.partition("=")
        if sep and not key.strip().startswith("#"):
            existing.setdefault(key.strip(), value.strip())
    out: list[str] = []
    conflicts: list[str] = []
    seen_new: set[str] = set()
    for line in lines:
        stripped = line.strip()
        key, sep, value = stripped.partition("=")
        if sep and not stripped.startswith("#") and key.strip().startswith(OLD_ENV_PREFIX):
            new_key = NEW_ENV_PREFIX + key.strip()[len(OLD_ENV_PREFIX):]
            if new_key in existing and new_key not in seen_new:
                if existing[new_key].strip().strip("\"'") != value.strip().strip("\"'"):
                    conflicts.append(f"{key.strip()} -> {new_key}: both present with different values")
                    out.append(line)
                else:
                    _record(ops, "env-dedupe", old_key=key.strip(), new_key=new_key)
                continue
            if new_key in seen_new:
                _record(ops, "env-dedupe", old_key=key.strip(), new_key=new_key)
                continue
            seen_new.add(new_key)
            _record(ops, "env-key", old_key=key.strip(), new_key=new_key)
            out.append(f"{new_key}={value}")
            continue
        if sep:
            seen_new.add(key.strip())
        out.append(line)
    return out, conflicts


def plan_metadata(ops: list[Operation]) -> list[Path]:
    conflicts: list[Path] = []
    for old_path in discover_metadata_files():
        new_path = old_path.with_name(NEW_META[OLD_META.index(old_path.name)])
        if new_path.exists():
            op = _record(ops, "meta-conflict", old=str(old_path.relative_to(PROJECT_ROOT)),
                         new=str(new_path.relative_to(PROJECT_ROOT)))
            if old_path.read_bytes() == new_path.read_bytes():
                op.status = "skipped"  # identical duplicate
            else:
                op.status = "conflict"
                conflicts.append(old_path)
            continue
        _record(ops, "meta-rename", old=str(old_path.relative_to(PROJECT_ROOT)),
                new=str(new_path.relative_to(PROJECT_ROOT)))
    return conflicts


def plan_state_dirs(ops: list[Operation], home: Path) -> None:
    mapping = dict(zip(OLD_STATE_DIRS, NEW_STATE_DIRS))
    for old_name, new_name in mapping.items():
        old_dir = home / old_name
        new_dir = home / new_name
        if not old_dir.exists():
            continue
        if new_dir.exists():
            op = _record(ops, "state-conflict", old=str(old_dir), new=str(new_dir))
            op.status = "conflict"
            continue
        _record(ops, "state-rename", old=str(old_dir), new=str(new_dir))


def plan_locks(ops: list[Operation]) -> None:
    scratch = PROJECT_ROOT / "outputs" / "_scratch"
    if not scratch.is_dir():
        return
    for old_path in sorted(scratch.rglob(".easel.lock")):
        new_path = old_path.with_name(".rilooo.lock")
        if new_path.exists():
            _record(ops, "lock-exists", old=str(old_path.relative_to(PROJECT_ROOT)))
            continue
        _record(ops, "lock-rename", old=str(old_path.relative_to(PROJECT_ROOT)),
                new=str(new_path.relative_to(PROJECT_ROOT)))


def apply_env(ops: list[Operation]) -> None:
    env_ops = [op for op in ops if op.kind in ("env-key", "env-dedupe")]
    if not env_ops:
        return
    env_path = PROJECT_ROOT / ".env"
    lines, conflicts = plan_env([])
    if conflicts or lines is None:
        for op in env_ops:
            op.status = "conflict"
        return
    mode = stat.S_IMODE(env_path.stat().st_mode)
    backup = MANIFEST_DIR / f"env-before-migration-{int(time.time())}.bak"
    MANIFEST_DIR.mkdir(parents=True, exist_ok=True)
    shutil.copy2(env_path, backup)
    os.chmod(backup, 0o600)
    temporary = env_path.with_suffix(".env.tmp")
    temporary.write_text("\n".join(lines) + "\n", encoding="utf-8")
    os.chmod(temporary, mode)
    temporary.replace(env_path)
    for op in env_ops:
        op.detail["backup"] = str(backup)
        op.status = "applied"


def apply_metadata(ops: list[Operation]) -> None:
    for op in ops:
        if op.kind != "meta-rename" or op.status != "planned":
            continue
        old_path = PROJECT_ROOT / op.detail["old"]
        new_path = PROJECT_ROOT / op.detail["new"]
        if new_path.exists():
            op.status = "conflict"
            continue
        old_path.rename(new_path)
        op.status = "applied"


def apply_locks(ops: list[Operation]) -> None:
    for op in ops:
        if op.kind != "lock-rename" or op.status != "planned":
            continue
        old_path = PROJECT_ROOT / op.detail["old"]
        new_path = PROJECT_ROOT / op.detail["new"]
        if new_path.exists():
            op.status = "conflict"
            continue
        old_path.rename(new_path)
        op.status = "applied"


def apply_state_dirs(ops: list[Operation]) -> None:
    for op in ops:
        if op.kind != "state-rename" or op.status != "planned":
            continue
        old_dir = Path(op.detail["old"])
        new_dir = Path(op.detail["new"])
        if new_dir.exists():
            op.status = "conflict"
            continue
        try:
            old_dir.rename(new_dir)
        except OSError as error:
            op.status = "failed"
            op.detail["error"] = type(error).__name__
            continue
        op.status = "applied"


def rollback(manifest_path: Path) -> int:
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    failures = 0
    for op in reversed(data.get("operations", [])):
        if op.get("status") != "applied":
            continue
        kind = op["kind"]
        detail = op["detail"]
        if kind in ("meta-rename", "lock-rename"):
            old_path = PROJECT_ROOT / detail["old"]
            new_path = PROJECT_ROOT / detail["new"]
            if new_path.exists() and not old_path.exists():
                new_path.rename(old_path)
        elif kind == "state-rename":
            old_dir = Path(detail["old"])
            new_dir = Path(detail["new"])
            if new_dir.exists() and not old_dir.exists():
                new_dir.rename(old_dir)
        elif kind == "env-key":
            backup = detail.get("backup")
            if backup and Path(backup).is_file():
                shutil.copy2(backup, PROJECT_ROOT / ".env")
                os.chmod(PROJECT_ROOT / ".env", 0o600)
        else:
            continue
    print(f"rollback finished from {manifest_path} (failures={failures})")
    return failures


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Migrate local Easel data to Rilooo")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="apply the planned operations")
    mode.add_argument("--dry-run", action="store_true", help="only report (default)")
    mode.add_argument("--rollback", type=Path, metavar="MANIFEST", help="reverse a previous apply")
    parser.add_argument("--home", type=Path, default=Path.home(), help="home directory holding state dirs")
    args = parser.parse_args(argv)

    if args.rollback:
        return rollback(args.rollback)

    ops: list[Operation] = []
    env_lines, env_conflicts = plan_env(ops)
    plan_metadata(ops)
    plan_state_dirs(ops, args.home)
    plan_locks(ops)

    conflicts = env_conflicts + [op.detail.get("old", "") for op in ops if op.status == "conflict"]
    applied = 0
    if args.apply:
        apply_env(ops)
        apply_metadata(ops)
        apply_locks(ops)
        apply_state_dirs(ops)
        applied = sum(1 for op in ops if op.status == "applied")
        failed = [op for op in ops if op.status in ("conflict", "failed")]
        MANIFEST_DIR.mkdir(parents=True, exist_ok=True)
        log = {
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "project_root": str(PROJECT_ROOT),
            "conflicts": conflicts,
            "failed": [asdict(op) for op in failed],
            "operations": [asdict(op) for op in ops],
        }
        DEFAULT_LOG.write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")
        manifest = MANIFEST_DIR / f"migration-manifest-{int(time.time())}.json"
        manifest.write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"applied {applied} operations; manifest: {manifest}")
    else:
        for op in ops:
            print(f"[{op.status}] {op.kind}: {op.detail}")
        print(f"planned {len(ops)} operations; dry-run only (use --apply)")
    if env_conflicts:
        print("ENV CONFLICTS (not changed):")
        for conflict in env_conflicts:
            print("  -", conflict)
    return 1 if conflicts else 0


if __name__ == "__main__":
    sys.exit(main())
