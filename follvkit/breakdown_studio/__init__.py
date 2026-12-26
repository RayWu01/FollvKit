"""爆款拆解（Breakdown Studio）独立后端。

与旧「爆款拆解」(/api/breakdowns/lab、outputs/_breakdowns_lab.json) 完全隔离：

- 数据：``outputs/_breakdown_studio/studio.sqlite3``（独立 SQLite，WAL）
- 接口：``/api/breakdown-studio/*``
- 原件：``outputs/_breakdown_studio/assets/<work>/``

旧页面的文件、路由和接口一个都不改。这里只做新增。
"""

from .service import StudioService, get_service, reset_service

__all__ = ["StudioService", "get_service", "reset_service"]
