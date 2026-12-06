// Loads the real extension into Playwright's Chromium and drives it against the bar app on a BUSY Bar Emulator.
// Plain Node 24. Prints one line per scenario and exits non-zero when any scenario fails. See README.md.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const BAR = new URL(process.env.HTT_BAR ?? "http://127.0.0.1:8641").origin;
const BAR_HOST = new URL(BAR).host;
const KEY_FILE = process.env.HTT_EXT_KEY_FILE ?? "";
const SHOTS = process.env.HTT_SHOTS || null; // popup screenshots go there; none when unset
const APP_ID = "app.jwjordan.hold_that_thought";
const DATA = `/ext/apps_data/js_apps/${APP_ID}`;
const SENTENCE = "Check West renewals before revising Q3.";
// The bar's transliteration of the fixture's Cyrillic sentence (page.html #ru).
const RU_ON_BAR = "Proverit prodleniya na Zapade do peresmotra tretego kvartala.";
const FETCH_MS = 5000;
const EXEC_MS = 30_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Without the key the test copy gets a random id; an emulator that allows only one extension origin refuses it.
if (KEY_FILE === "") {
  const probe = `${BAR}/api/storage/read?path=${encodeURIComponent(DATA + "/outbox.json")}`;
  let plain, foreign;
  try {
    plain = (await fetch(probe, { signal: AbortSignal.timeout(FETCH_MS) })).status;
    foreign = (await fetch(probe, { headers: { Origin: "chrome-extension://" + "a".repeat(32) }, signal: AbortSignal.timeout(FETCH_MS) })).status;
  } catch (e) {
    console.log(`FAIL  the bar at ${BAR} did not answer (${e?.message ?? e})`);
    process.exit(1);
  }
  if (foreign !== plain) {
    console.log(
      `FAIL  HTT_EXT_KEY_FILE is not set: it names the extension key (base64) that gives the test copy the id the emulator at ${BAR} allows as an Origin; this emulator refuses other extension origins (HTTP ${foreign})`,
    );
    process.exit(1);
  }
}

const work = mkdtempSync(join(process.env.HTT_TMP ?? tmpdir(), "htt-e2e-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

// ---------- the extension under test: built into a temporary folder, manifest adjusted for the test only ----------
const ext = join(work, "ext");
execFileSync(process.execPath, [join(REPO, "extension/scripts/build.ts"), ext], { stdio: "ignore", timeout: EXEC_MS });
const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
if (KEY_FILE !== "") manifest.key = readFileSync(KEY_FILE, "utf8").trim();
manifest.host_permissions.push(`${new URL(BAR).protocol}//${new URL(BAR).hostname}/*`);
// Scenario 17b needs a frame on an origin the test copy holds a host permission for, whatever HTT_BAR names.
if (!manifest.host_permissions.includes("http://127.0.0.1/*")) manifest.host_permissions.push("http://127.0.0.1/*");
writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest, null, 2));

// ---------- fixture site on http://localhost:<port> (no host permission: capture needs the activeTab grant) ----------
const serveFixture = (req, res) => {
  const name = new URL(req.url, "http://x").pathname.replace(/^\/+/, "") || "page.html";
  const file = join(HERE, "fixtures", name);
  if (!/^[a-z]+\.html$/.test(name) || !existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
  // Scenario 17d: this page alone is served with a sandbox policy, so its top frame has the opaque origin "null".
  if (name === "sandboxed.html") headers["content-security-policy"] = "sandbox allow-scripts";
  res.writeHead(200, headers);
  res.end(readFileSync(file));
};
const server = http.createServer(serveFixture);
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const SITE = `http://localhost:${server.address().port}`;
// The same fixtures on [::1], another origin the extension has no permission for (scenario 17's cross-origin frame).
const crossServer = http.createServer(serveFixture);
await new Promise((ok) => crossServer.listen(0, "::1", ok));
const CROSS_PORT = crossServer.address().port;

// ---------- the emulated bar ----------
const emu = (path, init) => fetch(BAR + path, { ...init, signal: AbortSignal.timeout(FETCH_MS) });
async function barFile(name) {
  const res = await emu(`/api/storage/read?path=${encodeURIComponent(DATA + "/" + name)}`);
  if (!res.ok) return null;
  const text = await res.text();
  try {
    return { text, doc: JSON.parse(text) };
  } catch {
    return { text, doc: null };
  }
}
const outbox = async () => (await barFile("outbox.json"))?.doc ?? null;
const inbox = async () => (await barFile("inbox.json")) ?? { text: "", doc: null };
const press = (key, long = false) => emu(`/_emu/press?key=${key}${long ? "&long=1" : ""}`, { method: "POST" });
const running = async () => (await (await emu("/_emu/state")).json()).running?.id ?? null;
const busyCli = (...args) =>
  execFileSync(join(REPO, "bar/node_modules/.bin/busy-cli"), ["app", ...args, "--addr", BAR_HOST], { cwd: join(REPO, "bar"), stdio: "pipe", timeout: EXEC_MS });
const appStop = () => busyCli("stop");
const appRun = () => busyCli("run", APP_ID);

// ---------- browser ----------
const profile = join(work, "profile");
mkdirSync(profile);
let ctx, b2, bcdp, extId, cdpPort;
const hosts = new Map(); // host -> count, from context request events
const swHosts = new Map(); // host -> count, from the service worker's fetch
let errors = []; // console errors of the current scenario
const popupErrorsHooked = new WeakSet();

function countHost(map, url) {
  let host;
  try {
    const u = new URL(url);
    if (u.protocol === "chrome-extension:" || u.protocol === "data:" || u.protocol === "chrome:" || u.protocol === "about:") return;
    host = u.host;
  } catch {
    return;
  }
  map.set(host, (map.get(host) ?? 0) + 1);
}

function hookWorker(w) {
  if (!w.url().startsWith("chrome-extension://")) return;
  w.on("console", (m) => {
    if (m.type() === "error") errors.push("worker: " + m.text());
  });
  // A worker that starts again is a new worker: wrap its fetch and catch its errors too.
  if (extId !== undefined) instrument(w).catch(() => {});
}

async function launch() {
  ctx = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [
      "--remote-debugging-port=0",
      "--enable-unsafe-extension-debugging",
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
    ],
  });
  ctx.on("serviceworker", hookWorker);
  ctx.on("request", (r) => countHost(hosts, r.url()));
  const [first] = ctx.serviceWorkers();
  const sw = first ?? (await ctx.waitForEvent("serviceworker", { timeout: 10_000 }));
  if (first) hookWorker(first);
  extId = new URL(sw.url()).host;
  cdpPort = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]);
  b2 = null;
  bcdp = await ctx.browser().newBrowserCDPSession();
  await instrument();
}

