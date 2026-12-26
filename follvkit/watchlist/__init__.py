"""对标账号轻量底盘与可插拔 Skill 分析（RI-026）。

数据独立存于 ``outputs/_watchlist/watchlist.sqlite3``（支持
``FOLLVKIT_WATCHLIST_DIR`` 覆盖以便测试隔离），不触碰用户其它数据，
绝不绕登录/验证码，也不做评论区采集。
"""
from .service import WatchlistService
from .store import WatchlistNotFound, WatchlistStore, WatchlistStoreError

__all__ = [
    "WatchlistService",
    "WatchlistStore",
    "WatchlistStoreError",
    "WatchlistNotFound",
]
