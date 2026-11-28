import Link from "next/link";
import { currentUser } from "@/lib/session";
import { listOrders } from "@/lib/services/queries";
import { Badge, Card, EmptyRow, OrderLink, PageHeader } from "@/components/ui";
import { dt, money } from "@/lib/format";

export const dynamic = "force-dynamic";

const ORDER_STATUSES = ["processing", "shipped", "delivered", "cancelled"];
const PAYMENT_STATUSES = ["captured", "failed"];
const SHIPMENT_STATUSES = ["pending", "shipped", "delayed", "delivered", "cancelled"];

type SP = Promise<Record<string, string | undefined>>;

export default async function OrdersPage({ searchParams }: { searchParams: SP }) {
  await currentUser();
  const sp = await searchParams;
  const page = Number(sp.page ?? 1) || 1;
  const data = await listOrders({ q: sp.q, status: sp.status, paymentStatus: sp.paymentStatus, shipmentStatus: sp.shipmentStatus, page, pageSize: 20 });
  const qs = (over: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ q: sp.q, status: sp.status, paymentStatus: sp.paymentStatus, shipmentStatus: sp.shipmentStatus, page, ...over })) if (v) p.set(k, String(v));
    return `/orders?${p}`;
  };
  const filtered = sp.q || sp.status || sp.paymentStatus || sp.shipmentStatus;

  return (
    <>
      <PageHeader title="Orders" subtitle={`${data.total} order(s)${filtered ? " matching filters" : ""}`} />
      <Card>
        <form className="mb-4 grid gap-3 md:grid-cols-5" action="/orders">
          <div className="md:col-span-2">
            <label className="label" htmlFor="q">Search</label>
            <input id="q" name="q" defaultValue={sp.q} placeholder="Order id, customer name or email" className="input" />
          </div>
          <Select name="status" label="Order status" value={sp.status} options={ORDER_STATUSES} />
          <Select name="paymentStatus" label="Payment" value={sp.paymentStatus} options={PAYMENT_STATUSES} />
          <Select name="shipmentStatus" label="Shipment" value={sp.shipmentStatus} options={SHIPMENT_STATUSES} />
          <div className="flex gap-2 md:col-span-5">
            <button className="btn btn-primary">Apply</button>
            {filtered && <Link href="/orders" className="btn">Clear</Link>}
          </div>
        </form>
        <div className="overflow-x-auto">
          <table className="data">
            <thead>
              <tr>
                <th>Order</th><th>Customer</th><th>Placed</th><th>Channel</th><th className="text-right">Amount</th><th>Order</th><th>Payment</th><th>Shipment</th>
              </tr>
            </thead>
            <tbody>
              {data.items.length === 0 && <EmptyRow cols={8}>No orders match these filters.</EmptyRow>}
              {data.items.map((o) => (
                <tr key={o.id}>
                  <td><OrderLink id={o.id} /></td>
                  <td>
                    <div>{o.customer.name}</div>
                    <div className="text-xs text-slate-500">{o.customer.email}</div>
                  </td>
                  <td className="whitespace-nowrap text-slate-600">{dt(o.placedAt)}</td>
                  <td className="text-slate-600">{o.channel}</td>
                  <td className="text-right tabular-nums">{money(o.amountMinor)}</td>
                  <td><Badge>{o.status}</Badge>{o.upstreamStatus && o.upstreamStatus !== o.status && <span title={`Upstream says ${o.upstreamStatus}`} className="ml-1 text-amber-600">⚠</span>}</td>
                  <td>{o.payment ? <Badge>{o.payment.status}</Badge> : "—"}</td>
                  <td>{o.shipment ? <Badge>{o.shipment.status}</Badge> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-4 flex items-center justify-between text-sm">
          <span className="text-slate-500">Page {data.page} of {data.totalPages}</span>
          <div className="flex gap-2">
            {data.page > 1 ? <Link className="btn" href={qs({ page: data.page - 1 })}>← Previous</Link> : <span className="btn opacity-40">← Previous</span>}
            {data.page < data.totalPages ? <Link className="btn" href={qs({ page: data.page + 1 })}>Next →</Link> : <span className="btn opacity-40">Next →</span>}
          </div>
        </div>
      </Card>
    </>
  );
}

function Select({ name, label, value, options }: { name: string; label: string; value?: string; options: string[] }) {
  return (
    <div>
      <label className="label" htmlFor={name}>{label}</label>
      <select id={name} name={name} defaultValue={value ?? ""} className="input">
        <option value="">Any</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );
}
