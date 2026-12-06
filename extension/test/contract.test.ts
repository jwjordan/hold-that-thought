/**
 * Contract test: the real extension background against the real bar core (bar/src/core), joined only by the two
 * files on the fake bar. See contract.harness.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { BADGE_AMBER, BADGE_GREY, badgeOf } from "../src/background/badge.ts";
import { prepareCue } from "../../bar/shared/fold.ts";
import { Contract, type Secrets, type WriteLog } from "./contract.harness.ts";
import { OUTBOX_PATH } from "./fakes.ts";

const URL_A = "https://docs.example.com/plan/q3?draft=1#budget";
const TITLE_A = "Quarterly plan Zanzibar";
const URL_B = "https://mail.example.org/inbox/thread-77";
const TITLE_B = "Re: Offsite Quokka";

/** Everything written to the bar in every conversation, for conversation 14. */
const allWrites: { writes: WriteLog[]; secrets: Secrets[] }[] = [];
function world(opts: { appRunning?: boolean } = {}): Contract {
  const c = new Contract(opts);
  allWrites.push({ writes: c.writes, secrets: c.secrets });
  return c;
}

/** Capture on a fresh page and let both sides settle until the bar holds it. */
async function captureHeld(c: Contract, url = URL_A, title = TITLE_A, selection: string | null = "call Dana back") {
  const tabId = c.openPage(url, title, selection);
  const r = await c.capture();
  assert.equal(r.ok, true);
  const id = c.ext().thought!.thoughtId;
  await c.advance(3000);
  assert.equal(c.device.state!.held?.id, id, "the bar adopted the capture");
  return { id, tabId };
}

test("contract 1: capture, adopt, Start on the bar focuses the tab, bar reopened then ready, extension idle", async () => {
  const c = world();
  const { id, tabId } = await captureHeld(c);
  const v = c.device.view();
  assert.equal(v.mode, "held");
  assert.equal(v.heldLinked, true);
  assert.equal(v.cue, "call Dana back");
  assert.equal(c.device.leds, 1, "one LED blink for the capture");
  assert.equal(c.ext().link.status, "ok");

  const winId = c.browser.tabs.get(tabId)!.windowId;
  c.device.press("start");
  assert.equal(c.device.view().mode, "resuming");
  await c.advance(1000);
  assert.deepEqual(c.browser.activateCalls, [tabId]);
  assert.deepEqual(c.browser.focusCalls, [winId]);
  assert.equal(c.browser.created.length, 0);
  await c.advance(1000);
  assert.equal(c.device.view().mode, "reopened");
  assert.equal(c.device.view().cue, "call Dana back");
  assert.equal(c.device.view().statsCount, 1);
  await c.advance(4000);
  assert.equal(c.device.view().mode, "ready");
  assert.equal(c.ext().thought, null);
  assert.equal(c.ext().lastResult?.thoughtId, id);
  assert.equal(c.ext().lastResult?.outcome, "reopened");
  assert.equal(c.ext().inboxDirty, false);
  assert.equal(c.extIdle(), true, "the extension stopped polling");
  assert.equal(c.device.leds, 1);
  assert.equal(c.tabActions(), 1);
});

test("contract 2: capture while the bar app is closed: kept, app-closed; the app boots later and adopts it", async () => {
  const c = world({ appRunning: false });
  c.openPage(URL_A, TITLE_A, "draft the reply");
  await c.capture();
  await c.advance(5000);
  assert.ok(c.ext().thought !== null);
  assert.equal(c.ext().link.status, "app-closed");
  const id = c.ext().thought!.thoughtId;

  c.device.boot();
  assert.equal(c.device.view().mode, "held");
  assert.equal(c.device.state!.held?.id, id);
  assert.equal(c.device.leds, 1);
  await c.advance(3000);
  assert.equal(c.ext().link.status, "ok");
  assert.equal(c.ext().thought?.thoughtId, id);
  assert.equal(c.ext().pending, null);
  assert.equal(c.ext().inboxDirty, false);
});

