import assert from "node:assert/strict";
import { test } from "node:test";
import { BADGE_AMBER, BADGE_GREY, BADGE_RED, badgeOf, DEFAULT_TITLE, type Badge } from "../src/background/badge.ts";
import { defaultState, type CompanionState, type ThoughtRecord } from "../src/shared/types.ts";
import { captureAndSync, makeWorld, openPage } from "./fakes.ts";

const record: ThoughtRecord = {
  schemaVersion: 1,
  thoughtId: "t1",
  capturedAt: 1,
  title: "Secret title",
  cue: "secret cue",
  barCue: "secret cue",
  url: "https://example.com/secret",
  tabId: 1,
  windowId: 1,
  browserSessionId: "s",
};

function st(change: Partial<CompanionState>): CompanionState {
  return { ...defaultState(1_750_000_000_000), ...change };
}

test("badgeOf: the table", () => {
  assert.deepEqual(badgeOf(st({})), { text: "", color: BADGE_AMBER, title: DEFAULT_TITLE });
  assert.deepEqual(badgeOf(st({ thought: record, link: { status: "ok", lastOkAt: 1 } })), {
    text: "1",
    color: BADGE_AMBER,
    title: "Holding: on your BUSY Bar",
  });
  assert.deepEqual(badgeOf(st({ thought: record, link: { status: "app-closed", lastOkAt: null } })), {
    text: "1",
    color: BADGE_GREY,
    title: "Holding: open Hold That Thought on the bar",
  });
  for (const status of ["waiting", "unknown"] as const) {
    assert.deepEqual(badgeOf(st({ thought: record, link: { status, lastOkAt: null } })), {
      text: "1",
      color: BADGE_GREY,
      title: "Holding: waiting for the bar",
    });
  }
  assert.deepEqual(badgeOf(st({ thought: record, link: { status: "denied", lastOkAt: null } })), {
    text: "1",
    color: BADGE_GREY,
    title: "Holding: the bar refused the password",
  });
  const pending = badgeOf(st({ thought: record, pending: { ...record, thoughtId: "t2" }, notice: "Already holding" }));
  assert.deepEqual(pending, { text: "?", color: BADGE_AMBER, title: "Keep or replace?" });
  assert.deepEqual(badgeOf(st({ notice: "Only web pages can be held." })), {
    text: "!",
    color: BADGE_RED,
    title: "Only web pages can be held.",
  });
  assert.equal(badgeOf(st({ thought: record, notice: "No tab to hold." })).text, "!", "a refusal shows over a held thought");
  assert.equal(DEFAULT_TITLE, "Hold That Thought");
});

test("badge follows every state change of a real background, and never shows cue, title or URL", async () => {
  const w = makeWorld();
  const shown: Badge[] = [];
  w.restartWorker((d) => ({ ...d, setBadge: (b) => void shown.push(b) }));
  const last = () => shown[shown.length - 1]!;

  await w.bg.refreshBadge();
  assert.deepEqual(last(), { text: "", color: BADGE_AMBER, title: DEFAULT_TITLE });

  // Refused capture: no tab.
  await w.bg.handle({ type: "capture" });
  assert.equal(last().text, "!");
  assert.equal(last().color, BADGE_RED);
  assert.equal(last().title, w.storage.state().notice);

  // Successful capture clears the notice; the bar has no app yet, so grey; then the app answers, amber.
  openPage(w, "https://example.com/private/path", "Private Title");
  w.browser.selection = "private cue";
  await w.bg.handle({ type: "capture" });
  assert.equal(last().text, "1");
  w.bar.online = false;
  await w.bg.engine.round();
  assert.deepEqual(last(), { text: "1", color: BADGE_GREY, title: "Holding: waiting for the bar" });
  w.bar.online = true;
  w.actor.publish();
  await w.bg.engine.round();
  w.actor.step();
  await w.bg.engine.round();
  assert.deepEqual(last(), { text: "1", color: BADGE_AMBER, title: "Holding: on your BUSY Bar" });

  // Second capture waits for Keep or Replace; Keep returns to the held badge.
  openPage(w, "https://example.com/other", "Other Title");
  await w.bg.handle({ type: "capture" });
  assert.deepEqual(last(), { text: "?", color: BADGE_AMBER, title: "Keep or replace?" });
  await w.bg.handle({ type: "keep" });
  assert.equal(last().text, "1");

  await w.bg.handle({ type: "forget" });
  assert.deepEqual(last(), { text: "", color: BADGE_AMBER, title: DEFAULT_TITLE });

  for (let i = 1; i < shown.length; i++) assert.notDeepEqual(shown[i], shown[i - 1], "only changes are pushed");
  for (const b of shown) {
    for (const secret of ["private cue", "Private Title", "example.com", "Other Title", "Quarterly plan"]) {
      assert.ok(!b.title.includes(secret), "tooltip leaked: " + b.title);
    }
  }
});

test("a failing setBadge never breaks a capture", async () => {
  const w = makeWorld();
  w.restartWorker((d) => ({
    ...d,
    setBadge: () => {
      throw new Error("no action api");
    },
  }));
  openPage(w);
  const id = await captureAndSync(w);
  assert.equal(w.storage.state().thought?.thoughtId, id);
  w.restartWorker((d) => ({ ...d, setBadge: async () => Promise.reject(new Error("async failure")) }));
  await w.bg.handle({ type: "forget" });
  assert.equal(w.storage.state().thought, null);
});
