import { test } from "node:test";
import assert from "node:assert/strict";
import type { ViewModel } from "../src/core/view.ts";
import type { Mode } from "../src/core/types.ts";
import { createRear, frontElements, type Element } from "../src/ui/screens.ts";
import { widthOf } from "../src/ui/text.ts";
import { FRONT_HELD_COLOR, FRONT_IDLE_COLOR, FRONT_TRAILING_BLANK, FRONT_W, ID, REAR_MARGIN_X, REAR_STATUS_X, REAR_TEXT_W } from "../src/ui/theme.ts";
import { HELD_LABELS, IDLE_LABELS } from "../src/io/settings.ts";

const LABELS = { heldLabel: "IN CHAT", idleLabel: "FOCUS" };
const CUE = "Check West renewals before revising Q3.";
const LONG = "Check the West region renewals before revising the Q3 plan, then send the notes to Dana and the rest of the team so they know where the numbers stand today.";

function view(over: Partial<ViewModel>): ViewModel {
  return {
    mode: "ready", linked: false, heldLinked: false, cue: "", activity: "Deep work",
    elapsedMin: 0, awayMin: 0, atCap: false, page: 0, statsCount: 0, statsMin: 0, ...over,
  };
}

function textOf(els: Element[], id: string): string | undefined {
  const el = els.find((e) => e.id === id);
  return el !== undefined && el.type === "text" ? el.text : undefined;
}

function rearOf(v: ViewModel): Element[] {
  return createRear().rear(v);
}

test("rear, ready: header, activity, hint, divider, stats", () => {
  const els = rearOf(view({ statsCount: 3, statsMin: 21 }));
  assert.equal(textOf(els, ID.header), "READY");
  assert.equal(textOf(els, ID.body[0]!), "Deep work");
  assert.equal(textOf(els, ID.body[1]!), "Turn the wheel to change");
  assert.equal(textOf(els, ID.body[2]!), undefined);
  assert.equal(textOf(els, ID.footer), "Today: 3 holds, 21 min");
  assert.ok(els.some((e) => e.id === ID.divider && e.type === "rectangle"));
  assert.equal(textOf(rearOf(view({})), ID.footer), "No interruptions today");
});

const rows: Array<[string, Partial<ViewModel>, string, string]> = [
  ["held, linked", { mode: "held", heldLinked: true, elapsedMin: 7 }, "HELD  7 MIN", "Press START to reopen"],
  ["held, standalone", { mode: "held", elapsedMin: 0 }, "HELD  JUST NOW", "Press START when you are back"],
  ["held, an hour", { mode: "held", heldLinked: true, elapsedMin: 125 }, "HELD  2 H 5 MIN", "Press START to reopen"],
  ["resuming", { mode: "resuming", heldLinked: true, elapsedMin: 7 }, "HELD  7 MIN", "Reopening..."],
  ["retry", { mode: "retry", heldLinked: true, elapsedMin: 8 }, "STILL HELD  8 MIN", "Press START to retry"],
  ["reopened, linked", { mode: "reopened", heldLinked: true, awayMin: 4 }, "REOPENED", "Away 4 min"],
  ["reopened, standalone", { mode: "reopened", awayMin: 0 }, "WELCOME BACK", "Away under a minute"],
  ["held, at the 24-hour cap", { mode: "held", heldLinked: true, elapsedMin: 1440, atCap: true }, "HELD  OVER 24 H", "Press START to reopen"],
  ["resuming, at the cap", { mode: "resuming", heldLinked: true, elapsedMin: 1440, atCap: true }, "HELD  OVER 24 H", "Reopening..."],
  ["retry, at the cap", { mode: "retry", heldLinked: true, elapsedMin: 1440, atCap: true }, "STILL HELD  OVER 24 H", "Press START to retry"],
  ["reopened, at the cap", { mode: "reopened", heldLinked: true, awayMin: 1440, atCap: true }, "REOPENED", "Away over 24 h"],
];

for (const [name, over, header, footer] of rows) {
  test("rear, " + name, () => {
    const els = rearOf(view({ cue: CUE, ...over }));
    assert.equal(textOf(els, ID.header), header);
    assert.equal(textOf(els, ID.footer), footer);
    assert.equal(textOf(els, ID.body[0]!), "Check West renewals");
    assert.equal(textOf(els, ID.body[1]!), "before revising Q3.");
    assert.equal(textOf(els, ID.pageMarker), undefined, "no marker for one page");
  });
}

test("rear, first cue line bold, the rest regular; all inside the display", () => {
  const els = rearOf(view({ mode: "held", cue: LONG }));
  const fonts = ID.body.map((id) => {
    const el = els.find((e) => e.id === id);
    return el !== undefined && el.type === "text" ? el.font : undefined;
  });
  assert.deepEqual(fonts, ["bold", "normal", "normal"]);
  for (const el of els) {
    if (el.type !== "text") continue;
    assert.ok((el.x ?? 0) >= REAR_MARGIN_X && (el.x ?? 0) + widthOf(el.text, el.font) <= REAR_MARGIN_X + REAR_TEXT_W, el.id);
    assert.equal(el.display, "back");
    assert.match(el.text, /^[\x20-\x7e]+$/);
  }
});

