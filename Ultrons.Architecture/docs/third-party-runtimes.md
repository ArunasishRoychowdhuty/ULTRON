# Third-Party Runtime Notes

This file records operational facts that cannot be hidden by renaming internal folders.

- The primary assistant runtime is installed under `%LOCALAPPDATA%\hermes\`. It is a separately maintained third-party runtime. ULTRON keeps its project integration under `Ultrons.Execution/engines/assistant-runtime/`.
- The specialist engineering CLI is installed under `%USERPROFILE%\.local\share\prime-agent\prime-agent.exe`. ULTRON keeps its adapter under `Ultrons.Execution/engines/code-engine/`.
- Do not rename, move or manually edit vendor-managed executable/package directories. Their own updaters expect the original paths.
- The project-facing names, MCP server key, exposed tool names, skills and folder names are ULTRON-owned.
- Never commit external runtime configuration files; they may contain endpoints, tokens or account metadata.
