# RxTrace Local Line Agent

The Local Line Agent runs on the customer’s production computer. RxTrace Cloud manages configuration, jobs, audit and synchronization. The agent communicates with local hardware and keeps already-loaded jobs and event uploads available during temporary internet loss.

```text
RxTrace Cloud ⇄ signed HTTPS sync ⇄ RxTrace Local Line Agent → local devices
```

The agent binds to `127.0.0.1` and does not expose a printer, PLC or reject mechanism to the public internet. It does not contain a Supabase service key or database credential. Pairing creates an agent token on the workstation; RxTrace stores only its SHA-256 hash. The token is kept in the agent data directory and is never returned by an agent endpoint.

## Install and run on Windows

For a workstation install, download **RxTrace-Line-Agent-Setup.exe** from Hardware Integration and run it as the Windows account that owns the printer queues. The setup bundles Node.js 24.x, asks for the exact RxTrace dashboard origin, starts the agent for the current Windows user, and preserves its local data during an upgrade. A separate Node.js or npm installation is not required for this packaged setup.

The installer keeps app files in `%LOCALAPPDATA%\Programs\RxTrace\LineAgent` and persistent agent data in `%LOCALAPPDATA%\RxTrace\LineAgent`. If an existing agent already uses the documented data directory or the legacy `%USERPROFILE%\.rxtrace-line-agent` directory, setup reuses that directory so pairing and pending events remain available.

Install Node.js 24 and check out the RxTrace app on the production workstation. Set the exact dashboard origin and a user-owned data directory before starting the service:

```powershell
$env:RXTRACE_LINE_AGENT_ORIGINS = 'https://your-rxtrace-domain.example'
$env:RXTRACE_LINE_AGENT_DATA_DIR = "$env:LOCALAPPDATA\RxTrace\LineAgent"
npm run line-agent
```

The `print-agent` script is an alias for the same Local Line Agent. The default local URL is `http://127.0.0.1:17832`. Do not set an allowed origin to `*` and do not bind the agent to a LAN interface.

For a service installation, install NSSM on the workstation, set `NSSM_PATH` to its executable, and run `npm run line-agent:install-service` from an elevated PowerShell window. Configure the Windows service to run as the workstation account that owns the printer queues. For a user-session startup task, run `npm run line-agent:install-startup`; this starts the agent when that Windows account signs in. The process handles normal stop signals, persists its event queue before shutdown, and can be configured by the service manager to restart after a crash.

## Pair a production line

1. Apply the Phase 6.1 migration.
2. In RxTrace, open **Hardware Integration** and select the current plant and line.
3. Choose **Connect Agent**. The dashboard creates and submits a one-time pairing code directly to the local agent; normal users do not need to copy or view it. Pairing is performed over HTTPS to that dashboard’s exact origin.
4. The agent is assigned to the company, plant and production line encoded in the pairing code. It stores an installation ID and random token locally. A code can be redeemed only once.

Company and line scope comes from the authenticated RxTrace session. The agent cannot choose or change its tenant scope after pairing.

## Operating modes

- **Manual:** RxTrace downloads PDF, PNG, ZPL, EPL, TXT or CSV output. The operator prints it and scans the applied code.
- **Semi-automatic:** the agent sends a loaded print job to a Windows queue, USB-mapped queue, Ethernet printer or RS-232 printer. Scanner events synchronize when cloud access is available. Operators handle rejects.
- **Fully connected:** configured adapters exchange scanner, PLC, sensor, encoder, reject and aggregation events through the agent. Device-specific PLC and reject behavior requires a matching adapter. Generic adapters return a clear unconfigured or model-protocol status.

## Adapter framework and device discovery

`adapters.mjs` defines the hardware adapter contract: `discover`, `connect`, `disconnect`, `getStatus`, `testConnection`, `print`, `scan`, `readInput`, `writeOutput`, `start`, `stop`, `reset`, `getCapabilities` and `getDiagnostics`. Device status includes detected, configured and tested-connected flags, scope, ID, manufacturer, model, connection type, firmware, supported formats, last-seen time, error code and a friendly error.

Windows printer queues are discovered through the installed Windows driver list. Discovery is read-only: it does not print, poll a PLC, read a sensor, scan a barcode or actuate a rejector. Line-scoped local device profiles can be registered or updated using `POST /api/devices`; updates include manufacturer, model, protocol, connection details and category parameters. The same POST endpoint accepts `action: "set_enabled"` to enable or disable a saved profile. `POST /api/device-test` runs a read-only queue or TCP reachability check for supported printer connections. TCP reachability is reported as a transport check and sends no printer data. Other categories remain **Not configured** until a model-specific adapter exists. Set `RXTRACE_AGENT_SIMULATOR=1` to expose a label printer, USB scanner, PLC, sensor, encoder, rejector and HMI simulator for foundation work. Simulator results are marked as simulated and are not reported as real hardware.

CIJ and TIJ devices use generic adapter slots. When their protocol is not configured, the agent returns **Model protocol required** and does not claim a live connection. Manual file output remains available. A customer-specific model/protocol adapter can be added after the printer make, model and protocol are known.

## Local API

All endpoints are loopback-only and apply the exact-origin allowlist.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Agent health |
| `GET /api/status` | Pairing, scope, cloud and queued-event status (no token) |
| `POST /api/sync` | Retry pending signed uploads |
| `POST /api/unpair` | Clear local credentials when no events are waiting |
| `GET /api/devices` | Discovered and configured device inventory |
| `POST /api/devices/discover` | Safely list Windows queues and sync detected queue details when paired |
| `POST /api/devices` | Save or update a scoped device profile |
| `GET /api/device-status?device_id=...` | Device status |
| `POST /api/device-test` | Run an explicit read-only connection test where supported |
| `POST /api/jobs` | Send a loaded print job; supports the existing Print Center formats |
| `POST /api/scan-events` | Queue scan and verification events |
| `POST /api/aggregation-events` | Queue accepted aggregation events |
| `POST /api/plc/input` | Read through a configured PLC/gateway adapter |
| `POST /api/plc/output` | Write a confirmed output through an adapter |
| `POST /api/reject` | Send a confirmed local reject command through an adapter |
| `GET /api/events` | Local event queue and job history |
| `GET /api/logs` | Recent local agent logs |

Legacy Print Center endpoints (`/api/printers`, `/api/print`, `/api/print-status` and `/api/test-connection`) remain available.

## Offline operation and synchronization

Print data already loaded on the workstation can be sent to a local printer while RxTrace Cloud is unavailable. Scan, device, print, PLC and reject events are written to `events.json` first. The agent retries a signed HTTPS upload with bounded exponential backoff and removes entries only after RxTrace acknowledges their event IDs. Cloud insertions are idempotent per agent and event ID; accepted events are added to append-only Phase 4.4 audit reporting.

Pairing, new cloud jobs, profile changes that require cloud authorization, and cloud reports need an internet connection. The dashboard displays a clear offline or pending-sync state. It does not silently claim a cloud operation succeeded.

Local files include `agent.json`, `devices.json`, `printers.json`, `jobs.json`, `events.json`, `event-identities.json` and `agent.log`. Keep the data directory on the production computer, restrict it to the Windows service account, and include it in the site’s protected backup policy. Do not copy it into public artifacts or source control.