test("rear, page marker and paging use the same wrap", () => {
  const rear = createRear();
  const v = view({ mode: "held", cue: LONG, page: 1 });
  const pages = rear.pageCount(v);
  assert.ok(pages >= 2);
  const els = rear.rear(v);
  assert.equal(textOf(els, ID.pageMarker), "2/" + pages);
  const marker = els.find((e) => e.id === ID.pageMarker)!;
  assert.equal((marker.x ?? 0) + widthOf("2/" + pages, "small"), REAR_MARGIN_X + REAR_TEXT_W);
  // Page 2 starts with a regular line.
  const first = els.find((e) => e.id === ID.body[0]);
  assert.ok(first !== undefined && first.type === "text" && first.font === "normal");
  // A page past the end shows the last page.
  assert.equal(textOf(rear.rear(view({ mode: "held", cue: LONG, page: 50 })), ID.pageMarker), pages + "/" + pages);
  // No cue: one page.
  assert.equal(rear.pageCount(view({})), 1);
  // Reopened shows page 1 without a marker.
  assert.equal(textOf(rear.rear(view({ mode: "reopened", cue: LONG, page: 1 })), ID.pageMarker), undefined);
});

test("front, ready and reopened show the idle label in green, centred", () => {
  for (const mode of ["ready", "reopened"] as Mode[]) {
    const els = frontElements(view({ mode, cue: CUE }), LABELS);
    assert.equal(els.length, 1);
    const el = els[0]!;
    assert.ok(el.type === "text");
    if (el.type !== "text") return;
    assert.equal(el.text, "FOCUS");
    assert.equal(el.color, FRONT_IDLE_COLOR);
    assert.equal(el.display, "front");
    const w = widthOf("FOCUS", el.font);
    // Centred on the ink: the advance ends in a blank column.
    assert.equal(el.x, 17, "FOCUS: 17 px clear each side");
    assert.ok(Math.abs((el.x ?? 0) * 2 + w - FRONT_TRAILING_BLANK - FRONT_W) <= 1, "centred");
    assert.equal(el.y, 1);
  }
});

test("front, idle label off is blank", () => {
  assert.deepEqual(frontElements(view({ mode: "ready" }), { heldLabel: "BUSY", idleLabel: "off" }), []);
  assert.deepEqual(frontElements(view({ mode: "reopened" }), { heldLabel: "BUSY", idleLabel: "off" }), []);
  assert.equal(frontElements(view({ mode: "held" }), { heldLabel: "BUSY", idleLabel: "off" }).length, 1);
});

test("front, held, resuming and retry show the public label in amber", () => {
  for (const mode of ["held", "resuming", "retry"] as Mode[]) {
    const el = frontElements(view({ mode, cue: CUE }), LABELS)[0]!;
    assert.ok(el.type === "text" && el.text === "IN CHAT" && el.color === FRONT_HELD_COLOR, mode);
  }
});

test("front never contains the cue, in any mode and with any label", () => {
  const cues = [CUE, LONG, "FOCUS", "IN CHAT", "x"];
  for (const mode of ["ready", "held", "resuming", "retry", "reopened"] as Mode[]) {
    for (const heldLabel of HELD_LABELS) {
      for (const idleLabel of IDLE_LABELS) {
        for (const cue of cues) {
          const els = frontElements(view({ mode, cue, activity: cue }), { heldLabel, idleLabel });
          for (const el of els) {
            assert.ok(el.type === "text");
            if (el.type !== "text") continue;
            assert.ok(el.text === heldLabel || el.text === idleLabel, mode + " " + el.text);
            assert.ok((el.x ?? 0) >= 1 && (el.x ?? 0) + widthOf(el.text, el.font) <= FRONT_W - 1);
          }
        }
      }
    }
  }
});

test("the ready activity is cut to fit", () => {
  const els = rearOf(view({ activity: "WWWWWWWWWWWWWWWWWWWW" }));
  const t = textOf(els, ID.body[0]!)!;
  assert.ok(t.endsWith("...") && widthOf(t, "bold") <= REAR_TEXT_W);
});

test("rear: nothing reaches the firmware's status column, with a gap", () => {
  assert.ok(REAR_MARGIN_X + REAR_TEXT_W <= REAR_STATUS_X - 4);
  const LONG3 = LONG + " " + LONG + " " + LONG;
  const views: Partial<ViewModel>[] = [
    { mode: "ready", activity: "WWWWWWWWWWWWWWWWWWWW", statsCount: 12, statsMin: 345 },
    { mode: "held", cue: LONG3, page: 1 },
    { mode: "retry", heldLinked: true, cue: LONG3, atCap: true },
    { mode: "resuming", heldLinked: true, cue: "W".repeat(240) },
    { mode: "reopened", heldLinked: true, cue: LONG3, awayMin: 1439 },
  ];
  for (const over of views) {
    for (const el of rearOf(view(over))) {
      const right = el.type === "text" ? (el.x ?? 0) + widthOf(el.text, el.font) : (el.x ?? 0) + (el.type === "rectangle" ? el.width : 0);
      assert.ok(right <= REAR_MARGIN_X + REAR_TEXT_W, over.mode + " " + el.id + " ends at " + right);
    }
  }
  const divider = rearOf(view({})).find((e) => e.id === ID.divider)!;
  assert.ok(divider.type === "rectangle" && divider.x === REAR_MARGIN_X && divider.width === REAR_TEXT_W);
  assert.ok(divider.type === "rectangle" && divider.border_width === 0);
});

test("rear: the longest headers fit beside the page marker", () => {
  for (const over of [{ mode: "retry", elapsedMin: 0 }, { mode: "held", elapsedMin: 0 }, { mode: "retry", atCap: true }, { mode: "retry", elapsedMin: 1439 }, { mode: "held", atCap: true }] as const) {
    const els = rearOf(view({ heldLinked: true, cue: LONG + " " + LONG + " " + LONG, ...over }));
    const header = els.find((e) => e.id === ID.header)!;
    const marker = els.find((e) => e.id === ID.pageMarker)!;
    assert.ok(header.type === "text" && marker.type === "text");
    assert.ok(marker.text.length >= 3, marker.text);
    assert.ok((header.x ?? 0) + widthOf(header.text, header.font) < (marker.x ?? 0), header.text + " | " + marker.text);
  }
});
