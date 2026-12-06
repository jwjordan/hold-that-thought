/** Stalled and refusing bars, the pending capture, notices, closed-app requests and the loop's alarm mode. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInbox, serializeInbox, serializeOutbox, type Outbox } from "../../bar/shared/protocol.ts";
import { BADGE_GREY, badgeOf } from "../src/background/badge.ts";
import { BarClient } from "../src/background/barClient.ts";
import type { FetchLike } from "../src/background/deps.ts";
import { PARK_AFTER_MS, ROUND_INTERVAL_MS, WAITING_INTERVAL_MS } from "../src/background/loop.ts";
import { inboxOf, plan, RESYNC_AFTER_MS, REVOKED } from "../src/background/sync.ts";
import { DENIED_TEXT, describe, testText } from "../src/popup/view.ts";
import { defaultState, type CompanionState } from "../src/shared/types.ts";
import { Background } from "../src/background/background.ts";
import {
  captureAndSync,
  FakeBar,
  FakeScheduler,
  FakeStorage,
  INBOX_PATH,
  makeWorld,
  openPage,
  OUTBOX_PATH,
  type World,
} from "./fakes.ts";

const cfg = { address: "http://10.0.4.20", password: "pw" };
const sleep = (ms: number) => new Promise<"hung">((r) => setTimeout(() => r("hung"), ms));
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r));
};

// --- 1. a stalled body ---

test("bar client: an answer whose body never arrives times out like no answer, for every call", async () => {
  // Headers arrive, then the body stalls; this fake does not even honour the abort signal.
  const stall: FetchLike = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: () => new Promise<string>(() => {}),
  });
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
    assert.deepEqual(badgeOf(s), { text: "1", color: BADGE_GREY, title: "Holding: the bar refused the password" });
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

test("a reopen from the bar that ends in retry keeps the notice: nothing ended", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "held";
  const id = await captureAndSync(w);
  await refuse(w);
  const notice = w.storage.state().notice;
  w.browser.failOn.add("tabs.update");
  w.actor.pressStart();
  await w.bg.engine.round();
  const s = w.storage.state();
  assert.equal(s.lastResult?.outcome, "retry");
  assert.equal(s.thought?.thoughtId, id);
  assert.equal(s.notice, notice);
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

// --- 9. a companion that holds nothing never reads or writes the bar ---

test("the popup's first getState answers without any request to the bar when nothing is held", async () => {
  const w = makeWorld();
  w.bar.files.set(
    INBOX_PATH,
    serializeInbox({ v: 1, seq: 7, thought: { id: "other1", capturedAt: w.clock.t, cue: "elsewhere" }, result: null }),
  );
  await w.bg.start();
  const r = await w.bg.handle({ type: "getState", opening: true });
  await settle();
  assert.equal(r.ok, true);
  assert.equal(w.bar.requests.length, 0);
  assert.equal(w.storage.state()?.inboxDirty ?? false, false);
});

test("an idle second companion on the same bar leaves the first one's thought in place", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "the first one's";
  const id = await captureAndSync(w);
  w.actor.step();
  assert.equal(w.actor.held, id);
  const inbox = w.bar.files.get(INBOX_PATH);

  // Another Chrome profile: its own storage and worker, the same bar.
  const other = new Background({ ...w.deps, storage: new FakeStorage(), scheduler: new FakeScheduler() });
  await other.start();
  await other.handle({ type: "getState", opening: true });
  await other.engine.round();
  await settle();
  w.actor.step();
  assert.equal(w.bar.files.get(INBOX_PATH), inbox, "inbox.json untouched");
  assert.equal(w.actor.held, id);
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

test("opening the popup wakes a parked loop: a round at once, two more minutes on the timer, the reply not held up", async () => {
  const w = makeWorld();
  w.bar.online = false;
  openPage(w);
  await w.bg.handle({ type: "capture" });
  await runLoop(w, PARK_AFTER_MS + 60_000);
  assert.equal(parked(w), true);

  // The bar hangs: a round now lasts the 50 ms request timeout, and the popup's reply must not wait for it.
  w.bar.online = true;
  w.bar.delayMs = 10_000;
  const requests = w.bar.requests.length;
  const reply = await Promise.race([w.bg.handle({ type: "getState", opening: true }), sleep(30)]);
  assert.notEqual(reply, "hung", "the popup's reply did not wait for the round");
  assert.equal(w.bg.loop.running, true);
  assert.ok(w.bar.requests.length > requests, "a round started at once");
  await sleep(120);
  await settle();
  w.bar.delayMs = 0;
  w.bar.online = false;
  assert.deepEqual(w.scheduler.timeouts.map((t) => t.ms), [WAITING_INTERVAL_MS], "back on the timer");
  await runLoop(w, PARK_AFTER_MS - 10_000);
  assert.equal(w.bg.loop.running, true, "two more minutes from the popup's opening");
  await runLoop(w, 30_000);
  assert.equal(parked(w), true);

  // A plain refresh is not an action.
  const before = w.bar.requests.length;
  await w.bg.handle({ type: "getState" });
  await settle();
  assert.equal(parked(w), true);
  assert.equal(w.bar.requests.length, before);
});

// --- 11. hardening ---

test("bar client: every request is sent with redirect error", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "redirects";
  await captureAndSync(w);
  w.bar.dirs.clear(); // the write then goes through mkdir too
  await w.bg.handle({ type: "forget" });
  await w.bg.engine.round();
  await w.bg.handle({ type: "testBar" });
  await w.bg.bar.ping(w.storage.state().bar); // asked only when the outbox read gets no answer
  const kinds = new Set(w.bar.requests.map((r) => new URL(r.url).pathname));
  for (const p of ["/api/storage/read", "/api/storage/write", "/api/storage/mkdir", "/api/version"]) assert.ok(kinds.has(p), p);
  for (const r of w.bar.requests) assert.equal(r.redirect, "error", r.url);
});

test("bar client: an answer announced as larger than 65,536 bytes is an error and its body is never read", async () => {
  const bar = new FakeBar();
  bar.files.set(OUTBOX_PATH, serializeOutbox({
    v: 1, seq: 1, app: "0.1.0", open: true, seenSeq: 0, heldId: null, dismissedId: null, resume: null,
  }));
  bar.files.set(INBOX_PATH, serializeInbox({ v: 1, seq: 1, thought: null, result: null }));
  const c = new BarClient(bar.fetch, 100);
  bar.contentLength = 65_537;
  assert.deepEqual(await c.readOutbox(cfg), { kind: "error" });
  assert.deepEqual(await c.readInbox(cfg), { kind: "error" });
  assert.equal(await c.ping(cfg), false);
  assert.equal(bar.bodiesRead, 0);
  bar.contentLength = 65_536;
  assert.equal((await c.readOutbox(cfg)).kind, "ok");
  bar.contentLength = null;
  assert.equal((await c.readInbox(cfg)).kind, "ok");
});

test("setBar refuses an address the extension holds no host permission for; the default address needs none", async () => {
  const w = makeWorld();
  const refused = await w.bg.handle({ type: "setBar", address: "192.168.1.20", password: "pw" });
  assert.equal(refused.ok, false);
  assert.equal(refused.ok ? "" : refused.error, "Not saved: Chrome has no permission to reach 192.168.1.20.");
  assert.deepEqual(refused.state.bar, { address: "http://10.0.4.20", password: "" });

  w.origins.add("http://192.168.1.20/*");
  const saved = await w.bg.handle({ type: "setBar", address: "192.168.1.20:8080", password: "pw" });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.state.bar, { address: "http://192.168.1.20:8080", password: "pw" });

  w.origins.clear();
  const back = await w.bg.handle({ type: "setBar", address: "10.0.4.20", password: "" });
  assert.equal(back.ok, true);
  assert.equal(back.state.bar.address, "http://10.0.4.20");
});

test("Test connection after the user revoked the host permission says so and sends nothing", async () => {
  const w = makeWorld();
  w.origins.add("http://192.168.1.20/*");
  const saved = await w.bg.handle({ type: "setBar", address: "192.168.1.20", password: "pw" });
  assert.equal(saved.ok, true);
  w.origins.clear(); // revoked in Chrome
  const before = w.bar.requests.length;
  const r = await w.bg.handle({ type: "testBar" });
  assert.equal(r.ok, false);
  assert.equal(r.ok ? "" : r.error, "Chrome no longer allows this address. Save it again to grant access.");
  assert.equal(w.bar.requests.length, before);
});

/** A fetch whose answers carry a body stream of `chunks` chunks of `size` bytes and no Content-Length. */
function streamingFetch(chunks: number, size: number, headers: Record<string, string> = {}) {
  const log = { calls: [] as string[], pulled: 0, cancelled: false };
  const fetchFn: FetchLike = async (url, init) => {
    log.calls.push(init.method + " " + new URL(url).pathname);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent === chunks) return c.close();
        sent++;
        log.pulled++;
        c.enqueue(new Uint8Array(size).fill(0x61));
      },
      cancel() {
        log.cancelled = true;
      },
    });
    return {
      ok: true,
      status: 200,
      headers: { get: (n) => headers[n.toLowerCase()] ?? null },
      body,
      text: () => Promise.reject(new Error("text() must not be used when a stream is present")),
    };
  };
  return { fetchFn, log };
}

