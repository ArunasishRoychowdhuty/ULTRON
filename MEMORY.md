

## Deployment status — 2026-11-30
- Self-improvement/adaptive-recovery source changes saved and targeted tests pass. Current Control Center health was OK, but source reload did not complete: current non-elevated shell received Access Denied stopping the existing port-8765 Node listener; the old PID file is absent and process command line is unreadable. New modules may not be loaded until an owner-approved elevated stop/restart or reboot. Keep Control Center at Limited interactive integrity; do not run the full UI elevated.
