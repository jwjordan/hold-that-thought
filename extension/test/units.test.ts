import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInbox, type Outbox } from "../../bar/shared/protocol.ts";
import { BarClient, normalizeAddress } from "../src/background/barClient.ts";
import { Loop } from "../src/background/loop.ts";
import { restore } from "../src/background/restore.ts";
import { bumped, inboxOf, plan, RESYNC_AFTER_MS } from "../src/background/sync.ts";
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
  outbox: { v: 1, seq: 1, app: "1", seenSeq: 10, heldId: "t1", resume: null, ...over },
});

// --- plan ---

test("plan: unreachable means waiting and nothing else", () => {
  assert.deepEqual(plan(held({ inboxDirty: true }), { kind: "unreachable" }, T, 5), {
    link: "waiting", restore: null, dismiss: false, write: false, mismatchSince: 5,
  });
});

test("plan: app closed writes only when dirty", () => {
  assert.equal(plan(held(), { kind: "app-closed" }, T).write, false);
  assert.equal(plan(held({ inboxDirty: true }), { kind: "app-closed" }, T).write, true);
  assert.equal(plan(held(), { kind: "app-closed" }, T).link, "app-closed");
});

test("plan: in sync, nothing to do", () => {
  assert.deepEqual(plan(held(), ob(), T), { link: "ok", restore: null, dismiss: false, write: false, mismatchSince: null });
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

test("plan: dismissal needs heldId null, matching seenSeq, a thought, clean, idle", () => {
  assert.equal(plan(held(), ob({ heldId: null }), T).dismiss, true);
  assert.equal(plan(held(), ob({ heldId: null, seenSeq: 9 }), T).dismiss, false);
  assert.equal(plan(held({ inboxDirty: true }), ob({ heldId: null }), T).dismiss, false);
  assert.equal(plan(held({ thought: null }), ob({ heldId: null }), T).dismiss, false);
  assert.equal(plan(held({ restoring: { thoughtId: "t1", requestId: "r", source: "bar" } }), ob({ heldId: null }), T).dismiss, false);
  const r = { thoughtId: "t1", requestId: "r1", at: T };
  assert.equal(plan(held(), ob({ heldId: null, resume: r }), T).dismiss, false, "a restore wins over dismissal");
});

test("plan: seenSeq mismatch rewrites only after more than 5 s", () => {
  const s = held();
  const p1 = plan(s, ob({ seenSeq: 0 }), T, null);
  assert.equal(p1.write, false);
  assert.equal(p1.mismatchSince, T);
  assert.equal(plan(s, ob({ seenSeq: 0 }), T + RESYNC_AFTER_MS, T).write, false);
  const p2 = plan(s, ob({ seenSeq: 0 }), T + RESYNC_AFTER_MS + 1, T);
  assert.equal(p2.write, true);
  assert.equal(p2.mismatchSince, null);
  assert.equal(plan(s, ob(), T + 99_999, T).mismatchSince, null, "a match resets the timer");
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
    needsPolling: async () => need,
    scheduler: sched,
    keepAlive: () => {},
    onRunning: (r) => running.push(r),
    log: () => {},
  });
  loop.kick();
  loop.kick();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(rounds, 1);
  assert.equal(sched.timeouts[0]!.ms, 1000);
  assert.equal(sched.intervals.size, 1, "keep-alive runs");
  sched.runPending();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(rounds, 2);
  need = false;
  sched.runPending();
  loop.kick(); // arrives while the last round runs
  await new Promise((r) => setTimeout(r, 5));
  sched.runPending();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(rounds, 4);
  assert.equal(loop.running, false);
  assert.equal(sched.intervals.size, 0, "keep-alive stopped");
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(running, [true, false]);
});
