import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInbox, type Outbox } from "../../bar/shared/protocol.ts";
import { BarClient, normalizeAddress } from "../src/background/barClient.ts";
import { Loop, roundInterval } from "../src/background/loop.ts";
import { restore } from "../src/background/restore.ts";
import {
  bumped, inboxOf, NO_TRACK, plan, READ_BACK_EVERY_MS, RESYNC_AFTER_MS, SILENT_AFTER_MS,
} from "../src/background/sync.ts";
import { defaultState, type CompanionState, type ThoughtRecord } from "../src/shared/types.ts";
import { FakeBar, FakeBrowser, FakeScheduler, INBOX_PATH } from "./fakes.ts";

const T = 1_750_000_000_000;
const rec: ThoughtRecord = {
  schemaVersion: 1,
  thoughtId: "t1",
  capturedAt: T,
  title: "Title",
  cue: "Café",
  barCue: "Cafe",
  url: "https://example.com/a#x",
  tabId: 1,
  windowId: 1,
  browserSessionId: "s1",
};

function held(over: Partial<CompanionState> = {}): CompanionState {
  return { ...defaultState(T), thought: rec, inboxSeq: 10, inboxDirty: false, ...over };
}
const ob = (over: Partial<Outbox> = {}): { kind: "ok"; outbox: Outbox } => ({
  kind: "ok",
  outbox: { v: 1, seq: 1, app: "1", open: true, seenSeq: 10, heldId: "t1", dismissedId: null, resume: null, ...over },
});
const track = (mismatchSince: number | null, readBackAt: number | null = null) => ({ mismatchSince, readBackAt });

// --- plan ---

test("plan: unreachable means waiting and nothing else", () => {
  assert.deepEqual(plan(held({ inboxDirty: true }), { kind: "unreachable" }, T, track(5)), {
    link: "waiting", restore: null, dismiss: false, write: false, readBack: false, track: track(5),
  });
});

test("plan: app closed (no valid outbox) writes only when dirty", () => {
  assert.equal(plan(held(), { kind: "app-closed" }, T).write, false);
  assert.equal(plan(held({ inboxDirty: true }), { kind: "app-closed" }, T).write, true);
  assert.equal(plan(held(), { kind: "app-closed" }, T).link, "app-closed");
  assert.equal(plan(held(), { kind: "app-closed" }, T, track(T - 60_000)).readBack, false);
});

test("plan: in sync, nothing to do", () => {
  assert.deepEqual(plan(held(), ob(), T), {
    link: "ok", restore: null, dismiss: false, write: false, readBack: false, track: NO_TRACK,
  });
});

test("plan: dirty writes", () => {
  assert.equal(plan(held({ inboxDirty: true, inboxSeq: 11 }), ob(), T).write, true);
});

test("plan: resume for the held thought, not yet answered, restores", () => {
  const r = { thoughtId: "t1", requestId: "r1", at: T };
  assert.deepEqual(plan(held(), ob({ resume: r }), T).restore, r);
});

test("plan: answered, stale, busy or nothing held: no restore", () => {
  const r = { thoughtId: "t1", requestId: "r1", at: T };
  const answered = held({ lastResult: { thoughtId: "t1", requestId: "r1", outcome: "retry" } });
  assert.equal(plan(answered, ob({ resume: r }), T).restore, null);
  assert.equal(plan(held(), ob({ resume: { ...r, thoughtId: "t0" } }), T).restore, null);
  assert.equal(plan(held({ restoring: { thoughtId: "t1", requestId: "r0", source: "popup" } }), ob({ resume: r }), T).restore, null);
  assert.equal(plan(held({ thought: null }), ob({ resume: r }), T).restore, null);
});

test("plan: dismissal is exactly dismissedId naming the held thought, with no restore in flight", () => {
  assert.equal(plan(held(), ob({ heldId: null, dismissedId: "t1" }), T).dismiss, true);
  assert.equal(plan(held(), ob({ heldId: null, dismissedId: "t1", seenSeq: 9 }), T).dismiss, true, "seq plays no part");
  assert.equal(plan(held({ inboxDirty: true }), ob({ heldId: null, dismissedId: "t1" }), T).dismiss, true);
  assert.equal(plan(held(), ob({ heldId: null, dismissedId: "t1", open: false }), T).dismiss, true);
  assert.equal(plan(held(), ob({ heldId: null }), T).dismiss, false, "nothing held on the bar is no dismissal");
  assert.equal(plan(held(), ob({ heldId: null, dismissedId: "t0" }), T).dismiss, false, "an older thought");
  assert.equal(plan(held({ thought: null }), ob({ heldId: null, dismissedId: "t1" }), T).dismiss, false);
  const restoring = held({ restoring: { thoughtId: "t1", requestId: "r", source: "bar" } });
  assert.equal(plan(restoring, ob({ heldId: null, dismissedId: "t1" }), T).dismiss, false);
  const r = { thoughtId: "t1", requestId: "r1", at: T };
  assert.equal(plan(held(), ob({ dismissedId: "t1", resume: r }), T).dismiss, false, "a restore wins over dismissal");
});

