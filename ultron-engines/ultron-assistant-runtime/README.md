# Assistant Runtime

This module defines how ULTRON uses its primary conversational runtime.

## Responsibilities

- Receive general user requests.
- Maintain its native assistant memory and skill workflow.
- Use ULTRON's registered MCP tools when a task needs the Engineering Engine.
- Apply the delegation policy in `ultron-skills/engineering/SKILL.md`.
- Keep user credentials inside local runtime setup; never store them in this folder.

## Installation boundary

The executable and vendor-managed runtime files live outside this repository under the current user's LocalAppData. This folder contains only ULTRON-owned policy and integration documentation. Do not move or rename the installed runtime itself.

## Current status

The runtime is installed. MCP server `ultron_engineering` is registered and enabled with two tools. The MCP connection test succeeded. The ULTRON engineering skill is installed in the runtime's user skill directory; open a new session or reload skills before using the updated instructions.
