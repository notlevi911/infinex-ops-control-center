import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/session";
import { can } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { orderDetail } from "@/lib/services/queries";
import { Badge, Card, Empty, EmptyRow, PageHeader } from "@/components/ui";
import { OrderActions } from "@/components/OrderActions";
import { ago, dt, money } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  const { id } = await params;
  let d;
  try {
    d = await orderDetail(id);
  } catch (e) {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  }
  const { order } = d;

  return (
    <>
      <PageHeader
        title={`Order ${order.id}`}
        subtitle={<>Placed {dt(order.placedAt)} via {order.channel} · last synced {ago(order.lastSyncedAt)} · <Link href="/orders" className="text-indigo-700 hover:underline">all orders</Link></>}
      />

      {d.drift.length > 0 && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <strong>Local and upstream data disagree.</strong> A webhook or app action changed this order after the last upstream snapshot. {d.drift.join(" · ")}
        </div>
      )}
      {d.integrationErrors.length > 0 && (
        <div className="mb-4 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          Last external call problem: {d.integrationErrors[0].operation} — {d.integrationErrors[0].message} ({ago(d.integrationErrors[0].createdAt)}). Cached data is shown.
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Order">
          <dl className="grid grid-cols-2 gap-y-2 text-sm">
            <dt className="text-slate-500">Status</dt><dd><Badge>{order.status}</Badge> <span className="text-xs text-slate-400">via {order.statusSource}</span></dd>
            <dt className="text-slate-500">Amount</dt><dd className="tabular-nums">{money(order.amountMinor)}</dd>
            <dt className="text-slate-500">Refundable</dt><dd className="tabular-nums">{money(d.eligibility.refundableMinor)}</dd>
            <dt className="text-slate-500">Currency</dt><dd>{order.currency}</dd>
          </dl>
        </Card>
        <Card title="Customer">
          <dl className="grid grid-cols-2 gap-y-2 text-sm">
            <dt className="text-slate-500">Name</dt><dd>{order.customer.name}</dd>
            <dt className="text-slate-500">Email</dt><dd className="break-all">{order.customer.email}</dd>
            <dt className="text-slate-500">ID</dt><dd className="font-mono">{order.customer.id}</dd>
            <dt className="text-slate-500">Orders</dt><dd><Link className="text-indigo-700 hover:underline" href={`/orders?q=${encodeURIComponent(order.customer.email)}`}>View all</Link></dd>
          </dl>
        </Card>
        <Card title="Payment & shipment">
          <dl className="grid grid-cols-2 gap-y-2 text-sm">
            <dt className="text-slate-500">Payment</dt>
            <dd>{order.payment ? <><Badge>{order.payment.status}</Badge> <span className="font-mono text-xs text-slate-500">{order.payment.id}</span></> : "—"}</dd>
            <dt className="text-slate-500">Captured</dt><dd className="tabular-nums">{money(order.payment?.amountMinor)}</dd>
            <dt className="text-slate-500">Shipment</dt>
            <dd>{order.shipment ? <><Badge>{order.shipment.status}</Badge> <span className="font-mono text-xs text-slate-500">{order.shipment.id}</span></> : "—"}</dd>
            <dt className="text-slate-500">Carrier update</dt><dd>{dt(order.shipment?.upstreamUpdatedAt)}</dd>
          </dl>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Actions" className="lg:col-span-1">
          <OrderActions
            orderId={order.id}
            canInitiate={can(user, "initiate")}
            cancelBlocker={d.eligibility.cancel}
            refundBlocker={d.eligibility.refund}
            refundableMinor={d.eligibility.refundableMinor}
          />
        </Card>
        <Card title="Timeline" className="lg:col-span-2">
          <ol className="space-y-2 text-sm">
            {d.timeline.map((t, i) => (
              <li key={i} className="flex gap-3">
                <span className="w-36 shrink-0 text-xs text-slate-500">{dt(t.at)}</span>
                <Badge tone="violet">{t.kind}</Badge>
                <span>{t.text}</span>
              </li>
            ))}
          </ol>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Refund requests & refunds">
          <table className="data">
            <thead><tr><th>Requested</th><th>Amount</th><th>Approval</th><th>Execution</th></tr></thead>
            <tbody>
              {order.approvals.length === 0 && <EmptyRow cols={4}>No refund requests</EmptyRow>}
              {order.approvals.map((a) => (
                <tr key={a.id}>
                  <td>
                    <div className="text-xs">{a.requestedBy?.email ?? a.requestedVia}</div>
                    <div className="text-xs text-slate-500">{dt(a.createdAt)}</div>
                  </td>
                  <td className="tabular-nums">{money(a.amountMinor)}</td>
                  <td>
                    <Badge>{a.status}</Badge>
                    {a.reviewedBy && <div className="text-xs text-slate-500">by {a.reviewedBy.email}</div>}
                  </td>
                  <td>
                    {a.status === "APPROVED" ? <Badge>{a.executionStatus}</Badge> : "—"}
                    {a.executionError && <div className="text-xs text-rose-600">{a.executionError}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {order.refunds.length > 0 && (
            <div className="mt-3 text-xs text-slate-600">
              <div className="label">Payment API refunds</div>
              {order.refunds.map((r) => <div key={r.id}>{r.upstreamId ?? "(no id yet)"} · {money(r.amountMinor)} · <Badge>{r.status}</Badge></div>)}
            </div>
          )}
        </Card>
        <Card title="Support tickets & workflow runs">
          {order.tickets.length === 0 && order.runs.length === 0 && <Empty>No tickets or workflow runs for this order</Empty>}
          <ul className="space-y-1 text-sm">
            {order.tickets.map((t) => (
              <li key={t.id}><Badge>{t.status}</Badge> <span className="font-mono text-xs">{t.upstreamId}</span> {t.reason} <span className="text-xs text-slate-500">({t.source})</span></li>
            ))}
          </ul>
          {order.runs.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm">
              {order.runs.map((r) => (
                <li key={r.id}><Badge>{r.status}</Badge> {r.workflow.name} <span className="text-xs text-slate-500">{ago(r.createdAt)}</span>{r.error && <span className="text-xs text-rose-600"> — {r.error}</span>}</li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card title="Audit history" className="mt-4">
        <table className="data">
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Outcome</th><th>Details</th></tr></thead>
          <tbody>
            {d.audit.length === 0 && <EmptyRow cols={5}>No audited actions on this order yet</EmptyRow>}
            {d.audit.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap text-xs text-slate-500">{dt(a.createdAt)}</td>
                <td className="text-xs">{a.actorLabel}</td>
                <td className="font-mono text-xs">{a.action}</td>
                <td><Badge>{a.outcome}</Badge></td>
                <td className="max-w-md truncate text-xs text-slate-600" title={JSON.stringify(a.details)}>{a.details ? JSON.stringify(a.details) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
