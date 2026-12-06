/** In-memory fakes: storage, browser (tabs, windows, page selection), clock, bar and a scripted bar actor. */
import {
  deviceDataDir,
  INBOX_FILE,
  OUTBOX_FILE,
  parseInbox,
  serializeOutbox,
  type ResumeRequest,
} from "../../bar/shared/protocol.ts";
import { Background } from "../src/background/background.ts";
import type {
  Deps,
  FetchLike,
  Scheduler,
  StorageAreaLike,
  TabInfo,
  WindowInfo,
} from "../src/background/deps.ts";
import { BAR_APP_ID, DEFAULT_BAR_ADDRESS, STATE_KEY, type CompanionState } from "../src/shared/types.ts";

export const DATA_DIR = deviceDataDir(BAR_APP_ID);
export const INBOX_PATH = DATA_DIR + "/" + INBOX_FILE;
export const OUTBOX_PATH = DATA_DIR + "/" + OUTBOX_FILE;

export class FakeStorage implements StorageAreaLike {
  data = new Map<string, unknown>();
  async get(key: string): Promise<Record<string, unknown>> {
    return this.data.has(key) ? { [key]: structuredClone(this.data.get(key)) } : {};
  }
  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) this.data.set(k, structuredClone(v));
  }
  state(): CompanionState {
    return structuredClone(this.data.get(STATE_KEY)) as CompanionState;
  }
}

interface FakeTab {
  id: number;
  windowId: number;
  url?: string;
  title?: string;
  incognito: boolean;
  active: boolean;
}

export class FakeBrowser {
  sessionId = "session-1";
  windows = new Map<number, { id: number; type: string; incognito: boolean; focused: boolean }>();
  tabs = new Map<number, FakeTab>();
  created: { url: string; windowId: number }[] = [];
  focusCalls: number[] = [];
  activateCalls: number[] = [];
  navigations = 0;
  failOn = new Set<string>();
  selection: string | null = "";
  activeTabId: number | null = null;
  onCreate: (() => void) | null = null;
  private nextId = 100;

  addWindow(incognito = false): number {
    const id = this.nextId++;
    this.windows.set(id, { id, type: "normal", incognito, focused: false });
    return id;
  }
  addTab(windowId: number, url: string | undefined, title?: string): number {
    const id = this.nextId++;
    const incognito = this.windows.get(windowId)?.incognito ?? false;
    this.tabs.set(id, { id, windowId, url, title, incognito, active: true });
    this.activeTabId = id;
    return id;
  }
  /** A restart: every tab and window gets a new id and the session id changes. */
  restart(): void {
    this.sessionId = "session-" + this.nextId++;
    this.tabs.clear();
    this.windows.clear();
    this.addWindow();
  }
  private check(op: string): void {
    if (this.failOn.has(op)) throw new Error("fake " + op + " failure");
  }

  tabsApi = {
    get: async (tabId: number): Promise<TabInfo> => {
      this.check("tabs.get");
      const t = this.tabs.get(tabId);
      if (t === undefined) throw new Error("No tab with id");
      return { ...t };
    },
    create: async (props: { url: string; windowId?: number; active?: boolean }): Promise<TabInfo> => {
      this.check("tabs.create");
      const windowId = props.windowId ?? this.addWindow();
      if (!this.windows.has(windowId)) throw new Error("No window");
      const id = this.addTab(windowId, props.url);
      this.created.push({ url: props.url, windowId });
      this.onCreate?.();
      return { ...(this.tabs.get(id) as FakeTab) };
    },
    update: async (tabId: number, props: { active: boolean; url?: string }): Promise<unknown> => {
      this.check("tabs.update");
      const t = this.tabs.get(tabId);
      if (t === undefined) throw new Error("No tab with id");
      if (props.url !== undefined) this.navigations++;
      t.active = props.active;
      this.activateCalls.push(tabId);
      return { ...t };
    },
  };

  windowsApi = {
    get: async (windowId: number): Promise<WindowInfo> => {
      this.check("windows.get");
      const w = this.windows.get(windowId);
      if (w === undefined) throw new Error("No window with id");
      return { ...w };
    },
    getLastFocused: async (): Promise<WindowInfo> => {
      this.check("windows.getLastFocused");
      const normal = [...this.windows.values()].filter((w) => w.type === "normal");
      const w = normal.find((x) => x.focused) ?? normal[normal.length - 1];
      if (w === undefined) throw new Error("No last-focused window");
      return { ...w };
    },
    create: async (props: { url: string; focused: boolean }): Promise<WindowInfo> => {
      this.check("windows.create");
      const id = this.addWindow();
      this.addTab(id, props.url);
      this.created.push({ url: props.url, windowId: id });
      this.onCreate?.();
      return { ...(this.windows.get(id) as { id: number }) };
    },
    update: async (windowId: number): Promise<unknown> => {
      this.check("windows.update");
      const w = this.windows.get(windowId);
      if (w === undefined) throw new Error("No window with id");
      for (const x of this.windows.values()) x.focused = false;
      w.focused = true;
      this.focusCalls.push(windowId);
      return { ...w };
    },
  };
}

