/**
 * Every position, font and colour the app draws with, in one place so a pass with screenshots can tune them.
 * Rows are where a capital letter's top pixel lands; `text.ts` turns them into element `y` from the font's metrics.
 */
import type { DeviceFont } from "@busy-app/busy-lib";

/** Front display, facing the room. RGB. */
export const FRONT_W = 72;
export const FRONT_H = 16;
/** Widest a front label may be, leaving a pixel each side. */
export const FRONT_LABEL_MAX = 70;
/** Tried in order; the first whose measured width fits FRONT_LABEL_MAX is used. */
export const FRONT_FONTS: readonly DeviceFont[] = ["extra_large", "bold", "small"];
/**
 * Each glyph's advance ends in one blank column, so a label's ink is its measured width less this. The front label is
 * centred on its ink, not its advance: FOCUS otherwise sat a pixel left (16 px clear on the left, 18 on the right).
 */
export const FRONT_TRAILING_BLANK = 1;
export const FRONT_IDLE_COLOR = "#35D08AFF";
export const FRONT_HELD_COLOR = "#FFB000FF";

/** Rear display, facing the owner. Greyscale: white and greys only. */
export const REAR_W = 160;
export const REAR_H = 80;
export const REAR_MARGIN_X = 4;
/**
 * While an app runs, the firmware draws a status column (Wi-Fi, sound, USB, battery) on the right of the rear
 * display, over the app's elements. Measured on the emulator (firmware 1.5.1 and 1.3.1): its leftmost pixel is x = 149 (the USB icon).
 */
export const REAR_STATUS_X = 149;
/** Clear pixels between the app's content and the status column. */
export const REAR_STATUS_GAP = 7;
/**
 * Width of the app's content: from the left margin to just before the gap, so everything ends at x = 141, where
 * the firmware's own menu ends.
 */
export const REAR_TEXT_W = REAR_STATUS_X - REAR_STATUS_GAP - REAR_MARGIN_X;

export const HEADER_FONT: DeviceFont = "small";
export const HEADER_ROW = 3;

/** Cue lines per page, and the row of each line's capitals. */
export const LINES_PER_PAGE = 3;
export const BODY_ROWS: readonly number[] = [16, 28, 40];
/** The first line of the cue (and the activity in ready). */
export const BODY_FIRST_FONT: DeviceFont = "bold";
export const BODY_FONT: DeviceFont = "normal";

export const DIVIDER_ROW = 62;
export const FOOTER_FONT: DeviceFont = "small";
export const FOOTER_ROW = 69;

export const WHITE = "#FFFFFFFF";
export const GREY = "#9A9A9AFF";
export const DIVIDER_COLOR = "#5A5A5AFF";

/** Drawn under this priority; 50 is the platform default. */
export const PRIORITY = 50;

/** Stable element ids. */
export const ID = {
  frontLabel: "f_label",
  header: "r_head",
  pageMarker: "r_page",
  body: ["r_l0", "r_l1", "r_l2"] as readonly string[],
  divider: "r_div",
  footer: "r_foot",
} as const;

/** Every font the app measures; registered once at load. */
export const USED_FONTS: readonly DeviceFont[] = ["extra_large", "bold", "normal", "small"];
