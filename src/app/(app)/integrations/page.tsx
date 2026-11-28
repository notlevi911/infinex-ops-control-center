import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { can } from "@/lib/auth";
import { getOutages, MOCK_SERVICES } from "@/lib/mock/store";
import { transportName } from "@/lib/integrations/client";
import { Badge, Card, EmptyRow, OrderLink, PageHeader } from "@/components/ui";
import { ActionButton } from "@/components/ActionButton";
import { WebhookTester } from "@/components/WebhookTester";
import { ago, dt } from "@/lib/format";

export const dynamic = "force-dynamic";

type Counts = { fetched: number; created: number; updated: number; unchanged: number; skipped: number; drift: number } | { error: string };

export default async function IntegrationsPage() {
  const user = await currentUser();
  const transport = transportName();
  const embedded = transport === "embedded-mock";
  const [health, runs, errors, events, outages] = await Promise.all([
    prisma.serviceHealth.findMany({ orderBy: { service: "asc" } }),
    prisma.syncRun.findMany({ orderBy: { startedAt: "desc" }, take: 10 }),
    prisma.integrationError.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.webhookEvent.findMany({ orderBy: { receivedAt: "desc" }, take: 30 }),
    embedded ? getOutages() : Promise.resolve(null),
  ]);

  return (
    <>
      <PageHeader
        title="Integrations"
        subtitle={<>Commerce, Payment and Shipping APIs · transport: <code>{transport}</code></>}
        actions={
          <>
            <ActionButton url="/api/health/check" label="Check health now" pendingLabel="Checking…" />
            {can(user, "initiate") && <ActionButton className="btn btn-primary" url="/api/sync" label="Sync now" pendingLabel="Syncing…" success={(r) => `Sync ${(r.run as { status: string }).status.toLowerCase()}`} />}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Service health">
          <table className="data">
            <thead><tr><th>Service</th><th>Status</th><th>Last OK</th></tr></thead>
            <tbody>
              {health.length === 0 && <EmptyRow cols={3}>Not contacted yet — run a health check.</EmptyRow>}
              {health.map((h) => (
                <tr key={h.service}>
                  <td className="capitalize">{h.service}</td>
                  <td><Badge>{h.status}</Badge>{h.status !== "UP" && h.lastError && <div className="text-xs text-rose-600">{h.lastError}</div>}</td>
                  <td className="text-xs text-slate-500">{ago(h.lastOkAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {outages && (
            <div className="mt-4 border-t border-slate-100 pt-3">
              <div className="label">Simulate outage (ported mock)</div>
              {can(user, "admin") ? (
                <div className="flex flex-wrap gap-2">
                  {MOCK_SERVICES.map((s) => (
                    <ActionButton key={s} url="/api/mock/admin/outage" body={{ service: s, down: !outages[s] }} className={outages[s] ? "btn btn-danger" : "btn"} label={outages[s] ? `${s}: DOWN (restore)` : `Take ${s} down`} />
                  ))}
                  <ActionButton url="/api/mock/admin/reset" label="Reset mock data" confirm="Reset the ported mock services to business_data.json? Local app data is kept." />
                </div>
              ) : (
                <p className="text-xs text-slate-500">Managers can toggle simulated outages. Current: {MOCK_SERVICES.map((s) => `${s} ${outages[s] ? "down" : "up"}`).join(", ")}</p>
              )}
            </div>
          )}
        </Card>

        <Card title="Send a test webhook" className="lg:col-span-2">
          <WebhookTester />
        </Card>
      </div>

      <Card title="Sync runs" className="mt-4">
        <div className="overflow-x-auto">
          <table className="data">
            <thead><tr><th>Started</th><th>By</th><th>Status</th><th>Orders</th><th>Payments</th><th>Shipments</th><th>Refunds</th><th>Tickets</th></tr></thead>
            <tbody>
              {runs.length === 0 && <EmptyRow cols={8}>No sync has run yet.</EmptyRow>}
              {runs.map((r) => {
                const s = (r.stats ?? {}) as Record<string, Counts>;
                const cell = (k: string) => {
                  const c = s[k];
                  if (!c) return "—";
                  if ("error" in c) return <span className="text-xs text-rose-600">{c.error}</span>;
                  return <span className="text-xs tabular-nums">{c.fetched} fetched · +{c.created} · ~{c.updated}{c.drift ? <span className="text-amber-600"> · {c.drift} drift</span> : ""}{c.skipped ? ` · ${c.skipped} skipped` : ""}</span>;
                };
                return (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap text-xs">{dt(r.startedAt)}</td>
                    <td className="text-xs">{r.triggeredBy}</td>
                    <td><Badge>{r.status}</Badge></td>
                    <td>{cell("orders")}</td><td>{cell("payments")}</td><td>{cell("shipments")}</td><td>{cell("refunds")}</td><td>{cell("tickets")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Integration errors">
          <table className="data">
            <thead><tr><th>When</th><th>Call</th><th>Error</th></tr></thead>
            <tbody>
              {errors.length === 0 && <EmptyRow cols={3}>No integration errors. 🎉</EmptyRow>}
              {errors.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap text-xs text-slate-500">{ago(e.createdAt)}</td>
                  <td className="font-mono text-xs">{e.operation}{e.orderId && <div><OrderLink id={e.orderId} /></div>}</td>
                  <td className="text-xs text-rose-700">{e.statusCode && `${e.statusCode} · `}{e.message}{e.attempts > 1 && <span className="text-slate-500"> ({e.attempts} attempts)</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Webhook events">
          <table className="data">
            <thead><tr><th>Event</th><th>Order</th><th>Occurred</th><th>Status</th></tr></thead>
            <tbody>
              {events.length === 0 && <EmptyRow cols={4}>No webhook events received.</EmptyRow>}
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="text-xs"><div className="font-mono">{e.id}</div><div className="text-slate-500">{e.type}</div></td>
                  <td><OrderLink id={e.orderId} /></td>
                  <td className="whitespace-nowrap text-xs text-slate-500">{dt(e.occurredAt)}</td>
                  <td><Badge>{e.status}</Badge>{e.error && <div className="text-xs text-slate-500">{e.error}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