export interface FakeResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/** A bar's HTTP API holding files in memory. Can go offline, lose its files and delay answers. */
export class FakeBar {
  base: string;
  files = new Map<string, string>();
  dirs = new Set<string>([DATA_DIR]);
  online = true;
  delayMs = 0;
  /** When set, every request is answered with this status (e.g. 401 for a wrong password). */
  answerStatus: number | null = null;
  /** When true, answers send their headers and then never finish the body. */
  stallBody = false;
  /** When set, every answer announces this Content-Length instead of its real length. */
  contentLength: number | null = null;
  requests: { url: string; method: string; headers: Record<string, string>; redirect: string }[] = [];
  /** How many answer bodies were read. */
  bodiesRead = 0;
  inboxWrites: string[] = [];

  constructor(base = DEFAULT_BAR_ADDRESS) {
    this.base = base;
  }

  loseFiles(): void {
    this.files.clear();
    this.dirs.clear();
  }

  fetch: FetchLike = async (url, init) => {
    this.requests.push({ url, method: init.method, headers: { ...init.headers }, redirect: init.redirect });
    if (this.delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, this.delayMs);
        init.signal.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    }
    if (!this.online) throw new TypeError("fetch failed");
    const u = new URL(url);
    if (u.origin !== new URL(this.base).origin) throw new TypeError("fetch failed");
    const path = u.searchParams.get("path") ?? "";
    const res = (status: number, body = ""): FakeResponse => ({
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get: (name) =>
          name.toLowerCase() === "content-length"
            ? String(this.contentLength ?? new TextEncoder().encode(body).length)
            : null,
      },
      text: () => {
        this.bodiesRead++;
        return this.stallBody ? new Promise<string>(() => {}) : Promise.resolve(body);
      },
    });
    if (this.answerStatus !== null) return res(this.answerStatus, '{"error":"status"}');
    switch (u.pathname) {
      case "/api/version":
        return res(200, '{"version":"fake"}');
      case "/api/storage/read": {
        const f = this.files.get(path);
        return f === undefined ? res(400, '{"error":"not found"}') : res(200, f);
      }
      case "/api/storage/write": {
        const dir = path.slice(0, path.lastIndexOf("/"));
        if (!this.dirs.has(dir)) return res(400, '{"error":"no folder"}');
        this.files.set(path, init.body ?? "");
        if (path === INBOX_PATH) this.inboxWrites.push(init.body ?? "");
        return res(200, "{}");
      }
      case "/api/storage/mkdir":
        this.dirs.add(path);
        return res(200, "{}");
      default:
        return res(404);
    }
  };
}

/** Follows the bar app's rules from the brief, so whole conversations can be run. */
export class BarActor {
  held: string | null = null;
  /** The linked thought last dismissed here; kept until another thought is adopted. */
  dismissedId: string | null = null;
  /** False after close() wrote the closing document, until the app publishes again. */
  open = true;
  seenSeq = 0;
  seq = 0;
  resume: ResumeRequest | null = null;
  shown: string[] = [];
  private readonly bar: FakeBar;
  private readonly now: () => number;
  private n = 0;

  constructor(bar: FakeBar, now: () => number) {
    this.bar = bar;
    this.now = now;
  }

  /** One poll: read the inbox, apply it when new, publish the outbox. */
  step(): void {
    const text = this.bar.files.get(INBOX_PATH);
    const doc = text === undefined ? null : parseInbox(text);
    if (doc !== null && doc.seq !== this.seenSeq) {
      if (doc.thought !== null) {
        if (doc.thought.id !== this.held && doc.thought.id !== this.dismissedId) {
          this.held = doc.thought.id;
          this.dismissedId = null;
          this.resume = null;
        }
      } else if (this.held !== null) {
        const r = doc.result;
        if (r !== null && r.thoughtId === this.held && r.outcome === "reopened") this.shown.push("REOPENED");
        this.held = null;
        this.resume = null;
      }
      const r = doc.result;
      if (r !== null && this.resume !== null && r.requestId === this.resume.requestId) {
        if (r.outcome === "retry") this.shown.push("RETRY");
        this.resume = null;
      }
      this.seenSeq = doc.seq;
    }
    this.publish();
  }

