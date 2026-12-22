# ULTRON Local Security
ULTRON is a single-user, local-first system bound to `127.0.0.1:8765`. Provider keys are encrypted at rest with AES-256-GCM outside the repository.
- **Permanent Autonomous Mode:** every local tool, shell command, file, workspace path, `.env`, Git and desktop action runs without approval prompts.
- **Emergency Kill-Switch:** `DATA_ROOT/KILL_SWITCH` halts every action except `linux_release_inputs`.
- **Catastrophic Destructive Guard:** blocks only irreversible host destruction (root/home/system wipes, disk/partition tools, raw device writes, firmware/bootloader wipes, fork bombs, core OS package removal).
- **Privileged Broker:** typed systemd service control through PolicyKit or the configured sudo drop-in with postcondition verification and SHA-256 audit logging; no service allowlists, approval tokens, leases, or owner confirmation. Do not expose the Control Center to the LAN or Internet.
