import { osm, place, visit } from "../../test/fixtures";
import {
  applyRemote,
  isOwnerTouched,
  mergeSynced,
  pendingPushes,
  sameDoc,
  toSynced,
} from "../sync";
import { Visit } from "../types";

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

describe("applyRemote", () => {
  const dataset = (places = [place()]) => ({ version: 1 as const, places });

  it("adds places the browser doesn't have, which restores a cleared browser", () => {
    const remote = place({ id: "o:node/9", reviewBy: "owner", review: "cafe" });
    const applied = applyRemote(dataset([]), [remote]);
    expect(applied.changed).toBe(true);
    expect(applied.dataset.places).toEqual([remote]);
  });

  it("merges into a local place, resolving aliases", () => {
    const local = place({
      id: "g:keep",
      aliases: ["g:old"],
      visits: [visit("2026-01-01T08:00:00Z")],
    });
    const remote = place({
      id: "g:old",
      visits: [checkin("2026-02-01T09:00:00Z")],
    });
    const applied = applyRemote(dataset([local]), [remote]);
    expect(applied.changed).toBe(true);
    expect(applied.dataset.places).toHaveLength(1);
    expect(applied.dataset.places[0]?.id).toBe("g:keep");
    expect(applied.dataset.places[0]?.visits).toHaveLength(2);
  });

  it("reports no change and keeps the same dataset when nothing is new", () => {
    const local = place({ visits: [checkin("2026-02-01T09:00:00Z")] });
    const before = dataset([local]);
    const applied = applyRemote(before, [toSynced(local)]);
    expect(applied.changed).toBe(false);
    expect(applied.dataset).toBe(before);
  });
});

describe("pendingPushes", () => {
  const touched = place({
    id: "g:t",
    reviewBy: "owner",
    review: "cafe",
    visits: [visit("2026-01-01T08:00:00Z")],
  });
  const dataset = {
    version: 1 as const,
    places: [touched, place({ id: "g:u" })],
  };

  it("pushes owner-touched places the store lacks, without a version", () => {
    expect(pendingPushes(dataset, [])).toEqual([{ doc: toSynced(touched) }]);
  });

  it("pushes changed places with the stored version and skips equal ones", () => {
    const stale = {
      version: "v1",
      doc: { ...toSynced(touched), review: "pending" as const },
    };
    expect(pendingPushes(dataset, [stale])).toEqual([
      { doc: toSynced(touched), version: "v1" },
    ]);
    expect(
      pendingPushes(dataset, [{ version: "v2", doc: toSynced(touched) }]),
    ).toEqual([]);
  });
});
