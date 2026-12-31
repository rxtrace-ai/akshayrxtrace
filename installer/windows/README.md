# RxTrace Windows Local Line Agent installer

This directory builds the per-user x64 setup package at `public/downloads/RxTrace-Line-Agent-Setup.exe`. The package contains the existing Local Line Agent modules, the Node.js 24.24.0 x64 executable and its license, plus command-script setup/uninstall wrappers and a Node watchdog. It does not include application environment files, cloud credentials, pairing tokens or customer records.

## Build

Build on Windows x64 with Node.js 24.24.0 x64 and the Windows IExpress utility available:

```text
node installer/windows/build-installer.mjs
```

The version pins are in `release.json`. The script checks the bundled runtime version, stages only listed source inputs with normalized timestamps, builds the self-extracting setup with IExpress, and writes `public/downloads/windows-agent-release.json` with the file size and SHA-256 digest. The UI release endpoint verifies the artifact against that manifest before it exposes a download button. IExpress adds build-time metadata to its outer stub, so the manifest checksum is authoritative for each built artifact and the `.exe` bytes are not identical across repeated builds on this host.

## Customer install behavior

- The setup is per-user and does not ask for administrator rights. It asks for one exact RxTrace dashboard origin; production origins must use HTTPS, while HTTP is accepted only for localhost development.
- Customers do not need Git, Node.js, npm or PowerShell installed separately, and no shell commands are part of setup. Existing Windows printer discovery and print adapters still use the Windows in-box `powershell.exe`; they need that optional Windows component enabled.
- The agent listens on `127.0.0.1:17832`. Its CORS allowlist contains only the entered origin.
- App files live in `%LOCALAPPDATA%\Programs\RxTrace\LineAgent`. Persistent agent data defaults to `%LOCALAPPDATA%\RxTrace\LineAgent`; on first setup the installer reuses the prior documented data directory or the legacy `%USERPROFILE%\.rxtrace-line-agent` directory when it already has agent data.
- The data directory stays outside the app folder and receives an ACL for the current Windows user and SYSTEM. Setup does not overwrite it during an upgrade.
- A per-user Windows sign-in Run entry starts a minimized watchdog. The watchdog restarts a crashed agent after five seconds and writes supervisor output to `installer-watchdog.log` in the persistent data directory.
- Windows “Apps and features” uninstall removes app files and startup registration. It keeps pairing, settings, logs and queued events by default; the interactive uninstaller offers an explicit data deletion choice.
- Upgrades stage new app files, stop the managed agent, swap app directories, check the new agent health/version, and roll back to the previous app folder if startup fails. The data directory is never part of this swap.

## Windows lifecycle test

Run the test on a Windows x64 workstation after building the setup:

```text
node installer/windows/test-lifecycle.mjs
```

It extracts the actual `.exe` in quiet mode, then runs its packaged setup and uninstall commands against a temporary install and data directory. It saves/restores the current user's existing startup registry value and uses a local synthetic RxTrace pairing endpoint. The suite checks fresh install/startup, pairing, watchdog recovery, upgrade preservation and safe uninstall. It leaves no test customer data or app files behind.

The setup is currently unsigned. Windows SmartScreen or organizational application control may ask the user or administrator to approve the file.
