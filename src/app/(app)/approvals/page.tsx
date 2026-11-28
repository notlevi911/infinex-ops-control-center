import Link from "next/link";
import { currentUser } from "@/lib/session";
import { can } from "@/lib/auth";
import { listApprovals } from "@/lib/services/queries";
import { Badge, Card, EmptyRow, OrderLink, PageHeader } from "@/components/ui";
import { ApprovalActions } from "@/components/ApprovalActions";
import { ActionButton } from "@/components/ActionButton";
import { dt, money } from "@/lib/format";

export const dynamic = "force-dynamic";

const TABS = ["PENDING", "APPROVED", "REJECTED"] as const;

export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const user = await currentUser();
  const sp = await searchParams;
  const status = (TABS as readonly string[]).includes(sp.status ?? "") ? (sp.status as (typeof TABS)[number]) : "PENDING";
  const approvals = await listApprovals(status);
  const isManager = can(user, "approve");

  return (
    <>
      <PageHeader
        title="Approvals"
        subtitle={isManager ? "Refunds execute against the Payment API only when a manager approves them." : "Only managers can approve or reject. You can view the queue."}
      />
      <div className="mb-3 flex gap-1">
        {TABS.map((t) => (
          <Link key={t} href={`/approvals?status=${t}`} className={`rounded px-3 py-1 text-sm ${t === status ? "bg-slate-900 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"}`}>
            {t.toLowerCase()}
          </Link>
        ))}
      </div>
      <Card>
        <div className="overflow-x-auto">
          <table className="data">
            <thead>
              <tr><th>Order</th><th>Amount</th><th>Reason</th><th>Requested by</th><th>Order / payment</th><th>{status === "PENDING" ? "Review" : "Outcome"}</th></tr>
            </thead>
            <tbody>
              {approvals.length === 0 && <EmptyRow cols={6}>No {status.toLowerCase()} approvals.</EmptyRow>}
              {approvals.map((a) => (
                <tr key={a.id}>
                  <td><OrderLink id={a.orderId} /><div className="text-xs text-slate-500">{a.order.customer.name}</div></td>
                  <td className="tabular-nums">
                    {money(a.amountMinor)}
                    <div className="text-xs text-slate-500">of {money(a.order.payment?.amountMinor)}</div>
                  </td>
                  <td className="max-w-xs text-sm">{a.reason}</td>
                  <td className="text-xs">
                    {a.requestedBy?.email ?? <Badge tone="violet">{a.requestedVia}</Badge>}
                    <div className="text-slate-500">{dt(a.createdAt)}</div>
                  </td>
                  <td className="space-x-1"><Badge>{a.order.status}</Badge><Badge>{a.order.payment?.status ?? "no payment"}</Badge></td>
                  <td>
                    {a.status === "PENDING" ? (
                      isManager ? <ApprovalActions id={a.id} ownRequest={a.requestedById === user.id} /> : <span className="text-xs text-slate-500">Awaiting a manager</span>
                    ) : (
                      <div className="space-y-1 text-xs">
                        <div><Badge>{a.status}</Badge> by {a.reviewedBy?.email} · {dt(a.reviewedAt)}</div>
                        {a.reviewNote && <div className="text-slate-600">“{a.reviewNote}”</div>}
                        {a.status === "APPROVED" && <div>Execution: <Badge>{a.executionStatus}</Badge></div>}
                        {a.executionError && <div className="text-rose-600">{a.executionError}</div>}
                        {a.refunds.map((r) => <div key={r.id} className="font-mono text-slate-500">{r.upstreamId ?? "pending id"} · {r.status.toLowerCase()}</div>)}
                        {isManager && a.status === "APPROVED" && a.executionStatus === "FAILED" && <ActionButton url={`/api/approvals/${a.id}/retry`} label="Retry execution" pendingLabel="Retrying…" />}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
