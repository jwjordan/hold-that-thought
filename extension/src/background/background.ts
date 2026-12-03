import { defaultState, type CompanionState, type LinkStatus, type Request, type Response } from "../shared/types.ts";
import { badgeOf, sameBadge, type Badge } from "./badge.ts";
import { BarClient, normalizeAddress, permissionPattern } from "./barClient.ts";
import { captureFromTab } from "./capture.ts";
import type { Deps } from "./deps.ts";
import { Loop, PARK_AFTER_MS, roundInterval, type Next } from "./loop.ts";
import { Store } from "./store.ts";
import { bumped, SyncEngine } from "./sync.ts";

/** The Test connection answer when Chrome no longer holds the host permission for the saved address. */
export const REVOKED = "Chrome no longer allows this address. Save it again to grant access.";

/** Everything one service worker runs. Built from Deps only, so tests start as many "workers" as they like. */
export class Background {
  readonly store: Store;
  readonly bar: BarClient;
  readonly engine: SyncEngine;
  readonly loop: Loop;
  private readonly deps: Deps;
  private shownBadge: Badge | null = null;
  /**
   * When the user last acted (capture, a popup action, or opening the popup while rounds are needed); an action
   * brings the loop back from the alarm.
   */
  private actedAt = -Infinity;

  constructor(deps: Deps) {
    this.deps = deps;
    this.store = new Store(deps.storage, deps.now, (s) => this.showBadge(s));
    this.bar = new BarClient(deps.fetch, deps.barTimeoutMs);
    this.engine = new SyncEngine(deps, this.store, this.bar);
    this.loop = new Loop({
      round: () => this.engine.round(),
      nextDelay: async () => this.next(await this.store.read()),
      scheduler: deps.scheduler,
      keepAlive: deps.keepAlive,
      onRunning: deps.onLoopRunning,
      log: deps.log,
    });
  }

  /**
   * What follows a round. While the bar has not answered (or has refused the password) for more than two minutes
   * since the link changed or the user last acted, the alarm drives the rounds instead of the timer.
   */
  private next(s: CompanionState): Next {
    const needed = s.thought !== null || s.inboxDirty || s.restoring !== null;
    if (!needed) return null;
    const status = s.link.status;
    const since = s.link.since ?? null;
    if ((status === "waiting" || status === "denied") && since !== null) {
      if (this.deps.now() - Math.max(since, this.actedAt) > PARK_AFTER_MS) return "alarm";
    }
    return roundInterval(status);
  }

  /** A worker started: show the badge and resume the loop (which stops at once when nothing is held). */
  async start(): Promise<void> {
    await this.refreshBadge();
    this.loop.kick();
  }

  /** Shows the badge for the stored state; main.ts calls it when a worker starts. */
  async refreshBadge(): Promise<void> {
    try {
      this.showBadge(await this.store.read());
    } catch {
      // Storage unreadable: leave the badge as it is.
    }
  }

  private showBadge(s: CompanionState): void {
    const set = this.deps.setBadge;
    if (set === undefined) return;
    const badge = badgeOf(s);
    if (sameBadge(this.shownBadge, badge)) return;
    this.shownBadge = badge;
    try {
      void Promise.resolve(set(badge)).catch(() => this.deps.log("badge update failed"));
    } catch {
      this.deps.log("badge update failed");
    }
  }

  async handle(req: Request): Promise<Response> {
    try {
      if (req.type !== "getState") this.actedAt = this.deps.now();
      const error = await this.dispatch(req);
      const state = await this.store.read();
      return error === null ? { ok: true, state } : { ok: false, error, state };
    } catch (e) {
      this.deps.log("request " + req.type + " failed: " + (e instanceof Error ? e.name : "unknown"));
      let state: CompanionState;
      try {
        state = await this.store.read();
      } catch {
        state = defaultState(this.deps.now());
      }
      return { ok: false, error: "Something went wrong.", state };
    }
  }

