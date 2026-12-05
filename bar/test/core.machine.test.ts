import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BANNER_MS, LED_CAPTURE, MAX_AWAY_MS, RESUME_TIMEOUT_MS, initialState, outboxOf, step, wakeAtOf,
} from "../src/core/machine.ts";
import { viewOf } from "../src/core/view.ts";
import { heldHeader } from "../src/ui/copy.ts";
import { toPersisted } from "../src/core/persist.ts";
import type { BarEvent, BarState, Ctx, Effect, StepResult } from "../src/core/types.ts";
import type { Inbox } from "../shared/protocol.ts";

const T0 = Date.UTC(2026, 11, 3, 12, 0, 0); // a fixed noon
const DAY = "2026-12-03";
const MIN = 60000;

function makeCtx(now = T0, day = DAY, activities: readonly string[] = ["Coding", "Email", "Writing"]): Ctx {
  let n = 0;
  return { now, day, activities, appVersion: "0.1.0", makeId: () => "id" + ++n };
}

/** Runs events at explicit times against one id generator; returns every step result. */
function run(
  events: Array<[number, BarEvent]>,
  opts: { state?: BarState; day?: string; activities?: readonly string[] } = {},
): { results: StepResult[]; state: BarState; ctx: Ctx } {
  const ctx = makeCtx(T0, opts.day ?? DAY, opts.activities);
  let state = opts.state ?? initialState(ctx);
  const results: StepResult[] = [];
  for (const [at, event] of events) {
    ctx.now = at;
    const frozen = JSON.stringify(state);
    const r = step(state, event, ctx);
    assert.equal(JSON.stringify(state), frozen, "step must not mutate its input");
    results.push(r);
    state = r.state;
  }
  return { results, state, ctx };
}

function types(effects: Effect[]): string[] {
  return effects.map((e) => e.type);
}
function outboxes(effects: Effect[]) {
  return effects.flatMap((e) => (e.type === "outbox" ? [e.doc] : []));
}
function inbox(seq: number, thought: Inbox["thought"], result: Inbox["result"] = null): BarEvent {
  return { type: "inbox", doc: { v: 1, seq, thought, result } };
}
const thoughtA = { id: "tA", capturedAt: T0 - 2 * MIN, cue: "Reply to Dana about Q3" };
const thoughtB = { id: "tB", capturedAt: T0 + 10 * MIN, cue: "Review the PR" };
const START: BarEvent = { type: "start" };
const TICK: BarEvent = { type: "tick" };
const DISMISS: BarEvent = { type: "dismiss" };
const BACK: BarEvent = { type: "back" };
const BOOT: BarEvent = { type: "boot", saved: null, inbox: null };

test("scenario 1: standalone hold, 7 minutes, finish, banner, back to ready", () => {
  const { results, state } = run([
    [T0, START],
    [T0 + 30000, TICK],
    [T0 + 7 * MIN, START],
    [T0 + 7 * MIN + 1000, TICK],
    [T0 + 7 * MIN + BANNER_MS, TICK],
  ]);
  const [s1, s2, s3, s4, s5] = results;
  assert.equal(s1.state.mode, "held");
  assert.deepEqual(s1.state.held, { id: "id1", cue: "Back to: Coding", since: T0, linked: false });
  assert.deepEqual(types(s1.effects), ["persist", "outbox"]);
  assert.equal(s1.wakeAt, T0 + MIN);
  assert.deepEqual(s2.effects, []);
  assert.equal(s2.wakeAt, T0 + MIN);
  assert.equal(s3.state.mode, "reopened");
  assert.equal(s3.state.held, null);
  assert.deepEqual(s3.state.banner, { cue: "Back to: Coding", awayMs: 7 * MIN, linked: false, until: T0 + 7 * MIN + BANNER_MS });
  assert.deepEqual(s3.state.stats, { day: DAY, count: 1, awayMs: 7 * MIN });
  assert.deepEqual(types(s3.effects), ["persist", "outbox"]);
  assert.equal(s3.wakeAt, T0 + 7 * MIN + BANNER_MS);
  assert.equal(s4.state.mode, "reopened");
  assert.deepEqual(s4.effects, []);
  assert.equal(s5.state.mode, "ready");
  assert.equal(s5.state.banner, null);
  assert.deepEqual(s5.effects, []);
  const midnight = new Date(2026, 11, 4).getTime();
  assert.equal(s5.wakeAt, midnight);
  assert.deepEqual(state.stats, { day: DAY, count: 1, awayMs: 7 * MIN });
});

test("wakeAt is null with nothing pending", () => {
  const { results } = run([[T0, BOOT]]);
  assert.equal(results[0].wakeAt, null);
});