async function worker() {
  for (let i = 0; i < 50; i++) {
    const w = ctx.serviceWorkers().find((x) => x.url().startsWith(`chrome-extension://${extId}/`));
    if (w) return w;
    await sleep(100);
  }
  throw new Error("no service worker");
}

/**
 * Records the hosts the service worker fetches (the extension's fetch looks up the global at each call), and its
 * uncaught exceptions and unhandled rejections (from this moment on).
 */
async function instrument(w) {
  w ??= await worker();
  await w.evaluate(() => {
    if (self.__httWrapped) return;
    self.__httWrapped = true;
    self.__httHosts = [];
    self.__httErrors = [];
    self.addEventListener("error", (e) => self.__httErrors.push("uncaught: " + (e.message ?? String(e))));
    self.addEventListener("unhandledrejection", (e) => self.__httErrors.push("unhandled rejection: " + String(e.reason?.message ?? e.reason)));
    const original = self.fetch.bind(self);
    self.fetch = (url, init) => {
      try {
        self.__httHosts.push(new URL(String(url)).host);
      } catch {}
      return original(url, init);
    };
  });
}
async function drainWorkerHosts() {
  const w = await worker();
  await instrument(w); // a worker that started again since the last call
  const { list, errs } = await w.evaluate(() => {
    const l = { list: self.__httHosts ?? [], errs: self.__httErrors ?? [] };
    self.__httHosts = [];
    self.__httErrors = [];
    return l;
  });
  for (const h of list) swHosts.set(h, (swHosts.get(h) ?? 0) + 1);
  for (const e of errs) errors.push("worker: " + e);
}

const sw = async (fn, arg) => (await worker()).evaluate(fn, arg);
const state = async () => (await sw(() => chrome.storage.local.get("companionState"))).companionState ?? null;
const badge = () =>
  sw(async () => ({ text: await chrome.action.getBadgeText({}), color: await chrome.action.getBadgeBackgroundColor({}) }));

async function waitFor(fn, timeout = 5000, every = 50) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return { value: v, ms: Date.now() - start };
    if (Date.now() - start > timeout) return null;
    await sleep(every);
  }
}

const popupUrl = () => `chrome-extension://${extId}/popup.html`;
const popups = () =>
  b2 === null ? [] : b2.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed() && p.url().startsWith(popupUrl()));

async function popupTargets() {
  return (await bcdp.send("Target.getTargets")).targetInfos.filter((t) => t.type === "page" && t.url.startsWith(popupUrl()));
}
async function closePopups() {
  for (const t of await popupTargets()) await bcdp.send("Target.closeTarget", { targetId: t.targetId }).catch(() => {});
  await waitFor(async () => (await popupTargets()).length === 0, 2000);
}

/**
 * A second Playwright connection over CDP sees the popup (the launching one does not list it), but only popups that
 * exist when it connects, so it reconnects for each popup.
 */
async function attachPopup() {
  if (b2 !== null) await b2.close().catch(() => {});
  b2 = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
  for (const c of b2.contexts()) c.on("request", (r) => countHost(hosts, r.url()));
  return popups()[0] ?? null;
}

async function tabTargets() {
  return (await bcdp.send("Target.getTargets", { filter: [{ type: "tab" }] })).targetInfos;
}

/** Invokes the toolbar action on the page's tab (Extensions.triggerAction): the real popup, with the activeTab grant. */
async function openPopup(page) {
  await closePopups();
  await page.bringToFront();
  const url = page.url();
  const target = (await tabTargets()).find((t) => t.url === url);
  if (!target) throw new Error("no tab target for " + url);
  await bcdp.send("Extensions.triggerAction", { id: extId, targetId: target.targetId });
  const appeared = await waitFor(async () => (await popupTargets()).length > 0, 5000);
  const pop = appeared ? await attachPopup() : null;
  if (!pop) throw new Error("popup did not open");
  if (!popupErrorsHooked.has(pop)) {
    popupErrorsHooked.add(pop);
    pop.on("console", (m) => {
      if (m.type() === "error") errors.push("popup: " + m.text());
    });
    pop.on("pageerror", (e) => errors.push("popup: " + e.message));
  }
  await pop.waitForSelector("main > section:not([hidden])", { timeout: 5000 });
  return pop;
}
const visible = async (pop) => pop.evaluate(() => document.querySelector("main > section:not([hidden])")?.id ?? null);
const mainText = (pop) => pop.locator("main").innerText();

