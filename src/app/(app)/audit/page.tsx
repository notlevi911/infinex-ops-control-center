import Link from "next/link";
import type { AuditOutcome } from "@prisma/client";
import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { Badge, Card, EmptyRow, PageHeader } from "@/components/ui";
import { dt } from "@/lib/format";

export const dynamic = "force-dynamic";

const PREFIXES = ["order.", "refund.", "approval.", "workflow.", "webhook.", "sync.", "ticket.", "auth.", "mock."];

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ action?: string; outcome?: string; page?: string }> }) {
  await currentUser();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const outcome = sp.outcome === "SUCCESS" || sp.outcome === "FAILURE" || sp.outcome === "DENIED" ? (sp.outcome as AuditOutcome) : undefined;
  const where = { ...(sp.action ? { action: { startsWith: sp.action } } : {}), ...(outcome ? { outcome } : {}) };
  const [total, items] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50 }),
  ]);
  const pages = Math.max(1, Math.ceil(total / 50));
  const link = (over: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ action: sp.action, outcome, page, ...over })) if (v) p.set(k, String(v));
    return `/audit?${p}`;
  };

  return (
    <>
      <PageHeader title="Audit log" subtitle={`${total} entries · who did what, and how it turned out`} />
      <div className="mb-3 flex flex-wrap gap-1 text-sm">
        <Link href="/audit" className={`rounded px-2 py-1 ${!sp.action && !outcome ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`}>all</Link>
        {PREFIXES.map((p) => <Link key={p} href={link({ action: p, page: 1 })} className={`rounded px-2 py-1 ${sp.action === p ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`}>{p.slice(0, -1)}</Link>)}
        <span className="mx-2 text-slate-300">|</span>
        {["FAILURE", "DENIED"].map((o) => <Link key={o} href={link({ outcome: o, page: 1 })} className={`rounded px-2 py-1 ${outcome === o ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`}>{o.toLowerCase()}</Link>)}
      </div>
      <Card>
        <table className="data">
          <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th><th>Outcome</th><th>Details</th></tr></thead>
          <tbody>
            {items.length === 0 && <EmptyRow cols={6}>No audit entries match.</EmptyRow>}
            {items.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap text-xs text-slate-500">{dt(a.createdAt)}</td>
                <td className="text-xs">{a.actorLabel}</td>
                <td className="font-mono text-xs">{a.action}</td>
                <td className="text-xs">{a.entityType === "order" ? <Link className="font-mono text-indigo-700 hover:underline" href={`/orders/${a.entityId}`}>{a.entityId}</Link> : <span>{a.entityType} <span className="font-mono">{a.entityId.slice(0, 12)}</span></span>}</td>
                <td><Badge>{a.outcome}</Badge></td>
                <td className="max-w-md truncate text-xs text-slate-600" title={JSON.stringify(a.details)}>{a.details ? JSON.stringify(a.details) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-3 flex justify-between text-sm">
          <span className="text-slate-500">Page {page} of {pages}</span>
          <div className="flex gap-2">
            {page > 1 && <Link className="btn" href={link({ page: page - 1 })}>← Previous</Link>}
            {page < pages && <Link className="btn" href={link({ page: page + 1 })}>Next →</Link>}
          </div>
        </div>
      </Card>
    </>
  );
}
