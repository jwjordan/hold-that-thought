import { test } from "node:test";
import assert from "node:assert/strict";
import { createRuntime, WAKE_MAX_MS, type RuntimeDeps } from "../src/io/runtime.ts";
import { createDrawQueue } from "../src/io/draw.ts";
import type { ReadResult } from "../src/io/mailbox.ts";
import type { Element } from "../src/ui/screens.ts";
import { STORE_KEY } from "../src/core/persist.ts";
import { parseOutbox } from "../shared/protocol.ts";
import { deferred, FakeTimers, settle } from "./io.fakes.ts";

const INBOX = JSON.stringify({ v: 1, seq: 4, thought: { id: "tA", capturedAt: 1_000_000, cue: "Check West renewals" }, result: null });

function harness(opts: {
  inbox?: () => Promise<ReadResult>;
  settings?: () => Promise<{ version: number; values: Record<string, unknown> }>;
  write?: (text: string) => Promise<unknown>;
  day?: (ms: number) => string;
  saved?: string;
} = {}) {
  const t = new FakeTimers();
  let handler: ((e: BusyInputEvent) => void) | null = null;
  let unbound = 0;
  const draws: Array<{ elements: Element[]; led: string | null }> = [];
  const clears: Array<string[] | null> = [];
  const outbox: string[] = [];
  const store = new Map<string, string>();
  if (opts.saved !== undefined) store.set(STORE_KEY, opts.saved);
  const reports: string[] = [];
  const deps: RuntimeDeps = {
    appVersion: "1.0.0",
    setTimeout: t.setTimeout,
    clearTimeout: t.clearTimeout,
    listen: (h) => {
      if (handler !== null) throw new TypeError("already attached");
      handler = h;
      return () => {
        unbound++;
        handler = null;
      };
    },
    now: () => t.now,
    day: opts.day ?? (() => "2026-12-03"),
    random: () => 0.5,
    readInbox: opts.inbox ?? (() => Promise.resolve({ kind: "missing" })),
    writeOutbox: (text) => {
      outbox.push(text);
      return opts.write === undefined ? Promise.resolve() : opts.write(text);
    },
    draw: (elements, led) => {
      draws.push({ elements, led });
      return Promise.resolve();
    },
    clear: (ids) => {
      clears.push(ids);
      return Promise.resolve();
    },
    getSettings: opts.settings ?? (() => Promise.resolve({ version: 1, values: {} })),
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
    report: (m) => reports.push(m),
  };
  const rt = createRuntime(deps);
  const press = (key: "start" | "ok" | "back", action: "short" | "long" | "press" = "short") => handler?.({ key, action });
  const turn = (delta: 1 | -1) => handler?.({ key: "encoder", action: delta === 1 ? "clockwise" : "counterclockwise", delta });
  return { t, rt, draws, clears, outbox, store, reports, press, turn, unbound: () => unbound, bound: () => handler !== null };
}

/** Read through a function so an earlier null assertion does not narrow later reads. */
function modeOf(rt: { state: { mode: string } | null }): string | undefined {
  return rt.state?.mode;
}

function texts(els: Element[]): string[] {
  return els.flatMap((e) => (e.type === "text" ? [e.text] : []));
}

test("boot reads the inbox before the first frame and writes the outbox", async () => {
  const h = harness({ inbox: () => Promise.resolve({ kind: "ok", text: INBOX }) });
  h.rt.start();
  await settle();
  assert.equal(h.rt.state?.mode, "held");
  assert.equal(h.draws.length, 1);
  const shown = texts(h.draws[0]!.elements);
  assert.ok(shown.includes("Check West renewals"));
  assert.ok(shown.includes("IN CHAT"));
  assert.equal(h.draws[0]!.led, "#FFB000FF");
  assert.equal(parseOutbox(h.outbox[0]!)?.heldId, "tA");
  assert.ok(h.draws[0]!.elements.every((e) => e.type !== "text" || e.display === "back" || e.text === "IN CHAT"));
  h.rt.stop();
});

test("Back writes the closing document (open false) after stop", async () => {
  const h = harness({ inbox: () => Promise.resolve({ kind: "ok", text: INBOX }) });
  h.rt.start();
  await settle();
  assert.equal(parseOutbox(h.outbox[h.outbox.length - 1]!)?.open, true);
  h.press("back");
  await settle();
  assert.equal(h.rt.stopped, true);
  const last = h.outbox[h.outbox.length - 1]!;
  assert.ok(last.includes('"open":false'), last);
  assert.equal(parseOutbox(last)?.heldId, "tA");
});

