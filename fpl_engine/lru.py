"""Size-bounded, thread-safe LRU mapping used for the in-memory caches.

Render's free instance has 512 MB RAM. Without a bound, per-team entries (team analysis,
chip plans, entry/picks/history fetches) and per-player summaries pile up forever.
"""

from __future__ import annotations

import threading
from collections import OrderedDict
from typing import Any, Iterator


class LRUDict:
    """Dict-like LRU (wraps an OrderedDict; subclassing breaks popitem/move_to_end)."""

    def __init__(self, max_entries: int) -> None:
        self.max_entries = max_entries
        self.evictions = 0
        self._data: OrderedDict[Any, Any] = OrderedDict()
        self._lock = threading.RLock()

    def __contains__(self, key: Any) -> bool:
        with self._lock:
            return key in self._data

    def __getitem__(self, key: Any) -> Any:
        with self._lock:
            value = self._data[key]
            self._data.move_to_end(key)
            return value

    def get(self, key: Any, default: Any = None) -> Any:
        with self._lock:
            if key not in self._data:
                return default
            self._data.move_to_end(key)
            return self._data[key]

    def __setitem__(self, key: Any, value: Any) -> None:
        with self._lock:
            self._data[key] = value
            self._data.move_to_end(key)
            while len(self._data) > self.max_entries:
                self._data.popitem(last=False)
                self.evictions += 1

    def pop(self, key: Any, *default: Any) -> Any:
        with self._lock:
            return self._data.pop(key, *default)

    def keys(self) -> list[Any]:
        """Snapshot, safe to iterate while other threads write."""
        with self._lock:
            return list(self._data.keys())

    def __len__(self) -> int:
        with self._lock:
            return len(self._data)

    def __iter__(self) -> Iterator[Any]:
        return iter(self.keys())