test("bar client: a chunked answer over 65,536 bytes is an error, cut off at the limit", async () => {
  const { fetchFn, log } = streamingFetch(10, 16_384);
  assert.deepEqual(await new BarClient(fetchFn, 1000).readInbox(cfg), { kind: "error" });
  assert.equal(log.cancelled, true);
  assert.equal(log.pulled < 10, true, "the rest of the body is not read");
});

test("bar client: an answer of exactly 65,536 bytes is read and decoded", async () => {
  const { fetchFn } = streamingFetch(4, 16_384);
  const r = await new BarClient(fetchFn, 1000).readInbox(cfg);
  assert.equal(r.kind, "ok");
  assert.equal(r.kind === "ok" ? r.text : "", "a".repeat(65_536));
});

test("bar client: a non-numeric Content-Length does not let an oversized answer through", async () => {
  const fetchFn: FetchLike = async () => ({
    ok: true,
    status: 200,
    headers: { get: (n) => (n.toLowerCase() === "content-length" ? "lots" : null) },
    text: async () => "x".repeat(65_537),
  });
  assert.deepEqual(await new BarClient(fetchFn, 1000).readInbox(cfg), { kind: "error" });
  const chunked = streamingFetch(5, 16_384, { "content-length": "lots" });
  assert.deepEqual(await new BarClient(chunked.fetchFn, 1000).readInbox(cfg), { kind: "error" });
});

