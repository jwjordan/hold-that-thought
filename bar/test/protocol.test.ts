import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CUE_MAX, deviceDataDir, ID_MAX, INBOX_MAX_CHARS, isValidId, makeId, parseInbox, parseOutbox, sanitizeCue, serializeInbox, serializeOutbox,
} from "../shared/protocol.ts";
import type { Inbox, Outbox } from "../shared/protocol.ts";

const full: Inbox = {
  v: 1, seq: 3,
  thought: { id: "t-1", capturedAt: 1700000000000, cue: "<b>Q3</b> plan" },
  result: { thoughtId: "t-1", requestId: "r_1", outcome: "reopened" },
};
const empty: Inbox = { v: 1, seq: 0, thought: null, result: null };
const outFull: Outbox = {
  v: 1, seq: 2, app: "hold", open: true, seenSeq: 3, heldId: "t-1", dismissedId: "t-0",
  resume: { thoughtId: "t-1", requestId: "r_1", at: 1700000000001 },
};
const outEmpty: Outbox = { v: 1, seq: 0, app: "hold", open: false, seenSeq: 0, heldId: null, dismissedId: null, resume: null };

function inbox(patch: Record<string, unknown>): string {
  return JSON.stringify({ ...full, ...patch });
}
function outbox(patch: Record<string, unknown>): string {
  return JSON.stringify({ ...outFull, ...patch });
}

test("inbox round trips, markup stays literal", () => {
  assert.deepEqual(parseInbox(serializeInbox(full)), full);
  assert.equal(parseInbox(serializeInbox(full))?.thought?.cue, "<b>Q3</b> plan");
  assert.deepEqual(parseInbox(serializeInbox(empty)), empty);
  assert.deepEqual(parseInbox(serializeInbox({ ...full, result: null })), { ...full, result: null });
  assert.deepEqual(parseInbox(serializeInbox({ ...full, thought: null })), { ...full, thought: null });
});

test("outbox round trips", () => {
  assert.deepEqual(parseOutbox(serializeOutbox(outFull)), outFull);
  assert.deepEqual(parseOutbox(serializeOutbox(outEmpty)), outEmpty);
  assert.equal(parseOutbox(serializeOutbox(outFull))?.open, true);
  assert.equal(parseOutbox(serializeOutbox(outEmpty))?.open, false);
  assert.equal(parseOutbox(serializeOutbox(outFull))?.dismissedId, "t-0");
  assert.equal(parseOutbox(serializeOutbox(outEmpty))?.dismissedId, null);
});

test("serialize is compact with interface key order", () => {
  assert.equal(
    serializeInbox(empty),
    '{"v":1,"seq":0,"thought":null,"result":null}',
  );
  assert.equal(
    serializeOutbox(outEmpty),
    '{"v":1,"seq":0,"app":"hold","open":false,"seenSeq":0,"heldId":null,"dismissedId":null,"resume":null}',
  );
});

test("inbox rejections", () => {
  assert.equal(parseInbox("{not json"), null);
  assert.equal(parseInbox(""), null);
  assert.equal(parseInbox("[]"), null);
  assert.equal(parseInbox("42"), null);
  assert.equal(parseInbox("null"), null);
  assert.equal(parseInbox(inbox({ v: 2 })), null);
  assert.equal(parseInbox(inbox({ seq: undefined })), null);
  assert.equal(parseInbox(inbox({ thought: undefined })), null);
  assert.equal(parseInbox(inbox({ result: undefined })), null);
  assert.equal(parseInbox(inbox({ seq: "3" })), null);
  assert.equal(parseInbox(inbox({ seq: -1 })), null);
  assert.equal(parseInbox(inbox({ seq: 1.5 })), null);
  assert.equal(parseInbox(inbox({ seq: null })), null);
  assert.equal(parseInbox(inbox({ thought: { ...full.thought, capturedAt: -5 } })), null);
  assert.equal(parseInbox(inbox({ thought: { ...full.thought, capturedAt: 1.5 } })), null);
  assert.equal(parseInbox(inbox({ thought: { ...full.thought, capturedAt: "1" } })), null);
  assert.equal(parseInbox(inbox({ thought: { ...full.thought, id: "bad id!" } })), null);
  assert.equal(parseInbox(inbox({ thought: { ...full.thought, id: "x".repeat(41) } })), null);
  assert.equal(parseInbox(inbox({ thought: { ...full.thought, cue: 5 } })), null);
  assert.equal(parseInbox(inbox({ thought: { ...full.thought, cue: " \t\n " } })), null);
  assert.equal(parseInbox(inbox({ thought: "x" })), null);
  assert.equal(parseInbox(inbox({ result: { ...full.result, outcome: "done" } })), null);
  assert.equal(parseInbox(inbox({ result: { ...full.result, thoughtId: "a b" } })), null);
  assert.equal(parseInbox(inbox({ result: { ...full.result, requestId: 7 } })), null);
});

