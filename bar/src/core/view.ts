/** What the drawing code needs from the state, with nothing device-specific. */
import { awayOf, MAX_AWAY_MS } from "./machine.ts";
import type { BarState, Ctx, Mode } from "./types.ts";

const MINUTE_MS = 60000;

export interface ViewModel {
  mode: Mode;
  /** The computer link has been seen. */
  linked: boolean;
  /** The current or just-finished thought came from the computer. */
  heldLinked: boolean;
  /** "" in ready. */
  cue: string;
  /** The selected activity label. */
  activity: string;
  /** Whole minutes held, at most 1,440 (MAX_AWAY_MS, 24 hours); 0 in ready. */
  elapsedMin: number;
  /** Whole minutes of the banner's time away; 0 otherwise. */
  awayMin: number;
  /** The held or banner time away has reached MAX_AWAY_MS: the true time is unknown, so the text says "over 24". */
  atCap: boolean;
  page: number;
  statsCount: number;
  /** Whole minutes away today. */
  statsMin: number;
}

export function viewOf(state: BarState, ctx: Ctx): ViewModel {
  const list = ctx.activities;
  const index = state.activity < list.length ? state.activity : list.length - 1;
  const activity = list[index < 0 ? 0 : index] ?? "";
  const held = state.held;
  const banner = state.mode === "reopened" ? state.banner : null;
  const today = state.stats.day === ctx.day;
  let cue = "";
  let heldLinked = false;
  let elapsedMin = 0;
  let atCap = false;
  if (banner !== null) {
    cue = banner.cue;
    heldLinked = banner.linked;
    atCap = banner.awayMs >= MAX_AWAY_MS;
  } else if (held !== null) {
    cue = held.cue;
    heldLinked = held.linked;
    const away = awayOf(held, ctx.now);
    elapsedMin = Math.floor(away / MINUTE_MS);
    atCap = away >= MAX_AWAY_MS;
  }
  return {
    mode: state.mode,
    linked: state.linked,
    heldLinked,
    cue,
    activity,
    elapsedMin,
    awayMin: banner !== null ? Math.floor(banner.awayMs / MINUTE_MS) : 0,
    atCap,
    page: state.page,
    statsCount: today ? state.stats.count : 0,
    statsMin: today ? Math.floor(state.stats.awayMs / MINUTE_MS) : 0,
  };
}

export function sameView(a: ViewModel, b: ViewModel): boolean {
  return a.mode === b.mode && a.linked === b.linked && a.heldLinked === b.heldLinked && a.cue === b.cue &&
    a.activity === b.activity && a.elapsedMin === b.elapsedMin && a.awayMin === b.awayMin && a.atCap === b.atCap &&
    a.page === b.page &&
    a.statsCount === b.statsCount && a.statsMin === b.statsMin;
}
