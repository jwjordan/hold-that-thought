/**
 * 12. The worker is killed between any two awaits of a round: in-memory objects are dropped and a new worker starts
 * from storage. The thought survives and at most one tab is opened per request.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Deps } from "../src/background/deps.ts";
import { captureAndSync, makeWorld, openPage, type World } from "./fakes.ts";

const hang = <T>(): Promise<T> => new Promise<T>(() => {});

/** Wraps every async dependency; call number `at` never resolves (after or before taking effect). */
function killer(at: number, mode: "before" | "after") {
  let n = 0;
  const state = { killed: false, signal: null as null | (() => void) };
  const killedPromise = new Promise<void>((r) => (state.signal = r));
  const gate = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      if (state.killed) return hang<R>();
      if (n++ === at) {
        state.killed = true;
        state.signal!();
        if (mode === "after") {
          try {
            await fn(...a);
          } catch {
            // the effect may fail; either way the worker is dead
          }
        }
        return hang<R>();
      }
      return fn(...a);
    };
  const wrap = (d: Deps): Deps => ({
    ...d,
    storage: { get: gate((k: string) => d.storage.get(k)), set: gate((i: Record<string, unknown>) => d.storage.set(i)) },
    fetch: gate(d.fetch),
    sessionId: gate(d.sessionId),
    tabs: { get: gate(d.tabs.get), create: gate(d.tabs.create), update: gate(d.tabs.update) },
    windows: {
      get: gate(d.windows.get),
      getLastFocused: gate(d.windows.getLastFocused),
      create: gate(d.windows.create),
      update: gate(d.windows.update),
    },
  });
  return { wrap, state, killedPromise, calls: () => n };
}

async function scenario(at: number, mode: "before" | "after", sourceTab: "closed" | "live") {
  const w: World = makeWorld();
  const tabId = openPage(w);
  const thoughtId = await captureAndSync(w);
  if (sourceTab === "closed") w.browser.tabs.delete(tabId);
  w.actor.pressStart();

  const k = killer(at, mode);
  const dying = w.restartWorker(k.wrap);
  await Promise.race([dying.engine.round().then(() => dying.engine.round()), k.killedPromise]);
  const killed = k.state.killed;

  w.restartWorker(); // fresh worker, same storage, browser and bar
  for (let i = 0; i < 6; i++) {
    await w.bg.engine.round();
    w.actor.step();
  }
  const s = w.storage.state();
  const opened = w.browser.created.length + w.browser.activateCalls.length;
  const heldAfterKill = s.thought !== null;
  assert.ok(w.browser.created.length <= 1, `at=${at} ${mode}: tabs created ${w.browser.created.length}`);
  if (s.thought === null) {
    assert.equal(s.lastResult?.thoughtId, thoughtId, `at=${at} ${mode}: cleared without a result`);
    assert.equal(s.lastResult?.outcome, "reopened");
    assert.ok(opened >= 1);
    assert.deepEqual(w.actor.shown, ["REOPENED"]);
  } else {
    assert.equal(s.thought.thoughtId, thoughtId, `at=${at} ${mode}: thought changed`);
    assert.equal(s.restoring, null);
    assert.equal(w.actor.held, thoughtId);
    assert.ok(!w.actor.shown.includes("REOPENED"));
    // The owner tries again: one more request, at most one more tab.
    const before = w.browser.created.length;
    w.actor.pressStart();
    for (let i = 0; i < 4; i++) {
      await w.bg.engine.round();
      w.actor.step();
    }
    assert.ok(w.browser.created.length - before <= 1);
    assert.equal(w.storage.state().thought, null, `at=${at} ${mode}: second request should succeed`);
    assert.deepEqual(w.actor.shown.filter((x) => x === "REOPENED"), ["REOPENED"]);
  }
  return { killed, heldAfterKill };
}

for (const sourceTab of ["closed", "live"] as const) {
  for (const mode of ["before", "after"] as const) {
    test(`12. kill at every await of a resume round (${mode} the effect, source tab ${sourceTab})`, async () => {
      let points = 0;
      const outcomes = new Set<boolean>();
      for (let at = 0; at < 200; at++) {
        const r = await scenario(at, mode, sourceTab);
        if (!r.killed) break;
        points++;
        outcomes.add(r.heldAfterKill);
      }
      assert.ok(points >= 8, `only ${points} kill points exercised`);
      // Both endings occur: killed mid-restore (answered retry, still held) and recovered as reopened.
      assert.deepEqual([...outcomes].sort(), [false, true]);
    });
  }
}

test("12b. kill at every await of a capture: once acknowledged, the thought survives", async () => {
  for (let at = 0; at < 100; at++) {
    const w = makeWorld();
    openPage(w);
    w.browser.selection = "kept";
    const k = killer(at, "after");
    const dying = w.restartWorker(k.wrap);
    let acknowledged = false;
    await Promise.race([
      dying.handle({ type: "capture" }).then((r) => (acknowledged = r.ok)),
      k.killedPromise,
    ]);
    w.restartWorker();
    for (let i = 0; i < 4; i++) {
      await w.bg.engine.round();
      w.actor.step();
    }
    const s = w.storage.data.size === 0 ? null : w.storage.state();
    if (acknowledged) assert.equal(s?.thought?.cue, "kept");
    if (s?.thought) assert.equal(w.actor.held, s.thought.thoughtId, `at=${at}: bar not synced after restart`);
    if (!k.state.killed) break;
  }
});
