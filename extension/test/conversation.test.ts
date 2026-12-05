import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInbox, serializeOutbox } from "../../bar/shared/protocol.ts";
import { REVOKED } from "../src/background/background.ts";
import { roundInterval, WAITING_INTERVAL_MS } from "../src/background/loop.ts";
import { RESYNC_AFTER_MS } from "../src/background/sync.ts";
import { STATE_KEY } from "../src/shared/types.ts";
import { captureAndSync, FakeBar, INBOX_PATH, makeWorld, openPage, OUTBOX_PATH, type World } from "./fakes.ts";

function inbox(w: World) {
  const text = w.bar.files.get(INBOX_PATH);
  return text === undefined ? null : parseInbox(text);
}

async function settle(w: World, rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await w.bg.engine.round();
    w.actor.step();
  }
}

test("3. capture while the bar is offline: stored, waiting; on return the inbox is written once and status ok", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "offline thought";
  w.bar.online = false;
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.ok, true);
  assert.equal(w.storage.state().thought!.cue, "offline thought");
  await w.bg.engine.round();
  await w.bg.engine.round();
  assert.equal(w.storage.state().link.status, "waiting");
  assert.equal(w.storage.state().thought!.cue, "offline thought");
  assert.equal(w.bar.inboxWrites.length, 0);

  w.bar.online = true;
  w.actor.publish(); // the app is running and has an (empty) outbox
  await settle(w, 4);
  assert.equal(w.bar.inboxWrites.length, 1);
  assert.equal(w.storage.state().link.status, "ok");
  assert.equal(w.storage.state().inboxDirty, false);
  assert.equal(w.actor.held, w.storage.state().thought!.thoughtId);
});

test("capture persists the thought before the bar is contacted", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "x";
  let storedAtFirstRequest: unknown = "no request";
  const orig = w.bar.fetch;
  w.deps.fetch = async (url, init) => {
    if (storedAtFirstRequest === "no request") storedAtFirstRequest = w.storage.state()?.thought?.thoughtId ?? null;
    return orig(url, init);
  };
  w.restartWorker();
  await w.bg.handle({ type: "capture" });
  await w.bg.engine.round();
  assert.equal(typeof storedAtFirstRequest, "string");
});

test("app closed: the bar answers but has no outbox", async () => {
  const w = makeWorld();
  openPage(w);
  await w.bg.handle({ type: "capture" });
  await w.bg.engine.round();
  assert.equal(w.storage.state().link.status, "app-closed");
  assert.equal(w.bar.inboxWrites.length, 1, "the inbox is still written for when the app opens");
  w.bar.files.set(OUTBOX_PATH, "{ half written");
  await w.bg.engine.round();
  assert.equal(w.storage.state().link.status, "app-closed");
});