test("scenario 2: linked capture and resume", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 2000, inbox(2, null, { thoughtId: "tA", requestId: "id1", outcome: "reopened" })],
  ]);
  const [cap, res, done] = results;
  assert.equal(cap.state.mode, "held");
  assert.deepEqual(cap.state.held, { id: "tA", cue: thoughtA.cue, since: thoughtA.capturedAt, linked: true });
  assert.equal(cap.state.linked, true);
  assert.deepEqual(types(cap.effects), ["led", "persist", "outbox"]);
  assert.deepEqual(cap.effects[0], { type: "led", color: LED_CAPTURE });
  assert.equal(outboxes(cap.effects)[0].heldId, "tA");
  assert.equal(outboxes(cap.effects)[0].seenSeq, 1);

  assert.equal(res.state.mode, "resuming");
  assert.deepEqual(res.state.request, { requestId: "id1", sentAt: T0 + 1000 });
  assert.deepEqual(types(res.effects), ["outbox"]);
  assert.deepEqual(outboxes(res.effects)[0].resume, { thoughtId: "tA", requestId: "id1", at: T0 + 1000 });
  assert.equal(res.wakeAt, T0 + 1000 + RESUME_TIMEOUT_MS);

  assert.equal(done.state.mode, "reopened");
  assert.equal(done.state.held, null);
  assert.equal(done.state.request, null);
  assert.deepEqual(done.state.banner, { cue: thoughtA.cue, awayMs: 2 * MIN + 2000, linked: true, until: T0 + 2000 + BANNER_MS });
  assert.deepEqual(done.state.stats, { day: DAY, count: 1, awayMs: 2 * MIN + 2000 });
  assert.deepEqual(types(done.effects), ["persist", "outbox"]);
  assert.deepEqual(outboxes(done.effects)[0], { v: 1, seq: 3, app: "0.1.0", open: true, seenSeq: 2, heldId: null, dismissedId: null, resume: null });
});

test("scenario 3: double Start while resuming sends no second request", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 1500, START],
  ]);
  assert.deepEqual(results[2].effects, []);
  assert.deepEqual(results[2].state.request, { requestId: "id1", sentAt: T0 + 1000 });
});

test("scenario 4: timeout to retry, then Start sends a new requestId", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 1000 + RESUME_TIMEOUT_MS - 1, TICK],
    [T0 + 1000 + RESUME_TIMEOUT_MS, TICK],
    [T0 + 9000, START],
  ]);
  assert.equal(results[2].state.mode, "resuming");
  assert.deepEqual(results[2].effects, []);
  const timedOut = results[3];
  assert.equal(timedOut.state.mode, "retry");
  assert.deepEqual(timedOut.state.request, { requestId: "id1", sentAt: T0 + 1000 });
  assert.ok(!types(timedOut.effects).includes("persist"));
  // The pending request leaves the derived document, so the outbox is rewritten without it.
  assert.deepEqual(types(timedOut.effects), ["outbox"]);
  assert.equal(outboxes(timedOut.effects)[0].resume, null);
  const again = results[4];
  assert.equal(again.state.mode, "resuming");
  assert.deepEqual(again.state.request, { requestId: "id2", sentAt: T0 + 9000 });
  assert.deepEqual(outboxes(again.effects)[0].resume, { thoughtId: "tA", requestId: "id2", at: T0 + 9000 });
});

test("rule 4: a retry result for the current request moves resuming to retry", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 2000, inbox(2, thoughtA, { thoughtId: "tA", requestId: "id1", outcome: "retry" })],
  ]);
  const r = results[2];
  assert.equal(r.state.mode, "retry");
  assert.deepEqual(r.state.held?.id, "tA");
  assert.ok(!types(r.effects).includes("persist"));
  assert.deepEqual(outboxes(r.effects)[0], { v: 1, seq: 3, app: "0.1.0", open: true, seenSeq: 2, heldId: "tA", dismissedId: null, resume: null });
});

test("scenario 5: lost acknowledgement still ends in reopened, counted once", () => {
  const { results, state } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 1000 + RESUME_TIMEOUT_MS, TICK],
    [T0 + 8000, inbox(2, null, { thoughtId: "tA", requestId: "id1", outcome: "reopened" })],
    [T0 + 8500, inbox(2, null, { thoughtId: "tA", requestId: "id1", outcome: "reopened" })],
  ]);
  assert.equal(results[2].state.mode, "retry");
  assert.equal(results[3].state.mode, "reopened");
  assert.equal(results[3].state.stats.count, 1);
  assert.deepEqual(results[4].effects, []);
  assert.equal(state.stats.count, 1);
});

test("scenario 6: a retry result for an old requestId is ignored", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 1000 + RESUME_TIMEOUT_MS, TICK],
    [T0 + 9000, START],
    [T0 + 9500, inbox(2, thoughtA, { thoughtId: "tA", requestId: "id1", outcome: "retry" })],
  ]);
  const r = results[4];
  assert.equal(r.state.mode, "resuming");
  assert.deepEqual(r.state.request, { requestId: "id2", sentAt: T0 + 9000 });
  // Only seenSeq changed.
  assert.deepEqual(outboxes(r.effects).map((d) => d.seenSeq), [2]);
  assert.deepEqual(outboxes(r.effects)[0].resume, { thoughtId: "tA", requestId: "id2", at: T0 + 9000 });
});

test("rule 5: a result naming another thought is ignored", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 2000, inbox(1, thoughtA, { thoughtId: "tX", requestId: "id1", outcome: "retry" })],
    [T0 + 3000, inbox(1, thoughtA, { thoughtId: "tA", requestId: "id1", outcome: "reopened" })],
  ]);
  assert.equal(results[2].state.mode, "resuming");
  assert.deepEqual(results[2].effects, []);
  // A reopened result while the computer still holds the thought is not an acknowledgement.
  assert.equal(results[3].state.mode, "resuming");
  assert.deepEqual(results[3].effects, []);
});