test("plan: link is app-closed when the outbox says the app closed", () => {
  assert.equal(plan(held(), ob({ open: false }), T).link, "app-closed");
  assert.equal(plan(held({ thought: null, inboxDirty: true }), ob({ open: false }), T).write, true);
});

test("plan: seenSeq mismatch reads inbox.json back after more than 5 s, then at most every 30 s", () => {
  const s = held();
  const p1 = plan(s, ob({ seenSeq: 0 }), T);
  assert.equal(p1.readBack, false);
  assert.deepEqual(p1.track, track(T));
  assert.equal(plan(s, ob({ seenSeq: 0 }), T + RESYNC_AFTER_MS, track(T)).readBack, false);
  const p2 = plan(s, ob({ seenSeq: 0 }), T + RESYNC_AFTER_MS + 1, track(T));
  assert.equal(p2.readBack, true);
  assert.equal(p2.write, false, "reading back is not writing");
  assert.deepEqual(p2.track, track(T, T + RESYNC_AFTER_MS + 1));
  const at = T + RESYNC_AFTER_MS + 1;
  assert.equal(plan(s, ob({ seenSeq: 0 }), at + READ_BACK_EVERY_MS - 1, p2.track).readBack, false);
  const p3 = plan(s, ob({ seenSeq: 0 }), at + READ_BACK_EVERY_MS, p2.track);
  assert.equal(p3.readBack, true);
  assert.deepEqual(p3.track, track(T, at + READ_BACK_EVERY_MS));
  assert.equal(plan(held({ inboxDirty: true }), ob({ seenSeq: 0 }), T + 99_999, track(T)).readBack, false, "dirty writes anyway");
  assert.deepEqual(plan(s, ob(), T + 99_999, p3.track).track, NO_TRACK, "a match resets the timer");
});

test("plan: a held, clean snapshot not echoed for more than 10 s means the app is closed", () => {
  const s = held();
  assert.equal(plan(s, ob({ seenSeq: 0 }), T + SILENT_AFTER_MS, track(T)).link, "ok");
  assert.equal(plan(s, ob({ seenSeq: 0 }), T + SILENT_AFTER_MS + 1, track(T)).link, "app-closed");
  assert.equal(plan(held({ inboxDirty: true }), ob({ seenSeq: 0 }), T + 60_000, track(T)).link, "ok", "not while dirty");
  assert.equal(plan(held({ thought: null }), ob({ seenSeq: 0 }), T + 60_000, track(T)).link, "ok", "not without a thought");
  assert.equal(plan(s, ob(), T + 60_000, track(T)).link, "ok", "echoed");
});

test("inbox snapshot is derived from the state and carries no URL or title", () => {
  const s = held({ lastResult: { thoughtId: "t0", requestId: "r0", outcome: "retry" } });
  assert.deepEqual(inboxOf(s), {
    v: 1, seq: 10, thought: { id: "t1", capturedAt: T, cue: "Cafe" },
    result: { thoughtId: "t0", requestId: "r0", outcome: "retry" },
  });
  assert.equal(bumped(s, {}).inboxSeq, 11);
  assert.equal(bumped(s, {}).inboxDirty, true);
});

// --- restore ---

function browserWith(tabUrl: string | undefined) {
  const b = new FakeBrowser();
  b.sessionId = "s1";
  const win = b.addWindow();
  const tab = b.addTab(win, tabUrl);
  return { b, win, tab, deps: { tabs: b.tabsApi, windows: b.windowsApi, sessionId: async () => b.sessionId } };
}

test("restore: live tab with the same URL is focused, not reopened", async () => {
  const { b, win, tab, deps } = browserWith("https://example.com/a");
  assert.equal(await restore({ ...rec, tabId: tab, windowId: win }, deps), "reopened");
  assert.deepEqual(b.focusCalls, [win]);
  assert.deepEqual(b.activateCalls, [tab]);
  assert.equal(b.created.length, 0);
});

test("restore: unreadable URL opens a new tab in the saved window", async () => {
  const { b, win, tab, deps } = browserWith(undefined);
  assert.equal(await restore({ ...rec, tabId: tab, windowId: win }, deps), "reopened");
  assert.deepEqual(b.created, [{ url: rec.url, windowId: win }]);
});

test("restore: saved window gone opens in the last focused normal window, skipping incognito", async () => {
  const { b, deps } = browserWith("https://other.example/");
  const normal = b.addWindow();
  b.addWindow(true); // incognito, newest
  b.windows.get(normal)!.focused = true;
  assert.equal(await restore({ ...rec, tabId: 999, windowId: 999 }, deps), "reopened");
  assert.equal(b.created[0]!.windowId, normal);
});

test("restore: no normal window opens a new window", async () => {
  const b = new FakeBrowser();
  b.sessionId = "s1";
  const deps = { tabs: b.tabsApi, windows: b.windowsApi, sessionId: async () => "s1" };
  assert.equal(await restore(rec, deps), "reopened");
  assert.equal(b.created.length, 1);
  assert.equal(b.windows.size, 1);
});