test("contract 3: Start pressed twice quickly: one restore, one tab action", async () => {
  const c = world();
  await captureHeld(c);
  c.device.press("start");
  await c.advance(200);
  c.device.press("start");
  await c.advance(6000);
  assert.equal(c.tabActions(), 1);
  assert.equal(c.browser.created.length, 0);
  assert.equal(c.logs.filter((l) => l.startsWith("restore ")).length, 1);
  assert.equal(c.device.view().mode, "ready");
  assert.equal(c.device.view().statsCount, 1);
  assert.equal(c.ext().thought, null);
});

test("contract 4: computer offline at Start: bar shows retry; when it returns a second Start succeeds; one tab action", async () => {
  const c = world();
  const { tabId } = await captureHeld(c);
  c.bar.online = false;
  c.device.press("start");
  await c.advance(6500);
  assert.equal(c.device.view().mode, "retry");
  assert.equal(c.device.view().cue, "call Dana back", "the cue stays through a disconnect");
  await c.advance(3500);
  assert.equal(c.ext().link.status, "waiting");
  assert.equal(c.tabActions(), 0);

  c.bar.online = true;
  await c.advance(2000);
  assert.equal(c.device.view().mode, "retry", "no restore without a press");
  assert.equal(c.tabActions(), 0);
  c.device.press("start");
  await c.advance(3000);
  assert.equal(c.device.view().mode, "reopened");
  assert.deepEqual(c.browser.activateCalls, [tabId]);
  assert.equal(c.tabActions(), 1);
  await c.advance(4000);
  assert.equal(c.device.view().mode, "ready");
  assert.equal(c.ext().thought, null);
  assert.equal(c.extIdle(), true);
});

// The bar is reached again after a further 0 to 10 s offline: whatever the delay against the companion's 5 s offline
// poll and the bar's 3 s banner, the bar passes through reopened, counts the hold once, and no second tab opens.
for (let offlineMs = 0; offlineMs <= 10_000; offlineMs += 500) {
  test(`contract 5: lost acknowledgement: bar times out to retry, then reaches reopened on reconnect (${offlineMs} ms more offline)`, async () => {
    const c = world();
    await captureHeld(c);
    c.onTabAction = () => {
      c.bar.online = false; // the computer loses the bar while the tab comes forward
    };
    c.device.press("start");
    await c.advance(1000);
    c.onTabAction = null;
    assert.equal(c.tabActions(), 1);
    assert.equal(c.ext().thought, null);
    assert.equal(c.ext().inboxDirty, true, "the result could not be written");
    await c.advance(6000);
    assert.equal(c.device.view().mode, "retry");
    await c.advance(offlineMs);

    const seen = c.device.modes.length;
    c.bar.online = true;
    await c.advance(20_000);
    assert.ok(c.device.modes.slice(seen).includes("reopened"), "reached reopened: " + c.device.modes.slice(seen).join(","));
    assert.equal(c.device.view().statsCount, 1, "counted exactly once");
    assert.equal(c.tabActions(), 1, "no second tab");
    assert.equal(c.device.view().mode, "ready");
    assert.equal(c.ext().inboxDirty, false);
    assert.equal(c.extIdle(), true);
  });
}

test("contract 6: dismiss on the bar clears the extension; the thought never returns", async () => {
  const c = world();
  const { id } = await captureHeld(c);
  c.device.dismiss();
  assert.equal(c.device.view().mode, "ready");
  await c.advance(3000);
  assert.equal(c.ext().thought, null);
  assert.equal(c.ext().lastResult, null);
  await c.advance(60_000);
  assert.equal(c.device.view().mode, "ready");
  assert.equal(c.device.view().statsCount, 0);
  assert.notEqual(c.device.state!.held?.id, id);
  c.device.restart();
  await c.advance(5000);
  assert.equal(c.device.view().mode, "ready", "not back after an app restart either");
  assert.equal(c.ext().thought, null);
  assert.equal(c.tabActions(), 0);
  assert.equal(c.extIdle(), true);
});

