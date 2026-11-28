"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

const SAMPLES: Record<string, object> = {
  "evt-001 shipment delayed (NC-1001, ₹1,375 → workflow skips)": { event_id: "evt-001", type: "shipment.updated", occurred_at: "2026-11-22T10:00:00Z", order_id: "NC-1001", data: { status: "delayed" } },
  "evt-002 payment failed (NC-1007)": { event_id: "evt-002", type: "payment.failed", occurred_at: "2026-11-22T10:05:00Z", order_id: "NC-1007", data: { status: "failed" } },
  "evt-003 order cancelled (NC-1004)": { event_id: "evt-003", type: "order.cancelled", occurred_at: "2026-11-22T10:10:00Z", order_id: "NC-1004", data: { status: "cancelled" } },
  "shipment delayed (NC-1024, ₹10,000 → creates ticket)": { event_id: "evt-demo-1024", type: "shipment.updated", occurred_at: "2026-11-23T09:00:00Z", order_id: "NC-1024", data: { status: "delayed" } },
};

export function WebhookTester() {
  const router = useRouter();
  const first = Object.keys(SAMPLES)[0];
  const [text, setText] = useState(JSON.stringify(SAMPLES[first], null, 2));
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send() {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/webhooks", { method: "POST", headers: { "content-type": "application/json" }, body: text });
      const body = await res.json().catch(() => ({}));
      setResult(`HTTP ${res.status}\n${JSON.stringify(body, null, 2)}`);
      router.refresh();
    } catch (e) {
      setResult((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <select className="input" onChange={(e) => setText(JSON.stringify(SAMPLES[e.target.value], null, 2))}>
        {Object.keys(SAMPLES).map((k) => <option key={k}>{k}</option>)}
      </select>
      <textarea className="input h-40 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex items-center gap-2">
        <button className="btn btn-primary" disabled={busy} onClick={send}>{busy ? "Sending…" : "POST /api/webhooks"}</button>
        <span className="text-xs text-slate-500">Send the same event twice to see deduplication.</span>
      </div>
      {result && <pre className="max-h-60 overflow-auto rounded bg-slate-900 p-2 text-xs text-slate-100">{result}</pre>}
    </div>
  );
}