test("restore: another session never uses the saved ids", async () => {
  const { b, win, tab, deps } = browserWith("https://example.com/a");
  b.sessionId = "s2";
  assert.equal(await restore({ ...rec, tabId: tab, windowId: win }, deps), "reopened");
  assert.equal(b.activateCalls.length, 0);
  assert.equal(b.created.length, 1);
});

test("restore: a thrown error is retry", async () => {
  const { b, win, tab, deps } = browserWith("https://example.com/a");
  b.failOn.add("tabs.update");
  assert.equal(await restore({ ...rec, tabId: tab, windowId: win }, deps), "retry");
  b.failOn.clear();
  b.failOn.add("tabs.create");
  assert.equal(await restore({ ...rec, tabId: 999, windowId: win }, deps), "retry");
});

// --- bar client ---

test("normalizeAddress adds a scheme, drops a trailing slash and rejects other schemes", () => {
  assert.equal(normalizeAddress("10.0.4.20"), "http://10.0.4.20");
  assert.equal(normalizeAddress(" https://bar.local:8443/ "), "https://bar.local:8443");
  assert.equal(normalizeAddress("ftp://x"), null);
  assert.equal(normalizeAddress("javascript:alert(1)"), null);
  assert.equal(normalizeAddress(""), null);
});

test("bar client: timeout, offline and missing files are typed results, never throws", async () => {
  const bar = new FakeBar();
  const c = new BarClient(bar.fetch, 30);
  const cfg = { address: "http://10.0.4.20", password: "" };
  assert.deepEqual(await c.readOutbox(cfg), { kind: "missing" });
  assert.equal(await c.ping(cfg), true);
  bar.delayMs = 200;
  assert.deepEqual(await c.readOutbox(cfg), { kind: "unreachable" });
  bar.delayMs = 0;
  bar.online = false;
  assert.deepEqual(await c.writeInbox(cfg, "{}"), { ok: false, reason: "unreachable" });
  assert.equal(await c.ping(cfg), false);
  assert.deepEqual(await c.readOutbox({ address: "ftp://nope", password: "" }), { kind: "unreachable" });
});

test("bar client: a write on a missing folder is retried once after mkdir", async () => {
  const bar = new FakeBar();
  bar.loseFiles();
  const c = new BarClient(bar.fetch, 100);
  const text = JSON.stringify({ v: 1, seq: 1, thought: null, result: null });
  assert.deepEqual(await c.writeInbox({ address: "10.0.4.20", password: "" }, text), { ok: true });
  assert.deepEqual(bar.requests.map((r) => new URL(r.url).pathname), [
    "/api/storage/write", "/api/storage/mkdir", "/api/storage/write",
  ]);
  assert.notEqual(parseInbox(bar.files.get(INBOX_PATH)!), null);
});

// --- loop ---

test("loop: one round at a time, every second while needed, then stops; a kick while stopping runs again", async () => {
  const sched = new FakeScheduler();
  let need = true;
  let rounds = 0;
  let concurrent = 0;
  let maxConcurrent = 0;
  const running: boolean[] = [];
  const loop = new Loop({
    round: async () => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      rounds++;
      await new Promise((r) => setImmediate(r));
      concurrent--;
    },
    nextDelay: async () => (need ? 1000 : null),
    scheduler: sched,
    keepAlive: () => {},
    onRunning: (r) => running.push(r),
    log: () => {},
  });
  loop.kick();
  loop.kick(); // arrives during the first round: one more round at once, not a second concurrent one
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(rounds, 1);
  assert.equal(sched.timeouts[0]!.ms, 0);
  assert.equal(sched.intervals.size, 1, "keep-alive runs");
  sched.runPending();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(rounds, 2);
  assert.equal(sched.timeouts[0]!.ms, 1000);
  sched.runPending();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(rounds, 3);
  need = false;
  sched.runPending();
  loop.kick(); // arrives while the last round runs
  await new Promise((r) => setTimeout(r, 5));
  sched.runPending();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(rounds, 5);
  assert.equal(loop.running, false);
  assert.equal(sched.intervals.size, 0, "keep-alive stopped");
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(running, [true, false]);
});

test("loop: the delay follows the link; a kick between rounds goes at once and only once", async () => {
  assert.deepEqual(
    (["ok", "unknown", "app-closed", "waiting"] as const).map(roundInterval),
    [1000, 1000, 3000, 5000],
  );
  const sched = new FakeScheduler();
  let rounds = 0;
  const loop = new Loop({
    round: async () => {
      rounds++;
    },
    nextDelay: async () => 5000,
    scheduler: sched,
    keepAlive: () => {},
    onRunning: () => {},
    log: () => {},
  });
  loop.kick();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(rounds, 1);
  assert.deepEqual(sched.timeouts.map((t) => t.ms), [5000]);
  loop.kick(); // a capture while waiting 5 s
  assert.deepEqual(sched.timeouts.map((t) => t.ms), [5000, 0]);
  sched.runPending(); // the fake cannot clear timers: the stale 5 s timer must not run a round
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(rounds, 2);
  assert.deepEqual(sched.timeouts.map((t) => t.ms), [5000]);
});
