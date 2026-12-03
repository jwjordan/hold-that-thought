/** Stalled and refusing bars, the pending capture, notices, closed-app requests, orphan thoughts and the loop's alarm mode. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInbox, serializeInbox, serializeOutbox, type Outbox } from "../../bar/shared/protocol.ts";
import { BADGE_GREY, badgeOf } from "../src/background/badge.ts";
import { BarClient } from "../src/background/barClient.ts";
import type { FetchLike } from "../src/background/deps.ts";
import { PARK_AFTER_MS, WAITING_INTERVAL_MS } from "../src/background/loop.ts";
import { plan } from "../src/background/sync.ts";
import { DENIED_TEXT, describe, testText } from "../src/popup/view.ts";
import { defaultState, type CompanionState } from "../src/shared/types.ts";
import { captureAndSync, FakeBar, INBOX_PATH, makeWorld, openPage, OUTBOX_PATH, type World } from "./fakes.ts";

const cfg = { address: "http://10.0.4.20", password: "pw" };
const sleep = (ms: number) => new Promise<"hung">((r) => setTimeout(() => r("hung"), ms));
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r));
};

// --- 1. a stalled body ---

test("bar client: an answer whose body never arrives times out like no answer, for every call", async () => {
  // Headers arrive, then the body stalls; this fake does not even honour the abort signal.
  const stall: FetchLike = async () => ({ ok: true, status: 200, text: () => new Promise<string>(() => {}) });
  const c = new BarClient(stall, 30);
  assert.deepEqual(await Promise.race([c.readOutbox(cfg), sleep(1000)]), { kind: "unreachable" });
  assert.deepEqual(await Promise.race([c.readInbox(cfg), sleep(1000)]), { kind: "unreachable" });
  assert.deepEqual(await Promise.race([c.writeInbox(cfg, "{}"), sleep(1000)]), { ok: false, reason: "unreachable" });
  assert.equal(await Promise.race([c.ping(cfg), sleep(1000)]), false);
});

test("a bar that stalls mid-answer does not hang the companion: the round ends and the next one runs", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "stalled";
  w.bar.stallBody = true;
  await w.bg.handle({ type: "capture" });
  assert.equal(await Promise.race([w.bg.engine.round().then(() => "done"), sleep(2000)]), "done");
  assert.equal(w.storage.state().link.status, "waiting");
  w.bar.stallBody = false;
  w.actor.publish();
  await w.bg.engine.round();
  assert.equal(w.bar.inboxWrites.length, 1);
});

// --- 2. error statuses ---

test("bar client: 400 and 404 are missing, 401 and 403 denied, other errors are errors", async () => {
  const bar = new FakeBar();
  const c = new BarClient(bar.fetch, 100);
  const expected: [number, string][] = [[400, "missing"], [404, "missing"], [401, "denied"], [403, "denied"], [500, "error"], [503, "error"]];
  for (const [status, kind] of expected) {
    bar.answerStatus = status;
    assert.deepEqual(await c.readOutbox(cfg), { kind }, String(status));
    assert.deepEqual(await c.readInbox(cfg), { kind }, String(status));
  }
  for (const status of [401, 403]) {
    bar.answerStatus = status;
    bar.requests = [];
    assert.deepEqual(await c.writeInbox(cfg, "{}"), { ok: false, reason: "denied" });
    assert.equal(bar.requests.length, 1, "a refused password is not retried with mkdir");
  }
});

for (const status of [401, 403]) {
  test(`a refused password (${status}) is denied: no writes, slow rounds, grey badge, its own popup line`, async () => {
    const w = makeWorld();
    openPage(w);
    w.browser.selection = "locked out";
    w.bar.answerStatus = status;
    await w.bg.handle({ type: "capture" });
    await settle();
    for (let i = 0; i < 3; i++) await w.bg.engine.round();
    const s = w.storage.state();
    assert.equal(s.link.status, "denied");
    assert.equal(w.bar.requests.filter((r) => r.method === "POST").length, 0, "no write attempted while denied");
    assert.deepEqual(badgeOf(s), { text: "1", color: BADGE_GREY, title: "Holding: waiting for the bar" });
    const v = describe(s, "", w.clock.t);
    assert.equal(v.kind === "held" ? v.link : "?", "The bar refused the password. Check Bar connection.");
    assert.deepEqual(w.scheduler.timeouts.map((t) => t.ms), [WAITING_INTERVAL_MS], "rounds at the slow interval");

    const r = await w.bg.handle({ type: "testBar" });
    assert.equal(r.state.link.status, "denied");
    assert.equal(testText(r.state.link.status), DENIED_TEXT);

    w.bar.answerStatus = null;
    w.actor.publish();
    await w.bg.engine.round();
    assert.equal(w.storage.state().link.status, "ok");
    assert.equal(w.bar.inboxWrites.length, 1);
  });
}

test("any other error status counts as waiting", async () => {
  const w = makeWorld();
  openPage(w);
  w.bar.answerStatus = 500;
  await w.bg.handle({ type: "capture" });
  await settle();
  await w.bg.engine.round();
  assert.equal(w.storage.state().link.status, "waiting");
  assert.equal(w.bar.requests.filter((r) => r.method === "POST").length, 0);
  const r = await w.bg.handle({ type: "testBar" });
  assert.equal(r.state.link.status, "waiting");
});

test("plan: denied writes and restores nothing", () => {
  const s: CompanionState = { ...defaultState(1), thought: null, inboxDirty: true };
  const p = plan(s, { kind: "denied" }, 1);
  assert.equal(p.link, "denied");
  assert.equal(p.write, false);
  assert.equal(p.readBack, false);
});

// --- 3. and 4. the pending capture and notices ---

async function heldWithPending(w: World): Promise<{ a: string; b: string }> {
  openPage(w);
  w.browser.selection = "first";
  const a = await captureAndSync(w);
  openPage(w, "https://example.com/second", "Second");
  w.browser.selection = "second";
  const r = await w.bg.handle({ type: "capture" });
  return { a, b: r.state.pending!.thoughtId };
}

const ends: [string, (w: World) => Promise<void>][] = [
  ["a reopen from the bar", async (w) => {
    w.actor.pressStart();
    await w.bg.engine.round();
  }],
  ["a reopen from the popup", async (w) => {
    await w.bg.handle({ type: "reopen" });
  }],
  ["a dismissal on the bar", async (w) => {
    w.actor.dismiss();
    await w.bg.engine.round();
  }],
];

for (const [name, end] of ends) {
  test(`${name} ends the held thought: the pending capture becomes the held one in one update`, async () => {
    const w = makeWorld();
    const { b } = await heldWithPending(w);
    const seq = w.storage.state().inboxSeq;
    await end(w);
    const s = w.storage.state();
    assert.equal(s.thought?.thoughtId, b);
    assert.equal(s.pending, null);
    assert.equal(s.inboxSeq, seq + 1, "one seq bump");
    assert.equal(s.notice, null);
    assert.equal(badgeOf(s).text, "1");
    await w.bg.engine.round();
    w.actor.step();
    assert.equal(parseInbox(w.bar.files.get(INBOX_PATH)!)!.thought?.id, b, "sent to the bar");
    assert.equal(w.actor.held, b);
  });
}

test("Forget still clears the held thought and the pending capture", async () => {
  const w = makeWorld();
  await heldWithPending(w);
  const r = await w.bg.handle({ type: "forget" });
  assert.equal(r.state.thought, null);
  assert.equal(r.state.pending, null);
});

async function refuse(w: World): Promise<void> {
  const active = w.browser.activeTabId;
  w.browser.activeTabId = null;
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.ok, false);
  assert.notEqual(w.storage.state().notice, null);
  w.browser.activeTabId = active;
}

const clears: [string, (w: World) => Promise<void>][] = [
  ["a reopen from the bar", async (w) => {
    w.actor.pressStart();
    await w.bg.engine.round();
  }],
  ["a failed reopen from the bar", async (w) => {
    w.browser.failOn.add("tabs.update");
    w.actor.pressStart();
    await w.bg.engine.round();
  }],
  ["a reopen from the popup", async (w) => void (await w.bg.handle({ type: "reopen" }))],
  ["a dismissal on the bar", async (w) => {
    w.actor.dismiss();
    await w.bg.engine.round();
  }],
  ["Forget", async (w) => void (await w.bg.handle({ type: "forget" }))],
];

for (const [name, act] of clears) {
  test(`a refusal notice is cleared by ${name}`, async () => {
    const w = makeWorld();
    openPage(w);
    w.browser.selection = "held";
    await captureAndSync(w);
    await refuse(w);
    await act(w);
    assert.equal(w.storage.state().notice, null);
    assert.notEqual(badgeOf(w.storage.state()).text, "!");
  });
}

for (const action of ["keep", "replace"] as const) {
  test(`a refusal notice is cleared by ${action}`, async () => {
    const w = makeWorld();
    await heldWithPending(w);
    await refuse(w);
    await w.bg.handle({ type: action });
    assert.equal(w.storage.state().notice, null);
  });
}

test("a refusal notice is cleared by a successful capture", async () => {
  const w = makeWorld();
  await refuse(w);
  openPage(w);
  await w.bg.handle({ type: "capture" });
  assert.equal(w.storage.state().notice, null);
});

// --- 8. a resume request in a closed app's outbox ---

const outbox = (over: Partial<Outbox>): string =>
  serializeOutbox({ v: 1, seq: 50, app: "1", open: true, seenSeq: 0, heldId: null, dismissedId: null, resume: null, ...over });

test("plan and rounds ignore a resume request when the outbox says the app is closed", async () => {
  const w = makeWorld();
  openPage(w);
  const id = await captureAndSync(w);
  const s = w.storage.state();
  const resume = { thoughtId: id, requestId: "rq1", at: w.clock.t };
  const o = { v: 1 as const, seq: 50, app: "1", open: false, seenSeq: s.inboxSeq, heldId: id, dismissedId: null, resume };
  assert.equal(plan(s, { kind: "ok", outbox: o }, w.clock.t).restore, null);
  assert.deepEqual(plan(s, { kind: "ok", outbox: { ...o, open: true } }, w.clock.t).restore, resume);

  w.bar.files.set(OUTBOX_PATH, outbox({ open: false, seenSeq: s.inboxSeq, heldId: id, resume }));
  await w.bg.engine.round();
  await w.bg.engine.round();
  assert.equal(w.browser.activateCalls.length + w.browser.created.length, 0, "no tab action");
  assert.equal(w.storage.state().thought?.thoughtId, id);
  assert.equal(w.storage.state().link.status, "app-closed");
});

// --- 9. an orphan thought on the bar ---

function orphanWorld(): World {
  const w = makeWorld();
  w.bar.files.set(
    INBOX_PATH,
    serializeInbox({ v: 1, seq: 7, thought: { id: "lost1", capturedAt: w.clock.t, cue: "lost" }, result: null }),
  );
  w.actor.step(); // the bar adopts it
  return w;
}

const inboxReads = (w: World) =>
  w.bar.requests.filter((r) => r.method === "GET" && new URL(r.url).searchParams.get("path") === INBOX_PATH).length;

test("worker start with nothing held: an orphan thought in inbox.json is cleared by the normal loop", async () => {
  const w = orphanWorld();
  assert.equal(w.actor.held, "lost1");
  const seq = (await w.bg.store.read()).inboxSeq;
  await w.bg.start();
  await settle();
  assert.equal(inboxReads(w), 1);
  assert.equal(w.storage.state().inboxSeq, seq + 1);
  for (let i = 0; i < 3; i++) {
    await w.bg.engine.round();
    w.actor.step();
  }
  assert.equal(parseInbox(w.bar.files.get(INBOX_PATH)!)!.thought, null);
  assert.equal(w.actor.held, null, "the bar dropped the orphan");
  assert.equal(w.storage.state().inboxDirty, false);
  await w.bg.start();
  assert.equal(inboxReads(w), 1, "once per worker start");
});

test("popup open checks once; later state refreshes do not read the bar", async () => {
  const w = orphanWorld();
  await w.bg.handle({ type: "getState" });
  assert.equal(inboxReads(w), 0);
  const r = await w.bg.handle({ type: "getState", opening: true });
  assert.equal(inboxReads(w), 1);
  assert.equal(r.state.inboxDirty, true);
});

test("no orphan check while something is held or dirty, and none repeated for an unreachable or refusing bar", async () => {
  const w = orphanWorld();
  openPage(w);
  await w.bg.handle({ type: "capture" });
  const before = inboxReads(w);
  await w.bg.handle({ type: "getState", opening: true });
  assert.equal(inboxReads(w), before, "a thought is held");

  const v = orphanWorld();
  v.bar.online = false;
  await v.bg.start();
  await settle();
  assert.equal(v.bar.requests.length, 1, "one attempt");
  assert.equal(v.storage.state()?.inboxDirty ?? false, false);
  v.bar.answerStatus = 401;
  v.bar.online = true;
  await v.bg.start();
  await settle();
  assert.equal(v.bar.requests.length, 1, "not retried by the same worker");

  const u = orphanWorld();
  const seq = u.storage.state()?.inboxSeq;
  u.bar.files.set(INBOX_PATH, serializeInbox({ v: 1, seq: 8, thought: null, result: null }));
  await u.bg.start();
  await settle();
  assert.equal(u.storage.state()?.inboxSeq, seq, "an empty inbox needs nothing");
});

// --- 10. the loop when no bar answers ---

/** Runs the loop's timers, advancing the clock by each delay, until it has nothing scheduled or `limit` is reached. */
async function runLoop(w: World, limitMs: number): Promise<void> {
  const end = w.clock.t + limitMs;
  await settle();
  while (w.scheduler.timeouts.length > 0 && w.clock.t < end) {
    w.clock.t += Math.min(...w.scheduler.timeouts.map((t) => t.ms));
    w.scheduler.runPending();
    await settle();
  }
}

