import { osm, place, visit } from "../../test/fixtures";
import {
  adoptRemote,
  isOwnerTouched,
  isPlaceDoc,
  mergeSynced,
  pendingPushes,
  reconcile,
  sameDoc,
  toSynced,
} from "../sync";
import { Place, Visit } from "../types";

const checkin = (start: string): Visit => ({
  ...visit(start, 0),
  source: "checkin",
});

describe("isOwnerTouched", () => {
  it("counts owner reviews, check-ins, evaluations and manual attributes", () => {
    expect(isOwnerTouched(place())).toBe(false);
    expect(isOwnerTouched(place({ visits: [visit("2026-01-01")] }))).toBe(
      false,
    );
    expect(isOwnerTouched(place({ evaluations: [] }))).toBe(false);
    expect(isOwnerTouched(place({ reviewBy: "auto", review: "cafe" }))).toBe(
      false,
    );
    expect(isOwnerTouched(place({ reviewBy: "owner", review: "cafe" }))).toBe(
      true,
    );
    expect(
      isOwnerTouched(place({ visits: [checkin("2026-01-01T09:00:00Z")] })),
    ).toBe(true);
    expect(
      isOwnerTouched(
        place({ evaluations: [{ at: "2026-01-01", wifi: "ok" }] }),
      ),
    ).toBe(true);
    expect(isOwnerTouched(place({ manual: { chain: true } }))).toBe(true);
  });
});

describe("isPlaceDoc", () => {
  it("accepts a place and rejects partial docs", () => {
    expect(isPlaceDoc(place())).toBe(true);
    expect(isPlaceDoc({ ...place(), manual: null })).toBe(false);
    expect(isPlaceDoc({ ...place(), visits: undefined })).toBe(false);
    expect(isPlaceDoc([])).toBe(false);
  });
});

describe("toSynced", () => {
  it("keeps check-ins only and drops OSM candidates", () => {
    const synced = toSynced(
      place({
        visits: [
          visit("2026-01-01T08:00:00Z"),
          checkin("2026-02-01T09:00:00Z"),
        ],
        osm: osm(),
        osmCandidates: [osm({}, "node/2")],
      }),
    );
    expect(synced.visits).toEqual([checkin("2026-02-01T09:00:00Z")]);
    expect(synced).not.toHaveProperty("osmCandidates");
    expect(synced.osm).toEqual(osm());
  });
});

describe("mergeSynced", () => {
  it("unions check-ins and evaluations, and the newest evaluation sets manual", () => {
    const local = place({
      visits: [checkin("2026-01-01T09:00:00Z")],
      manual: { wifi: "weak", notes: "local" },
      evaluations: [{ at: "2026-01-01T09:00:00Z", wifi: "weak" }],
    });
    const remote = place({
      visits: [checkin("2026-03-01T09:00:00Z")],
      manual: { wifi: "strong" },
      evaluations: [{ at: "2026-03-01T09:00:00Z", wifi: "strong" }],
    });
    const merged = mergeSynced(local, remote);
    expect(merged.visits.map((v) => v.start)).toEqual([
      "2026-01-01T09:00:00Z",
      "2026-03-01T09:00:00Z",
    ]);
    expect(merged.evaluations).toHaveLength(2);
    expect(merged.manual).toEqual({ wifi: "strong", notes: "local" });
  });

  it("keeps manual as is when there are no evaluations", () => {
    const merged = mergeSynced(
      place({ manual: { chain: true } }),
      place({ manual: { chain: false } }),
    );
    expect(merged.manual).toEqual({ chain: true });
  });
});

