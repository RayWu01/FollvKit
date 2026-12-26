from pathlib import Path

from scripts.validate_document_paths import audit, validate_document


def write_file(root: Path, relative: str, content: str = "") -> Path:
    destination = root / relative
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(content, encoding="utf-8")
    return destination


def test_nested_references_are_document_relative_and_resources_are_skill_relative(tmp_path):
    write_file(tmp_path, "skills/builtin/example/SKILL.md")
    write_file(tmp_path, "skills/shared/guide.md")
    write_file(tmp_path, "skills/builtin/example/scripts/run.py")
    document = write_file(
        tmp_path, "skills/builtin/example/references/guide.md",
        "`../../../shared/guide.md` and `scripts/run.py`\n"
        "[shared](../../../shared/guide.md)\n`../../shared/guide.md`\n",
    )
    issues, checked = validate_document(document, tmp_path)
    assert checked == 4
    assert [(issue.line, issue.reference) for issue in issues] == [(3, "../../shared/guide.md")]


def test_root_paths_in_commands_and_prompts_are_checked(tmp_path):
    write_file(tmp_path, "skills/shared/scripts/run.py")
    document = write_file(
        tmp_path, "agents/workspace/SOUL.md",
        "```bash\npython skills/shared/scripts/run.py --help\n"
        "python skills/shared/scripts/missing.py\n```\n",
    )
    issues, checked = validate_document(document, tmp_path)
    assert checked == 2
    assert len(issues) == 1
    assert issues[0].line == 3


def test_links_ignore_fragments_urls_and_fenced_examples(tmp_path):
    write_file(tmp_path, "docs/guide.md")
    document = write_file(
        tmp_path, "README.md",
        "[guide](docs/guide.md#section) [external](https://example.com/guide)\n"
        "```markdown\n[example](not-a-real-file.md)\n```\n"
        "`![example](images/generated.jpg)` `![example](图片)`\n"
        "`skills/builtin/<skill>/scripts/run.py` `outputs/new/result.png`\n"
        "`skills/shared/scripts/models/sh.rnnn`\n",
    )
    assert validate_document(document, tmp_path) == ([], 1)


def test_sdk_resources_resolve_to_vendor_package_root(tmp_path):
    write_file(tmp_path, "skills/builtin/video/SKILL.md")
    write_file(tmp_path, "skills/builtin/video/vendor/sdk/references/fx.md")
    document = write_file(
        tmp_path, "skills/builtin/video/vendor/sdk/docs/guide.md", "`references/fx.md`",
    )
    assert validate_document(document, tmp_path) == ([], 1)


def test_old_repository_paths_are_rejected_but_native_openclaw_paths_are_valid(tmp_path):
    document = write_file(
        tmp_path, "agents/workspace/AGENTS.md",
        "`~/.openclaw/workspace-follvkit` `~/.openclaw-follvkit/workspace`\n"
        "`skills/openclaw/example/SKILL.md` `openclaw/workspace/AGENTS.md`\n",
    )
    issues, _ = validate_document(document, tmp_path)
    assert len([issue for issue in issues if issue.reason == "obsolete repository path"]) == 2
    assert all(issue.line == 2 for issue in issues)


def test_audit_includes_nested_skill_docs_shared_and_all_prompt_files(tmp_path):
    paths = [
        "README.md", "docs/nested/guide.md", "agents/workspace/AGENTS.md",
        "agents/workspace/SOUL.md", "skills/shared/README.md",
        "skills/builtin/example/references/nested/guide.md",
    ]
    for relative in paths:
        write_file(tmp_path, relative, "`skills/shared/missing.py`")
    write_file(tmp_path, "skills/builtin/example/node_modules/dependency/README.md")
    issues, checked, sources = audit(tmp_path)
    assert len(issues) == checked == sources == len(paths)


def test_optional_configuration_and_bare_resource_labels_are_not_missing_dependencies(tmp_path):
    document = write_file(
        tmp_path, "README.md",
        "`scripts/` `references/` `assets/`\n"
        "`skills/builtin/skill-wechat-publisher/wechat-publisher.yaml`\n"
        "`skills/shared/scripts/models`\n"
        "`skills/shared/missing/`\n",
    )
    issues, checked = validate_document(document, tmp_path)
    assert checked == 1
    assert issues[0].reference == "skills/shared/missing/"


def test_concrete_images_are_checked_but_fenced_placeholder_images_are_not(tmp_path):
    document = write_file(
        tmp_path, "README.md",
        "![preview](assets/missing.png)\n```markdown\n![example](图片)\n```\n",
    )
    issues, checked = validate_document(document, tmp_path)
    assert checked == 1
    assert issues[0].line == 1


