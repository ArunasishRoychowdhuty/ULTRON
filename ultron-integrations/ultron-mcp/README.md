# MCP Integration

## Engineering server

The assistant runtime should register one local stdio server named `ultron_engineering`.

PowerShell command:

```powershell
$node = "C:\Program Files\nodejs\node.exe"
$bridge = Join-Path $env:USERPROFILE "ULTRON\ultron-engines\ultron-code-engine\mcp-server.mjs"
hermes mcp add ultron_engineering --command $node --args $bridge
```

Enable the discovered ULTRON tools when prompted. Then verify:

```powershell
hermes mcp list
hermes mcp test ultron_engineering
```

Expected exposed tools:
- `engineering_status`
- `engineering_inspect`

Do not register old vendor-named bridge keys. Do not enable write tools: none are implemented by this bridge.

## Troubleshooting

- Confirm Node.js is installed and the bridge path exists.
- Confirm the engineering CLI is installed in its vendor-managed path.
- Run the test from the same Windows account that owns both runtime installations.
- If a server entry is stale, remove it with the assistant runtime's MCP CLI and add `ultron_engineering` again.
- Never paste API keys, bot tokens or full runtime configuration files into logs or chat.
