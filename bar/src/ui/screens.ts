/**
 * The two displays as element lists, from the core's ViewModel and the settings. Pure: the same input gives
 * the same elements. The front shows only a label from settings, never cue text.
 */
import type { DisplayDrawParams } from "@busy-app/busy-lib";
import type { ViewModel } from "../core/view.ts";
import {
  awayText,
  FOOT_REOPEN,
  FOOT_RESUMING,
  FOOT_RETRY,
  FOOT_STANDALONE,
  heldHeader,
  READY_HEADER,
  READY_HINT,
  REOPENED_HEADER,
  retryHeader,
  statsText,
  WELCOME_HEADER,
} from "./copy.ts";
import { capHeight, fit, largestFitting, lineFont, pageCountOf, pageLines, widthOf, wrap, yForRow } from "./text.ts";
import {
  BODY_FIRST_FONT,
  BODY_FONT,
  BODY_ROWS,
  DIVIDER_COLOR,
  DIVIDER_ROW,
  FOOTER_FONT,
  FOOTER_ROW,
  FRONT_FONTS,
  FRONT_H,
  FRONT_HELD_COLOR,
  FRONT_IDLE_COLOR,
  FRONT_LABEL_MAX,
  FRONT_TRAILING_BLANK,
  FRONT_W,
  GREY,
  HEADER_FONT,
  HEADER_ROW,
  ID,
  LINES_PER_PAGE,
  REAR_MARGIN_X,
  REAR_TEXT_W,
  WHITE,
} from "./theme.ts";
import type { DeviceFont } from "@busy-app/busy-lib";

export type Element = DisplayDrawParams["elements"][number];

/** What the screens need from the settings. */
export interface Labels {
  heldLabel: string;
  idleLabel: string;
}

function text(id: string, display: "front" | "back", value: string, font: DeviceFont, color: string, x: number, row: number): Element {
  return { id, type: "text", display, text: value, font, color, x, y: yForRow(row, font) };
}

/** The front label for a view, or null for a blank front. */
export function frontLabel(view: ViewModel, labels: Labels): { text: string; color: string } | null {
  if (view.mode === "ready" || view.mode === "reopened") {
    return labels.idleLabel === "off" ? null : { text: labels.idleLabel, color: FRONT_IDLE_COLOR };
  }
  return { text: labels.heldLabel, color: FRONT_HELD_COLOR };
}

/** Front elements: one label, its ink centred both ways, in the largest font that fits, or nothing. */
export function frontElements(view: ViewModel, labels: Labels): Element[] {
  const label = frontLabel(view, labels);
  if (label === null) return [];
  const font = largestFitting(label.text, FRONT_FONTS, FRONT_LABEL_MAX);
  const x = Math.floor((FRONT_W - (widthOf(label.text, font) - FRONT_TRAILING_BLANK)) / 2);
  const row = Math.floor((FRONT_H - capHeight(font)) / 2);
  return [text(ID.frontLabel, "front", label.text, font, label.color, x, row)];
}

/** Header and footer text for a view. */
export function rearCopy(view: ViewModel): { header: string; footer: string } {
  switch (view.mode) {
    case "ready":
      return { header: READY_HEADER, footer: statsText(view.statsCount, view.statsMin) };
    case "held":
      return { header: heldHeader(view.elapsedMin, view.atCap), footer: view.heldLinked ? FOOT_REOPEN : FOOT_STANDALONE };
    case "resuming":
      return { header: heldHeader(view.elapsedMin, view.atCap), footer: FOOT_RESUMING };
    case "retry":
      return { header: retryHeader(view.elapsedMin, view.atCap), footer: FOOT_RETRY };
    case "reopened":
      return { header: view.heldLinked ? REOPENED_HEADER : WELCOME_HEADER, footer: awayText(view.awayMin, view.atCap) };
  }
}

/**
 * Wraps a cue once and keeps the result for as long as the cue stays the same, so frames and wheel events
 * reuse it. `rear` and `pageCount` both read it, so the wheel pages what is drawn.
 */
export function createRear() {
  let cue = "";
  let lines: string[] = [];

  function linesOf(value: string): string[] {
    if (value !== cue) {
      cue = value;
      lines = value === "" ? [] : wrap(value, REAR_TEXT_W);
    }
    return lines;
  }

  /** Pages of the cue in this view; 1 when there is no cue. */
  function pageCount(view: ViewModel): number {
    return pageCountOf(linesOf(view.cue).length);
  }

  function rear(view: ViewModel): Element[] {
    const copy = rearCopy(view);
    const out: Element[] = [];
    out.push(text(ID.header, "back", copy.header, HEADER_FONT, GREY, REAR_MARGIN_X, HEADER_ROW));

    if (view.mode === "ready") {
      out.push(text(ID.body[0]!, "back", fit(view.activity, BODY_FIRST_FONT, REAR_TEXT_W), BODY_FIRST_FONT, WHITE, REAR_MARGIN_X, BODY_ROWS[0]!));
      out.push(text(ID.body[1]!, "back", READY_HINT, BODY_FONT, GREY, REAR_MARGIN_X, BODY_ROWS[1]!));
    } else {
      const all = linesOf(view.cue);
      const pages = pageCountOf(all.length);
      // REOPENED lasts three seconds and the wheel leaves it, so it shows the first page without a marker.
      const page = view.mode === "reopened" || view.page < 0 ? 0 : view.page >= pages ? pages - 1 : view.page;
      if (pages > 1 && view.mode !== "reopened") {
        const marker = page + 1 + "/" + pages;
        const x = REAR_MARGIN_X + REAR_TEXT_W - widthOf(marker, HEADER_FONT);
        out.push(text(ID.pageMarker, "back", marker, HEADER_FONT, GREY, x, HEADER_ROW));
      }
      const first = page * LINES_PER_PAGE;
      const shown = pageLines(all, page);
      for (let i = 0; i < shown.length; i++) {
        const font = lineFont(first + i);
        out.push(text(ID.body[i]!, "back", shown[i]!, font, WHITE, REAR_MARGIN_X, BODY_ROWS[i]!));
      }
    }

    out.push({
      id: ID.divider,
      type: "rectangle",
      display: "back",
      x: REAR_MARGIN_X,
      y: DIVIDER_ROW,
      width: REAR_TEXT_W,
      height: 1,
      fill: "solid",
      fill_colors: [DIVIDER_COLOR],
      border_width: 0, // the border defaults to 1 px of white, which covers a 1 px rule
    });
    out.push(text(ID.footer, "back", copy.footer, FOOTER_FONT, GREY, REAR_MARGIN_X, FOOTER_ROW));
    return out;
  }

  return { rear, pageCount };
}