test("rule 2: thought cleared without a reopened result goes to ready silently", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, inbox(2, null, { thoughtId: "tOther", requestId: "r1", outcome: "reopened" })],
  ]);
  const r = results[1];
  assert.equal(r.state.mode, "ready");
  assert.equal(r.state.held, null);
  assert.equal(r.state.banner, null);
  assert.equal(r.state.stats.count, 0);
  assert.deepEqual(types(r.effects), ["persist", "outbox"]);
});

test("scenario 7: dismiss a linked thought; same inbox does not bring it back; new id is adopted", () => {
  const capture = inbox(1, thoughtA);
  const { results } = run([
    [T0, capture],
    [T0 + 1000, DISMISS],
    [T0 + 2000, capture],
    [T0 + 3000, inbox(2, thoughtB)],
  ]);
  const d = results[1];
  assert.equal(d.state.mode, "ready");
  assert.equal(d.state.held, null);
  assert.equal(d.state.dismissedId, "tA");
  assert.deepEqual(types(d.effects), ["persist", "outbox"]);
  assert.equal(outboxes(d.effects)[0].heldId, null);
  assert.equal(d.state.stats.count, 0);
  assert.equal(results[2].state.held, null);
  assert.deepEqual(results[2].effects, []);
  const b = results[3];
  assert.equal(b.state.held?.id, "tB");
  assert.equal(b.state.dismissedId, null);
  assert.deepEqual(types(b.effects), ["led", "persist", "outbox"]);
});

test("dismiss works from resuming and retry, and does nothing in ready or reopened", () => {
  const fromResuming = run([[T0, inbox(1, thoughtA)], [T0 + 1, START], [T0 + 2, DISMISS]]).results[2];
  assert.equal(fromResuming.state.mode, "ready");
  assert.equal(fromResuming.state.request, null);
  assert.deepEqual(outboxes(fromResuming.effects)[0].resume, null);
  const fromRetry = run([
    [T0, inbox(1, thoughtA)], [T0 + 1, START], [T0 + 1 + RESUME_TIMEOUT_MS, TICK], [T0 + 7000, DISMISS],
  ]).results[3];
  assert.equal(fromRetry.state.mode, "ready");
  assert.equal(fromRetry.state.dismissedId, "tA");
  const standalone = run([[T0, START], [T0 + 1000, DISMISS]]).results[1];
  assert.equal(standalone.state.mode, "ready");
  assert.equal(standalone.state.dismissedId, null);
  assert.equal(standalone.state.stats.count, 0);
  assert.deepEqual(types(standalone.effects), ["persist", "outbox"]);
  assert.deepEqual(run([[T0, DISMISS]]).results[0].effects, []);
  const reopened = run([[T0, START], [T0 + MIN, START], [T0 + MIN + 1, DISMISS]]).results[2];
  assert.equal(reopened.state.mode, "reopened");
  assert.deepEqual(reopened.effects, []);
});

test("scenario 8: a second capture with a different id replaces the first", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 2000, inbox(2, thoughtB)],
  ]);
  const r = results[2];
  assert.equal(r.state.mode, "held");
  // thoughtB's capture time is in the bar's future, so it starts now (fix 1).
  assert.deepEqual(r.state.held, { id: "tB", cue: thoughtB.cue, since: T0 + 2000, linked: true });
  assert.equal(r.state.request, null);
  assert.equal(r.state.page, 0);
  assert.equal(r.state.stats.count, 0);
  assert.deepEqual(types(r.effects), ["led", "persist", "outbox"]);
});

test("rule 3: a capture replaces a standalone hold without counting it; rule 6: inbox never clears it", () => {
  const { results } = run([
    [T0, START],
    [T0 + 1000, inbox(1, null, null)],
    [T0 + 2000, inbox(2, thoughtA)],
  ]);
  assert.equal(results[1].state.mode, "held");
  assert.equal(results[1].state.held?.id, "id1");
  assert.ok(!types(results[1].effects).includes("persist"));
  assert.equal(results[2].state.held?.id, "tA");
  assert.equal(results[2].state.stats.count, 0);
});

test("a capture during the banner replaces it", () => {
  const { results } = run([[T0, START], [T0 + MIN, START], [T0 + MIN + 100, inbox(1, thoughtA)]]);
  assert.equal(results[2].state.mode, "held");
  assert.equal(results[2].state.banner, null);
});

test("scenario 9: restart with a held linked thought", () => {
  const first = run([[T0, inbox(4, thoughtA)]]);
  const saved = toPersisted(first.state);

  const kept = run([[T0 + MIN, { type: "boot", saved, inbox: null }]]).results[0];
  assert.equal(kept.state.mode, "held");
  assert.equal(kept.state.held?.cue, thoughtA.cue);
  assert.equal(kept.state.request, null);
  assert.deepEqual(types(kept.effects), ["outbox"]);
  assert.deepEqual(outboxes(kept.effects)[0], { v: 1, seq: 2, app: "0.1.0", open: true, seenSeq: 4, heldId: "tA", dismissedId: null, resume: null });

  const cleared = run([[T0 + MIN, { type: "boot", saved, inbox: { v: 1, seq: 5, thought: null, result: null } }]])
    .results[0];
  assert.equal(cleared.state.mode, "ready");
  assert.equal(cleared.state.held, null);
  assert.deepEqual(types(cleared.effects), ["persist", "outbox"]);
  assert.equal(outboxes(cleared.effects).length, 1);
  assert.deepEqual(outboxes(cleared.effects)[0], { v: 1, seq: 2, app: "0.1.0", open: true, seenSeq: 5, heldId: null, dismissedId: null, resume: null });
});

