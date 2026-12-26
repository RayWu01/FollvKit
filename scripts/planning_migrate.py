#!/usr/bin/env python3
"""栏目规划迁移工具：预演、执行、回滚。

只动选题库里的 `project_id` / `series_id` / `revision` 三个归属字段：

* 老记录没有这些字段 → 补成空串/1，进入「待整理」；
* 不改标题、备注、来源、排序、排期、ID 或任何用户正文；
* 预演不写盘；执行前留备份并记录摘要；重复执行不会新增；
* 回滚前校验摘要与写入值，迁移后被编辑过的记录只报告冲突、不覆盖。

用法（在 FollvKit 根目录）：

    .venv/bin/python scripts/planning_migrate.py --preview
    .venv/bin/python scripts/planning_migrate.py --apply
    .venv/bin/python scripts/planning_migrate.py --rollback

默认使用 `web.app.IDEAS_FILE`；隔离演练用 `--ideas-file /tmp/ideas.json`。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from web import planning  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="FollvKit 栏目规划迁移（仅归属字段）")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--preview", action="store_true", help="只预演，不写盘")
    mode.add_argument("--apply", action="store_true", help="执行迁移（自动备份）")
    mode.add_argument("--rollback", action="store_true", help="按最近一次迁移记录回滚")
    parser.add_argument("--ideas-file", type=Path, default=None,
                        help="隔离样本的选题文件路径")
    parser.add_argument("--backup-dir", type=Path, default=None,
                        help="备份目录，默认放在选题文件旁边的 _planning_backups/")
    args = parser.parse_args(argv)

    try:
        if args.preview:
            result = planning.migration_preview(args.ideas_file)
        elif args.apply:
            result = planning.migration_apply(args.ideas_file, args.backup_dir)
        else:
            result = planning.migration_rollback(args.ideas_file)
    except planning.PlanningError as exc:
        print(json.dumps({"ok": False, "error": exc.message}, ensure_ascii=False, indent=2))
        return 2
    print(json.dumps({"ok": True, **result}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
