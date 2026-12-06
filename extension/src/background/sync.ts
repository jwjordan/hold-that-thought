import { parseInbox, serializeInbox, type Inbox, type Outbox, type ResumeRequest } from "../../../bar/shared/protocol.ts";
import type { CompanionState, LinkStatus, Outcome } from "../shared/types.ts";
import { permissionPattern, type BarClient } from "./barClient.ts";
import type { Deps } from "./deps.ts";
import { restore } from "./restore.ts";
import type { Store } from "./store.ts";

/** The answer when Chrome no longer holds the host permission for the saved address (Test connection, rounds). */
export const REVOKED = "Chrome no longer allows this address. Save it again to grant access.";

/** How long the outbox may show a seenSeq other than ours before inbox.json is read back and checked. */
export const RESYNC_AFTER_MS = 5000;
/** While the mismatch lasts, inbox.json is read back at most this often. Reads are cheap; writes wear the flash. */
export const READ_BACK_EVERY_MS = 30_000;
/** A clean snapshot not echoed in seenSeq for longer than this means the app is not running. */
export const SILENT_AFTER_MS = 10_000;

export type BarRead =
  | { kind: "ok"; outbox: Outbox }
  | { kind: "app-closed" }
  | { kind: "denied" } // the bar refused the password
  | { kind: "unreachable" }; // no answer, or an error answer

/** Per-worker memory carried from one plan() call to the next. */
export interface Track {
  /** When the current seenSeq mismatch was first seen. */
  mismatchSince: number | null;
  /** When inbox.json was last read back during this mismatch. */
  readBackAt: number | null;
}

export const NO_TRACK: Track = { mismatchSince: null, readBackAt: null };

export interface Plan {
  link: LinkStatus;
  /** Run a restore for this request. */
  restore: ResumeRequest | null;
  /** The owner dismissed the held thought on the bar. */
  dismiss: boolean;
  /** The snapshot is dirty and is written this round. */
  write: boolean;
  /** Read inbox.json back and rewrite it only if it is missing, invalid or not the snapshot of the state. */
  readBack: boolean;
  /** Carry into the next plan() call. */
  track: Track;
}

/** The inbox snapshot, always derived from the state. */
export function inboxOf(s: CompanionState): Inbox {
  const t = s.thought;
  return {
    v: 1,
    seq: s.inboxSeq,
    thought: t === null ? null : { id: t.thoughtId, capturedAt: t.capturedAt, cue: t.barCue },
    result: s.lastResult,
  };
}

/** Pure planner for one round. The snapshot is written whenever it is dirty; the plan says what else to do. */
export function plan(state: CompanionState, read: BarRead, now: number, track: Track = NO_TRACK): Plan {
  if (read.kind === "unreachable" || read.kind === "denied") {
    const link: LinkStatus = read.kind === "denied" ? "denied" : "waiting";
    return { link, restore: null, dismiss: false, write: false, readBack: false, track };
  }
  if (read.kind === "app-closed") {
    return { link: "app-closed", restore: null, dismiss: false, write: state.inboxDirty, readBack: false, track: NO_TRACK };
  }
  const o = read.outbox;
  const held = state.thought;
  const busy = state.restoring !== null;
  let toRestore: ResumeRequest | null = null;
  // A resume request in the closing document of an app that is no longer open is never acted on later.
  if (
    o.open &&
    o.resume !== null &&
    held !== null &&
    o.resume.thoughtId === held.thoughtId &&
    state.lastResult?.requestId !== o.resume.requestId &&
    !busy
  ) {
    toRestore = o.resume;
  }
  const dismiss = toRestore === null && isDismissal(state, o);

  let next: Track = NO_TRACK;
  let readBack = false;
  let silent = false;
  if (o.seenSeq !== state.inboxSeq) {
    const since = track.mismatchSince ?? now;
    let readBackAt = track.mismatchSince === null ? null : track.readBackAt;
    if (
      !state.inboxDirty &&
      now - since > RESYNC_AFTER_MS &&
      (readBackAt === null || now - readBackAt >= READ_BACK_EVERY_MS)
    ) {
      readBack = true;
      readBackAt = now;
    }
    next = { mismatchSince: since, readBackAt };
    silent = held !== null && !state.inboxDirty && now - since > SILENT_AFTER_MS;
  }
  const link: LinkStatus = !o.open || silent ? "app-closed" : "ok";
  return { link, restore: toRestore, dismiss, write: state.inboxDirty, readBack, track: next };
}

/** The owner dismissed the held thought on the bar: the outbox names it, and no restore is in flight. */
export function isDismissal(state: CompanionState, o: Outbox): boolean {
  return state.thought !== null && o.dismissedId === state.thought.thoughtId && state.restoring === null;
}

/**
 * The held thought ended (reopened or dismissed on the bar): a capture waiting for Keep or Replace takes its place,
 * so it is never left without a held thought to be compared with.
 */