test("a first inbox after boot gets the boot treatment: a restore while the app was closed is cleared, not counted", () => {
  const first = run([[T0, inbox(4, thoughtA)]]);
  const saved = toPersisted(first.state);
  const reopened = { thoughtId: "tA", requestId: "r1", outcome: "reopened" as const };
  const late: BarEvent = { type: "inbox", doc: { v: 1, seq: 5, thought: null, result: reopened }, first: true };
  const silent = run([[T0 + MIN, { type: "boot", saved, inbox: null }], [T0 + 2 * MIN, late]]).state;
  assert.equal(silent.mode, "ready");
  assert.equal(silent.banner, null);
  assert.equal(silent.stats.count, 0);

  // The same document as an ordinary poll (not the first since start) shows REOPENED and counts.
  const shown = run([[T0 + MIN, { type: "boot", saved, inbox: null }], [T0 + 2 * MIN, inbox(5, null, reopened)]]).state;
  assert.equal(shown.mode, "reopened");
  assert.equal(shown.stats.count, 1);
});

test("a clock step while held: the away time is capped at 24 hours for the view, the stats and the wake", () => {
  assert.equal(MAX_AWAY_MS, 24 * 60 * MIN);
  const unset = Date.UTC(1970, 0, 2); // the bar's clock before it is set
  const held = run([[unset, inbox(4, { ...thoughtA, capturedAt: T0 })]]).state;
  assert.equal(held.held?.since, unset, "adopted in the bar's past clock");
  const ctx = makeCtx(T0);
  const view = viewOf(held, ctx);
  assert.equal(view.elapsedMin, 24 * 60);
  assert.equal(view.atCap, true);
  assert.equal(heldHeader(view.elapsedMin, view.atCap), "HELD  OVER 24 H");
  assert.equal(wakeAtOf(held, T0), null, "no minute wake: the capped header does not change");
  const done = run([[T0, inbox(5, null, { thoughtId: "tA", requestId: "r1", outcome: "reopened" })]], { state: held }).state;
  assert.deepEqual(done.stats, { day: DAY, count: 1, awayMs: MAX_AWAY_MS });
  assert.equal(done.banner?.awayMs, MAX_AWAY_MS);

  const recent = run([[T0, inbox(4, thoughtA)]]).state;
  assert.equal(viewOf(recent, makeCtx(T0 + 5 * MIN)).elapsedMin, 7, "an ordinary hold is unchanged");
});

test("boot without saved state starts ready and always writes the outbox", () => {
  const r = run([[T0, BOOT]]).results[0];
  assert.equal(r.state.mode, "ready");
  assert.deepEqual(types(r.effects), ["outbox"]);
  assert.deepEqual(outboxes(r.effects)[0], { v: 1, seq: 1, app: "0.1.0", open: true, seenSeq: 0, heldId: null, dismissedId: null, resume: null });
});

test("boot clamps the activity when settings shrank", () => {
  const ctx = makeCtx();
  const saved = { ...toPersisted(initialState(ctx)), activity: 3 };
  const r = run([[T0, { type: "boot", saved, inbox: null }]], { activities: ["Only"] }).results[0];
  assert.equal(r.state.activity, 0);
  // Back persists the clamped value.
  const back = step(r.state, BACK, makeCtx(T0, DAY, ["Only"]));
  assert.deepEqual(types(back.effects), ["persist", "outbox", "quit"]);
});

test("scenario 10: day rollover resets the stats", () => {
  const { state } = run([[T0, START], [T0 + 5 * MIN, START]]);
  assert.equal(state.stats.count, 1);
  const ctx = makeCtx(T0 + 24 * 3600000, "2026-12-04");
  const r = step(state, TICK, ctx);
  assert.deepEqual(r.state.stats, { day: "2026-12-04", count: 0, awayMs: 0 });
  assert.equal(r.state.mode, "ready");
  assert.ok(!types(r.effects).includes("persist"));
  // Rollover then counting on the new day.
  const held = step(r.state, START, ctx);
  const done = step(held.state, START, { ...ctx, now: ctx.now + 2 * MIN });
  assert.deepEqual(done.state.stats, { day: "2026-12-04", count: 1, awayMs: 2 * MIN });
});

test("scenario 11: outbox effects follow the derived document; seenSeq follows inboxSeq", () => {
  const { results } = run([
    [T0, BOOT],
    [T0 + 1, inbox(0, null)],        // seenSeq stays 0 (max(-1,0) == 0): no outbox
    [T0 + 2, inbox(3, null)],        // seenSeq 3: outbox
    [T0 + 3, inbox(3, null)],        // nothing changed
    [T0 + 4, inbox(1, null)],        // lower seq accepted: outbox with seenSeq 1
    [T0 + 5, { type: "wheel", delta: 1, pageCount: 1 }],  // activity is not in the document
    [T0 + 6, TICK],
  ]);
  const counts = results.map((r) => outboxes(r.effects).length);
  assert.deepEqual(counts, [1, 0, 1, 0, 1, 0, 0]);
  assert.equal(results[1].state.inboxSeq, 0);
  assert.equal(results[2].state.inboxSeq, 3);
  assert.equal(outboxes(results[2].effects)[0].seenSeq, 3);
  assert.equal(results[4].state.inboxSeq, 1);
  assert.equal(outboxes(results[4].effects)[0].seenSeq, 1);
  assert.deepEqual(results.map((r) => r.state.outSeq), [1, 1, 2, 2, 3, 3, 3]);
  assert.deepEqual(outboxes(results[4].effects)[0].seq, 3);
  assert.equal(results[1].state.linked, true);
});

