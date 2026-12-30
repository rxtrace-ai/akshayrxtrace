"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type TraceCounts = {
  units_in_box?: number;
  boxes_in_carton?: number;
  cartons_in_pallet?: number;
  units_in_carton?: number;
  boxes_in_pallet?: number;
  units_in_pallet?: number;
};

type SearchResponse = {
  type: "UNIT" | "BOX" | "CARTON" | "PALLET";
  serial?: string;
  box_sscc?: string;
  carton_sscc?: string;
  pallet_sscc?: string;
  counts?: TraceCounts;
  hierarchy?: { unit?: any; box?: any; carton?: any; pallet?: any; boxes?: any[]; cartons?: any[]; units?: any[] };
  product?: { sku_code?: string | null; gtin?: string | null; batch?: string | null; expiry?: string | null };
  operational_context?: { company?: string | null; plant?: string | null; production_line?: string | null };
  ssccs?: Array<{ value: string; ai00: string }>;
  timeline?: Array<{ id: string; event_type: string; event_time: string; created_by?: string; request_id?: string; payload?: Record<string, any> }>;
  shipments?: Array<{ id: string; shipment_number: string; status: string; destination_name: string }>;
};

const SEARCH_TYPES = ["UNIT", "BOX", "CARTON", "PALLET"] as const;

function isSearchResponse(value: unknown): value is SearchResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    SEARCH_TYPES.includes(value.type as (typeof SEARCH_TYPES)[number])
  );
}

function responseErrorMessage(payload: any, status: number, searchedCode: string): string {
  const code = payload?.error?.code;
  const message = payload?.error?.message;

  if (status === 401 || status === 403) {
    return typeof message === "string" && message.trim()
      ? message
      : "Authentication failed. Please sign in again.";
  }
  if (status === 404) {
    const normalized = searchedCode.trim();
    const isSscc = /^\d{18}$/.test(normalized) || /^\(00\)\d{18}$/.test(normalized) || /^00\d{18}$/.test(normalized);
    return isSscc ? "SSCC not found. Create a new SSCC only from SSCC Generation." : (typeof code === "string" && code ? `${code}: ${message || "Code not found."}` : "CODE_NOT_FOUND: Code not found.");
  }
  if (status >= 500) {
    return typeof message === "string" && message.trim()
      ? message
      : "The search service encountered an error. Please try again.";
  }
  if (typeof message === "string" && message.trim()) return message;
  return typeof payload?.error === "string" && payload.error.trim()
    ? payload.error
    : "Search failed. Please check the code and try again.";
}

function traceSource(event: { payload?: Record<string, any>; request_id?: string }) {
  const requestId = String(event.payload?.['rxtrace:requestId'] || event.request_id || '');
  return requestId.startsWith('csv:') ? 'CSV' : requestId.startsWith('quantity:') ? 'Quantity Assignment' : 'Scan';
}

function HierarchyCard({
  title,
  identifier,
  highlight,
}: {
  title: string;
  identifier?: string | null;
  highlight?: boolean;
}) {
  return (
    <div
      className={`bg-white border rounded-xl shadow-sm p-5 w-full max-w-md ${
        highlight ? "border-blue-400" : ""
      }`}
    >
      <div className="text-sm font-semibold text-gray-600">
        {title}
        {highlight ? (
          <span className="ml-2 text-xs text-blue-600">MATCH</span>
        ) : null}
      </div>

      <div className="font-mono text-lg mt-2 break-all">
        {identifier || "-"}
      </div>
    </div>
  );
}