test("4. Start on the bar restores the live tab; inbox carries thought null and reopened; polling stops", async () => {
  const w = makeWorld();
  const tabId = openPage(w);
  const winId = w.browser.tabs.get(tabId)!.windowId;
  w.browser.addWindow(); // another window, focused later
  const thoughtId = await captureAndSync(w);
  const reqId = w.actor.pressStart();
  await w.bg.engine.round();
  assert.deepEqual(w.browser.focusCalls, [winId]);
  assert.deepEqual(w.browser.activateCalls, [tabId]);
  assert.equal(w.browser.created.length, 0);
  const doc = inbox(w)!;
  assert.equal(doc.thought, null);
  assert.deepEqual(doc.result, { thoughtId, requestId: reqId, outcome: "reopened" });
  w.actor.step();
  assert.deepEqual(w.actor.shown, ["REOPENED"]);

  // The loop: running while held, stopped after.
  w.bg.loop.kick();
  // The loop started at capture; drive its timers until it decides by itself to stop.
  for (let i = 0; i < 50 && w.bg.loop.running; i++) {
    w.scheduler.runPending();
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(w.bg.loop.running, false);
  assert.deepEqual(w.loopRunning, [true, false]);
  const requests = w.bar.requests.length;
  w.clock.t += 60_000;
  w.scheduler.runPending();
  await new Promise((r) => setImmediate(r));
  assert.equal(w.bar.requests.length, requests, "no polling while nothing is held");
  assert.equal(w.scheduler.timeouts.length, 0);
});

for (const variant of ["closed", "navigated", "restarted"] as const) {
  test(`5. source tab ${variant}: a new tab opens with the saved URL; no existing tab is changed`, async () => {
    const w = makeWorld();
    const tabId = openPage(w, "https://example.com/doc#part");
    await captureAndSync(w);
    if (variant === "closed") w.browser.tabs.delete(tabId);
    if (variant === "navigated") w.browser.tabs.get(tabId)!.url = "https://example.com/elsewhere";
    if (variant === "restarted") {
      w.browser.restart();
      // A new tab that happens to reuse the old id must not be touched.
      w.browser.tabs.set(tabId, { id: tabId, windowId: [...w.browser.windows.keys()][0]!, url: "https://example.com/doc", incognito: false, active: true });
    }
    const before = structuredClone([...w.browser.tabs.values()]);
    w.actor.pressStart();
    await w.bg.engine.round();
    assert.equal(w.browser.created.length, 1);
    assert.equal(w.browser.created[0]!.url, "https://example.com/doc#part");
    assert.equal(w.browser.activateCalls.length, 0);
    assert.equal(w.browser.navigations, 0);
    for (const t of before) assert.deepEqual(w.browser.tabs.get(t.id), t, "existing tab unchanged");
    assert.equal(inbox(w)!.result!.outcome, "reopened");
  });
}

test("5b. another fragment is another place: a new tab opens at the saved address; the source tab is untouched", async () => {
  const w = makeWorld();
  const tabId = openPage(w, "https://mail.example.com/#inbox/thread-a");
  await captureAndSync(w);
  w.browser.tabs.get(tabId)!.url = "https://mail.example.com/#inbox/thread-b";
  const before = structuredClone(w.browser.tabs.get(tabId));
  w.actor.pressStart();
  await w.bg.engine.round();
  assert.deepEqual(w.browser.created.map((c) => c.url), ["https://mail.example.com/#inbox/thread-a"]);
  assert.equal(w.browser.activateCalls.length, 0);
  assert.equal(w.browser.navigations, 0);
  assert.deepEqual(w.browser.tabs.get(tabId), before, "source tab unchanged");
  assert.equal(inbox(w)!.result!.outcome, "reopened");
});

test("5c. the same address with the same fragment focuses the live tab", async () => {
  const w = makeWorld();
  const tabId = openPage(w, "https://mail.example.com/#inbox/thread-a");
  await captureAndSync(w);
  w.actor.pressStart();
  await w.bg.engine.round();
  assert.equal(w.browser.created.length, 0);
  assert.deepEqual(w.browser.activateCalls, [tabId]);
});

test("6. the same requestId on ten consecutive rounds causes one restore", async () => {
  const w = makeWorld();
  const tabId = openPage(w);
  await captureAndSync(w);
  w.browser.tabs.delete(tabId);
  w.browser.failOn.add("tabs.create"); // keep the thought held so the request stays relevant
  w.actor.pressStart();
  let creates = 0;
  const origCreate = w.browser.tabsApi.create;
  w.browser.tabsApi.create = async (p) => {
    creates++;
    return origCreate(p);
  };
  for (let i = 0; i < 10; i++) await w.bg.engine.round();
  assert.equal(creates, 1);
  assert.equal(w.storage.state().lastResult!.outcome, "retry");
});

test("6b. two overlapping rounds and a popup reopen during a bar restore run one restore", async () => {
  const w = makeWorld();
  const tabId = openPage(w);
  await captureAndSync(w);
  w.browser.tabs.delete(tabId);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const origCreate = w.browser.tabsApi.create;
  let creates = 0;
  w.browser.tabsApi.create = async (p) => {
    creates++;
    await gate;
    return origCreate(p);
  };
  w.actor.pressStart();
  const a = w.bg.engine.round();
  const b = w.bg.engine.round();
  await new Promise((r) => setTimeout(r, 5));
  const popup = await w.bg.handle({ type: "reopen" });
  assert.equal(popup.ok, false);
  release();
  await Promise.all([a, b]);
  await w.bg.engine.round();
  assert.equal(creates, 1);
});

test("7. the restore throws: retry, thought still held; a later request with a new id succeeds", async () => {
  const w = makeWorld();
  const tabId = openPage(w);
  const thoughtId = await captureAndSync(w);
  w.browser.failOn.add("windows.update");
  w.actor.pressStart();
  await w.bg.engine.round();
  assert.equal(w.storage.state().thought!.thoughtId, thoughtId);
  assert.equal(w.storage.state().lastResult!.outcome, "retry");
  w.actor.step();
  assert.deepEqual(w.actor.shown, ["RETRY"]);
  assert.equal(w.actor.held, thoughtId);

  w.browser.failOn.clear();
  w.actor.pressStart();
  await w.bg.engine.round();
  assert.equal(w.storage.state().thought, null);
  assert.equal(w.storage.state().lastResult!.outcome, "reopened");
  assert.deepEqual(w.browser.activateCalls, [tabId]);
  w.actor.step();
  assert.deepEqual(w.actor.shown, ["RETRY", "REOPENED"]);
});

test("8. acknowledgement lost: on return the bar gets the reopened snapshot and no second tab opens", async () => {
  const w = makeWorld();
  const tabId = openPage(w);
  const thoughtId = await captureAndSync(w);
  w.browser.tabs.delete(tabId);
  w.browser.onCreate = () => {
    w.bar.online = false;
  };
  const reqId = w.actor.pressStart();
  await w.bg.engine.round();
  assert.equal(w.browser.created.length, 1);
  assert.equal(w.storage.state().inboxDirty, true);
  await w.bg.engine.round();
  assert.equal(w.storage.state().link.status, "waiting");

  w.browser.onCreate = null;
  w.bar.online = true;
  await w.bg.engine.round(); // the outbox still carries the old resume
  assert.equal(w.browser.created.length, 1);
  assert.deepEqual(inbox(w)!.result, { thoughtId, requestId: reqId, outcome: "reopened" });
  w.actor.step();
  assert.deepEqual(w.actor.shown, ["REOPENED"]);
  await settle(w);
  assert.equal(w.browser.created.length, 1);
});

test("9. second capture: Keep drops it; Replace makes it the thought; a stale resume for the replaced one is ignored", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "one";
  const first = await captureAndSync(w);
  w.browser.selection = "two";
  let r = await w.bg.handle({ type: "capture" });
  assert.equal(r.state.thought!.thoughtId, first);
  assert.equal(r.state.pending!.cue, "two");
  assert.equal(r.state.inboxDirty, false, "a pending capture does not touch the bar");
  r = await w.bg.handle({ type: "keep" });
  assert.equal(r.state.pending, null);
  assert.equal(r.state.thought!.thoughtId, first);

  w.browser.selection = "three";
  await w.bg.handle({ type: "capture" });
  w.actor.pressStart(); // for the first thought, made before the replace reaches the bar
  r = await w.bg.handle({ type: "replace" });
  const second = r.state.thought!.thoughtId;
  assert.notEqual(second, first);
  assert.equal(r.state.thought!.cue, "three");
  assert.equal(r.state.pending, null);
  await w.bg.engine.round();
  assert.equal(w.browser.activateCalls.length + w.browser.created.length, 0, "stale resume ignored");
  assert.equal(inbox(w)!.thought!.id, second);
  w.actor.step();
  assert.equal(w.actor.held, second);
});

