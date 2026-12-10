import { Push, RemotePlace } from "../domain/sync";

type Fetch = typeof fetch;

export class SyncConflict extends Error {
  constructor(id: string) {
    super(`Place ${id} changed on another device.`);
  }
}

const placesUrl = (base: string, id?: string) =>
  new URL(
    id === undefined ? "api/places" : `api/places/${encodeURIComponent(id)}`,
    base,
  ).href;

async function failure(response: Response, what: string): Promise<Error> {
  const detail = await response.text().catch(() => "");
  return new Error(`${what} failed (${response.status}) ${detail}`.trim());
}

export async function fetchRemote(
  base: string,
  fetchFn: Fetch = fetch,
): Promise<RemotePlace[]> {
  const response = await fetchFn(placesUrl(base), {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!response.ok) throw await failure(response, "Loading synced places");
  const body = (await response.json()) as { places: RemotePlace[] };
  return body.places;
}

export async function pushPlace(
  base: string,
  push: Push,
  fetchFn: Fetch = fetch,
): Promise<string> {
  const response = await fetchFn(placesUrl(base, push.doc.id), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ doc: push.doc, version: push.version ?? null }),
  });
  if (response.status === 409) throw new SyncConflict(push.doc.id);
  if (!response.ok) throw await failure(response, `Saving ${push.doc.id}`);
  const body = (await response.json()) as { version: string };
  return body.version;
}