export default function Page() {
  const [code, setCode] = useState("");
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const autoSearchStarted = useRef(false);

  const chain = useMemo(() => {
    if (!result) return null;
    return [
      { key: "UNIT", label: "Unit", value: result.serial ?? null },
      { key: "BOX", label: "Box", value: result.box_sscc ?? null },
      { key: "CARTON", label: "Carton", value: result.carton_sscc ?? null },
      { key: "PALLET", label: "Pallet", value: result.pallet_sscc ?? null },
    ].filter((item) => item.value);
  }, [result]);

  const countEntries = useMemo(() => {
    if (!result?.counts) return [];
    return Object.entries(result.counts).map(([key, value]) => ({
      key,
      value,
    }));
  }, [result]);

  const handleSearch = useCallback(async (searchValue = code) => {
    const trimmed = searchValue.trim();

    if (!trimmed) {
      setError("Please enter or scan a code.");
      return;
    }

    setError(null);
    setResult(null);
    setLoading(true);

    try {
      const res = await fetch(
        `/api/search?code=${encodeURIComponent(trimmed)}`
      );

      let payload: any;
      try {
        payload = await res.json();
      } catch {
        throw new Error("The search service returned an invalid response.");
      }

      if (!res.ok) throw new Error(responseErrorMessage(payload, res.status, trimmed));

      const extracted = payload?.data ?? payload;
      if (!isSearchResponse(extracted)) {
        throw new Error("The search service returned an invalid response: missing or invalid result type.");
      }

      setResult(extracted);
    } catch (err: any) {
      setError(err.message || "Search failed. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [code]);

  useEffect(() => {
    if (autoSearchStarted.current) return;
    autoSearchStarted.current = true;
    const initialCode = new URLSearchParams(window.location.search).get('code');
    if (initialCode) { setCode(initialCode); void handleSearch(initialCode); }
  }, [handleSearch]);

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      handleSearch();
    }
  }

  return (
    <div className="max-w-5xl mx-auto p-8 space-y-8">
      {/* Header */}

      <div>
        <h1 className="text-2xl font-bold text-gray-800">
          Supply Chain Traceability
        </h1>

        <p className="text-sm text-gray-500 mt-1">
          Scan or enter Serial, SSCC, GS1 payload, or verification URL
        </p>
      </div>

      {/* Search Box */}

      <div className="bg-white border rounded-xl shadow-sm p-6 flex gap-4">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Scan or enter Serial / SSCC"
          className="flex-1 border rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />

        <button
          onClick={() => void handleSearch()}
          disabled={loading}
          className="bg-blue-600 text-white px-6 py-2 rounded-lg hover:bg-blue-700 disabled:opacity-50"
        >
          {loading ? "Searching..." : "Search"}
        </button>
      </div>

      {/* Error */}

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 p-4 rounded-lg">
          {error}
        </div>
      )}

      {/* Result */}

      {result && (
        <div className="flex flex-col items-center space-y-4">
          {chain?.map((item, index) => (
            <div key={item.key} className="flex flex-col items-center space-y-4">
              {index > 0 && <div className="text-gray-400">v</div>}
              <HierarchyCard
                title={item.label}
                identifier={item.value}
                highlight={result.type === item.key}
              />
            </div>
          ))}

          {countEntries.length > 0 && (
            <div className="bg-white border rounded-xl shadow-sm p-5 w-full max-w-md">
              <div className="text-sm font-semibold text-gray-600">
                Aggregated Counts
              </div>
              <div className="text-sm text-gray-700 mt-2 space-y-1">
                {countEntries.map((entry) => (
                  <div key={entry.key} className="flex justify-between">
                    <span className="font-mono">{entry.key}</span>
                    <span>{entry.value ?? "-"}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {result.product && <div className="w-full max-w-3xl rounded-xl border bg-white p-5"><h2 className="font-semibold">Product identity</h2><dl className="mt-3 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">{[['SKU', result.product.sku_code], ['GTIN', result.product.gtin], ['Batch', result.product.batch], ['Expiry', result.product.expiry]].map(([label, value]) => <div key={String(label)}><dt className="text-gray-500">{label}</dt><dd className="font-medium">{value || '—'}</dd></div>)}</dl></div>}
          {result.operational_context && <div className="w-full max-w-3xl rounded-xl border bg-white p-5"><h2 className="font-semibold">Operational origin</h2><dl className="mt-3 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">{[['Company', result.operational_context.company], ['Plant', result.operational_context.plant], ['Production line', result.operational_context.production_line]].map(([label, value]) => <div key={String(label)}><dt className="text-gray-500">{label}</dt><dd className="font-medium">{value || 'Not recorded'}</dd></div>)}</dl></div>}
          {!!result.ssccs?.length && <div className="w-full max-w-3xl rounded-xl border bg-white p-5"><h2 className="font-semibold">SSCC identifiers</h2>{result.ssccs.map((sscc) => <div key={sscc.value} className="mt-2 font-mono text-sm">{sscc.value} <span className="text-gray-500">AI (00): {sscc.ai00}</span></div>)}</div>}
          {result.hierarchy && <div className="w-full max-w-3xl rounded-xl border bg-white p-5"><h2 className="font-semibold">Linked children</h2><div className="mt-3 space-y-2 text-sm">{(result.hierarchy.cartons || []).map((item) => <div key={item.id}>Carton · <span className="font-mono">{item.sscc}</span></div>)}{(result.hierarchy.boxes || []).map((item) => <div key={item.id} className="ml-4">Box · <span className="font-mono">{item.sscc}</span></div>)}{(result.hierarchy.units || []).map((item) => <div key={item.id} className="ml-8">Unit · <span className="font-mono">{item.serial}</span></div>)}{!result.hierarchy.cartons?.length && !result.hierarchy.boxes?.length && !result.hierarchy.units?.length && <p className="text-gray-500">No linked children.</p>}</div></div>}
          {!!result.shipments?.length && <div className="w-full max-w-3xl rounded-xl border bg-white p-5"><h2 className="font-semibold">Shipment status</h2>{result.shipments.map((shipment) => <div key={shipment.id} className="mt-2 text-sm">{shipment.shipment_number} · {shipment.status} · {shipment.destination_name}</div>)}</div>}
          {!!result.timeline?.length && <div className="w-full max-w-3xl rounded-xl border bg-white p-5"><h2 className="font-semibold">Traceability timeline</h2><div className="mt-3 divide-y">{result.timeline.map((event) => <div key={event.id} className="py-2 text-sm"><b>{event.event_type}</b> · {new Date(event.event_time).toLocaleString()} · request {event.request_id || '—'} · Source {traceSource(event)}{event.payload?.['rxtrace:operatorId'] && <span> · operator {event.payload['rxtrace:operatorId']}</span>}{event.payload?.['rxtrace:deviceId'] && <span> · device {event.payload['rxtrace:deviceId']}</span>}{event.payload?.['rxtrace:correctionReason'] && <div className="text-amber-700">Correction: {event.payload['rxtrace:correctionReason']}</div>}</div>)}</div></div>}
        </div>
      )}
    </div>
  );
}