test("10a. Forget clears both sides", async () => {
  const w = makeWorld();
  openPage(w);
  await captureAndSync(w);
  w.browser.selection = "pending one";
  await w.bg.handle({ type: "capture" });
  const r = await w.bg.handle({ type: "forget" });
  assert.equal(r.state.thought, null);
  assert.equal(r.state.pending, null);
  assert.equal(r.state.lastResult, null);
  await settle(w, 2);
  assert.equal(inbox(w)!.thought, null);
  assert.equal(w.actor.held, null);
  assert.deepEqual(w.actor.shown, []);
});

test("10b. dismissal on the bar clears the computer record", async () => {
  const w = makeWorld();
  openPage(w);
  await captureAndSync(w);
  w.actor.dismiss();
  await w.bg.engine.round();
  assert.equal(w.storage.state().thought, null);
  assert.equal(w.storage.state().lastResult, null);
  w.actor.step();
  assert.equal(inbox(w)!.thought, null);
  assert.equal(w.browser.created.length + w.browser.activateCalls.length, 0);
});

test("10c. a stale outbox that names our seq with nothing held is not a dismissal", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "fresh";
  await w.bg.handle({ type: "capture" });
  const seq = w.storage.state().inboxSeq;
  // A stale outbox (say from an earlier install) that happens to name our seq with nothing held.
  w.bar.files.set(
    OUTBOX_PATH,
    serializeOutbox({ v: 1, seq: 3, app: "0.1.0", open: true, seenSeq: seq, heldId: null, dismissedId: null, resume: null }),
  );
  await w.bg.engine.round(); // reads that outbox, then writes the inbox
  await w.bg.engine.round();
  assert.notEqual(w.storage.state().thought, null);
  assert.equal(w.storage.state().inboxDirty, false);
});

