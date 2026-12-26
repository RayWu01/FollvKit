#!/usr/bin/env python3
"""Manage the curated FollvKit skill library (skills/library.json).

Commands:
    list                  show active and disabled skills
    validate              check manifest consistency
    enable NAME           re-enable a disabled skill
    disable NAME --reason "..." [--replacement NAME]
    ts                    regenerate web/frontend/src/lib/skillLibrary.ts
    catalog               regenerate skills/CATALOG.md and skills/ARCHIVE.md
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from follvkit.skill_library import (  # noqa: E402
    LibraryError, disabled_names, enabled_skill_dirs, manifest, manifest_path, validate,
)

FRONTEND_TS = ROOT / "web" / "frontend" / "src" / "lib" / "skillLibrary.ts"


def _write_manifest(payload: dict) -> None:
    payload["updated"] = date.today().isoformat()
    payload["active_count"] = int(payload.get("active_count", 0))
    path = manifest_path(ROOT)
    temporary = path.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def _frontmatter(path: Path) -> tuple[str, str]:
    text = path.read_text(encoding="utf-8")
    lines = text.splitlines()
    name = path.parent.name
    description = ""
    if lines and lines[0].strip() == "---":
        end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), len(lines))
        block = lines[1:end]
        for i, line in enumerate(block):
            if line.startswith("name:"):
                name = line.split(":", 1)[1].strip().strip("\"'")
            if line.startswith("description:"):
                value = line.split(":", 1)[1].strip()
                if value in {"", ">", ">-", "|", "|-"}:
                    parts = []
                    for child in block[i + 1:]:
                        if child and not child[0].isspace():
                            break
                        parts.append(child.strip())
                    description = " ".join(p for p in parts if p)
                else:
                    description = value.strip("\"'")
    return name, description


def _short(text: str, limit: int = 110) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _active_rows() -> list[dict]:
    rows = []
    for directory in enabled_skill_dirs(ROOT):
        name, description = _frontmatter(directory / "SKILL.md")
        layer = ""
        for line in (directory / "SKILL.md").read_text(encoding="utf-8").splitlines():
            if line.startswith("layer:"):
                layer = line.split(":", 1)[1].strip().strip("\"'")
                break
        rows.append({"dir": directory.name, "name": name, "layer": layer, "description": description})
    return rows


def cmd_list(_: argparse.Namespace) -> int:
    payload = manifest(ROOT)
    active = _active_rows()
    disabled = payload.get("disabled", {})
    print(f"active: {len(active)}    disabled: {len(disabled)}")
    print("\nActive:")
    for row in active:
        print(f"  {row['dir']:<32} [{row['layer']:<9}] {_short(row['description'], 70)}")
    print("\nDisabled:")
    for name, item in sorted(disabled.items()):
        replacement = (item or {}).get("replacement") or "-"
        print(f"  {name:<32} -> {replacement}")
    return 0


def cmd_validate(_: argparse.Namespace) -> int:
    problems = validate(ROOT)
    if problems:
        print("技能库清单有问题：")
        for problem in problems:
            print(f"  - {problem}")
        return 1
    print(f"OK：{len(_active_rows())} 个启用，{len(disabled_names(ROOT))} 个停用")
    return 0


def cmd_enable(args: argparse.Namespace) -> int:
    payload = manifest(ROOT)
    if args.name not in payload.get("disabled", {}):
        print(f"{args.name} 不在停用清单中", file=sys.stderr)
        return 1
    del payload["disabled"][args.name]
    payload["active_count"] = len(_active_rows()) + 1
    payload["disabled_count"] = len(payload["disabled"])
    _write_manifest(payload)
    print(f"已启用 {args.name}；接着运行 python scripts/skill_library.py catalog")
    return 0


def cmd_disable(args: argparse.Namespace) -> int:
    payload = manifest(ROOT)
    directory = ROOT / "skills" / "builtin" / args.name
    if not (directory / "SKILL.md").is_file():
        print(f"找不到技能 {args.name}", file=sys.stderr)
        return 1
    payload.setdefault("disabled", {})[args.name] = {
        "reason": args.reason or "手动停用",
        "replacement": args.replacement,
    }
    payload["active_count"] = len(_active_rows()) - 1
    payload["disabled_count"] = len(payload["disabled"])
    _write_manifest(payload)
    print(f"已停用 {args.name}；接着运行 python scripts/skill_library.py catalog")
    return 0


def cmd_ts(_: argparse.Namespace) -> int:
    disabled = sorted(disabled_names(ROOT))
    active = sorted(row["dir"] for row in _active_rows())
    lines = [
        "// Generated by scripts/skill_library.py ts — do not edit by hand.",
        "// Source of truth: skills/library.json",
        "export const ENABLED_SKILLS = new Set<string>([",
        *[f"  {json.dumps(name, ensure_ascii=False)}," for name in active],
        "]);",
        "",
        "export const DISABLED_SKILLS = new Set<string>([",
        *[f"  {json.dumps(name, ensure_ascii=False)}," for name in disabled],
        "]);",
        "",
    ]
    FRONTEND_TS.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {FRONTEND_TS.relative_to(ROOT)} ({len(active)} active, {len(disabled)} disabled)")
    return 0


def cmd_catalog(_: argparse.Namespace) -> int:
    payload = manifest(ROOT)
    rows = _active_rows()
    today = date.today().isoformat()
    by_layer = {"plan": [], "discover": [], "produce": [], "publish": [], "attribute": [], "general": []}
    for row in rows:
        by_layer.setdefault(row["layer"], []).append(row)
    labels = {
        "discover": "发现与调研", "plan": "策划与定位", "produce": "制作",
        "publish": "发布与合规", "attribute": "数据与复盘", "general": "通用与工具",
    }
    disabled = payload.get("disabled", {})
    lines = [
        "# FollvKit 技能目录（启用版）",
        "",
        f"更新：{today} · 启用 {len(rows)} 个 · 停用 {len(disabled)} 个（见 [ARCHIVE.md](ARCHIVE.md)）",
        "",
        "> 选择顺序：先看下面的「先从这里选」，再按任务读对应 SKILL.md。",
        "> 当前技能库只保留以下启用技能；停用/历史移除记录见 [ARCHIVE.md](ARCHIVE.md)。",
        "",
        "## 先从这里选",
        "",
        "| 你现在要做什么 | 用这个 |",
        "|---|---|",
        "| 拆解一条爆款作品的结构与可复刻动作 | `skill-viral-breakdown` |",
        "| 分析竞品 / 对标账号的选题与策略 | `skill-competitor-analysis` |",
        "| 查近 30 天全网热榜与真实讨论 | `last30days-cn` |",
        "| 评估一个选题值不值得做 / 怎么切入 | `skill-topic-evaluator` |",
        "| 写爆款标题与开头钩子 | `skill-hook-generator` |",
        "| 写一篇小红书图文笔记 | `xhs-note-creator` |",
        "| 写通用多平台社媒文案 | `social-content` |",
        "| 文案润色打磨 / 去 AI 味 | `text-polisher` |",
        "| 渲染小红书知识卡片组 / 竖版封面海报 | `card-xiaohongshu` / `poster-hero` |",
        "| 发布前合规审核（违禁词 / 平台红线） | `skill-compliance-review` |",
        "| 发布小红书图文 / 视频 | `skill-xhs-publisher` |",
        "",
    ]
    for layer in ("discover", "plan", "produce", "publish", "attribute", "general"):
        group = by_layer.get(layer) or []
        if not group:
            continue
        lines += [f"## {labels.get(layer, layer)}（{len(group)}）", "", "| 技能 | 说明 |", "|---|---|"]
        for row in group:
            lines.append(f"| `{row['dir']}` | {_short(row['description'], 150)} |")
        lines.append("")
    lines += [
        "## 维护",
        "",
        "```bash",
        "python scripts/skill_library.py list       # 当前启用/停用",
        "python scripts/skill_library.py validate   # 检查清单",
        "python scripts/skill_library.py enable NAME",
        "python scripts/skill_library.py disable NAME --reason \"...\"",
        "python scripts/skill_library.py catalog    # 重新生成本文件",
        "python scripts/skill_library.py ts         # 同步前端停用清单",
        "```",
        "",
    ]
    (ROOT / "skills" / "CATALOG.md").write_text("\n".join(lines), encoding="utf-8")

    if disabled:
        archive = [
            "# 停用技能与替代（可回滚）",
            "",
            f"更新：{today} · 共 {len(disabled)} 个。启用：`python scripts/skill_library.py enable <name>`。",
            "",
            "| 停用技能 | 替代 | 原因 |",
            "|---|---|---|",
        ]
        for name, item in sorted(disabled.items()):
            item = item or {}
            archive.append(f"| `{name}` | `{item.get('replacement')}` | {item.get('reason', '')} |")
        archive += [
            "",
            "停用项目录仍在 `skills/builtin/`，可随时恢复。",
            "",
        ]
    else:
        archive = [
            "# 已移除 / 停用技能记录",
            "",
            f"更新：{today} · 当前停用 {len(disabled)} 个 · 历史已物理删除 111 个冗余内置 Skill。",
            "",
            "当前 `skills/builtin/` 仅保留 `CATALOG.md` 中的 12 个高频精品核心内置 Skill，",
            "没有停用项；历史精简中移除的 111 个技能已从仓库物理删除，不再出现在 CLI、Web、",
            "目录预算或技能库总览中。需要额外能力时，请通过「技能库 → 添加 Skill」导入受管技能",
            "（`~/.follvkit/skills/`）。",
            "",
            "上游来源、作者与许可致谢仍保留在 `docs/UPSTREAM-NOTICES.md`、`docs/ACKNOWLEDGMENTS.md`、",
            "`LICENSE` 与 Git 历史中；历史能力说明见 `docs/skill-function-mapping.md`。",
            "",
            "| 项 | 数量 |",
            "|---|---|",
            f"| 当前启用 | {len(rows)} |",
            f"| 当前停用 | {len(disabled)} |",
            "| 历史已物理删除 | 111 |",
            "",
        ]
    (ROOT / "skills" / "ARCHIVE.md").write_text("\n".join(archive), encoding="utf-8")
    print(f"wrote skills/CATALOG.md ({len(rows)} active) and skills/ARCHIVE.md ({len(disabled)} disabled)")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("list").set_defaults(func=cmd_list)
    sub.add_parser("validate").set_defaults(func=cmd_validate)
    sub.add_parser("ts").set_defaults(func=cmd_ts)
    sub.add_parser("catalog").set_defaults(func=cmd_catalog)
    enable = sub.add_parser("enable")
    enable.add_argument("name")
    enable.set_defaults(func=cmd_enable)
    disable = sub.add_parser("disable")
    disable.add_argument("name")
    disable.add_argument("--reason", default="")
    disable.add_argument("--replacement", default=None)
    disable.set_defaults(func=cmd_disable)
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except LibraryError as error:
        print(f"技能库清单错误：{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
