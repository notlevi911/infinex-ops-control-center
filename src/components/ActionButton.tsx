"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export async function postJson(url: string, body?: unknown, method = "POST") {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  let data: Record<string, unknown> = {};
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok) {
    const details = Array.isArray(data.details) ? ` (${(data.details as { message?: string }[]).map((d) => d.message).filter(Boolean).join("; ")})` : "";
    throw new Error(`${(data.error as string) ?? `Request failed (${res.status})`}${details}`);
  }
  return data;
}

/** Button that POSTs to an API endpoint, shows pending/error/success, then refreshes server data. */
export function ActionButton({
  url,
  body,
  label,
  pendingLabel,
  className = "btn",
  confirm,
  success,
  method,
}: {
  url: string;
  body?: unknown;
  label: string;
  pendingLabel?: string;
  className?: string;
  confirm?: string;
  success?: (data: Record<string, unknown>) => string;
  method?: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        className={className}
        disabled={pending}
        onClick={async () => {
          if (confirm && !window.confirm(confirm)) return;
          setPending(true);
          setMsg(null);
          try {
            const data = await postJson(url, body, method);
            setMsg(success ? { ok: true, text: success(data) } : null);
            router.refresh();
          } catch (e) {
            setMsg({ ok: false, text: (e as Error).message });
          } finally {
            setPending(false);
          }
        }}
      >
        {pending ? (pendingLabel ?? "Working…") : label}
      </button>
      {msg && <span className={`max-w-md text-xs ${msg.ok ? "text-emerald-700" : "text-rose-600"}`}>{msg.text}</span>}
    </span>
  );
}
