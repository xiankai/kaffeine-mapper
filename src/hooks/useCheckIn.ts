import { useCallback, useState } from "react";
import {
  checkinVisit,
  logCheckin,
  placeFromCafe,
  placeWithOsmId,
} from "../domain/checkin";
import { recordEvaluation } from "../domain/evaluations";
import { findPlace } from "../domain/insights";
import { NearbyCafe } from "../domain/osm";
import { Evaluation, Place } from "../domain/types";
import { useStore } from "../state/store";

export type EvaluationFields = Omit<Evaluation, "at">;

interface Pending {
  id: string;
  at: Date;
  open: boolean;
}

export interface CheckedIn {
  place: Place;
  at: Date;
  open: boolean;
  save: (fields: EvaluationFields) => void;
  close: () => void;
}

export interface CheckInFlow {
  checkIn: (id: string) => void;
  checkInAtCafe: (cafe: NearbyCafe) => void;
  current?: CheckedIn | undefined;
}

export function useCheckIn(): CheckInFlow {
  const { dataset, editPlace, importPlaces } = useStore();
  const [pending, setPending] = useState<Pending>();

  const checkIn = useCallback(
    (id: string) => {
      const at = new Date();
      editPlace(id, (p) => logCheckin(p, checkinVisit(at)));
      setPending({ id, at, open: true });
    },
    [editPlace],
  );

  const checkInAtCafe = useCallback(
    (cafe: NearbyCafe) => {
      const known = placeWithOsmId(dataset.places, cafe.match.id);
      if (known) return checkIn(known.id);
      const at = new Date();
      const place = placeFromCafe(cafe, checkinVisit(at));
      importPlaces([place]);
      setPending({ id: place.id, at, open: true });
    },
    [dataset.places, checkIn, importPlaces],
  );

  const place = pending && findPlace(dataset.places, pending.id);
  if (!pending || !place) return { checkIn, checkInAtCafe };
  const close = () => setPending({ ...pending, open: false });
  return {
    checkIn,
    checkInAtCafe,
    current: {
      place,
      at: pending.at,
      open: pending.open,
      close,
      save: (fields) => {
        editPlace(place.id, (p) =>
          recordEvaluation(p, { at: pending.at.toISOString(), ...fields }),
        );
        close();
      },
    },
  };
}
