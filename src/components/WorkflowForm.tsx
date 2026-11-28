"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "./ActionButton";

type Cond = { field: string; op: string; value: string };
export type WorkflowFormValue = {
  id?: string;
  name: string;
  trigger: string;
  conditions: { field: string; op: string; value: string | number }[];
  action: string;
  actionConfig: { reason?: string; amountMinor?: number | null };
  enabled: boolean;
};

const FIELDS: Record<string, { label: string; type: "number" | "string"; options?: string[] }> = {
  "order.amountMinor": { label: "Order amount (₹)", type: "number" },
  "order.status": { label: "Order status", type: "string", options: ["processing", "shipped", "delivered", "cancelled"] },
  "order.channel": { label: "Order channel", type: "string", options: ["web", "retail", "marketplace"] },
  "payment.status": { label: "Payment status", type: "string", options: ["captured", "failed"] },
  "payment.amountMinor": { label: "Payment amount (₹)", type: "number" },
  "shipment.status": { label: "Shipment status", type: "string", options: ["pending", "shipped", "delayed", "delivered", "cancelled"] },
};
const OPS: Record<string, string> = { eq: "equals", neq: "not equal", gt: ">", gte: "≥", lt: "<", lte: "≤" };

export function WorkflowForm({ initial, readOnly }: { initial?: WorkflowFormValue; readOnly?: boolean }) {
  const router = useRouter();
  const [name, setName] = useState(initial?.name ?? "");
  const [trigger, setTrigger] = useState(initial?.trigger ?? "SHIPMENT_UPDATED");
  const [action, setAction] = useState(initial?.action ?? "CREATE_SUPPORT_TICKET");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [reason, setReason] = useState(initial?.actionConfig.reason ?? "");
  const [amount, setAmount] = useState(initial?.actionConfig.amountMinor ? String(initial.actionConfig.amountMinor / 100) : "");
  const [conds, setConds] = useState<Cond[]>(
    (initial?.conditions ?? [{ field: "shipment.status", op: "eq", value: "delayed" }]).map((c) => ({
      field: c.field,
      op: c.op,
      value: FIELDS[c.field]?.type === "number" ? String(Number(c.value) / 100) : String(c.value),
    })),
  );
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const update = (i: number, patch: Partial<Cond>) => setConds((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const body = {
        name,
        trigger,
        action,
        enabled,
        conditions: conds.map((c) => ({ field: c.field, op: c.op, value: FIELDS[c.field].type === "number" ? Math.round(Number(c.value) * 100) : c.value })),
        actionConfig: { reason: reason || undefined, ...(action === "REQUEST_REFUND" && amount ? { amountMinor: Math.round(Number(amount) * 100) } : {}) },
      };
      if (initial?.id) await postJson(`/api/workflows/${initial.id}`, body, "PATCH");
      else await postJson("/api/workflows", body);
      router.push("/workflows");
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <fieldset disabled={readOnly || busy} className="space-y-5">
        <div className="grid gap-3 md:grid-cols-3">
          <div className="md:col-span-2">
            <label className="label" htmlFor="name">Name</label>
            <input id="name" className="input" required value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <label className="flex items-end gap-2 text-sm">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled
          </label>
        </div>

        <div>
          <label className="label" htmlFor="trigger">When (trigger)</label>
          <select id="trigger" className="input max-w-sm" value={trigger} onChange={(e) => setTrigger(e.target.value)}>
            <option value="SHIPMENT_UPDATED">Shipment updated</option>
            <option value="PAYMENT_FAILED">Payment failed</option>
            <option value="ORDER_CANCELLED">Order cancelled</option>
          </select>
        </div>

        <div>
          <div className="label">If all conditions match</div>
          <div className="space-y-2">
            {conds.map((c, i) => {
              const f = FIELDS[c.field];
              return (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <select className="input w-48" value={c.field} onChange={(e) => update(i, { field: e.target.value, op: "eq", value: FIELDS[e.target.value].options?.[0] ?? "" })}>
                    {Object.entries(FIELDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                  <select className="input w-32" value={c.op} onChange={(e) => update(i, { op: e.target.value })}>
                    {Object.entries(OPS).filter(([k]) => f.type === "number" || k === "eq" || k === "neq").map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                  {f.options ? (
                    <select className="input w-40" value={c.value} onChange={(e) => update(i, { value: e.target.value })}>
                      {f.options.map((o) => <option key={o}>{o}</option>)}
                    </select>
                  ) : (
                    <input className="input w-40" type="number" step="0.01" required value={c.value} onChange={(e) => update(i, { value: e.target.value })} />
                  )}
                  {conds.length > 1 && <button type="button" className="text-xs text-rose-600 hover:underline" onClick={() => setConds((cs) => cs.filter((_, j) => j !== i))}>remove</button>}
                </div>
              );
            })}
          </div>
          <button type="button" className="mt-2 text-sm text-indigo-700 hover:underline" onClick={() => setConds((cs) => [...cs, { field: "order.amountMinor", op: "gt", value: "5000" }])}>+ Add condition</button>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <div>
            <label className="label" htmlFor="action">Then (action)</label>
            <select id="action" className="input" value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="CREATE_SUPPORT_TICKET">Create support ticket</option>
              <option value="REQUEST_REFUND">Request refund (needs manager approval)</option>
            </select>
          </div>
          <div className={action === "REQUEST_REFUND" ? "" : "md:col-span-2"}>
            <label className="label" htmlFor="reason">Reason / ticket text</label>
            <input id="reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional" />
          </div>
          {action === "REQUEST_REFUND" && (
            <div>
              <label className="label" htmlFor="amount">Refund amount (₹)</label>
              <input id="amount" className="input" type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Empty = full refundable amount" />
            </div>
          )}
        </div>
      </fieldset>
      {err && <p className="text-sm text-rose-600">{err}</p>}
      {!readOnly && <button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : initial?.id ? "Save changes" : "Create workflow"}</button>}
    </form>
  );
}
