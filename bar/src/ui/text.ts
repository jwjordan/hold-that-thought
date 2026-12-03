/** Measuring, wrapping and fitting text with the SDK's font metrics. No device calls. */
import { capBox, registerFontMaps, textWidth, type DeviceFont } from "@busy-app/busy-lib";
import { bold, extra_large, normal, small } from "@busy-app/busy-lib/fonts";
import { BODY_FIRST_FONT, BODY_FONT, LINES_PER_PAGE } from "./theme.ts";

// Only the fonts the app draws with: each map costs heap.
registerFontMaps(extra_large);
registerFontMaps(bold);
registerFontMaps(normal);
registerFontMaps(small);

/**
 * Width in pixels. Advances are additive (no kerning), so this sums single characters: the SDK's
 * measurement cache then holds at most one entry per character per font, whatever the cue says.
 */
export function widthOf(text: string, font: DeviceFont): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) w += textWidth(text.charAt(i), font);
  return w;
}

/** Element `y` that puts the top of a capital on `row`. */
export function yForRow(row: number, font: DeviceFont): number {
  return row - capBox(font).top;
}

/** Height of a capital, in pixels. */
export function capHeight(font: DeviceFont): number {
  return capBox(font).height;
}

/** The font for wrapped line `index`: the first line is bold, the rest regular. */
export function lineFont(index: number): DeviceFont {
  return index === 0 ? BODY_FIRST_FONT : BODY_FONT;
}

/**
 * Word-wraps `text` (single spaces, as sanitizeCue leaves it) to `maxWidth`. Line 0 is measured in the
 * bold font, later lines in the regular one. A word longer than a line is broken at the last character that fits.
 */
export function wrap(text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  const words = text.split(" ");
  let line = "";
  let lineW = 0;
  for (let i = 0; i < words.length; i++) {
    let word = words[i]!;
    if (word === "") continue;
    for (;;) {
      const font = lineFont(lines.length);
      const wordW = widthOf(word, font);
      if (line === "") {
        if (wordW <= maxWidth) {
          line = word;
          lineW = wordW;
          break;
        }
        // Too long for any line: cut at the last character that fits (at least one).
        let cut = 0;
        let w = 0;
        while (cut < word.length) {
          const cw = textWidth(word.charAt(cut), font);
          if (w + cw > maxWidth && cut > 0) break;
          w += cw;
          cut++;
        }
        lines.push(word.slice(0, cut));
        word = word.slice(cut);
        if (word === "") break;
        continue;
      }
      const joined = lineW + widthOf(" ", font) + wordW;
      if (joined <= maxWidth) {
        line += " " + word;
        lineW = joined;
        break;
      }
      lines.push(line);
      line = "";
      lineW = 0;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

/** Pages of LINES_PER_PAGE lines; at least one. */
export function pageCountOf(lineCount: number): number {
  return lineCount <= LINES_PER_PAGE ? 1 : Math.ceil(lineCount / LINES_PER_PAGE);
}

/** The lines of page `page`, clamped into range. */
export function pageLines(lines: readonly string[], page: number): string[] {
  const last = pageCountOf(lines.length) - 1;
  const p = page < 0 ? 0 : page > last ? last : page;
  return lines.slice(p * LINES_PER_PAGE, p * LINES_PER_PAGE + LINES_PER_PAGE);
}

/** `text` cut to fit `maxWidth`, ending in "..." when cut. */
export function fit(text: string, font: DeviceFont, maxWidth: number): string {
  if (widthOf(text, font) <= maxWidth) return text;
  const room = maxWidth - widthOf("...", font);
  let w = 0;
  let cut = 0;
  while (cut < text.length) {
    const cw = textWidth(text.charAt(cut), font);
    if (w + cw > room) break;
    w += cw;
    cut++;
  }
  return text.slice(0, cut).replace(/ +$/, "") + "...";
}

/** The first font in `fonts` whose width for `text` is at most `maxWidth`; the last one if none fits. */
export function largestFitting(text: string, fonts: readonly DeviceFont[], maxWidth: number): DeviceFont {
  for (let i = 0; i < fonts.length; i++) {
    if (widthOf(text, fonts[i]!) <= maxWidth) return fonts[i]!;
  }
  return fonts[fonts.length - 1]!;
}