def test_documented_command_scripts_resolve_relative_to_skill_root(tmp_path, monkeypatch):
    from scripts import validate_skill_commands

    monkeypatch.setattr(validate_skill_commands, "ROOT", tmp_path)
    write_file(tmp_path, "skills/builtin/example/SKILL.md")
    script = write_file(tmp_path, "skills/builtin/example/scripts/run.py")
    document = write_file(tmp_path, "skills/builtin/example/references/nested/commands.md")
    assert validate_skill_commands.resolve_script(document, "scripts/run.py") == script
    assert validate_skill_commands.resolve_script(
        document, "skills/builtin/example/scripts/run.py",
    ) == script
    assert validate_skill_commands.resolve_script(document, "$ROOT/scripts/run.py") is None


def test_windows_repository_paths_are_checked_on_any_host(tmp_path):
    write_file(tmp_path, "agents/workspace/AGENTS.md")
    document = write_file(
        tmp_path, "README.md",
        r"`agents\workspace\AGENTS.md` `skills\openclaw\example\SKILL.md`",
    )
    issues, checked = validate_document(document, tmp_path)
    assert checked == 2
    assert len([issue for issue in issues if issue.reason == "obsolete repository path"]) == 1


def test_command_validator_skips_external_paths_and_reports_in_repo_missing(tmp_path, monkeypatch, capsys):
    from scripts import validate_skill_commands

    monkeypatch.setattr(validate_skill_commands, "ROOT", tmp_path)
    monkeypatch.setattr(validate_skill_commands, "SKILLS", tmp_path / "skills" / "builtin")
    write_file(tmp_path, "skills/builtin/example/SKILL.md")
    script = write_file(
        tmp_path, "skills/builtin/example/scripts/run.py",
        "import argparse\np = argparse.ArgumentParser()\np.add_argument('--ok')\n",
    )
    missing_abs = tmp_path / "skills/builtin/example/scripts/missing_abs.py"
    doc = write_file(
        tmp_path, "skills/builtin/example/docs/guide.md",
        "```bash\n"
        "python3 /path/to/agent/skills/knowledge-base-management/scripts/mcp_server.py\n"
        "python3 ~/skills/external/tool.py\n"
        "python3 ../../../../../../outside/escape.py\n"
        f"python3 {script} --ok\n"
        f"python3 {missing_abs}\n"
        "python3 scripts/missing_rel.py\n"
        "```\n",
    )
    assert validate_skill_commands.resolve_script(doc, "/path/to/agent/mcp_server.py") is None
    assert validate_skill_commands.resolve_script(doc, "~/skills/external/tool.py") is None
    assert validate_skill_commands.resolve_script(doc, "../../../../../../outside/escape.py") is None
    assert validate_skill_commands.resolve_script(doc, str(script)) == script
    assert validate_skill_commands.resolve_script(doc, str(missing_abs)) == missing_abs
    assert validate_skill_commands._display_path(Path("/outside/repo/tool.py")) == "/outside/repo/tool.py"

    rc = validate_skill_commands.main()
    captured = capsys.readouterr()
    assert rc == 1
    assert "script does not exist: skills/builtin/example/scripts/missing_abs.py" in captured.out
    assert "script does not exist: skills/builtin/example/scripts/missing_rel.py" in captured.out
    assert "mcp_server.py" not in captured.out
    assert "external/tool.py" not in captured.out
    assert "escape.py" not in captured.out


def test_command_validator_resolves_ancestor_skill_tools_and_flags_unknown_options(tmp_path, monkeypatch, capsys):
    from scripts import validate_skill_commands

    monkeypatch.setattr(validate_skill_commands, "ROOT", tmp_path)
    monkeypatch.setattr(validate_skill_commands, "SKILLS", tmp_path / "skills" / "builtin")
    write_file(tmp_path, "skills/builtin/bundle/SKILL.md")
    tool = write_file(
        tmp_path, "skills/builtin/bundle/tools/chubby.py",
        "import argparse\np = argparse.ArgumentParser()\np.add_argument('--limit')\n",
    )
    mod_script = write_file(
        tmp_path, "skills/builtin/bundle/sub-module/scripts/work.py",
        "import argparse\np = argparse.ArgumentParser()\np.add_argument('--mode')\n",
    )
    mod_doc = write_file(
        tmp_path, "skills/builtin/bundle/sub-module/SKILL.md",
        "```bash\n"
        "python3 tools/chubby.py --limit 5\n"
        "python3 tools/chubby.py --bogus 1\n"
        "```\n",
    )
    nested_doc = write_file(
        tmp_path, "skills/builtin/bundle/docs/guide.md",
        "```bash\n"
        "python3 sub-module/scripts/work.py --mode fast\n"
        "```\n",
    )
    assert validate_skill_commands.resolve_script(mod_doc, "tools/chubby.py") == tool
    assert validate_skill_commands.resolve_script(nested_doc, "sub-module/scripts/work.py") == mod_script

    rc = validate_skill_commands.main()
    captured = capsys.readouterr()
    assert rc == 1
    assert "unknown options: --bogus" in captured.out
    assert "--limit" not in captured.out
    assert "--mode" not in captured.out


