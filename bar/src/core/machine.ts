/**
 * The Hold That Thought state machine. Pure: no device calls, no timers, no clock reads.
 * `step` returns a new state, the effects to run and the next time a tick matters.
 */
import { sanitizeCue } from "../../shared/protocol.ts";
import type { Inbox, Outbox } from "../../shared/protocol.ts";
import { toPersisted } from "./persist.ts";
import type { BarEvent, BarState, Ctx, Effect, Held, Persisted, StepResult } from "./types.ts";

export const RESUME_TIMEOUT_MS = 6000;
export const BANNER_MS = 3000;
export const LED_CAPTURE = "#FFB000FF";
const MINUTE_MS = 60000;

export function initialState(ctx: Ctx): BarState {
  return {
    mode: "ready",
    held: null,
    activity: 0,
    page: 0,
    request: null,
    banner: null,
    linked: false,
    inboxSeq: -1,
    outSeq: 0,
    dismissedId: null,
    stats: { day: ctx.day, count: 0, awayMs: 0 },
    savedActivity: 0,
  };
}

/** The outbox document derived from the state, with the state's current `outSeq`. The app is open. */
export function outboxOf(state: BarState, ctx: Ctx): Outbox {
  const h = state.held;
  const r = state.request;
  return {
    v: 1,
    seq: state.outSeq,
    app: ctx.appVersion,
    open: true,
    seenSeq: Math.max(state.inboxSeq, 0),
    heldId: h === null ? null : h.id,
    dismissedId: state.dismissedId,
    resume: state.mode === "resuming" && h !== null && r !== null
      ? { thoughtId: h.id, requestId: r.requestId, at: r.sentAt }
      : null,
  };
}

function sameOutbox(a: Outbox, b: Outbox): boolean {
  if (a.app !== b.app || a.open !== b.open || a.seenSeq !== b.seenSeq || a.heldId !== b.heldId) return false;
  if (a.dismissedId !== b.dismissedId) return false;
  const x = a.resume;
  const y = b.resume;
  if (x === null || y === null) return x === y;
  return x.thoughtId === y.thoughtId && x.requestId === y.requestId && x.at === y.at;
}

/** What one event did besides changing the state. */
interface Flags {
  persist: boolean;
  led: boolean;
  quit: boolean;
}

/** Rolls the stats to today and clamps the activity into the current settings. Returns a fresh copy. */
function normalize(state: BarState, ctx: Ctx): BarState {
  const s: BarState = { ...state };
  if (s.stats.day !== ctx.day) s.stats = { day: ctx.day, count: 0, awayMs: 0 };
  const max = ctx.activities.length - 1;
  if (s.activity > max) s.activity = max < 0 ? 0 : max;
  if (s.activity < 0) s.activity = 0;
  return s;
}

/**
 * The longest time away a hold counts. A bar whose clock was unset when the thought was adopted and set while it
 * was held would otherwise count decades.
 */
export const MAX_AWAY_MS = 24 * 60 * MINUTE_MS;

/** Time away for a held thought, capped at MAX_AWAY_MS. The view, the stats and the wake time all use it. */
export function awayOf(held: Held, now: number): number {
  const away = now > held.since ? now - held.since : 0;
  return away < MAX_AWAY_MS ? away : MAX_AWAY_MS;
}

/** Adds a restored thought to today's stats and returns its away time. Mutates `s` (a fresh copy). */
function countRestored(s: BarState, held: Held, now: number): number {
  const away = awayOf(held, now);
  s.stats = { day: s.stats.day, count: s.stats.count + 1, awayMs: s.stats.awayMs + away };
  return away;
}

/** Ends a held thought as restored: count it, show the banner. Mutates `s` (a fresh copy). */
function finish(s: BarState, held: Held, now: number): void {
  const away = countRestored(s, held, now);
  s.banner = { cue: held.cue, awayMs: away, linked: held.linked, until: now + BANNER_MS };
  s.held = null;
  s.request = null;
  s.page = 0;
  s.mode = "reopened";
}

function clearHeld(s: BarState): void {
  s.held = null;
  s.request = null;
  s.page = 0;
  s.banner = null;
  s.mode = "ready";
}

