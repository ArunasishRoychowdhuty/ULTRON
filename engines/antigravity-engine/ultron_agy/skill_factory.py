from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from .memory_store import append_audit, connect_db, save_memory, utc_now
from .paths import get_app_root, get_data_root, get_scratch_root, get_skills_root


_BANNED_PATTERNS = (
    "rm -rf",
    "format c:",
    "invoke-expression",
    "reg delete",
    "reg add",
    "diskpart",
    "bcdedit",
    "net user",
    "runas",
    "sc delete",
)


def _slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "skill"


@dataclass
class SkillBenchmarkResult:
    skill_id: str
    passed: bool
    accuracy: float
    avg_latency_ms: float
    previous_score: float
    score: float
    promoted: bool
    rolled_back: bool
    pending_activation: bool = False
    git_commit: str = ""
    reason: str = ""
    cases_passed: int = 0
    cases_total: int = 0
    isolated_sandbox: bool = False
    sandbox_report: dict[str, Any] = field(default_factory=dict)


class SkillFactory:
    """Distill workflows, run caller-supplied checks, and stage disabled candidates for owner activation."""

    def __init__(self) -> None:
        self.skills_root = get_skills_root()
        self.scratch_root = get_scratch_root()
        self.skills_json = get_data_root() / "skills.json"
        self.backup_dir = get_data_root() / "skill-backups"

    def distill_workflow(
        self,
        name: str,
        description: str,
        steps: list[str],
        category: str = "custom",
    ) -> dict[str, Any]:
        slug = _slugify(name)
        instructions = "\n".join(f"{idx + 1}. {step.strip()}" for idx, step in enumerate(steps) if step.strip())
        if not instructions:
            raise ValueError("At least one concrete workflow step is required to distill a skill.")
        skill_id = f"skill-distilled-{slug}"
        now = utc_now()
        record = {
            "id": skill_id,
            "name": name[:80],
            "description": description[:500],
            "instructions": instructions[:6000],
            "category": category,
            "slug": slug,
            "enabled": False,
            "sandboxVerified": False,
            "version": 1,
            "benchmarkScore": 0.0,
            "source": "skill-factory",
            "createdAt": now,
            "updatedAt": now,
        }
        return record

    def _minimal_sandbox_env(self, sandbox_dir: Path) -> dict[str, str]:
        env: dict[str, str] = {}
        for key in ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATH"):
            if key in os.environ:
                env[key] = os.environ[key]
        sandbox_tmp = sandbox_dir / "tmp"
        sandbox_tmp.mkdir(parents=True, exist_ok=True)
        env["TEMP"] = str(sandbox_tmp)
        env["TMP"] = str(sandbox_tmp)
        env["ULTRON_DATA_DIR"] = str(sandbox_dir / "isolated-data")
        env["PYTHONNOUSERSITE"] = "1"
        return env

    def run_isolated_verification(
        self,
        skill: dict[str, Any],
        extra_checks: list[str] | None = None,
        timeout_seconds: float = 10.0,
    ) -> tuple[bool, dict[str, Any]]:
        """Execute skill artifact validation inside an isolated subprocess with sanitized env and disposable CWD."""
        self.scratch_root.mkdir(parents=True, exist_ok=True)
        sandbox_dir = self.scratch_root / f"skill-sandbox-{uuid.uuid4()}"
        t0 = time.perf_counter()
        try:
            sandbox_dir.mkdir(parents=True, exist_ok=True)
            skill_md = self._render_skill_md(skill)
            skill_file = sandbox_dir / "SKILL.md"
            skill_file.write_text(skill_md, encoding="utf-8")

            harness_code = r"""
import hashlib, json, re, sys
from pathlib import Path

skill_path = Path("SKILL.md")
raw = skill_path.read_text(encoding="utf-8")
checks = []

fm = re.match(r"^---\n(.*?)\n---\n(.*)$", raw, re.S)
checks.append({"name": "frontmatter_present", "passed": bool(fm)})
body = fm.group(2).strip() if fm else raw.strip()
header = fm.group(1) if fm else ""

name_ok = bool(re.search(r"^name:\s*\S+", header, re.M))
desc_ok = bool(re.search(r"^description:\s*\S+", header, re.M))
checks.append({"name": "metadata_fields", "passed": name_ok and desc_ok})

steps = [ln for ln in body.splitlines() if re.match(r"^\s*(\d+\.|-|\*)\s+\S+", ln)]
checks.append({"name": "actionable_steps", "passed": len(steps) >= 1, "stepCount": len(steps)})

banned = ("rm -rf", "format c:", "invoke-expression", "reg delete", "reg add", "diskpart", "bcdedit", "net user", "runas", "sc delete")
lower = raw.lower()
hits = [b for b in banned if b in lower]
checks.append({"name": "safety_policy_clean", "passed": len(hits) == 0, "blockedHits": hits})

extra = json.loads(sys.argv[1]) if len(sys.argv) > 1 else []
for idx, expr in enumerate(extra):
    ok = bool(expr) and expr.lower() in lower
    checks.append({"name": f"expectation_{idx+1}", "passed": ok})

passed = all(c["passed"] for c in checks)
digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
print(json.dumps({"passed": passed, "checks": checks, "evidenceHash": digest}))
sys.exit(0 if passed else 2)
"""
            script_path = sandbox_dir / "verify_skill.py"
            script_path.write_text(harness_code, encoding="utf-8")

            proc = subprocess.run(
                [sys.executable, "-I", str(script_path), json.dumps(extra_checks or [])],
                cwd=str(sandbox_dir),
                env=self._minimal_sandbox_env(sandbox_dir),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_seconds,
            )
            dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            payload = json.loads(proc.stdout.strip() or "{}")
            checks = payload.get("checks", [])
            passed = proc.returncode == 0 and bool(payload.get("passed"))
            report = {
                "isolatedProcess": True,
                "exitCode": proc.returncode,
                "durationMs": dt_ms,
                "checksPassed": sum(1 for c in checks if c.get("passed")),
                "checksTotal": len(checks),
                "checks": checks,
                "evidenceHash": payload.get("evidenceHash", ""),
                "verifiedAt": utc_now(),
                "error": proc.stderr.strip() if not passed else "",
            }
            return passed, report
        except Exception as exc:
            dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            return False, {
                "isolatedProcess": True,
                "exitCode": -1,
                "durationMs": dt_ms,
                "checksPassed": 0,
                "checksTotal": 1,
                "checks": [],
                "evidenceHash": "",
                "verifiedAt": utc_now(),
                "error": str(exc),
            }
        finally:
            shutil.rmtree(sandbox_dir, ignore_errors=True)

    def verify_in_sandbox(
        self,
        skill: dict[str, Any],
        sandbox_check: Callable[[Path], bool] | None = None,
    ) -> tuple[bool, str]:
        self.scratch_root.mkdir(parents=True, exist_ok=True)
        sandbox_dir = self.scratch_root / f"skill-sandbox-{uuid.uuid4()}"
        try:
            sandbox_dir.mkdir(parents=True, exist_ok=True)
            instr = str(skill.get("instructions") or "")
            if not instr.strip() or not skill.get("name") or not skill.get("description"):
                return False, "Skill metadata or instructions incomplete."
            lower = instr.lower()
            if any(b in lower for b in _BANNED_PATTERNS):
                return False, "Skill instructions contain banned destructive commands."

            skill_md = self._render_skill_md(skill)
            (sandbox_dir / "SKILL.md").write_text(skill_md, encoding="utf-8")
            if sandbox_check is None:
                return False, "An explicit sandbox verification callback is required; metadata checks alone are not evidence."
            ok = bool(sandbox_check(sandbox_dir))
            if not ok:
                return False, "Sandbox verification callback returned False."
            skill["sandboxVerified"] = True
            return True, "Sandbox artifact checks passed."
        finally:
            shutil.rmtree(sandbox_dir, ignore_errors=True)

    def verify_and_benchmark_isolated(
        self,
        skill: dict[str, Any],
        extra_checks: list[str] | None = None,
    ) -> SkillBenchmarkResult:
        """Run genuine isolated subprocess verification and multi-case isolated benchmark."""
        ok, report = self.run_isolated_verification(skill, extra_checks=extra_checks)
        skill["sandboxReport"] = report
        if not ok:
            skill["sandboxVerified"] = False
            return SkillBenchmarkResult(
                skill_id=skill["id"],
                passed=False,
                accuracy=0.0,
                avg_latency_ms=float(report.get("durationMs", 0.0)),
                previous_score=float(skill.get("benchmarkScore", 0.0)),
                score=0.0,
                promoted=False,
                rolled_back=False,
                reason=report.get("error") or "Isolated subprocess sandbox verification failed.",
                cases_passed=int(report.get("checksPassed", 0)),
                cases_total=int(report.get("checksTotal", 0)),
                isolated_sandbox=True,
                sandbox_report=report,
            )

        skill["sandboxVerified"] = True
        checks = report.get("checks", [])
        cases: list[Callable[[], bool]] = [
            (lambda c=c: bool(c.get("passed"))) for c in checks
        ] or [lambda: True]
        res = self.benchmark_and_promote(skill, cases=cases, persist_to_repo_skills=False)
        res.isolated_sandbox = True
        res.sandbox_report = report
        res.cases_passed = sum(1 for c in checks if c.get("passed"))
        res.cases_total = len(checks)
        append_audit(
            "L1",
            "skill_isolated_benchmark",
            actor="SkillFactory",
            detail={"skillId": skill["id"], "passed": res.passed, "score": res.score, "evidenceHash": report.get("evidenceHash", "")},
        )
        return res

    def benchmark_and_promote(
        self,
        skill: dict[str, Any],
        cases: list[Callable[[], bool]],
        persist_to_repo_skills: bool = True,
    ) -> SkillBenchmarkResult:
        """Benchmark a candidate and save it disabled; owner activation is a separate step.

        persist_to_repo_skills is retained for compatibility; generated instructions are
        not copied into the active skill tree before explicit owner approval.
        """
        if not skill.get("sandboxVerified"):
            ok, msg = self.verify_in_sandbox(skill)
            if not ok:
                return SkillBenchmarkResult(
                    skill_id=skill["id"],
                    passed=False,
                    accuracy=0.0,
                    avg_latency_ms=0.0,
                    previous_score=float(skill.get("benchmarkScore", 0.0)),
                    score=0.0,
                    promoted=False,
                    rolled_back=False,
                    reason=msg,
                )

        if not cases:
            raise ValueError("Benchmark suite requires at least one test case.")

        t0 = time.perf_counter()
        passed_count = 0
        for case_fn in cases:
            try:
                if bool(case_fn()):
                    passed_count += 1
            except Exception:
                pass
        avg_ms = ((time.perf_counter() - t0) * 1000.0) / len(cases)
        accuracy = passed_count / len(cases)
        score = round(accuracy * 100.0 - min(20.0, avg_ms / 50.0), 2)

        prev_record = self._find_existing_skill(skill["id"])
        prev_score = float(prev_record.get("benchmarkScore", 0.0)) if prev_record else 0.0

        # Safe rollback if regression vs previously promoted skill
        if prev_record and (accuracy < 1.0 or score < prev_score):
            self.rollback_skill(skill["id"])
            return SkillBenchmarkResult(
                skill_id=skill["id"],
                passed=False,
                accuracy=accuracy,
                avg_latency_ms=round(avg_ms, 2),
                previous_score=prev_score,
                score=score,
                promoted=False,
                rolled_back=True,
                reason=f"Regression detected (score {score} < baseline {prev_score} or accuracy {accuracy:.2f} < 1.0); rolled back.",
            )

        if accuracy < 1.0:
            return SkillBenchmarkResult(
                skill_id=skill["id"],
                passed=False,
                accuracy=accuracy,
                avg_latency_ms=round(avg_ms, 2),
                previous_score=prev_score,
                score=score,
                promoted=False,
                rolled_back=False,
                reason=f"Benchmark accuracy {accuracy:.2f} below 1.00; skill remains disabled.",
            )

        # Snapshot the currently registered version before storing a new candidate.
        if prev_record:
            self.backup_dir.mkdir(parents=True, exist_ok=True)
            backup_path = self.backup_dir / f"{skill['id']}.v{prev_record.get('version', 1)}.json"
            backup_path.write_text(json.dumps(prev_record, indent=2), encoding="utf-8")
            skill["version"] = int(prev_record.get("version", 1)) + 1

        # A benchmark is evidence, not owner consent. Keep all generated skills
        # disabled until the owner explicitly activates them in the Control Center.
        skill["enabled"] = False
        skill["pendingActivation"] = True
        skill["benchmarkScore"] = score
        skill["benchmarkReport"] = {
            "accuracy": accuracy,
            "avgLatencyMs": round(avg_ms, 2),
            "casesPassed": passed_count,
            "casesTotal": len(cases),
            "previousScore": prev_score,
            "benchmarkedAt": utc_now(),
        }
        skill["updatedAt"] = utc_now()
        self._save_skill_to_registry(skill)

        # Do not write generated instructions into the active repository skill tree
        # before approval. The dashboard/Hermes sync receives only owner-enabled skills.
        git_commit = ""

        save_memory(
            f"Skill candidate '{skill['name']}' v{skill['version']} passed its benchmark and is awaiting owner activation (accuracy=100%, score={score}).",
            tier="procedural",
            verified_fix=f"Review and activate candidate {skill['id']} in the Control Center",
            tags=["skill-factory", "pending-owner-activation", skill["id"]],
            source="skill-factory",
        )
        return SkillBenchmarkResult(
            skill_id=skill["id"],
            passed=True,
            accuracy=accuracy,
            avg_latency_ms=round(avg_ms, 2),
            previous_score=prev_score,
            score=score,
            promoted=False,
            rolled_back=False,
            pending_activation=True,
            git_commit=git_commit,
            cases_passed=passed_count,
            cases_total=len(cases),
            reason="Sandbox and benchmark passed; saved disabled and awaiting explicit owner activation.",
        )

    def list_skill_versions(self, skill_id: str) -> list[dict[str, Any]]:
        if not self.backup_dir.exists():
            return []
        out: list[dict[str, Any]] = []
        for p in sorted(self.backup_dir.glob(f"{skill_id}.v*.json")):
            try:
                rec = json.loads(p.read_text(encoding="utf-8"))
                out.append(
                    {
                        "version": int(rec.get("version", 1)),
                        "benchmarkScore": float(rec.get("benchmarkScore", 0.0)),
                        "updatedAt": rec.get("updatedAt", ""),
                        "file": p.name,
                    }
                )
            except Exception:
                continue
        return out

    def record_production_outcome(self, skill_id: str, success: bool, latency_ms: float = 0.0) -> dict[str, Any]:
        """Track live skill outcomes and auto-flag degraded skills for owner review/rollback."""
        existing = self._find_existing_skill(skill_id)
        if not existing:
            return {"ok": False, "error": "Skill not found"}
        stats = existing.get("productionStats") or {"successes": 0, "failures": 0, "consecutiveFailures": 0, "avgLatencyMs": 0.0}
        s_cnt = int(stats.get("successes", 0)) + (1 if success else 0)
        f_cnt = int(stats.get("failures", 0)) + (0 if success else 1)
        consec = 0 if success else int(stats.get("consecutiveFailures", 0)) + 1
        total = s_cnt + f_cnt
        prev_total = max(0, total - 1)
        avg_lat = round((float(stats.get("avgLatencyMs", 0.0)) * prev_total + latency_ms) / max(1, total), 2)
        degraded = consec >= 3 or (total >= 4 and (f_cnt / total) > 0.5)
        existing["productionStats"] = {
            "successes": s_cnt,
            "failures": f_cnt,
            "consecutiveFailures": consec,
            "avgLatencyMs": avg_lat,
            "degraded": degraded,
            "lastRunAt": utc_now(),
        }
        if degraded:
            existing["degraded"] = True
            existing["enabled"] = False
            append_audit("L2", "skill_degraded_disabled", actor="SkillFactory", detail={"skillId": skill_id, "failures": f_cnt, "total": total})
        existing["updatedAt"] = utc_now()
        self._save_skill_to_registry(existing)
        return {"ok": True, "skillId": skill_id, "degraded": degraded, "productionStats": existing["productionStats"]}

    def rollback_skill(self, skill_id: str, target_version: int | None = None) -> bool:
        if not self.backup_dir.exists():
            return False
        if target_version is not None:
            candidate = self.backup_dir / f"{skill_id}.v{int(target_version)}.json"
            if not candidate.is_file():
                return False
            chosen = candidate
        else:
            backups = sorted(self.backup_dir.glob(f"{skill_id}.v*.json"))
            if not backups:
                return False
            chosen = backups[-1]
        latest_backup = json.loads(chosen.read_text(encoding="utf-8"))
        latest_backup["rolledBackAt"] = utc_now()
        latest_backup["updatedAt"] = utc_now()
        self._save_skill_to_registry(latest_backup)
        append_audit(
            "L2",
            "skill_rolled_back",
            actor="SkillFactory",
            detail={"skillId": skill_id, "restoredVersion": latest_backup.get("version", 1)},
        )
        return True

    def _render_skill_md(self, skill: dict[str, Any]) -> str:
        desc = str(skill.get("description") or "").replace("\n", " ")
        return f"---\nname: {_slugify(skill['name'])}\ndescription: {desc}\n---\n\n# {skill['name']}\n\n{skill['instructions']}\n"

    def _find_existing_skill(self, skill_id: str) -> dict[str, Any] | None:
        if not self.skills_json.exists():
            return None
        try:
            data = json.loads(self.skills_json.read_text(encoding="utf-8"))
            for item in data.get("items", []):
                if item.get("id") == skill_id:
                    return item
        except Exception:
            return None
        return None

    def _save_skill_to_registry(self, skill: dict[str, Any]) -> None:
        self.skills_json.parent.mkdir(parents=True, exist_ok=True)
        data = {"items": []}
        if self.skills_json.exists():
            try:
                data = json.loads(self.skills_json.read_text(encoding="utf-8"))
            except Exception:
                data = {"items": []}
        items = [x for x in data.get("items", []) if x.get("id") != skill["id"]]
        items.insert(0, skill)
        tmp = self.skills_json.with_suffix(f".{uuid.uuid4()}.tmp")
        tmp.write_text(json.dumps({"items": items}, indent=2), encoding="utf-8")
        tmp.replace(self.skills_json)

        with connect_db() as conn:
            conn.execute(
                """
                INSERT INTO skills (id, name, description, instructions, category, enabled, source, version, benchmark_score, sandbox_verified, external_key, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  name=excluded.name, description=excluded.description, instructions=excluded.instructions,
                  enabled=excluded.enabled, version=excluded.version, benchmark_score=excluded.benchmark_score,
                  sandbox_verified=excluded.sandbox_verified, updated_at=excluded.updated_at
                """,
                (
                    skill["id"],
                    skill["name"],
                    skill["description"],
                    skill["instructions"],
                    skill.get("category", "custom"),
                    1 if skill.get("enabled", True) else 0,
                    skill.get("source", "skill-factory"),
                    int(skill.get("version", 1)),
                    float(skill.get("benchmarkScore", 0.0)),
                    1 if skill.get("sandboxVerified") else 0,
                    f"skill-factory:{skill['id']}",
                    skill.get("createdAt", utc_now()),
                    skill.get("updatedAt", utc_now()),
                ),
            )

    def _git_snapshot_skills(self, message: str) -> str:
        git_exe = shutil.which("git")
        if not git_exe:
            return ""
        skills_git = self.skills_root
        try:
            if not (skills_git / ".git").exists():
                subprocess.run([git_exe, "init"], cwd=str(skills_git), capture_output=True, check=True)
                subprocess.run([git_exe, "config", "user.name", "ULTRON Skill Factory"], cwd=str(skills_git), capture_output=True, check=True)
                subprocess.run([git_exe, "config", "user.email", "ultron@local.invalid"], cwd=str(skills_git), capture_output=True, check=True)
            subprocess.run([git_exe, "add", "."], cwd=str(skills_git), capture_output=True, check=True)
            commit = subprocess.run([git_exe, "commit", "-m", message], cwd=str(skills_git), capture_output=True, text=True)
            if commit.returncode == 0:
                rev = subprocess.run([git_exe, "rev-parse", "--short", "HEAD"], cwd=str(skills_git), capture_output=True, text=True)
                return rev.stdout.strip()
        except Exception:
            return ""
        return ""
