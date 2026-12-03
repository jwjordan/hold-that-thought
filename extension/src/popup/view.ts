/**
 * Pure rendering decisions for the popup: state, shortcut and clock in, a plain description out.
 * No DOM and no chrome.* here, so every case is testable in Node.
 */
import { normalizeAddress, permissionPattern } from "../background/barClient.ts";
import { type CompanionState, type LinkStatus } from "../shared/types.ts";

/** Chrome's page for assigning extension shortcuts. */
export const SHORTCUTS_URL = "chrome://extensions/shortcuts";
/** The command name in manifest.json that main.ts listens for. */
export const COMMAND_NAME = "hold-that-thought";

export type View =
  | { kind: "ready"; shortcut: string | null; notices: string[] }
  | {
      kind: "held";
      cue: string;
      title: string;
      host: string;
      age: string;
      link: string | null;
      notices: string[];
    }
  | { kind: "choice"; firstCue: string; secondCue: string; notices: string[] };

/** The link line, and the Test connection answer, when the bar refuses the password. */
export const DENIED_TEXT = "The bar refused the password. Check Bar connection.";

/** What Test connection reports for each link status. */
export function testText(status: LinkStatus): string {
  if (status === "ok") return "Connected to Hold That Thought on the bar.";
  if (status === "app-closed") return "The bar answers. Open Hold That Thought on it.";
  if (status === "denied") return DENIED_TEXT;
  return "No answer from the bar at the saved address.";
}

const LINK_TEXT: Record<LinkStatus, string | null> = {
  ok: "On your BUSY Bar",
  "app-closed": "Open Hold That Thought on the bar",
  waiting: "Waiting for the bar. Your thought is saved here.",
  denied: DENIED_TEXT,
  unknown: null,
};

export function linkText(status: LinkStatus): string | null {
  return LINK_TEXT[status] ?? null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "1 min ago", "1 h 5 min ago", "2 h ago", "yesterday", "3 days ago". Future times read "just now". */
export function ageText(capturedAt: number, now: number): string {
  const ms = Math.max(0, now - capturedAt);
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min ago`;
  if (ms < DAY) {
    const h = Math.floor(ms / HOUR);
    const m = Math.floor((ms % HOUR) / MINUTE);
    return m === 0 ? `${h} h ago` : `${h} h ${m} min ago`;
  }
  const days = Math.floor(ms / DAY);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * Builds what the popup shows. `shortcut` is what chrome.commands reports ("" or undefined when none is assigned).
 * `error` is the error of the last response, shown before the state's notice.
 */
export function describe(
  state: CompanionState,
  shortcut: string | undefined,
  now: number,
  error: string | null = null,
): View {
  const notices: string[] = [];
  if (error !== null && error !== "") notices.push(error);
  if (state.notice !== null && state.notice !== "" && state.notice !== error) notices.push(state.notice);

  if (state.thought === null) {
    return { kind: "ready", shortcut: shortcut === undefined || shortcut === "" ? null : shortcut, notices };
  }
  if (state.pending !== null) {
    return { kind: "choice", firstCue: state.thought.cue, secondCue: state.pending.cue, notices };
  }
  const t = state.thought;
  return {
    kind: "held",
    cue: t.cue,
    title: t.title,
    host: hostOf(t.url),
    age: ageText(t.capturedAt, now),
    link: linkText(state.link.status),
    notices,
  };
}

export type AddressPlan =
  | { ok: false; error: string }
  | { ok: true; address: string; origin: string | null }; // origin: the permission pattern to request, or null

/** Normalises what the user typed and says which optional host permission it needs (see permissionPattern). */
export function planAddress(raw: string): AddressPlan {
  const address = normalizeAddress(raw);
  if (address === null) return { ok: false, error: "Enter an http or https address, such as 192.168.1.20." };
  return { ok: true, address, origin: permissionPattern(address) };
}

/** The host an address field names, lower case, or "" when it is not an address. Compares fields, not bars. */
export function addressHost(raw: string): string {
  const address = normalizeAddress(raw);
  return address === null ? "" : new URL(address).hostname;
}

/** The origin (scheme, host and port) an address field names, or "" when it is not an address. */
export function addressOrigin(raw: string): string {
  const address = normalizeAddress(raw);
  return address === null ? "" : new URL(address).origin;
}

/**
 * The password field: its text, whether the popup (not the user) emptied it, and whether the user has typed in it
 * since the form last filled it.
 */
export interface PasswordField {
  value: string;
  autoCleared: boolean;
  touched: boolean;
}

/** The saved bar connection the form starts from. */
export interface SavedBar {
  address: string;
  password: string;
}

/**
 * The password field after the address field changes. On another origin than the saved one (scheme, host and
 * port), a field the user has not typed in is emptied, so the saved password never follows the address. Back on the
 * saved origin, a field the popup emptied and the user has not typed in since gets the saved password again. In
 * every other case the field stays as it is: a field the user emptied stays empty, a password the user typed stays.
 */
export function passwordAfterAddressChange(saved: SavedBar, address: string, field: PasswordField): PasswordField {
  const same = addressOrigin(address) === addressOrigin(saved.address);
  if (!same && !field.touched) return { value: "", autoCleared: true, touched: false };
  if (same && field.autoCleared && !field.touched) return { value: saved.password, autoCleared: false, touched: false };
  return field;
}

/**
 * The password Save stores. For the saved origin, an empty field that the popup emptied and the user has not typed
 * in saves the saved password; otherwise Save stores what is in the field.
 */
export function passwordToSave(saved: SavedBar, address: string, field: PasswordField): string {
  if (field.value === "" && field.autoCleared && !field.touched && addressOrigin(address) === addressOrigin(saved.address)) {
    return saved.password;
  }
  return field.value;
}
