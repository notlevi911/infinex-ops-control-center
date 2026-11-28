"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "./ActionButton";

export function ApprovalActions({ id, ownRequest }: { id: string; ownRequest: boolean }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function act(kind: "approve" | "reject") {
    if (kind === "reject" && !note.trim()) return setErr("Add a note explaining the rejection");
    if (kind === "approve" && !window.confirm("Approve and execute this refund via the Payment API?")) return;
    setBusy(kind);
    setErr(null);
    try {
      await postJson(`/api/approvals/${id}/${kind}`, { note: note.trim() || undefined });
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex min-w-64 flex-col gap-1.5">
      <input className="input" placeholder="Review note" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex gap-2">
        <button className="btn btn-primary" disabled={busy !== null || ownRequest} title={ownRequest ? "You requested this refund; another manager must approve it" : undefined} onClick={() => act("approve")}>
          {busy === "approve" ? "Executing…" : "Approve & refund"}
        </button>
        <button className="btn" disabled={busy !== null} onClick={() => act("reject")}>{busy === "reject" ? "Rejecting…" : "Reject"}</button>
      </div>
      {ownRequest && <span className="text-xs text-slate-500">Your own request — needs another manager (four-eyes).</span>}
      {err && <span className="text-xs text-rose-600">{err}</span>}
    </div>
  );
}
