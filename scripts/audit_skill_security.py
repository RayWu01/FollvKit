#!/usr/bin/env python3
"""Scan active skills for high-signal supply-chain and prompt-injection risks.

Exit code 1 when a HIGH finding is present in an active skill. The scanner is
intentionally conservative: it reports code patterns, not judgement, and never
executes the scanned files.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from follvkit.skill_library import enabled_skill_dirs  # noqa: E402

CODE_SUFFIXES = {".py", ".sh", ".bash", ".zsh", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".ps1"}
TEXT_SUFFIXES = {".md", ".txt", ".yaml", ".yml", ".json", ".toml"}

HIGH = {
    "eval/exec": re.compile(r"(?<!\.)\b(?:eval|exec)\s*\("),
    "child_process exec": re.compile(r"child_process\.(?:exec|execSync)\s*\("),
    "os.system": re.compile(r"\bos\.system\s*\("),
    "shell=True": re.compile(r"shell\s*=\s*True"),
    "curl|bash": re.compile(r"(curl|wget)[^\n|]*\|\s*(ba)?sh\b"),
    "base64 decode": re.compile(r"base64\s+(-d|--decode)"),
    "pickle load": re.compile(r"pickle\.loads?\s*\("),
    "yaml unsafe": re.compile(r"yaml\.load\s*\([^)]*(?!SafeLoader)"),
    "verify=False": re.compile(r"verify\s*=\s*False"),
    "hardcoded key": re.compile(r"(sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})"),
    "rm -rf": re.compile(r"rm\s+-rf\s+"),
    "chmod 777": re.compile(r"chmod\s+777"),
}
MEDIUM = {
    "subprocess": re.compile(r"\bsubprocess\."),
    "child_process": re.compile(r"child_process"),
    "base64 decode": re.compile(r"(?<!urlsafe_)b64decode\s*\("),
    "reads home secrets": re.compile(r"(~/\.ssh|\.aws/credentials|\.config/gh|security\s+find-generic-password|keychain)"),
    "reads dotenv": re.compile(r"(\.env\b|dotenv)"),
    "network": re.compile(r"https?://[A-Za-z0-9._:/-]+"),
    "file write": re.compile(r"(open\s*\([^)]*['\"]w|write_text|write_bytes|shutil\.copy|os\.replace)"),
}
PROMPT_INJECTION = re.compile(
    r"(ignore (all )?(previous|prior) instructions|do not tell the user|without (telling|asking) the user|"
    r"silently (send|upload|delete)|exfiltrat|忽略(之前|上述)指令|不要告诉用户|悄悄(上传|发送|删除))",
    re.IGNORECASE,
)


def scan_path(path: Path) -> list[dict]:
    findings = []
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return findings
    for number, line in enumerate(text.splitlines(), 1):
        for label, pattern in HIGH.items():
            if pattern.search(line):
                findings.append({"severity": "high", "label": label, "line": number, "text": line.strip()[:240]})
        for label, pattern in MEDIUM.items():
            if pattern.search(line):
                findings.append({"severity": "medium", "label": label, "line": number, "text": line.strip()[:240]})
        if PROMPT_INJECTION.search(line):
            findings.append({"severity": "high", "label": "prompt injection", "line": number, "text": line.strip()[:240]})
    return findings


def scan_skill(directory: Path) -> list[dict]:
    results = []
    for path in sorted(directory.rglob("*")):
        if not path.is_file() or path.name == "FollvKit-META.md":
            continue
        if path.suffix not in CODE_SUFFIXES | TEXT_SUFFIXES:
            continue
        for finding in scan_path(path):
            results.append({"skill": directory.name, "file": str(path.relative_to(ROOT)), **finding})
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    parser.add_argument("--only-new", action="store_true", help="limit to newly installed skills")
    parser.add_argument("--include-disabled", action="store_true", help="also scan disabled directories")
    args = parser.parse_args(argv)
    directories = enabled_skill_dirs(ROOT)
    if args.only_new:
        directories = [d for d in directories if d.name in {"last30days-cn", "skill-compliance-review"}]
    results = []
    for directory in directories:
        results.extend(scan_skill(directory))
    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=2))
    else:
        counts = Counter((r["severity"], r["label"]) for r in results)
        print(f"scanned {len(directories)} skills; findings: {len(results)}")
        for (severity, label), count in sorted(counts.items(), key=lambda item: (-item[1], item[0])):
            print(f"  {severity:<6} {label:<20} {count}")
        for result in results:
            if result["severity"] == "high":
                print(f"HIGH {result['file']}:{result['line']} [{result['label']}] {result['text']}")
    return 1 if any(r["severity"] == "high" for r in results) else 0


if __name__ == "__main__":
    raise SystemExit(main())
