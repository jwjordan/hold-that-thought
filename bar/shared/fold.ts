import { CUE_MAX, sanitizeCue } from "./protocol.ts";

const MAP: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "‛": "'", "′": "'",
  "“": '"', "”": '"', "„": '"', "‟": '"', "″": '"',
  "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "―": "-", "−": "-",
  "…": "...",
  "•": "*", "·": "*", "●": "*", "◦": "*", "‣": "*",
  "×": "x", "ß": "ss", "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE",
  "ø": "o", "Ø": "O", "ł": "l", "Ł": "L", "ð": "d", "Ð": "D",
  "þ": "th", "Þ": "Th", "đ": "d", "Đ": "D", "ı": "i", "ħ": "h", "Ħ": "H",
  "«": '"', "»": '"', "‹": "'", "›": "'",
};

/** Folds text to printable ASCII for the bar's bitmap fonts, keeping it readable. */
export function foldToAscii(input: string): string {
  const pre = input.replace(/[^\x00-\x7f]/g, (c) => {
    const m = MAP[c];
    return m === undefined ? c : m;
  });
  const decomposed = pre.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  // Unicode spaces (NBSP, en/em space, ...) become a space; the rest outside ASCII becomes "?".
  return decomposed
    .replace(/[\s  -   　]/g, " ")
    .replace(/[​-‍﻿]/g, "")
    .replace(/[\ud800-\udbff][\udc00-\udfff]|[^\x20-\x7e]/g, "?");
}

/** What the extension sends as a cue: folded, whitespace-normalized, capped to CUE_MAX. Empty when nothing usable is left. */
export function prepareCue(input: string): string {
  // Cut by code point first so a surrogate pair is never split; folding can only keep or shrink length per point
  // except for expansions (e.g. ellipsis), which sanitizeCue then caps.
  let cut = "";
  let n = 0;
  for (const ch of input) {
    if (n >= CUE_MAX) break;
    cut += ch;
    n++;
  }
  return sanitizeCue(foldToAscii(cut));
}
