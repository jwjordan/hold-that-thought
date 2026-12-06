import { test } from "node:test";
import assert from "node:assert/strict";
import { initialState, step } from "../src/core/machine.ts";
import { sameView, viewOf } from "../src/core/view.ts";
import type { BarEvent, BarState, Ctx } from "../src/core/types.ts";

const T0 = Date.UTC(2026, 11, 3, 12, 0, 0);
const MIN = 60000;

function ctxAt(now: number, day = "2026-12-03"): Ctx {
  return { now, day, activities: ["Coding", "Email"], appVersion: "1", makeId: () => "id1" };
}
function go(state: BarState, event: BarEvent, now: number): BarState {
  return step(state, event, ctxAt(now)).state;
}

test("ready view", () => {
  const v = viewOf(initialState(ctxAt(T0)), ctxAt(T0));
  assert.deepEqual(v, {
    mode: "ready", linked: false, heldLinked: false, cue: "", activity: "Coding",
    elapsedMin: 0, awayMin: 0, atCap: false, page: 0, statsCount: 0, statsMin: 0,
  });
});

test("held view counts whole minutes", () => {
  const s = go(initialState(ctxAt(T0)), { type: "start" }, T0);
  const v = viewOf(s, ctxAt(T0 + 3 * MIN - 1));
  assert.equal(v.mode, "held");
  assert.equal(v.cue, "Back to: Coding");
  assert.equal(v.elapsedMin, 2);
  assert.equal(v.heldLinked, false);
  assert.equal(viewOf(s, ctxAt(T0 - 5000)).elapsedMin, 0);
});

test("reopened view takes cue and heldLinked from the banner", () => {
  let s = initialState(ctxAt(T0));
  s = go(s, { type: "inbox", doc: { v: 1, seq: 1, thought: { id: "tA", capturedAt: T0, cue: "Q3 plan" }, result: null } }, T0);
  s = go(s, { type: "start" }, T0 + 4 * MIN);
  s = go(s, { type: "inbox", doc: { v: 1, seq: 2, thought: null, result: { thoughtId: "tA", requestId: "id1", outcome: "reopened" } } }, T0 + 4 * MIN + 500);
  const v = viewOf(s, ctxAt(T0 + 4 * MIN + 600));
  assert.equal(v.mode, "reopened");
  assert.equal(v.cue, "Q3 plan");
  assert.equal(v.heldLinked, true);
  assert.equal(v.linked, true);
  assert.equal(v.awayMin, 4);
  assert.equal(v.elapsedMin, 0);
  assert.equal(v.statsCount, 1);
  assert.equal(v.statsMin, 4);
  // A different day shows empty stats even before the rollover tick.
  assert.equal(viewOf(s, ctxAt(T0, "2026-12-04")).statsCount, 0);
});

test("sameView detects any change", () => {
  const s = go(initialState(ctxAt(T0)), { type: "start" }, T0);
  const a = viewOf(s, ctxAt(T0 + 10));
  assert.ok(sameView(a, viewOf(s, ctxAt(T0 + 20))));
  assert.ok(!sameView(a, viewOf(s, ctxAt(T0 + MIN))));
  assert.ok(!sameView(a, { ...a, page: 1 }));
  assert.ok(!sameView(a, { ...a, statsMin: 1 }));
});