test("contract 7: Forget in the extension returns the bar to ready without counting", async () => {
  const c = world();
  await captureHeld(c);
  const r = await c.request("forget");
  assert.equal(r.ok, true);
  await c.advance(3000);
  assert.equal(c.device.view().mode, "ready");
  assert.equal(c.device.view().statsCount, 0);
  assert.equal(c.device.view().cue, "");
  assert.equal(c.ext().thought, null);
  assert.equal(c.tabActions(), 0);
  assert.equal(c.extIdle(), true);
});

test("contract 8: second capture + Replace swaps the cue; a Start in flight for the old thought restores nothing", async () => {
  const c = world();
  const a = await captureHeld(c);
  const tabB = c.openPage(URL_B, TITLE_B, "book the room");
  const r = await c.capture();
  assert.equal(r.ok, true);
  assert.ok(c.ext().pending !== null);
  await c.advance(2000);
  assert.equal(c.device.state!.held?.id, a.id, "a pending capture does not reach the bar");

  c.device.press("start"); // for the old thought
  await c.request("replace");
  await c.advance(3000);
  const bId = c.ext().thought!.thoughtId;
  assert.notEqual(bId, a.id);
  assert.equal(c.tabActions(), 0, "the old request restored nothing");
  assert.equal(c.device.view().mode, "held");
  assert.equal(c.device.view().cue, "book the room");
  assert.equal(c.device.state!.held?.id, bId);

  c.device.press("start");
  await c.advance(3000);
  assert.deepEqual(c.browser.activateCalls, [tabB]);
  assert.equal(c.tabActions(), 1);
  assert.equal(c.device.view().mode, "reopened");
  assert.equal(c.device.view().cue, "book the room");
});

for (const reachable of [true, false]) {
  test(`contract 9: the bar app restarts holding a linked thought (computer ${reachable ? "reachable" : "unreachable"})`, async () => {
    const c = world();
    const { id } = await captureHeld(c);
    c.bar.online = reachable;
    c.device.quit();
    await c.advance(10_000);
    c.device.restart();
    assert.equal(c.device.view().mode, "held");
    assert.equal(c.device.view().cue, "call Dana back");
    assert.equal(c.device.view().heldLinked, true);
    assert.equal(c.device.state!.held?.id, id);
    await c.advance(10_000);
    assert.equal(c.device.view().mode, "held");
    assert.equal(c.ext().thought?.thoughtId, id);
    assert.equal(c.device.leds, 1, "not adopted a second time");
    c.bar.online = true;
    c.device.press("start");
    await c.advance(3000);
    assert.equal(c.device.view().mode, "reopened");
    assert.equal(c.tabActions(), 1);
  });
}

test("contract 10: browser restart: Start on the bar opens the saved URL in a new tab and the bar reaches reopened", async () => {
  const c = world();
  await captureHeld(c);
  c.browser.restart();
  c.restartWorker();
  await c.advance(2000);
  c.device.press("start");
  await c.advance(3000);
  assert.equal(c.browser.created.length, 1);
  assert.equal(c.browser.created[0]!.url, URL_A);
  assert.equal(c.browser.activateCalls.length, 0);
  assert.equal(c.device.view().mode, "reopened");
  assert.equal(c.ext().thought, null);
});

test("contract 11: bar wiped while the extension holds a thought: it reappears after the rewrite rule, not dismissed", async () => {
  const c = world();
  const { id } = await captureHeld(c);
  c.device.wipe();
  assert.equal(c.device.view().mode, "ready");
  await c.advance(3000);
  assert.equal(c.ext().thought?.thoughtId, id, "not treated as dismissed");
  await c.advance(6000);
  assert.equal(c.device.view().mode, "held");
  assert.equal(c.device.state!.held?.id, id);
  assert.equal(c.device.view().cue, "call Dana back");
  assert.equal(c.ext().thought?.thoughtId, id);
  await c.advance(10_000);
  assert.equal(c.ext().thought?.thoughtId, id);
  assert.equal(c.device.view().mode, "held");
});

