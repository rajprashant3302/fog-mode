/**
 * The example night: one journey of three trains, Delhi to Patna, changing at Kanpur Central and
 * Varanasi. The board shows it at three moments. It is drawn at the last moment, so it reads
 * complete without motion; on wide screens the pinned scene rewinds it and plays the night forward.
 */

export const OK = "#7CC4F2";
export const RISK = "#F4B740";
export const MISSED = "#FF7B5C";
const soft = (hex: string) => `${hex}2E`;

/** Where each station sits along the route line. */
export const STATIONS = [
  { code: "NDLS", name: "New Delhi", at: 0 },
  { code: "CNB", name: "Kanpur Central", at: 100 / 3 },
  { code: "BSB", name: "Varanasi", at: 200 / 3 },
  { code: "PNBE", name: "Patna", at: 100 },
] as const;

export const TRAINS = ["Train 1", "Train 2", "Train 3"] as const;

export type ChangeId = "cnb" | "bsb";

interface ChangeAtMoment {
  /** Pill text: the state and the time to spare. */
  label: string;
  colour: string;
  fill: string;
  /** How much of the planned 45 minutes to change is left. */
  spare: string;
}

interface Moment {
  /** Where the traveller is along the route. */
  traveller: string;
  fog: string;
  changes: Record<ChangeId, ChangeAtMoment>;
}

export const CHANGES: { id: ChangeId; index: number; station: string; code: string }[] = [
  { id: "cnb", index: 1, station: "Kanpur Central", code: "CNB" },
  { id: "bsb", index: 2, station: "Varanasi", code: "BSB" },
];

export const MOMENTS: readonly Moment[] = [
  {
    traveller: "19%",
    fog: "18%",
    changes: {
      cnb: { label: "On track · 45 min", colour: OK, fill: soft(OK), spare: "100%" },
      bsb: { label: "On track · 45 min", colour: OK, fill: soft(OK), spare: "100%" },
    },
  },
  {
    traveller: "27%",
    fog: "58%",
    changes: {
      cnb: { label: "At risk · 12 min", colour: RISK, fill: soft(RISK), spare: "27%" },
      bsb: { label: "On track · 45 min", colour: OK, fill: soft(OK), spare: "100%" },
    },
  },
  {
    traveller: "41%",
    fog: "94%",
    changes: {
      cnb: { label: "Connection made", colour: OK, fill: soft(OK), spare: "100%" },
      bsb: {
        label: "Likely missed · 6 min short",
        colour: MISSED,
        fill: soft(MISSED),
        spare: "0%",
      },
    },
  },
] as const;

/** The board is drawn at this moment. */
export const FINAL_MOMENT = MOMENTS.length - 1;

/** A dimmed signal lamp or step. */
export const DIMMED = 0.28;
export const STEP_DIMMED = 0.55;
