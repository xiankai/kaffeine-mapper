import { SyncStatus, useSyncStatus } from "../state/sync";

function describe(status: SyncStatus): string {
  switch (status.kind) {
    case "idle":
      return "Sync to the personal store starts shortly.";
    case "syncing":
      return "Syncing with the personal store…";
    case "synced":
      return `Synced: ${status.stored} places in the personal store, ${status.pushed} sent just now.`;
    case "error":
      return `Sync failed: ${status.text} It retries on the next change or when you come back online.`;
  }
}

export function SyncStatusLine() {
  const status = useSyncStatus();
  if (!status) return null;
  return (
    <p role="status" className={`sync ${status.kind}`}>
      {describe(status)}
    </p>
  );
}
