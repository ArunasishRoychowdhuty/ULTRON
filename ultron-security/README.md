# ULTRON Local Security

ULTRON runs on 127.0.0.1 and stores private runtime data under %LOCALAPPDATA%\ULTRON.

- Cloud API keys are encrypted using Windows DPAPI for the current Windows user.
- Local model requests use the configured loopback endpoint.
- The model cannot execute arbitrary shell or administrator commands.
- Desktop tools are allowlisted.
- Project file changes are staged and require an owner approval click.
- Model-generated skill proposals remain disabled until the owner enables them.

The current build is a single-user local prototype. It is not intended to be exposed to the LAN or Internet. Do not load sensitive workspaces until a stronger OS-level sandbox and local authentication are added.
