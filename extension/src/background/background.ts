import { defaultState, type CompanionState, type Request, type Response } from "../shared/types.ts";
import { badgeOf, sameBadge, type Badge } from "./badge.ts";
import { BarClient, normalizeAddress } from "./barClient.ts";
import { captureFromTab } from "./capture.ts";
import type { Deps } from "./deps.ts";
import { Loop, roundInterval } from "./loop.ts";
import { Store } from "./store.ts";
import { bumped, SyncEngine } from "./sync.ts";

/** Everything one service worker runs. Built from Deps only, so tests start as many "workers" as they like. */
export class Background {
  readonly store: Store;
  readonly bar: BarClient;
  readonly engine: SyncEngine;
  readonly loop: Loop;
  private readonly deps: Deps;
  private shownBadge: Badge | null = null;

  constructor(deps: Deps) {
    this.deps = deps;
    this.store = new Store(deps.storage, deps.now, (s) => this.showBadge(s));
    this.bar = new BarClient(deps.fetch, deps.barTimeoutMs ?? 2000);
    this.engine = new SyncEngine(deps, this.store, this.bar);
    this.loop = new Loop({
      round: () => this.engine.round(),
      nextDelay: async () => {
        const s = await this.store.read();
        const needed = s.thought !== null || s.inboxDirty || s.restoring !== null;
        return needed ? roundInterval(s.link.status) : null;
      },
      scheduler: deps.scheduler,
      keepAlive: deps.keepAlive,
      onRunning: deps.onLoopRunning,
      log: deps.log,
    });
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
        await this.engine.update((s) =>
          bumped(s, { thought: null, pending: null, lastResult: null, notice: null }),
        );
        this.loop.kick();
        return null;
      case "keep":
        await this.engine.update((s) => ({ ...s, pending: null, notice: null }));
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
        await this.engine.update((s) => bumped(s, { bar: { address, password: req.password } }));
        this.loop.kick();
        return null;
      }
      case "testBar": {
        const s = await this.store.read();
        const read = await this.engine.readBar(s);
        // One read: a valid outbox from an open app is ok. Silence (no echo for 10 s) is judged by the rounds.
        const status =
          read.kind === "ok" ? (read.outbox.open ? "ok" : "app-closed") : read.kind === "app-closed" ? "app-closed" : "waiting";
        await this.engine.setLink(status, this.deps.now());
        return null;
      }
    }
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
