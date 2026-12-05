import { test } from "node:test";
import assert from "node:assert/strict";
import { createOutboxWriter, createPoller, INBOX_MAX_CHARS, pollInterval, type ReadResult } from "../src/io/mailbox.ts";
import type { Inbox } from "../shared/protocol.ts";
import { deferred, FakeTimers, settle } from "./io.fakes.ts";

const DOC = JSON.stringify({ v: 1, seq: 1, thought: { id: "tA", capturedAt: 1, cue: "Q3 plan" }, result: null });
const DOC2 = JSON.stringify({ v: 1, seq: 2, thought: null, result: null });

test("interval: 2 s normally, 1 s while resuming or for a minute after a change, 5 s after three failures", () => {
  const base = { resuming: false, now: 100_000, lastChangeAt: null, failures: 0 };
  assert.equal(pollInterval(base), 2000);
  assert.equal(pollInterval({ ...base, resuming: true }), 1000);
  assert.equal(pollInterval({ ...base, lastChangeAt: 100_000 - 59_999 }), 1000);
  assert.equal(pollInterval({ ...base, lastChangeAt: 100_000 - 60_000 }), 2000);
  assert.equal(pollInterval({ ...base, failures: 2 }), 2000);
  assert.equal(pollInterval({ ...base, failures: 3 }), 5000);
  assert.equal(pollInterval({ ...base, failures: 3, resuming: true }), 5000);
});

function setup(reads: Array<ReadResult | Promise<ReadResult>>, resuming = () => false) {
  const t = new FakeTimers();
  const docs: Inbox[] = [];
  let rounds = 0;
  let calls = 0;
  const poller = createPoller({
    setTimeout: t.setTimeout,
    clearTimeout: t.clearTimeout,
    now: () => t.now,
    resuming,
    read: () => {
      calls++;
      const next = reads.shift() ?? { kind: "missing" as const };
      return Promise.resolve(next);
    },
    onDoc: (d) => docs.push(d),
    onRound: () => rounds++,
    report: () => {},
  });
  return { t, docs, poller, rounds: () => rounds, calls: () => calls };
}

test("a valid inbox goes to the core; missing, garbage and errors are no news", async () => {
  const s = setup([{ kind: "missing" }, { kind: "ok", text: "{half" }, { kind: "error" }, { kind: "ok", text: DOC }]);
  assert.equal(await s.poller.read(), null);
  assert.equal(await s.poller.read(), null);
  assert.equal(await s.poller.read(), null);
  const doc = await s.poller.read();
  assert.equal(doc?.seq, 1);
  assert.equal(s.docs.length, 1);
});

test("a change polls fast for a minute, then normal", async () => {
  const s = setup([{ kind: "ok", text: DOC }]);
  await s.poller.read();
  assert.equal(s.poller.interval(), 1000);
  s.t.now += 60_000;
  assert.equal(s.poller.interval(), 2000);
});

test("three failures back off to 5 s until a read succeeds; a missing file is not a failure", async () => {
  const s = setup([{ kind: "error" }, { kind: "error" }, { kind: "missing" }, { kind: "error" }, { kind: "error" }, { kind: "error" }, { kind: "ok", text: DOC2 }]);
  await s.poller.read();
  await s.poller.read();
  await s.poller.read(); // missing: resets
  await s.poller.read();
  await s.poller.read();
  assert.equal(s.poller.interval(), 2000);
  await s.poller.read();
  assert.equal(s.poller.interval(), 5000);
  await s.poller.read();
  assert.notEqual(s.poller.interval(), 5000);
});

test("a thrown read counts as a failure", async () => {
  const t = new FakeTimers();
  const poller = createPoller({
    setTimeout: t.setTimeout, clearTimeout: t.clearTimeout, now: () => t.now, resuming: () => false,
    read: () => Promise.reject(new Error("net")), onDoc: () => {}, onRound: () => {}, report: () => {},
  });
  for (let i = 0; i < 3; i++) assert.equal(await poller.read(), null);
  assert.equal(poller.interval(), 5000);
});

test("rounds run on the timer and skip while a read is pending", async () => {
  const slow = deferred<ReadResult>();
  const s = setup([slow.promise]);
  s.poller.start();
  assert.deepEqual(s.t.delays(), [2000]);
  s.t.advance(2000);
  assert.equal(s.calls(), 1);
  assert.equal(s.rounds(), 1);
  s.t.advance(2000); // read still pending: skipped
  assert.equal(s.calls(), 1);
  assert.equal(s.rounds(), 2);
  slow.resolve({ kind: "missing" });
  await settle();
  s.t.advance(2000);
  assert.equal(s.calls(), 2);
  s.poller.stop();
  assert.equal(s.t.pending.size, 0);
});

test("retime picks up resuming at once", () => {
  let resuming = false;
  const s = setup([], () => resuming);
  s.poller.start();
  assert.deepEqual(s.t.delays(), [2000]);
  resuming = true;
  s.poller.retime();
  assert.deepEqual(s.t.delays(), [1000]);
  s.poller.stop();
  assert.equal(s.t.pending.size, 0);
});

