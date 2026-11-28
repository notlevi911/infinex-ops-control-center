"use client";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="rounded-lg border border-rose-200 bg-rose-50 p-6">
      <h2 className="font-semibold text-rose-800">Something went wrong loading this page</h2>
      <p className="mt-1 text-sm text-rose-700">{error.message || "Unexpected error"}{error.digest ? ` (ref ${error.digest})` : ""}</p>
      <button className="btn mt-4" onClick={reset}>Try again</button>
    </div>
  );
}