test("Back while an outbox write is in flight still writes the closing document last", async () => {
  const gates: Array<() => void> = [];
  let slow = false;
  const h = harness({
    inbox: () => Promise.resolve({ kind: "ok", text: INBOX }),
    write: () => (slow ? new Promise<void>((r) => gates.push(r)) : Promise.resolve()),
  });
  h.rt.start();
  await settle();
  slow = true;
  h.press("start"); // a linked thought: resuming, so an outbox write starts and hangs
  await settle();
  assert.equal(parseOutbox(h.outbox[h.outbox.length - 1]!)?.resume?.thoughtId, "tA");
  h.press("back");
  await settle();
  assert.equal(h.rt.stopped, true);
  assert.equal(h.outbox.length, 2, "the closing document waits behind the write in flight");
  gates.shift()!();
  await settle();
  assert.equal(h.outbox.length, 3);
  const last = h.outbox[h.outbox.length - 1]!;
  assert.ok(last.includes('"open":false'), last);
  gates.shift()?.();
  await settle();
  assert.equal(h.outbox.length, 3, "nothing written after the closing document");
});

test("a slow first read boots without the inbox after 1.5 s", async () => {
  const slow = deferred<ReadResult>();
  const h = harness({ inbox: () => slow.promise });
  h.rt.start();
  await settle();
  assert.equal(h.rt.state, null);
  h.t.advance(1500);
  await settle();
  assert.equal(modeOf(h.rt), "ready");
  assert.equal(h.draws.length, 1);
  slow.resolve({ kind: "ok", text: INBOX });
  await settle();
  assert.equal(modeOf(h.rt), "held", "the late answer is fed as an inbox event");
  h.rt.stop();
});

test("a slow first read gets the boot treatment when it arrives: a restore made while the app was closed is not counted", async () => {
  const before = harness({ inbox: () => Promise.resolve({ kind: "ok", text: INBOX }) });
  before.rt.start();
  await settle();
  before.rt.stop();
  const saved = before.store.get(STORE_KEY)!;

  const reopened = JSON.stringify({ v: 1, seq: 5, thought: null, result: { thoughtId: "tA", requestId: "r1", outcome: "reopened" } });
  const slow = deferred<ReadResult>();
  const h = harness({ inbox: () => slow.promise, saved });
  h.rt.start();
  h.t.advance(1500);
  await settle();
  assert.equal(modeOf(h.rt), "held", "booted from the saved state alone");
  slow.resolve({ kind: "ok", text: reopened });
  await settle();
  assert.equal(modeOf(h.rt), "ready", "cleared silently, no REOPENED");
  assert.equal(h.rt.state?.stats.count, 0, "not counted");
  h.rt.stop();
});

test("a slow first read that answers a Start pressed in this run shows REOPENED and counts", async () => {
  const before = harness({ inbox: () => Promise.resolve({ kind: "ok", text: INBOX }) });
  before.rt.start();
  await settle();
  before.rt.stop();
  const saved = before.store.get(STORE_KEY)!;

  const slow = deferred<ReadResult>();
  const h = harness({ inbox: () => slow.promise, saved });
  h.rt.start();
  h.t.advance(1500);
  await settle();
  assert.equal(modeOf(h.rt), "held");
  h.press("start");
  assert.equal(modeOf(h.rt), "resuming");
  const requestId = h.rt.state?.request?.requestId;
  const reopened = JSON.stringify({ v: 1, seq: 5, thought: null, result: { thoughtId: "tA", requestId, outcome: "reopened" } });
  slow.resolve({ kind: "ok", text: reopened });
  await settle();
  assert.equal(modeOf(h.rt), "reopened");
  assert.equal(h.rt.state?.stats.count, 1);
  h.rt.stop();
});

