/** Typed clients for the Commerce, Payment and Shipping APIs (see attachments/api-documentation.md). */
import { z, type ZodType } from "zod";
import { call, IntegrationError, recordIntegrationError, type CallOptions, type Service } from "./client";

export const UpCustomer = z.object({ id: z.string(), name: z.string(), email: z.string() });
export const UpOrder = z.object({
  id: z.string(),
  customer_id: z.string(),
  status: z.string(),
  amount_minor: z.number().int(),
  currency: z.string(),
  created_at: z.string(),
  channel: z.string(),
});
export const UpPayment = z.object({ id: z.string(), order_id: z.string(), status: z.string(), amount_minor: z.number().int(), currency: z.string() });
export const UpShipment = z.object({ id: z.string(), order_id: z.string(), status: z.string(), updated_at: z.string() });
export const UpRefund = z.object({ id: z.string(), order_id: z.string(), amount_minor: z.number().int(), currency: z.string(), status: z.string() });
export const UpTicket = z.object({ id: z.string(), order_id: z.string(), reason: z.string(), status: z.string() });

export type UpOrder = z.infer<typeof UpOrder>;
export type UpPayment = z.infer<typeof UpPayment>;
export type UpShipment = z.infer<typeof UpShipment>;
export type UpRefund = z.infer<typeof UpRefund>;
export type UpTicket = z.infer<typeof UpTicket>;

async function typed<T>(service: Service, schema: ZodType<T>, method: "GET" | "POST", path: string, body?: unknown, opts?: CallOptions): Promise<T> {
  const raw = await call(service, method, path, body, opts);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const err = new IntegrationError(service, `${method} ${path}`, "invalid_response", `Unexpected response shape: ${parsed.error.issues[0]?.message}`);
    await recordIntegrationError(err, opts);
    throw err;
  }
  return parsed.data;
}

const enc = encodeURIComponent;

export const commerce = {
  listCustomers: (o?: CallOptions) => typed("commerce", z.array(UpCustomer), "GET", "/commerce/customers", undefined, o),
  listOrders: (o?: CallOptions) => typed("commerce", z.array(UpOrder), "GET", "/commerce/orders", undefined, o),
  getOrder: (id: string, o?: CallOptions) => typed("commerce", UpOrder, "GET", `/commerce/orders/${enc(id)}`, undefined, o),
  cancelOrder: (id: string, o?: CallOptions) => typed("commerce", UpOrder, "POST", `/commerce/orders/${enc(id)}/cancel`, {}, o),
  createTicket: (orderId: string, reason: string, o?: CallOptions) =>
    typed("commerce", UpTicket, "POST", "/commerce/tickets", { order_id: orderId, reason }, o),
  listTickets: (o?: CallOptions) => typed("commerce", z.array(UpTicket), "GET", "/commerce/tickets", undefined, o),
};

export const payments = {
  listTransactions: (o?: CallOptions) => typed("payments", z.array(UpPayment), "GET", "/payments/transactions", undefined, o),
  getTransaction: (orderId: string, o?: CallOptions) => typed("payments", UpPayment, "GET", `/payments/transactions/${enc(orderId)}`, undefined, o),
  createRefund: (orderId: string, amountMinor: number, o?: CallOptions) =>
    typed("payments", UpRefund, "POST", "/payments/refunds", { order_id: orderId, amount_minor: amountMinor }, o),
  listRefunds: (o?: CallOptions) => typed("payments", z.array(UpRefund), "GET", "/payments/refunds", undefined, o),
};

export const shipping = {
  listShipments: (o?: CallOptions) => typed("shipping", z.array(UpShipment), "GET", "/shipping/shipments", undefined, o),
  getShipment: (orderId: string, o?: CallOptions) => typed("shipping", UpShipment, "GET", `/shipping/shipments/${enc(orderId)}`, undefined, o),
};
