import { dropCoveredCheckins, isCheckin } from "./checkin";
import { foldEvaluation } from "./evaluations";
import { mergePlace } from "./merge";
import { Dataset, ManualAttributes, Place } from "./types";

export interface RemotePlace {
  version: string;
  doc: Place;
}

export type Bases = Record<string, RemotePlace>;

export interface Push {
  doc: Place;
  version?: string;
}

const hasKeys = (value: object) => Object.keys(value).length > 0;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function isPlaceDoc(value: unknown): value is Place {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.lat === "number" &&
    typeof value.lng === "number" &&
    typeof value.review === "string" &&
    Array.isArray(value.visits) &&
    Array.isArray(value.sources) &&
    Array.isArray(value.lists) &&
    isObject(value.manual)
  );
}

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

export function adoptRemote(local: Place, remote: Place): Place {
  const visits = [
    ...local.visits.filter((v) => !isCheckin(v)),
    ...remote.visits,
  ].sort((a, b) => a.start.localeCompare(b.start));
  return {
    ...remote,
    visits: dropCoveredCheckins(visits),
    ...(local.osmCandidates && { osmCandidates: local.osmCandidates }),
  };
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

function incoming(
  existing: Place | undefined,
  remote: Place,
  base: RemotePlace | undefined,
): Place {
  if (!existing) return remote;
  const unchangedHere = base && sameDoc(toSynced(existing), base.doc);
  return unchangedHere
    ? adoptRemote(existing, remote)
    : mergeSynced(existing, remote);
}

export interface Reconciled {
  dataset: Dataset;
  changed: boolean;
  bases: Bases;
}

export function reconcile(
  dataset: Dataset,
  remote: RemotePlace[],
  bases: Bases,
): Reconciled {
  const byId = new Map(dataset.places.map((p) => [p.id, p]));
  const aliases = aliasIndex(dataset.places);
  const nextBases: Bases = { ...bases };
  let changed = false;
  for (const stored of remote.filter((r) => isPlaceDoc(r.doc))) {
    const base = bases[stored.doc.id];
    nextBases[stored.doc.id] = stored;
    if (base?.version === stored.version) continue;
    const id = aliases.get(stored.doc.id) ?? stored.doc.id;
    const existing = byId.get(id);
    const next = incoming(existing, { ...stored.doc, id }, base);
    if (existing && sameDoc(existing, next)) continue;
    byId.set(id, next);
    changed = true;
  }
  return {
    dataset: changed ? { ...dataset, places: [...byId.values()] } : dataset,
    changed,
    bases: nextBases,
  };
}

export function pendingPushes(dataset: Dataset, bases: Bases): Push[] {
  return dataset.places
    .filter(isOwnerTouched)
    .map(toSynced)
    .flatMap((doc) => {
      const base = bases[doc.id];
      if (!base) return [{ doc }];
      if (sameDoc(base.doc, doc)) return [];
      return [{ doc, version: base.version }];
    });
}
