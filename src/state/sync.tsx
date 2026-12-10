import {
  createContext,
  ReactNode,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { pendingPushes } from "../domain/sync";
import { Dataset, Place } from "../domain/types";
import { fetchRemote, pushPlace, SyncConflict } from "../services/sync";
import { useStore } from "./store";

export const SYNC_DELAY_MS = 5000;
const MAX_ATTEMPTS = 3;

export type SyncStatus =
  | { kind: "idle" }
  | { kind: "syncing" }
  | { kind: "synced"; at: string; pushed: number; stored: number }
  | { kind: "error"; text: string };

export interface SyncDeps {
  base: string;
  applyRemote: (places: Place[]) => Dataset;
  fetchFn?: typeof fetch;
}

export interface SyncResult {
  pushed: number;
  stored: number;
}

async function attempt(deps: SyncDeps): Promise<SyncResult> {
  const remote = await fetchRemote(deps.base, deps.fetchFn);
  const dataset = deps.applyRemote(remote.map((r) => r.doc));
  const pushes = pendingPushes(dataset, remote);
  for (const push of pushes) await pushPlace(deps.base, push, deps.fetchFn);
  const added = pushes.filter((p) => p.version === undefined).length;
  return { pushed: pushes.length, stored: remote.length + added };
}

export async function syncOnce(deps: SyncDeps): Promise<SyncResult> {
  for (let tries = 1; ; tries++) {
    try {
      return await attempt(deps);
    } catch (error) {
      if (!(error instanceof SyncConflict) || tries >= MAX_ATTEMPTS)
        throw error;
    }
  }
}

const SyncContext = createContext<SyncStatus | undefined>(undefined);

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function useSyncRunner({ base, applyRemote, fetchFn }: SyncDeps) {
  const [status, setStatus] = useState<SyncStatus>({ kind: "idle" });
  const runningRef = useRef(false);
  const againRef = useRef(false);

  const run = useCallback(async () => {
    if (runningRef.current) {
      againRef.current = true;
      return;
    }
    runningRef.current = true;
    setStatus({ kind: "syncing" });
    try {
      do {
        againRef.current = false;
        const result = await syncOnce({
          base,
          applyRemote,
          ...(fetchFn && { fetchFn }),
        });
        setStatus({ kind: "synced", at: new Date().toISOString(), ...result });
      } while (againRef.current);
    } catch (error) {
      setStatus({ kind: "error", text: errorText(error) });
    } finally {
      runningRef.current = false;
    }
  }, [base, applyRemote, fetchFn]);

  return { status, run };
}

export function SyncProvider({
  children,
  base = document.baseURI,
  fetchFn,
}: {
  children: ReactNode;
  base?: string;
  fetchFn?: typeof fetch;
}) {
  const { ready, dataset, applyRemote } = useStore();
  const { status, run } = useSyncRunner({
    base,
    applyRemote,
    ...(fetchFn && { fetchFn }),
  });

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(run, SYNC_DELAY_MS);
    return () => clearTimeout(timer);
  }, [ready, dataset, run]);

  useEffect(() => {
    if (!ready) return;
    const onVisible = () => document.visibilityState === "visible" && run();
    window.addEventListener("online", run);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", run);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ready, run]);

  return <SyncContext value={status}>{children}</SyncContext>;
}

export const useSyncStatus = (): SyncStatus | undefined => use(SyncContext);
