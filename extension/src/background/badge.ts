import type { CompanionState } from "../shared/types.ts";

/** What the toolbar action shows. `text` "" means no badge. */
export interface Badge {
  text: string;
  color: string;
  title: string;
}

export const BADGE_AMBER = "#FFB000";
export const BADGE_GREY = "#8A9C90";
export const BADGE_RED = "#B3261E";
export const DEFAULT_TITLE = "Hold That Thought";

/**
 * The action badge for a state. Pure. The tooltip never carries cue text, a title or a URL: only fixed words or the
 * notice, which is always one of the background's own fixed sentences.
 */
export function badgeOf(s: CompanionState): Badge {
  if (s.pending !== null) return { text: "?", color: BADGE_AMBER, title: "Keep or replace?" };
  if (s.notice !== null) return { text: "!", color: BADGE_RED, title: s.notice };
  if (s.thought !== null) {
    if (s.link.status === "ok") return { text: "1", color: BADGE_AMBER, title: "Holding: on your BUSY Bar" };
    if (s.link.status === "app-closed") return { text: "1", color: BADGE_GREY, title: "Holding: open Hold That Thought on the bar" };
    if (s.link.status === "denied") return { text: "1", color: BADGE_GREY, title: "Holding: the bar refused the password" };
    return { text: "1", color: BADGE_GREY, title: "Holding: waiting for the bar" };
  }
  return { text: "", color: BADGE_AMBER, title: DEFAULT_TITLE };
}

export function sameBadge(a: Badge | null, b: Badge): boolean {
  return a !== null && a.text === b.text && a.color === b.color && a.title === b.title;
}