async function shot(pop, name) {
  if (SHOTS === null) return;
  mkdirSync(SHOTS, { recursive: true });
  await pop.emulateMedia({ colorScheme: "light" });
  await sleep(100);
  await pop.screenshot({ path: join(SHOTS, `popup-${name}.png`), fullPage: true });
  await pop.emulateMedia({ colorScheme: "dark" });
  await sleep(100);
  await pop.screenshot({ path: join(SHOTS, `popup-${name}-dark.png`), fullPage: true });
  await pop.emulateMedia({ colorScheme: "light" });
}

async function newPage(path) {
  const page = await ctx.newPage();
  await page.goto(SITE + path);
  return page;
}
async function select(page, id) {
  await page.bringToFront();
  if (id === null) await page.evaluate(() => getSelection().removeAllRanges());
  else await page.locator("#" + id).selectText();
}

/** Opens the popup on the page and presses Hold this page; returns the popup. */
async function capture(page) {
  const pop = await openPopup(page);
  await pop.click("#capture");
  return pop;
}
/**
 * A capture while a thought is held. The popup offers Hold this page only when nothing is held, so this is the
 * shortcut's path: the action invocation gives the activeTab grant, and the popup sends the same request the
 * command handler sends ({ type: "capture" }); the keyboard shortcut itself cannot be pressed from Playwright.
 */
async function captureAsCommand(page) {
  const pop = await openPopup(page);
  await pop.evaluate(() => chrome.runtime.sendMessage({ type: "capture" }));
  return pop;
}
const heldOnBar = (id, timeout = 5000) => waitFor(async () => (await outbox())?.heldId === id && id !== undefined, timeout);

/** Clears anything held, through the popup, and waits for the bar to hold nothing. */
async function reset(page) {
  const s = await state();
  if (s !== null && (s.thought !== null || s.pending !== null)) {
    const pop = await openPopup(page);
    if ((await visible(pop)) === "choice") await pop.click("#keep");
    await pop.waitForSelector("#held:not([hidden])");
    await pop.click("#forget");
    await pop.waitForSelector("#ready:not([hidden])");
    await closePopups();
  }
  await waitFor(async () => (await outbox())?.heldId === null, 8000);
}

// ---------- scenarios ----------
const results = [];
const facts = {};
async function scenario(name, fn) {
  errors = [];
  let ok = false;
  let detail = "";
  try {
    const r = await fn();
    ok = r.ok;
    detail = r.detail ?? "";
  } catch (e) {
    ok = false;
    detail = "threw: " + (e?.message ?? String(e)).split("\n")[0];
  }
  await sleep(200);
  await drainWorkerHosts().catch((e) => errors.push("worker: not reachable (" + (e?.message ?? e) + ")"));
  if (errors.length > 0) {
    ok = false;
    detail += (detail ? "; " : "") + "console errors: " + errors.join(" | ");
  }
  const line = `${name}: ${ok ? "PASS" : "FAIL"}${detail ? " - " + detail : ""}`;
  console.log(line);
  results.push({ name, ok, detail });
}
const fail = (detail) => ({ ok: false, detail });

let base; // the fixture tab most scenarios open the popup on

await launch();

await scenario("1 fresh profile", async () => {
  await sleep(1000); // let the worker start and log anything it has to say
  const commands = await sw(() => chrome.commands.getAll());
  const ours = commands.find((c) => c.name === "hold-that-thought");
  facts.commands = commands;
  base = await newPage("/page.html?s=1");
  const pop = await openPopup(base);
  const view = await visible(pop);
  const text = await mainText(pop);
  await shot(pop, "ready");
  await closePopups();
  const detail = `commands.getAll: ${JSON.stringify(commands.map((c) => ({ name: c.name, shortcut: c.shortcut })))}; popup: ${view}`;
  return { ok: view === "ready" && /Ready/i.test(text) && typeof ours?.shortcut === "string" && ours.shortcut !== "", detail };
});

await scenario("2 bar connection", async () => {
  const pop = await openPopup(base);
  await pop.click("summary");
  await pop.fill("#address", BAR);
  await pop.click("#save");
  const saved = await waitFor(async () => (await pop.textContent("#bar-message")) === "Saved.", 5000);
  await pop.click("#test");
  const tested = await waitFor(async () => {
    const t = await pop.textContent("#bar-message");
    return t !== "Testing the saved address..." && t !== "Saved." ? t : null;
  }, 5000);
  await shot(pop, "connection");
  await closePopups();
  const s = await state();
  const msg = tested?.value ?? "(no answer)";
  return { ok: saved !== null && msg === "Connected to Hold That Thought on the bar." && s.bar.address === BAR, detail: `saved ${s.bar.address}; test says "${msg}"` };
});