export function endHeld(s: CompanionState): Pick<CompanionState, "thought" | "pending"> {
  return { thought: s.pending, pending: null };
}

/** A state change that the bar must see: bump the seq and mark the snapshot dirty. */
export function bumped(s: CompanionState, change: Partial<CompanionState>): CompanionState {
  const next = s.inboxSeq + 1;
  return { ...s, ...change, inboxSeq: Number.isSafeInteger(next) ? next : 1, inboxDirty: true };
}

/** The inbox text in canonical form, or null when it is not a valid inbox. */
function serializeOf(text: string): string | null {
  const doc = parseInbox(text);
  return doc === null ? null : serializeInbox(doc);
}

/** The driver: runs rounds against the bar and restores against the browser. One per worker. */
export class SyncEngine {
  private readonly deps: Deps;
  private readonly store: Store;
  private readonly bar: BarClient;
  /** True while this worker runs a restore; a persisted marker without it belongs to a dead worker. */
  private inFlight = false;
  private track: Track = NO_TRACK;
  private running: Promise<void> | null = null;
  /** The last inbox write failed: the link reads waiting until a write succeeds. */
  private writeFailed = false;
  /** The revoked notice was set for the current loss of access; it is set once, not every round. */
  private revokedNoticed = false;

  constructor(deps: Deps, store: Store, bar: BarClient) {
    this.deps = deps;
    this.store = store;
    this.bar = bar;
  }

  /** Store update that first answers a restore abandoned by a killed worker with `retry`. */
  update(fn: (s: CompanionState) => CompanionState | null): Promise<CompanionState> {
    return this.store.update((s) => {
      const recovered = this.recover(s);
      const next = fn(recovered ?? s);
      return next ?? recovered;
    });
  }

  private recover(s: CompanionState): CompanionState | null {
    const m = s.restoring;
    if (m === null || this.inFlight) return null;
    this.deps.log("restore " + m.requestId + " interrupted; answered retry");
    if (m.source === "popup") return { ...s, restoring: null, notice: "The last reopen was interrupted. Try again." };
    return bumped(s, { restoring: null, lastResult: { thoughtId: m.thoughtId, requestId: m.requestId, outcome: "retry" } });
  }

