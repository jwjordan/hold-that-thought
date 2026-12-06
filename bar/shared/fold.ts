import { CUE_MAX, sanitizeCue } from "./protocol.ts";

// Characters mapped to ASCII look-alikes, before and after decomposition. Keys are \u escapes so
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
  // micro sign; fraction slash (so a vulgar fraction such as one half reads 1/2 after decomposition)
  "\u00b5": "u", "\u2044": "/",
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

/**
 * Replaces every character the map knows. An upper-case Cyrillic or Greek letter whose transliteration has more
 * than one letter is written all in capitals when the next character is an upper-case letter, or when no letter
 * follows and the previous character is an upper-case letter (so a word in capitals stays in capitals).
 */
function mapKnown(text: string): string {
  return text.replace(/[^\x00-\x7f]/g, (c, at: number) => {
    const m = MAP[c];
    if (m === undefined) return c;
    if (m.length > 1 && /[\u0370-\u03ff\u0400-\u04ff]/.test(c) && /\p{Lu}/u.test(c)) {
      const next = text.charAt(at + 1);
      const prev = text.charAt(at - 1);
      if (/\p{Lu}/u.test(next) || (!/\p{L}/u.test(next) && /\p{Lu}/u.test(prev))) return m.toUpperCase();
    }
    return m;
  });
}

// Dropped before anything else: soft hyphen (U+00AD); Arabic letter mark (U+061C); Mongolian vowel separator
// (U+180E); zero-width and directional marks (U+200B-U+200F, U+202A-U+202E); word joiner and invisible operators
// (U+2060-U+2064); directional isolates (U+2066-U+2069); combining enclosing keycap (U+20E3); variation selectors
// (U+FE00-U+FE0F); the BOM (U+FEFF); emoji skin-tone modifiers (U+1F3FB-U+1F3FF) and tag characters
// (U+E0020-U+E007F), both written as surrogate pairs.
const DROP =
  /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\u20e3\ufe00-\ufe0f\ufeff]|\ud83c[\udffb-\udfff]|\udb40[\udc20-\udc7f]/g;

// A vulgar fraction (U+00BC-U+00BE, U+2150-U+215E, U+2189) directly after a digit: a space goes between them, so a
// mixed number keeps its value (1 1/2, not 11/2).
const MIXED_NUMBER = /(\d)(?=[\u00bc-\u00be\u2150-\u215e\u2189])/g;

/** Stands for one character the bar's fonts cannot show, until collapseUnknown turns it into "?". */
const UNKNOWN = "\u0000";

/**
 * A run of unknown characters (one emoji sequence, or several characters the bar's fonts cannot show) becomes one
 * "?". A "?" that was in the text is kept as it is.
 */
function collapseUnknown(text: string): string {
  return text.replace(/\u0000+/g, "?");
}

/** Folds text to printable ASCII for the bar's bitmap fonts, keeping it readable. */
export function foldToAscii(input: string): string {
  return collapseUnknown(foldEach(input));
}

/** foldToAscii before unknown characters are collapsed: one UNKNOWN for each character the bar cannot show. */
function foldEach(input: string): string {
  // Compose first, so decomposed input (Cyrillic i + breve) is the same letter as precomposed input (short i). Then
  // map, while letters such as short i, io and yi and characters such as U+2033 double prime are still whole: their
  // decomposition is worse than their mapping. Then decompose (U+FE58 small em dash becomes U+2014; other accented
  // letters become a base letter and marks), drop the combining diacritical marks U+0300-U+036F, and map again for
  // what decomposition produced (a Cyrillic or Greek base letter, U+2014).
  const decomposed = mapKnown(input.replace(DROP, "").replace(MIXED_NUMBER, "$1 ").normalize("NFC"))
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  const mapped = mapKnown(decomposed);
  // Unicode spaces (NBSP, en/em space, ...) become a space; the rest outside printable ASCII becomes UNKNOWN.
  return mapped
    // NBSP (U+00A0), en quad..hair space (U+2000-U+200A), narrow NBSP (U+202F),
    // medium math space (U+205F), ideographic space (U+3000).
    .replace(/[\s\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    // Zero-width space, non-joiner, joiner (U+200B-U+200D) and BOM / zero-width no-break space (U+FEFF).
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[\ud800-\udbff][\udc00-\udfff]|[^\x20-\x7e]/g, UNKNOWN);
}

/**
 * What the extension sends as a cue: folded, whitespace-normalized, capped to CUE_MAX. Empty when nothing usable is
 * left, or when more than half of the non-space characters are ones the bar's fonts cannot show (another script).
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
  // The share of unknown characters is judged before they are collapsed, so a line in another script still counts
  // as such. A "?" typed in the text is not unknown.
  const folded = foldEach(cut);
  const visible = folded.replace(/ /g, "");
  const unknown = visible.split(UNKNOWN).length - 1;
  return unknown * 2 > visible.length ? "" : sanitizeCue(collapseUnknown(folded));
}