test("bar client: an oversized answer to a write is an error, with no mkdir and no second write", async () => {
  const { fetchFn, log } = streamingFetch(5, 16_384);
  assert.deepEqual(await new BarClient(fetchFn, 1000).writeInbox(cfg, "{}"), { ok: false, reason: "error" });
  assert.deepEqual(log.calls, ["POST /api/storage/write"]);
});

// --- G2: follow-up fixes ---

test("G2 item 2: a repair write that fails on its response but reached the bar does not leave the link waiting", async () => {
  const w = makeWorld();
  openPage(w);
  await captureAndSync(w);
  w.actor.step();
  // The app restarted and lost its files and memory: the outbox no longer echoes our seq; the snapshot is clean.
  w.bar.files.delete(INBOX_PATH);
  w.actor.reset();
  w.actor.publish();
  let failResponse = true;
  let failed = 0;
  const orig = w.bar.fetch;
  w.deps.fetch = async (url, init) => {
    const r = await orig(url, init);
    if (failResponse && url.includes("/api/storage/write")) {
      failed++;
      return { ok: false, status: 500, headers: { get: () => null }, text: async () => '{"error":"x"}' };
    }
    return r;
  };
  w.restartWorker();
  await w.bg.engine.round();
  w.clock.t += RESYNC_AFTER_MS + 1000;
  await w.bg.engine.round(); // read back: missing, so a forced write; the bar stores it but the answer is an error
  failResponse = false;
  assert.ok(failed > 0, "the repair write was made");
  assert.equal(w.storage.state().inboxDirty, false);
  assert.equal(w.storage.state().link.status, "waiting");
  w.actor.step(); // the bar applied it and echoes our seq
  assert.equal(w.actor.seenSeq, w.storage.state().inboxSeq);
  await w.bg.engine.round();
  assert.equal(w.storage.state().link.status, "ok");
  w.scheduler.timeouts = []; // timers armed by earlier workers' loops
  w.bg.loop.kick();
  await settle();
  assert.equal(w.storage.state().link.status, "ok");
  assert.deepEqual(w.scheduler.timeouts.map((t) => t.ms), [ROUND_INTERVAL_MS], "the normal interval");
});

test("G2 item 2: the round whose write succeeds after a failure records its real link status in that round", async () => {
  const w = makeWorld();
  openPage(w);
  w.actor.publish();
  let reject = true;
  const orig = w.bar.fetch;
  w.deps.fetch = async (url, init) =>
    reject && url.includes("/api/storage/write")
      ? { ok: false, status: 500, headers: { get: () => null }, text: async () => '{"error":"x"}' }
      : orig(url, init);
  w.restartWorker();
  await w.bg.handle({ type: "capture" });
  await w.bg.engine.round();
  assert.equal(w.storage.state().link.status, "waiting");
  reject = false;
  await w.bg.engine.round();
  assert.equal(w.storage.state().inboxDirty, false);
  assert.equal(w.storage.state().link.status, "ok", "ok in the round whose write succeeded");
});

