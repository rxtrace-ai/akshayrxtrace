# RxTrace Local Print Agent

The RxTrace web app connects to this optional Windows helper at `http://127.0.0.1:17832`.

Start it from the repository with `npm run print-agent`. It exposes `/api/health`, `/api/printers`, `/test-connection`, and `/print`; the legacy `/health` and `/printers` routes remain available. It binds only to loopback and allows browser requests only from configured origins. Set `RXTRACE_PRINT_AGENT_ORIGINS` to a comma separated list that includes the RxTrace web app origin (for example, `https://rxtrace.example`). The default origins are `http://localhost:3000` and `http://127.0.0.1:3000`. Windows printer discovery uses the installed Windows queue and driver list. Network printers are tested only after an operator enters their IP address and port.

Industrial raw jobs support ZPL, EPL, TXT, and CSV over Ethernet and RS-232. Windows queues and USB mapped to an installed Windows queue use the Windows driver for PDF, PNG, JPG, TXT, and CSV. USB and RS-232 profiles require a Windows queue or COM port identifier. The connection test checks that the OS device exists and does not silently open a printer connection.

Save printer profiles in Print Center only after a successful connection test and confirmation. Do not expose this loopback service to the network.
