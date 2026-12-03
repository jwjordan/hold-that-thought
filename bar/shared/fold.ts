import { CUE_MAX, sanitizeCue } from "./protocol.ts";

// Typographic characters left after NFKD, mapped to ASCII look-alikes. Keys are \u escapes so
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

/** Adds `lower` (letters from `first` on, in code point order) and their capitals (`capitalOffset` below). */
function addLetters(first: number, latin: string[], capitalOffset: number, noCapital: number[] = []): void {
  latin.forEach((value, i) => {
    const code = first + i;
    MAP[String.fromCharCode(code)] = value;
    if (!noCapital.includes(code)) {
      MAP[String.fromCharCode(code - capitalOffset)] = value.charAt(0).toUpperCase() + value.slice(1);
    }
  });
}

// Russian Cyrillic U+0430-U+044F (a, be, ve, ... ya), capitals U+0410-U+042F. Practical romanization; the hard
// and soft signs are dropped. Shared letters keep the Russian value (Ukrainian h for ge is not used).
addLetters(0x430, [
  "a", "b", "v", "g", "d", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p",
  "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh", "shch", "", "y", "", "e", "yu", "ya",
], 0x20);
// Cyrillic U+0450-U+045F, capitals U+0400-U+040F: Bulgarian ie grave (e), io (yo), Serbian dje (dj), Macedonian
// gje (g), Ukrainian ie (ye), Macedonian dze (dz), dotted i (i), yi (yi), je (j), lje (lj), nje (nj), Serbian tshe
// (c), Macedonian kje (k), Bulgarian i grave (i), Belarusian short u (u), dzhe (dz).
addLetters(0x450, [
  "e", "yo", "dj", "g", "ye", "dz", "i", "yi", "j", "lj", "nj", "c", "k", "i", "u", "dz",
], 0x50);
// Ukrainian ghe with upturn U+0491, capital U+0490.
addLetters(0x491, ["g"], 1);
// Greek U+03B1-U+03C9 (alpha ... omega, final sigma at U+03C2 has no capital), capitals U+0391-U+03A9.
addLetters(0x3b1, [
  "a", "v", "g", "d", "e", "z", "i", "th", "i", "k", "l", "m", "n", "x", "o", "p",
  "r", "s", "s", "t", "y", "f", "ch", "ps", "o",
], 0x20, [0x3c2]);

// A Cyrillic letter followed by combining marks (input that arrives decomposed): recomposed after NFKD, so short i,
// io, yi and the other letters in the map keep their own letter.
const CYRILLIC_WITH_MARKS = /[\u0400-\u04ff][\u0300-\u036f]+/g;

/** Replaces every character the map knows. */
function mapKnown(text: string): string {
  return text.replace(/[^\x00-\x7f]/g, (c) => {
    const m = MAP[c];
    return m === undefined ? c : m;
  });
}

/** Folds text to printable ASCII for the bar's bitmap fonts, keeping it readable. */
export function foldToAscii(input: string): string {
  // Map first, for characters whose decomposition is worse than their mapping (U+2033 double prime would become
  // two primes; Cyrillic short i would lose its breve). Then decompose (so U+FE58 small em dash becomes U+2014),
  // drop the combining diacritical marks U+0300-U+036F, and map what decomposition produced.
  const decomposed = mapKnown(input)
    .normalize("NFKD")
    .replace(CYRILLIC_WITH_MARKS, (m) => m.normalize("NFC"))
    .replace(/[\u0300-\u036f]/g, "");
  const mapped = mapKnown(decomposed);
  // Unicode spaces (NBSP, en/em space, ...) become a space; the rest outside ASCII becomes "?".
  return mapped
    // NBSP (U+00A0), en quad..hair space (U+2000-U+200A), narrow NBSP (U+202F),
    // medium math space (U+205F), ideographic space (U+3000).
    .replace(/[\s\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    // Zero-width space, non-joiner, joiner (U+200B-U+200D) and BOM / zero-width no-break space (U+FEFF).
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[\ud800-\udbff][\udc00-\udfff]|[^\x20-\x7e]/g, "?");
}

/**
 * What the extension sends as a cue: folded, whitespace-normalized, capped to CUE_MAX. Empty when nothing usable is
 * left, or when more than half of the non-space characters are "?" (a script the bar's fonts cannot show).
 */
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
  const cue = sanitizeCue(foldToAscii(cut));
  const visible = cue.replace(/ /g, "");
  const unknown = visible.replace(/[^?]/g, "").length;
  return unknown * 2 > visible.length ? "" : cue;
}