let held; // the page of the thought held in scenario 3
await scenario("3 capture a selection", async () => {
  held = await newPage("/page.html?s=3");
  await select(held, "en");
  const t0 = Date.now();
  const pop = await capture(held);
  await pop.waitForSelector("#held:not([hidden])", { timeout: 5000 });
  const s = await state();
  const id = s.thought?.thoughtId;
  const onBar = await heldOnBar(id, 3000);
  const ms = Date.now() - t0;
  const cueShown = await pop.textContent("#cue");
  await waitFor(async () => (await pop.textContent("#link")) === "On your BUSY Bar", 3000);
  await shot(pop, "held");
  await closePopups();
  const ib = await inbox();
  const leaks = ib.text.includes("localhost") || ib.text.includes(held.url()) || ib.text.includes("page.html");
  facts.captureToBarMs = onBar ? ms : null;
  return {
    ok: cueShown === SENTENCE && onBar !== null && ib.doc?.thought?.cue === SENTENCE && !leaks,
    detail: `capture to bar holding it: ${onBar ? ms + " ms" : "not within 3 s"}; inbox cue "${ib.doc?.thought?.cue}"; address in inbox: ${leaks}`,
  };
});

await scenario("4 Start on the bar brings the tab back", async () => {
  const s = await state();
  const { tabId, windowId } = s.thought;
  const other = await sw(async () => {
    const t = await chrome.tabs.create({ url: "about:blank", active: true });
    const w = await chrome.windows.create({ url: "about:blank", focused: true });
    return { tab: t.id, win: w.id };
  });
  await sleep(500);
  const before = (await tabTargets()).length;
  const pre = await sw(async (a) => ({ active: (await chrome.tabs.get(a.tabId)).active, focused: (await chrome.windows.get(a.windowId)).focused }), { tabId, windowId });
  await press("start");
  const t0 = Date.now();
  const back = await waitFor(
    () => sw(async (a) => (await chrome.tabs.get(a.tabId)).active && (await chrome.windows.get(a.windowId)).focused, { tabId, windowId }),
    10000,
    25,
  );
  const ms = Date.now() - t0;
  const cleared = await waitFor(async () => (await outbox())?.heldId === null && (await state()).thought === null, 8000);
  const after = (await tabTargets()).length;
  const b = await badge();
  const pop = await openPopup(held);
  const view = await visible(pop);
  await closePopups();
  await sw(async (o) => {
    await chrome.tabs.remove(o.tab);
    await chrome.windows.remove(o.win);
  }, other);
  facts.startToTabMs = back ? ms : null;
  return {
    ok: back !== null && cleared !== null && after === before && view === "ready" && b.text === "" && !pre.active,
    detail: `Start to tab active and window focused: ${back ? ms + " ms" : "not within 10 s"} (before: tab active ${pre.active}, window focused ${pre.focused}); tabs ${before} -> ${after}; outbox heldId null: ${cleared !== null}; popup ${view}; badge "${b.text}"`,
  };
});

await scenario("5 capture with nothing selected", async () => {
  const p = await newPage("/page.html?s=5");
  await select(p, null);
  let pop = await capture(p);
  await pop.waitForSelector("#held:not([hidden])");
  const s1 = await state();
  const cue1 = s1.thought.cue;
  await heldOnBar(s1.thought.thoughtId);
  await reset(p);
  const q = await newPage("/notitle.html?s=5");
  pop = await openPopup(q); // the grant lets the worker read the tab title
  const tabTitle = await sw(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.title);
  await pop.click("#capture");
  await pop.waitForSelector("#held:not([hidden])");
  const s2 = await state();
  const onBar = await heldOnBar(s2.thought.thoughtId);
  const ib = await inbox();
  const leaks = ib.text.includes("localhost") || ib.text.includes("notitle");
  await closePopups();
  await reset(q);
  await q.close();
  await p.close();
  facts.noTitleTabTitle = tabTitle;
  return {
    ok: cue1 === "West renewals plan" && s2.thought.cue === "Saved page" && ib.doc?.thought?.cue === "Saved page" && onBar !== null && !leaks,
    detail: `title cue "${cue1}"; no-title page: Chrome tab title "${tabTitle}", popup cue "${s2.thought.cue}", bar cue "${ib.doc?.thought?.cue}", address in inbox: ${leaks}`,
  };
});

await scenario("6a closed source tab", async () => {
  const p = await newPage("/page.html?s=6a");
  await select(p, "en");
  const pop = await capture(p);
  await pop.waitForSelector("#held:not([hidden])");
  const s = await state();
  await heldOnBar(s.thought.thoughtId);
  await closePopups();
  await p.close();
  const others = ctx.pages().map((x) => [x, x.url()]);
  const opened = ctx.waitForEvent("page", { timeout: 6000 }).catch(() => null);
  await press("start");
  const np = await opened;
  if (np) await np.waitForLoadState().catch(() => {});
  const navigated = others.filter(([x, u]) => !x.isClosed() && x.url() !== u).length;
  const done = await waitFor(async () => (await outbox())?.heldId === null, 8000);
  const url = np?.url() ?? null;
  if (np) await np.close();
  return {
    ok: url === SITE + "/page.html?s=6a" && navigated === 0 && done !== null,
    detail: `new tab: ${url}; other tabs navigated: ${navigated}`,
  };
});

