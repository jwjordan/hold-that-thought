import type { Badge } from "./badge.ts";
/** Small interfaces for everything the background logic needs from the outside world. */

export interface StorageAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface TabInfo {
  id?: number;
  url?: string;
  title?: string;
  incognito: boolean;
  windowId: number;
}

export interface WindowInfo {
  id?: number;
  type?: string;
  incognito?: boolean;
}

export interface TabsApi {
  get(tabId: number): Promise<TabInfo>;
  create(props: { url: string; windowId?: number; active?: boolean }): Promise<TabInfo>;
  update(tabId: number, props: { active: boolean }): Promise<unknown>;
}

export interface WindowsApi {
  get(windowId: number): Promise<WindowInfo>;
  getLastFocused(query: { windowTypes: "normal"[] }): Promise<WindowInfo>;
  create(props: { url: string; focused: boolean }): Promise<WindowInfo>;
  update(windowId: number, props: { focused: boolean }): Promise<unknown>;
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  /** The body stream, when the response has one; read in chunks so an oversized answer is cut off. */
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal; redirect: "error" },
) => Promise<FetchResponseLike>;

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** What restore() needs. */
export interface RestoreDeps {
  tabs: TabsApi;
  windows: WindowsApi;
  sessionId(): Promise<string>;
}

export interface Deps extends RestoreDeps {
  storage: StorageAreaLike;
  fetch: FetchLike;
  now(): number;
  newId(): string;
  /** The active tab of the last focused window, or null. */
  activeTab(): Promise<TabInfo | null>;
  /** Runs the selection probe in the tab. Throws when the page cannot be read. */
  readSelection(tabId: number): Promise<string | null>;
  /** Ids, status words and error classes only. */
  log(message: string): void;
  scheduler: Scheduler;
  /** Called while the loop runs, every 20 s, to keep the worker alive. */
  keepAlive(): void;
  /** Called when the loop starts or stops (main.ts creates or clears the restart alarm). */
  onLoopRunning(running: boolean): void;
  /** Shows the toolbar badge and tooltip (main.ts calls chrome.action). Called only when the badge changes. */
  setBadge?(badge: Badge): void | Promise<void>;
  /** True when the extension holds this host permission (main.ts asks chrome.permissions.contains). */
  hasOrigin(pattern: string): Promise<boolean>;
  /** Per-request timeout for bar calls; 2000 unless a test shortens it. */
  barTimeoutMs?: number;
}