test("contract 12: extension reinstalled while a stale outbox (heldId null) sits on the bar: the next capture is adopted", async () => {
  const c = world();
  await captureHeld(c);
  c.device.dismiss();
  await c.advance(3000);
  assert.equal(c.ext().thought, null);
  assert.equal(JSON.parse(c.bar.files.get(OUTBOX_PATH)!).heldId, null);

  await c.advance(120_000);
  c.reinstall();
  await c.advance(1000);
  c.openPage(URL_B, TITLE_B, "after reinstall");
  await c.capture();
  const id = c.ext().thought!.thoughtId;
  await c.advance(5000);
  assert.equal(c.ext().thought?.thoughtId, id, "not dismissed by the stale outbox");
  assert.equal(c.device.state!.held?.id, id);
  assert.equal(c.device.view().cue, "after reinstall");
  await c.advance(10_000);
  assert.equal(c.ext().thought?.thoughtId, id);
  assert.equal(c.device.view().mode, "held");
});

test("contract 12b: a stale outbox whose seenSeq equals the reinstalled extension's first seq does not dismiss the new capture", async () => {
  const c = world();
  await captureHeld(c);
  c.device.dismiss();
  await c.advance(3000);
  c.device.quit(); // the app is closed; its last outbox stays on the bar
  // The earlier install's last seq, as it would be after a reinstall within a second or a clock set back.
  const collide = Math.floor(c.clock.t / 1000) + 1;
  c.bar.files.set(
    OUTBOX_PATH,
    JSON.stringify({
      v: 1, seq: 9, app: "1.0.0", open: true, seenSeq: collide, heldId: null, dismissedId: null, resume: null,
    }),
  );
  c.reinstall();
  c.openPage(URL_A, TITLE_A, "fresh start");
  await c.capture();
  assert.equal(c.ext().inboxSeq, collide, "scenario shape: the first capture lands on the stale seenSeq");
  const id = c.ext().thought!.thoughtId;
  await c.advance(3000);
  c.device.boot();
  await c.advance(3000);
  assert.equal(c.ext().thought?.thoughtId, id, "the extension dropped the new capture as dismissed");
  assert.equal(c.device.state!.held?.id, id);
});

test("contract 13: a standalone hold does nothing on the computer; a capture then replaces it without counting", async () => {
  const c = world();
  const requestsBefore = c.bar.requests.length;
  c.device.press("start");
  assert.equal(c.device.view().mode, "held");
  assert.equal(c.device.view().heldLinked, false);
  await c.advance(30_000);
  c.restartWorker();
  await c.advance(30_000);
  assert.equal(c.bar.requests.length, requestsBefore, "the extension never contacted the bar");
  assert.equal(c.tabActions(), 0);
  assert.equal(c.ext() === undefined || c.ext().thought === null, true);
  assert.equal(c.extIdle(), true);

  const { id } = await captureHeld(c);
  assert.equal(c.device.view().heldLinked, true);
  assert.equal(c.device.state!.held?.id, id);
  assert.equal(c.device.view().cue, "call Dana back");
  assert.equal(c.device.view().statsCount, 0, "the standalone hold was replaced, not counted");
  await c.advance(5000);
  assert.equal(c.ext().thought?.thoughtId, id);
});

const inboxWrites = (c: Contract) => c.writes.filter((w) => w.file === "inbox").length;

test("contract 15: the app closed with Back while a thought is held: app-closed, grey badge, no writes; Start works after reopening", async () => {
  const c = world();
  const { id, tabId } = await captureHeld(c);
  await c.advance(5000);
  assert.equal(c.ext().link.status, "ok");
  assert.equal(badgeOf(c.ext()).color, BADGE_AMBER);

  c.device.back();
  assert.equal(JSON.parse(c.bar.files.get(OUTBOX_PATH)!).open, false, "the closing document was written");
  await c.advance(1000); // one round
  assert.equal(c.ext().link.status, "app-closed");
  assert.equal(badgeOf(c.ext()).color, BADGE_GREY);
  assert.equal(badgeOf(c.ext()).title, "Holding: open Hold That Thought on the bar");

  const writes = c.writes.length;
  await c.advance(5 * 60_000);
  assert.equal(c.writes.length, writes, "zero writes to the bar while the app is closed");
  assert.equal(c.ext().link.status, "app-closed");
  assert.equal(c.ext().thought?.thoughtId, id);

  c.device.boot();
  assert.equal(c.device.state!.held?.id, id);
  await c.advance(3000);
  assert.equal(c.ext().link.status, "ok");
  c.device.press("start");
  await c.advance(3000);
  assert.deepEqual(c.browser.activateCalls, [tabId]);
  assert.equal(c.device.view().mode, "reopened");
  assert.equal(c.ext().thought, null);
});

