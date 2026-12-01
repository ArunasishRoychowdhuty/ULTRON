from __future__ import annotations

import ctypes
import json
import os
import shutil
import uuid
from typing import Any

from .memory_store import connect_db, utc_now
from .paths import get_app_root, get_data_root, get_win_agent_exe
from .safety import is_kill_switch_active


class SelfDiagnosticsMonitor:
    """Goal 08: Monitors RAM budget (<= 250 MB baseline), disk headroom, and failure rates."""

    RAM_BUDGET_MB = 250.0

    @staticmethod
    def _process_rss_mb() -> float:
        try:
            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", ctypes.c_uint32),
                    ("PageFaultCount", ctypes.c_uint32),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            pmc = PROCESS_MEMORY_COUNTERS()
            pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
            k32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            k32.GetCurrentProcess.restype = ctypes.c_void_p
            handle = k32.GetCurrentProcess()
            psapi = ctypes.windll.psapi  # type: ignore[attr-defined]
            psapi.GetProcessMemoryInfo.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32]
            psapi.GetProcessMemoryInfo.restype = ctypes.c_int
            if psapi.GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb):
                return round(pmc.WorkingSetSize / (1024.0 * 1024.0), 2)
        except Exception:
            pass
        return 0.0

    @classmethod
    def capture_health(cls) -> dict[str, Any]:
        rss_mb = cls._process_rss_mb()
        usage = shutil.disk_usage(str(get_app_root()))
        free_disk_gb = round(usage.free / (1024.0 ** 3), 2)
        with connect_db() as conn:
            stat = conn.execute(
                "SELECT COALESCE(SUM(success_count),0) AS ok, COALESCE(SUM(failure_count),0) AS fail FROM strategy_outcomes"
            ).fetchone()
            ok = int(stat["ok"]) if stat else 0
            fail = int(stat["fail"]) if stat else 0
            total = ok + fail
            failure_rate = round((fail / total), 3) if total else 0.0

        status = "healthy"
        if is_kill_switch_active():
            status = "halted_by_kill_switch"
        elif rss_mb > cls.RAM_BUDGET_MB or free_disk_gb < 2.0:
            status = "degraded"

        snap_id = str(uuid.uuid4())
        now = utc_now()
        detail = {
            "pid": os.getpid(),
            "ramBudgetMB": cls.RAM_BUDGET_MB,
            "withinRamBudget": rss_mb <= cls.RAM_BUDGET_MB,
            "winAgentBuilt": get_win_agent_exe().exists(),
            "dataRoot": str(get_data_root()),
        }
        with connect_db() as conn:
            conn.execute(
                """
                INSERT INTO health_snapshots (id, rss_mb, heap_used_mb, free_mem_gb, free_disk_gb, failure_rate, status, detail_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (snap_id, rss_mb, 0.0, 0.0, free_disk_gb, failure_rate, status, json.dumps(detail), now),
            )

        return {
            "id": snap_id,
            "status": status,
            "rssMB": rss_mb,
            "ramBudgetMB": cls.RAM_BUDGET_MB,
            "withinRamBudget": rss_mb <= cls.RAM_BUDGET_MB,
            "freeDiskGB": free_disk_gb,
            "failureRate": failure_rate,
            "killSwitch": is_kill_switch_active(),
            "detail": detail,
            "createdAt": now,
        }
