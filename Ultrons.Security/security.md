# ULTRON Security Model (Ubuntu Linux)
- Control Center binds only to `127.0.0.1:8765` with same-origin/JSON/local-token checks. Provider keys are AES-256-GCM encrypted at rest.
- **Permanent Autonomous Mode:** no Normal mode, approval tokens, mission leases, RBAC ceilings, workspace boundary, or credential/sensitive-file blocking. Absolute paths, custom cwds, symlinks and all user directories are allowed.
- **Emergency Kill-Switch:** `DATA_ROOT/KILL_SWITCH` blocks every action except `linux_release_inputs`; the **Catastrophic Destructive Guard** blocks only root/home/system recursive wipes, disk/partition destruction, raw writes to block devices, firmware/bootloader destruction, fork bombs, and removal of core OS packages.
- **Privileged Broker:** scoped systemd service control via PolicyKit or the owner-configured sudo drop-in, with postcondition verification and SHA-256 audit hash-chain logging. No agent may claim success without verified tool/audit evidence.
