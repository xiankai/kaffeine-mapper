import { place } from "../../test/fixtures";
import { fetchRemote, pushPlace, SyncConflict } from "../sync";

const BASE = "https://kaffeine.example/app/";

const reply = (status: number, body: unknown = {}) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  }) as Response;

describe("fetchRemote", () => {
  it("reads the stored places from api/places under the app's base", async () => {
    const places = [{ version: "v1", doc: place() }];
    const fetchFn = jest.fn(async () => reply(200, { places }));
    await expect(fetchRemote(BASE, fetchFn)).resolves.toEqual(places);
    expect(fetchFn).toHaveBeenCalledWith(
      "https://kaffeine.example/app/api/places",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("throws with the status and body on failure", async () => {
    const fetchFn = jest.fn(async () => reply(502, "bad gateway"));
    await expect(fetchRemote(BASE, fetchFn)).rejects.toThrow(
      "Loading synced places failed (502) bad gateway",
    );
  });

  it("still throws when the error body can't be read", async () => {
    const fetchFn = jest.fn(
      async () =>
        ({
          ok: false,
          status: 500,
          text: async () => Promise.reject(new Error("gone")),
        }) as unknown as Response,
    );
    await expect(fetchRemote(BASE, fetchFn)).rejects.toThrow(
      "Loading synced places failed (500)",
    );
  });
});

describe("pushPlace", () => {
  const doc = place({ id: "g:a/b" });

  it("PUTs the doc as JSON with its version and returns the new version", async () => {
    const fetchFn = jest.fn(async () => reply(200, { version: "v2" }));
    await expect(
      pushPlace(BASE, { doc, version: "v1" }, fetchFn),
    ).resolves.toBe("v2");
    expect(fetchFn).toHaveBeenCalledWith(
      "https://kaffeine.example/app/api/places/g%3Aa%2Fb",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doc, version: "v1" }),
      },
    );
  });

  it("sends a null version for a new place", async () => {
    const fetchFn = jest.fn(async () => reply(201, { version: "v1" }));
    await pushPlace(BASE, { doc }, fetchFn);
    const init = (
      fetchFn.mock.calls[0] as unknown as [string, Parameters<typeof fetch>[1]]
    )[1];
    expect(JSON.parse(init.body as string)).toEqual({ doc, version: null });
  });

  it("raises a conflict on 409 and an error otherwise", async () => {
    await expect(
      pushPlace(
        BASE,
        { doc },
        jest.fn(async () => reply(409)),
      ),
    ).rejects.toBeInstanceOf(SyncConflict);
    await expect(
      pushPlace(
        BASE,
        { doc },
        jest.fn(async () => reply(403, "origin")),
      ),
    ).rejects.toThrow("Saving g:a/b failed (403) origin");
  });
});
