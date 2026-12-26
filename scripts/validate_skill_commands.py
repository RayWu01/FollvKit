#!/usr/bin/env python3
"""Check that Python commands documented by Skills match real CLI help."""

from __future__ import annotations

import re
import shlex
import ast
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "skills" / "builtin"
FENCE_RE = re.compile(r"```(?:bash|sh|shell)\s*\n(.*?)```", re.S)
OPTION_RE = re.compile(r"(?<!\S)(--[a-zA-Z][a-zA-Z0-9-]*|-[a-zA-Z])")


def commands(path: Path):
    text = path.read_text(encoding="utf-8")
    for block in FENCE_RE.findall(text):
        logical = re.sub(r"\\\s*\n\s*", " ", block)
        for raw in logical.splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            try:
                tokens = shlex.split(line, comments=True)
            except ValueError:
                continue
            for index, token in enumerate(tokens[:-1]):
                if token in {"python", "python3"} and tokens[index + 1].endswith(".py"):
                    yield line, tokens[index + 1 :]
                    break


def _is_within_root(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _display_path(path: Path) -> str:
    try:
        return str(path.resolve().relative_to(ROOT.resolve()))
    except ValueError:
        return str(path)


def resolve_script(doc: Path, token: str) -> Path | None:
    if any(char in token for char in "$<>{}*"):
        return None
    root_resolved = ROOT.resolve()
    candidate = Path(token)
    if token.startswith("~") or candidate.is_absolute():
        resolved = candidate.expanduser().resolve()
        try:
            rel = resolved.relative_to(root_resolved)
        except ValueError:
            return None
        return ROOT / rel

    if token.startswith(("skills/", "agents/")):
        target = ROOT / candidate
        return target if _is_within_root(target, ROOT) else None

    primary = doc.parent / candidate
    if not _is_within_root(primary, ROOT):
        return None

    candidates: list[Path] = [primary]
    skill_ancestors: list[Path] = []
    for parent in doc.parents:
        if parent == ROOT or not _is_within_root(parent, ROOT):
            break
        if (parent / "SKILL.md").is_file():
            skill_ancestors.append(parent)
            ancestor_candidate = parent / candidate
            if ancestor_candidate not in candidates:
                candidates.append(ancestor_candidate)
    if token.startswith("scripts/"):
        root_candidate = ROOT / candidate
        if root_candidate not in candidates:
            candidates.append(root_candidate)

    for item in candidates:
        if _is_within_root(item, ROOT) and item.is_file():
            return item

    if token.startswith("scripts/"):
        return (skill_ancestors[0] if skill_ancestors else ROOT) / candidate
    return primary


def _collect_schema(
    script: Path, visited: set[Path], options: set[str], subcommands: set[str],
) -> None:
    resolved = script.resolve()
    if resolved in visited:
        return
    visited.add(resolved)
    try:
        tree = ast.parse(script.read_text(encoding="utf-8"))
    except (OSError, SyntaxError):
        return
    sibling_names: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        if isinstance(node.func, ast.Name) and node.func.id == "_sibling" and node.args:
            arg = node.args[0]
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                sibling_names.append(arg.value)
            continue
        if not isinstance(node.func, ast.Attribute):
            continue
        if node.func.attr == "add_argument":
            for arg in node.args:
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str) \
                        and arg.value.startswith("-"):
                    options.add(arg.value)
        elif node.func.attr == "add_parser" and node.args:
            arg = node.args[0]
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                subcommands.add(arg.value)
    script_dir = resolved.parent
    for name in sibling_names:
        if "/" in name or "\\" in name or ".." in name:
            continue
        sibling = script.with_name(f"{name}.py")
        if sibling.is_file() and sibling.resolve().parent == script_dir:
            _collect_schema(sibling, visited, options, subcommands)


def cli_schema(script: Path) -> tuple[set[str], set[str]]:
    """Collect argparse options and subcommand names without importing the script."""
    options: set[str] = set()
    subcommands: set[str] = set()
    _collect_schema(script, set(), options, subcommands)
    return options, subcommands


def main() -> int:
    failures = []
    checked = 0
    docs = sorted(SKILLS.rglob("*.md")) + sorted((ROOT / "agents").rglob("*.md")) \
        + sorted((ROOT / "skills" / "shared").rglob("*.md")) \
        + sorted(ROOT.glob("*.md")) + sorted((ROOT / "docs").rglob("*.md"))
    cache: dict[Path, tuple[set[str], set[str]]] = {}
    for doc in docs:
        for line, invocation in commands(doc):
            script = resolve_script(doc, invocation[0])
            if script is None:
                continue
            if not script.is_file():
                failures.append((doc, line, f"script does not exist: {_display_path(script)}"))
                continue
            args = invocation[1:]
            if script not in cache:
                cache[script] = cli_schema(script)
            supported, subcommands = cache[script]
            checked += 1
            checked_line = line.split(" -- ", 1)[0]
            used = set(OPTION_RE.findall(checked_line)) - {"--help"}
            unknown = sorted(used - supported) if supported else []
            if unknown:
                failures.append((doc, line, "unknown options: " + ", ".join(unknown)))

    for doc, line, error in failures:
        print(f"{_display_path(doc)}: {error}\n  {line}")
    if failures:
        print(f"FAIL: {len(failures)} documented command errors ({checked} checked)", file=sys.stderr)
        return 1
    print(f"OK: {checked} documented Python commands match their argparse schemas")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
