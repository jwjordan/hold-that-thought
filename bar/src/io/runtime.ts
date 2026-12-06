/**
 * The app's runtime: input, timers, mailbox, drawing and cleanup around the pure core. Every device call,
 * timer and listener comes in through `RuntimeDeps`, so the lifecycle can be tested with fakes.
 */
import { makeId, serializeOutbox } from "../../shared/protocol.ts";
import { initialState, step, wakeAtOf } from "../core/machine.ts";
import { parsePersisted, serializePersisted, STORE_KEY } from "../core/persist.ts";
import type { BarEvent, BarState, Ctx, Mode, StepResult } from "../core/types.ts";
import { sameView, viewOf, type ViewModel } from "../core/view.ts";
import { createRear, frontElements } from "../ui/screens.ts";
import { createDrawQueue, errorText, type DrawPort } from "./draw.ts";
import { createOutboxWriter, createPoller, type ReadResult, type TimerHandle, type Timers } from "./mailbox.ts";
import { DEFAULTS, loadSettings, type Settings, type SettingsDocument } from "./settings.ts";

/** The first inbox read and the settings get this long before the app boots without them. */
export const BOOT_LIMIT_MS = 1500;
/** Added to the core's wake time so a minute boundary has passed when the tick runs. */
export const WAKE_SKEW_MS = 20;
/** The wake timer is never armed further ahead than this; an early wake is a harmless tick that re-arms. */
export const WAKE_MAX_MS = 3_600_000;

export interface RuntimeDeps extends Timers {
  appVersion: string;
  /** Binds the input handler; returns the unbind. */
  listen(handler: (event: BusyInputEvent) => void): () => void;
  now(): number;
  /** Local date of `ms` as "YYYY-MM-DD". */
  day(ms: number): string;
  random(): number;
  readInbox(): Promise<ReadResult>;
  writeOutbox(text: string): Promise<unknown>;
  draw: DrawPort["draw"];
  clear: DrawPort["clear"];
  getSettings(): Promise<SettingsDocument>;
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  /** Logs a failure; the caller adds the app prefix. Never given cue text. */
  report(message: string): void;
}

export interface Runtime {
  start(): void;
  stop(): void;
  /** For tests. */
  readonly stopped: boolean;
  readonly state: BarState | null;
}

