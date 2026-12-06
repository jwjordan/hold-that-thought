/**
 * Contract harness: the real extension Background against the real bar core, joined only by the fake bar's two
 * files and driven by one fake clock.
 */
import { initialState, step } from "../../bar/src/core/machine.ts";
import type { BarState, Ctx, Effect, Persisted } from "../../bar/src/core/types.ts";
import { viewOf, type ViewModel } from "../../bar/src/core/view.ts";
import { localDay } from "../../bar/shared/datetime.ts";
import { parseInbox, serializeOutbox } from "../../bar/shared/protocol.ts";
import { Background } from "../src/background/background.ts";
import type { Deps, Scheduler } from "../src/background/deps.ts";
import { DATA_DIR, FakeBar, FakeBrowser, FakeStorage, INBOX_PATH, OUTBOX_PATH } from "./fakes.ts";

export const BAR_POLL_MS = 2000;
export const BAR_POLL_RESUMING_MS = 1000;

/** Every byte written to either file on the bar, with the secrets that must not appear in it. */
export interface WriteLog {
  file: "inbox" | "outbox";
  text: string;
}

/** Timers on the fake clock. One per service worker, so a killed worker's timers can be dropped. */
export class ClockScheduler implements Scheduler {
  queue: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  dead = false;
  private readonly clock: { t: number };
  constructor(clock: { t: number }) {
    this.clock = clock;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.queue.push({ at: this.clock.t + ms, fn, id });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.queue = this.queue.filter((q) => q.id !== handle);
  }
  setInterval(): unknown {
    return this.next++; // keep-alive only; nothing to run in a test
  }
  clearInterval(): void {}
  nextAt(): number | null {
    if (this.dead || this.queue.length === 0) return null;
    return Math.min(...this.queue.map((q) => q.at));
  }
  runDue(now: number): boolean {
    if (this.dead) return false;
    const due = this.queue.filter((q) => q.at <= now);
    if (due.length === 0) return false;
    this.queue = this.queue.filter((q) => q.at > now);
    for (const q of due) q.fn();
    return true;
  }
}

/** The device: owns a BarState, polls inbox.json, honours wakeAt, writes outbox.json, keeps a flash record. */
export class BarDevice {
  state: BarState | null = null;
  flash: Persisted | null = null;
  leds = 0;
  lastPoll = 0;
  wakeAt: number | null = null;
  /** Every mode the app has been in, in order, one entry per change. */
  modes: string[] = [];
  private ids = 0;
  private readonly bar: FakeBar;
  private readonly clock: { t: number };
  private readonly writes: WriteLog[];

  constructor(bar: FakeBar, clock: { t: number }, writes: WriteLog[]) {
    this.bar = bar;
    this.clock = clock;
    this.writes = writes;
  }

  get running(): boolean {
    return this.state !== null;
  }

  ctx(): Ctx {
    return {
      now: this.clock.t,
      day: localDay(this.clock.t),
      activities: ["FOCUS", "CALL"],
      appVersion: "1.0.0",
      makeId: () => "bar" + String(this.ids++).padStart(5, "0"),
    };
  }

  view(): ViewModel {
    if (this.state === null) throw new Error("bar app not running");
    return viewOf(this.state, this.ctx());
  }

  private readInbox() {
    const text = this.bar.files.get(INBOX_PATH);
    return text === undefined ? null : parseInbox(text);
  }

  private record(): void {
    const mode = this.state?.mode;
    if (mode !== undefined && this.modes[this.modes.length - 1] !== mode) this.modes.push(mode);
  }

  private apply(event: Parameters<typeof step>[1]): void {
    const r = step(this.state ?? initialState(this.ctx()), event, this.ctx());
    this.state = r.state;
    this.record();
    this.wakeAt = r.wakeAt;
    this.run(r.effects);
  }

  private run(effects: Effect[]): void {
    for (const e of effects) {
      if (e.type === "outbox") {
        this.bar.dirs.add(DATA_DIR); // the app owns its folder and recreates it
        const text = serializeOutbox(e.doc);
        this.bar.files.set(OUTBOX_PATH, text);
        this.writes.push({ file: "outbox", text });
      } else if (e.type === "persist") {
        this.flash = structuredClone(e.data);
      } else if (e.type === "led") {
        this.leds++;
      }
    }
  }

  /** Start the app (or start it again): boot from flash plus the current inbox. */
  boot(): void {
    this.state = null;
    const r = step(initialState(this.ctx()), { type: "boot", saved: this.flash, inbox: this.readInbox() }, this.ctx());
    this.state = r.state;
    this.record();
    this.wakeAt = r.wakeAt;
    this.lastPoll = this.clock.t;
    this.run(r.effects);
  }
  restart(): void {
    this.boot();
  }
  /** The app dies without closing cleanly (driver stopped): its last outbox stays as it was. */
  quit(): void {
    this.state = null;
    this.wakeAt = null;
  }
  /** Back on the bar: the app writes its closing document (open false) and quits. */
  back(): void {
    this.apply({ type: "back" });
    this.quit();
  }
  /** Flash and files lost; the app is started again from nothing. */
  wipe(): void {
    this.flash = null;
    this.bar.loseFiles();
    this.boot();
  }

  press(button: "start"): void {
    this.apply({ type: button });
  }
  dismiss(): void {
    this.apply({ type: "dismiss" });
  }

