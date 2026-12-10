# kaffeine-mapper

Score the cafés you've been to and the ones you've saved, on what matters for working from a café: power sockets, wi-fi (strength, time limit, fee), opening hours in your time slots, weekends, how easy it is to get a seat, and chain vs independent.

Everything runs in your browser. Your data stays in IndexedDB; coordinates and place names are sent to OpenStreetMap (Overpass, Nominatim) for matching. When you look for an unlisted café while checking in, Overpass gets the 0.01° grid square you're in (about 1 km), padded by roughly 200 m on each side, not your exact position. For chain logos on the map, each chain is looked up on Wikidata and its website's icon is fetched through Google's favicon service, which sees the chain's web domain. When a Google Maps API key is configured, Google is also used for place lookups: it gets the place IDs being looked up with the usual request details (your IP address, the site's address and its API key), and the place page loads Google's card live. Nothing Google returns is stored except the café verdict.

## Use it

1. **Import** your Google Maps Timeline export (Android: Settings → Location → Location services → Timeline → Export). Visits of 20 min to 6 h at places Google didn't label home or work become candidates. Re-import newer exports any time; only new visits are added.
2. **Import** saved lists from Google Takeout: _Saved_ (one CSV per list) and _Maps (your places)_ (Starred places GeoJSON). Saved CSVs carry no coordinates, so locate them by name, then check the match.
3. **Enrich** from OpenStreetMap: finds which places are cafés and pulls `opening_hours`, `brand`, `internet_access` and `power_supply`. Progress is saved per batch; data older than 30 days is refreshed.
4. **Review** each place (café or not) and add what OSM can't know: sockets, wi-fi strength and limit, seat availability per time slot, your rating. _Show → Visited, not evaluated yet_ lists the places you've been to but haven't evaluated yet, most visited first; with _Places → Cafés_ (the default) that's your unrated cafés. Each value shows when you last confirmed it, and one older than six months is marked stale.
5. **Check in** with _I'm here_ on Explore: it suggests known places within 150 m, and _Not listed? Find cafés on OpenStreetMap_ adds a nearby café the app doesn't know yet.
6. **Tune** the weights on the Scoring page. A criterion with no data is skipped rather than counted as zero, and each score shows how much of it is known.

## Install it

Kaffeine Mapper is an installable app (PWA): use your browser's _Install_ or _Add to Home Screen_. Once installed it works offline, and on Android and desktop Chrome it shows up in the share sheet. Share a Timeline export, a Takeout zip, a saved-list CSV or a place from Google Maps to it and it opens the Import page with the share already imported. iOS has no share target; use the file pickers there.

Each time the app opens online, places whose OpenStreetMap data is more than 30 days old are refreshed in the background.

## Pull saved places from Google

With a Google OAuth client ID configured, the Import page offers **Pull saved places from Google**, which uses the [Data Portability API](https://developers.google.com/data-portability) to fetch saved lists and starred places without a Takeout round trip. Timeline isn't available through it; keep importing the on-device export. Google only offers the API to personal accounts in the EEA, the UK and Switzerland ([availability](https://support.google.com/accounts/answer/14452558)); anyone else gets `access_denied` at sign-in and imports the Takeout zip instead.

Setup, once, in a Google Cloud project:

1. Enable the Data Portability API.
2. Create an OAuth client of type _Web application_. Add the app's URL as an authorised JavaScript origin, and the app's full URL (for example `https://<user>.github.io/kaffeine-mapper/`) as an authorised redirect URI.
3. Add the scopes `dataportability.saved.collections` and `dataportability.maps.starred_places`, and add your own account as a test user. These are restricted scopes, so anyone else needs the app verified.
4. Build with the client ID in `GOOGLE_CLIENT_ID` (`GOOGLE_CLIENT_ID=… pnpm build`). The Pages deploy sets it in `.github/workflows/deploy.yml`. Without it the button stays hidden.

On the consent screen, pick 30 or 180 days to allow a fresh pull every 24 hours; a one-time grant needs signing in again for each pull. The export can take a while, and the app resumes waiting for it the next time you pull. If the browser can't download the archive, the page links it so you can save it and import the zip by hand.

The client lives in `src/dataPortability/` with no app imports, so other projects can copy it.

## Look places up on Google

Timeline exports name no places, only Google place IDs. With a Maps API key configured, the Import page offers **Classify N pending places with Google**: it asks Google for each pending place's types (Place Details Essentials) and marks it a café, not a café, or leaves it for review when it's unclear. Only the verdict and the date it was checked are stored; Google's names and types never are. The place page also shows Google's live place card for places with a Google ID.

Setup: enable Places API (New), Places UI Kit and Maps JavaScript API, create a browser key restricted to the app's URL and those APIs, and build with it in `GOOGLE_MAPS_API_KEY`. The Pages deploy reads it from the repository secret of that name. Without it the Google features stay hidden.

## Sync to your own server

The public build keeps everything in the browser. To back up your check-ins and evaluations and share them between devices, run the container this repository builds (`Dockerfile`). It serves the app with sync switched on (`KAFFEINE_SYNC=1` at build time), plus `/api/places`, which stores one document per place you've checked in at, evaluated, reviewed or annotated in a Postgres table `places.cafes`. Timeline visits stay in the browser; re-import the Google export to bring them back.

The app syncs on open, when it comes back online, and a few seconds after each change. A browser whose storage was cleared gets its places back on the next sync. The sync state shows under _Backup_ on the Import page.

The server has no login of its own: run it where only you can reach it, such as a private network. It refuses writes whose `Origin` isn't `KAFFEINE_ORIGIN` and any that aren't JSON. Its database role needs only `SELECT, INSERT, UPDATE` on `places.cafes`.

| Variable                                                   | Meaning                                               |
| ---------------------------------------------------------- | ----------------------------------------------------- |
| `KAFFEINE_ORIGIN`                                          | the app's own origin, e.g. `https://kaffeine.example` |
| `KAFFEINE_DB_PASSWORD_FILE`                                | file holding the database password                    |
| `KAFFEINE_DB_HOST`, `KAFFEINE_DB_NAME`, `KAFFEINE_DB_USER` | default `personal-db`, `personal`, `store_kaffeine`   |

Build arguments `GOOGLE_CLIENT_ID` and `GOOGLE_MAPS_API_KEY` switch the Google features on, as in the Pages build; add the server's origin to that key and OAuth client first.

## Develop

```bash
pnpm install
pnpm dev
pnpm run quality:all
```

See [QUALITY_GATES.md](./QUALITY_GATES.md) for the enforced gates.
