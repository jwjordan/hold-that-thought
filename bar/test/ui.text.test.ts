import { test } from "node:test";
import assert from "node:assert/strict";
import { fit, largestFitting, pageCountOf, pageLines, widthOf, wrap, yForRow, capHeight } from "../src/ui/text.ts";
import { awayText, elapsedText, heldHeader, retryHeader, statsText } from "../src/ui/copy.ts";
import { BODY_FIRST_FONT, BODY_FONT, FRONT_FONTS, FRONT_LABEL_MAX, REAR_TEXT_W } from "../src/ui/theme.ts";
import { HELD_LABELS, IDLE_LABELS } from "../src/io/settings.ts";

function lineWidths(lines: string[]): number[] {
  return lines.map((l, i) => widthOf(l, i === 0 ? BODY_FIRST_FONT : BODY_FONT));
}

test("a short cue is one line", () => {
  assert.deepEqual(wrap("Check West renewals", REAR_TEXT_W), ["Check West renewals"]);
});

test("an exact fit stays on one line; one pixel less wraps", () => {
  const cue = "Check West renewals before";
  const w = widthOf(cue, BODY_FIRST_FONT);
  assert.deepEqual(wrap(cue, w), [cue]);
  assert.deepEqual(wrap(cue, w - 1), ["Check West renewals", "before"]);
});

test("a 240-character cue wraps within the width, keeps every word and pages by three", () => {
  const words = "Check the West region renewals before revising the Q3 plan and send notes to Dana".split(" ");
  let cue = "";
  for (let i = 0; cue.length < 240; i++) cue += (cue === "" ? "" : " ") + words[i % words.length];
  cue = cue.slice(0, 240).trim();
  const lines = wrap(cue, REAR_TEXT_W);
  for (const w of lineWidths(lines)) assert.ok(w <= REAR_TEXT_W, "line width " + w);
  assert.equal(lines.join(" "), cue);
  assert.ok(lines.length >= 7, "lines " + lines.length);
  assert.equal(pageCountOf(lines.length), Math.ceil(lines.length / 3));
  assert.deepEqual(pageLines(lines, 1), lines.slice(3, 6));
  const last = pageCountOf(lines.length) - 1;
  assert.deepEqual(pageLines(lines, 99), lines.slice(last * 3));
  assert.deepEqual(pageLines(lines, -1), lines.slice(0, 3));
});

test("a word longer than a line is broken at the width", () => {
  const word = "W".repeat(40);
  const lines = wrap("go " + word + " now", REAR_TEXT_W);
  assert.equal(lines[0], "go");
  for (const w of lineWidths(lines)) assert.ok(w <= REAR_TEXT_W);
  assert.equal(lines.slice(1).join("").replace(" now", ""), word);
  assert.equal(lines.join(" ").replace(/ /g, ""), ("go" + word + "now"));
  // A line width smaller than one glyph still makes progress.
  assert.deepEqual(wrap("WW", 1), ["W", "W"]);
});

test("page count and slicing", () => {
  assert.equal(pageCountOf(0), 1);
  assert.equal(pageCountOf(3), 1);
  assert.equal(pageCountOf(4), 2);
  assert.equal(pageCountOf(7), 3);
  assert.deepEqual(pageLines(["a", "b", "c", "d"], 1), ["d"]);
});

test("elapsed formatting", () => {
  assert.equal(elapsedText(0), "JUST NOW");
  assert.equal(elapsedText(1), "1 MIN");
  assert.equal(elapsedText(59), "59 MIN");
  assert.equal(elapsedText(60), "1 H 0 MIN");
  assert.equal(elapsedText(125), "2 H 5 MIN");
  assert.equal(heldHeader(0), "HELD  JUST NOW");
  assert.equal(retryHeader(0), "STILL HELD  JUST NOW");
  assert.equal(heldHeader(7), "HELD  7 MIN");
  assert.equal(retryHeader(125), "STILL HELD  2 H 5 MIN");
  assert.equal(awayText(0), "Away under a minute");
  assert.equal(awayText(4), "Away 4 min");
  assert.equal(statsText(0, 0), "No interruptions today");
  assert.equal(statsText(1, 3), "Today: 1 hold, 3 min");
  assert.equal(statsText(3, 21), "Today: 3 holds, 21 min");
});

test("every front label option fits 70 px in its chosen font", () => {
  for (const label of [...HELD_LABELS, ...IDLE_LABELS.filter((l) => l !== "off")]) {
    const font = largestFitting(label, FRONT_FONTS, FRONT_LABEL_MAX);
    assert.ok(widthOf(label, font) <= FRONT_LABEL_MAX, label + " in " + font);
    assert.equal(font, "extra_large", label);
  }
  // Falls back down the ladder when the big font does not fit.
  assert.equal(largestFitting("BACK SOON", FRONT_FONTS, 64), "bold");
  assert.equal(largestFitting("BACK SOON", FRONT_FONTS, 10), "small");
});

test("fit truncates with an ellipsis within the width", () => {
  assert.equal(fit("Email", "bold", REAR_TEXT_W), "Email");
  const long = fit("WWWWWWWWWWWWWWWWWWWW", "bold", REAR_TEXT_W);
  assert.ok(long.endsWith("..."));
  assert.ok(widthOf(long, "bold") <= REAR_TEXT_W);
});

test("rows map to element y through the font's cap box", () => {
  assert.equal(yForRow(16, "bold"), 14);
  assert.equal(yForRow(3, "small"), 1);
  assert.equal(capHeight("extra_large"), 10);
});
