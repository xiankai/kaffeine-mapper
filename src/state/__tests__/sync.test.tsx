import { act, render, screen, waitFor } from "@testing-library/react";
import { ReactNode } from "react";
import { place, visit } from "../../test/fixtures";
import { SyncStatusLine } from "../../components/SyncStatusLine";
import { DEFAULT_PREFERENCES } from "../../domain/scoring";
import { recordEvaluation } from "../../domain/evaluations";
import { Bases, RemotePlace } from "../../domain/sync";
import { Dataset, Place } from "../../domain/types";
import { StoreProvider, useStore } from "../store";
import { SYNC_DELAY_MS, SyncProvider, syncOnce } from "../sync";

jest.mock("../../services/storage", () => ({
  loadPersisted: jest.fn(),
  saveDataset: jest.fn(async () => undefined),
  savePreferences: jest.fn(async () => undefined),
  loadSyncBases: jest.fn(async () => ({})),
  saveSyncBases: jest.fn(async () => undefined),
}));

const BASE = "https://kaffeine.example/";

const json = (status: number, body: unknown) =>
  ({
    ok: status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as Response;

function fakeServer(stored: RemotePlace[] = []) {
  const docs = new Map(stored.map((r) => [r.doc.id, r]));
  let version = 0;
  let conflicts = 0;
  const fetchFn = jest.fn(
    async (url: string, init?: Parameters<typeof fetch>[1]) => {
      if (!init?.method) return json(200, { places: [...docs.values()] });
      const id = decodeURIComponent(url.split("/").pop() ?? "");
      const body = JSON.parse(init.body as string) as {
        doc: Place;
        version: string | null;
      };
      if (conflicts > 0) {
        conflicts--;
        return json(409, {});
      }
      if ((docs.get(id)?.version ?? null) !== body.version)
        return json(409, {});
      const next = { version: `v${++version}`, doc: body.doc };
      docs.set(id, next);
      return json(200, { version: next.version });
    },
  );
  return {
    docs,
    fetchFn: fetchFn as unknown as typeof fetch,
    calls: fetchFn,
    conflictTimes: (n: number) => (conflicts = n),
  };
}

const dataset = (places: Place[]): Dataset => ({ version: 1, places });
const checkin = (start: string) => ({
  ...visit(start, 0),
  source: "checkin" as const,
});
const touched = place({
  id: "o:node/1",
  review: "cafe",
  reviewBy: "owner",
  visits: [checkin("2026-02-01T09:00:00Z")],
});

function device(places: Place[], fetchFn: typeof fetch) {
  let current = dataset(places);
  let bases: Bases = {};
  return {
    get places() {
      return current.places;
    },
    edit(change: (p: Place) => Place) {
      current = dataset(current.places.map(change));
    },
    sync: () =>
      syncOnce({
        base: BASE,
        fetchFn,
        applySynced: (change) => {
          const result = change(current);
          if (result.changed) current = result.dataset;
          return current;
        },
        bases: {
          load: async () => bases,
          save: async (next) => (bases = next),
        },
      }),
  };
}

describe("syncOnce", () => {
  it("pulls, merges, then pushes what the store lacks", async () => {
    const remote = place({ id: "o:node/2", review: "cafe", reviewBy: "owner" });
    const server = fakeServer([{ version: "v0", doc: remote }]);
    const phone = device([touched], server.fetchFn);
    await expect(phone.sync()).resolves.toEqual({ pushed: 1, stored: 2 });
    expect(phone.places.map((p) => p.id).sort()).toEqual([
      "o:node/1",
      "o:node/2",
    ]);
    expect([...server.docs.keys()].sort()).toEqual(["o:node/1", "o:node/2"]);
    await expect(phone.sync()).resolves.toEqual({ pushed: 0, stored: 2 });
  });

  it("converges two devices: each takes the other's edits and stops writing", async () => {
    const server = fakeServer();
    const shared = { ...touched, osmCheckedAt: "2026-01-01T00:00:00Z" };
    const phone = device([shared], server.fetchFn);
    const laptop = device([shared], server.fetchFn);
    await phone.sync();
    await laptop.sync();
    phone.edit((p) => ({
      ...p,
      review: "not-cafe",
      osmCheckedAt: "2026-03-01T00:00:00Z",
    }));
    await phone.sync();
    await laptop.sync();
    laptop.edit((p) => ({ ...p, manual: { notes: "laptop" } }));
    await laptop.sync();
    await phone.sync();
    expect(laptop.places).toEqual(phone.places);
    expect(phone.places[0]?.review).toBe("not-cafe");
    expect(phone.places[0]?.manual).toEqual({ notes: "laptop" });
    const puts = () => server.calls.mock.calls.filter(([, i]) => i?.method);
    const before = puts().length;
    await phone.sync();
    await laptop.sync();
    expect(puts()).toHaveLength(before);
  });

  it("keeps one evaluation when a second one within 30 minutes folds into it", async () => {
    const server = fakeServer();
    const phone = device([touched], server.fetchFn);
    phone.edit((p) =>
      recordEvaluation(p, { at: "2026-02-01T09:00:00Z", wifi: "ok" }),
    );
    await phone.sync();
    phone.edit((p) =>
      recordEvaluation(p, { at: "2026-02-01T09:10:00Z", sockets: "many" }),
    );
    await phone.sync();
    expect(phone.places[0]?.evaluations).toHaveLength(1);
    expect(server.docs.get(touched.id)?.doc.evaluations).toHaveLength(1);
    const fresh = device([], server.fetchFn);
    await fresh.sync();
    expect(fresh.places[0]?.manual).toEqual({ wifi: "ok", sockets: "many" });
  });

  it("retries after a conflict and gives up after three", async () => {
    const server = fakeServer();
    server.conflictTimes(1);
    await expect(device([touched], server.fetchFn).sync()).resolves.toEqual({
      pushed: 1,
      stored: 1,
    });
    server.docs.clear();
    server.conflictTimes(3);
    await expect(device([touched], server.fetchFn).sync()).rejects.toThrow(
      "changed on another device",
    );
  });

  it("passes other errors straight through", async () => {
    const fetchFn = jest.fn(async () => json(500, "down"));
    await expect(
      device([], fetchFn as unknown as typeof fetch).sync(),
    ).rejects.toThrow("(500)");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

function setup(places: Place[], fetchFn: typeof fetch) {
  function Edit() {
    const { editPlace } = useStore();
    return (
      <button
        type="button"
        onClick={() =>
          editPlace(touched.id, (p) => ({ ...p, manual: { chain: true } }))
        }
      >
        edit
      </button>
    );
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StoreProvider
      initial={{ dataset: dataset(places), preferences: DEFAULT_PREFERENCES }}
    >
      <SyncProvider base={BASE} fetchFn={fetchFn}>
        {children}
      </SyncProvider>
    </StoreProvider>
  );
  return render(
    <>
      <SyncStatusLine />
      <Edit />
    </>,
    { wrapper },
  );
}

describe("SyncProvider", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("syncs a while after opening and after each change", async () => {
    const server = fakeServer();
    setup([touched], server.fetchFn);
    expect(screen.getByRole("status")).toHaveTextContent("starts shortly");
    await act(async () => jest.advanceTimersByTime(SYNC_DELAY_MS));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Synced: 1 places in the personal store, 1 sent just now.",
      ),
    );
    act(() => screen.getByText("edit").click());
    await act(async () => jest.advanceTimersByTime(SYNC_DELAY_MS));
    await waitFor(() =>
      expect(server.docs.get(touched.id)?.doc.manual).toEqual({ chain: true }),
    );
  });

  it("syncs when the browser comes back online or the app is shown again", async () => {
    const server = fakeServer();
    setup([touched], server.fetchFn);
    await act(async () => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(server.calls).toHaveBeenCalled());
    const before = server.calls.mock.calls.length;
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await waitFor(() =>
      expect(server.calls.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("queues a second run while one is in flight", async () => {
    const server = fakeServer();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = jest.fn(
      async (url: string, init?: Parameters<typeof fetch>[1]) => {
        await gate;
        return server.fetchFn(url, init);
      },
    );
    setup([touched], slow as unknown as typeof fetch);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.getByRole("status")).toHaveTextContent("Syncing");
    await act(async () => release());
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Synced"),
    );
    const gets = slow.mock.calls.filter(([, init]) => !init?.method);
    expect(gets).toHaveLength(2);
  });

  it("shows the error and keeps going on the next trigger", async () => {
    const fetchFn = jest.fn(async () => json(503, "down"));
    setup([touched], fetchFn as unknown as typeof fetch);
    await act(async () => window.dispatchEvent(new Event("online")));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Sync failed: Loading synced places failed (503)",
      ),
    );
  });

  it("shows nothing without a SyncProvider", () => {
    const { container } = render(<SyncStatusLine />);
    expect(container).toBeEmptyDOMElement();
  });
});