  /** Returns null on success or a short user-facing error. */
  private async dispatch(req: Request): Promise<string | null> {
    switch (req.type) {
      case "getState":
        if (req.opening === true) await this.wake();
        return null;
      case "capture":
        return this.capture();
      case "reopen": {
        const r = await this.engine.runRestore(null, "popup");
        this.loop.kick();
        if (r === "reopened") return null;
        return r === "retry" ? "Could not reopen the tab." : r;
      }
      case "forget":
        // With nothing held and the snapshot clean, there is no thought of ours on the bar to clear.
        await this.engine.update((s) =>
          s.thought === null && !s.inboxDirty
            ? { ...s, pending: null, notice: null }
            : bumped(s, { thought: null, pending: null, lastResult: null, notice: null }),
        );
        this.loop.kick();
        return null;
      case "keep":
        await this.engine.update((s) => ({ ...s, pending: null, notice: null }));
        this.loop.kick();
        return null;
      case "replace": {
        let missing = false;
        await this.engine.update((s) => {
          if (s.pending === null) {
            missing = true;
            return null;
          }
          return bumped(s, { thought: s.pending, pending: null, notice: null });
        });
        this.loop.kick();
        return missing ? "Nothing to replace with." : null;
      }
      case "setBar": {
        const address = normalizeAddress(req.address);
        if (address === null) return "Enter an http or https address.";
        // The popup asks Chrome for the permission first; this handler does not take its word for it.
        const pattern = permissionPattern(address);
        if (pattern !== null && !(await this.deps.hasOrigin(pattern))) {
          return "Not saved: Chrome has no permission to reach " + new URL(address).host + ".";
        }
        // A companion writes inbox.json only for a thought of its own: with nothing held, Save only stores the
        // address, so another companion's thought on that bar stays. With nothing held, a new address also drops a
        // clear not yet written (inboxDirty), so it never reaches the new bar; the old bar keeps the stale cue. Saving
        // the same address (a new password) keeps the flag, so the clear still reaches that bar.
        const bar = { address, password: req.password };
        await this.engine.update((s) =>
          s.thought === null
            ? { ...s, bar, notice: null, inboxDirty: s.bar.address === address ? s.inboxDirty : false }
            : bumped(s, { bar, notice: null }),
        );
        this.loop.kick();
        return null;
      }
      case "testBar": {
        const s = await this.store.read();
        const pattern = permissionPattern(s.bar.address);
        if (pattern !== null && !(await this.deps.hasOrigin(pattern))) return REVOKED;
        const read = await this.engine.readBar(s);
        // One read: a valid outbox from an open app is ok. Silence (no echo for 10 s) is judged by the rounds.
        const status: LinkStatus =
          read.kind === "ok" ? (read.outbox.open ? "ok" : "app-closed") : read.kind === "unreachable" ? "waiting" : read.kind;
        await this.engine.setLink(status, this.deps.now());
        this.loop.kick();
        return null;
      }
    }
  }

  /**
   * The popup opened. While rounds are needed this counts as the user acting: a loop parked on the alarm gets its
   * two minutes back and a round starts at once, without the reply waiting for it. With nothing held, nothing
   * happens: a companion that holds nothing does not poll the bar and does not write to it.
   */
  private async wake(): Promise<void> {
    const s = await this.store.read();
    if (s.thought === null && !s.inboxDirty && s.restoring === null) return;
    this.actedAt = this.deps.now();
    this.loop.kick();
  }

  /** Persists the thought (or the pending one) before anything else, then starts the loop. */
  private async capture(): Promise<string | null> {
    const result = await captureFromTab({
      tab: await this.deps.activeTab(),
      readSelection: (tabId) => this.deps.readSelection(tabId),
      thoughtId: this.deps.newId(),
      now: this.deps.now(),
      browserSessionId: await this.deps.sessionId(),
    });
    if (!result.ok) {
      const notice = result.notice;
      await this.engine.update((s) => ({ ...s, notice }));
      this.deps.log("capture refused");
      return notice;
    }
    const record = result.record;
    await this.engine.update((s) =>
      s.thought === null
        ? bumped(s, { thought: record, notice: null })
        : { ...s, pending: record, notice: "Already holding a thought: Keep or Replace." },
    );
    this.deps.log("captured " + record.thoughtId);
    this.loop.kick();
    return null;
  }
}
