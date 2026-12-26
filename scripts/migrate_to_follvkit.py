"""One-time local data migration from the old Rilooo identity to FollvKit.

This tool is intentionally self-contained: it is the main place outside tests and
historical records that may name the legacy metadata files, state directories and
environment prefix.

Usage (from the project root, with the project interpreter):

    python scripts/migrate_to_follvkit.py --dry-run
    python scripts/migrate_to_follvkit.py --apply
    python scripts/migrate_to_follvkit.py --rollback <manifest.json>

Testing against synthetic data (never touch real user data with --apply):

    python scripts/migrate_to_follvkit.py --root /tmp/sample --home /tmp/home --dry-run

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
OLD_META = (".rilooo.json", ".rilooo-content.json")
NEW_META = (".follvkit.json", ".follvkit-content.json")
OLD_ENV_PREFIX = "RILOOO_"
NEW_ENV_PREFIX = "FOLLVKIT_"
OLD_STATE_DIRS = (".openclaw-rilooo", ".rilooo-browser-profiles", ".rilooo")
NEW_STATE_DIRS = (".openclaw-follvkit", ".follvkit-browser-profiles", ".follvkit")
OLD_LOCK = ".rilooo.lock"
NEW_LOCK = ".follvkit.lock"


@dataclass
class Operation:
    kind: str
    detail: dict = field(default_factory=dict)
    status: str = "planned"  # planned | applied | skipped | conflict | failed


def _record(ops: list[Operation], kind: str, **detail) -> Operation:
    op = Operation(kind=kind, detail=detail)
    ops.append(op)
    return op


def _manifest_dir(root: Path, manifest_dir: Path | None) -> Path:
    return manifest_dir if manifest_dir is not None else root / "docs" / "rename"


def _unique_path(path: Path) -> Path:
    if not path.exists():
        return path
    stem, suffix = path.stem, path.suffix
    for index in range(1, 1000):
        candidate = path.with_name(f"{stem}-{index}{suffix}")
        if not candidate.exists():
            return candidate
    return path


def discover_metadata_files(root: Path) -> list[Path]:
    found: list[Path] = []
    for directory in OUTPUT_DIRS:
        base = root / directory
        if not base.is_dir():
            continue
        for old_name in OLD_META:
            found.extend(sorted(base.rglob(old_name)))
    return found


def discover_lock_files(root: Path) -> list[Path]:
    found: list[Path] = []
    for directory in OUTPUT_DIRS:
        base = root / directory
        if not base.is_dir():
            continue
        found.extend(sorted(base.rglob(OLD_LOCK)))
    return found


def _strip_quotes(value: str) -> str:
    return value.strip().strip("\"'")


def plan_env(ops: list[Operation], root: Path) -> tuple[list[str] | None, list[str]]:
    """Return (new_lines, conflicts) for .env, preserving comments and order."""
    env_path = root / ".env"
    if not env_path.is_file():
        return None, []
    text = env_path.read_text(encoding="utf-8-sig")
    lines = text.splitlines()
    existing: dict[str, str] = {}
    for line in lines:
        stripped = line.strip()
        key, sep, value = stripped.partition("=")
        if sep and not stripped.startswith("#"):
            existing.setdefault(key.strip(), value)
    out: list[str] = []
    conflicts: list[str] = []
    seen_new: set[str] = set()
    produced: dict[str, str] = {}
    for line in lines:
        stripped = line.strip()
        key, sep, value = line.partition("=")
        clean_key = key.strip()
        if sep and not stripped.startswith("#") and clean_key.startswith(OLD_ENV_PREFIX):
            new_key = NEW_ENV_PREFIX + clean_key[len(OLD_ENV_PREFIX):]
            new_value = value
            if new_key in existing:
                if _strip_quotes(existing[new_key]) != _strip_quotes(new_value):
                    conflicts.append(
                        f"{clean_key} -> {new_key}: both present with different values"
                    )
                    _record(ops, "env-conflict", old_key=clean_key, new_key=new_key)
                    out.append(line)
                    continue
                _record(ops, "env-dedupe", old_key=clean_key, new_key=new_key)
                continue
            if new_key in seen_new:
                if _strip_quotes(produced.get(new_key, "")) != _strip_quotes(new_value):
                    conflicts.append(
                        f"{clean_key} -> {new_key}: duplicate legacy key with different values"
                    )
                    _record(ops, "env-conflict", old_key=clean_key, new_key=new_key)
                    out.append(line)
                    continue
                _record(ops, "env-dedupe", old_key=clean_key, new_key=new_key)
                continue
            seen_new.add(new_key)
            produced[new_key] = new_value
            _record(ops, "env-key", old_key=clean_key, new_key=new_key)
            out.append(f"{new_key}={value}")
            continue
        if sep and not stripped.startswith("#"):
            seen_new.add(clean_key)
            if clean_key in produced:
                produced.setdefault(clean_key, value)
        out.append(line)
    return out, conflicts


def plan_metadata(ops: list[Operation], root: Path) -> list[Path]:
    conflicts: list[Path] = []
    for old_path in discover_metadata_files(root):
        new_path = old_path.with_name(NEW_META[OLD_META.index(old_path.name)])
        if new_path.exists():
            op = _record(
                ops,
                "meta-conflict",
                old=str(old_path.relative_to(root)),
                new=str(new_path.relative_to(root)),
            )
            if old_path.read_bytes() == new_path.read_bytes():
                op.status = "skipped"  # identical duplicate
            else:
                op.status = "conflict"
                conflicts.append(old_path)
            continue
        _record(
            ops,
            "meta-rename",
            old=str(old_path.relative_to(root)),
            new=str(new_path.relative_to(root)),
        )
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


def plan_locks(ops: list[Operation], root: Path) -> None:
    for old_path in discover_lock_files(root):
        new_path = old_path.with_name(NEW_LOCK)
        if new_path.exists():
            op = _record(
                ops,
                "lock-exists",
                old=str(old_path.relative_to(root)),
                new=str(new_path.relative_to(root)),
            )
            op.status = "skipped"
            continue
        _record(
            ops,
            "lock-rename",
            old=str(old_path.relative_to(root)),
            new=str(new_path.relative_to(root)),
        )


def apply_env(
    ops: list[Operation], root: Path, manifest_dir: Path, env_conflicts: list[str] | None = None,
) -> None:
    env_ops = [op for op in ops if op.kind in ("env-key", "env-dedupe") and op.status == "planned"]
    if not env_ops:
        return
    if env_conflicts:
        for op in env_ops:
            op.status = "conflict"
        return
    env_path = root / ".env"
    lines, conflicts = plan_env([], root)
    if conflicts or lines is None:
        for op in env_ops:
            op.status = "conflict"
        return
    raw = env_path.read_bytes()
    had_bom = raw.startswith(b"\xef\xbb\xbf")
    mode = stat.S_IMODE(env_path.stat().st_mode)
    manifest_dir.mkdir(parents=True, exist_ok=True)
    backup = _unique_path(manifest_dir / f"env-before-migration-{int(time.time())}.bak")
    shutil.copy2(env_path, backup)
    os.chmod(backup, 0o600)
    temporary = env_path.with_name(env_path.name + ".tmp")
    payload = ("\ufeff" if had_bom else "") + "\n".join(lines) + "\n"
    temporary.write_text(payload, encoding="utf-8")
    os.chmod(temporary, mode)
    temporary.replace(env_path)
    for op in env_ops:
        op.detail["backup"] = str(backup)
        op.status = "applied"


def apply_metadata(ops: list[Operation], root: Path) -> None:
    for op in ops:
        if op.kind != "meta-rename" or op.status != "planned":
            continue
        old_path = root / op.detail["old"]
        new_path = root / op.detail["new"]
        if new_path.exists():
            op.status = "conflict"
            continue
        old_path.rename(new_path)
        op.status = "applied"


def apply_locks(ops: list[Operation], root: Path) -> None:
    for op in ops:
        if op.kind != "lock-rename" or op.status != "planned":
            continue
        old_path = root / op.detail["old"]
        new_path = root / op.detail["new"]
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


def rollback(manifest_path: Path, root: Path | None = None) -> int:
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    if root is None:
        root = PROJECT_ROOT
    failures = 0
    restored_backups: set[str] = set()
    for op in reversed(data.get("operations", [])):
        if op.get("status") != "applied":
            continue
        kind = op["kind"]
        detail = op["detail"]
        if kind in ("meta-rename", "lock-rename"):
            old_path = root / detail["old"]
            new_path = root / detail["new"]
            if new_path.exists() and not old_path.exists():
                new_path.rename(old_path)
        elif kind == "state-rename":
            old_dir = Path(detail["old"])
            new_dir = Path(detail["new"])
            if new_dir.exists() and not old_dir.exists():
                new_dir.rename(old_dir)
        elif kind in ("env-key", "env-dedupe"):
            backup = detail.get("backup")
            if backup and backup not in restored_backups and Path(backup).is_file():
                shutil.copy2(backup, root / ".env")
                os.chmod(root / ".env", 0o600)
                restored_backups.add(backup)
        else:
            continue
    print(f"rollback finished from {manifest_path} (failures={failures})")
    return failures


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Migrate local Rilooo data to FollvKit")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="apply the planned operations")
    mode.add_argument("--dry-run", action="store_true", help="only report (default)")
    mode.add_argument("--rollback", type=Path, metavar="MANIFEST", help="reverse a previous apply")
    parser.add_argument("--root", type=Path, default=PROJECT_ROOT, help="project root to migrate")
    parser.add_argument("--home", type=Path, default=Path.home(), help="home directory holding state dirs")
    parser.add_argument("--manifest-dir", type=Path, default=None, help="directory for manifests/backups")
    args = parser.parse_args(argv)

    root = args.root.resolve()
    manifest_dir = _manifest_dir(root, args.manifest_dir)
    if args.rollback:
        return rollback(args.rollback, root)

    ops: list[Operation] = []
    env_lines, env_conflicts = plan_env(ops, root)
    plan_metadata(ops, root)
    plan_state_dirs(ops, args.home)
    plan_locks(ops, root)

    conflicts = env_conflicts + [
        op.detail.get("old", "") for op in ops if op.status in ("conflict", "failed")
    ]
    applied = 0
    if args.apply:
        apply_env(ops, root, manifest_dir, env_conflicts)
        apply_metadata(ops, root)
        apply_locks(ops, root)
        apply_state_dirs(ops)
        applied = sum(1 for op in ops if op.status == "applied")
        failed = [op for op in ops if op.status in ("conflict", "failed")]
        final_conflicts = env_conflicts + [
            op.detail.get("old", "") for op in ops if op.status in ("conflict", "failed")
        ]
        conflicts = final_conflicts
        manifest_dir.mkdir(parents=True, exist_ok=True)
        log = {
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "project_root": str(root),
            "conflicts": conflicts,
            "failed": [asdict(op) for op in failed],
            "operations": [asdict(op) for op in ops],
        }
        payload = json.dumps(log, ensure_ascii=False, indent=2)
        (manifest_dir / "migration-log.json").write_text(payload, encoding="utf-8")
        manifest = _unique_path(manifest_dir / f"migration-manifest-{int(time.time())}.json")
        manifest.write_text(payload, encoding="utf-8")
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
