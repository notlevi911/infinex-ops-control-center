import Link from "next/link";
import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { Nav } from "@/components/Nav";
import { LogoutButton } from "@/components/LogoutButton";
import { ago } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  const [health, pending, lastSync] = await Promise.all([
    prisma.serviceHealth.findMany({ orderBy: { service: "asc" } }),
    prisma.approval.count({ where: { status: "PENDING" } }),
    prisma.syncRun.findFirst({ where: { finishedAt: { not: null } }, orderBy: { startedAt: "desc" } }),
  ]);
  const unhealthy = health.filter((h) => h.status !== "UP");
  return (
    <div className="min-h-screen">
      <header className="bg-slate-900 text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-5">
            <Link href="/" className="text-sm font-semibold tracking-tight">Nova<span className="text-indigo-300">Ops</span></Link>
            <Nav pendingApprovals={pending} />
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-slate-300">{user.email}</span>
            <span className="rounded bg-indigo-500/30 px-1.5 py-0.5 text-xs font-semibold text-indigo-100">{user.role}</span>
            <LogoutButton />
          </div>
        </div>
      </header>
      {unhealthy.length > 0 && (
        <div className="border-b border-amber-300 bg-amber-50">
          <div className="mx-auto max-w-7xl px-4 py-2 text-sm text-amber-900">
            <strong>Integration issue:</strong>{" "}
            {unhealthy.map((h) => `${h.service} is ${h.status.toLowerCase()} (since ${ago(h.lastCheckedAt)})`).join(" · ")}. Showing cached data
            {lastSync ? ` from the last sync ${ago(lastSync.finishedAt)}` : ""}. Actions that need these services may fail and will be recorded.{" "}
            <Link href="/integrations" className="font-medium underline">Details</Link>
          </div>
        </div>
      )}
      <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
    </div>
  );
}
