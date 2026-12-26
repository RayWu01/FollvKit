"""Tests for the one-time Rilooo -> FollvKit local data migration tool.

All tests run against synthetic temporary directories; they never touch real
user data, the real .env, or the real home directory.
"""
from __future__ import annotations

import json
import os
import stat
from pathlib import Path

import pytest

from scripts import migrate_to_follvkit as migration


def make_project(tmp_path: Path) -> tuple[Path, Path]:
    root = tmp_path / "project"
    home = tmp_path / "home"
    (root / "outputs" / "topic-a").mkdir(parents=True)
    (root / "outputs" / "topic-a" / ".rilooo.json").write_text(
        json.dumps({"title": "A"}), encoding="utf-8"
    )
    (root / "outputs" / "topic-a" / ".rilooo-content.json").write_text(
        json.dumps({"body": "B"}), encoding="utf-8"
    )
    (root / "output" / "topic-b").mkdir(parents=True)
    (root / "output" / "topic-b" / ".rilooo.json").write_text(
        json.dumps({"title": "B"}), encoding="utf-8"
    )
    (root / "outputs" / "_scratch").mkdir(parents=True)
    (root / "outputs" / "_scratch" / ".rilooo.lock").write_text("lock", encoding="utf-8")
    (root / ".env").write_text(
        "# comment\nRILOOO_PUBLISH_MODE=manual\nRILOOO_LLM_API_KEY=sk-secret-value\nOTHER=keep\n",
        encoding="utf-8",
    )
    os.chmod(root / ".env", 0o600)
    (home / ".openclaw-rilooo").mkdir(parents=True)
    (home / ".openclaw-rilooo" / "openclaw.json").write_text("{}", encoding="utf-8")
    (home / ".rilooo-browser-profiles").mkdir(parents=True)
    (home / ".rilooo").mkdir(parents=True)
    return root, home


def run(root: Path, home: Path, *args: str) -> int:
    return migration.main(["--root", str(root), "--home", str(home), *args])


def test_dry_run_is_default_and_changes_nothing(tmp_path, capsys):
    root, home = make_project(tmp_path)
    before = sorted(str(p.relative_to(tmp_path)) for p in tmp_path.rglob("*"))
    rc = run(root, home)
    assert rc == 0
    assert "dry-run only" in capsys.readouterr().out
    after = sorted(str(p.relative_to(tmp_path)) for p in tmp_path.rglob("*"))
    assert before == after
    assert (root / "outputs" / "topic-a" / ".rilooo.json").is_file()
    assert "RILOOO_PUBLISH_MODE=manual" in (root / ".env").read_text(encoding="utf-8")
    assert (home / ".openclaw-rilooo").is_dir()


def test_apply_migrates_metadata_env_locks_and_state_dirs(tmp_path, capsys):
    root, home = make_project(tmp_path)
    rc = run(root, home, "--apply")
    assert rc == 0
    out = capsys.readouterr().out
    assert "applied" in out
    assert "sk-secret-value" not in out
    assert (root / "outputs" / "topic-a" / ".follvkit.json").is_file()
    assert (root / "outputs" / "topic-a" / ".follvkit-content.json").is_file()
    assert (root / "output" / "topic-b" / ".follvkit.json").is_file()
    assert not (root / "outputs" / "topic-a" / ".rilooo.json").exists()
    assert (root / "outputs" / "_scratch" / ".follvkit.lock").is_file()
    env_text = (root / ".env").read_text(encoding="utf-8")
    assert "FOLLVKIT_PUBLISH_MODE=manual" in env_text
    assert "FOLLVKIT_LLM_API_KEY=sk-secret-value" in env_text
    assert "RILOOO_" not in env_text
    assert "OTHER=keep" in env_text
    assert stat.S_IMODE((root / ".env").stat().st_mode) == 0o600
    assert (home / ".openclaw-follvkit" / "openclaw.json").is_file()
    assert (home / ".follvkit-browser-profiles").is_dir()
    assert (home / ".follvkit").is_dir()
    assert not (home / ".openclaw-rilooo").exists()
    manifest = root / "docs" / "rename" / "migration-log.json"
    assert manifest.is_file()
    log_text = manifest.read_text(encoding="utf-8")
    assert "sk-secret-value" not in log_text
    assert "RILOOO_LLM_API_KEY" in log_text
    backups = list((root / "docs" / "rename").glob("env-before-migration-*.bak"))
    assert len(backups) == 1
    assert stat.S_IMODE(backups[0].stat().st_mode) == 0o600