test("inputs map to core events; only changed elements are drawn", async () => {
  const h = harness();
  h.rt.start();
  await settle();
  assert.equal(h.rt.state?.mode, "ready");
  const first = texts(h.draws[0]!.elements);
  assert.ok(first.includes("FOCUS") && first.includes("Deep work") && first.includes("READY"));
  h.turn(1);
  await settle();
  assert.equal(h.rt.state?.activity, 1);
  assert.deepEqual(texts(h.draws[1]!.elements), ["Email"]);
  h.press("start", "press");
  assert.equal(h.rt.state?.mode, "ready", "press is ignored");
  h.press("start");
  await settle();
  assert.equal(h.rt.state?.mode, "held");
  assert.ok(h.store.get(STORE_KEY)?.includes("Back to: Email"));
  h.press("ok", "short");
  assert.equal(h.rt.state?.mode, "held", "short OK is ignored");
  h.press("ok", "long");
  await settle();
  assert.equal(h.rt.state?.mode, "ready");
  h.rt.stop();
});

test("the minute tick redraws the header and nothing else", async () => {
  const h = harness();
  h.rt.start();
  await settle();
  h.press("start");
  await settle();
  const n = h.draws.length;
  h.t.advance(30_000);
  await settle();
  assert.equal(h.draws.length, n, "no redraw inside the minute");
  h.t.advance(30_100);
  await settle();
  assert.equal(h.draws.length, n + 1);
  assert.deepEqual(texts(h.draws[n]!.elements), ["HELD  1 MIN"]);
  h.rt.stop();
});

test("back quits: persists, clears both displays once, unbinds on a timer and leaves no timer", async () => {
  const h = harness();
  h.rt.start();
  await settle();
  h.turn(1);
  await settle();
  h.press("start");
  await settle();
  h.press("back");
  assert.ok(h.rt.stopped);
  assert.ok(h.bound(), "not unbound inside the handler");
  await settle();
  assert.deepEqual(h.clears.filter((c) => c === null).length, 1, "one clear of everything");
  assert.equal(h.clears[h.clears.length - 1], null);
  assert.ok(h.store.get(STORE_KEY)?.includes('"activity":1'));
  assert.deepEqual(h.t.delays(), [0], "only the unbind timer is left");
  h.t.advance(0);
  assert.equal(h.unbound(), 1);
  assert.equal(h.t.pending.size, 0);
  assert.ok(!h.bound());
  // Nothing runs after stop.
  h.t.advance(60_000);
  assert.equal(h.t.pending.size, 0);
  const clears = h.clears.length;
  h.rt.stop();
  assert.equal(h.clears.length, clears);
});

test("back during boot stops too, and the boot that finishes later does nothing", async () => {
  const slow = deferred<ReadResult>();
  const h = harness({ inbox: () => slow.promise });
  h.rt.start();
  h.press("back");
  assert.ok(h.rt.stopped);
  h.t.advance(0);
  assert.equal(h.unbound(), 1);
  assert.equal(h.t.pending.size, 0, "the boot limit timer is cleared");
  slow.resolve({ kind: "ok", text: INBOX });
  await settle();
  assert.equal(h.rt.state, null);
  assert.equal(h.draws.length, 0);
  assert.equal(h.t.pending.size, 0);
});

test("a boot that fails stops and leaves nothing behind", async () => {
  const h = harness();
  // The clock throws inside boot: the boot promise rejects.
  const rt = createRuntime({
    appVersion: "1.0.0",
    setTimeout: h.t.setTimeout,
    clearTimeout: h.t.clearTimeout,
    listen: () => () => {},
    now: () => h.t.now,
    day: () => { throw new Error("no clock"); },
    random: Math.random,
    readInbox: () => Promise.resolve({ kind: "missing" }),
    writeOutbox: () => Promise.resolve(),
    draw: () => Promise.resolve(),
    clear: () => Promise.resolve(),
    getSettings: () => Promise.reject(new Error("x")),
    storage: { getItem: () => null, setItem: () => {} },
    report: (m) => h.reports.push(m),
  });
  rt.start();
  await settle();
  assert.ok(rt.stopped);
  assert.ok(h.reports.some((m) => m.startsWith("boot failed")));
  h.t.advance(0);
  assert.equal(h.t.pending.size, 0);
});

