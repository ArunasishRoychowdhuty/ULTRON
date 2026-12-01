# Storage Policy

The source repository must not contain live user memory or credentials.

The Control Center's live state is stored under `%LOCALAPPDATA%\ULTRON`:
- memory and skills;
- tasks and events;
- pending/approved file proposals;
- Local/Cloud provider configuration.

Engineering inspection scratch copies are created under `ultron-workspaces/scratch/` and deleted after each inspection. Approved user projects stay under `ultron-workspaces/projects/`.