test("10d. a fresh state starts its seq from the clock, so a stale outbox with a small seenSeq is no dismissal", async () => {
  const w = makeWorld();
  assert.ok(w.storage.data.size === 0);
  const s = await w.bg.store.read();
  assert.equal(s.inboxSeq, Math.floor(w.clock.t / 1000));
  w.bar.files.set(OUTBOX_PATH, serializeOutbox({ v: 1, seq: 9, app: "0.1.0", open: true, seenSeq: 1, heldId: null, dismissedId: null, resume: null }));
  openPage(w);
  await w.bg.handle({ type: "capture" });
  for (let i = 0; i < 3; i++) await w.bg.engine.round();
  assert.notEqual(w.storage.state().thought, null);
});

test("outbox seq is not used: a bar restart that repeats or lowers seq changes nothing", async () => {
  const w = makeWorld();
  openPage(w);
  const id = await captureAndSync(w);
  w.actor.seq = 0; // the bar's counter goes back
  w.actor.publish();
  await settle(w, 3);
  assert.equal(w.storage.state().thought!.thoughtId, id);
  assert.equal(w.storage.state().link.status, "ok");
  assert.equal(w.actor.held, id);
});

test("11. the bar loses its files while a thought is held: the inbox is rewritten after 5 s", async () => {
  const w = makeWorld();
  openPage(w);
  const id = await captureAndSync(w);
  const writes = w.bar.inboxWrites.length;
  w.bar.loseFiles();
  w.actor.reset();
  w.actor.publish(); // the restarted app: seenSeq 0, nothing held
  await w.bg.engine.round();
  assert.equal(w.bar.inboxWrites.length, writes, "not yet");
  assert.notEqual(w.storage.state().thought, null, "a mismatched seenSeq is not a dismissal");
  w.clock.t += RESYNC_AFTER_MS - 1000;
  await w.bg.engine.round();
  assert.equal(w.bar.inboxWrites.length, writes);
  w.clock.t += 2000;
  await w.bg.engine.round(); // write fails on the missing folder, mkdir, write again
  assert.equal(w.bar.inboxWrites.length, writes + 1);
  w.actor.step();
  assert.equal(w.actor.held, id);
  await settle(w, 3);
  assert.equal(w.bar.inboxWrites.length, writes + 1);
  assert.equal(w.storage.state().thought!.thoughtId, id);
});

