import { act, fireEvent, screen, within } from "@testing-library/react";
import { Place } from "../../domain/types";
import { osm, place, visit } from "../../test/fixtures";
import { renderWithStore } from "../../test/render";
import { ExplorePage } from "../ExplorePage";

jest.mock("../MapPanel", () => ({
  __esModule: true,
  default: () => <div data-testid="map" />,
}));

type Locate = Geolocation["getCurrentPosition"];
type Success = Parameters<Locate>[0];
type Failure = NonNullable<Parameters<Locate>[1]>;
const getCurrentPosition = jest.fn<void, Parameters<Locate>>();

const HERE = { lat: 35.66, lng: 139.7 };
const north = (id: string, metres: number, extra = {}) =>
  place({
    id,
    name: id,
    lat: HERE.lat + metres / 111_320,
    lng: HERE.lng,
    review: "cafe",
    ...extra,
  });

const places = [
  north("Far", 600, { visits: [visit("2026-11-20T01:00:00.000Z")] }),
  north("Kiln", 30),
  north("Blue Door", 80),
];

const overpassReply = (elements: unknown[]) =>
  ({ ok: true, status: 200, json: async () => ({ elements }) }) as Response;
const osmNode = (id: number, metres: number, name: string) => ({
  type: "node",
  id,
  lat: HERE.lat + metres / 111_320,
  lon: HERE.lng,
  tags: { amenity: "cafe", name },
});
const realFetch = global.fetch;

const answerWith = (lat: number, lng: number) =>
  getCurrentPosition.mockImplementation((ok: Success) =>
    ok({ coords: { latitude: lat, longitude: lng } } as GeolocationPosition),
  );

const show = async (options: { places: Place[] }) => {
  const rendered = renderWithStore(<ExplorePage />, options);
  await screen.findByTestId("map");
  return rendered;
};

const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

const setClock = (date: Date) =>
  jest.useFakeTimers({
    now: date,
    doNotFake: [
      "nextTick",
      "setImmediate",
      "queueMicrotask",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });

beforeEach(() => {
  localStorage.clear();
  getCurrentPosition.mockReset();
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: { getCurrentPosition },
  });
  setClock(new Date(2026, 10, 26, 14, 5));
});

afterEach(() => {
  jest.useRealTimers();
  global.fetch = realFetch;
});

