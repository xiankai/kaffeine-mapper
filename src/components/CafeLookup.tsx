import { useEffect, useRef, useState } from "react";
import { CHECKIN_RADIUS_M } from "../domain/checkin";
import { NearbyCafe, Point } from "../domain/osm";
import { findCafesNear } from "../services/overpass";

export const LOOKUP_RADIUS_M = CHECKIN_RADIUS_M;
export const LOOKUP_TIMEOUT_MS = 20 * 1000;

type Lookup =
  | { kind: "idle" }
  | { kind: "searching" }
  | { kind: "failed" }
  | { kind: "found"; cafes: NearbyCafe[] };

function useAbortOnUnmount() {
  const controllerRef = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controllerRef.current?.abort(), []);
  return () => {
    controllerRef.current?.abort();
    controllerRef.current = new AbortController();
    return controllerRef.current;
  };
}

function Results({
  cafes,
  onPick,
}: {
  cafes: NearbyCafe[];
  onPick: (cafe: NearbyCafe) => void;
}) {
  if (cafes.length === 0) {
    return (
      <p className="muted">
        OpenStreetMap has no café within {LOOKUP_RADIUS_M} m either.
      </p>
    );
  }
  return (
    <fieldset className="chips">
      <legend>Cafés on OpenStreetMap</legend>
      {cafes.map((cafe) => (
        <button key={cafe.match.id} type="button" onClick={() => onPick(cafe)}>
          {cafe.match.name ?? "Unnamed café"} ({Math.round(cafe.distance)} m)
        </button>
      ))}
    </fieldset>
  );
}

export function CafeLookup({
  here,
  onPick,
}: {
  here: Point;
  onPick: (cafe: NearbyCafe) => void;
}) {
  const [lookup, setLookup] = useState<Lookup>({ kind: "idle" });
  const freshController = useAbortOnUnmount();

  const search = async () => {
    const controller = freshController();
    const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
    setLookup({ kind: "searching" });
    try {
      const cafes = await findCafesNear(here, LOOKUP_RADIUS_M, {
        signal: controller.signal,
      });
      setLookup({ kind: "found", cafes });
    } catch {
      setLookup({ kind: "failed" });
    } finally {
      clearTimeout(timer);
    }
  };

  if (lookup.kind === "found")
    return <Results cafes={lookup.cafes} onPick={onPick} />;
  return (
    <div className="cafe-lookup">
      <button
        type="button"
        onClick={search}
        disabled={lookup.kind === "searching"}
      >
        Not listed? Find cafés on OpenStreetMap
      </button>
      {lookup.kind === "searching" && (
        <p className="muted">Asking OpenStreetMap…</p>
      )}
      {lookup.kind === "failed" && (
        <p className="muted">OpenStreetMap didn&apos;t answer. Try again.</p>
      )}
    </div>
  );
}
