import { isCheckin } from "./checkin";
import { foldEvaluation } from "./evaluations";
import { mergePlace } from "./merge";
import { Dataset, ManualAttributes, Place } from "./types";

export interface RemotePlace {
  version: string;
  doc: Place;
}

export interface Push {
  doc: Place;
  version?: string;
}

const hasKeys = (value: object) => Object.keys(value).length > 0;

export function isOwnerTouched(place: Place): boolean {
  return (
    place.reviewBy === "owner" ||
    place.visits.some(isCheckin) ||
    (place.evaluations?.length ?? 0) > 0 ||
    hasKeys(place.manual)
  );
}

export function toSynced(place: Place): Place {
  const { osmCandidates: _candidates, ...rest } = place;
  return { ...rest, visits: place.visits.filter(isCheckin) };
}

function refoldManual(place: Place): ManualAttributes {
  return (place.evaluations ?? []).reduce(foldEvaluation, place.manual);
}

export function mergeSynced(local: Place, remote: Place): Place {
  const merged = mergePlace(local, remote);
  return { ...merged, manual: refoldManual(merged) };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, canonical(v)]),
  );
}

export const sameDoc = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

function aliasIndex(places: Place[]): Map<string, string> {
  return new Map(
    places.flatMap((p) => (p.aliases ?? []).map((a) => [a, p.id] as const)),
  );
}

export interface Applied {
  dataset: Dataset;
  changed: boolean;
}

export function applyRemote(dataset: Dataset, remote: Place[]): Applied {
  const byId = new Map(dataset.places.map((p) => [p.id, p]));
  const aliases = aliasIndex(dataset.places);
  let changed = false;
  for (const doc of remote) {
    const id = aliases.get(doc.id) ?? doc.id;
    const existing = byId.get(id);
    const next = existing ? mergeSynced(existing, { ...doc, id }) : doc;
    if (existing && sameDoc(existing, next)) continue;
    byId.set(id, next);
    changed = true;
  }
  return changed
    ? { dataset: { ...dataset, places: [...byId.values()] }, changed }
    : { dataset, changed };
}

export function pendingPushes(dataset: Dataset, remote: RemotePlace[]): Push[] {
  const byId = new Map(remote.map((r) => [r.doc.id, r]));
  return dataset.places
    .filter(isOwnerTouched)
    .map(toSynced)
    .flatMap((doc) => {
      const current = byId.get(doc.id);
      if (!current) return [{ doc }];
      if (sameDoc(current.doc, doc)) return [];
      return [{ doc, version: current.version }];
    });
}
