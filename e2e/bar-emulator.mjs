#!/usr/bin/env node
// Drives Hold That Thought on a running BUSY Bar Emulator through the whole app and checks each step.
// Plain Node 24, no dependencies. It builds and installs nothing: install the app first
// (from bar/: npm run build && npx busy-cli app install --addr <addr>), then:
//
//   node e2e/bar-emulator.mjs [--addr 127.0.0.1:8640] [--shots <dir>] [--catalog <repo root>]
//
// One line per step; on the first failed check it prints the reason and exits 1. With --shots, a front and a rear PNG
// per step at true size (72x16 RGB, 160x80 greyscale). With --catalog, the four catalog pairs are also written to
// <root>/bar/screenshots/ (true size) and <root>/docs/screens/ (front 8x, rear 4x).
// If the firmware's API is older than the manifest's api_version it prints one line and exits 2. It also fails at once
// when the app's settings on the bar are not the defaults (the frame checks assume them).
// The script advances the emulator's clock (twice by eleven minutes, through /_emu/time); that cannot be put back.
// It overwrites the app's inbox.json and leaves the app stopped at the end.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const MANIFEST = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "bar", "src", "appmeta", "manifest.json"), "utf8"));
const APP = MANIFEST.id;
const DIR = "/ext/apps_data/js_apps/" + APP + "/";
const CUE = "Check West renewals before revising Q3.";
const LONG_CUE = (() => {
  const words = "Ask finance whether the West region renewals slipped into Q4 before revising the Q3 forecast, and confirm the churn assumption with Priya; then update slide 12 and send the deck to Dana.".split(" ");
  let s = "";
  for (let i = 0; s.length < 240; i++) s += (s ? " " : "") + words[i % words.length];
  s = s.slice(0, 240);
  return s.endsWith(" ") ? s.slice(0, 239) + "." : s;
})();
// The firmware's status column on the rear (Wi-Fi, sound, USB, battery) starts at x = 149; the app keeps x >= 142 clear.
const REAR_APP_END = 142;
const STATUS_X = 149;

const args = process.argv.slice(2);
function opt(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}
const BASE = "http://" + opt("--addr", "127.0.0.1:8640");
const SHOTS = opt("--shots", null);
const CATALOG = opt("--catalog", null);

