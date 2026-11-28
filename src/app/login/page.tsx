"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

const DEMO = [
  { email: "operator@nova.test", role: "Operator", note: "view + initiate cancellations/refunds" },
  { email: "manager@nova.test", role: "Manager", note: "initiate + approve refunds" },
  { email: "viewer@nova.test", role: "Viewer", note: "read-only" },
];

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("operator@nova.test");
  const [password, setPassword] = useState("demo1234");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Login failed");
      router.replace("/");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setPending(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="text-xs font-semibold uppercase tracking-widest text-indigo-600">NovaCommerce</div>
          <h1 className="mt-1 text-2xl font-semibold">Operations Control Center</h1>
        </div>
        <form onSubmit={submit} className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
          </div>
          <div>
            <label className="label" htmlFor="password">Password</label>
            <input id="password" type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </div>
          {error && <p className="text-sm text-rose-600">{error}</p>}
          <button className="btn btn-primary w-full justify-center" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
        </form>
        <div className="mt-4 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm">
          <div className="mb-2 font-medium text-slate-700">Demo accounts (password <code>demo1234</code>)</div>
          <ul className="space-y-1.5">
            {DEMO.map((d) => (
              <li key={d.email}>
                <button type="button" className="text-left text-indigo-700 hover:underline" onClick={() => { setEmail(d.email); setPassword("demo1234"); }}>
                  {d.role}: {d.email}
                </button>
                <div className="text-xs text-slate-500">{d.note}</div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </main>
  );
}
