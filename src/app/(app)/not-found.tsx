import Link from "next/link";

export default function NotFound() {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="font-semibold">Not found</h2>
      <p className="mt-1 text-sm text-slate-600">That record does not exist in the local database. It may not have been synced yet.</p>
      <Link href="/orders" className="btn mt-4">Back to orders</Link>
    </div>
  );
}