export function createRuntime(deps: RuntimeDeps): Runtime {
  let state: BarState | null = null;
  let settings: Settings = DEFAULTS;
  let lastView: ViewModel | null = null;
  let led: string | null = null;
  let mode: Mode | null = null;
  let stopped = false;
  let unbind: (() => void) | null = null;
  let wakeTimer: TimerHandle | null = null;
  let bootTimer: TimerHandle | null = null;
  /**
   * No inbox document has been applied since the app started: the next one is marked first, and the core gives it
   * the boot treatment unless its result answers the resume request pending in this run.
   */
  let firstDoc = true;

  const rear = createRear();
  const queue = createDrawQueue({ draw: deps.draw, clear: deps.clear, report: deps.report });
  const outbox = createOutboxWriter(deps.writeOutbox, deps.report);
  const poller = createPoller({
    setTimeout: deps.setTimeout,
    clearTimeout: deps.clearTimeout,
    read: deps.readInbox,
    now: deps.now,
    resuming: () => state !== null && state.mode === "resuming",
    onDoc: (doc) => {
      if (state === null) return;
      dispatch(firstDoc ? { type: "inbox", doc, first: true } : { type: "inbox", doc });
      firstDoc = false;
    },
    onRound: () => {
      outbox.retry();
      queue.retry();
    },
    report: deps.report,
  });

  function ctxNow(): Ctx {
    const now = deps.now();
    return {
      now,
      day: deps.day(now),
      activities: settings.activities,
      appVersion: deps.appVersion,
      makeId: () => makeId(deps.now(), deps.random),
    };
  }

  /** Runs one event through the core. Never throws: a failure is reported and the wake re-armed from the state. */
  function dispatch(event: BarEvent): void {
    if (stopped || (state === null && event.type !== "boot")) return;
    try {
      const ctx = ctxNow();
      let result: StepResult;
      try {
        result = step(state ?? initialState(ctx), event, ctx);
      } catch (err) {
        deps.report("step failed: " + errorText(err));
        rearm();
        return;
      }
      apply(result, ctx);
    } catch (err) {
      deps.report(event.type + " failed: " + errorText(err));
      rearm();
    }
  }

  /** After a failure: arm the next wake the current state needs, so the minute redraw does not stop. */
  function rearm(): void {
    if (stopped || state === null) return;
    try {
      const now = deps.now();
      armWake(wakeAtOf(state, now), now);
    } catch (err) {
      deps.report("wake not armed: " + errorText(err));
    }
  }

  function apply(result: StepResult, ctx: Ctx): void {
    state = result.state;
    let quit = false;
    for (let i = 0; i < result.effects.length; i++) {
      const e = result.effects[i]!;
      if (e.type === "outbox") outbox.put(serializeOutbox(e.doc));
      else if (e.type === "persist") {
        try {
          deps.storage.setItem(STORE_KEY, serializePersisted(e.data));
        } catch (err) {
          deps.report("save failed: " + errorText(err));
        }
      } else if (e.type === "led") led = e.color;
      else quit = true;
    }
    if (quit) {
      stop();
      return;
    }
    render(ctx);
    armWake(result.wakeAt, ctx.now);
    if (state.mode !== mode) {
      const wasResuming = mode === "resuming";
      mode = state.mode;
      if (wasResuming || mode === "resuming") poller.retime();
    }
  }

  function render(ctx: Ctx): void {
    if (state === null) return;
    const view = viewOf(state, ctx);
    if (lastView !== null && sameView(lastView, view) && led === null) return;
    lastView = view;
    const elements = frontElements(view, settings).concat(rear.rear(view));
    queue.show(elements, led);
    led = null;
  }

  function armWake(wakeAt: number | null, now: number): void {
    if (wakeTimer !== null) deps.clearTimeout(wakeTimer);
    wakeTimer = null;
    if (wakeAt === null || stopped) return;
    const delay = (wakeAt > now ? wakeAt - now : 0) + WAKE_SKEW_MS;
    wakeTimer = deps.setTimeout(() => {
      wakeTimer = null;
      dispatch({ type: "tick" });
    }, delay < WAKE_MAX_MS ? delay : WAKE_MAX_MS);
  }

  function onInput(event: BusyInputEvent): void {
    try {
      handleInput(event);
    } catch (err) {
      deps.report("input failed: " + errorText(err));
      rearm();
    }
  }

  function handleInput(event: BusyInputEvent): void {
    if (stopped) return;
    if (event.key === "back") {
      if (event.action !== "short") return;
      if (state !== null) dispatch({ type: "back" });
      // The core always answers back with quit; this covers a step that failed.
      stop();
      return;
    }
    if (state === null) return;
    if (event.key === "encoder") {
      const pageCount = rear.pageCount(viewOf(state, ctxNow()));
      dispatch({ type: "wheel", delta: event.delta, pageCount });
    } else if (event.key === "start" && event.action === "short") {
      dispatch({ type: "start" });
    } else if (event.key === "ok" && event.action === "long") {
      dispatch({ type: "dismiss" });
    }
  }

  function readSaved() {
    try {
      return parsePersisted(deps.storage.getItem(STORE_KEY));
    } catch (err) {
      deps.report("saved state unreadable: " + errorText(err));
      return null;
    }
  }

  async function boot(): Promise<void> {
    const limit = new Promise<null>((resolve) => {
      bootTimer = deps.setTimeout(() => {
        bootTimer = null;
        resolve(null);
      }, BOOT_LIMIT_MS);
    });
    const loaded = loadSettings(deps.getSettings, deps.report);
    const inbox = await Promise.race([poller.read(), limit]);
    const got = await Promise.race([loaded, limit]);
    if (bootTimer !== null) deps.clearTimeout(bootTimer);
    bootTimer = null;
    if (stopped) return;
    settings = got ?? DEFAULTS;
    if (got === null) deps.report("settings not loaded in time, using defaults");
    if (inbox !== null) firstDoc = false;
    dispatch({ type: "boot", saved: readSaved(), inbox });
    // dispatch reported the failure; an app that could not boot stops.
    if (state === null) {
      stop();
      return;
    }
    poller.start();
  }

  function start(): void {
    try {
      unbind = deps.listen(onInput);
    } catch (err) {
      deps.report("input unavailable: " + errorText(err));
      stop();
      return;
    }
    boot().catch((err: unknown) => {
      deps.report("boot failed: " + errorText(err));
      stop();
    });
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    if (wakeTimer !== null) deps.clearTimeout(wakeTimer);
    wakeTimer = null;
    if (bootTimer !== null) deps.clearTimeout(bootTimer);
    bootTimer = null;
    poller.stop();
    outbox.stop();
    queue.close();
    const u = unbind;
    unbind = null;
    // The unbind may be the last handle; called from a timer so an input callback returns first.
    if (u !== null) deps.setTimeout(u, 0);
  }

  return {
    start,
    stop,
    get stopped() {
      return stopped;
    },
    get state() {
      return state;
    },
  };
}