await scenario("6b navigated source tab", async () => {
  const p = await newPage("/page.html?s=6b");
  await select(p, "en");
  const pop = await capture(p);
  await pop.waitForSelector("#held:not([hidden])");
  const s = await state();
  await heldOnBar(s.thought.thoughtId);
  await closePopups();
  await p.goto(SITE + "/other.html?s=6b");
  const readable = await sw(async (id) => (await chrome.tabs.get(id)).url ?? "(undefined)", s.thought.tabId);
  const opened = ctx.waitForEvent("page", { timeout: 4000 }).catch(() => null);
  await press("start");
  const np = await opened;
  if (np) await np.waitForLoadState().catch(() => {});
  const done = await waitFor(async () => (await outbox())?.heldId === null, 8000);
  const sourceUrl = p.url();
  const sourceActive = await sw(async (id) => (await chrome.tabs.get(id)).active, s.thought.tabId);
  const newUrl = np?.url() ?? null;
  const result = np ? `a new tab opened at ${newUrl}` : "no new tab (the source tab was focused)";
  facts.navigated = { readable, result, sourceUrl, sourceActive };
  if (np) await np.close();
  await p.close();
  return {
    ok: done !== null && newUrl === SITE + "/page.html?s=6b" && sourceUrl === SITE + "/other.html?s=6b" && sourceActive === false,
    detail: `${result}; tab.url read by the worker after the navigation: ${readable}; source tab still at ${sourceUrl}, active: ${sourceActive}`,
  };
});

await scenario("7 Start twice within a second", async () => {
  const p = await newPage("/page.html?s=7");
  await select(p, "en");
  const pop = await capture(p);
  await pop.waitForSelector("#held:not([hidden])");
  const s = await state();
  await heldOnBar(s.thought.thoughtId);
  await closePopups();
  await p.close(); // with the tab gone, every restore opens a tab, so tab actions can be counted
  const newPages = [];
  const onPage = (x) => newPages.push(x);
  ctx.on("page", onPage);
  await press("start");
  await sleep(400);
  await press("start");
  await waitFor(async () => (await outbox())?.heldId === null, 8000);
  await sleep(3000);
  ctx.off("page", onPage);
  const urls = newPages.map((x) => x.url());
  for (const x of newPages) await x.close().catch(() => {});
  return { ok: newPages.length === 1, detail: `tabs opened: ${newPages.length} (${urls.join(", ")})` };
});

let thought8;
await scenario("8 bar app closed, then started", async () => {
  appStop();
  const stopped = await waitFor(async () => (await running()) === null, 5000);
  const p = await newPage("/page.html?s=8");
  await select(p, "en");
  const pop = await capture(p);
  await pop.waitForSelector("#held:not([hidden])");
  const s = await state();
  thought8 = s.thought.thoughtId;
  const said = await waitFor(async () => {
    const t = await pop.textContent("#link");
    return t === "Open Hold That Thought on the bar" ? t : null;
  }, 15000);
  const b = await badge();
  const grey = JSON.stringify(b.color) === JSON.stringify([138, 156, 144, 255]);
  await shot(pop, "waiting");
  await closePopups();
  appRun();
  const t0 = Date.now();
  const onBar = await heldOnBar(thought8, 15000);
  const ms = Date.now() - t0;
  await p.close();
  return {
    ok: stopped !== null && said !== null && b.text === "1" && grey && onBar !== null,
    detail: `popup: "${said?.value ?? (await state()).link.status}"; badge "${b.text}" ${JSON.stringify(b.color)}; app start to bar holding the cue: ${onBar ? ms + " ms" : "not within 15 s"}`,
  };
});

await scenario("9 second capture: Keep and Replace", async () => {
  const p = await newPage("/page.html?s=9");
  await select(p, "alt");
  let pop = await captureAsCommand(p);
  await pop.waitForSelector("#choice:not([hidden])");
  await shot(pop, "choice");
  await pop.click("#keep");
  await pop.waitForSelector("#held:not([hidden])");
  const kept = (await state()).thought;
  const keptCue = await pop.textContent("#cue");
  await closePopups();
  await select(p, "alt");
  pop = await captureAsCommand(p);
  await pop.waitForSelector("#choice:not([hidden])");
  await pop.click("#replace");
  await pop.waitForSelector("#held:not([hidden])");
  const now = (await state()).thought;
  await closePopups();
  const onBar = await heldOnBar(now.thoughtId, 5000);
  const ib = await inbox();
  await p.close();
  return {
    ok: kept.thoughtId === thought8 && keptCue === SENTENCE && now.cue === "Call Dana about the Q3 forecast." && onBar !== null && ib.doc?.thought?.cue === now.cue,
    detail: `after Keep: "${keptCue}"; after Replace: popup "${now.cue}", bar heldId matches: ${onBar !== null}, bar cue "${ib.doc?.thought?.cue}"`,
  };
});

await scenario("10 Forget, and a long press on the bar", async () => {
  let pop = await openPopup(base);
  await pop.click("#forget");
  await pop.waitForSelector("#ready:not([hidden])");
  await closePopups();
  const cleared = await waitFor(async () => (await outbox())?.heldId === null && (await inbox()).doc?.thought === null, 5000);
  const p = await newPage("/page.html?s=10");
  await select(p, "en");
  pop = await capture(p);
  await pop.waitForSelector("#held:not([hidden])");
  const id = (await state()).thought.thoughtId;
  await heldOnBar(id);
  await press("ok", true);
  const gone = await waitFor(async () => (await state()).thought === null, 8000);
  const view = await waitFor(async () => (await visible(pop)) === "ready", 3000);
  await closePopups();
  await p.close();
  return {
    ok: cleared !== null && gone !== null && view !== null,
    detail: `Forget cleared the bar: ${cleared ? cleared.ms + " ms" : "no"}; long press cleared the popup's thought: ${gone ? gone.ms + " ms" : "no"}`,
  };
});