test("G2 item 3: an inbox.json padded past INBOX_MAX_CHARS is read back as invalid and rewritten", async () => {
  const w = makeWorld();
  openPage(w);
  await captureAndSync(w);
  w.actor.step();
  const expected = serializeInbox(inboxOf(w.storage.state()));
  const padded = expected.slice(0, -1) + " ".repeat(1100) + "}";
  w.bar.files.set(INBOX_PATH, padded); // the bar ignores it, so its outbox never echoes our seq
  w.actor.reset();
  w.actor.publish();
  const writes = w.bar.inboxWrites.length;
  await w.bg.engine.round();
  w.clock.t += RESYNC_AFTER_MS + 1000;
  await w.bg.engine.round();
  assert.ok(w.logs.includes("inbox read back: wrong, rewriting"));
  assert.equal(w.bar.inboxWrites.length, writes + 1);
  assert.equal(w.bar.files.get(INBOX_PATH), expected);
});

async function revokedWorld(holdFirst = false) {
  const w = makeWorld();
  openPage(w);
  const moved = new FakeBar("http://192.168.7.9:8080");
  w.deps.fetch = moved.fetch;
  w.restartWorker();
  w.origins.add("http://192.168.7.9/*");
  await w.bg.handle({ type: "setBar", address: "192.168.7.9:8080", password: "" });
  if (holdFirst) {
    await w.bg.handle({ type: "capture" });
    await w.bg.engine.round();
  }
  w.origins.clear(); // the user removed the site access in Chrome
  await w.bg.handle({ type: "capture" }); // with holdFirst: a pending capture and its own notice
  await w.bg.engine.round(); // the round the capture started (the first without access)
  await w.bg.engine.round();
  return w;
}

test("G2 item 4: the revoked notice clears when a round finds access granted again", async () => {
  const w = await revokedWorld();
  assert.equal(w.storage.state().notice, REVOKED);
  w.origins.add("http://192.168.7.9/*"); // granted again outside the popup
  await w.bg.engine.round();
  assert.equal(w.storage.state().notice, null);
});

test("G2 item 4: losing access leaves a different notice showing, and access returning leaves it too", async () => {
  const w = await revokedWorld(true);
  const other = "Already holding a thought: Keep or Replace.";
  assert.equal(w.storage.state().notice, other);
  assert.equal(w.storage.state().link.status, "waiting");
  w.origins.add("http://192.168.7.9/*");
  await w.bg.engine.round();
  assert.equal(w.storage.state().notice, other);
});

// --- H: fixes after the frame-origin review ---

test("H item 2: a dirty snapshot whose writes reach the bar but lose their response backs off to the alarm", async () => {
  const w = makeWorld();
  openPage(w);
  w.actor.publish();
  const orig = w.bar.fetch;
  let lost = 0;
  w.deps.fetch = async (url, init) => {
    const r = await orig(url, init);
    if (!url.includes("/api/storage/write")) return r;
    lost++;
    w.actor.step(); // the bar applied the write and echoes our seq
    return { ok: false, status: 500, headers: { get: () => null }, text: async () => '{"error":"x"}' };
  };
  w.restartWorker();
  await w.bg.handle({ type: "capture" });
  await settle();
  assert.ok(lost > 0, "the first write was made and its response lost");
  assert.equal(w.storage.state().inboxDirty, true);
  assert.equal(w.actor.seenSeq, w.storage.state().inboxSeq, "the bar echoes our seq");
  const since = w.storage.state().link.since;
  const statuses: string[] = [];
  const end = w.clock.t + PARK_AFTER_MS + 60_000;
  while (w.scheduler.timeouts.length > 0 && w.clock.t < end) {
    w.clock.t += Math.min(...w.scheduler.timeouts.map((t) => t.ms));
    w.scheduler.runPending();
    await settle();
    statuses.push(w.storage.state().link.status);
  }
  const writes = lost;
  assert.ok(statuses.length > 10, "rounds ran");
  assert.deepEqual([...new Set(statuses)], ["waiting"], "the link never flips to ok between rounds");
  assert.equal(w.storage.state().link.since, since, "link.since is not reset each round");
  assert.equal(parked(w), true, "the alarm drives the rounds");
  await settle();
  assert.equal(lost, writes, "no more writes while parked");
});

test("H item 3: the revoked notice is stored once a different notice that hid it has gone", async () => {
  const w = await revokedWorld(true);
  const other = "Already holding a thought: Keep or Replace.";
  assert.equal(w.storage.state().notice, other);
  await w.bg.engine.update((s) => ({ ...s, notice: null })); // the other notice cleared
  await w.bg.engine.round();
  assert.equal(w.storage.state().notice, REVOKED, "the user is told to grant access again");
});