test("outboxOf derives the document from the state without bumping seq", () => {
  const { state, ctx } = run([[T0, inbox(2, thoughtA)], [T0 + 10, START]]);
  assert.deepEqual(outboxOf(state, ctx), {
    v: 1, seq: state.outSeq, app: "0.1.0", open: true, seenSeq: 2, heldId: "tA", dismissedId: null,
    resume: { thoughtId: "tA", requestId: "id1", at: T0 + 10 },
  });
  assert.equal(outboxOf(initialState(ctx), ctx).seenSeq, 0);
});

test("start in reopened goes to ready without a new hold", () => {
  const r = run([[T0, START], [T0 + MIN, START], [T0 + MIN + 10, START]]).results[2];
  assert.equal(r.state.mode, "ready");
  assert.equal(r.state.held, null);
  assert.equal(r.state.banner, null);
  assert.deepEqual(r.effects, []);
});

test("wheel: activity wraps in ready, page clamps while held, reopened returns to ready", () => {
  const w = (delta: 1 | -1, pageCount = 1): BarEvent => ({ type: "wheel", delta, pageCount });
  const ready = run([[T0, w(-1)], [T0, w(1)], [T0, w(1)], [T0, w(1)]]).results;
  assert.deepEqual(ready.map((r) => r.state.activity), [2, 0, 1, 2]);
  assert.ok(ready.every((r) => r.effects.length === 0));

  const held = run([[T0, START], [T0, w(1, 3)], [T0, w(1, 3)], [T0, w(1, 3)], [T0, w(-1, 3)], [T0, w(-1, 0)]]).results;
  assert.deepEqual(held.slice(1).map((r) => r.state.page), [1, 2, 2, 1, 0]);
  assert.ok(held.slice(1).every((r) => r.effects.length === 0));
  assert.equal(held[5].state.mode, "held");

  const reopened = run([[T0, START], [T0 + MIN, START], [T0 + MIN + 1, w(1)]]).results[2];
  assert.equal(reopened.state.mode, "ready");
  assert.equal(reopened.state.activity, 0);
  assert.equal(reopened.state.banner, null);
});

test("the held activity labels the standalone cue", () => {
  const r = run([[T0, { type: "wheel", delta: 1, pageCount: 1 }], [T0 + 1, START]]).results[1];
  assert.equal(r.state.held?.cue, "Back to: Email");
  assert.equal(r.state.savedActivity, 1);
  const persisted = r.effects.find((e) => e.type === "persist");
  assert.equal(persisted?.type === "persist" ? persisted.data.activity : -1, 1);
});

test("back: quits, persisting only when the activity changed; held thought stays", () => {
  const plain = run([[T0, BACK]]).results[0];
  assert.deepEqual(types(plain.effects), ["outbox", "quit"]);
  const moved = run([[T0, { type: "wheel", delta: 1, pageCount: 1 }], [T0 + 1, BACK]]).results[1];
  assert.deepEqual(types(moved.effects), ["persist", "outbox", "quit"]);
  assert.equal(moved.state.activity, 1);
  const held = run([[T0, START], [T0 + 1, BACK]]).results[1];
  assert.deepEqual(types(held.effects), ["outbox", "quit"]);
  assert.equal(held.state.mode, "held");
  assert.equal(held.state.held?.id, "id1");
});

test("back writes the closing document: open false, everything else as derived, before quit", () => {
  const { results, state } = run([[T0, BOOT], [T0 + 1, inbox(4, thoughtA)], [T0 + 2, BACK]]);
  const back = results[2];
  const docs = outboxes(back.effects);
  assert.equal(docs.length, 1);
  assert.deepEqual(docs[0], {
    v: 1, seq: 3, app: "0.1.0", open: false, seenSeq: 4, heldId: "tA", dismissedId: null, resume: null,
  });
  assert.equal(state.outSeq, 3);
  assert.equal(types(back.effects)[back.effects.length - 1], "quit");
  // A dismissed thought is still named in the closing document.
  const dismissed = run([[T0, inbox(1, thoughtA)], [T0 + 1, DISMISS], [T0 + 2, BACK]]).results[2];
  assert.deepEqual(outboxes(dismissed.effects).map((d) => [d.open, d.dismissedId, d.heldId]), [[false, "tA", null]]);
});

