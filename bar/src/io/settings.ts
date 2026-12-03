/**
 * The app's settings: read once at start, defaults on any failure. Pure apart from the injected `get`,
 * so tests can run it without a device. Field ids and defaults mirror src/appmeta/settings.json.
 */
import { sanitizeCue } from "../../shared/protocol.ts";

/** Must match "version" in appmeta/settings.json. */
export const SETTINGS_VERSION = 1;

export const HELD_LABELS = ["IN CHAT", "BUSY", "ONE SEC", "BACK SOON"] as const;
export const IDLE_LABELS = ["FOCUS", "FREE", "HELLO", "off"] as const;
export const ACTIVITY_MAX = 20;
export const FALLBACK_ACTIVITY = "Work";

export interface Settings {
  /** Front label while a thought is held. */
  heldLabel: string;
  /** Front label when idle; "off" leaves the front blank. */
  idleLabel: string;
  /** 1 to 4 printable-ASCII labels; never empty. */
  activities: string[];
}

export const DEFAULTS: Settings = {
  heldLabel: "IN CHAT",
  idleLabel: "FOCUS",
  activities: ["Deep work", "Email", "Review", "Planning"],
};

/** What GET /api/apps/settings answers. */
export interface SettingsDocument {
  version: number;
  values: Record<string, unknown>;
}

function pick(value: unknown, options: readonly string[], fallback: string): string {
  return typeof value === "string" && options.indexOf(value) !== -1 ? value : fallback;
}

/** Whitespace collapsed, non-printable ASCII replaced with "?", capped at ACTIVITY_MAX. */
export function cleanActivity(value: unknown): string {
  if (typeof value !== "string") return "";
  // sanitizeCue applies the same rules with a longer cap (CUE_MAX > ACTIVITY_MAX), so capping again here is exact.
  const s = sanitizeCue(value);
  return s.length > ACTIVITY_MAX ? s.slice(0, ACTIVITY_MAX).replace(/ +$/, "") : s;
}

/** Settings from a stored document; defaults for a wrong version or any field that is missing or invalid. */
export function readSettings(doc: unknown): Settings {
  if (typeof doc !== "object" || doc === null) return DEFAULTS;
  const d = doc as Partial<SettingsDocument>;
  if (d.version !== SETTINGS_VERSION || typeof d.values !== "object" || d.values === null) return DEFAULTS;
  const v = d.values;
  const activities: string[] = [];
  for (let i = 1; i <= 4; i++) {
    const raw = "activity_" + i in v ? v["activity_" + i] : DEFAULTS.activities[i - 1];
    const a = cleanActivity(raw);
    if (a !== "") activities.push(a);
  }
  return {
    heldLabel: pick(v.held_label, HELD_LABELS, DEFAULTS.heldLabel),
    idleLabel: pick(v.idle_label, IDLE_LABELS, DEFAULTS.idleLabel),
    activities: activities.length > 0 ? activities : [FALLBACK_ACTIVITY],
  };
}

/** Loads the settings with `get`; never throws. `report` receives a short reason when the defaults are used. */
export async function loadSettings(
  get: () => Promise<SettingsDocument>,
  report: (message: string) => void,
): Promise<Settings> {
  try {
    const doc = await get();
    if (doc.version !== SETTINGS_VERSION) report("settings version " + doc.version + ", using defaults");
    return readSettings(doc);
  } catch (err) {
    report("settings unavailable (" + (err instanceof Error ? err.message : String(err)) + "), using defaults");
    return DEFAULTS;
  }
}