/**
 * Applies an inbox document. `booting`: the first document since the app started (read at boot, or arriving later
 * when the first read was slow, and not answering a resume request made since the start), so a restore that
 * happened while the app was closed clears the held thought silently instead of showing and counting it.
 */
function applyInbox(s: BarState, doc: Inbox, ctx: Ctx, f: Flags, booting: boolean): void {
  s.linked = true;
  s.inboxSeq = doc.seq;
  const held = s.held;
  const x = held !== null && held.linked ? held : null;
  const thought = doc.thought;
  const result = doc.result;

  if (thought === null) {
    if (x === null) return;
    if (!booting && result !== null && result.thoughtId === x.id && result.outcome === "reopened") {
      finish(s, x, ctx.now);
    } else {
      clearHeld(s);
    }
    f.persist = true;
    return;
  }

  if ((held === null || thought.id !== held.id) && thought.id !== s.dismissedId) {
    // The companion reopened the held thought and promoted a pending capture in the same document: the held
    // thought still ended as restored, so count it. No banner: the new cue must be on screen.
    if (!booting && x !== null && result !== null && result.thoughtId === x.id && result.outcome === "reopened") {
      countRestored(s, x, ctx.now);
    }
    // The capture time is the computer's clock; elapsed time uses the bar's, so never start in the bar's future.
    let since = Math.min(thought.capturedAt, ctx.now);
    // A capture replacing a hold begun on the bar is the same interruption: keep the earlier start.
    if (held !== null && !held.linked) since = Math.min(since, held.since);
    s.held = { id: thought.id, cue: thought.cue, since, linked: true };
    s.mode = "held";
    s.page = 0;
    s.request = null;
    s.banner = null;
    s.dismissedId = null;
    f.led = true;
    f.persist = true;
    return;
  }

  const req = s.request;
  if (
    x !== null && thought.id === x.id && s.mode === "resuming" && req !== null && result !== null &&
    result.thoughtId === x.id && result.requestId === req.requestId && result.outcome === "retry"
  ) {
    s.mode = "retry";
  }
}

function applyEvent(s: BarState, event: BarEvent, ctx: Ctx, f: Flags): BarState {
  const now = ctx.now;
  switch (event.type) {
    case "boot": {
      // Handled by step(); never reached.
      return s;
    }
    case "start": {
      const held = s.held;
      if (s.mode === "ready") {
        const label = ctx.activities[s.activity] ?? "";
        s.held = { id: ctx.makeId(), cue: sanitizeCue("Back to: " + label), since: now, linked: false };
        s.mode = "held";
        s.page = 0;
        s.request = null;
        s.banner = null;
        f.persist = true;
      } else if ((s.mode === "held" || s.mode === "retry") && held !== null) {
        if (held.linked) {
          s.mode = "resuming";
          s.request = { requestId: ctx.makeId(), sentAt: now };
        } else {
          finish(s, held, now);
          f.persist = true;
        }
      } else if (s.mode === "reopened") {
        s.mode = "ready";
        s.banner = null;
      }
      return s;
    }
    case "dismiss": {
      const held = s.held;
      if ((s.mode === "held" || s.mode === "retry" || s.mode === "resuming") && held !== null) {
        if (held.linked) s.dismissedId = held.id;
        clearHeld(s);
        f.persist = true;
      }
      return s;
    }
    case "wheel": {
      if (s.mode === "ready") {
        const n = ctx.activities.length;
        if (n > 0) s.activity = (((s.activity + event.delta) % n) + n) % n;
      } else if (s.mode === "reopened") {
        s.mode = "ready";
        s.banner = null;
      } else {
        const last = event.pageCount > 1 ? event.pageCount - 1 : 0;
        const next = s.page + event.delta;
        s.page = next < 0 ? 0 : next > last ? last : next;
      }
      return s;
    }
    case "back": {
      if (s.activity !== s.savedActivity) f.persist = true;
      f.quit = true;
      return s;
    }
    case "inbox": {
      // The boot treatment fits a first document unless its result answers this run's resume request: after Start,
      // a `reopened` answer to that press is shown and counted, while a result left from an earlier run is not.
      const req = s.request;
      const answers = req !== null && event.doc.result !== null && event.doc.result.requestId === req.requestId;
      applyInbox(s, event.doc, ctx, f, event.first === true && !answers);
      return s;
    }
    case "tick": {
      // step() already applied the overdue transitions; a tick only refreshes the view and the wake.
      return s;
    }
  }
}