test("outbox: latest wins while a write is in flight", async () => {
  const writes: Array<{ text: string; d: ReturnType<typeof deferred<void>> }> = [];
  const w = createOutboxWriter((text) => {
    const d = deferred<void>();
    writes.push({ text, d });
    return d.promise;
  }, () => {});
  w.put("a");
  w.put("b");
  w.put("c");
  assert.deepEqual(writes.map((x) => x.text), ["a"]);
  writes[0]!.d.resolve();
  await settle();
  assert.deepEqual(writes.map((x) => x.text), ["a", "c"]);
  writes[1]!.d.resolve();
  await settle();
  assert.equal(writes.length, 2);
});

test("outbox: a failed write waits for the poll round, and a newer document replaces it", async () => {
  const writes: Array<{ text: string; d: ReturnType<typeof deferred<void>> }> = [];
  const reports: string[] = [];
  const w = createOutboxWriter((text) => {
    const d = deferred<void>();
    writes.push({ text, d });
    return d.promise;
  }, (m) => reports.push(m));
  w.put("a");
  writes[0]!.d.reject(new Error("508"));
  await settle();
  assert.equal(writes.length, 1, "not retried immediately");
  assert.equal(reports.length, 1);
  w.retry();
  assert.deepEqual(writes.map((x) => x.text), ["a", "a"]);
  writes[1]!.d.reject(new Error("508"));
  await settle();
  w.put("b");
  assert.deepEqual(writes.map((x) => x.text), ["a", "a", "b"]);
  writes[2]!.d.resolve();
  await settle();
  w.retry();
  assert.equal(writes.length, 3, "nothing left to retry");
  w.stop();
  w.put("c");
  assert.equal(writes.length, 3);
});

test("fix 6: a throw in onDoc or onRound is reported and polling continues", async () => {
  const t = new FakeTimers();
  const reports: string[] = [];
  let rounds = 0;
  const poller = createPoller({
    setTimeout: t.setTimeout, clearTimeout: t.clearTimeout, now: () => t.now, resuming: () => false,
    read: () => Promise.resolve({ kind: "ok", text: DOC }),
    onDoc: () => {
      throw new Error("core broke");
    },
    onRound: () => {
      rounds++;
      throw new Error("retry broke");
    },
    report: (m) => reports.push(m),
  });
  // The read's promise resolves instead of rejecting.
  assert.equal(await poller.read(), null);
  assert.ok(reports.some((m) => m.includes("core broke")));
  poller.start();
  assert.doesNotThrow(() => t.advance(2000));
  await settle();
  assert.ok(reports.some((m) => m.includes("retry broke")));
  assert.deepEqual(t.delays().length, 1, "the next round is armed");
  const before = rounds;
  t.advance(2000);
  assert.ok(rounds > before);
  poller.stop();
});

test("G1a item 2: inbox text over INBOX_MAX_CHARS is no news and is not kept", async () => {
  assert.equal(INBOX_MAX_CHARS, 1024);
  const pad = (n: number) => {
    const base = JSON.stringify({ v: 1, seq: 7, thought: null, result: null });
    return base.slice(0, -1) + ', "x": "' + "a".repeat(n - base.length - 9) + '"}';
  };
  const atLimit = pad(INBOX_MAX_CHARS);
  const over = pad(INBOX_MAX_CHARS + 1);
  assert.equal(atLimit.length, INBOX_MAX_CHARS);
  assert.equal(over.length, INBOX_MAX_CHARS + 1);
  const s = setup([{ kind: "ok", text: over }, { kind: "ok", text: atLimit }]);
  assert.equal(await s.poller.read(), null);
  assert.equal(s.docs.length, 0);
  assert.equal(s.poller.interval(), 2000, "not kept: no change recorded, no fast polling");
  const doc = await s.poller.read();
  assert.equal(doc?.seq, 7);
  assert.equal(s.docs.length, 1);
  assert.equal(s.poller.interval(), 1000, "a valid document at the limit is a change");
});

test("G1a item 3: entering back-off is reported once, and recovery once", async () => {
  const reports: string[] = [];
  const reads: ReadResult[] = [
    { kind: "error" }, { kind: "error" }, { kind: "error" }, { kind: "error" }, { kind: "error" },
    { kind: "ok", text: DOC }, { kind: "ok", text: DOC }, { kind: "error" },
  ];
  const t = new FakeTimers();
  const poller = createPoller({
    setTimeout: t.setTimeout, clearTimeout: t.clearTimeout, now: () => t.now, resuming: () => false,
    read: () => Promise.resolve(reads.shift() ?? { kind: "missing" }),
    onDoc: () => {}, onRound: () => {}, report: (m) => reports.push(m),
  });
  await poller.read();
  await poller.read();
  assert.deepEqual(reports, []);
  await poller.read();
  assert.equal(poller.interval(), 5000);
  assert.equal(reports.length, 1);
  assert.match(reports[0]!, /inbox unreadable/);
  await poller.read();
  await poller.read();
  assert.equal(reports.length, 1, "not on every failed poll");
  await poller.read();
  assert.equal(reports.length, 2);
  assert.match(reports[1]!, /inbox readable again/);
  await poller.read();
  await poller.read();
  assert.equal(reports.length, 2, "one failure below the threshold is silent");
});