def test_command_validator_collects_sibling_helper_options_and_rejects_unknown(tmp_path, monkeypatch, capsys):
    from scripts import validate_skill_commands

    monkeypatch.setattr(validate_skill_commands, "ROOT", tmp_path)
    monkeypatch.setattr(validate_skill_commands, "SKILLS", tmp_path / "skills" / "builtin")
    write_file(tmp_path, "skills/builtin/bundle/SKILL.md")
    write_file(
        tmp_path, "skills/builtin/bundle/podcast/scripts/provider_config.py",
        "def add_provider_arguments(parser):\n"
        "    parser.add_argument('--provider')\n"
        "    parser.add_argument('--model')\n"
        "    parser.add_argument('--language')\n"
        "    parser.add_argument('--cloud-timeout')\n"
        "    parser.add_argument('--state-dir')\n",
    )
    transcribe = write_file(
        tmp_path, "skills/builtin/bundle/podcast/scripts/transcribe.py",
        "import argparse\n"
        "def main():\n"
        "    parser = argparse.ArgumentParser()\n"
        "    parser.add_argument('--title')\n"
        "    settings = _sibling('provider_config')\n"
        "    settings.add_provider_arguments(parser)\n",
    )
    write_file(
        tmp_path, "skills/builtin/bundle/podcast/SKILL.md",
        "```bash\n"
        "python3 scripts/transcribe.py audio.m4a --title ep1 --provider dashscope --model qwen3-asr-flash "
        "--language zh --cloud-timeout 600 --state-dir /tmp/state\n"
        "python3 scripts/transcribe.py audio.m4a --bogus\n"
        "```\n",
    )
    options, _ = validate_skill_commands.cli_schema(transcribe)
    assert {"--title", "--provider", "--model", "--language", "--cloud-timeout", "--state-dir"} <= options

    rc = validate_skill_commands.main()
    captured = capsys.readouterr()
    assert rc == 1
    assert "unknown options: --bogus" in captured.out
    assert "--provider" not in captured.out
    assert "--state-dir" not in captured.out


def test_document_paths_markdown_link_labels_and_symbol_suffixes(tmp_path):
    write_file(tmp_path, "skills/CATALOG.md")
    write_file(tmp_path, "skills/ARCHIVE.md")
    write_file(tmp_path, "skills/builtin/example/SKILL.md")
    write_file(tmp_path, "skills/builtin/example/scripts/lib/crawler_bridge.py")

    mapping = write_file(
        tmp_path, "docs/mapping.md",
        "See [skills/CATALOG.md](../skills/CATALOG.md) and [skills/ARCHIVE.md](../skills/ARCHIVE.md).\n",
    )
    mapping_issues, mapping_checked = validate_document(mapping, tmp_path)
    assert mapping_issues == []
    assert mapping_checked >= 2

    meta = write_file(
        tmp_path, "skills/builtin/example/FollvKit-META.md",
        "Disabled via `scripts/lib/crawler_bridge.py::_browser_disabled()`.\n"
        "Missing via `scripts/lib/missing.py::_missing_fn()`.\n",
    )
    issues, checked = validate_document(meta, tmp_path)
    assert checked == 2
    assert [(issue.line, issue.reference) for issue in issues] == [
        (2, "scripts/lib/missing.py::_missing_fn()"),
    ]


def test_document_paths_nested_skill_falls_back_to_ancestor_skill_root(tmp_path):
    write_file(tmp_path, "skills/builtin/bundle/SKILL.md")
    write_file(tmp_path, "skills/builtin/bundle/tools/vault_index.py")
    sub_skill = write_file(
        tmp_path, "skills/builtin/bundle/sub-module/SKILL.md",
        "Use `tools/vault_index.py` and `tools/missing_tool.py`.\n",
    )
    issues, checked = validate_document(sub_skill, tmp_path)
    assert checked == 2
    assert [(issue.line, issue.reference) for issue in issues] == [(1, "tools/missing_tool.py")]


def test_document_paths_historical_archive_allowlist_is_strictly_scoped(tmp_path):
    history_doc = write_file(
        tmp_path, "docs/history/sample-技能库优化报告.md",
        "Removed `scripts/sync.sh` and `tools/mediacrawler/` and `tools/tikhub/`.\n"
        "Real broken link: `skills/missing.md`.\n",
    )
    issues, checked = validate_document(history_doc, tmp_path)
    assert checked == 1
    assert [(issue.line, issue.reference) for issue in issues] == [(2, "skills/missing.md")]

    normal_doc = write_file(
        tmp_path, "docs/guide.md",
        "Normal doc citing `scripts/sync.sh` and `tools/mediacrawler/`.\n",
    )
    normal_issues, normal_checked = validate_document(normal_doc, tmp_path)
    assert normal_checked == 2
    assert {issue.reference for issue in normal_issues} == {"scripts/sync.sh", "tools/mediacrawler/"}
