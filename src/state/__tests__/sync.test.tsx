import { act, render, screen, waitFor } from "@testing-library/react";
import { ReactNode } from "react";
import { place, visit } from "../../test/fixtures";
import { SyncStatusLine } from "../../components/SyncStatusLine";
import { DEFAULT_PREFERENCES } from "../../domain/scoring";
import { RemotePlace } from "../../domain/sync";
import { Dataset, Place } from "../../domain/types";
import { StoreProvider, useStore } from "../store";
import { SYNC_DELAY_MS, SyncProvider, syncOnce } from "../sync";

jest.mock("../../services/storage", () => ({
  loadPersisted: jest.fn(),
  saveDataset: jest.fn(async () => undefined),
  savePreferences: jest.fn(async () => undefined),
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
const touched = place({
  id: "o:node/1",
  review: "cafe",
  reviewBy: "owner",
  visits: [{ ...visit("2026-02-01T09:00:00Z", 0), source: "checkin" }],
});

describe("syncOnce", () => {
  it("pulls, merges, then pushes what the store lacks", async () => {
    const remote = place({ id: "o:node/2", review: "cafe", reviewBy: "owner" });
    const server = fakeServer([{ version: "v0", doc: remote }]);
    let local = dataset([touched]);
    const applyRemote = jest.fn((places: Place[]) => {
      local = dataset([...local.places, ...places]);
      return local;
    });
    await expect(
      syncOnce({ base: BASE, applyRemote, fetchFn: server.fetchFn }),
    ).resolves.toEqual({ pushed: 1, stored: 2 });
    expect(applyRemote).toHaveBeenCalledWith([remote]);
    expect([...server.docs.keys()].sort()).toEqual(["o:node/1", "o:node/2"]);
  });

  it("retries after a conflict and gives up after three", async () => {
    const server = fakeServer();
    const applyRemote = () => dataset([touched]);
    server.conflictTimes(1);
    await expect(
      syncOnce({ base: BASE, applyRemote, fetchFn: server.fetchFn }),
    ).resolves.toEqual({ pushed: 1, stored: 1 });
    server.docs.clear();
    server.conflictTimes(3);
    await expect(
      syncOnce({ base: BASE, applyRemote, fetchFn: server.fetchFn }),
    ).rejects.toThrow("changed on another device");
  });

  it("passes other errors straight through", async () => {
    const fetchFn = jest.fn(async () => json(500, "down"));
    await expect(
      syncOnce({
        base: BASE,
        applyRemote: () => dataset([]),
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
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
