"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "./ActionButton";

type Reply = { intent: string; text: string; ok: boolean; rows?: Record<string, unknown>[]; links?: { href: string; label: string }[] };
type Msg = { role: "user"; text: string } | { role: "assistant"; reply: Reply } | { role: "error"; text: string };

const EXAMPLES = ["Show me all delayed shipments", "Which refunds are waiting for approval?", "Investigate order NC-1004", "Request a refund for order NC-1005", "Show failed payments"];

export function Assistant() {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);

  async function send(text: string) {
    if (!text.trim()) return;
    setMsgs((m) => [...m, { role: "user", text }]);
    setInput("");
    setBusy(true);
    try {
      const reply = (await postJson("/api/assistant", { message: text })) as unknown as Reply;
      setMsgs((m) => [...m, { role: "assistant", reply }]);
      router.refresh();
    } catch (e) {
      setMsgs((m) => [...m, { role: "error", text: (e as Error).message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map((e) => <button key={e} className="rounded-full bg-white px-3 py-1 text-xs text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100" onClick={() => send(e)} disabled={busy}>{e}</button>)}
      </div>
      <div className="min-h-48 space-y-3">
        {msgs.length === 0 && <p className="text-sm text-slate-500">Ask about orders, shipments, payments, refunds or workflows. Requests are answered from live application data and respect your role.</p>}
        {msgs.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="ml-auto w-fit max-w-xl rounded-lg bg-indigo-600 px-3 py-2 text-sm text-white">{m.text}</div>
          ) : m.role === "error" ? (
            <div key={i} className="w-fit max-w-xl rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{m.text}</div>
          ) : (
            <div key={i} className={`max-w-4xl rounded-lg border px-3 py-2 text-sm ${m.reply.ok ? "border-slate-200 bg-white" : "border-rose-200 bg-rose-50 text-rose-800"}`}>
              <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">{m.reply.intent.replace(/_/g, " ")}</div>
              <p className="whitespace-pre-line">{m.reply.text}</p>
              {m.reply.rows && m.reply.rows.length > 0 && (
                <div className="mt-2 overflow-x-auto">
                  <table className="data">
                    <thead><tr>{Object.keys(m.reply.rows[0]).map((k) => <th key={k}>{k}</th>)}</tr></thead>
                    <tbody>{m.reply.rows.map((r, j) => <tr key={j}>{Object.values(r).map((v, k) => <td key={k} className="text-xs">{String(v ?? "—")}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              )}
              {m.reply.links && <div className="mt-2 flex gap-3">{m.reply.links.map((l) => <Link key={l.href} href={l.href} className="text-xs text-indigo-700 hover:underline">{l.label} →</Link>)}</div>}
            </div>
          ),
        )}
        {busy && <p className="text-sm text-slate-400">Thinking…</p>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); send(input); }} className="flex gap-2">
        <input className="input" value={input} onChange={(e) => setInput(e.target.value)} placeholder='e.g. "investigate order NC-1012"' />
        <button className="btn btn-primary" disabled={busy}>Send</button>
      </form>
    </div>
  );
}