test("contract 16: the app dies right after a capture it never read: app-closed after 10 s, no rewrites, adopted on boot", async () => {
  const c = world();
  await c.advance(5000);
  c.openPage(URL_A, TITLE_A, "ship it");
  await c.capture();
  const id = c.ext().thought!.thoughtId;
  assert.equal(inboxWrites(c), 1, "the capture is written at once");
  c.device.quit(); // the driver stops without a back: the last outbox still says open
  assert.equal(JSON.parse(c.bar.files.get(OUTBOX_PATH)!).open, true);

  await c.advance(9000);
  assert.equal(c.ext().link.status, "ok", "not yet: the app may simply not have polled");
  await c.advance(2000);
  assert.equal(c.ext().link.status, "app-closed");
  assert.equal(badgeOf(c.ext()).color, BADGE_GREY);
  await c.advance(5 * 60_000);
  assert.equal(inboxWrites(c), 1, "zero inbox rewrites beyond the first write");
  assert.ok(c.logs.some((l) => l === "inbox read back: correct"), "the file was checked by reading, not rewritten");
  assert.equal(c.ext().link.status, "app-closed");

  c.device.boot();
  assert.equal(c.device.state!.held?.id, id, "the app adopts the thought on boot");
  assert.equal(c.device.leds, 1);
  await c.advance(4000);
  assert.equal(c.ext().link.status, "ok");
  assert.equal(c.ext().thought?.thoughtId, id);
  assert.equal(inboxWrites(c), 1);
});

test("contract 17: a stale outbox naming an old dismissedId never dismisses a new thought", async () => {
  const c = world();
  const a = await captureHeld(c);
  c.device.dismiss();
  await c.advance(3000);
  assert.equal(c.ext().thought, null);
  assert.equal(JSON.parse(c.bar.files.get(OUTBOX_PATH)!).dismissedId, a.id);

  c.device.quit(); // the stale outbox keeps naming the old thought
  c.openPage(URL_B, TITLE_B, "second thought");
  await c.capture();
  const b = c.ext().thought!.thoughtId;
  assert.notEqual(b, a.id);
  await c.advance(60_000);
  assert.equal(c.ext().thought?.thoughtId, b, "kept while the app is away");

  c.reinstall(); // a fresh install against the same stale outbox
  c.openPage(URL_A, TITLE_A, "third thought");
  await c.capture();
  const d = c.ext().thought!.thoughtId;
  await c.advance(60_000);
  assert.equal(c.ext().thought?.thoughtId, d);

  c.device.boot();
  await c.advance(3000);
  assert.equal(c.device.state!.held?.id, d);
  assert.equal(JSON.parse(c.bar.files.get(OUTBOX_PATH)!).dismissedId, null, "adopting another thought clears it");
  await c.advance(10_000);
  assert.equal(c.ext().thought?.thoughtId, d);
  assert.equal(c.ext().link.status, "ok");
});

test("contract 18: a quiet hour with a thought held and the app open writes nothing to the bar", async () => {
  const c = world();
  await captureHeld(c);
  await c.advance(10_000);
  const start = c.writes.length;
  await c.advance(3_600_000);
  const first = c.writes.length - start;
  await c.advance(3_600_000);
  const second = c.writes.length - start - first;
  // 0 per hour: the bar writes outbox.json only when its document changes (its minute ticks redraw, they do not
  // change the document), and the companion writes inbox.json only when its snapshot is dirty or a read-back finds
  // the file wrong. Nothing changes in a quiet hour, so neither side writes.
  assert.equal(first, 0);
  assert.equal(second, first, "constant in time");
  assert.equal(c.ext().link.status, "ok");
});

