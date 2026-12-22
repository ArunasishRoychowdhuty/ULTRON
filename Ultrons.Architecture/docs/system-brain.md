# ULTRON System Brain — Persistent Architecture Graph

## Purpose

ULTRON now maintains a persistent, machine-readable map of its own project. The map helps the orchestrator retrieve subsystem notes, entry points, tool capabilities and dependency relationships before it asks an agent to inspect source code.

## Storage

The graph is stored outside the source tree under the per-user ULTRON data directory:

- `%LOCALAPPDATA%\ULTRON\knowledge\system-graph.json` — structured nodes, notes and dependency edges
- `%LOCALAPPDATA%\ULTRON\knowledge\system-graph.svg` — graphical subsystem architecture
- `%LOCALAPPDATA%\ULTRON\knowledge\system-notes.md` — readable subsystem notes

## Runtime integration

- `Ultrons.Brain/knowledge/system-graph.mjs` builds, refreshes and searches the graph.
- `Ultrons.Brain/runtime/gateway.mjs` refreshes the graph during startup when source metadata changes.
- `Ultrons.Brain/orchestrator/agents.mjs` adds only a small number of task-relevant notes to the model context.
- `Ultrons.Execution/tools/tools.mjs` exposes `system_graph_status`, `system_graph_search` and `system_graph_rebuild`.
- Local API endpoints:
  - `GET /api/brain/system-graph`
  - `GET /api/brain/system-graph.svg`
  - `GET /api/brain/system-graph/search?q=windows%20desktop`

## Indexing rules

The index scans allowlisted source and documentation under apps, core, engines, integrations, scripts, skills, tests, docs and config. It skips dependency folders, build outputs, logs, backups, workspaces, Ultrons.Runtime/storage/runtime state, symbolic links, secret-like filenames and files larger than 1.5 MB. It stores paths, metadata, tags, tool names and import relationships; it does not copy source-file bodies or credentials into the graph.

It checks source metadata at startup and at most once per minute during graph searches. If the file manifest changes, it rebuilds the graph. Explicit rebuild is also available through the registered tool.

## Trust and limitations

The graph is a structural index, not a source-of-truth replacement and not an authorization system. Import relationships are inferred from static imports and includes; dynamic loading, reflection, runtime registrations and OS state may not be fully represented. Agents must open the referenced source, validate the current process/window/service state and follow the v3 policy model (Emergency Kill-Switch + Catastrophic Destructive Guard) before taking actions.

The graph improves repeated lookup and task-context selection. It does not make Windows APIs, model inference, screenshot capture or external services intrinsically faster.

## Current integration test

The graph test checks that source files and dependency links are indexed, Mirage and Windows queries retrieve expected subsystem notes, the SVG renders, and the three graph tools are registered.