test("popup reopen restores and tells the bar reopened", async () => {
  const w = makeWorld();
  const tabId = openPage(w);
  const thoughtId = await captureAndSync(w);
  const r = await w.bg.handle({ type: "reopen" });
  assert.equal(r.ok, true);
  assert.equal(r.state.thought, null);
  assert.equal(r.state.lastResult!.thoughtId, thoughtId);
  assert.equal(r.state.lastResult!.outcome, "reopened");
  assert.deepEqual(w.browser.activateCalls, [tabId]);
  await settle(w, 2);
  assert.deepEqual(w.actor.shown, ["REOPENED"]);
});

test("popup reopen failure keeps the thought and never reports reopened", async () => {
  const w = makeWorld();
  openPage(w);
  await captureAndSync(w);
  w.browser.failOn.add("tabs.update");
  const r = await w.bg.handle({ type: "reopen" });
  assert.equal(r.ok, false);
  assert.notEqual(r.state.thought, null);
  assert.equal(r.state.lastResult, null);
});

test("13. requests go only to the configured address; logs never carry cue, title or URL", async () => {
  const w = makeWorld();
  const secretUrl = "https://secret.example.net/private/path?q=token#frag";
  const tabId = w.browser.addTab(w.browser.addWindow(), secretUrl, "Secret Title Text");
  w.browser.selection = "Secret selected words";
  await captureAndSync(w);
  w.actor.pressStart();
  w.browser.tabs.delete(tabId);
  await settle(w, 3);
  w.browser.selection = null;
  w.browser.addTab(w.browser.addWindow(), secretUrl, "Secret Title Text");
  await w.bg.handle({ type: "capture" });
  await w.bg.handle({ type: "capture" });
  await w.bg.handle({ type: "replace" });
  w.bar.online = false;
  await settle(w, 2);
  w.bar.online = true;

  const other = new FakeBar("http://192.168.7.9:8080");
  w.deps.fetch = other.fetch;
  w.restartWorker();
  w.origins.add("http://192.168.7.9/*"); // granted by the popup's permissions.request
  const set = await w.bg.handle({ type: "setBar", address: "192.168.7.9:8080/", password: "pw" });
  assert.equal(set.ok, true);
  assert.equal(set.state.bar.address, "http://192.168.7.9:8080");
  await w.bg.engine.round();
  await w.bg.handle({ type: "testBar" });

  for (const r of w.bar.requests) assert.ok(r.url.startsWith("http://10.0.4.20/api/"), r.url);
  for (const r of other.requests) {
    assert.ok(r.url.startsWith("http://192.168.7.9:8080/api/"), r.url);
    assert.equal(r.headers["X-API-Token"], "pw");
  }
  assert.ok(other.requests.length > 0);
  for (const r of w.bar.requests) assert.equal(r.headers["X-API-Token"], undefined);
  for (const body of [...w.bar.inboxWrites]) {
    assert.ok(!body.includes("secret.example.net"));
    assert.ok(!body.includes("Secret Title Text") || body.includes('"cue":"Secret Title Text"'));
  }
  const logged = w.logs.join("\n");
  for (const s of ["Secret", "secret", "example", "private", "words", "Title"]) assert.ok(!logged.includes(s), s);
  assert.ok(w.logs.length > 0);
});

test("setBar rejects a non-http address", async () => {
  const w = makeWorld();
  const r = await w.bg.handle({ type: "setBar", address: "ftp://x", password: "" });
  assert.equal(r.ok, false);
  assert.equal(r.state.bar.address, "http://10.0.4.20");
});

test("an idle second companion: Save and Forget make no request and leave the first one's thought on the bar", async () => {
  const a = makeWorld();
  openPage(a);
  a.browser.selection = "first companion";
  const id = await captureAndSync(a);
  const inbox = a.bar.files.get(INBOX_PATH);
  assert.ok(inbox !== undefined && inbox.includes(id));

  const b = makeWorld();
  b.deps.fetch = a.bar.fetch;
  b.restartWorker();
  const before = a.bar.requests.length;
  const seq = (await b.bg.handle({ type: "getState" })).state.inboxSeq;
  const saved = await b.bg.handle({ type: "setBar", address: "10.0.4.20", password: "pw" });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.state.bar, { address: "http://10.0.4.20", password: "pw" });
  assert.equal(saved.state.inboxDirty, false);
  assert.equal(saved.state.inboxSeq, seq);
  await b.bg.handle({ type: "forget" });
  await b.bg.engine.round();
  assert.equal(b.storage.state().inboxDirty, false);
  assert.equal(a.bar.requests.length, before, "the idle companion sent nothing");
  assert.equal(a.bar.files.get(INBOX_PATH), inbox);
});