  /** One round. Concurrent calls share the round already running. */
  round(): Promise<void> {
    if (this.running === null) {
      this.running = this.doRound().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async doRound(): Promise<void> {
    const s = await this.update(() => null);
    if (s.thought === null && !s.inboxDirty && s.restoring === null) return;
    const pattern = permissionPattern(s.bar.address);
    if (pattern !== null && !(await this.deps.hasOrigin(pattern))) {
      // Access to this address was revoked in Chrome: no request; the snapshot stays pending.
      await this.setLink("waiting", this.deps.now());
      if (!this.revokedNoticed) {
        // A different notice already showing is left in place; a later round stores this one once that has gone.
        const cur = await this.update((c) => (c.notice === null ? { ...c, notice: REVOKED } : null));
        this.revokedNoticed = cur.notice === REVOKED;
      }
      return;
    }
    this.revokedNoticed = false;
    // Access is back (granted again outside the popup): the revoked notice no longer applies; any other stays.
    if (s.notice === REVOKED) await this.update((cur) => (cur.notice === REVOKED ? { ...cur, notice: null } : null));
    const read = await this.readBar(s);
    const now = this.deps.now();
    const p = plan(s, read, now, this.track);
    this.track = p.track;
    // The bar has seen our seq: a repair write that failed on its response reached it, so the link is not stuck on it.
    // A dirty snapshot is still written in flush, so its echo does not clear the failure (the back-off keeps going).
    if (read.kind === "ok" && read.outbox.seenSeq === s.inboxSeq && !s.inboxDirty) this.writeFailed = false;
    await this.setLink(this.writeFailed && p.link !== "denied" ? "waiting" : p.link, now);
    if (read.kind === "unreachable" || read.kind === "denied") return;
    if (p.restore !== null) await this.runRestore(p.restore, "bar");
    if (p.dismiss && read.kind === "ok") {
      const o = read.outbox;
      await this.update((cur) => {
        if (!isDismissal(cur, o)) return null;
        this.deps.log("dismissed on bar " + (cur.thought?.thoughtId ?? ""));
        return bumped(cur, { ...endHeld(cur), lastResult: null, notice: null });
      });
    }
    const force = p.readBack && (await this.inboxIsWrong());
    await this.flush(force, read.kind === "ok" ? read.outbox.seenSeq : null, p.link);
  }

  /** Reads inbox.json back: true when it is missing, invalid or not the snapshot of the current state. */
  private async inboxIsWrong(): Promise<boolean> {
    const s = await this.update(() => null);
    const r = await this.bar.readInbox(s.bar);
    if (r.kind !== "ok" && r.kind !== "missing") return false;
    const expected = serializeInbox(inboxOf(s));
    const wrong = r.kind === "missing" || (r.text !== expected && serializeOf(r.text) !== expected);
    this.deps.log("inbox read back: " + (wrong ? "wrong, rewriting" : "correct"));
    return wrong;
  }

  /** Reads the outbox; when there is none, asks whether a bar answers at all. */
  async readBar(s: CompanionState): Promise<BarRead> {
    const r = await this.bar.readOutbox(s.bar);
    if (r.kind === "ok") return r;
    if (r.kind === "missing") return { kind: "app-closed" };
    if (r.kind === "denied") return { kind: "denied" };
    if (r.kind === "error") return { kind: "unreachable" };
    return (await this.bar.ping(s.bar)) ? { kind: "app-closed" } : { kind: "unreachable" };
  }

  async setLink(status: LinkStatus, now: number): Promise<void> {
    await this.update((s) => {
      const same = s.link.status === status;
      const fresh = status !== "ok" || (s.link.lastOkAt !== null && now - s.link.lastOkAt < 10_000);
      const since = same ? (s.link.since ?? now) : now;
      if (same && fresh && s.link.since != null) return null;
      return { ...s, link: { status, lastOkAt: status === "ok" ? now : s.link.lastOkAt, since } };
    });
  }

  /**
   * Writes the inbox snapshot when dirty (or forced), then marks it clean if nothing changed meanwhile. A write that
   * succeeds after a failed one records `link`, the round's own status, at once instead of a round later.
   */
  private async flush(force: boolean, barSeenSeq: number | null, link: LinkStatus): Promise<void> {
    let s = await this.update(() => null);
    if (!s.inboxDirty && !force) return;
    if (barSeenSeq !== null && barSeenSeq > s.inboxSeq && Number.isSafeInteger(barSeenSeq + 1)) {
      // Our seq went backwards (storage reset): move past what the bar has seen so it applies the snapshot.
      s = await this.update((cur) => (barSeenSeq > cur.inboxSeq ? { ...cur, inboxSeq: barSeenSeq + 1, inboxDirty: true } : null));
    }
    const doc = inboxOf(s);
    const r = await this.bar.writeInbox(s.bar, serializeInbox(doc));
    if (!r.ok) {
      this.deps.log("inbox write failed: " + r.reason);
      this.writeFailed = true;
      await this.setLink(r.reason === "denied" ? "denied" : "waiting", this.deps.now());
      return;
    }
    const recovered = this.writeFailed;
    this.writeFailed = false;
    if (recovered) await this.setLink(link, this.deps.now());
    this.deps.log("inbox written seq " + doc.seq);
    await this.update((cur) => (cur.inboxDirty && cur.inboxSeq === doc.seq ? { ...cur, inboxDirty: false } : null));
  }

  /**
   * Runs one restore: persist the marker, touch the browser, record the outcome. Returns the outcome, or an error
   * string when the restore was not started.
   */
  async runRestore(req: ResumeRequest | null, source: "bar" | "popup"): Promise<Outcome | string> {
    let record: CompanionState["thought"] = null;
    let refusal = "";
    let requestId = "";
    try {
      await this.update((s) => {
        if (s.restoring !== null || this.inFlight) {
          refusal = "A reopen is already in progress.";
          return null;
        }
        if (s.thought === null) {
          refusal = "Nothing is held.";
          return null;
        }
        if (req !== null && (s.thought.thoughtId !== req.thoughtId || s.lastResult?.requestId === req.requestId)) {
          refusal = "Request already answered.";
          return null;
        }
        record = s.thought;
        requestId = req?.requestId ?? this.deps.newId();
        this.inFlight = true;
        return { ...s, restoring: { thoughtId: s.thought.thoughtId, requestId, source } };
      });
    } catch (e) {
      this.inFlight = false;
      throw e;
    }
    if (record === null) return refusal;
    const rec = record as NonNullable<CompanionState["thought"]>;
    try {
      const outcome = await restore(rec, this.deps);
      this.deps.log("restore " + requestId + " " + outcome);
      await this.store.update((s) => {
        const done: CompanionState = { ...s, restoring: null };
        const result = { thoughtId: rec.thoughtId, requestId, outcome };
        const holdsIt = s.thought?.thoughtId === rec.thoughtId;
        const ends = outcome === "reopened" && holdsIt;
        const ended = ends ? endHeld(s) : {};
        // The notice goes only when something ended; a bar request answered retry leaves it in place.
        if (source === "bar") return bumped(done, { ...ended, lastResult: result, notice: ends ? null : s.notice });
        if (outcome === "reopened") return bumped(done, { ...ended, lastResult: result, notice: null });
        return { ...done, notice: "Could not reopen the tab. Try again." };
      });
      return outcome;
    } finally {
      this.inFlight = false;
    }
  }
}
