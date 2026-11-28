"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "./ActionButton";

type Props = {
  orderId: string;
  canInitiate: boolean;
  cancelBlocker: string | null;
  refundBlocker: string | null;
  refundableMinor: number;
};

export function OrderActions({ orderId, canInitiate, cancelBlocker, refundBlocker, refundableMinor }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [amount, setAmount] = useState((refundableMinor / 100).toFixed(2));
  const [reason, setReason] = useState("");

  async function run(kind: string, fn: () => Promise<string>) {
    setBusy(kind);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await fn() });
      router.refresh();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  if (!canInitiate) {
    return <p className="text-sm text-slate-500">Your role is read-only. Operators and managers can cancel orders and request refunds.</p>;
  }

  return (
    <div className="space-y-5">
      <div>
        <h3 className="mb-1 text-sm font-semibold">Cancel order</h3>
        {cancelBlocker ? (
          <p className="text-sm text-slate-500">Not available: {cancelBlocker}.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <input className="input max-w-xs" placeholder="Reason (optional)" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
            <button
              className="btn btn-danger"
              disabled={busy !== null}
              onClick={() => {
                if (!window.confirm(`Cancel ${orderId} in the Commerce system?`)) return;
                run("cancel", async () => {
                  const r = await postJson(`/api/orders/${orderId}/cancel`, { reason: cancelReason || undefined });
                  const runs = (r.workflowRuns as unknown[]) ?? [];
                  return `Order cancelled.${runs.length ? ` ${runs.length} workflow(s) evaluated.` : ""}`;
                });
              }}
            >
              {busy === "cancel" ? "Cancelling…" : "Cancel order"}
            </button>
          </div>
        )}
      </div>

      <div>
        <h3 className="mb-1 text-sm font-semibold">Request refund</h3>
        {refundBlocker ? (
          <p className="text-sm text-slate-500">Not available: {refundBlocker}.</p>
        ) : refundableMinor <= 0 ? (
          <p className="text-sm text-slate-500">Nothing left to refund (refunded or awaiting approval).</p>
        ) : (
          <form
            className="grid gap-2 sm:grid-cols-[8rem_1fr_auto]"
            onSubmit={(e) => {
              e.preventDefault();
              const minor = Math.round(Number(amount) * 100);
              run("refund", async () => {
                await postJson(`/api/orders/${orderId}/refund`, { amountMinor: minor, reason });
                return "Refund request created and sent to a manager for approval. No money has moved yet.";
              });
            }}
          >
            <input className="input" type="number" min="0.01" step="0.01" max={(refundableMinor / 100).toFixed(2)} value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount in rupees" />
            <input className="input" required placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
            <button className="btn btn-primary" disabled={busy !== null}>{busy === "refund" ? "Submitting…" : "Request approval"}</button>
            <p className="text-xs text-slate-500 sm:col-span-3">Up to ₹{(refundableMinor / 100).toFixed(2)} available. Refunds always require manager approval before the Payment API is called.</p>
          </form>
        )}
      </div>

      <div>
        <button
          className="btn"
          disabled={busy !== null}
          onClick={() =>
            run("refresh", async () => {
              const r = await postJson(`/api/orders/${orderId}/refresh`);
              const stale = (r.stale as { service: string; error: string }[]) ?? [];
              return stale.length ? `Refreshed, but ${stale.map((s) => `${s.service} (${s.error})`).join(", ")} failed — showing cached data for those.` : "Refreshed from all three services.";
            })
          }
        >
          {busy === "refresh" ? "Refreshing…" : "Refresh from upstream"}
        </button>
      </div>

      {msg && <p className={`text-sm ${msg.ok ? "text-emerald-700" : "text-rose-600"}`}>{msg.text}</p>}
    </div>
  );
}