  pollInterval(): number {
    return this.state?.mode === "resuming" ? BAR_POLL_RESUMING_MS : BAR_POLL_MS;
  }
  nextAt(): number | null {
    if (this.state === null) return null;
    const poll = this.lastPoll + this.pollInterval();
    return this.wakeAt === null ? poll : Math.min(poll, this.wakeAt);
  }
  runDue(now: number): void {
    if (this.state === null) return;
    if (this.wakeAt !== null && now >= this.wakeAt) this.apply({ type: "tick" });
    if (now >= this.lastPoll + this.pollInterval()) {
      this.lastPoll = now;
      const doc = this.readInbox();
      if (doc !== null) this.apply({ type: "inbox", doc });
    }
  }
}

export interface Secrets {
  url: string;
  title: string;
  /** The capture had no selection, so the title is the cue. */
  titleIsCue: boolean;
}

export class Contract {
  clock = { t: 1_750_000_000_000 };
  storage = new FakeStorage();
  browser = new FakeBrowser();
  bar = new FakeBar();
  writes: WriteLog[] = [];
  secrets: Secrets[] = [];
  device: BarDevice;
  scheduler: ClockScheduler;
  bg: Background;
  logs: string[] = [];
  /** Called with the op name whenever the browser touches a tab or window (focus, activate, create). */
  onTabAction: ((op: string) => void) | null = null;
  private ids = 0;

  constructor(opts: { appRunning?: boolean } = {}) {
    this.device = new BarDevice(this.bar, this.clock, this.writes);
    this.scheduler = new ClockScheduler(this.clock);
    this.bg = new Background(this.deps(this.scheduler));
    const fetch = this.bar.fetch;
    this.bar.fetch = async (url, init) => {
      const res = await fetch(url, init);
      if (init.method === "POST" && url.includes("/api/storage/write") && res.ok) {
        this.writes.push({ file: "inbox", text: init.body ?? "" });
      }
      return res;
    };
    if (opts.appRunning !== false) this.device.boot();
  }

  private deps(scheduler: Scheduler): Deps {
    const b = this.browser;
    const hook = (op: string) => this.onTabAction?.(op);
    return {
      storage: this.storage,
      tabs: {
        get: b.tabsApi.get,
        create: async (p) => {
          const r = await b.tabsApi.create(p);
          hook("tabs.create");
          return r;
        },
        update: async (id, p) => {
          const r = await b.tabsApi.update(id, p);
          hook("tabs.update");
          return r;
        },
      },
      windows: {
        get: b.windowsApi.get,
        getLastFocused: b.windowsApi.getLastFocused,
        create: async (p) => {
          const r = await b.windowsApi.create(p);
          hook("windows.create");
          return r;
        },
        update: async (id, p) => {
          const r = await b.windowsApi.update(id);
          void p;
          hook("windows.update");
          return r;
        },
      },
      fetch: (url, init) => this.bar.fetch(url, init),
      now: () => this.clock.t,
      newId: () => "ext" + String(this.ids++).padStart(5, "0"),
      sessionId: async () => b.sessionId,
      activeTab: async () => {
        const t = b.activeTabId === null ? undefined : b.tabs.get(b.activeTabId);
        return t === undefined ? null : { ...t };
      },
      readSelection: async () => b.selection,
      log: (m) => this.logs.push(m),
      scheduler,
      keepAlive: () => {},
      onLoopRunning: () => {},
      hasOrigin: async () => false,
      barTimeoutMs: 50,
    };
  }

  /** Lets every pending promise chain (all in-memory) finish. */
  async settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
  }

  /** Advances the fake clock by ms, running bar polls, bar wakes and extension rounds in time order. */
  async advance(ms: number): Promise<void> {
    const end = this.clock.t + ms;
    await this.settle();
    for (;;) {
      const candidates = [this.device.nextAt(), this.scheduler.nextAt()].filter((x): x is number => x !== null);
      const next = candidates.length === 0 ? null : Math.min(...candidates);
      if (next === null || next > end) break;
      if (next > this.clock.t) this.clock.t = next;
      // Bar first, then the computer, at the same instant.
      this.device.runDue(this.clock.t);
      this.scheduler.runDue(this.clock.t);
      await this.settle();
    }
    this.clock.t = end;
  }

  /** Opens an http page in a new window and makes it active. Returns the tab id. */
  openPage(url: string, title: string, selection: string | null, titleIsCue = selection === null || selection.trim() === ""): number {
    const win = this.browser.addWindow();
    const id = this.browser.addTab(win, url, title);
    this.browser.selection = selection;
    this.secrets.push({ url, title, titleIsCue });
    return id;
  }

  async capture() {
    const r = await this.bg.handle({ type: "capture" });
    await this.settle();
    return r;
  }

  async request(type: "forget" | "keep" | "replace") {
    const r = await this.bg.handle({ type });
    await this.settle();
    return r;
  }

  /** A new service worker on the same storage, started as main.ts starts it; the old one's timers die with it. */
  restartWorker(): void {
    this.scheduler.dead = true;
    this.scheduler = new ClockScheduler(this.clock);
    this.bg = new Background(this.deps(this.scheduler));
    void this.bg.start();
  }

  /** Extension removed and installed again: empty storage, fresh worker. */
  reinstall(): void {
    this.storage.data.clear();
    this.restartWorker();
  }

  ext() {
    return this.storage.state();
  }

  /** Tab actions so far: windows focused, tabs activated, tabs or windows created. */
  tabActions(): number {
    return this.browser.activateCalls.length + this.browser.created.length;
  }

  /** The extension loop has stopped and nothing is scheduled. */
  extIdle(): boolean {
    return !this.bg.loop.running && this.scheduler.nextAt() === null;
  }
}