test("outbox rejections", () => {
  assert.equal(parseOutbox("{"), null);
  assert.equal(parseOutbox("[]"), null);
  assert.equal(parseOutbox(outbox({ v: 0 })), null);
  assert.equal(parseOutbox(outbox({ seq: undefined })), null);
  assert.equal(parseOutbox(outbox({ seenSeq: undefined })), null);
  assert.equal(parseOutbox(outbox({ seq: -1 })), null);
  assert.equal(parseOutbox(outbox({ seenSeq: 1.2 })), null);
  assert.equal(parseOutbox(outbox({ seenSeq: "1" })), null);
  assert.equal(parseOutbox(outbox({ app: "" })), null);
  assert.equal(parseOutbox(outbox({ app: "a".repeat(33) })), null);
  assert.equal(parseOutbox(outbox({ app: 5 })), null);
  assert.equal(parseOutbox(outbox({ heldId: "no way" })), null);
  assert.equal(parseOutbox(outbox({ heldId: undefined })), null);
  assert.equal(parseOutbox(outbox({ resume: undefined })), null);
  assert.equal(parseOutbox(outbox({ open: undefined })), null);
  assert.equal(parseOutbox(outbox({ open: null })), null);
  assert.equal(parseOutbox(outbox({ open: 1 })), null);
  assert.equal(parseOutbox(outbox({ open: "true" })), null);
  assert.equal(parseOutbox(outbox({ dismissedId: undefined })), null);
  assert.equal(parseOutbox(outbox({ dismissedId: "no way" })), null);
  assert.equal(parseOutbox(outbox({ dismissedId: "" })), null);
  assert.equal(parseOutbox(outbox({ dismissedId: "x".repeat(41) })), null);
  assert.equal(parseOutbox(outbox({ dismissedId: 7 })), null);
  assert.equal(parseOutbox(outbox({ resume: { ...outFull.resume, at: -1 } })), null);
  assert.equal(parseOutbox(outbox({ resume: { ...outFull.resume, requestId: "!" } })), null);
  assert.equal(parseOutbox(outbox({ resume: { ...outFull.resume, thoughtId: "!" } })), null);
});

test("app length bounds accepted", () => {
  assert.notEqual(parseOutbox(outbox({ app: "a" })), null);
  assert.notEqual(parseOutbox(outbox({ app: "a".repeat(32) })), null);
});

test("truncated JSON returns null at every cut point", () => {
  const a = serializeInbox(full);
  const b = serializeOutbox(outFull);
  for (const cut of [0, 1, 5, 10, 20, Math.floor(a.length / 2), a.length - 2, a.length - 1]) {
    assert.equal(parseInbox(a.slice(0, cut)), null, "inbox cut " + cut);
  }
  for (const cut of [0, 1, 5, 10, 20, Math.floor(b.length / 2), b.length - 2, b.length - 1]) {
    assert.equal(parseOutbox(b.slice(0, cut)), null, "outbox cut " + cut);
  }
});

test("extra keys are dropped", () => {
  const got = parseInbox(inbox({ extra: 1, thought: { ...full.thought, more: true }, result: { ...full.result, x: 1 } }));
  assert.deepEqual(got, full);
  assert.deepEqual(Object.keys(got as object), ["v", "seq", "thought", "result"]);
  const out = parseOutbox(outbox({ extra: 1, resume: { ...outFull.resume, x: 1 } }));
  assert.deepEqual(out, outFull);
});

test("parsed cue is sanitized", () => {
  const got = parseInbox(inbox({ thought: { ...full.thought, cue: "a\tb\n\ncafé" } }));
  assert.equal(got?.thought?.cue, "a b caf?");
});

test("sanitizeCue", () => {
  assert.equal(sanitizeCue("a\tb\nc  \r\n d"), "a b c d");
  assert.equal(sanitizeCue("  hi  "), "hi");
  assert.equal(sanitizeCue("naïve 中"), "na?ve ?");
  assert.equal(sanitizeCue(" \t\n\r "), "");
  assert.equal(sanitizeCue(""), "");
  assert.equal(sanitizeCue("x".repeat(500)).length, CUE_MAX);
  assert.equal(sanitizeCue("a".repeat(CUE_MAX - 1) + " " + "b".repeat(10)), "a".repeat(CUE_MAX - 1));
});

test("isValidId", () => {
  assert.equal(isValidId("abc_-9"), true);
  assert.equal(isValidId("x".repeat(40)), true);
  assert.equal(isValidId("x".repeat(41)), false);
  assert.equal(isValidId(""), false);
  assert.equal(isValidId("a b"), false);
  assert.equal(isValidId(12), false);
  assert.equal(isValidId(null), false);
});

test("makeId is valid and unique over 1000 calls", () => {
  let s = 12345;
  const random = (): number => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  const seen = new Set<string>();
  for (let i = 0; i < 1000; i++) {
    const id = makeId(1700000000000 + i, random);
    assert.equal(isValidId(id), true);
    assert.equal(id.length, 16);
    seen.add(id);
  }
  assert.equal(seen.size, 1000);
  assert.ok(makeId(1000, () => 0) < makeId(2000, () => 0));
  assert.equal(isValidId(makeId(0, () => 0.999999)), true);
});

test("deviceDataDir", () => {
  assert.equal(deviceDataDir("app.x"), "/ext/apps_data/js_apps/app.x");
});

test("G2 item 3: inbox text over INBOX_MAX_CHARS is invalid; the largest inbox the companion writes is under it", () => {
  assert.equal(INBOX_MAX_CHARS, 1024);
  const id = "a".repeat(ID_MAX);
  const largest: Inbox = {
    v: 1, seq: Number.MAX_SAFE_INTEGER,
    thought: { id, capturedAt: Number.MAX_SAFE_INTEGER, cue: '"'.repeat(CUE_MAX) }, // each quote is escaped: the longest JSON
    result: { thoughtId: id, requestId: "b".repeat(ID_MAX), outcome: "reopened" },
  };
  const text = serializeInbox(largest);
  assert.ok(text.length < INBOX_MAX_CHARS, "largest valid inbox is " + text.length + " characters");
  assert.deepEqual(parseInbox(text), largest);
  const padded = text.slice(0, -1) + " ".repeat(INBOX_MAX_CHARS + 1 - text.length) + "}";
  assert.equal(padded.length, INBOX_MAX_CHARS + 1);
  assert.equal(parseInbox(padded), null, "over the limit: invalid even though it would parse");
  assert.deepEqual(parseInbox(padded.slice(0, -2) + "}"), largest, "at the limit: valid");
});
