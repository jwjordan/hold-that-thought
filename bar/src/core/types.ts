/** Types for the Hold That Thought core. Pure data; no device APIs. */
import type { Inbox, Outbox } from "../../shared/protocol.ts";

export type Mode = "ready" | "held" | "resuming" | "retry" | "reopened";

/** A thought the bar holds. `since` is Unix ms. */
export interface Held {
  id: string;
  cue: string;
  since: number;
  linked: boolean;
}

/** Today's totals. `day` is the local date, "YYYY-MM-DD". */
export interface Stats {
  day: string;
  count: number;
  awayMs: number;
}

export interface BarState {
  mode: Mode;
  held: Held | null;
  /** Index into ctx.activities. */
  activity: number;
  /** Rear cue page, 0-based. */
  page: number;
  /** Resume in flight or last sent. */
  request: { requestId: string; sentAt: number } | null;
  /** REOPENED content. */
  banner: { cue: string; awayMs: number; linked: boolean; until: number } | null;
  /** A valid inbox has been seen at some time. */
  linked: boolean;
  /** Seq of the last inbox applied; -1 before any. */
  inboxSeq: number;
  /** Seq of the last outbox written. */
  outSeq: number;
  /** A linked thought the owner dismissed on the bar. */
  dismissedId: string | null;
  stats: Stats;
  /** The activity value in the last persisted record, so Back knows whether to save it. */
  savedActivity: number;
}

/** What the reducer writes to localStorage. */
export interface Persisted {
  v: 1;
  held: Held | null;
  activity: number;
  linked: boolean;
  inboxSeq: number;
  outSeq: number;
  dismissedId: string | null;
  stats: Stats;
}

export interface Ctx {
  /** Unix ms. */
  now: number;
  /** Local date of `now`, "YYYY-MM-DD". */
  day: string;
  /** 1 to 4 short labels from settings; never empty. */
  activities: readonly string[];
  appVersion: string;
  makeId: () => string;
}

export type BarEvent =
  | { type: "boot"; saved: Persisted | null; inbox: Inbox | null }
  | { type: "start" }
  | { type: "dismiss" }
  | { type: "wheel"; delta: 1 | -1; pageCount: number }
  | { type: "back" }
  // first: the first valid document since the app started, when boot ran without one (the first read was slow or
  // found no file). It gets the boot treatment unless its result answers the resume request pending in this run: a
  // restore that happened while the app was closed is not counted.
  | { type: "inbox"; doc: Inbox; first?: true }
  | { type: "tick" };

export type Effect =
  | { type: "outbox"; doc: Outbox }
  | { type: "persist"; data: Persisted }
  | { type: "led"; color: string }
  | { type: "quit" };

export interface StepResult {
  state: BarState;
  effects: Effect[];
  wakeAt: number | null;
}
