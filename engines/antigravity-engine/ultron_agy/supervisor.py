from __future__ import annotations

import ctypes
import json
import os
import shutil
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable

from .memory_store import append_audit, connect_db, save_memory, utc_now
from .paths import get_app_root, get_data_root, get_win_agent_exe
from .safety import is_kill_switch_active


@dataclass
class DagNodeSpec:
    node_id: str
    title: str
    role: str
    depends_on: list[str] = field(default_factory=list)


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


class TaskDAGSupervisor:
    """Goal 05: Disk-backed dependency task DAG with checkpoints, crash recovery, and budget monitor."""

    def __init__(self, max_runtime_seconds: float = 1800.0, max_ram_mb: float = 250.0) -> None:
        self.max_runtime_seconds = max_runtime_seconds
        self.max_ram_mb = max_ram_mb

    def create_dag(self, task_id: str, nodes: list[DagNodeSpec]) -> list[dict[str, Any]]:
        now = utc_now()
        with connect_db() as conn:
            for n in nodes:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO task_dag (task_id, node_id, title, role, depends_on, status, checkpoint_json, attempts, updated_at)
                    VALUES (?, ?, ?, ?, ?, 'pending', '{}', 0, ?)
                    """,
                    (task_id, n.node_id, n.title, n.role, json.dumps(n.depends_on), now),
                )
        return self.get_dag(task_id)

    def get_dag(self, task_id: str) -> list[dict[str, Any]]:
        with connect_db() as conn:
            rows = conn.execute("SELECT * FROM task_dag WHERE task_id = ? ORDER BY rowid ASC", (task_id,)).fetchall()
        out = []
        for r in rows:
            out.append(
                {
                    "taskId": r["task_id"],
                    "nodeId": r["node_id"],
                    "title": r["title"],
                    "role": r["role"],
                    "dependsOn": json.loads(r["depends_on"]),
                    "status": r["status"],
                    "checkpoint": json.loads(r["checkpoint_json"]),
                    "attempts": r["attempts"],
                    "updatedAt": r["updated_at"],
                }
            )
        return out

    def save_checkpoint(self, task_id: str, node_id: str, status: str, checkpoint: dict[str, Any], increment_attempt: bool = False) -> None:
        now = utc_now()
        with connect_db() as conn:
            if increment_attempt:
                conn.execute(
                    "UPDATE task_dag SET status = ?, checkpoint_json = ?, attempts = attempts + 1, updated_at = ? WHERE task_id = ? AND node_id = ?",
                    (status, json.dumps(checkpoint), now, task_id, node_id),
                )
            else:
                conn.execute(
                    "UPDATE task_dag SET status = ?, checkpoint_json = ?, updated_at = ? WHERE task_id = ? AND node_id = ?",
                    (status, json.dumps(checkpoint), now, task_id, node_id),
                )

    def list_resumable_tasks(self) -> list[str]:
        with connect_db() as conn:
            rows = conn.execute(
                "SELECT DISTINCT task_id FROM task_dag WHERE status IN ('pending', 'running', 'interrupted')"
            ).fetchall()
        return [r["task_id"] for r in rows]

    def run_or_resume(
        self,
        task_id: str,
        executors: dict[str, Callable[[dict[str, Any]], dict[str, Any]]],
        idempotent_nodes: set[str] | None = None,
    ) -> dict[str, Any]:
        """Resume completed checkpoints; require explicit idempotency before replaying interrupted nodes."""
        start_t = time.monotonic()
        executed: list[str] = []
        skipped: list[str] = []

        while True:
            if is_kill_switch_active():
                return {"taskId": task_id, "status": "halted", "reason": "Kill-switch active", "executed": executed, "skipped": skipped}
            if time.monotonic() - start_t > self.max_runtime_seconds:
                return {"taskId": task_id, "status": "budget_exceeded", "reason": "Deadline exceeded", "executed": executed, "skipped": skipped}
            health = SelfDiagnosticsMonitor.capture_health()
            if health["rssMB"] > self.max_ram_mb:
                return {"taskId": task_id, "status": "budget_exceeded", "reason": "RAM budget exceeded", "executed": executed, "skipped": skipped}

            nodes = self.get_dag(task_id)
            if not nodes:
                return {"taskId": task_id, "status": "empty", "executed": [], "skipped": []}

            completed_ids = {n["nodeId"] for n in nodes if n["status"] == "completed"}
            if not skipped:
                skipped = sorted(completed_ids)

            if len(completed_ids) == len(nodes):
                append_audit("L1", "dag_completed", actor="TaskDAGSupervisor", detail={"taskId": task_id, "executed": executed})
                save_memory(
                    f"Task DAG '{task_id}' completed ({len(nodes)} nodes; resumed {len(skipped)} checkpointed).",
                    tier="episodic",
                    tags=["dag", task_id],
                    source="supervisor",
                )
                return {"taskId": task_id, "status": "completed", "executed": executed, "skipped": skipped, "nodes": nodes}

            ready = [
                n for n in nodes
                if n["status"] != "completed" and all(dep in completed_ids for dep in n["dependsOn"])
            ]
            if not ready:
                return {"taskId": task_id, "status": "blocked", "reason": "Dependency cycle or failed upstream node", "executed": executed, "skipped": skipped}

            node = ready[0]
            nid = node["nodeId"]
            # A node interrupted after starting may have performed a non-idempotent
            # side effect before the process died. Never replay it by default.
            if node["status"] in {"running", "interrupted"} and nid not in (idempotent_nodes or set()):
                append_audit(
                    "L1",
                    "dag_reconciliation_required",
                    actor="TaskDAGSupervisor",
                    detail={"taskId": task_id, "nodeId": nid, "status": node["status"]},
                )
                return {
                    "taskId": task_id,
                    "status": "reconciliation_required",
                    "failedNode": nid,
                    "reason": "Node was interrupted after start; verify its external postcondition or explicitly declare it idempotent before retry.",
                    "checkpoint": node["checkpoint"],
                    "executed": executed,
                    "skipped": skipped,
                }
            if nid not in executors:
                self.save_checkpoint(task_id, nid, "failed", {"error": "No executor registered"})
                return {"taskId": task_id, "status": "failed", "reason": f"Missing executor for {nid}", "executed": executed, "skipped": skipped}

            prior_outputs = {n["nodeId"]: n["checkpoint"] for n in nodes if n["status"] == "completed"}
            self.save_checkpoint(task_id, nid, "running", {"startedAt": utc_now()}, increment_attempt=True)
            try:
                output = executors[nid](prior_outputs)
                self.save_checkpoint(task_id, nid, "completed", output)
                executed.append(nid)
            except Exception as exc:
                self.save_checkpoint(task_id, nid, "interrupted", {"error": str(exc), "at": utc_now()})
                return {"taskId": task_id, "status": "interrupted", "failedNode": nid, "error": str(exc), "executed": executed, "skipped": skipped}