let thought11;
await scenario("11 capture on chrome://version", async () => {
  const p = await newPage("/page.html?s=11");
  await select(p, "en");
  let pop = await capture(p);
  await pop.waitForSelector("#held:not([hidden])");
  thought11 = (await state()).thought;
  await heldOnBar(thought11.thoughtId);
  await closePopups();
  const before = (await inbox()).text;
  const c = await ctx.newPage();
  await c.goto("chrome://version");
  pop = await captureAsCommand(c);
  const notice = await waitFor(async () => (await pop.textContent("#notices")) || null, 3000);
  const after = await state();
  await closePopups();
  await c.close();
  const same = after.thought?.thoughtId === thought11.thoughtId && after.pending === null && (await inbox()).text === before;
  return { ok: notice?.value === "Only web pages can be held." && same, detail: `notice "${notice?.value}"; held thought untouched: ${same}` };
});

await scenario("12 browser restart with a thought held", async () => {
  await drainWorkerHosts();
  await b2?.close().catch(() => {});
  await ctx.close();
  await launch();
  base = await newPage("/page.html?s=12");
  const s = await state();
  const opened = ctx.waitForEvent("page", { timeout: 8000 }).catch(() => null);
  await press("start");
  const np = await opened;
  if (np) await np.waitForLoadState().catch(() => {});
  const reopened = await waitFor(async () => {
    const o = await outbox();
    const i = (await inbox()).doc;
    return o?.heldId === null && i?.result?.outcome === "reopened" ? i.result : null;
  }, 8000);
  return {
    ok: s.thought?.thoughtId === thought11.thoughtId && np?.url() === thought11.url && reopened !== null,
    detail: `held after restart: ${s.thought?.thoughtId === thought11.thoughtId}; opened ${np?.url() ?? "nothing"}; bar result ${JSON.stringify(reopened?.value ?? null)}`,
  };
});

await scenario("13 Enter in the address field", async () => {
  const OTHER = (() => {
    const u = new URL(BAR);
    u.port = u.port === "8649" ? "8648" : "8649";
    return u.origin;
  })();
  const order = [];
  const hookOrder = (pop) =>
    pop.evaluate(() => {
      window.__order = [];
      document.addEventListener("change", (e) => window.__order.push("change:" + e.target.id), true);
      document.addEventListener("submit", () => window.__order.push("submit"), true);
    });
  // a) type a password, edit the address (same bar), Enter in the address field
  let pop = await openPopup(base);
  await pop.click("summary");
  await hookOrder(pop);
  await pop.fill("#password", "e2e-pw");
  await pop.fill("#address", BAR_HOST);
  await pop.press("#address", "Enter");
  await waitFor(async () => (await pop.textContent("#bar-message")) === "Saved.", 3000);
  order.push(await pop.evaluate(() => window.__order.join(",")));
  const a = (await state()).bar;
  await closePopups();
  // b) without touching the password, change the address to another origin and press Enter
  pop = await openPopup(base);
  await pop.click("summary");
  await hookOrder(pop);
  await pop.fill("#address", OTHER);
  await pop.press("#address", "Enter");
  await waitFor(async () => (await pop.textContent("#bar-message")) === "Saved.", 3000);
  order.push(await pop.evaluate(() => window.__order.join(",")));
  const b = (await state()).bar;
  // restore the working connection
  await pop.fill("#address", BAR);
  await pop.fill("#password", "");
  await pop.click("#save");
  await waitFor(async () => (await state()).bar.address === BAR && (await state()).bar.password === "", 3000);
  await closePopups();
  const r = (await state()).bar;
  facts.enter = { order, a, b };
  const ev = order[1].split(",");
  const changeFirst = ev.includes("change:address") && ev.includes("submit") && ev.indexOf("change:address") < ev.indexOf("submit");
  return {
    ok: a.address === BAR && a.password === "e2e-pw" && b.address === OTHER && b.password === "" && changeFirst && r.address === BAR && r.password === "",
    detail: `a) events ${order[0]}, saved ${JSON.stringify(a)}; b) events ${order[1]}, saved ${JSON.stringify(b)}`,
  };
});

await scenario("14 Cyrillic and Chinese selections", async () => {
  const got = {};
  for (const id of ["ru", "zh"]) {
    const p = await newPage(`/page.html?s=14${id}`);
    await select(p, id);
    const pop = await capture(p);
    await pop.waitForSelector("#held:not([hidden])");
    const t = (await state()).thought;
    await heldOnBar(t.thoughtId);
    got[id] = { popup: t.cue, bar: (await inbox()).doc?.thought?.cue, text: (await p.locator("#" + id).innerText()).trim(), title: await p.title() };
    await closePopups();
    await reset(p);
    await p.close();
  }
  facts.scripts = got;
  return {
    ok: got.ru.popup === got.ru.text && got.ru.bar === RU_ON_BAR && got.zh.popup === got.zh.text && got.zh.bar === got.zh.title,
    detail: `ru: popup "${got.ru.popup}" bar "${got.ru.bar}"; zh: popup "${got.zh.popup}" bar "${got.zh.bar}" (page title "${got.zh.title}")`,
  };
});