test("contract 19: an untitled page and a page titled with its address reach the bar as Saved page", async () => {
  const c = world();
  const untitled = "https://wiki.example.net/notes/untitled-77";
  c.openPage(untitled, "wiki.example.net/notes/untitled-77", null, false); // Chrome's title for a page without one
  await c.capture();
  await c.advance(3000);
  assert.equal(c.device.view().cue, "Saved page");
  await c.request("forget");
  await c.advance(3000);

  const titled = "https://intranet.example.io/reports/2026/";
  c.openPage(titled, titled, "", false);
  await c.capture();
  await c.advance(3000);
  assert.equal(c.device.view().cue, "Saved page");
  assert.equal(c.ext().thought!.url, titled, "the address stays in the companion");
  await c.request("forget");
  await c.advance(3000);

  // Longer than the cue cap, and shown without its scheme: contract 14 checks these titles never reach the bar.
  const long = "https://wiki.example.net/notes/" + "chapter-".repeat(50);
  c.openPage(long, long.replace("https://", ""), null, false);
  await c.capture();
  await c.advance(3000);
  assert.equal(c.device.view().cue, "Saved page");
  await c.request("forget");
  await c.advance(3000);

  // An international domain: Chrome shows it in Unicode, the tab's URL holds it in punycode.
  c.openPage("https://xn--bcher-kva.example/regal/neu", "bücher.example/regal/neu", null, false);
  await c.capture();
  await c.advance(3000);
  assert.equal(c.device.view().cue, "Saved page");
});

test("contract 21: Start on the bar with a second capture pending: the held thought is counted once and the pending capture becomes the held thought on the bar", async () => {
  const c = world();
  await captureHeld(c);
  c.openPage(URL_B, TITLE_B, "the pending one");
  await c.capture();
  const b = c.ext().pending!.thoughtId;
  assert.equal(c.device.view().statsCount, 0);
  c.device.press("start");
  await c.advance(3000);
  assert.equal(c.tabActions(), 1);
  assert.equal(c.ext().thought?.thoughtId, b);
  assert.equal(c.ext().pending, null);
  assert.equal(c.device.state!.held?.id, b);
  assert.equal(c.device.view().mode, "held");
  assert.equal(c.device.view().cue, "the pending one");
  assert.equal(c.device.view().statsCount, 1, "the reopened thought is counted");
  assert.ok(c.device.state!.stats.awayMs > 0, "its away time is added");
  await c.advance(10000);
  assert.equal(c.device.view().statsCount, 1, "counted exactly once");
  assert.equal(c.tabActions(), 1);
});

test("contract 14 (setup): a capture whose cue is the page title", async () => {
  const c = world();
  await captureHeld(c, URL_B, TITLE_B, null);
  assert.equal(c.device.view().cue, TITLE_B);
  c.device.press("start");
  await c.advance(3000);
  assert.equal(c.device.view().mode, "reopened");
});

test("contract 14: no byte written to the bar contains the page URL; the title appears only when it is the cue", () => {
  let checked = 0;
  for (const { writes, secrets } of allWrites) {
    for (const w of writes) {
      checked++;
      for (const s of secrets) {
        assert.ok(!w.text.includes(s.url), "URL in " + w.file + ": " + w.text);
        const u = new URL(s.url);
        assert.ok(!w.text.includes(u.hostname + u.pathname), "URL path in " + w.file);
        assert.ok(!w.text.includes(u.hostname), "host in " + w.file);
        if (!s.titleIsCue) {
          assert.ok(!w.text.includes(s.title), "title in " + w.file + ": " + w.text);
          const folded = prepareCue(s.title); // the form the title would take on the bar
          assert.ok(folded === "" || !w.text.includes(folded), "folded title in " + w.file + ": " + w.text);
        }
      }
    }
  }
  assert.ok(checked > 50, "the conversations wrote to the bar (" + checked + " writes)");
  const titleWrites = allWrites.flatMap((x) => x.writes).filter((w) => w.text.includes(TITLE_B));
  assert.ok(titleWrites.length > 0 && titleWrites.every((w) => w.file === "inbox"), "the title cue went only to the inbox");
});