test("Save with a thought held delivers the thought to the new address", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "moving bars";
  const id = await captureAndSync(w);
  const other = new FakeBar("http://192.168.7.9:8080");
  w.deps.fetch = other.fetch;
  w.restartWorker();
  w.origins.add("http://192.168.7.9/*");
  const set = await w.bg.handle({ type: "setBar", address: "192.168.7.9:8080", password: "pw" });
  assert.equal(set.ok, true);
  assert.equal(set.state.inboxDirty, true);
  await w.bg.engine.round();
  assert.ok(other.files.get(INBOX_PATH)?.includes(id));
});

test("Forget while unreachable, then Save the bar's new address: the clear is delivered there and the bar is ready", async () => {
  const w = makeWorld();
  openPage(w);
  const id = await captureAndSync(w);
  assert.equal(w.actor.held, id);
  w.bar.online = false;
  await w.bg.handle({ type: "forget" });
  await w.bg.engine.round();
  assert.equal(w.storage.state().inboxDirty, true);
  // The same bar, now reached at another address (USB to Wi-Fi): it keeps its files and still shows the cue.
  const moved = new FakeBar("http://192.168.7.9:8080");
  moved.files = w.bar.files;
  moved.dirs = w.bar.dirs;
  w.deps.fetch = moved.fetch;
  w.restartWorker();
  w.origins.add("http://192.168.7.9/*");
  const set = await w.bg.handle({ type: "setBar", address: "192.168.7.9:8080", password: "pw" });
  assert.equal(set.ok, true);
  assert.equal(set.state.inboxDirty, true);
  await settle(w, 2);
  assert.ok(moved.inboxWrites.length > 0, "the clear is written to the address now saved");
  assert.equal(inbox(w)!.thought, null);
  assert.equal(w.actor.held, null, "the bar there is back to ready");
  assert.equal(w.storage.state().inboxDirty, false);
});

test("Forget, then Save another address while the clear is being written to the old one: the clear still reaches the new address", async () => {
  const w = makeWorld();
  openPage(w);
  await captureAndSync(w);
  await w.bg.handle({ type: "forget" });
  const moved = new FakeBar("http://192.168.7.9:8080");
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let held = false;
  const old = w.bar.fetch;
  w.deps.fetch = async (url, init) => {
    if (new URL(url).origin === new URL(moved.base).origin) return moved.fetch(url, init);
    if (url.includes("/api/storage/write") && !held) {
      held = true;
      await gate; // the old bar's write is in flight while the address changes
    }
    return old(url, init);
  };
  w.restartWorker();
  w.origins.add("http://192.168.7.9/*");
  const round = w.bg.engine.round();
  for (let i = 0; i < 20 && !held; i++) await new Promise((r) => setImmediate(r));
  assert.equal(held, true);
  const set = await w.bg.handle({ type: "setBar", address: "192.168.7.9:8080", password: "" });
  assert.equal(set.ok, true);
  release();
  await round;
  assert.equal(w.storage.state().inboxDirty, true, "the old bar's acknowledgement does not mark the clear sent");
  await w.bg.engine.round();
  assert.equal(moved.inboxWrites.length, 1);
  assert.equal(parseInbox(moved.inboxWrites[0]!)!.thought, null);
  assert.equal(w.storage.state().inboxDirty, false);
});

test("Save another address with nothing held and a clean snapshot writes nothing", async () => {
  const w = makeWorld();
  const moved = new FakeBar("http://192.168.7.9:8080");
  w.deps.fetch = moved.fetch;
  w.restartWorker();
  w.origins.add("http://192.168.7.9/*");
  const seq = (await w.bg.handle({ type: "getState" })).state.inboxSeq;
  const set = await w.bg.handle({ type: "setBar", address: "192.168.7.9:8080", password: "" });
  assert.equal(set.ok, true);
  assert.equal(set.state.inboxDirty, false);
  assert.equal(set.state.inboxSeq, seq);
  await w.bg.engine.round();
  assert.equal(moved.requests.length, 0);
});

