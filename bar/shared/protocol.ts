/**
 * Sync protocol for Hold That Thought. The computer (browser extension) and the bar app exchange
 * whole-snapshot JSON files. This module has no imports and no platform APIs so both sides share it.
 */

/** Protocol version stored in every document as `v`. */
export const PROTOCOL_VERSION = 1;
/** Characters of cue text the bar accepts. */
export const CUE_MAX = 240;
/** Maximum length of a thought or request id. */
export const ID_MAX = 40;
/**
 * Longest inbox.json text either side accepts. A full snapshot is about 500 characters; a longer file (a custom
 * writer padding it with extra keys or whitespace) is invalid, so the app never holds it and the computer rewrites it.
 */
export const INBOX_MAX_CHARS = 1024;
/** File written by the computer and read by the app. */
export const INBOX_FILE = "inbox.json";
/** File written by the app and read by the computer. */
export const OUTBOX_FILE = "outbox.json";
/** How the app addresses its own data folder. */
export const APP_DATA_MOUNT = "/ext/data";

/** The app data folder as a computer addresses it: /ext/apps_data/js_apps/<appId>. */
export function deviceDataDir(appId: string): string {
  return "/ext/apps_data/js_apps/" + appId;
}

/** A captured thought. Written by the computer, read by the app. `capturedAt` is Unix ms. */
export interface Thought {
  id: string;
  capturedAt: number;
  cue: string;
}
/** How the computer handled a resume request. Written by the computer, read by the app. */
export type Outcome = "reopened" | "retry";
/** The computer's answer to a resume request. Written by the computer, read by the app. */
export interface ResumeResult {
  thoughtId: string;
  requestId: string;
  outcome: Outcome;
}
/** A resume request made on the bar. Written by the app, read by the computer. `at` is Unix ms. */
export interface ResumeRequest {
  thoughtId: string;
  requestId: string;
  at: number;
}

/** Snapshot owned by the computer: the current thought and the last resume result. */
export interface Inbox {
  v: 1;
  seq: number;
  thought: Thought | null;
  result: ResumeResult | null;
}
/** Snapshot owned by the app: what it has seen, what it holds and any pending resume request. */
export interface Outbox {
  v: 1;
  seq: number;
  app: string;
  /** False only in the document the app writes as it closes. */
  open: boolean;
  seenSeq: number;
  heldId: string | null;
  /** The linked thought the owner last dismissed on the bar, if any. */
  dismissedId: string | null;
  resume: ResumeRequest | null;
}

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

/** True for a string made of 1 to 40 letters, digits, `_` or `-`. Used by both sides. */
export function isValidId(value: unknown): value is string {
  return typeof value === "string" && ID_RE.test(value);
}

/** Makes a valid id: 9 base-36 time characters then 7 random ones. Called by the computer (and the app for request ids). */
export function makeId(nowMs: number, random: () => number): string {
  let time = Math.floor(nowMs).toString(36);
  while (time.length < 9) time = "0" + time;
  let out = time.slice(-9);
  for (let i = 0; i < 7; i++) {
    out += Math.floor(random() * 36).toString(36);
  }
  return out;
}

/** Collapses whitespace, replaces non-printable-ASCII with `?` and caps at CUE_MAX. Used by whoever writes or reads a cue. */
export function sanitizeCue(input: string): string {
  const s = input.replace(/\s+/g, " ").trim().replace(/[^\x20-\x7e]/g, "?");
  return s.length > CUE_MAX ? s.slice(0, CUE_MAX).replace(/ +$/, "") : s;
}

type Obj = Record<string, unknown>;

/** A plain JSON object: not null, not an array. */
export function isObject(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asObject(text: string): Obj | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return isObject(value) ? value : null;
}

/** A non-negative integer. */
export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function readThought(value: unknown): Thought | null | undefined {
  if (value === null) return null;
  if (!isObject(value)) return undefined;
  const t = value as Obj;
  if (!isValidId(t.id) || !isCount(t.capturedAt) || typeof t.cue !== "string") return undefined;
  const cue = sanitizeCue(t.cue);
  if (cue === "") return undefined;
  return { id: t.id, capturedAt: t.capturedAt, cue };
}

function readResult(value: unknown): ResumeResult | null | undefined {
  if (value === null) return null;
  if (!isObject(value)) return undefined;
  const r = value as Obj;
  if (!isValidId(r.thoughtId) || !isValidId(r.requestId)) return undefined;
  if (r.outcome !== "reopened" && r.outcome !== "retry") return undefined;
  return { thoughtId: r.thoughtId, requestId: r.requestId, outcome: r.outcome };
}

function readRequest(value: unknown): ResumeRequest | null | undefined {
  if (value === null) return null;
  if (!isObject(value)) return undefined;
  const r = value as Obj;
  if (!isValidId(r.thoughtId) || !isValidId(r.requestId) || !isCount(r.at)) return undefined;
  return { thoughtId: r.thoughtId, requestId: r.requestId, at: r.at };
}

/** Parses inbox.json text. Read by the app; returns null for anything incomplete, invalid or over INBOX_MAX_CHARS, never throws. */
export function parseInbox(text: string): Inbox | null {
  if (text.length > INBOX_MAX_CHARS) return null;
  const o = asObject(text);
  if (o === null || o.v !== 1 || !isCount(o.seq)) return null;
  const thought = readThought(o.thought);
  const result = readResult(o.result);
  if (thought === undefined || result === undefined) return null;
  return { v: 1, seq: o.seq, thought, result };
}

/** Parses outbox.json text. Read by the computer; returns null for anything incomplete or invalid, never throws. */
export function parseOutbox(text: string): Outbox | null {
  const o = asObject(text);
  if (o === null || o.v !== 1 || !isCount(o.seq) || !isCount(o.seenSeq)) return null;
  if (typeof o.app !== "string" || o.app.length < 1 || o.app.length > 32) return null;
  if (typeof o.open !== "boolean") return null;
  if (o.heldId !== null && !isValidId(o.heldId)) return null;
  if (o.dismissedId !== null && !isValidId(o.dismissedId)) return null;
  const resume = readRequest(o.resume);
  if (resume === undefined) return null;
  return {
    v: 1, seq: o.seq, app: o.app, open: o.open, seenSeq: o.seenSeq, heldId: o.heldId, dismissedId: o.dismissedId, resume,
  };
}

/** Serializes the inbox as compact JSON. Called by the computer. */
export function serializeInbox(doc: Inbox): string {
  const t = doc.thought;
  const r = doc.result;
  return JSON.stringify({
    v: doc.v,
    seq: doc.seq,
    thought: t === null ? null : { id: t.id, capturedAt: t.capturedAt, cue: t.cue },
    result: r === null ? null : { thoughtId: r.thoughtId, requestId: r.requestId, outcome: r.outcome },
  });
}

/** Serializes the outbox as compact JSON. Called by the app. */
export function serializeOutbox(doc: Outbox): string {
  const r = doc.resume;
  return JSON.stringify({
    v: doc.v,
    seq: doc.seq,
    app: doc.app,
    open: doc.open,
    seenSeq: doc.seenSeq,
    heldId: doc.heldId,
    dismissedId: doc.dismissedId,
    resume: r === null ? null : { thoughtId: r.thoughtId, requestId: r.requestId, at: r.at },
  });
}