test("open is true in every outbox emitted by any event other than back", () => {
  const { results } = run([
    [T0, BOOT],
    [T0 + 1, inbox(1, thoughtA)],
    [T0 + 2, START],
    [T0 + 3, TICK],
    [T0 + 4, inbox(2, thoughtA, { thoughtId: "tA", requestId: "id1", outcome: "retry" })],
    [T0 + 5, DISMISS],
    [T0 + 6, inbox(3, null)],
    [T0 + 7, inbox(4, thoughtB)],
    [T0 + 8, START],
    [T0 + 9, inbox(5, null, { thoughtId: "tB", requestId: "id2", outcome: "reopened" })],
    [T0 + 10, START],
    [T0 + 11 + RESUME_TIMEOUT_MS, TICK],
    [T0 + 12 + RESUME_TIMEOUT_MS, START],
  ]);
  const docs = results.flatMap((r) => outboxes(r.effects));
  assert.ok(docs.length >= 8, "the run emitted documents (" + docs.length + ")");
  assert.ok(docs.every((d) => d.open === true));
  const booted = run([[T0, { type: "boot", saved: null, inbox: { v: 1, seq: 1, thought: thoughtA, result: null } }]]);
  assert.equal(outboxes(booted.results[0].effects)[0].open, true);
});

test("dismissedId appears in the outbox after a dismiss, persists across a restart, clears on adopting another", () => {
  const { results, state } = run([[T0, inbox(1, thoughtA)], [T0 + 1, DISMISS]]);
  const d = outboxes(results[1].effects)[0];
  assert.equal(d.dismissedId, "tA");
  assert.equal(d.heldId, null);
  // The same inbox (thought cleared by the computer later) keeps it.
  const cleared = step(state, inbox(2, null), makeCtx(T0 + 2));
  assert.equal(outboxes(cleared.effects)[0].dismissedId, "tA");

  const saved = toPersisted(cleared.state);
  const boot = run([[T0 + MIN, { type: "boot", saved, inbox: null }]]).results[0];
  assert.equal(outboxes(boot.effects)[0].dismissedId, "tA");
  assert.equal(outboxes(boot.effects)[0].open, true);
  const bootSame = run([[T0 + MIN, { type: "boot", saved: toPersisted(state), inbox: { v: 1, seq: 1, thought: thoughtA, result: null } }]]).results[0];
  assert.equal(bootSame.state.held, null, "the dismissed thought is not adopted again after a restart");
  assert.equal(outboxes(bootSame.effects)[0].dismissedId, "tA");

  const adopted = step(boot.state, inbox(3, thoughtB), makeCtx(T0 + 2 * MIN));
  assert.equal(outboxes(adopted.effects)[0].dismissedId, null);
  assert.equal(outboxes(adopted.effects)[0].heldId, "tB");
});

test("activity is clamped when the activity list shrinks", () => {
  const big = run([[T0, { type: "wheel", delta: -1, pageCount: 1 }]]);
  assert.equal(big.state.activity, 2);
  const r = step(big.state, TICK, makeCtx(T0, DAY, ["A", "B"]));
  assert.equal(r.state.activity, 1);
});

test("held wakeAt is the next whole minute of elapsed time", () => {
  const { results } = run([[T0, inbox(1, thoughtA)], [T0 + 30000, TICK]]);
  // thoughtA was captured 2 minutes before T0.
  assert.equal(results[0].wakeAt, thoughtA.capturedAt + 3 * MIN);
  assert.equal(results[1].wakeAt, thoughtA.capturedAt + 3 * MIN);
  // A capture stamped in the future (clock skew) starts now, so the wake is a minute away (fix 1).
  const skew = run([[T0, inbox(1, thoughtB)]]).results[0];
  assert.equal(skew.wakeAt, T0 + MIN);
});

test("scenario 13: no persist on tick, wheel while held, or the resume request", () => {
  const w: BarEvent = { type: "wheel", delta: 1, pageCount: 4 };
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1, w],
    [T0 + 2, TICK],
    [T0 + 3, START],
    [T0 + 4, w],
    [T0 + 5, TICK],
    [T0 + 5 + RESUME_TIMEOUT_MS, TICK],
    [T0 + 7000, w],
    [T0 + 7001, START],
  ]);
  for (const r of results.slice(1)) assert.ok(!types(r.effects).includes("persist"));
});

test("fix 1: a capture time in the bar's future is clamped to now, so elapsed time and the wake are sane", () => {
  const future = { id: "tF", capturedAt: T0 + 365 * 24 * 60 * MIN, cue: "Far future" };
  const r = run([[T0, inbox(1, future)]]).results[0];
  assert.equal(r.state.held?.since, T0);
  assert.equal(r.wakeAt, T0 + MIN);
  // A capture time in the past is kept.
  assert.equal(run([[T0, inbox(1, thoughtA)]]).results[0].state.held?.since, thoughtA.capturedAt);
});

test("fix 2: a capture replacing a standalone hold keeps the earlier start; linked replacing linked does not", () => {
  const later = { id: "tL", capturedAt: T0 + 3 * MIN, cue: "Captured after Start" };
  const r = run([[T0, START], [T0 + 5 * MIN, inbox(1, later)]]).results[1];
  assert.deepEqual(r.state.held, { id: "tL", cue: later.cue, since: T0, linked: true });
  assert.equal(r.state.stats.count, 0);
  // Captured before the standalone hold began: the capture time is the earlier one.
  const earlier = run([[T0, START], [T0 + MIN, inbox(1, thoughtA)]]).results[1];
  assert.equal(earlier.state.held?.since, thoughtA.capturedAt);
  // Linked replacing linked takes its own capture time.
  const linked = run([[T0, inbox(1, thoughtA)], [T0 + 5 * MIN, inbox(2, later)]]).results[1];
  assert.equal(linked.state.held?.since, later.capturedAt);
  // Finished once, with the whole interruption counted.
  const done = run([[T0, START], [T0 + 5 * MIN, inbox(1, later)], [T0 + 7 * MIN, inbox(2, null, { thoughtId: "tL", requestId: "x", outcome: "reopened" })]]);
  assert.deepEqual(done.state.stats, { day: DAY, count: 1, awayMs: 7 * MIN });
});