def test_apply_is_idempotent(tmp_path, capsys):
    root, home = make_project(tmp_path)
    assert run(root, home, "--apply") == 0
    capsys.readouterr()
    assert run(root, home, "--apply") == 0
    out = capsys.readouterr().out
    assert "applied 0 operations" in out
    assert (root / "outputs" / "topic-a" / ".follvkit.json").is_file()
    env_text = (root / ".env").read_text(encoding="utf-8")
    assert env_text.count("FOLLVKIT_PUBLISH_MODE=") == 1


def test_conflicts_are_reported_and_never_overwritten(tmp_path, capsys):
    root, home = make_project(tmp_path)
    new_meta = root / "outputs" / "topic-a" / ".follvkit.json"
    new_meta.write_text(json.dumps({"title": "NEW"}), encoding="utf-8")
    (root / ".env").write_text(
        "RILOOO_PUBLISH_MODE=manual\nFOLLVKIT_PUBLISH_MODE=automated\n", encoding="utf-8"
    )
    (home / ".openclaw-follvkit").mkdir(parents=True)
    rc = run(root, home, "--apply")
    assert rc == 1
    out = capsys.readouterr().out
    assert "ENV CONFLICTS" in out
    assert new_meta.read_text(encoding="utf-8") == json.dumps({"title": "NEW"})
    assert (root / "outputs" / "topic-a" / ".rilooo.json").is_file()
    env_text = (root / ".env").read_text(encoding="utf-8")
    assert "RILOOO_PUBLISH_MODE=manual" in env_text
    assert "FOLLVKIT_PUBLISH_MODE=automated" in env_text
    assert (home / ".openclaw-rilooo").is_dir()
    assert (home / ".openclaw-follvkit").is_dir()
    log = json.loads((root / "docs" / "rename" / "migration-log.json").read_text(encoding="utf-8"))
    assert log["conflicts"]
    assert log["failed"]


def test_identical_duplicate_metadata_is_skipped_not_conflicted(tmp_path, capsys):
    root, home = make_project(tmp_path)
    old = root / "outputs" / "topic-a" / ".rilooo.json"
    new = root / "outputs" / "topic-a" / ".follvkit.json"
    new.write_bytes(old.read_bytes())
    rc = run(root, home, "--apply")
    assert rc == 0
    assert old.is_file()
    assert new.is_file()


def test_env_dedupe_when_old_and_new_values_match(tmp_path, capsys):
    root, home = make_project(tmp_path)
    (root / ".env").write_text(
        "RILOOO_PUBLISH_MODE=manual\nFOLLVKIT_PUBLISH_MODE=manual\n", encoding="utf-8"
    )
    rc = run(root, home, "--apply")
    assert rc == 0
    env_text = (root / ".env").read_text(encoding="utf-8")
    assert "RILOOO_PUBLISH_MODE" not in env_text
    assert env_text.count("FOLLVKIT_PUBLISH_MODE=manual") == 1


def test_rollback_restores_files_env_and_state_dirs(tmp_path, capsys):
    root, home = make_project(tmp_path)
    original_env = (root / ".env").read_text(encoding="utf-8")
    assert run(root, home, "--apply") == 0
    manifests = sorted((root / "docs" / "rename").glob("migration-manifest-*.json"))
    assert len(manifests) == 1
    assert migration.main(["--root", str(root), "--home", str(home), "--rollback", str(manifests[0])]) == 0
    assert (root / "outputs" / "topic-a" / ".rilooo.json").is_file()
    assert (root / "outputs" / "topic-a" / ".rilooo-content.json").is_file()
    assert not (root / "outputs" / "topic-a" / ".follvkit.json").exists()
    assert (root / "outputs" / "_scratch" / ".rilooo.lock").is_file()
    assert (root / ".env").read_text(encoding="utf-8") == original_env
    assert stat.S_IMODE((root / ".env").stat().st_mode) == 0o600
    assert (home / ".openclaw-rilooo").is_dir()
    assert (home / ".rilooo-browser-profiles").is_dir()
    assert (home / ".rilooo").is_dir()
    assert not (home / ".openclaw-follvkit").exists()


def test_dry_run_does_not_touch_real_outputs_when_pointed_at_temp(tmp_path, capsys):
    root, home = make_project(tmp_path)
    rc = run(root, home, "--dry-run")
    assert rc == 0
    out = capsys.readouterr().out
    assert "meta-rename" in out
    assert "env-key" in out
    assert "state-rename" in out
    assert "lock-rename" in out
    assert not (root / "docs" / "rename").exists()
