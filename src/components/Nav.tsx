"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Dashboard" },
  { href: "/orders", label: "Orders" },
  { href: "/approvals", label: "Approvals" },
  { href: "/workflows", label: "Workflows" },
  { href: "/integrations", label: "Integrations" },
  { href: "/audit", label: "Audit log" },
  { href: "/assistant", label: "Assistant" },
];

export function Nav({ pendingApprovals }: { pendingApprovals: number }) {
  const path = usePathname();
  return (
    <nav className="flex flex-wrap gap-1">
      {LINKS.map((l) => {
        const active = l.href === "/" ? path === "/" : path.startsWith(l.href);
        return (
          <Link key={l.href} href={l.href} className={`rounded px-2.5 py-1 text-sm ${active ? "bg-white/15 text-white" : "text-slate-300 hover:text-white"}`}>
            {l.label}
            {l.href === "/approvals" && pendingApprovals > 0 && <span className="ml-1 rounded-full bg-amber-400 px-1.5 text-xs font-semibold text-slate-900">{pendingApprovals}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