/**
 * Applies the time-based transitions that are due at `now`: an unanswered resume request becomes retry, an ended
 * banner returns to ready. step() runs it before every event, so an event that arrives after a deadline but before
 * the wake acts on the state the deadline produced. Mutates `s` (a fresh copy).
 */
function expire(s: BarState, now: number): BarState {
  const req = s.request;
  if (s.mode === "resuming" && req !== null && now - req.sentAt >= RESUME_TIMEOUT_MS) {
    s.mode = "retry";
  } else if (s.mode === "reopened" && (s.banner === null || now >= s.banner.until)) {
    s.mode = "ready";
    s.banner = null;
  }
  return s;
}

/** Start of the next local day after `day` ("YYYY-MM-DD"), in Unix ms; null if `day` is malformed. */
function nextMidnight(day: string): number | null {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  if (!(y > 0 && m > 0 && d > 0)) return null;
  return new Date(y, m - 1, d + 1).getTime();
}

/** Earliest future time at which a tick would change something; null when nothing is pending. */
export function wakeAtOf(state: BarState, now: number): number | null {
  let best: number | null = null;
  const consider = (t: number | null): void => {
    if (t !== null && t > now && (best === null || t < best)) best = t;
  };
  if (state.mode === "resuming" && state.request !== null) consider(state.request.sentAt + RESUME_TIMEOUT_MS);
  if (state.mode === "reopened" && state.banner !== null) consider(state.banner.until);
  const h = state.held;
  if (h !== null) {
    // The elapsed minutes change the header until the cap; at the cap the header stays "OVER 24 H".
    const elapsed = awayOf(h, now);
    if (elapsed < MAX_AWAY_MS) consider(h.since + (Math.floor(elapsed / MINUTE_MS) + 1) * MINUTE_MS);
  }
  if (state.stats.count > 0 || state.stats.awayMs > 0) consider(nextMidnight(state.stats.day));
  return best;
}

function restore(saved: Persisted | null, ctx: Ctx): BarState {
  const s = initialState(ctx);
  if (saved === null) return s;
  const h = saved.held;
  s.held = h === null ? null : { id: h.id, cue: h.cue, since: h.since, linked: h.linked };
  s.mode = h === null ? "ready" : "held";
  s.activity = saved.activity;
  s.savedActivity = saved.activity;
  s.linked = saved.linked;
  s.inboxSeq = saved.inboxSeq;
  s.outSeq = saved.outSeq;
  s.dismissedId = saved.dismissedId;
  s.stats = { day: saved.stats.day, count: saved.stats.count, awayMs: saved.stats.awayMs };
  return s;
}

export function step(state: BarState, event: BarEvent, ctx: Ctx): StepResult {
  const f: Flags = { persist: false, led: false, quit: false };
  let before: Outbox;
  let s: BarState;
  // Boot always announces the app; Back (closing) always writes the closing document.
  let forceOutbox = event.type === "back";
  if (event.type === "boot") {
    s = normalize(restore(event.saved, ctx), ctx);
    before = outboxOf(s, ctx);
    forceOutbox = true;
    if (event.inbox !== null) applyInbox(s, event.inbox, ctx, f, true);
  } else {
    before = outboxOf(state, ctx);
    s = applyEvent(expire(normalize(state, ctx), ctx.now), event, ctx, f);
  }

  const effects: Effect[] = [];
  if (f.led) effects.push({ type: "led", color: LED_CAPTURE });
  const after = outboxOf(s, ctx);
  const emitOutbox = forceOutbox || !sameOutbox(before, after);
  if (emitOutbox) {
    s.outSeq = s.outSeq + 1;
    after.seq = s.outSeq;
  }
  if (f.persist) {
    s.savedActivity = s.activity;
    effects.push({ type: "persist", data: toPersisted(s) });
  }
  // Closing cancels a resume request in flight.
  if (emitOutbox) effects.push({ type: "outbox", doc: f.quit ? { ...after, open: false, resume: null } : after });
  if (f.quit) effects.push({ type: "quit" });
  return { state: s, effects, wakeAt: wakeAtOf(s, ctx.now) };
}