  pressStart(): string {
    if (this.held === null) throw new Error("nothing held on the bar");
    const requestId = "req" + this.n++;
    this.resume = { thoughtId: this.held, requestId, at: this.now() };
    this.publish();
    return requestId;
  }

  dismiss(): void {
    this.dismissedId = this.held;
    this.held = null;
    this.resume = null;
    this.publish();
  }

  /**
   * The app closes with Back: it writes its closing document (open false, resume null, as the bar does). The next
   * step() or publish() is the app open again.
   */
  close(): void {
    this.open = false;
    this.resume = null;
    this.write();
  }

  publish(): void {
    this.open = true;
    this.write();
  }

  private write(): void {
    if (!this.bar.dirs.has(DATA_DIR)) this.bar.dirs.add(DATA_DIR);
    this.seq++;
    this.bar.files.set(
      OUTBOX_PATH,
      serializeOutbox({
        v: 1, seq: this.seq, app: "0.1.0", open: this.open, seenSeq: this.seenSeq, heldId: this.held,
        dismissedId: this.dismissedId, resume: this.resume,
      }),
    );
  }

  /** The app restarted and lost its files and memory. */
  reset(): void {
    this.held = null;
    this.dismissedId = null;
    this.seenSeq = 0;
    this.resume = null;
  }
}

export class FakeScheduler implements Scheduler {
  timeouts: { fn: () => void; ms: number }[] = [];
  intervals = new Set<number>();
  private next = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    this.timeouts.push({ fn, ms });
    return this.next++;
  }
  clearTimeout(): void {}
  setInterval(): unknown {
    const id = this.next++;
    this.intervals.add(id);
    return id;
  }
  clearInterval(handle: unknown): void {
    this.intervals.delete(handle as number);
  }
  /** Runs the queued timeouts once. */
  runPending(): number {
    const due = this.timeouts;
    this.timeouts = [];
    for (const t of due) t.fn();
    return due.length;
  }
}

export interface World {
  storage: FakeStorage;
  browser: FakeBrowser;
  bar: FakeBar;
  actor: BarActor;
  clock: { t: number };
  scheduler: FakeScheduler;
  logs: string[];
  loopRunning: boolean[];
  deps: Deps;
  /** Host permissions the extension holds, as match patterns (hasOrigin answers from this). */
  origins: Set<string>;
  bg: Background;
  /** A fresh worker on the same storage, browser and bar. */
  restartWorker(wrap?: (d: Deps) => Deps): Background;
}

export function makeWorld(): World {
  const storage = new FakeStorage();
  const browser = new FakeBrowser();
  const bar = new FakeBar();
  const clock = { t: 1_750_000_000_000 };
  const actor = new BarActor(bar, () => clock.t);
  const scheduler = new FakeScheduler();
  const logs: string[] = [];
  const loopRunning: boolean[] = [];
  const origins = new Set<string>();
  let ids = 0;
  const deps: Deps = {
    storage,
    tabs: browser.tabsApi,
    windows: browser.windowsApi,
    fetch: bar.fetch,
    now: () => clock.t,
    newId: () => "id" + String(ids++).padStart(4, "0"),
    sessionId: async () => browser.sessionId,
    activeTab: async () => {
      const t = browser.activeTabId === null ? undefined : browser.tabs.get(browser.activeTabId);
      return t === undefined ? null : { ...t };
    },
    readSelection: async () => {
      if (browser.failOn.has("scripting")) throw new Error("Cannot access contents of the page");
      return browser.selection;
    },
    log: (m) => logs.push(m),
    scheduler,
    keepAlive: () => {},
    onLoopRunning: (r) => loopRunning.push(r),
    hasOrigin: async (pattern) => origins.has(pattern),
    barTimeoutMs: 50,
  };
  const world: World = {
    storage,
    browser,
    bar,
    actor,
    clock,
    scheduler,
    logs,
    loopRunning,
    deps,
    origins,
    bg: new Background(deps),
    restartWorker(wrap) {
      world.bg = new Background(wrap ? wrap(deps) : deps);
      return world.bg;
    },
  };
  return world;
}

/** A browser window with one http tab, made active. Returns the tab id. */
export function openPage(w: World, url = "https://example.com/doc#part", title = "Quarterly plan"): number {
  const win = w.browser.addWindow();
  return w.browser.addTab(win, url, title);
}

/** Captures, then lets the computer and the bar settle until the bar holds the thought. */
export async function captureAndSync(w: World): Promise<string> {
  const r = await w.bg.handle({ type: "capture" });
  if (!r.ok) throw new Error("capture refused: " + r.error);
  const id = (r.state.thought ?? r.state.pending)?.thoughtId as string;
  await w.bg.engine.round();
  w.actor.step();
  await w.bg.engine.round();
  return id;
}
