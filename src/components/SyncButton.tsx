"use client";
import { ActionButton } from "./ActionButton";

/** "Sync now" button. Lives in a client component because the success formatter is a function,
 *  and functions can't be passed as props from a server component. */
export function SyncButton({ className }: { className?: string }) {
  return (
    <ActionButton
      className={className}
      url="/api/sync"
      label="Sync now"
      pendingLabel="Syncing…"
      success={(r) => `Sync ${(r.run as { status: string }).status.toLowerCase()}`}
    />
  );
}
