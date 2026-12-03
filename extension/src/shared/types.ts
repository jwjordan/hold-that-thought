/**
 * State and message shapes shared by the background worker and the popup.
 * The sync documents themselves are defined once in bar/shared/protocol.ts.
 */
import type { Outcome, ResumeResult } from "../../../bar/shared/protocol.ts";

export type { Outcome };

/** The bar's address over USB. */
export const DEFAULT_BAR_ADDRESS = "http://10.0.4.20";
/** The bar app's id; its data folder is deviceDataDir(BAR_APP_ID). */
export const BAR_APP_ID = "app.jwjordan.hold_that_thought";
/** Key of the single state object in chrome.storage.local. */
export const STATE_KEY = "companionState";

export interface ThoughtRecord {
  schemaVersion: 1;
  thoughtId: string;
  capturedAt: number; // Unix ms
  title: string;
  cue: string; // what the owner sees in the popup: original text, whitespace-normalized, max 240 code points
  barCue: string; // prepareCue(cue): what the bar gets
  url: string;
  tabId: number;
  windowId: number;
  browserSessionId: string; // changes on every browser start; a different one means tabId and windowId are stale
}

export type LinkStatus = "unknown" | "ok" | "app-closed" | "waiting" | "denied";
// ok: the app is running and answers. app-closed: the bar answers but the outbox is missing or invalid, says the app
// closed (open: false), or has not echoed our clean snapshot's seq for more than 10 s. waiting: the bar does not
// answer, or answers with an error. denied: the bar refused the password (401 or 403); nothing is written.

/**
 * A restore that was started and has not been recorded yet. Persisted before the tab is touched so that a
 * worker killed mid-restore never runs the same request twice: on restart it is answered `retry`.
 */
export interface RestoreMarker {
  thoughtId: string;
  requestId: string;
  source: "bar" | "popup";
}

export interface CompanionState {
  schemaVersion: 1;
  thought: ThoughtRecord | null;
  pending: ThoughtRecord | null; // a second capture waiting for Keep or Replace
  lastResult: ResumeResult | null;
  inboxSeq: number; // seq of the inbox snapshot last written (or to be written)
  inboxDirty: boolean; // the snapshot on the bar may not match the state
  /** `since`: when the status last changed (absent in state saved by older versions). */
  link: { status: LinkStatus; lastOkAt: number | null; since?: number | null };
  bar: { address: string; password: string }; // default address "http://10.0.4.20", empty password
  notice: string | null; // one short user-facing line, e.g. why a capture was refused
  restoring: RestoreMarker | null; // a restore in flight (see RestoreMarker)
}

export type Request =
  | { type: "getState"; opening?: boolean } // opening: the popup has just opened (wakes a parked loop)
  | { type: "capture" } // from the popup button; the command calls the same handler
  | { type: "reopen" } // restore from the computer side
  | { type: "forget" }
  | { type: "keep" }
  | { type: "replace" }
  | { type: "setBar"; address: string; password: string }
  | { type: "testBar" };

export type Response = { ok: true; state: CompanionState } | { ok: false; error: string; state: CompanionState };

/**
 * A fresh state. `inboxSeq` starts from the clock (whole seconds) rather than 0. Dismissal no longer depends on it,
 * but liveness and the rewrite rule do: an old outbox.json left on the bar by an earlier install must not report a
 * seenSeq equal to ours, or an unapplied snapshot would look applied and a closed app would look alive.
 */
export function defaultState(now: number): CompanionState {
  return {
    schemaVersion: 1,
    thought: null,
    pending: null,
    lastResult: null,
    inboxSeq: Math.max(0, Math.floor(now / 1000)),
    inboxDirty: false,
    link: { status: "unknown", lastOkAt: null, since: null },
    bar: { address: DEFAULT_BAR_ADDRESS, password: "" },
    notice: null,
    restoring: null,
  };
}
