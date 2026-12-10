import {
  createContext,
  ReactNode,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Bases, pendingPushes, reconcile } from "../domain/sync";
import { loadSyncBases, saveSyncBases } from "../services/storage";
import { fetchRemote, pushPlace, SyncConflict } from "../services/sync";
import { Store, useStore } from "./store";

export const SYNC_DELAY_MS = 5000;
const MAX_ATTEMPTS = 3;

export type SyncStatus =
  | { kind: "idle" }
  | { kind: "syncing" }
  | { kind: "synced"; at: string; pushed: number; stored: number }
  | { kind: "error"; text: string };

export interface BaseStore {
  load: () => Promise<Bases>;
  save: (bases: Bases) => Promise<unknown>;
}

const idbBases: BaseStore = { load: loadSyncBases, save: saveSyncBases };

export interface SyncDeps {
  base: string;
  applySynced: Store["applySynced"];
  fetchFn?: typeof fetch;
  bases?: BaseStore;
}

export interface SyncResult {
  pushed: number;
  stored: number;
}

async function attempt(deps: SyncDeps): Promise<SyncResult> {
  const store = deps.bases ?? idbBases;
  const remote = await fetchRemote(deps.base, deps.fetchFn);
  let bases = await store.load();
  const dataset = deps.applySynced((current) => {
    const reconciled = reconcile(current, remote, bases);
    bases = reconciled.bases;
    return reconciled;
  });
  await store.save(bases);
  const pushes = pendingPushes(dataset, bases);
  for (const push of pushes) {
    const version = await pushPlace(deps.base, push, deps.fetchFn);
    bases = { ...bases, [push.doc.id]: { version, doc: push.doc } };
    await store.save(bases);
  }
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

function useSyncRunner({ base, applySynced, fetchFn }: SyncDeps) {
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
          applySynced,
          ...(fetchFn && { fetchFn }),
        });
        setStatus({ kind: "synced", at: new Date().toISOString(), ...result });
      } while (againRef.current);
    } catch (error) {
      setStatus({ kind: "error", text: errorText(error) });
    } finally {
      runningRef.current = false;
    }
  }, [base, applySynced, fetchFn]);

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
  const { ready, dataset, applySynced } = useStore();
  const { status, run } = useSyncRunner({
    base,
    applySynced,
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