test("draw queue: one request in flight, newest frame wins, stale ids cleared, failure resent on retry", async () => {
  const sent: Array<{ ids: string[]; d: ReturnType<typeof deferred<void>> }> = [];
  const clears: Array<string[] | null> = [];
  const q = createDrawQueue({
    draw: (els) => {
      const d = deferred<void>();
      sent.push({ ids: els.map((e) => e.id), d });
      return d.promise;
    },
    clear: (ids) => {
      clears.push(ids);
      return Promise.resolve();
    },
    report: () => {},
  });
  const el = (id: string, text: string): Element => ({ id, type: "text", text, font: "small", x: 0, y: 0 });
  q.show([el("a", "1"), el("b", "1")], null);
  q.show([el("a", "2"), el("b", "1")], null);
  q.show([el("a", "3")], "#FFB000FF");
  assert.deepEqual(sent.map((s) => s.ids), [["a", "b"]]);
  sent[0]!.d.resolve();
  await settle();
  assert.deepEqual(sent.map((s) => s.ids), [["a", "b"], ["a"]]);
  sent[1]!.d.resolve();
  await settle();
  assert.deepEqual(clears, [["b"]]);
  q.show([el("a", "3")], null);
  assert.equal(sent.length, 2, "nothing changed, nothing sent");
  q.show([el("a", "4")], null);
  sent[2]!.d.reject(new Error("409"));
  await settle();
  assert.equal(sent.length, 3, "not retried at once");
  q.retry();
  assert.deepEqual(sent[3]!.ids, ["a"]);
  sent[3]!.d.resolve();
  await settle();
  q.close();
  assert.deepEqual(clears, [["b"], null]);
  q.show([el("a", "5")], null);
  assert.equal(sent.length, 4);
});

test("fix 3: the wake timer is never armed more than an hour ahead", async () => {
  // The fake clock is in 1970 and the day in 2026: the only pending wake (midnight, for the stats) is decades away.
  const h = harness();
  h.rt.start();
  await settle();
  h.press("start");
  h.t.advance(1000);
  h.press("start"); // finish: counted, banner
  await settle();
  h.t.advance(10_000); // banner over
  await settle();
  assert.equal(h.rt.state?.mode, "ready");
  assert.equal(h.rt.state?.stats.count, 1);
  const delays = h.t.delays();
  assert.ok(delays.length > 0);
  assert.ok(Math.max(...delays) <= WAKE_MAX_MS, "delays: " + delays.join(","));
  // An early wake is a harmless tick that re-arms.
  h.t.advance(WAKE_MAX_MS);
  await settle();
  assert.equal(h.rt.state?.mode, "ready");
  assert.ok(Math.max(...h.t.delays()) <= WAKE_MAX_MS);
  h.rt.stop();
});

test("fix 6: a throw outside the reducer is reported and the minute wake stays armed", async () => {
  let broken = false;
  const h = harness({
    day: () => {
      if (broken) throw new Error("clock gone");
      return "2026-12-03";
    },
  });
  h.rt.start();
  await settle();
  h.press("start");
  await settle();
  const n = h.draws.length;
  broken = true;
  assert.doesNotThrow(() => h.t.advance(60_100));
  assert.ok(h.reports.some((m) => m.includes("clock gone")), "reported: " + h.reports.join(" | "));
  assert.doesNotThrow(() => h.turn(1));
  broken = false;
  h.t.advance(60_000);
  await settle();
  assert.equal(h.rt.state?.mode, "held");
  assert.ok(h.draws.length > n, "the per-minute redraw continues");
  assert.deepEqual(texts(h.draws[h.draws.length - 1]!.elements), ["HELD  2 MIN"]);
  h.rt.stop();
});

test("G1a item 1: an inbox poll landing after the resume deadline, before the wake, shows retry at once", async () => {
  const h = harness({ inbox: () => Promise.resolve({ kind: "ok", text: INBOX }) });
  h.rt.start();
  await settle();
  assert.equal(modeOf(h.rt), "held");
  h.press("start");
  await settle();
  assert.equal(modeOf(h.rt), "resuming");
  const t0 = h.t.now;
  const drawn = h.draws.length;
  // Polls run every second while resuming; the one at t0 + 6000 lands before the wake at t0 + 6020.
  for (let i = 0; i < 6; i++) {
    h.t.advance(1000);
    await settle();
  }
  assert.equal(h.t.now, t0 + 6000);
  assert.equal(modeOf(h.rt), "retry");
  const shown = h.draws.slice(drawn).flatMap((d) => texts(d.elements));
  assert.ok(shown.includes("Press START to retry"), shown.join(" | "));
  assert.equal(parseOutbox(h.outbox[h.outbox.length - 1]!)?.resume, null);
  h.rt.stop();
});
