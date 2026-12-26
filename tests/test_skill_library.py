"""The curated library manifest and its effect on the visible skill set."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from follvkit import skill_library
from follvkit import skills_sync as ss

ROOT = Path(__file__).resolve().parents[1]


def test_real_manifest_is_consistent():
    assert skill_library.validate(ROOT) == []
    active = skill_library.enabled_skill_names(ROOT)
    disabled = skill_library.disabled_names(ROOT)
    assert len(active) == 12
    assert len(disabled) == 0
    assert set(active) == {
        "skill-viral-breakdown",
        "skill-competitor-analysis",
        "last30days-cn",
        "skill-topic-evaluator",
        "skill-hook-generator",
        "xhs-note-creator",
        "social-content",
        "text-polisher",
        "card-xiaohongshu",
        "poster-hero",
        "skill-compliance-review",
        "skill-xhs-publisher",
    }
    assert not set(active) & set(disabled)
    payload = skill_library.manifest(ROOT)
    assert payload["active_count"] == len(active)
    assert payload["disabled_count"] == len(disabled)
    for name, item in payload["disabled"].items():
        assert (ROOT / "skills" / "builtin" / name / "SKILL.md").is_file(), name
        replacement = (item or {}).get("replacement")
        if replacement:
            assert replacement in active, f"{name} -> {replacement}"


def test_missing_manifest_fails_open(tmp_path):
    assert skill_library.disabled_names(tmp_path) == frozenset()
    (tmp_path / "skills" / "builtin" / "demo").mkdir(parents=True)
    (tmp_path / "skills" / "builtin" / "demo" / "SKILL.md").write_text("---\nname: demo\n---\n")
    assert skill_library.enabled_skill_names(tmp_path) == ["demo"]


def test_broken_manifest_fails_open(tmp_path):
    (tmp_path / "skills").mkdir()
    (tmp_path / "skills" / "library.json").write_text("{not json", encoding="utf-8")
    assert skill_library.disabled_names(tmp_path) == frozenset()


def test_enabled_dirs_exclude_disabled(tmp_path):
    for name in ("keep", "drop"):
        d = tmp_path / "skills" / "builtin" / name
        d.mkdir(parents=True)
        (d / "SKILL.md").write_text("---\nname: x\n---\n", encoding="utf-8")
    (tmp_path / "skills" / "library.json").write_text(
        json.dumps({"disabled": {"drop": {"reason": "test", "replacement": "keep"}}}), encoding="utf-8")
    assert [d.name for d in skill_library.enabled_skill_dirs(tmp_path)] == ["keep"]


@pytest.fixture
def repo_workspace(tmp_path, monkeypatch):
    repo = tmp_path / "repo"
    ws = tmp_path / "ws"
    for name in ("keep", "drop"):
        (repo / "skills" / "builtin" / name).mkdir(parents=True)
        (repo / "skills" / "builtin" / name / "SKILL.md").write_text(f"# {name}", encoding="utf-8")
        (ws / "skills" / name).mkdir(parents=True)
        (ws / "skills" / name / "SKILL.md").write_text(f"# {name}", encoding="utf-8")
    (repo / "skills" / "shared").mkdir(parents=True)
    (repo / "skills" / "shared" / "README.md").write_text("shared", encoding="utf-8")
    (ws / "shared").mkdir()
    (ws / "shared" / "README.md").write_text("shared", encoding="utf-8")
    (repo / "skills" / "library.json").write_text(
        json.dumps({"disabled": {"drop": {"reason": "test"}}}), encoding="utf-8")
    monkeypatch.setattr(ss, "PROJECT_ROOT", repo)
    monkeypatch.setattr(ss, "agent_workspace", lambda: ws)
    return repo, ws


def test_sync_skips_disabled_and_archives_workspace_copy(repo_workspace):
    repo, ws = repo_workspace
    # Force a content difference so the active skill is copied.
    (repo / "skills" / "builtin" / "keep" / "SKILL.md").write_text("# keep v2", encoding="utf-8")
    assert ss.synchronize_skills() >= 1
    assert (ws / "skills" / "keep" / "SKILL.md").read_text(encoding="utf-8") == "# keep v2"
    assert not (ws / "skills" / "drop").exists()
    assert (ws / "skills-disabled" / "drop" / "SKILL.md").read_text(encoding="utf-8") == "# drop"
    ok, detail = ss.skills_sync_state()
    assert ok, detail


def test_sync_state_reports_residual_disabled_copy(repo_workspace):
    repo, ws = repo_workspace
    ok, detail = ss.skills_sync_state()
    assert not ok and "停用技能 drop" in detail