const parked = (w: World) =>
  !w.bg.loop.running && w.scheduler.timeouts.length === 0 && w.scheduler.intervals.size === 0 && w.loopRunning.at(-1) === true;

for (const [name, prepare] of [
  ["a thought is held", async (w: World) => {
    openPage(w);
    await w.bg.handle({ type: "capture" });
  }],
  ["nothing is held and the snapshot is dirty", async (w: World) => {
    openPage(w);
    await w.bg.handle({ type: "capture" });
    await w.bg.handle({ type: "forget" });
  }],
] as const) {
  test(`no bar for more than 2 minutes (${name}): no keep-alive or timer, the alarm drives rounds; an answer or an action resumes`, async () => {
    const w = makeWorld();
    w.bar.online = false;
    await prepare(w);
    await runLoop(w, PARK_AFTER_MS - 10_000);
    assert.equal(w.bg.loop.running, true, "still on the timer before 2 minutes");
    assert.equal(w.scheduler.intervals.size, 1, "keep-alive runs");
    await runLoop(w, 60_000);
    assert.equal(parked(w), true, "parked: the alarm stays, nothing else");
    assert.ok(w.clock.t - (w.storage.state().link.since ?? 0) > PARK_AFTER_MS);

    // The alarm fires: one round, parked again.
    const requests = w.bar.requests.length;
    w.clock.t += 30_000;
    w.bg.loop.kick();
    await runLoop(w, 10_000);
    assert.ok(w.bar.requests.length > requests, "the alarm's round asked the bar");
    assert.equal(parked(w), true);

    // The user acts: back on the timer while the bar is still away.
    await w.bg.handle({ type: "keep" });
    await settle();
    assert.equal(w.bg.loop.running, true);
    assert.deepEqual(w.scheduler.timeouts.map((t) => t.ms), [WAITING_INTERVAL_MS]);
    assert.equal(w.scheduler.intervals.size, 1);
    await runLoop(w, PARK_AFTER_MS + 30_000);
    assert.equal(parked(w), true, "parked again 2 minutes after the action");

    // The bar answers on the next alarm: the normal loop returns.
    w.bar.online = true;
    w.actor.publish();
    w.clock.t += 30_000;
    w.bg.loop.kick();
    await settle();
    assert.notEqual(w.storage.state().link.status, "waiting");
    const s = w.storage.state();
    if (s.thought !== null || s.inboxDirty) {
      assert.equal(w.bg.loop.running, true);
      assert.equal(w.scheduler.intervals.size, 1);
    }
  });
}