test("access to a custom address revoked in Chrome: rounds make no request, say waiting once, keep the thought pending", async () => {
  const w = makeWorld();
  openPage(w);
  const moved = new FakeBar("http://192.168.7.9:8080");
  w.deps.fetch = moved.fetch;
  w.restartWorker();
  w.origins.add("http://192.168.7.9/*");
  await w.bg.handle({ type: "setBar", address: "192.168.7.9:8080", password: "" });
  w.origins.clear(); // the user removed the site access in Chrome
  await w.bg.handle({ type: "capture" });
  await w.bg.engine.round();
  await w.bg.engine.round();
  assert.equal(moved.requests.length, 0, "no request to an address Chrome no longer allows");
  const s = w.storage.state();
  assert.equal(s.link.status, "waiting");
  assert.equal(s.notice, REVOKED);
  assert.equal(s.inboxDirty, true);
  assert.ok(s.thought !== null);
  w.storage.data.set(STATE_KEY, { ...s, notice: null }); // the user read it; it is not set again
  await w.bg.engine.round();
  assert.equal(w.storage.state().notice, null);
  assert.equal(moved.requests.length, 0);
  assert.equal(roundInterval(w.storage.state().link.status), WAITING_INTERVAL_MS);
  w.origins.add("http://192.168.7.9/*");
  moved.files = w.bar.files;
  moved.dirs = w.bar.dirs;
  await w.bg.engine.round();
  assert.ok(moved.inboxWrites.length > 0, "rounds resume once access is back");
});

test("the default USB address needs no permission check", async () => {
  const w = makeWorld();
  openPage(w);
  let asked = 0;
  w.deps.hasOrigin = async () => {
    asked++;
    return false;
  };
  w.restartWorker();
  await w.bg.handle({ type: "capture" });
  await w.bg.engine.round();
  assert.equal(asked, 0);
  assert.equal(w.bar.inboxWrites.length, 1);
});

test("a rejected inbox write is not reported as on the bar: waiting, slow rounds, ok again after a good write", async () => {
  const w = makeWorld();
  openPage(w);
  w.actor.publish();
  let reject = true;
  const orig = w.bar.fetch;
  w.deps.fetch = async (url, init) => {
    if (reject && url.includes("/api/storage/write")) {
      return { ok: false, status: 500, headers: { get: () => null }, text: async () => '{"error":"x"}' };
    }
    return orig(url, init);
  };
  w.restartWorker();
  await w.bg.handle({ type: "capture" });
  await w.bg.engine.round();
  assert.equal(w.storage.state().inboxDirty, true);
  assert.equal(w.storage.state().link.status, "waiting");
  await w.bg.engine.round(); // the outbox still reads fine
  assert.equal(w.storage.state().link.status, "waiting");
  assert.equal(roundInterval(w.storage.state().link.status), WAITING_INTERVAL_MS);
  reject = false;
  await w.bg.engine.round();
  assert.equal(w.storage.state().inboxDirty, false);
  w.actor.step();
  await w.bg.engine.round();
  assert.equal(w.storage.state().link.status, "ok");
});

test("Forget while unreachable, then Save the same address with a new password: the clear is delivered", async () => {
  const w = makeWorld();
  openPage(w);
  await captureAndSync(w);
  w.bar.online = false;
  await w.bg.handle({ type: "forget" });
  await w.bg.engine.round();
  const set = await w.bg.handle({ type: "setBar", address: "10.0.4.20", password: "new" });
  assert.equal(set.ok, true);
  assert.equal(set.state.inboxDirty, true);
  w.bar.online = true;
  await settle(w, 2);
  assert.equal(inbox(w)!.thought, null);
  assert.equal(w.storage.state().inboxDirty, false);
});