describe("sameDoc", () => {
  it("ignores key order and undefined values", () => {
    expect(
      sameDoc({ a: 1, b: [{ c: 2, d: 3 }] }, { b: [{ d: 3, c: 2 }], a: 1 }),
    ).toBe(true);
    expect(sameDoc({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameDoc({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameDoc({ a: null }, { a: null })).toBe(true);
  });
});

const stored = (doc: Place, version = "v1") => ({ version, doc });
const dataset = (places: Place[] = [place()]) => ({
  version: 1 as const,
  places,
});

describe("adoptRemote", () => {
  it("takes the stored doc but keeps local Timeline visits and OSM candidates", () => {
    const local = place({
      review: "cafe",
      visits: [visit("2026-01-01T08:00:00Z"), checkin("2026-01-05T09:00:00Z")],
      osmCandidates: [osm({}, "node/2")],
    });
    const remote = place({
      review: "not-cafe",
      visits: [
        checkin("2026-01-01T08:30:00Z"),
        checkin("2026-03-01T09:00:00Z"),
      ],
    });
    const adopted = adoptRemote(local, remote);
    expect(adopted.review).toBe("not-cafe");
    expect(adopted.visits.map((v) => v.start)).toEqual([
      "2026-01-01T08:00:00Z",
      "2026-03-01T09:00:00Z",
    ]);
    expect(adopted.osmCandidates).toEqual([osm({}, "node/2")]);
    expect(adoptRemote(place(), remote)).not.toHaveProperty("osmCandidates");
  });
});

describe("reconcile", () => {
  it("adds places the browser doesn't have, which restores a cleared browser", () => {
    const remote = place({ id: "o:node/9", reviewBy: "owner", review: "cafe" });
    const result = reconcile(dataset([]), [stored(remote)], {});
    expect(result.changed).toBe(true);
    expect(result.dataset.places).toEqual([remote]);
    expect(result.bases).toEqual({ "o:node/9": stored(remote) });
  });

  it("merges into a local place without a base, resolving aliases", () => {
    const local = place({
      id: "g:keep",
      aliases: ["g:old"],
      visits: [visit("2026-01-01T08:00:00Z")],
    });
    const remote = place({
      id: "g:old",
      visits: [checkin("2026-02-01T09:00:00Z")],
    });
    const result = reconcile(dataset([local]), [stored(remote)], {});
    expect(result.dataset.places).toHaveLength(1);
    expect(result.dataset.places[0]?.id).toBe("g:keep");
    expect(result.dataset.places[0]?.visits).toHaveLength(2);
  });

  it("takes the store's values when this browser hasn't changed the place since its base", () => {
    const local = place({ review: "cafe", reviewBy: "owner" });
    const base = stored(toSynced(local), "v1");
    const moved = stored({ ...toSynced(local), review: "not-cafe" }, "v2");
    const result = reconcile(dataset([local]), [moved], { [local.id]: base });
    expect(result.dataset.places[0]?.review).toBe("not-cafe");
    expect(result.bases[local.id]).toBe(moved);
  });

  it("merges when both sides changed since the base", () => {
    const local = place({
      reviewBy: "owner",
      visits: [checkin("2026-01-01T09:00:00Z")],
    });
    const base = stored({ ...toSynced(local), visits: [] }, "v1");
    const moved = stored(
      { ...toSynced(local), visits: [checkin("2026-02-01T09:00:00Z")] },
      "v2",
    );
    const result = reconcile(dataset([local]), [moved], { [local.id]: base });
    expect(result.dataset.places[0]?.visits).toHaveLength(2);
  });

  it("ignores stored docs that aren't places", () => {
    const before = dataset([]);
    const junk = [
      { version: "v1", doc: { id: "x" } as unknown as Place },
      { version: "v1", doc: null as unknown as Place },
    ];
    const result = reconcile(before, junk, {});
    expect(result.changed).toBe(false);
    expect(result.bases).toEqual({});
  });

  it("skips places whose stored version matches the base, and reports no change", () => {
    const local = place({ visits: [checkin("2026-02-01T09:00:00Z")] });
    const before = dataset([local]);
    const same = stored({ ...toSynced(local), review: "cafe" }, "v1");
    const result = reconcile(before, [same], { [local.id]: same });
    expect(result.changed).toBe(false);
    expect(result.dataset).toBe(before);
    const equal = stored(toSynced(local), "v2");
    expect(reconcile(before, [equal], {}).changed).toBe(false);
  });
});

describe("pendingPushes", () => {
  const touched = place({
    id: "g:t",
    reviewBy: "owner",
    review: "cafe",
    visits: [visit("2026-01-01T08:00:00Z")],
  });
  const local = dataset([touched, place({ id: "g:u" })]);

  it("pushes owner-touched places without a base, without a version", () => {
    expect(pendingPushes(local, {})).toEqual([{ doc: toSynced(touched) }]);
  });

  it("pushes places changed since their base, with its version", () => {
    const stale = stored({ ...toSynced(touched), review: "pending" }, "v1");
    expect(pendingPushes(local, { "g:t": stale })).toEqual([
      { doc: toSynced(touched), version: "v1" },
    ]);
    expect(
      pendingPushes(local, { "g:t": stored(toSynced(touched), "v2") }),
    ).toEqual([]);
  });
});
