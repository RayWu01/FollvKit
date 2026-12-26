# FollvKit 技能库

本目录有两层：

- `builtin/`：技能源文件。仅保留 12 个高频精品核心内置 Skill，默认全部启用；`skills/library.json` 的 `disabled` 为空，不再保留停用项。
- `shared/`：跨技能复用的脚本、参考与配置。

## 先看什么

1. [CATALOG.md](CATALOG.md) — 当前默认启用的 12 个高频精品技能，按任务分组，附「先从这里选」。
2. [ARCHIVE.md](ARCHIVE.md) — 停用/历史移除记录（当前启用 12、停用 0、历史已物理删除 111）。
3. `library.json` — 机器可读清单，单一真相。

## 维护

```bash
python scripts/skill_library.py list
python scripts/skill_library.py validate
python scripts/skill_library.py enable <name>
python scripts/skill_library.py disable <name> --reason "..."
python scripts/skill_library.py ts       # 同步前端停用清单
python scripts/skill_library.py catalog  # 重新生成 CATALOG / ARCHIVE
```

冗余内置技能已彻底删除，不再通过 `enable` 恢复；需要额外能力时，通过「技能库 → 添加 Skill」导入受管技能（`~/.follvkit/skills/`）。`enable` / `disable` 仅用于将来对当前启用技能做可回滚的停用管理。