await scenario("15 hosts contacted", async () => {
  await drainWorkerHosts();
  const allowed = new Set([new URL(SITE).host, BAR_HOST]);
  const seen = [...new Set([...hosts.keys(), ...swHosts.keys()])];
  const extra = seen.filter((h) => !allowed.has(h));
  return {
    ok: extra.length === 0,
    detail: `request events: ${JSON.stringify(Object.fromEntries(hosts))}; worker fetches: ${JSON.stringify(Object.fromEntries(swHosts))}`,
  };
});

await scenario("16 another fragment is another place", async () => {
  // a) captured on #a, the same tab moved to #b: Start opens #a in a new tab and leaves the source tab alone
  const p = await newPage("/page.html?s=16#a");
  await select(p, "en");
  let pop = await capture(p);
  await pop.waitForSelector("#held:not([hidden])");
  const s = await state();
  if (!(await heldOnBar(s.thought.thoughtId))) return { ok: false, detail: "a) the bar did not take the cue in time, so the rest of this scenario was not run" };
  await closePopups();
  await p.evaluate(() => {
    location.hash = "b";
  });
  const opened = ctx.waitForEvent("page", { timeout: 6000 }).catch(() => null);
  await press("start");
  const np = await opened;
  if (np) await np.waitForLoadState().catch(() => {});
  const reopened = await waitFor(async () => {
    const i = (await inbox()).doc;
    return (await outbox())?.heldId === null && i?.result?.thoughtId === s.thought.thoughtId && i.result.outcome === "reopened";
  }, 8000);
  const newUrl = np?.url() ?? null;
  const sourceUrl = p.url();
  const sourceActive = await sw(async (id) => (await chrome.tabs.get(id)).active, s.thought.tabId);
  if (np) await np.close();
  // b) captured on #a and left there: Start focuses that tab and creates none
  const q = await newPage("/page.html?s=16b#a");
  await select(q, "en");
  pop = await capture(q);
  await pop.waitForSelector("#held:not([hidden])");
  const t = await state();
  if (!(await heldOnBar(t.thought.thoughtId))) return { ok: false, detail: "b) the bar did not take the cue in time, so the rest of this scenario was not run" };
  await closePopups();
  const away = await newPage("/other.html?s=16b");
  const before = (await tabTargets()).length;
  const awayActive = await sw(async (id) => (await chrome.tabs.get(id)).active, t.thought.tabId);
  const created = [];
  const onPage = (x) => created.push(x);
  ctx.on("page", onPage);
  await press("start");
  const back = await waitFor(() => sw(async (id) => (await chrome.tabs.get(id)).active, t.thought.tabId), 10000, 25);
  const done = await waitFor(async () => (await outbox())?.heldId === null, 8000);
  await sleep(500);
  ctx.off("page", onPage);
  const after = (await tabTargets()).length;
  for (const x of created) await x.close().catch(() => {});
  await away.close();
  await q.close();
  await p.close();
  return {
    ok:
      newUrl === SITE + "/page.html?s=16#a" && sourceUrl === SITE + "/page.html?s=16#b" && sourceActive === false && reopened !== null &&
      awayActive === false && back !== null && done !== null && created.length === 0 && after === before,
    detail: `a) new tab at ${newUrl}; source tab at ${sourceUrl}, active: ${sourceActive}; bar result reopened: ${reopened !== null}; b) source tab active after Start: ${back ? back.ms + " ms" : "no"}; tabs created: ${created.length}; tabs ${before} -> ${after}`,
  };
});

