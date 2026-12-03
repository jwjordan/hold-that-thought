/**
 * Writes the toolbar icons (16, 32, 48, 128 px): an amber block of light on a dark bar.
 * Node's own modules only; run with `npm run icons`. The PNGs are committed under assets/icons/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

type RGBA = [number, number, number, number];

const CLEAR: RGBA = [0, 0, 0, 0];
const BAR: RGBA = [0x19, 0x30, 0x2a, 255];
const EDGE: RGBA = [0x16, 0x3f, 0x34, 255];
const AMBER: RGBA = [0xff, 0xb0, 0x00, 255];

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function png(size: number, pixel: (x: number, y: number) => RGBA): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) raw.set(pixel(x, y), row + 1 + x * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The mark on a grid of 16 cells, scaled up in whole pixels so it stays crisp. */
function mark(size: number): (x: number, y: number) => RGBA {
  const cell = size / 16;
  return (x, y) => {
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const inBar = cy >= 3 && cy <= 12 && cx >= 0 && cx <= 15;
    const corner = (cx === 0 || cx === 15) && (cy === 3 || cy === 12);
    if (!inBar || corner) return CLEAR;
    if (cx >= 3 && cx <= 7 && cy >= 6 && cy <= 9) return AMBER;
    if (cy === 3 || cy === 12 || cx === 0 || cx === 15) return EDGE;
    return BAR;
  };
}

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "icons");
mkdirSync(out, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  writeFileSync(join(out, `icon-${size}.png`), png(size, mark(size)));
}
console.log("icons written to " + out);
