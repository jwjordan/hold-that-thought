/**
 * Writes the bar app's catalog icons: an amber block of light held on a dark bar, the same mark as the
 * Chrome companion's toolbar icon, drawn pixel by pixel for the small sizes.
 *
 *   bar/src/appmeta/icon_front_8x8.png    8x8, RGB, 8 bits per channel
 *   bar/src/appmeta/icon_back_11x11.png   11x11, greyscale, 8 bits
 *
 * Node's own modules only. Run from the repository root: node tools/bar-icons.ts
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const COLOR_RGB = 2;
const COLOR_GREY = 0;

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A PNG from rows of pixels, each pixel given as its channel bytes (3 for RGB, 1 for grey). */
function png(rows: number[][][], colorType: number): Buffer {
  const height = rows.length;
  const width = rows[0]!.length;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = colorType;
  const lines: Buffer[] = [];
  for (const row of rows) {
    lines.push(Buffer.from([0])); // filter: none
    for (const px of row) lines.push(Buffer.from(px));
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(lines))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Turns a picture drawn in characters into pixels, one palette entry per character. */
function paint(picture: string[], palette: Record<string, number[]>): number[][][] {
  return picture.map((line) => Array.from(line, (ch) => {
    const px = palette[ch];
    if (px === undefined) throw new Error("no color for " + JSON.stringify(ch));
    return px;
  }));
}

// "." is unlit, "e" the bar's edge, "b" the bar, "A" the amber block.
const FRONT = [
  "........",
  ".eeeeee.",
  "ebbbbbbe",
  "ebAAAbbe",
  "ebAAAbbe",
  "ebbbbbbe",
  ".eeeeee.",
  "........",
];

const BACK = [
  "...........",
  "...........",
  ".eeeeeeeee.",
  "ebbbbbbbbbe",
  "ebAAAAbbbbe",
  "ebAAAAbbbbe",
  "ebAAAAbbbbe",
  "ebbbbbbbbbe",
  ".eeeeeeeee.",
  "...........",
  "...........",
];

const RGB: Record<string, number[]> = {
  ".": [0x00, 0x00, 0x00],
  e: [0x2f, 0x6b, 0x5a],
  b: [0x19, 0x30, 0x2a],
  A: [0xff, 0xb0, 0x00],
};

const GREY: Record<string, number[]> = {
  ".": [0x00],
  e: [0x70],
  b: [0x30],
  A: [0xff],
};

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "bar", "src", "appmeta");
writeFileSync(join(out, "icon_front_8x8.png"), png(paint(FRONT, RGB), COLOR_RGB));
writeFileSync(join(out, "icon_back_11x11.png"), png(paint(BACK, GREY), COLOR_GREY));
console.log("icons written to " + out);