describe("Explore check-in", () => {
  it("shows how far the Timeline reaches and the check-ins since", async () => {
    await show({ places });
    expect(
      screen.getByText("Timeline up to 2026-11-20 · 0 check-ins since"),
    ).toBeInTheDocument();
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it("suggests the nearest places, logs the pick and saves an evaluation", async () => {
    answerWith(HERE.lat, HERE.lng);
    await show({ places });
    click(/I'm here/);
    expect(getCurrentPosition).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      expect.objectContaining({ enableHighAccuracy: true }),
    );
    const suggestions = within(
      screen.getByRole("group", { name: "Where are you?" }),
    ).getAllByRole("button");
    expect(suggestions.map((b) => b.textContent)).toEqual([
      "Kiln (30 m)",
      "Blue Door (80 m)",
    ]);
    fireEvent.click(suggestions[0]!);
    expect(
      screen.getByText("Checked in at Kiln at 14:05."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Timeline up to 2026-11-20 · 1 check-in since"),
    ).toBeInTheDocument();

    const sheet = screen.getByRole("dialog", { name: "How is Kiln?" });
    const pick = (group: string, option: string) =>
      fireEvent.click(
        within(within(sheet).getByRole("group", { name: group })).getByRole(
          "button",
          { name: option },
        ),
      );
    pick("Power sockets", "many");
    pick("Wi-Fi", "weak");
    pick("Wi-Fi", "strong");
    pick("Wi-Fi time limit", "1 h");
    pick("Getting a seat (weekday afternoon)", "easy");
    pick("Rating", "4");
    pick("Rating", "4");
    fireEvent.change(within(sheet).getByRole("textbox"), {
      target: { value: "Quiet upstairs" },
    });
    click("Save");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText(/Checked in at Kiln/)).toBeInTheDocument();
  });

  it("says when nothing known is nearby", async () => {
    answerWith(HERE.lat + 1, HERE.lng);
    await show({ places });
    click(/I'm here/);
    expect(
      screen.getByText("No known place within 150 m."),
    ).toBeInTheDocument();
  });

  it("checks in at a café only OpenStreetMap knows, and reuses a known one", async () => {
    const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>(
      async () =>
        overpassReply([
          osmNode(7, 40, "Glitch"),
          osmNode(8, 90, "Known"),
          { ...osmNode(10, 60, ""), tags: { amenity: "cafe" } },
          { type: "node", id: 9, lat: HERE.lat + 1, lon: HERE.lng, tags: {} },
        ]),
    );
    global.fetch = fetchMock as typeof fetch;
    answerWith(HERE.lat, HERE.lng);
    await show({
      places: [north("Known place", 500, { osm: osm({}, "node/8") })],
    });
    click(/I'm here/);
    click("Not listed? Find cafés on OpenStreetMap");
    expect(screen.getByText("Asking OpenStreetMap…")).toBeInTheDocument();
    const found = await screen.findByRole("group", {
      name: "Cafés on OpenStreetMap",
    });
    expect(
      within(found)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Glitch (40 m)", "Unnamed café (60 m)", "Known (90 m)"]);
    const query = (fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams).get(
      "data",
    );
    expect(query).not.toContain(HERE.lng.toFixed(5));
    click("Glitch (40 m)");
    expect(
      screen.getByText("Checked in at Glitch at 14:05."),
    ).toBeInTheDocument();
    click("Skip");

    click(/I'm here/);
    click("Not listed? Find cafés on OpenStreetMap");
    fireEvent.click(await screen.findByText("Known (90 m)"));
    expect(
      screen.getByText("Checked in at Known place at 14:05."),
    ).toBeInTheDocument();
    click("Skip");
    expect(
      screen.getByText("No Timeline import yet · 2 check-ins"),
    ).toBeInTheDocument();
  });

  it("says when the OpenStreetMap lookup fails or finds nothing", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 400 } as Response)
      .mockResolvedValueOnce(overpassReply([])) as typeof fetch;
    answerWith(HERE.lat + 1, HERE.lng);
    await show({ places });
    click(/I'm here/);
    click("Not listed? Find cafés on OpenStreetMap");
    expect(
      await screen.findByText("OpenStreetMap didn't answer. Try again."),
    ).toBeInTheDocument();
    click("Not listed? Find cafés on OpenStreetMap");
    expect(
      await screen.findByText("OpenStreetMap has no café within 150 m either."),
    ).toBeInTheDocument();
  });

  it("waits for a fix, then falls back with a message when denied", async () => {
    await show({ places });
    click(/I'm here/);
    expect(screen.getByText("Finding you…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /I'm here/ })).toBeDisabled();
    const fail = getCurrentPosition.mock.calls[0]?.[1] as Failure;
    act(() => fail({ code: 1 } as GeolocationPositionError));
    expect(screen.queryByText("Finding you…")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /I'm here/ })).toBeEnabled();
  });

  it("explains the fallback when location is denied or missing", async () => {
    getCurrentPosition.mockImplementation(
      (_ok: Success, fail?: Failure | null) =>
        fail?.({ code: 1 } as GeolocationPositionError),
    );
    const { unmount } = await show({ places });
    click(/I'm here/);
    expect(
      screen.getByText(/Couldn't get your location\. Open the place/),
    ).toBeInTheDocument();
    unmount();
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: undefined,
    });
    await show({ places });
    click(/I'm here/);
    expect(screen.getByText(/Couldn't get your location/)).toBeInTheDocument();
  });

  it("skips the sheet, and leaves out seats late at night", async () => {
    setClock(new Date(2026, 10, 26, 23, 30));
    answerWith(HERE.lat, HERE.lng);
    await show({
      places: [north("Kiln", 10, { name: undefined })],
    });
    expect(
      screen.getByText("No Timeline import yet · 0 check-ins"),
    ).toBeInTheDocument();
    click(/I'm here/);
    click("Unnamed place (10 m)");
    expect(
      screen.queryByRole("group", { name: /Getting a seat/ }),
    ).not.toBeInTheDocument();
    click("Skip");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByText("No Timeline import yet · 1 check-in"),
    ).toBeInTheDocument();
  });
});