class Fail extends Error {}
function check(cond, reason) {
  if (!cond) throw new Fail(reason);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(method, path, body, type = "application/octet-stream") {
  let text;
  let res;
  try {
    res = await fetch(BASE + path, { method, body, headers: body === undefined ? {} : { "Content-Type": type }, signal: AbortSignal.timeout(5000) });
    text = await res.text();
  } catch (err) {
    throw new Fail(method + " " + path + ": " + (err?.name === "TimeoutError" ? "no answer within 5 s" : String(err?.message ?? err)));
  }
  if (!res.ok) throw new Fail(method + " " + path + " answered " + res.status + ": " + text.slice(0, 120));
  return text;
}
const emuState = async () => JSON.parse(await http("GET", "/_emu/state"));
const press = (key, long = false) => http("POST", "/_emu/press?key=" + key + (long ? "&long=1" : ""));
async function readJson(file) {
  try {
    return JSON.parse(await http("GET", "/api/storage/read?path=" + encodeURIComponent(DIR + file)));
  } catch {
    return null;
  }
}
const outbox = () => readJson("outbox.json");
const writeInbox = (text) => http("POST", "/api/storage/write?path=" + encodeURIComponent(DIR + "inbox.json"), text);
let seq = 0;
function inbox(thought, result = null) {
  seq += 1;
  return writeInbox(JSON.stringify({ v: 1, seq, thought, result }));
}
/** The bar's clock, which a linked thought's capturedAt is measured against. */
const barNow = async () => (await emuState()).clock.now;

/** Polls `get` until `pred` holds; returns { value, ms }. */
async function until(get, pred, timeoutMs, what) {
  const t0 = Date.now();
  for (;;) {
    const value = await get();
    if (pred(value)) return { value, ms: Date.now() - t0 };
    if (Date.now() - t0 > timeoutMs) throw new Fail(what + " not seen within " + timeoutMs + " ms (last: " + JSON.stringify(value) + ")");
    await sleep(100);
  }
}

// --- Frames -------------------------------------------------------------------------------------------------------

/** { front: RGB bytes 72x16, back: grey bytes 160x80 (0..255) }. */
async function grab() {
  const f = Buffer.from(await http("GET", "/api/screen?display=0"), "base64");
  const b = Buffer.from(await http("GET", "/api/screen?display=1"), "base64");
  check(f.length === 72 * 16 * 3, "front frame has " + f.length + " bytes");
  check(b.length === 160 * 80 / 2, "rear frame has " + b.length + " bytes");
  const front = Buffer.alloc(f.length);
  for (let i = 0; i < f.length; i += 3) {
    front[i] = f[i + 2];
    front[i + 1] = f[i + 1];
    front[i + 2] = f[i];
  }
  const back = Buffer.alloc(160 * 80);
  for (let i = 0; i < b.length; i++) {
    back[2 * i] = (b[i] & 15) * 17;
    back[2 * i + 1] = (b[i] >> 4) * 17;
  }
  return { front, back };
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const byte of buf) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}
/** PNG, 8 bits per channel; `channels` 3 (RGB) or 1 (grey); each pixel repeated `scale` times both ways. */
function png(pixels, w, h, channels, scale = 1) {
  const W = w * scale;
  const rows = Buffer.alloc((W * channels + 1) * h * scale);
  let o = 0;
  for (let y = 0; y < h * scale; y++) {
    rows[o++] = 0;
    const sy = Math.floor(y / scale);
    for (let x = 0; x < W; x++) {
      const i = (sy * w + Math.floor(x / scale)) * channels;
      for (let c = 0; c < channels; c++) rows[o++] = pixels[i + c];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(h * scale, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 3 ? 2 : 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** Lit front pixels and whether they are mostly amber (held) or green (idle). */
function frontColour(front) {
  let lit = 0, amber = 0, green = 0;
  for (let i = 0; i < front.length; i += 3) {
    const [r, g, b] = [front[i], front[i + 1], front[i + 2]];
    if (r + g + b < 60) continue;
    lit++;
    if (r > 180 && b < 80) amber++;
    else if (g > 150 && r < 120) green++;
  }
  return { lit, colour: amber > lit / 2 ? "amber" : green > lit / 2 ? "green" : "other" };
}
/** Lit pixels of the rear in a box. */
function litIn(back, x0, y0, x1, y1) {
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (back[y * 160 + x]) n++;
  return n;
}
const region = (back, x0, y0, x1, y1) => {
  const out = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out.push(back[y * 160 + x]);
  return Buffer.from(out);
};
/** The full-height strip of the rear from x0 to x1. */
const column = (back, x0, x1) => region(back, x0, 0, x1, 80);
/** The rear's header line (HELD, STILL HELD, READY, ...) and footer line (today's stats in Ready), app columns only. */
const header = (fr) => region(fr.back, 0, 0, 100, 15);
const footer = (fr) => region(fr.back, 0, 63, REAR_APP_END, 80);
const sameRear = (a, b) => a.back.equals(b.back);

// --- Steps --------------------------------------------------------------------------------------------------------

let statusColumn = null;
let readyBefore = null; // the Ready frame before the first hold
let heldStandalone = null; // the plain held frame of a hold on the bar alone
let prev = null;
let n = 0;
let heapPeak = 0;
const catalog = {};

/** Checks the frames every step shares and saves them. `front`: the expected front colour; `changed: false`: the frame must equal the previous one; `app: false`: skip the app-only checks. */
async function frames(name, { front: want, changed = true, app = true } = {}) {
  let fr = await grab();
  // The app writes the outbox before it draws: when a change is expected, wait for it (up to 3 s), and for the wanted front colour
  // (an intermediate frame, such as "Reopening...", can change the rear before the front is drawn). One shared deadline.
  const unsettled = () => fr.front.equals(prev.front) && fr.back.equals(prev.back) || (want && frontColour(fr.front).colour !== want);
  for (const t0 = Date.now(); changed && prev !== null && unsettled() && Date.now() - t0 < 3000; ) {
    await sleep(100);
    fr = await grab();
  }
  if (app) {
    const fc = frontColour(fr.front);
    check(fc.lit > 20, "front is blank");
    if (want) check(fc.colour === want, "front is " + fc.colour + ", expected " + want);
    check(litIn(fr.back, REAR_APP_END, 0, STATUS_X, 80) === 0, "app content in the gap before the status column (x 142-148)");
    if (statusColumn !== null) check(column(fr.back, STATUS_X, 160).equals(statusColumn), "the status column (x >= 149) differs: app content under it");
  }
  if (prev !== null) {
    const same = fr.front.equals(prev.front) && fr.back.equals(prev.back);
    if (changed) check(!same, "frame did not change since the previous step");
    else check(same, "frame changed");
  }
  if (SHOTS) {
    const base = join(SHOTS, String(n).padStart(2, "0") + "-" + name);
    writeFileSync(base + "-front.png", png(fr.front, 72, 16, 3));
    writeFileSync(base + "-back.png", png(fr.back, 160, 80, 1));
  }
  prev = fr;
  return fr;
}

async function heap() {
  const s = await emuState();
  const p = s.running?.stats?.heapPeak;
  if (typeof p === "number" && p > heapPeak) heapPeak = p;
  return s;
}

/** True when version `a` ("x.y.z") is older than `b`. */
function older(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

async function step(name, fn) {
  n += 1;
  const note = await fn();
  await heap().catch(() => {});
  console.log("ok  " + String(n).padStart(2) + " " + name + (note ? "  (" + note + ")" : ""));
}

const isRunning = async () => (await emuState()).running?.id === APP;
const launch = () => http("POST", "/api/apps/launch?app_id=" + APP);

async function main() {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const st = await emuState();
  console.log("emulator " + BASE + "  firmware " + st.firmware?.name + " (" + st.firmware?.commit + ")  API " + st.api_version);
  if (typeof st.api_version !== "string" || !/^\d+\.\d+\.\d+$/.test(st.api_version)) {
    console.log("FAIL  the emulator reported no valid api_version (got " + JSON.stringify(st.api_version) + ")");
    process.exit(1);
  }
  if (older(st.api_version, MANIFEST.api_version)) {
    console.log("FAIL  firmware API " + st.api_version + " is older than the app's api_version " + MANIFEST.api_version);
    process.exit(2);
  }
  // The frame checks assume the default settings (a green FOCUS front when idle): read them, never change them.
  const want = Object.fromEntries(Object.entries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "bar", "src", "appmeta", "settings.json"), "utf8")).fields).map(([k, f]) => [k, f.default]));
  const got = JSON.parse(await http("GET", "/api/apps/settings?app_id=" + APP)).values ?? {};
  const differ = Object.keys(want).filter((k) => got[k] !== want[k]);
  if (differ.length > 0) {
    console.log("FAIL  the app's settings on the bar are not the defaults (" + differ.map((k) => k + "=" + JSON.stringify(got[k])).join(", ") + "); reset them in the bar's app settings");
    process.exit(1);
  }
  if (await isRunning()) {
    await http("POST", "/api/apps/quit");
    await until(isRunning, (r) => !r, 5000, "app stopped before the run");
  }
  // The status column as the firmware draws it with no app running.
  await sleep(500);
  statusColumn = column((await grab()).back, STATUS_X, 160);
  const before = await outbox();
  const old = await readJson("inbox.json");
  seq = Math.max(before?.seenSeq ?? 0, old?.seq ?? 0, before?.seq ?? 0);
  await inbox(null);

  await step("ready", async () => {
    await launch();
    let note;
    let { value } = await until(outbox, (o) => o?.open === true && o.seenSeq === seq, 5000, "outbox open:true with seenSeq " + seq);
    if (value.heldId !== null && value.resume === null) {
      // A standalone hold left by an earlier, interrupted run: end it so the run starts from Ready.
      await press("start");
      ({ value } = await until(outbox, (o) => o?.heldId === null, 3000, "the leftover hold ended"));
      await sleep(3500);
      note = "ended a hold left by an earlier run";
    }
    check(value.heldId === null && value.resume === null, "ready outbox holds something: " + JSON.stringify(value));
    await sleep(500);
    readyBefore = await frames("ready", { front: "green" });
    return note;
  });

  await step("wheel changes the activity", async () => {
    await press("up");
    await sleep(600);
    await frames("wheel", { front: "green" });
    await press("down"); // back to the first activity
    await sleep(600);
    prev = await grab();
  });

  await step("standalone hold", async () => {
    await press("start");
    const { value } = await until(outbox, (o) => typeof o?.heldId === "string", 3000, "heldId set");
    check(value.resume === null, "standalone hold wrote a resume request: " + JSON.stringify(value));
    await sleep(600);
    heldStandalone = await frames("held-standalone", { front: "amber" });
  });

  let heldBeforeReturn, welcome;
  await step("return shows WELCOME BACK", async () => {
    await http("POST", "/_emu/time?pass=" + 11 * 60_000); // eleven minutes away
    await sleep(300);
    prev = heldBeforeReturn = await grab();
    await press("start");
    const { value } = await until(outbox, (o) => o?.heldId === null, 3000, "heldId cleared");
    check(value.resume === null, "standalone return wrote a resume request");
    await sleep(600);
    welcome = await frames("welcome", { front: "green" });
    check(!sameRear(welcome, heldBeforeReturn), "rear did not change from the held frame");
  });

  await step("ready after the banner", async () => {
    await sleep(3500);
    const fr = await frames("ready-stats", { front: "green" });
    check(!sameRear(fr, welcome), "rear is still the banner frame");
    check(!footer(fr).equals(footer(readyBefore)), "today's stats line is the same as before the hold");
    catalog[2] = fr;
  });

  const linkedId = "e2e-" + Date.now().toString(36);
  await step("linked cue adopted", async () => {
    await inbox({ id: linkedId, capturedAt: (await barNow()) - 7 * 60_000, cue: CUE });
    const { ms } = await until(outbox, (o) => o?.heldId === linkedId && o.seenSeq === seq, 5000, "heldId " + linkedId);
    await sleep(300);
    catalog[1] = await frames("held-linked", { front: "amber" });
    return "adopted in " + ms + " ms";
  });

  let requestId;
  let resumeSeenAt = 0;
  await step("Start writes a resume request", async () => {
    await press("start");
    const { value } = await until(outbox, (o) => o?.resume?.thoughtId === linkedId, 3000, "resume for " + linkedId);
    requestId = value.resume.requestId;
    resumeSeenAt = Date.now();
    await frames("resuming", { front: "amber" });
  });

  await step("no answer gives retry", async () => {
    // The app waits six seconds for an answer: 4 s after the script saw the request it must still be pending.
    await sleep(Math.max(0, resumeSeenAt + 4000 - Date.now()));
    const early = await outbox();
    check(early?.resume?.requestId === requestId, "resume no longer pending " + (Date.now() - resumeSeenAt) + " ms after it was seen: " + JSON.stringify(early?.resume));
    await until(outbox, (o) => o?.resume === null, 9000, "resume back to null");
    const ms = Date.now() - resumeSeenAt;
    check((await outbox())?.heldId === linkedId, "thought no longer held after retry");
    const fr = await frames("retry", { front: "amber" });
    check(!header(fr).equals(header(catalog[1])), "rear header is the plain held one, not STILL HELD");
    return "resume cleared " + ms + " ms after it was seen";
  });

  await step("Start again, reopened answer clears it", async () => {
    await press("start");
    const { value } = await until(outbox, (o) => o?.resume?.thoughtId === linkedId && o.resume.requestId !== requestId, 3000, "a new resume");
    const t0 = Date.now();
    await inbox(null, { thoughtId: linkedId, requestId: value.resume.requestId, outcome: "reopened" });
    await until(outbox, (o) => o?.resume === null && o.heldId === null && o.seenSeq === seq, 5000, "resume and heldId cleared");
    const ms = Date.now() - t0;
    catalog[4] = await frames("reopened", { front: "green" });
    await sleep(3500); // the banner ends
    prev = await grab();
    check(!sameRear(catalog[4], prev), "rear right after the answer is the same as Ready after the banner: no REOPENED banner");
    return "cleared " + ms + " ms after the answer";
  });

  const longId = "e2e-long-" + Date.now().toString(36);
  await step("240-character cue pages with the wheel", async () => {
    await inbox({ id: longId, capturedAt: (await barNow()) - 3 * 60_000, cue: LONG_CUE });
    await until(outbox, (o) => o?.heldId === longId, 5000, "heldId " + longId);
    await sleep(400);
    const p1 = await frames("long-page1", { front: "amber" });
    catalog[3] = p1;
    await press("up");
    await sleep(600);
    const p2 = await frames("long-page2", { front: "amber" });
    const marker = (fr) => region(fr.back, 100, 0, REAR_APP_END, 10);
    check(litIn(p1.back, 100, 0, REAR_APP_END, 10) > 0, "no page marker");
    check(!marker(p1).equals(marker(p2)), "page marker did not change");
    return LONG_CUE.length + " characters";
  });

  await step("long press dismisses", async () => {
    await press("ok", true);
    await until(outbox, (o) => o?.dismissedId === longId && o.heldId === null, 3000, "dismissedId " + longId);
    await sleep(300);
    await frames("dismissed", { front: "green" });
  });

  const keptId = "e2e-kept-" + Date.now().toString(36);
  await step("Back writes open:false and the app stops", async () => {
    await inbox({ id: keptId, capturedAt: (await barNow()) - 2 * 60_000, cue: "Reply to Sam about the Q3 numbers." });
    await until(outbox, (o) => o?.heldId === keptId, 5000, "heldId " + keptId);
    await press("back");
    await until(outbox, (o) => o?.open === false, 3000, "open:false");
    await until(isRunning, (r) => !r, 5000, "app stopped");
    await sleep(500);
    await frames("closed", { app: false });
  });

  await step("restart shows the linked thought again", async () => {
    await launch();
    await until(outbox, (o) => o?.open === true && o.heldId === keptId, 5000, "open:true holding " + keptId);
    await sleep(500);
    await frames("restarted", { front: "amber" });
  });

  await step("half-written inbox changes nothing", async () => {
    const o0 = await outbox();
    const fr0 = await grab();
    prev = fr0;
    await writeInbox('{"v":1,"seq":' + (seq + 1) + ',"thought":{"id":"e2e-half","capturedAt":1,"cue":"Half');
    await sleep(3000);
    const o1 = await outbox();
    check(JSON.stringify(o1) === JSON.stringify(o0), "outbox changed: " + JSON.stringify(o1));
    await frames("half-written", { front: "amber", changed: false });
  });

  await step("restart keeps a hold on the bar alone", async () => {
    // No thought in the inbox, so after the restart only the app's saved state (localStorage) can bring the hold back.
    await inbox(null);
    await until(outbox, (o) => o?.heldId === null && o.seenSeq === seq, 5000, "the linked thought cleared");
    await sleep(3500);
    const ready0 = await grab();
    await press("start");
    const { value } = await until(outbox, (o) => typeof o?.heldId === "string", 3000, "heldId set");
    check(value.resume === null, "standalone hold wrote a resume request: " + JSON.stringify(value));
    const id = value.heldId;
    await http("POST", "/_emu/time?pass=" + 11 * 60_000);
    await press("back");
    await until(outbox, (o) => o?.open === false, 3000, "open:false");
    await until(isRunning, (r) => !r, 5000, "app stopped");
    await sleep(500);
    prev = await grab();
    await launch();
    const { value: after } = await until(outbox, (o) => o?.open === true && o.seenSeq === seq, 5000, "open:true after the restart");
    check(after.heldId === id, "heldId after the restart is " + JSON.stringify(after.heldId) + ", expected " + id);
    await sleep(500);
    const fr = await frames("restarted-standalone", { front: "amber" });
    check(footer(fr).equals(footer(heldStandalone)), "rear after the restart is not a held frame of a hold on the bar alone");
    await press("start");
    await until(outbox, (o) => o?.heldId === null, 3000, "heldId cleared");
    await sleep(4000);
    prev = await grab();
    check(!footer(prev).equals(footer(ready0)), "today's stats line did not change after the restored hold ended");
  });

  // Cleanup: the thought cleared, the app stopped. (The emulator's clock stays advanced.)
  try {
    await inbox(null);
    await until(outbox, (o) => o?.heldId === null && o.seenSeq === seq, 5000, "thought cleared");
    if (await isRunning()) {
      await press("back");
      await until(isRunning, (r) => !r, 5000, "app stopped");
    }
  } catch (err) {
    console.log("FAIL  cleanup: " + (err instanceof Fail ? err.message : String(err?.stack ?? err).split("\n")[0]));
    process.exit(1);
  }
  console.log("heap peak " + heapPeak + " bytes");

  if (CATALOG) {
    for (const [i, fr] of Object.entries(catalog)) {
      for (const [dir, fs, bs] of [[join(CATALOG, "bar", "screenshots"), 1, 1], [join(CATALOG, "docs", "screens"), 8, 4]]) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "front-" + i + ".png"), png(fr.front, 72, 16, 3, fs));
        writeFileSync(join(dir, "back-" + i + ".png"), png(fr.back, 160, 80, 1, bs));
      }
    }
    console.log("catalog written under " + CATALOG);
  }
  console.log("all steps passed");
}

main().catch((err) => {
  console.log("FAIL  step " + (n || 0) + ": " + (err instanceof Fail ? err.message : String(err?.stack ?? err).split("\n")[0]));
  process.exit(1);
});
