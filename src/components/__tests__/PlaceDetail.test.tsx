import { fireEvent, screen, within } from "@testing-library/react";
import { osm, place, visit } from "../../test/fixtures";
import { renderWithStore } from "../../test/render";
import { PlaceDetail } from "../PlaceDetail";

const full = place({
  id: "g:abc",
  googlePlaceId: "abc",
  address: "1 Road",
  lists: ["Laptop"],
  aliases: ["b:old"],
  osm: osm(
    {
      name: "Kiln",
      opening_hours: "Mo-Fr 08:00-18:00",
      internet_access: "wlan",
      "internet_access:fee": "no",
      power_supply: "yes",
    },
    "node/9",
  ),
  visits: [
    visit("2024-01-01T10:00:00Z", 45, 1, 600),
    visit("2024-01-06T10:00:00Z", 90, 6, 600),
  ],
});

const show = (places = [full], id = "g:abc") =>
  renderWithStore(<PlaceDetail />, {
    places,
    path: "/place/:id",
    route: `/place/${encodeURIComponent(id)}`,
  });

describe("PlaceDetail", () => {
  it("shows identity, hours, OSM tags, score breakdown and visit pattern", () => {
    show();
    expect(screen.getByRole("heading", { name: "Kiln" })).toBeInTheDocument();
    expect(screen.getByText("Independent")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Google Maps" })).toHaveAttribute(
      "href",
      expect.stringContaining("place_id:abc"),
    );
    expect(
      screen.getByRole("link", { name: /OSM match: Kiln/ }),
    ).toHaveAttribute("href", "https://www.openstreetmap.org/node/9");
    expect(
      screen.getByRole("row", { name: /Mon 08:00–18:00/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Sun closed/ })).toBeInTheDocument();
    expect(
      screen.getByText(/internet wlan \(fee: no\) · power yes/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /2 visits · median 90 min · 50% on weekends · last 2024-01-06/,
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByText("unknown").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("table", { name: /Visits by weekday/ }),
    ).toBeInTheDocument();
  });

  it("records the café review and manual attributes", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Not a café" }));
    expect(screen.getByRole("button", { name: "Not a café" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Power sockets" }), {
      target: { value: "many" },
    });
    expect(screen.getByRole("combobox", { name: "Power sockets" })).toHaveValue(
      "many",
    );
  });

  it("resolves aliases and handles saved places without OSM data", () => {
    show(
      [
        place({
          id: "b:x",
          aliases: ["b:old"],
          name: "Saved",
          url: "https://maps.example/x",
          googleNote: "try it",
          osm: osm({ opening_hours: "sunrise-sunset" }),
        }),
      ],
      "b:old",
    );
    expect(screen.getByRole("heading", { name: "Saved" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Google Maps" })).toHaveAttribute(
      "href",
      "https://maps.example/x",
    );
    expect(screen.getByText("Unparsed: sunrise-sunset")).toBeInTheDocument();
    expect(
      screen.getByText(/Saved, never visited · “try it”/),
    ).toBeInTheDocument();
  });

  it("handles bare places and unknown ids", () => {
    show([place({ id: "g:bare", sources: ["saved"] })], "g:bare");
    expect(screen.getByText("Not in OpenStreetMap.")).toBeInTheDocument();
    expect(screen.getByText("Saved, never visited.")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Google Maps" }),
    ).not.toBeInTheDocument();
  });

  it("lets the user pick which nearby café it was", () => {
    const tower = place({
      id: "g:tower",
      osmCandidates: [
        { ...osm({ name: "Tully's" }, "node/1"), distanceM: 43 },
        { ...osm({ name: "Starbucks" }, "node/2"), distanceM: 48 },
      ],
    });
    show([tower], "g:tower");
    expect(
      screen.getByRole("heading", { name: "Tully's or Starbucks?" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Starbucks (48 m)" }));
    expect(
      screen.getByRole("heading", { name: "Starbucks" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Café ✓" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("names an unnamed candidate generically", () => {
    show(
      [place({ id: "g:office", osmCandidates: [osm({}, "node/3")] })],
      "g:office",
    );
    fireEvent.click(screen.getByRole("button", { name: "Unnamed café (5 m)" }));
    expect(screen.getByRole("button", { name: "Café ✓" })).toBeInTheDocument();
  });

  it("marks a place with no right candidate as not a café", () => {
    show(
      [place({ id: "g:office", osmCandidates: [osm({}, "node/3")] })],
      "g:office",
    );
    fireEvent.click(screen.getByRole("button", { name: "None of these" }));
    expect(screen.getByRole("button", { name: "Not a café" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("logs a visit here, saves the evaluation and dates what it confirmed", () => {
    show(
      [place({ id: "g:kiln", name: "Kiln", manual: { notes: "mine" } })],
      "g:kiln",
    );
    fireEvent.click(screen.getByRole("button", { name: /I'm here/ }));
    expect(screen.getByText(/Checked in at Kiln/)).toBeInTheDocument();
    expect(
      screen.getByText(/^1 visits · \d+% on weekends · last /),
    ).toBeInTheDocument();
    const sheet = screen.getByRole("dialog", { name: "How is Kiln?" });
    fireEvent.click(
      within(within(sheet).getByRole("group", { name: "Rating" })).getByRole(
        "button",
        { name: "5" },
      ),
    );
    fireEvent.change(within(sheet).getByRole("textbox"), {
      target: { value: "Loud music" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "My rating" })).toHaveValue(
      "5",
    );
    expect(
      screen.getByRole("combobox", { name: "My rating" }),
    ).toHaveAccessibleDescription("confirmed today");
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue("mine");
    expect(
      within(
        screen.getByRole("list", { name: "Notes from your visits" }),
      ).getByText("Loud music"),
    ).toBeInTheDocument();
  });

  it("dates an attribute edit and drops the date when it is cleared", () => {
    show();
    const sockets = () =>
      screen.getByRole("combobox", { name: "Power sockets" });
    fireEvent.change(sockets(), { target: { value: "few" } });
    expect(sockets()).toHaveAccessibleDescription("confirmed today");
    fireEvent.change(sockets(), { target: { value: "" } });
    expect(sockets()).not.toHaveAccessibleDescription();
  });

  it("marks values last confirmed more than six months ago as stale", () => {
    const old = new Date(Date.now() - 200 * 86_400_000).toISOString();
    show(
      [
        place({
          id: "g:old",
          manual: { wifi: "ok", sockets: "many" },
          evaluations: [
            { at: old, wifi: "ok" },
            { at: new Date().toISOString(), sockets: "many" },
          ],
        }),
      ],
      "g:old",
    );
    expect(
      screen.getByRole("combobox", { name: "Wi-Fi strength" }),
    ).toHaveAccessibleDescription(
      "confirmed 6 months ago · stale, check again",
    );
    expect(
      screen.getByRole("combobox", { name: "Power sockets" }),
    ).toHaveAccessibleDescription("confirmed today");
  });

  it("reports a missing place", () => {
    show([], "nope");
    expect(screen.getByText(/Place not found/)).toBeInTheDocument();
  });
});

describe("PlaceDetail triage and chains", () => {
  it("says a place was auto-confirmed and lets the owner undo it", () => {
    show([{ ...full, review: "cafe", reviewBy: "auto" }]);
    const notice = screen.getByRole("region", { name: "Auto-confirmed" });
    fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
    expect(
      screen.queryByRole("region", { name: "Auto-confirmed" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unsure" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("labels values inherited from the chain and edits the chain defaults", () => {
    const branch = place({
      id: "g:doutor",
      osm: osm({ name: "Doutor Shinjuku", brand: "Doutor" }, "node/d"),
      manual: { sockets: "few" },
    });
    renderWithStore(<PlaceDetail />, {
      places: [branch],
      chains: {
        doutor: {
          manual: { wifi: "ok", sockets: "many" },
          evaluations: [{ at: new Date().toISOString(), wifi: "ok" }],
        },
      },
      path: "/place/:id",
      route: "/place/g%3Adoutor",
    });
    expect(
      screen.getAllByRole("option", { name: "from chain: ok" }).length,
    ).toBe(1);
    expect(
      screen.getAllByRole("option", { name: "from chain: many" }).length,
    ).toBe(1);
    const chain = screen.getByRole("region", { name: "Chain defaults" });
    expect(
      within(chain).getByRole("heading", { name: "Every Doutor branch" }),
    ).toBeInTheDocument();
    expect(
      within(chain).queryByRole("combobox", { name: "Chain?" }),
    ).not.toBeInTheDocument();
    expect(
      within(chain).queryByRole("textbox", { name: "Notes" }),
    ).not.toBeInTheDocument();
    expect(
      within(chain).getByRole("combobox", { name: "Wi-Fi strength" }),
    ).toHaveAccessibleDescription("confirmed today");
    fireEvent.change(
      within(chain).getByRole("combobox", { name: "My rating" }),
      { target: { value: "4" } },
    );
    expect(
      screen.getAllByRole("option", { name: "from chain: 4" }).length,
    ).toBe(1);
  });

  it("offers chain defaults for a chain with none stored yet", () => {
    show(
      [place({ id: "g:t", osm: osm({ brand: "Tully's" }, "node/t") })],
      "g:t",
    );
    expect(
      screen.getByRole("heading", { name: "Every Tully's branch" }),
    ).toBeInTheDocument();
  });
});
