from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from .paths import get_db_path

MEMORY_TIERS = ("personal", "episodic", "semantic", "procedural", "failure")
_TIER_MAP = {
    "personal": "personal",
    "preference": "personal",
    "episodic": "episodic",
    "semantic": "semantic",
    "project": "semantic",
    "procedural": "procedural",
    "procedure": "procedural",
    "failure": "failure",
}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def normalize_tier(value: str | None) -> str:
    return _TIER_MAP.get(str(value or "").strip().lower(), "semantic")


_INITIALIZED_DBS: set[str] = set()


def connect_db() -> sqlite3.Connection:
    db_path = get_db_path()
    db_key = str(db_path.resolve())
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=5000")
    if db_key in _INITIALIZED_DBS and db_path.exists():
        return conn
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS memories (
          id TEXT PRIMARY KEY,
          tier TEXT NOT NULL,
          category TEXT NOT NULL,
          text TEXT NOT NULL,
          root_cause TEXT NOT NULL DEFAULT '',
          verified_fix TEXT NOT NULL DEFAULT '',
          tags TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'antigravity-sdk',
          outcome TEXT NOT NULL DEFAULT 'fact',
          external_key TEXT DEFAULT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_external_key
          ON memories(external_key) WHERE external_key IS NOT NULL;
        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
          id UNINDEXED, tier, category, text, root_cause, verified_fix, tags,
          content='memories', content_rowid='rowid', tokenize='porter unicode61'
        );
        CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
          INSERT INTO memories_fts(rowid, id, tier, category, text, root_cause, verified_fix, tags)
          VALUES (new.rowid, new.id, new.tier, new.category, new.text, new.root_cause, new.verified_fix, new.tags);
        END;
        CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, id, tier, category, text, root_cause, verified_fix, tags)
          VALUES ('delete', old.rowid, old.id, old.tier, old.category, old.text, old.root_cause, old.verified_fix, old.tags);
        END;
        CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
          INSERT INTO memories_fts(memories_fts, rowid, id, tier, category, text, root_cause, verified_fix, tags)
          VALUES ('delete', old.rowid, old.id, old.tier, old.category, old.text, old.root_cause, old.verified_fix, old.tags);
          INSERT INTO memories_fts(rowid, id, tier, category, text, root_cause, verified_fix, tags)
          VALUES (new.rowid, new.id, new.tier, new.category, new.text, new.root_cause, new.verified_fix, new.tags);
        END;
        CREATE TABLE IF NOT EXISTS skills (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          instructions TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'custom',
          enabled INTEGER NOT NULL DEFAULT 1,
          source TEXT NOT NULL DEFAULT 'ultron',
          version INTEGER NOT NULL DEFAULT 1,
          benchmark_score REAL NOT NULL DEFAULT 0.0,
          sandbox_verified INTEGER NOT NULL DEFAULT 0,
          external_key TEXT DEFAULT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_skills_external_key
          ON skills(external_key) WHERE external_key IS NOT NULL;
        CREATE TABLE IF NOT EXISTS missions (
          id TEXT PRIMARY KEY,
          objective TEXT NOT NULL,
          normalized_intent TEXT NOT NULL DEFAULT '',
          task_type TEXT NOT NULL DEFAULT 'general',
          workspace TEXT NOT NULL DEFAULT 'sample-project',
          mode TEXT NOT NULL DEFAULT 'supervised',
          risk_tier TEXT NOT NULL DEFAULT 'L1',
          status TEXT NOT NULL DEFAULT 'queued',
          budgets_json TEXT NOT NULL DEFAULT '{}',
          acceptance_json TEXT NOT NULL DEFAULT '[]',
          evidence_json TEXT NOT NULL DEFAULT '{}',
          checkpoint_id TEXT NOT NULL DEFAULT '',
          error TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          finished_at TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS task_dag (
          task_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          title TEXT NOT NULL,
          role TEXT NOT NULL,
          depends_on TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'pending',
          checkpoint_json TEXT NOT NULL DEFAULT '{}',
          attempts INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (task_id, node_id)
        );
        CREATE TABLE IF NOT EXISTS strategy_outcomes (
          error_class TEXT NOT NULL,
          strategy_id TEXT NOT NULL,
          success_count INTEGER NOT NULL DEFAULT 0,
          failure_count INTEGER NOT NULL DEFAULT 0,
          avg_latency_ms REAL NOT NULL DEFAULT 0.0,
          last_error TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL,
          PRIMARY KEY (error_class, strategy_id)
        );
        CREATE TABLE IF NOT EXISTS audit_trail (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL,
          trust_tier TEXT NOT NULL,
          action TEXT NOT NULL,
          actor TEXT NOT NULL,
          detail_json TEXT NOT NULL DEFAULT '{}',
          prev_hash TEXT NOT NULL,
          entry_hash TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS health_snapshots (
          id TEXT PRIMARY KEY,
          rss_mb REAL NOT NULL,
          heap_used_mb REAL NOT NULL,
          free_mem_gb REAL NOT NULL,
          free_disk_gb REAL NOT NULL DEFAULT 0.0,
          failure_rate REAL NOT NULL DEFAULT 0.0,
          status TEXT NOT NULL DEFAULT 'healthy',
          detail_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        """
    )
    _INITIALIZED_DBS.add(db_key)
    return conn


def _classify_outcome(text: str, tier: str, root_cause: str, verified_fix: str) -> str:
    if tier == "failure" or root_cause or re.search(r"\b(error|failed|crash|timeout|eperm|enoent|trap)\b", text, re.I):
        return "failure_trap"
    if tier == "procedural" or verified_fix or re.search(r"\b(verified|passed|succeeded|recipe|workflow)\b", text, re.I):
        return "success_pattern"
    if tier == "personal":
        return "preference"
    return "fact"


def save_memory(
    text: str,
    tier: str = "semantic",
    root_cause: str = "",
    verified_fix: str = "",
    tags: list[str] | None = None,
    source: str = "antigravity-sdk",
) -> dict[str, Any]:
    clean_text = str(text or "").strip()[:4000]
    if not clean_text:
        raise ValueError("Memory text cannot be empty")
    norm_tier = normalize_tier(tier)
    outcome = _classify_outcome(clean_text, norm_tier, root_cause, verified_fix)
    now = utc_now()
    rec_id = str(uuid.uuid4())
    tags_str = ",".join(t.strip() for t in (tags or []) if t.strip())
    with connect_db() as conn:
        conn.execute(
            """
            INSERT INTO memories (id, tier, category, text, root_cause, verified_fix, tags, source, outcome, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                rec_id,
                norm_tier,
                norm_tier,
                clean_text,
                root_cause[:2000],
                verified_fix[:2000],
                tags_str,
                source,
                outcome,
                now,
                now,
            ),
        )
    return {"id": rec_id, "tier": norm_tier, "outcome": outcome, "text": clean_text, "createdAt": now}


def search_memory_fts(query: str, tier: str | None = None, limit: int = 8) -> dict[str, Any]:
    t0 = time.perf_counter()
    clean = str(query or "").strip()
    safe_limit = max(1, min(int(limit), 50))
    tokens = [re.sub(r"[^0-9A-Za-z_]", "", tok) for tok in re.split(r"\s+", clean) if len(tok) >= 2][:10]
    tokens = [t for t in tokens if t]

    with connect_db() as conn:
        rows: list[sqlite3.Row] = []
        if tokens:
            fts_q = " OR ".join(f'"{t}"*' for t in tokens)
            try:
                if tier:
                    norm = normalize_tier(tier)
                    rows = conn.execute(
                        """
                        SELECT m.*, bm25(memories_fts) AS rank
                        FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
                        WHERE memories_fts MATCH ? AND m.tier = ?
                        ORDER BY rank ASC, m.updated_at DESC LIMIT ?
                        """,
                        (fts_q, norm, safe_limit),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT m.*, bm25(memories_fts) AS rank
                        FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
                        WHERE memories_fts MATCH ?
                        ORDER BY rank ASC, m.updated_at DESC LIMIT ?
                        """,
                        (fts_q, safe_limit),
                    ).fetchall()
            except sqlite3.OperationalError:
                rows = []
        if not rows and clean:
            like = f"%{clean.lower()}%"
            if tier:
                norm = normalize_tier(tier)
                rows = conn.execute(
                    "SELECT * FROM memories WHERE tier = ? AND (lower(text) LIKE ? OR lower(root_cause) LIKE ?) ORDER BY updated_at DESC LIMIT ?",
                    (norm, like, like, safe_limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM memories WHERE lower(text) LIKE ? OR lower(root_cause) LIKE ? ORDER BY updated_at DESC LIMIT ?",
                    (like, like, safe_limit),
                ).fetchall()

    dt_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    items = [
        {
            "id": r["id"],
            "tier": r["tier"],
            "category": r["category"],
            "text": r["text"],
            "rootCause": r["root_cause"],
            "verifiedFix": r["verified_fix"],
            "outcome": r["outcome"],
            "source": r["source"],
        }
        for r in rows
    ]
    return {"items": items, "durationMs": dt_ms}


def append_audit(trust_tier: str, action: str, actor: str = "ultron-agy", detail: dict[str, Any] | None = None) -> dict[str, Any]:
    rec_id = str(uuid.uuid4())
    now = utc_now()
    detail_json = json.dumps(detail or {}, separators=(",", ":"), sort_keys=True)
    with connect_db() as conn:
        conn.isolation_level = None
        conn.execute("BEGIN IMMEDIATE")
        try:
            last = conn.execute("SELECT entry_hash FROM audit_trail ORDER BY seq DESC LIMIT 1").fetchone()
            prev_hash = last["entry_hash"] if last else "GENESIS"
            payload = f"{prev_hash}|{rec_id}|{trust_tier}|{action}|{actor}|{detail_json}|{now}"
            entry_hash = hashlib.sha256(payload.encode("utf-8")).hexdigest()
            conn.execute(
                """
                INSERT INTO audit_trail (id, trust_tier, action, actor, detail_json, prev_hash, entry_hash, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (rec_id, trust_tier, action, actor, detail_json, prev_hash, entry_hash, now),
            )
            conn.execute("COMMIT")
        except Exception:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                pass
            raise
    return {"id": rec_id, "trustTier": trust_tier, "action": action, "entryHash": entry_hash, "createdAt": now}


def verify_audit_chain(limit: int = 0) -> dict[str, Any]:
    max_rows = int(limit) if limit and limit > 0 else 0
    expected_prev = "GENESIS"
    last_seq = 0
    checked = 0
    with connect_db() as conn:
        while not max_rows or checked < max_rows:
            batch_size = min(1000, max_rows - checked) if max_rows else 1000
            rows = conn.execute(
                "SELECT * FROM audit_trail WHERE seq > ? ORDER BY seq ASC LIMIT ?",
                (last_seq, batch_size),
            ).fetchall()
            if not rows:
                break
            for r in rows:
                if r["prev_hash"] != expected_prev:
                    return {"valid": False, "brokenAtSeq": r["seq"], "reason": "prev_hash mismatch"}
                payload = f"{r['prev_hash']}|{r['id']}|{r['trust_tier']}|{r['action']}|{r['actor']}|{r['detail_json']}|{r['created_at']}"
                recomputed = hashlib.sha256(payload.encode("utf-8")).hexdigest()
                if recomputed != r["entry_hash"]:
                    return {"valid": False, "brokenAtSeq": r["seq"], "reason": "entry_hash mismatch"}
                expected_prev = r["entry_hash"]
                last_seq = r["seq"]
                checked += 1
            if len(rows) < batch_size:
                break
        remaining = bool(max_rows and conn.execute("SELECT 1 FROM audit_trail WHERE seq > ? LIMIT 1", (last_seq,)).fetchone())
    return {"valid": True, "count": checked, "headHash": expected_prev, "truncated": remaining}


def record_strategy_outcome(error_class: str, strategy_id: str, success: bool, latency_ms: float = 0.0, last_error: str = "") -> None:
    now = utc_now()
    with connect_db() as conn:
        row = conn.execute(
            "SELECT * FROM strategy_outcomes WHERE error_class = ? AND strategy_id = ?",
            (error_class, strategy_id),
        ).fetchone()
        if not row:
            conn.execute(
                """
                INSERT INTO strategy_outcomes (error_class, strategy_id, success_count, failure_count, avg_latency_ms, last_error, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (error_class, strategy_id, 1 if success else 0, 0 if success else 1, latency_ms, last_error[:500], now),
            )
            return
        total_prev = row["success_count"] + row["failure_count"]
        new_avg = (row["avg_latency_ms"] * total_prev + latency_ms) / max(1, total_prev + 1)
        conn.execute(
            """
            UPDATE strategy_outcomes
            SET success_count = ?, failure_count = ?, avg_latency_ms = ?, last_error = ?, updated_at = ?
            WHERE error_class = ? AND strategy_id = ?
            """,
            (
                row["success_count"] + (1 if success else 0),
                row["failure_count"] + (0 if success else 1),
                new_avg,
                row["last_error"] if success else last_error[:500],
                now,
                error_class,
                strategy_id,
            ),
        )


def get_ranked_strategies(error_class: str) -> list[dict[str, Any]]:
    with connect_db() as conn:
        rows = conn.execute(
            """
            SELECT *,
              CASE WHEN (success_count + failure_count) = 0 THEN 0.5
                   ELSE CAST(success_count AS REAL) / (success_count + failure_count) END AS win_rate
            FROM strategy_outcomes
            WHERE error_class = ?
            ORDER BY win_rate DESC, avg_latency_ms ASC
            """,
            (error_class,),
        ).fetchall()
    return [dict(r) for r in rows]