test("fix 4: at boot, a saved linked thought restored while the app was closed goes to ready silently", () => {
  const saved = toPersisted(run([[T0, inbox(4, thoughtA)]]).state);
  const doc: Inbox = { v: 1, seq: 5, thought: null, result: { thoughtId: "tA", requestId: "r1", outcome: "reopened" } };
  const r = run([[T0 + MIN, { type: "boot", saved, inbox: doc }]]).results[0];
  assert.equal(r.state.mode, "ready");
  assert.equal(r.state.held, null);
  assert.equal(r.state.banner, null);
  assert.deepEqual(r.state.stats, { day: DAY, count: 0, awayMs: 0 });
  assert.deepEqual(types(r.effects), ["persist", "outbox"]);
  // While running, the same inbox still shows the banner and counts it.
  const live = run([[T0, inbox(4, thoughtA)], [T0 + MIN, { type: "inbox", doc }]]).results[1];
  assert.equal(live.state.mode, "reopened");
  assert.equal(live.state.stats.count, 1);
});

test("fix 5: the closing document cancels a resume request in flight", () => {
  const r = run([[T0, inbox(1, thoughtA)], [T0 + 1, START], [T0 + 2, BACK]]).results[2];
  const docs = outboxes(r.effects);
  assert.equal(docs.length, 1);
  assert.equal(docs[0]!.open, false);
  assert.equal(docs[0]!.resume, null);
});

// A reopen result for the held thought arriving with a newly promoted thought: the held one is counted once.
const atSwap = T0 + 20 * MIN;
const reopenedA = { thoughtId: "tA", requestId: "id1", outcome: "reopened" as const };

test("adopt with a reopened result for the held thought counts it once and shows the new cue", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [atSwap, inbox(2, thoughtB, reopenedA)],
  ]);
  assert.deepEqual(results[1].state.stats, { day: DAY, count: 0, awayMs: 0 });
  const r = results[2];
  assert.deepEqual(r.state.stats, { day: DAY, count: 1, awayMs: atSwap - thoughtA.capturedAt });
  assert.equal(r.state.mode, "held");
  assert.equal(r.state.held?.id, "tB");
  assert.equal(r.state.page, 0);
  assert.equal(r.state.request, null);
  assert.equal(r.state.banner, null);
  assert.deepEqual(types(r.effects), ["led", "persist", "outbox"]);
  const persisted = r.effects.find((e) => e.type === "persist");
  assert.deepEqual(persisted?.type === "persist" ? persisted.data.stats : null, { day: DAY, count: 1, awayMs: atSwap - thoughtA.capturedAt });
  assert.equal(outboxes(r.effects)[0].heldId, "tB");
});

test("adopt with a reopened result at boot does not count the held thought", () => {
  const first = run([[T0, inbox(1, thoughtA)], [T0 + 1000, START]]);
  const saved = toPersisted(first.state);
  const { results } = run([[atSwap, { type: "boot", saved, inbox: { v: 1, seq: 2, thought: thoughtB, result: reopenedA } }]]);
  assert.equal(results[0].state.held?.id, "tB");
  assert.deepEqual(results[0].state.stats, { day: DAY, count: 0, awayMs: 0 });
});

test("adopt with a reopened result naming another thought does not count the held thought", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [atSwap, inbox(2, thoughtB, { thoughtId: "tOther", requestId: "id1", outcome: "reopened" })],
  ]);
  assert.equal(results[2].state.held?.id, "tB");
  assert.deepEqual(results[2].state.stats, { day: DAY, count: 0, awayMs: 0 });
});

test("adopt with a retry result for the held thought does not count it", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [atSwap, inbox(2, thoughtB, { thoughtId: "tA", requestId: "id1", outcome: "retry" })],
  ]);
  assert.equal(results[2].state.held?.id, "tB");
  assert.deepEqual(results[2].state.stats, { day: DAY, count: 0, awayMs: 0 });
});

test("adopt with a reopened result naming a standalone held thought does not count it", () => {
  const { results } = run([
    [T0, START],
    [atSwap, inbox(1, thoughtB, { thoughtId: "id1", requestId: "x", outcome: "reopened" })],
  ]);
  assert.equal(results[0].state.held?.id, "id1");
  assert.equal(results[1].state.held?.id, "tB");
  assert.deepEqual(results[1].state.stats, { day: DAY, count: 0, awayMs: 0 });
});

test("a hold reaching the 24-hour cap: one wake to show OVER 24 H, then no minute wakes", () => {
  const held = run([[T0, inbox(4, { ...thoughtA, capturedAt: T0 })]]).state;
  assert.equal(held.held?.since, T0);
  assert.equal(wakeAtOf(held, T0 + MAX_AWAY_MS - 30_000), T0 + MAX_AWAY_MS, "the minute that reaches the cap");
  assert.equal(viewOf(held, makeCtx(T0 + MAX_AWAY_MS - 30_000)).atCap, false);
  assert.equal(viewOf(held, makeCtx(T0 + MAX_AWAY_MS)).atCap, true);
  assert.equal(wakeAtOf(held, T0 + MAX_AWAY_MS + 30_000), null, "no purposeless wake after the cap");
  assert.equal(wakeAtOf(held, T0 + MAX_AWAY_MS), null);
});

