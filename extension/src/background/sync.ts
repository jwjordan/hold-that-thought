import { serializeInbox, type Inbox, type Outbox, type ResumeRequest } from "../../../bar/shared/protocol.ts";
import type { CompanionState, LinkStatus, Outcome } from "../shared/types.ts";
import type { BarClient } from "./barClient.ts";
import type { Deps } from "./deps.ts";
import { restore } from "./restore.ts";
import type { Store } from "./store.ts";

/** How long the outbox may show a seenSeq other than ours before the inbox is rewritten. */
export const RESYNC_AFTER_MS = 5000;

export type BarRead = { kind: "ok"; outbox: Outbox } | { kind: "app-closed" } | { kind: "unreachable" };

export interface Plan {
  link: LinkStatus;
  /** Run a restore for this request. */
  restore: ResumeRequest | null;
  /** The owner dismissed the thought on the bar. */
  dismiss: boolean;
  /** Write the inbox this round (also written whenever the state is dirty after the round's changes). */
  write: boolean;
  /** When the current seenSeq mismatch was first seen; carry into the next plan() call. */
  mismatchSince: number | null;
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

/** Pure planner for one round. */
export function plan(state: CompanionState, read: BarRead, now: number, mismatchSince: number | null = null): Plan {
  if (read.kind === "unreachable") {
    return { link: "waiting", restore: null, dismiss: false, write: false, mismatchSince };
  }
  if (read.kind === "app-closed") {
    return { link: "app-closed", restore: null, dismiss: false, write: state.inboxDirty, mismatchSince: null };
  }
  const o = read.outbox;
  const held = state.thought;
  const busy = state.restoring !== null;
  let toRestore: ResumeRequest | null = null;
  if (
    o.resume !== null &&
    held !== null &&
    o.resume.thoughtId === held.thoughtId &&
    state.lastResult?.requestId !== o.resume.requestId &&
    !busy
  ) {
    toRestore = o.resume;
  }
  const dismiss = toRestore === null && isDismissal(state, o);
  let since: number | null = null;
  let stale = false;
  if (o.seenSeq !== state.inboxSeq) {
    since = mismatchSince ?? now;
    if (now - since > RESYNC_AFTER_MS) {
      stale = true;
      since = null;
    }
  }
  return { link: "ok", restore: toRestore, dismiss, write: state.inboxDirty || stale, mismatchSince: since };
}

/** The owner cleared the thought on the bar after applying our latest snapshot. */
export function isDismissal(state: CompanionState, o: Outbox): boolean {
  return (
    o.heldId === null &&
    o.seenSeq === state.inboxSeq &&
    state.thought !== null &&
    !state.inboxDirty &&
    state.restoring === null
  );
}

/** A state change that the bar must see: bump the seq and mark the snapshot dirty. */
export function bumped(s: CompanionState, change: Partial<CompanionState>): CompanionState {
  const next = s.inboxSeq + 1;
  return { ...s, ...change, inboxSeq: Number.isSafeInteger(next) ? next : 1, inboxDirty: true };
}

/** The driver: runs rounds against the bar and restores against the browser. One per worker. */
export class SyncEngine {
  private readonly deps: Deps;
  private readonly store: Store;
  private readonly bar: BarClient;
  /** True while this worker runs a restore; a persisted marker without it belongs to a dead worker. */
  private inFlight = false;
  private mismatchSince: number | null = null;
  private running: Promise<void> | null = null;
  /** Orders outbox reads against inbox writes within this worker. */
  private ops = 0;
  /** The last inbox write this worker completed, and when (in ops). */
  private lastWrite: { seq: number; op: number } | null = null;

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
    const readOp = ++this.ops;
    const read = await this.readBar(s);
    const now = this.deps.now();
    const p = plan(s, read, now, this.mismatchSince);
    this.mismatchSince = p.mismatchSince;
    await this.setLink(p.link, now);
    if (read.kind === "unreachable") return;
    if (p.restore !== null) await this.runRestore(p.restore, "bar");
    if (p.dismiss && read.kind === "ok") {
      const o = read.outbox;
      await this.update((cur) => {
        if (!isDismissal(cur, o) || !this.readFollowsWrite(cur.inboxSeq, readOp)) return null;
        this.deps.log("dismissed on bar " + (cur.thought?.thoughtId ?? ""));
        return bumped(cur, { thought: null, lastResult: null });
      });
    }
    await this.flush(p.write, read.kind === "ok" ? read.outbox.seenSeq : null);
  }

  /**
   * True when an outbox read that started at readOp came after the successful write of seq. A clean (not dirty)
   * snapshot written by an earlier worker was written before this worker existed, so any read here follows it.
   */
  readFollowsWrite(seq: number, readOp: number): boolean {
    const w = this.lastWrite;
    return w === null || w.seq !== seq || readOp > w.op;
  }

  /** Reads the outbox; when there is none, asks whether a bar answers at all. */
  async readBar(s: CompanionState): Promise<BarRead> {
    const r = await this.bar.readOutbox(s.bar);
    if (r.kind === "ok") return r;
    if (r.kind === "missing") return { kind: "app-closed" };
    return (await this.bar.ping(s.bar)) ? { kind: "app-closed" } : { kind: "unreachable" };
  }

  async setLink(status: LinkStatus, now: number): Promise<void> {
    await this.update((s) => {
      const fresh = status !== "ok" || (s.link.lastOkAt !== null && now - s.link.lastOkAt < 10_000);
      if (s.link.status === status && fresh) return null;
      return { ...s, link: { status, lastOkAt: status === "ok" ? now : s.link.lastOkAt } };
    });
  }

  /** Writes the inbox snapshot when dirty (or forced), then marks it clean if nothing changed meanwhile. */
  private async flush(force: boolean, barSeenSeq: number | null): Promise<void> {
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
      if (r.reason === "unreachable") await this.setLink("waiting", this.deps.now());
      return;
    }
    this.lastWrite = { seq: doc.seq, op: ++this.ops };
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
        if (source === "bar") {
          return bumped(done, { lastResult: result, thought: outcome === "reopened" && holdsIt ? null : s.thought });
        }
        if (outcome === "reopened") {
          return bumped(done, { lastResult: result, thought: holdsIt ? null : s.thought, notice: null });
        }
        return { ...done, notice: "Could not reopen the tab. Try again." };
      });
      return outcome;
    } finally {
      this.inFlight = false;
    }
  }
}
