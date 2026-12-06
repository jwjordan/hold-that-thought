import { test } from "node:test";
import assert from "node:assert/strict";
import { STORE_KEY, parsePersisted, serializePersisted, toPersisted } from "../src/core/persist.ts";
import { initialState, step } from "../src/core/machine.ts";
import type { Ctx, Persisted } from "../src/core/types.ts";

const valid: Persisted = {
  v: 1,
  held: { id: "tA", cue: "Reply to Dana", since: 1700000000000, linked: true },
  activity: 2,
  linked: true,
  inboxSeq: 7,
  outSeq: 12,
  dismissedId: "old-1",
  stats: { day: "2026-12-03", count: 3, awayMs: 540000 },
};

function text(patch: Record<string, unknown>): string {
  return JSON.stringify({ ...valid, ...patch });
}

test("store key", () => {
  assert.equal(STORE_KEY, "htt.v1");
});

test("valid data round-trips", () => {
  assert.deepEqual(parsePersisted(serializePersisted(valid)), valid);
  const empty: Persisted = { ...valid, held: null, dismissedId: null, inboxSeq: -1, outSeq: 0, activity: 0 };
  assert.deepEqual(parsePersisted(serializePersisted(empty)), empty);
});

test("toPersisted round-trips a reducer state", () => {
  let n = 0;
  const ctx: Ctx = { now: 1700000000000, day: "2026-12-03", activities: ["A"], appVersion: "1", makeId: () => "x" + ++n };
  const held = step(initialState(ctx), { type: "start" }, ctx).state;
  const data = toPersisted(held);
  assert.deepEqual(parsePersisted(serializePersisted(data)), data);
  assert.equal(data.held?.cue, "Back to: A");
});

test("rejects malformed input without throwing", () => {
  for (const bad of [null, "", "nope", "{", "[]", "null", "42", '"s"', "{}"]) {
    assert.equal(parsePersisted(bad), null, String(bad));
  }
});

test("rejects out-of-range and mistyped fields", () => {
  const cases: Array<Record<string, unknown>> = [
    { v: 2 },
    { v: "1" },
    { activity: -1 },
    { activity: 4 },
    { activity: 1.5 },
    { activity: "1" },
    { linked: "yes" },
    { inboxSeq: -2 },
    { inboxSeq: 1.5 },
    { inboxSeq: null },
    { outSeq: -1 },
    { outSeq: Number.MAX_VALUE * 2 },
    { dismissedId: "" },
    { dismissedId: "has space" },
    { dismissedId: "x".repeat(41) },
    { stats: null },
    { stats: { day: "2026-12-3", count: 0, awayMs: 0 } },
    { stats: { day: "2026-12-03", count: -1, awayMs: 0 } },
    { stats: { day: "2026-12-03", count: 0, awayMs: 0.5 } },
    { stats: { day: "2026-12-03", count: 0 } },
    { held: "x" },
    { held: [] },
    { held: { id: "bad id", cue: "c", since: 1, linked: true } },
    { held: { id: "a", cue: "   ", since: 1, linked: true } },
    { held: { id: "a", cue: 5, since: 1, linked: true } },
    { held: { id: "a", cue: "c", since: -1, linked: true } },
    { held: { id: "a", cue: "c", since: 1, linked: 1 } },
    { held: { id: "a", cue: "c", since: 1 } },
  ];
  for (const patch of cases) {
    assert.equal(parsePersisted(text(patch)), null, JSON.stringify(patch));
  }
  const missing = { ...valid } as Record<string, unknown>;
  delete missing.stats;
  assert.equal(parsePersisted(JSON.stringify(missing)), null);
});

test("sanitizes a stored cue", () => {
  const p = parsePersisted(text({ held: { id: "a", cue: "  two\n linesé ", since: 1, linked: false } }));
  assert.equal(p?.held?.cue, "two lines?");
});