test("a first document after Start in this run is the answer to that press: REOPENED shows and counts", () => {
  const saved = toPersisted(run([[T0, inbox(4, thoughtA)]]).state);
  const r = run([[T0 + MIN, { type: "boot", saved, inbox: null }], [T0 + MIN + 1000, START]]);
  assert.equal(r.state.mode, "resuming");
  const requestId = r.state.request?.requestId as string;
  const reopened = { thoughtId: "tA", requestId, outcome: "reopened" as const };
  const late: BarEvent = { type: "inbox", doc: { v: 1, seq: 5, thought: null, result: reopened }, first: true };
  const after = run([[T0 + MIN + 2000, late]], { state: r.state }).state;
  assert.equal(after.mode, "reopened");
  assert.equal(after.stats.count, 1);
  assert.equal(after.banner?.cue, thoughtA.cue);
});

test("a first document with a stale result from an earlier run, while this run's request is pending: silent, not counted", () => {
  const saved = toPersisted(run([[T0, inbox(4, thoughtA)]]).state);
  const r = run([[T0 + MIN, { type: "boot", saved, inbox: null }], [T0 + MIN + 1000, START]]);
  assert.equal(r.state.mode, "resuming");
  const stale = { thoughtId: "tA", requestId: "earlier-run", outcome: "reopened" as const };
  const late: BarEvent = { type: "inbox", doc: { v: 1, seq: 5, thought: null, result: stale }, first: true };
  const after = run([[T0 + MIN + 2000, late]], { state: r.state }).state;
  assert.equal(after.mode, "ready");
  assert.equal(after.banner, null);
  assert.equal(after.stats.count, 0);
});

test("G1a item 1: an inbox event after the resume deadline, before the tick, still ends in retry", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    // Same thought, no result: no news except seq, arriving after the deadline and before the wake.
    [T0 + 1000 + RESUME_TIMEOUT_MS, inbox(2, thoughtA)],
  ]);
  const r = results[2];
  assert.equal(r.state.mode, "retry");
  assert.ok(!types(r.effects).includes("persist"));
  // One outbox: the request left the derived document and seenSeq moved.
  assert.deepEqual(types(r.effects), ["outbox"]);
  assert.equal(outboxes(r.effects)[0].resume, null);
  assert.equal(outboxes(r.effects)[0].seenSeq, 2);
  // The expired deadline is gone from the wake; the next one is the held header's minute boundary.
  assert.equal(r.wakeAt, T0 + MIN);
});

test("G1a item 1: a reopened answer arriving after the deadline, before the tick, ends in reopened and counts once", () => {
  const answer = inbox(2, null, { thoughtId: "tA", requestId: "id1", outcome: "reopened" });
  const { results, state } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 1000 + RESUME_TIMEOUT_MS + 5, answer],
    [T0 + 1000 + RESUME_TIMEOUT_MS + 500, answer],
  ]);
  assert.equal(results[2].state.mode, "reopened");
  assert.deepEqual(types(results[2].effects), ["persist", "outbox"]);
  assert.deepEqual(results[3].effects, []);
  assert.equal(state.stats.count, 1);
});

test("G1a item 1: Start after the deadline, before the tick, acts as Start in retry: a new request id", () => {
  const { results } = run([
    [T0, inbox(1, thoughtA)],
    [T0 + 1000, START],
    [T0 + 1000 + RESUME_TIMEOUT_MS + 5, START],
  ]);
  const r = results[2];
  assert.equal(r.state.mode, "resuming");
  assert.deepEqual(r.state.request, { requestId: "id2", sentAt: T0 + 1000 + RESUME_TIMEOUT_MS + 5 });
  assert.deepEqual(types(r.effects), ["outbox"]);
  assert.deepEqual(outboxes(r.effects)[0].resume, { thoughtId: "tA", requestId: "id2", at: T0 + 1000 + RESUME_TIMEOUT_MS + 5 });
});

test("G1a item 1: an expired banner ends before the event: Start begins a hold, the wheel turns the activity", () => {
  const end = T0 + MIN + BANNER_MS;
  const start = run([[T0, START], [T0 + MIN, START], [end + 5, START]]).results[2];
  assert.equal(start.state.mode, "held");
  assert.equal(start.state.banner, null);
  assert.deepEqual(start.state.held, { id: "id2", cue: "Back to: Coding", since: end + 5, linked: false });
  assert.deepEqual(types(start.effects), ["persist", "outbox"]);
  const wheel = run([[T0, START], [T0 + MIN, START], [end, { type: "wheel", delta: 1, pageCount: 1 }]]).results[2];
  assert.equal(wheel.state.mode, "ready");
  assert.equal(wheel.state.activity, 1);
  // The banner is not in the derived document or the persisted state: nothing to write.
  assert.deepEqual(wheel.effects, []);
  // One millisecond earlier the banner is still up and Start only dismisses it.
  const early = run([[T0, START], [T0 + MIN, START], [end - 1, START]]).results[2];
  assert.equal(early.state.mode, "ready");
  assert.equal(early.state.held, null);
});
