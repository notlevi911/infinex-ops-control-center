import Link from "next/link";
import { currentUser } from "@/lib/session";
import { can } from "@/lib/auth";
import { dashboard } from "@/lib/services/queries";
import { Badge, Card, Empty, EmptyRow, OrderLink, PageHeader, Stat } from "@/components/ui";
import { ActionButton } from "@/components/ActionButton";
import { ago, money } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await currentUser();
  const d = await dashboard();
  const delayedCount = d.shipmentStatus.find((s) => s.status === "delayed")?.count ?? 0;
  const failedPayCount = d.paymentStatus.find((s) => s.status === "failed")?.count ?? 0;
  const maxStatus = Math.max(1, ...d.orderStatus.map((s) => s.count));

  if (d.totalOrders === 0) {
    return (
      <>
        <PageHeader title="Operations dashboard" />
        <Empty>
          No orders imported yet.{" "}
          {can(user, "initiate") ? <ActionButton url="/api/sync" label="Run first sync" className="btn btn-primary ml-2" pendingLabel="Syncing…" /> : "Ask an operator to run a sync."}
        </Empty>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Operations dashboard"
        subtitle={`Live from the application database · last sync ${ago(d.sync.lastSync?.finishedAt)} (${d.sync.lastSync?.status.toLowerCase() ?? "never"})`}
        actions={can(user, "initiate") && <ActionButton url="/api/sync" label="Sync now" pendingLabel="Syncing…" success={(r) => `Sync ${(r.run as { status: string }).status.toLowerCase()}`} />}
      />

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-6">
        <Stat label="Total orders" value={d.totalOrders} href="/orders" />
        <Stat label="Failed payments" value={failedPayCount} tone={failedPayCount ? "red" : "default"} href="/orders?paymentStatus=failed" />
        <Stat label="Delayed shipments" value={delayedCount} tone={delayedCount ? "amber" : "default"} href="/orders?shipmentStatus=delayed" />
        <Stat label="Pending approvals" value={d.approvals.pending} hint={money(d.approvals.pendingAmountMinor)} tone={d.approvals.pending ? "amber" : "default"} href="/approvals" />
        <Stat label="Open tickets" value={d.issues.openTickets} />
        <Stat label="Integration errors (24h)" value={d.sync.errorCount24h} tone={d.sync.errorCount24h ? "red" : "default"} href="/integrations" />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Order status breakdown">
          <ul className="space-y-2">
            {d.orderStatus.map((s) => (
              <li key={s.status}>
                <Link href={`/orders?status=${s.status}`} className="group block">
                  <div className="flex justify-between text-sm">
                    <span className="capitalize group-hover:underline">{s.status}</span>
                    <span className="tabular-nums text-slate-600">{s.count} · {money(s.amountMinor)}</span>
                  </div>
                  <div className="mt-1 h-2 rounded bg-slate-100">
                    <div className="h-2 rounded bg-indigo-500" style={{ width: `${(s.count / maxStatus) * 100}%` }} />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-4 grid grid-cols-2 gap-3 text-xs text-slate-600">
            <div>
              <div className="label">Payments</div>
              {d.paymentStatus.map((s) => <div key={s.status} className="flex justify-between"><span>{s.status}</span><span className="tabular-nums">{s.count}</span></div>)}
            </div>
            <div>
              <div className="label">Shipments</div>
              {d.shipmentStatus.map((s) => <div key={s.status} className="flex justify-between"><span>{s.status}</span><span className="tabular-nums">{s.count}</span></div>)}
            </div>
          </div>
        </Card>

        <Card title="Payment issues" action={<Link className="text-xs text-indigo-700 hover:underline" href="/orders?paymentStatus=failed">All</Link>}>
          {d.issues.unpaidFulfilled > 0 && (
            <p className="mb-3 rounded bg-rose-50 px-2 py-1.5 text-xs text-rose-700">
              {d.issues.unpaidFulfilled} shipped/delivered order(s) have a failed payment — goods left without payment.
            </p>
          )}
          <table className="data">
            <tbody>
              {d.issues.failedPayments.length === 0 && <EmptyRow cols={3}>No failed payments</EmptyRow>}
              {d.issues.failedPayments.map((o) => (
                <tr key={o.id}>
                  <td><OrderLink id={o.id} /></td>
                  <td><Badge>{o.status}</Badge></td>
                  <td className="text-right tabular-nums">{money(o.amountMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Shipment issues" action={<Link className="text-xs text-indigo-700 hover:underline" href="/orders?shipmentStatus=delayed">All</Link>}>
          <table className="data">
            <tbody>
              {d.issues.delayedShipments.length === 0 && <EmptyRow cols={3}>No delayed shipments</EmptyRow>}
              {d.issues.delayedShipments.map((o) => (
                <tr key={o.id}>
                  <td><OrderLink id={o.id} /></td>
                  <td className="text-slate-600">{o.customer.name}</td>
                  <td className="text-right tabular-nums">{money(o.amountMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card
          title="Recent workflow executions"
          action={<span className="text-xs text-slate-500">{Object.entries(d.workflows.stats).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(" · ") || "none yet"}</span>}
        >
          <ul className="divide-y divide-slate-100 text-sm">
            {d.workflows.recentRuns.length === 0 && <Empty>No workflow has run yet. Runs appear when webhooks or cancellations trigger them.</Empty>}
            {d.workflows.recentRuns.map((r) => (
              <li key={r.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate">{r.workflow.name}</span>
                  <Badge>{r.status}</Badge>
                </div>
                <div className="text-xs text-slate-500">
                  {r.orderId && <OrderLink id={r.orderId} />} · {ago(r.createdAt)}
                  {r.error && <span className="text-rose-600"> · {r.error}</span>}
                </div>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Recent activity" action={<Link className="text-xs text-indigo-700 hover:underline" href="/audit">Audit log</Link>}>
          <ul className="divide-y divide-slate-100 text-sm">
            {d.recentActivity.length === 0 && <Empty>No activity yet</Empty>}
            {d.recentActivity.map((a) => (
              <li key={a.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs">{a.action}</span>
                  <Badge>{a.outcome}</Badge>
                </div>
                <div className="text-xs text-slate-500">{a.actorLabel} · {a.entityType} {a.entityId} · {ago(a.createdAt)}</div>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Sync health" action={<Link className="text-xs text-indigo-700 hover:underline" href="/integrations">Details</Link>}>
          <ul className="space-y-2 text-sm">
            {d.sync.health.length === 0 && <Empty>No service has been contacted yet</Empty>}
            {d.sync.health.map((h) => (
              <li key={h.service} className="flex items-center justify-between">
                <span className="capitalize">{h.service}</span>
                <span className="flex items-center gap-2 text-xs text-slate-500">checked {ago(h.lastCheckedAt)} <Badge>{h.status}</Badge></span>
              </li>
            ))}
          </ul>
          <div className="mt-4 text-xs">
            <div className="label">Latest integration errors</div>
            {d.sync.recentErrors.length === 0 && <p className="text-slate-500">None</p>}
            {d.sync.recentErrors.map((e) => (
              <p key={e.id} className="truncate text-rose-700" title={e.message}>{e.operation} — {e.message} ({ago(e.createdAt)})</p>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}
