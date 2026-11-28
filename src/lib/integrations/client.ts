/**
 * Low-level client for the NovaCommerce services.
 * - Transport: HTTP to INTEGRATION_BASE_URL when set (local Python mocks), otherwise the in-process
 *   ported mock (same contract) — used in prod and in tests.
 * - Timeout per attempt; GETs retry on network errors / timeouts / 5xx with exponential backoff + jitter.
 * - POSTs are NOT retried: the upstream has no idempotency keys, so a retry could refund twice.
 * - Final failures are written to integration_errors and update service_health.
 */
import { prisma } from "../db";
import { handleMock } from "../mock/store";

export type Service = "commerce" | "payments" | "shipping";
export type FailureKind = "http" | "timeout" | "network" | "invalid_response";

export class IntegrationError extends Error {
  constructor(
    public service: Service,
    public operation: string,
    public kind: FailureKind,
    message: string,
    public statusCode?: number,
    public body?: unknown,
    public attempts = 1,
  ) {
    super(message);
  }
  /** True when the upstream did not give a definitive answer (outcome of a POST is unknown). */
  get isUncertain() {
    return this.kind === "timeout" || this.kind === "network";
  }
  get isServiceProblem() {
    return this.kind !== "http" || (this.statusCode ?? 0) >= 500;
  }
}

export type CallOptions = {
  timeoutMs?: number;
  retries?: number;
  orderId?: string;
  syncRunId?: string;
  /** Don't write an integration_errors row for these HTTP status codes (expected business answers like 409). */
  expectedStatuses?: number[];
};

type RawResponse = { status: number; body: unknown };

/** In-process transport (ported mock). An object so tests can substitute a slow/failing upstream. */
export const transport = { embedded: handleMock };

const timeoutMs = () => Number(process.env.INTEGRATION_TIMEOUT_MS ?? 4000);
const BASE_BACKOFF_MS = Number(process.env.INTEGRATION_BACKOFF_MS ?? 200);

export function transportName() {
  return process.env.INTEGRATION_BASE_URL ? `http:${process.env.INTEGRATION_BASE_URL}` : "embedded-mock";
}

async function send(method: string, path: string, body: unknown, timeoutMs: number): Promise<RawResponse> {
  const base = process.env.INTEGRATION_BASE_URL;
  if (base) {
    const res = await fetch(base.replace(/\/$/, "") + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { error: text.slice(0, 200) };
    }
    return { status: res.status, body: parsed };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { name: "TimeoutError" })), timeoutMs);
  });
  try {
    return await Promise.race([transport.embedded(method, path, body), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function call<T = unknown>(service: Service, method: "GET" | "POST", path: string, body?: unknown, opts: CallOptions = {}): Promise<T> {
  const operation = `${method} ${path}`;
  const retries = opts.retries ?? (method === "GET" ? 2 : 0);
  const timeout = opts.timeoutMs ?? timeoutMs();
  let lastErr: IntegrationError | undefined;

  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      const res = await send(method, path, body, timeout);
      if (res.status >= 200 && res.status < 300) {
        await markHealth(service, "UP");
        return res.body as T;
      }
      const msg = (res.body as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
      lastErr = new IntegrationError(service, operation, "http", msg, res.status, res.body, attempt);
      if (res.status < 500) break; // 4xx is a definitive answer; retrying won't help
    } catch (e) {
      const isTimeout = (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError";
      lastErr = new IntegrationError(service, operation, isTimeout ? "timeout" : "network", isTimeout ? `Timed out after ${timeout}ms` : (e as Error).message, undefined, undefined, attempt);
    }
    if (attempt <= retries) await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1) + Math.random() * 50);
  }

  const err = lastErr!;
  if (err.isServiceProblem) {
    // A 5xx on a single-resource lookup (e.g. NC-1012 shipment) is a degradation, not an outage.
    const singleResource = /\/(NC|R)-[\w-]+$/.test(path);
    await markHealth(service, singleResource ? "DEGRADED" : "DOWN", `${operation}: ${err.message}`);
  } else {
    await markHealth(service, "UP");
  }
  if (!(err.kind === "http" && opts.expectedStatuses?.includes(err.statusCode!))) {
    await recordIntegrationError(err, opts);
  }
  throw err;
}

export async function recordIntegrationError(err: IntegrationError, opts: { orderId?: string; syncRunId?: string } = {}) {
  await prisma.integrationError.create({
    data: {
      service: err.service,
      operation: err.operation,
      statusCode: err.statusCode,
      message: `[${err.kind}] ${err.message}`,
      attempts: err.attempts,
      orderId: opts.orderId,
      syncRunId: opts.syncRunId,
    },
  });
}

async function markHealth(service: Service, status: "UP" | "DOWN" | "DEGRADED", lastError?: string) {
  const now = new Date();
  await prisma.serviceHealth.upsert({
    where: { service },
    update: status === "UP" ? { status, lastCheckedAt: now, lastOkAt: now } : { status, lastCheckedAt: now, lastError },
    create: { service, status, lastCheckedAt: now, lastOkAt: status === "UP" ? now : null, lastError },
  });
}
