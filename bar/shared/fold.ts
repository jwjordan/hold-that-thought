import { CUE_MAX, sanitizeCue } from "./protocol.ts";

// Typographic characters that NFKD leaves alone, mapped to ASCII look-alikes. Keys are \u escapes so
// the source stays reviewable; each line names what it covers.
const MAP: Record<string, string> = {
  // single quotes: left, right, low-9, high-reversed-9; prime
  "\u2018": "'", "\u2019": "'", "\u201a": "'", "\u201b": "'", "\u2032": "'",
  // double quotes: left, right, low-9, high-reversed-9; double prime
  "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u201f": '"', "\u2033": '"',
  // hyphen, non-breaking hyphen, figure dash, en dash, em dash, horizontal bar, minus sign
  "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-", "\u2015": "-", "\u2212": "-",
  // horizontal ellipsis
  "\u2026": "...",
  // bullet, middle dot, black circle, white bullet, triangular bullet
  "\u2022": "*", "\u00b7": "*", "\u25cf": "*", "\u25e6": "*", "\u2023": "*",
  // multiplication sign; sharp s; ae, AE; oe, OE
  "\u00d7": "x", "\u00df": "ss", "\u00e6": "ae", "\u00c6": "AE", "\u0153": "oe", "\u0152": "OE",
  // o/O with stroke; l/L with stroke; eth, ETH
  "\u00f8": "o", "\u00d8": "O", "\u0142": "l", "\u0141": "L", "\u00f0": "d", "\u00d0": "D",
  // thorn, THORN; d/D with stroke; dotless i; h/H with stroke
  "\u00fe": "th", "\u00de": "Th", "\u0111": "d", "\u0110": "D", "\u0131": "i", "\u0127": "h", "\u0126": "H",
  // double and single angle quotation marks
  "\u00ab": '"', "\u00bb": '"', "\u2039": "'", "\u203a": "'",
};

/** Folds text to printable ASCII for the bar's bitmap fonts, keeping it readable. */
export function foldToAscii(input: string): string {
  const pre = input.replace(/[^\x00-\x7f]/g, (c) => {
    const m = MAP[c];
    return m === undefined ? c : m;
  });
  // U+0300-U+036F: combining diacritical marks left behind by NFKD.
  const decomposed = pre.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  // Unicode spaces (NBSP, en/em space, ...) become a space; the rest outside ASCII becomes "?".
  return decomposed
    // NBSP (U+00A0), en quad..hair space (U+2000-U+200A), narrow NBSP (U+202F),
    // medium math space (U+205F), ideographic space (U+3000).
    .replace(/[\s\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    // Zero-width space, non-joiner, joiner (U+200B-U+200D) and BOM / zero-width no-break space (U+FEFF).
    .replace(/[\u200b-\u200d\ufeff]/g, "")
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
