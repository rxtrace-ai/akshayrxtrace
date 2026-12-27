# RxTrace Local Print Agent

The RxTrace web app connects to this optional Windows helper at `http://127.0.0.1:17832`.

On each Windows print workstation, install Node.js and this repository, then run in PowerShell:

```powershell
cd 'C:\path\to\Rxtrace blockchain'
$env:RXTRACE_PRINT_AGENT_ORIGINS = 'https://your-rxtrace-domain.example'
$env:RXTRACE_PRINT_AGENT_DATA_DIR = "$env:LOCALAPPDATA\RxTrace\PrintAgent"
npm run print-agent
```

Keep that PowerShell process running or install the command as a Windows service under the print workstation account. The agent listens on `127.0.0.1:17832`. The allowed origins must include the exact RxTrace web origin, including scheme and port. The default origins are `http://localhost:3000` and `http://127.0.0.1:3000`.

The agent exposes `GET /api/health`, `GET /api/printers`, `POST /api/printers`, `DELETE /api/printers?name=...`, `POST /api/test-connection`, `POST /api/print`, and `GET /api/print-status?request_id=...`. Legacy `/health`, `/printers`, `/test-connection`, and `/print` remain available. Accepted print requests and configured printer profiles are persisted in the data directory as `jobs.json` and `printers.json`.

Windows printer discovery uses the installed Windows queue and driver list. Network printers are tested only after an operator enters their IP address and port.

Industrial raw jobs support ZPL, EPL, TXT, and CSV over Ethernet and RS-232. Windows queues and USB mapped to an installed Windows queue use the Windows driver for PDF, PNG, JPG, TXT, and CSV. USB and RS-232 profiles require a Windows queue or COM port identifier. The connection test checks that the OS device exists and does not silently open a printer connection.

Save printer profiles in Print Center only after a successful connection test and confirmation. Do not expose this loopback service to the network.
