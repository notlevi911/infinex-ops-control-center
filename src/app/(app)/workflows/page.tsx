import Link from "next/link";
import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { can } from "@/lib/auth";
import { Badge, Card, EmptyRow, OrderLink, PageHeader } from "@/components/ui";
import { ActionButton } from "@/components/ActionButton";
import { ago, money } from "@/lib/format";

export const dynamic = "force-dynamic";

type Cond = { field: string; op: string; value: string | number };
const OPS: Record<string, string> = { eq: "=", neq: "≠", gt: ">", gte: "≥", lt: "<", lte: "≤" };
const describe = (c: Cond) => `${c.field} ${OPS[c.op] ?? c.op} ${c.field.endsWith("amountMinor") ? money(Number(c.value)) : c.value}`;

export default async function WorkflowsPage() {
  const user = await currentUser();
  const editable = can(user, "initiate");
  const [workflows, runs] = await Promise.all([
    prisma.workflow.findMany({ orderBy: { createdAt: "asc" }, include: { _count: { select: { runs: true } } } }),
    prisma.workflowRun.findMany({ orderBy: { createdAt: "desc" }, take: 30, include: { workflow: { select: { name: true } } } }),
  ]);

  return (
    <>
      <PageHeader title="Workflows" subtitle="Automations evaluated on payment failures, shipment updates and cancellations." actions={editable && <Link href="/workflows/new" className="btn btn-primary">New workflow</Link>} />
      <Card>
        <table className="data">
          <thead><tr><th>Name</th><th>Trigger</th><th>Conditions</th><th>Action</th><th>Runs</th><th>Status</th><th /></tr></thead>
          <tbody>
            {workflows.length === 0 && <EmptyRow cols={7}>No workflows yet.</EmptyRow>}
            {workflows.map((w) => (
              <tr key={w.id}>
                <td><Link href={`/workflows/${w.id}`} className="text-indigo-700 hover:underline">{w.name}</Link></td>
                <td className="font-mono text-xs">{w.trigger}</td>
                <td className="text-xs">{(w.conditions as Cond[]).map((c, i) => <div key={i}>{describe(c)}</div>)}</td>
                <td className="text-xs">
                  {w.action}
                  {w.action === "REQUEST_REFUND" && <div className="text-slate-500">{(w.actionConfig as { amountMinor?: number }).amountMinor ? money((w.actionConfig as { amountMinor: number }).amountMinor) : "full amount"}</div>}
                </td>
                <td className="tabular-nums">{w._count.runs}</td>
                <td><Badge tone={w.enabled ? "green" : "gray"}>{w.enabled ? "enabled" : "disabled"}</Badge></td>
                <td>{editable && <ActionButton url={`/api/workflows/${w.id}`} method="PATCH" body={{ enabled: !w.enabled }} label={w.enabled ? "Disable" : "Enable"} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card title="Execution history" className="mt-4">
        <table className="data">
          <thead><tr><th>When</th><th>Workflow</th><th>Order</th><th>Event</th><th>Outcome</th><th>Detail</th></tr></thead>
          <tbody>
            {runs.length === 0 && <EmptyRow cols={6}>No executions yet. Send a webhook from the Integrations page to trigger one.</EmptyRow>}
            {runs.map((r) => {
              const out = r.output as { reason?: string; ticketId?: string; upstreamTicketId?: string; approvalId?: string; conditions?: { field: string; passed: boolean; actual: unknown }[] } | null;
              const failed = out?.conditions?.filter((c) => !c.passed) ?? [];
              return (
                <tr key={r.id}>
                  <td className="whitespace-nowrap text-xs text-slate-500">{ago(r.createdAt)}</td>
                  <td className="text-sm">{r.workflow.name}</td>
                  <td>{r.orderId ? <OrderLink id={r.orderId} /> : "—"}</td>
                  <td className="font-mono text-xs text-slate-500">{r.eventId}</td>
                  <td><Badge>{r.status}</Badge></td>
                  <td className="max-w-sm text-xs">
                    {r.error && <span className="text-rose-600">{r.error}</span>}
                    {r.status === "SKIPPED" && (out?.reason ?? (failed.length > 0 && `Not matched: ${failed.map((c) => `${c.field} was ${JSON.stringify(c.actual)}`).join(", ")}`))}
                    {out?.upstreamTicketId && `Ticket ${out.upstreamTicketId} created`}
                    {out?.approvalId && <Link href="/approvals" className="text-indigo-700 hover:underline">Refund approval requested</Link>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </>
  );
}
