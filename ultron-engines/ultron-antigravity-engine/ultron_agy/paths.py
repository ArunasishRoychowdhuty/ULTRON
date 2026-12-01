from __future__ import annotations

import os
from pathlib import Path


def get_app_root() -> Path:
    env_root = os.environ.get("ULTRON_APP_ROOT")
    if env_root:
        return Path(env_root).resolve()
    return Path(__file__).resolve().parents[3]


def get_data_root() -> Path:
    env_data = os.environ.get("ULTRON_DATA_DIR")
    if env_data:
        return Path(env_data).resolve()
    local_app = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    return Path(local_app) / "ULTRON"


def get_db_path() -> Path:
    return get_data_root() / "ultron.db"


def get_kill_switch_path() -> Path:
    return get_data_root() / "KILL_SWITCH"


def get_locks_dir() -> Path:
    return get_data_root() / "locks"


def get_agy_sessions_dir() -> Path:
    return get_data_root() / "agy-sessions"


def get_workspaces_root() -> Path:
    return get_app_root() / "ultron-workspaces" / "projects"


def get_scratch_root() -> Path:
    return get_app_root() / "ultron-workspaces" / "scratch"


def get_skills_root() -> Path:
    return get_app_root() / "ultron-skills"


def get_win_agent_exe() -> Path:
    env_exe = os.environ.get("ULTRON_WIN_AGENT_EXE")
    if env_exe:
        return Path(env_exe).resolve()
    return get_app_root() / "ultron-engines" / "ultron-windows-native" / "build" / "ultron_win_agent.exe"


def get_mcp_bridge_path() -> Path:
    return get_app_root() / "ultron-engines" / "ultron-code-engine" / "mcp-server.mjs"
