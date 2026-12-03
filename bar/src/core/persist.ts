/** The localStorage record for Hold That Thought: build, validate and serialize. */
import { isValidId, sanitizeCue } from "../../shared/protocol.ts";
import type { BarState, Held, Persisted, Stats } from "./types.ts";

export type { Persisted } from "./types.ts";

export const STORE_KEY = "htt.v1";
/** Highest activity index: settings allow at most four activities. */
const ACTIVITY_MAX = 3;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function toPersisted(state: BarState): Persisted {
  const h = state.held;
  return {
    v: 1,
    held: h === null ? null : { id: h.id, cue: h.cue, since: h.since, linked: h.linked },
    activity: state.activity,
    linked: state.linked,
    inboxSeq: state.inboxSeq,
    outSeq: state.outSeq,
    dismissedId: state.dismissedId,
    stats: { day: state.stats.day, count: state.stats.count, awayMs: state.stats.awayMs },
  };
}

function readHeld(value: unknown): Held | null | undefined {
  if (value === null) return null;
  if (!isObj(value)) return undefined;
  if (!isValidId(value.id) || typeof value.cue !== "string" || !isCount(value.since)) return undefined;
  if (typeof value.linked !== "boolean") return undefined;
  const cue = sanitizeCue(value.cue);
  if (cue === "") return undefined;
  return { id: value.id, cue, since: value.since, linked: value.linked };
}

function readStats(value: unknown): Stats | undefined {
  if (!isObj(value)) return undefined;
  if (typeof value.day !== "string" || !DAY_RE.test(value.day)) return undefined;
  if (!isCount(value.count) || !isCount(value.awayMs)) return undefined;
  return { day: value.day, count: value.count, awayMs: value.awayMs };
}

/** Parses the stored record. Never throws; null for anything missing or invalid. */
export function parsePersisted(text: string | null): Persisted | null {
  if (typeof text !== "string") return null;
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(o) || o.v !== 1) return null;
  const held = readHeld(o.held);
  const stats = readStats(o.stats);
  if (held === undefined || stats === undefined) return null;
  if (!isCount(o.activity) || o.activity > ACTIVITY_MAX) return null;
  if (typeof o.linked !== "boolean") return null;
  if (typeof o.inboxSeq !== "number" || !Number.isInteger(o.inboxSeq) || o.inboxSeq < -1) return null;
  if (!isCount(o.outSeq)) return null;
  if (o.dismissedId !== null && !isValidId(o.dismissedId)) return null;
  return {
    v: 1,
    held,
    activity: o.activity,
    linked: o.linked,
    inboxSeq: o.inboxSeq,
    outSeq: o.outSeq,
    dismissedId: o.dismissedId,
    stats,
  };
}

export function serializePersisted(data: Persisted): string {
  return JSON.stringify(data);
}
