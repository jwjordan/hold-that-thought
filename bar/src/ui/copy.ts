/** The words on the rear display. Plain functions of numbers; no measuring. */

/** "JUST NOW" under a minute, "<n> MIN" under an hour, "<h> H <m> MIN" from an hour. */
export function elapsedText(minutes: number): string {
  if (minutes < 1) return "JUST NOW";
  if (minutes < 60) return minutes + " MIN";
  return Math.floor(minutes / 60) + " H " + (minutes % 60) + " MIN";
}

/** The time shown once a hold reaches the 24-hour cap, the most a hold counts. */
export const OVER_CAP = "OVER 24 H";

/** `atCap`: the hold reached the 24-hour cap. */
export function heldHeader(minutes: number, atCap = false): string {
  return "HELD  " + (atCap ? OVER_CAP : elapsedText(minutes));
}

export function retryHeader(minutes: number, atCap = false): string {
  return "STILL HELD  " + (atCap ? OVER_CAP : elapsedText(minutes));
}

export function awayText(minutes: number, atCap = false): string {
  if (atCap) return "Away over 24 h";
  return minutes < 1 ? "Away under a minute" : "Away " + minutes + " min";
}

export function statsText(count: number, minutes: number): string {
  if (count === 0) return "No interruptions today";
  return "Today: " + count + (count === 1 ? " hold, " : " holds, ") + minutes + " min";
}

export const READY_HEADER = "READY";
export const READY_HINT = "Turn the wheel to change";
export const REOPENED_HEADER = "REOPENED";
export const WELCOME_HEADER = "WELCOME BACK";
export const FOOT_REOPEN = "Press START to reopen";
export const FOOT_STANDALONE = "Press START when you are back";
export const FOOT_RESUMING = "Reopening...";
export const FOOT_RETRY = "Press START to retry";
