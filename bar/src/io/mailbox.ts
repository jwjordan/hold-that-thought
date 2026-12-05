/**
 * The storage mailbox: polling inbox.json and writing outbox.json. Timers and requests are injected so the
 * scheduling can be tested without a device.
 */
import { parseInbox, type Inbox } from "../../shared/protocol.ts";
import { errorText } from "./draw.ts";

export const POLL_MS = 2000;
export const POLL_FAST_MS = 1000;
export const POLL_BACKOFF_MS = 5000;
/** Fast polling lasts this long after the inbox last changed. */
export const FAST_AFTER_CHANGE_MS = 60000;
/** Consecutive failed reads (not counting a missing file) before backing off. */
export const BACKOFF_AFTER = 3;
/**
 * Longest inbox text the poller parses and keeps. A full snapshot is about 500 characters; a longer file (a custom
 * writer padding it with extra keys or whitespace) is treated as invalid, so it is never held in the heap.
 */
export const INBOX_MAX_CHARS = 1024;

/** One inbox read: the text, the API's "no such file" (400), or any other failure. */
export type ReadResult = { kind: "ok"; text: string } | { kind: "missing" } | { kind: "error" };

/** The delay before the next poll round. Back-off wins over fast polling. */
export function pollInterval(o: { resuming: boolean; now: number; lastChangeAt: number | null; failures: number }): number {
  if (o.failures >= BACKOFF_AFTER) return POLL_BACKOFF_MS;
  if (o.resuming) return POLL_FAST_MS;
  if (o.lastChangeAt !== null && o.now - o.lastChangeAt < FAST_AFTER_CHANGE_MS) return POLL_FAST_MS;
  return POLL_MS;
}

export type TimerHandle = unknown;
export interface Timers {
  setTimeout(fn: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

export interface PollerDeps extends Timers {
  read(): Promise<ReadResult>;
  now(): number;
  resuming(): boolean;
  /** A valid inbox document; called for every successful read, changed or not. */
  onDoc(doc: Inbox): void;
  /** Runs at the start of every round, for work that retries on the poll cadence. */
  onRound(): void;
  /** Logs a failure in onDoc or onRound; polling continues. */
  report(message: string): void;
}

export interface Poller {
  /** Reads once now, unless a read is in flight (then resolves null). Valid documents also go to onDoc. */
  read(): Promise<Inbox | null>;
  /** Arms the round timer. */
  start(): void;
  /** Re-arms the round timer with the current interval (after the mode changed). */
  retime(): void;
  stop(): void;
  /** Current interval, for tests and diagnostics. */
  interval(): number;
}

export function createPoller(deps: PollerDeps): Poller {
  let timer: TimerHandle | null = null;
  let inFlight = false;
  let failures = 0;
  let lastText: string | null = null;
  let lastChangeAt: number | null = null;
  let started = false;
  let stopped = false;

  function interval(): number {
    return pollInterval({ resuming: deps.resuming(), now: deps.now(), lastChangeAt, failures });
  }

  function arm(): void {
    if (stopped) return;
    timer = deps.setTimeout(round, interval());
  }

  function round(): void {
    timer = null;
    if (stopped) return;
    try {
      deps.onRound();
    } catch (err) {
      deps.report("poll round failed: " + errorText(err));
    }
    // A read still pending skips this round. read() does not reject; the catch is a last guard.
    if (!inFlight) read().catch((err: unknown) => deps.report("inbox read failed: " + errorText(err)));
    arm();
  }

  async function read(): Promise<Inbox | null> {
    if (inFlight || stopped) return null;
    inFlight = true;
    let result: ReadResult;
    try {
      result = await deps.read();
    } catch {
      result = { kind: "error" };
    }
    inFlight = false;
    if (stopped) return null;
    if (result.kind === "error") {
      failures++;
      // Once, when the failures push polling into the back-off; not on every failed poll.
      if (failures === BACKOFF_AFTER) deps.report("inbox unreadable, slowing polls");
      return null;
    }
    if (failures >= BACKOFF_AFTER) deps.report("inbox readable again");
    failures = 0;
    if (result.kind === "missing") return null;
    if (result.text.length > INBOX_MAX_CHARS) return null;
    const doc = parseInbox(result.text);
    if (doc === null) return null;
    if (result.text !== lastText) {
      lastText = result.text;
      lastChangeAt = deps.now();
    }
    try {
      deps.onDoc(doc);
    } catch (err) {
      deps.report("inbox not applied: " + errorText(err));
      return null;
    }
    return doc;
  }

  return {
    read,
    start() {
      if (started || stopped) return;
      started = true;
      arm();
    },
    retime() {
      if (!started || stopped || timer === null) return;
      deps.clearTimeout(timer);
      arm();
    },
    stop() {
      stopped = true;
      if (timer !== null) deps.clearTimeout(timer);
      timer = null;
    },
    interval,
  };
}

export interface OutboxWriter {
  /** Writes this text; while a write is in flight only the newest text waits. */
  put(text: string): void;
  /** Writes the last failed text again, unless a newer one replaced it. Called on the poll round. */
  retry(): void;
  /** No more retries. A newer text already waiting is still written once, so the computer sees the final state. */
  stop(): void;
}

export function createOutboxWriter(write: (text: string) => Promise<unknown>, report: (message: string) => void): OutboxWriter {
  let waiting: string | null = null;
  let failed: string | null = null;
  let inFlight = false;
  let stopped = false;

  function pump(): void {
    if (inFlight || waiting === null) return;
    const text = waiting;
    waiting = null;
    inFlight = true;
    write(text).then(
      () => {
        inFlight = false;
        pump();
      },
      (err: unknown) => {
        inFlight = false;
        report("outbox write failed: " + errorText(err));
        // Not retried now: the next poll round does it, unless a newer document goes first.
        if (waiting === null && !stopped) failed = text;
        pump();
      },
    );
  }

  return {
    put(text) {
      if (stopped) return;
      waiting = text;
      failed = null;
      pump();
    },
    retry() {
      if (stopped || failed === null || waiting !== null || inFlight) return;
      waiting = failed;
      failed = null;
      pump();
    },
    stop() {
      stopped = true;
      failed = null;
    },
  };
}