await scenario("17 selections in frames: a same-origin (or srcdoc) frame's is the cue, a cross-origin frame's never is, a sandboxed page's own is", async () => {
  const FRAMED = "Ask Priya for the signed Q3 contract.";
  // What the all-frames call itself returns on a tab, with the grant the popup gave.
  const allFrames = (tabId) =>
    sw(async (tabId) => {
      try {
        const r = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => location.origin + " | " + String(getSelection()) });
        return { threw: false, frames: r.map((x) => ({ frameId: x.frameId, result: x.result })) };
      } catch (e) {
        return { threw: true, error: String(e?.message ?? e) };
      }
    }, tabId);
  const SITE_PORT = new URL(SITE).port;
  const redact = (v) =>
    JSON.stringify(v).replace(/localhost:\d+/g, "localhost:<port>").replaceAll(`[::1]:${CROSS_PORT}`, "[::1]:<port>").replaceAll(`127.0.0.1:${SITE_PORT}`, "127.0.0.1:<port>");
  // a) the selection is in the same-origin frame; the page also embeds a frame on [::1] (no grant, no permission)
  const p = await newPage(`/frame.html?s=17&cross=${CROSS_PORT}`);
  const inner = p.frameLocator("#same").locator("#framed");
  await inner.waitFor();
  await p.frameLocator("#cross").locator("#framed").waitFor();
  await p.bringToFront();
  await inner.selectText();
  const pop = await capture(p);
  await pop.waitForSelector("#held:not([hidden])");
  const th = (await state()).thought;
  const cueShown = await pop.textContent("#cue");
  const onBar = await heldOnBar(th.thoughtId);
  const ib = await inbox();
  const probe = await allFrames(th.tabId);
  facts.allFrames = probe;
  await closePopups();
  await reset(p);
  await p.close();
  // b) the selection is in a frame on 127.0.0.1, an origin the test copy holds a host permission for, so Chrome
  // injects the probe there too; the top frame has none. The cue must be the page title, not the frame's text.
  const q = await newPage(`/frame.html?s=17b&cross=${SITE_PORT}&host=127.0.0.1`);
  const crossInner = q.frameLocator("#cross").locator("#framed");
  await crossInner.waitFor();
  await q.frameLocator("#same").locator("#framed").waitFor();
  await q.bringToFront();
  await crossInner.selectText();
  const pop2 = await capture(q);
  await pop2.waitForSelector("#held:not([hidden])");
  const th2 = (await state()).thought;
  const cueShown2 = await pop2.textContent("#cue");
  const onBar2 = await heldOnBar(th2.thoughtId);
  const ib2 = await inbox();
  const probe2 = await allFrames(th2.tabId);
  facts.allFramesPermitted = probe2;
  const reached = !probe2.threw && probe2.frames.some((f) => String(f.result).startsWith("http://127.0.0.1:") && String(f.result).endsWith(FRAMED));
  await closePopups();
  await reset(q);
  await q.close();
  // c) the selection is in a srcdoc frame (location.origin "null", effective origin the page's); none on top.
  const INLINE = "Send Marco the revised venue budget.";
  const r = await newPage("/srcdoc.html?s=17c");
  const inline = r.frameLocator("#inline").locator("#framed");
  await inline.waitFor();
  await r.bringToFront();
  await inline.selectText();
  const pop3 = await capture(r);
  await pop3.waitForSelector("#held:not([hidden])");
  const th3 = (await state()).thought;
  const cueShown3 = await pop3.textContent("#cue");
  const onBar3 = await heldOnBar(th3.thoughtId);
  const ib3 = await inbox();
  const probe3 = await sw(async (tabId) => {
    try {
      const x = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: () => ({ location: location.origin, self: self.origin, text: String(getSelection()) }),
      });
      return { threw: false, frames: x.map((f) => ({ frameId: f.frameId, result: f.result })) };
    } catch (e) {
      return { threw: true, error: String(e?.message ?? e) };
    }
  }, th3.tabId);
  facts.allFramesSrcdoc = probe3;
  await closePopups();
  await reset(r);
  await r.close();
  // d) a page served with "Content-Security-Policy: sandbox allow-scripts": the top frame's origin is "null", and its
  // own selection must still be the cue.
  const SANDBOXED = "Call Dana about the delayed shipment.";
  const d = await newPage("/sandboxed.html?s=17d");
  await d.waitForSelector("#target");
  await d.bringToFront();
  await d.locator("#target").selectText();
  const pop4 = await capture(d);
  await pop4.waitForSelector("#held:not([hidden])");
  const th4 = (await state()).thought;
  const cueShown4 = await pop4.textContent("#cue");
  const onBar4 = await heldOnBar(th4.thoughtId);
  const ib4 = await inbox();
  const probe4 = await sw(async (tabId) => {
    try {
      const x = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: () => ({ location: location.origin, self: self.origin, text: String(getSelection()) }),
      });
      return { threw: false, frames: x.map((f) => ({ frameId: f.frameId, result: f.result })) };
    } catch (e) {
      return { threw: true, error: String(e?.message ?? e) };
    }
  }, th4.tabId);
  facts.allFramesSandboxed = probe4;
  await closePopups();
  await reset(d);
  await d.close();
  const top4 = probe4.threw === false ? probe4.frames.find((f) => f.frameId === 0) : undefined;
  const opaqueTop = top4?.result?.self === "null";
  return {
    ok:
      cueShown === FRAMED && th.cue === FRAMED && onBar !== null && ib.doc?.thought?.cue === FRAMED &&
      reached && cueShown2 === "Framed notes" && th2.cue === "Framed notes" && onBar2 !== null && ib2.doc?.thought?.cue === "Framed notes" &&
      cueShown3 === INLINE && th3.cue === INLINE && onBar3 !== null && ib3.doc?.thought?.cue === INLINE &&
      cueShown4 === SANDBOXED && th4.cue === SANDBOXED && onBar4 !== null && ib4.doc?.thought?.cue === SANDBOXED &&
      probe4.threw === false && opaqueTop,
    detail:
      `a) popup cue "${cueShown}"; bar cue "${ib.doc?.thought?.cue}"; all-frames call (same-origin and [::1] frames): ${redact(probe)}; ` +
      `b) selection in the 127.0.0.1 frame: probe reached it: ${reached}; popup cue "${cueShown2}"; bar cue "${ib2.doc?.thought?.cue}"; all-frames call: ${redact(probe2)}; ` +
      `c) selection in a srcdoc frame: popup cue "${cueShown3}"; bar cue "${ib3.doc?.thought?.cue}"; all-frames call (origins): ${redact(probe3)}; ` +
      `d) selection on a page served with a sandbox policy: popup cue "${cueShown4}"; bar cue "${ib4.doc?.thought?.cue}"; all-frames call (origins): ${redact(probe4)}`,
  };
});

if (process.env.HTT_FACTS) writeFileSync(process.env.HTT_FACTS, JSON.stringify(facts, null, 2));
console.log(`browser ${ctx.browser()?.version()}; capture via Extensions.triggerAction on the tab, then a click on Hold this page`);
await b2?.close().catch(() => {});
await ctx.close().catch(() => {});
server.close();
crossServer.close();
if ((await running().catch(() => null)) === null) {
  try {
    appRun();
  } catch {}
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
