import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeCue, pageSelectionProbe, SAVED_PAGE, usableTitle } from "../src/background/capture.ts";
import { captureAndSync, makeWorld, openPage } from "./fakes.ts";

test("capture with a selection uses the selection as the cue", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "  the   budget\nline  ";
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.ok, true);
  const t = r.state.thought!;
  assert.equal(t.cue, "the budget line");
  assert.equal(t.barCue, "the budget line");
  assert.equal(t.url, "https://example.com/doc#part");
  assert.equal(t.title, "Quarterly plan");
  assert.equal(r.state.inboxDirty, true);
});

test("capture without a selection uses the title; markup in a title stays literal", async () => {
  const w = makeWorld();
  openPage(w, "https://example.com/", "<b>Plan</b> &amp; <script>x</script>");
  w.browser.selection = "";
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.state.thought!.cue, "<b>Plan</b> &amp; <script>x</script>");
  assert.equal(r.state.thought!.barCue, "<b>Plan</b> &amp; <script>x</script>");
});

test("no selection and no title: the cue is Saved page, never the host", async () => {
  const w = makeWorld();
  openPage(w, "https://docs.example.org/a", "   ");
  w.browser.selection = null;
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.state.thought!.cue, SAVED_PAGE);
  assert.equal(r.state.thought!.barCue, "Saved page");
});

test("a title that is the page address counts as no title (Chrome's title for an untitled page)", async () => {
  const url = "https://docs.example.org/a/b/";
  for (const title of [url, "docs.example.org/a/b/", "docs.example.org/a/b", "https://docs.example.org/a/b", undefined]) {
    const w = makeWorld();
    w.browser.addTab(w.browser.addWindow(), url, title);
    w.browser.selection = "";
    const r = await w.bg.handle({ type: "capture" });
    assert.equal(r.state.thought!.barCue, "Saved page", String(title));
    assert.equal(r.state.thought!.cue, "Saved page");
    assert.equal(r.state.thought!.url, url, "the address stays in the local record");
  }
  assert.equal(usableTitle("docs.example.org", "https://docs.example.org/"), "", "the host alone is the bare address");
  assert.equal(usableTitle("Docs home", "https://docs.example.org/"), "Docs home");
});

test("the address-as-title rule is structural: long, decoded, Unicode-host, port and www forms are no title", () => {
  const long = "https://docs.example.org/" + "a".repeat(380);
  assert.equal(long.length > 400, true);
  const cases: [string, string][] = [
    [long, long],
    [long.replace("https://", ""), long],
    ["https://docs.example.org/a b/café", "https://docs.example.org/a%20b/caf%C3%A9"],
    ["docs.example.org/a b/café", "https://docs.example.org/a%20b/caf%C3%A9"],
    ["https://bücher.de/regal", "https://xn--bcher-kva.de/regal"],
    ["bücher.de/regal", "https://xn--bcher-kva.de/regal"],
    ["BÜCHER.de", "https://xn--bcher-kva.de/"],
    ["localhost:8080/admin", "http://localhost:8080/admin"],
    ["192.168.1.20:3000", "http://192.168.1.20:3000/"],
    ["www.example.com/x", "https://example.com/x"],
    ["example.com/x", "https://www.example.com/x"],
    ["Example.COM?q=1", "https://example.com/?q=1"],
    ["example.com#top", "https://example.com/#top"],
    ["ftp://elsewhere.example/", "https://example.com/"],
    ["  docs.example.org/a  ", "https://docs.example.org/a"],
  ];
  for (const [title, url] of cases) assert.equal(usableTitle(title, url), "", title);

  const kept: [string, string][] = [
    ["Q3 plan", "https://docs.example.org/q3"],
    ["Inbox (3) - Mail", "https://mail.example.com/"],
    ["File.txt", "https://files.example.com/File.txt"],
    ["example.org/a", "https://example.com/a"],
    ["Bücher kaufen", "https://xn--bcher-kva.de/"],
    ["3:15 meeting notes", "https://notes.example.com/"],
  ];
  for (const [title, url] of kept) assert.equal(usableTitle(title, url), title, title);
});

test("a 400-character address as the title, an encoded address and an IDN page are held as Saved page", async () => {
  const long = "https://docs.example.org/" + "x".repeat(380);
  const pages: [string, string][] = [
    [long, long],
    ["https://docs.example.org/a b", "https://docs.example.org/a%20b"],
    ["bücher.de/regal", "https://xn--bcher-kva.de/regal"],
  ];
  for (const [title, url] of pages) {
    const w = makeWorld();
    w.browser.addTab(w.browser.addWindow(), url, title);
    w.browser.selection = "";
    const r = await w.bg.handle({ type: "capture" });
    assert.equal(r.state.thought!.barCue, "Saved page", title);
    assert.equal(r.state.thought!.cue, "Saved page", title);
  }
});

test("Unicode keeps the original in cue and folded ASCII in barCue", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "Café “naïve” — résumé…";
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.state.thought!.cue, "Café “naïve” — résumé…");
  assert.equal(r.state.thought!.barCue, 'Cafe "naive" - resume...');
});

test("a cue that folds to nothing falls back to the title for the bar", async () => {
  const w = makeWorld();
  openPage(w, "https://example.com/x");
  w.browser.selection = "\u200b\u200b";
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.state.thought!.cue, "\u200b\u200b");
  assert.equal(r.state.thought!.barCue, "Quarterly plan");
});

test("text the bar cannot show: Cyrillic is transliterated; other scripts fall back to the title, then Saved page", async () => {
  const cases: [string | null, string, string, string][] = [
    // selection, title, popup cue, bar cue
    ["\u041f\u0440\u0438\u0432\u0435\u0442 \u043c\u0438\u0440", "Quarterly plan", "\u041f\u0440\u0438\u0432\u0435\u0442 \u043c\u0438\u0440", "Privet mir"],
    ["\u4e2d\u6587\u4e2d\u6587 ok", "Quarterly plan", "\u4e2d\u6587\u4e2d\u6587 ok", "Quarterly plan"],
    [null, "\u4e2d\u6587\u306e\u30da\u30fc\u30b8", "\u4e2d\u6587\u306e\u30da\u30fc\u30b8", "Saved page"],
    ["\u4e2d\u6587", "\u4e2d\u6587\u306e\u30da\u30fc\u30b8", "\u4e2d\u6587", "Saved page"],
  ];
  for (const [selection, title, cue, barCue] of cases) {
    const w = makeWorld();
    openPage(w, "https://example.com/x", title);
    w.browser.selection = selection;
    const r = await w.bg.handle({ type: "capture" });
    assert.equal(r.state.thought!.cue, cue, "the popup keeps the original");
    assert.equal(r.state.thought!.barCue, barCue);
  }
});

test("a page that blocks the selection probe is held by its title", async () => {
  const w = makeWorld();
  openPage(w, "https://example.com/locked", "Locked page");
  w.browser.failOn.add("scripting");
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.ok, true);
  assert.equal(r.state.thought!.cue, "Locked page");
  assert.equal(r.state.thought!.barCue, "Locked page");
  assert.equal(r.state.notice, null);
});

test("a 1,000-character selection is capped at 240 code points", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "😀".repeat(1000);
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(Array.from(r.state.thought!.cue).length, 240);
  assert.ok(r.state.thought!.barCue.length <= 240);
  assert.equal(normalizeCue("a".repeat(1000)).length, 240);
});

async function heldWorld() {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "first";
  await captureAndSync(w);
  return w;
}

for (const [name, setup] of [
  ["incognito", (w: Awaited<ReturnType<typeof heldWorld>>) => {
    const win = w.browser.addWindow(true);
    w.browser.addTab(win, "https://example.com/private", "Private");
  }],
  ["chrome:// URL", (w: Awaited<ReturnType<typeof heldWorld>>) => {
    const win = w.browser.addWindow();
    w.browser.addTab(win, "chrome://settings", "Settings");
  }],
  ["missing URL", (w: Awaited<ReturnType<typeof heldWorld>>) => {
    const win = w.browser.addWindow();
    w.browser.addTab(win, undefined, "Untitled");
  }],
] as const) {
  test(`refusal (${name}) leaves the held thought unchanged and sets a notice`, async () => {
    const w = await heldWorld();
    const before = w.storage.state();
    setup(w);
    const r = await w.bg.handle({ type: "capture" });
    assert.equal(r.ok, false);
    const after = w.storage.state();
    assert.deepEqual(after.thought, before.thought);
    assert.equal(after.pending, null);
    assert.equal(after.inboxSeq, before.inboxSeq);
    assert.ok(after.notice !== null && after.notice.length > 0);
  });
}

// --- The in-page probe, against a minimal fake DOM ---

interface FakeEl {
  tagName: string;
  type?: string;
  value?: string;
  selectionStart?: number | null;
  selectionEnd?: number | null;
  parentElement: FakeEl | null;
  nodeType: 1;
}

function withDom(active: FakeEl | null, selection: { text: string; anchor: FakeEl | null } | null, fn: () => void) {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  g.document = { activeElement: active };
  g.window = {
    getSelection: () =>
      selection === null
        ? { rangeCount: 0, anchorNode: null, focusNode: null, toString: () => "" }
        : { rangeCount: 1, anchorNode: selection.anchor, focusNode: selection.anchor, toString: () => selection.text },
  };
  try {
    fn();
  } finally {
    g.document = prevDoc;
    g.window = prevWin;
  }
}

const body: FakeEl = { tagName: "BODY", parentElement: null, nodeType: 1 };

test("probe: window selection", () => {
  withDom(body, { text: "hello", anchor: body }, () => assert.equal(pageSelectionProbe(), "hello"));
});

test("probe: selected range of a focused textarea", () => {
  const ta: FakeEl = { tagName: "TEXTAREA", value: "abcdef", selectionStart: 1, selectionEnd: 4, parentElement: body, nodeType: 1 };
  withDom(ta, null, () => assert.equal(pageSelectionProbe(), "bcd"));
});

test("probe: nothing from a focused password field", () => {
  const pw: FakeEl = { tagName: "INPUT", type: "password", value: "hunter2", selectionStart: 0, selectionEnd: 7, parentElement: body, nodeType: 1 };
  withDom(pw, { text: "hunter2", anchor: pw }, () => assert.equal(pageSelectionProbe(), ""));
});

test("probe: nothing when the selection is inside a password field", () => {
  const pw: FakeEl = { tagName: "INPUT", type: "Password", parentElement: body, nodeType: 1 };
  withDom(body, { text: "secret", anchor: pw }, () => assert.equal(pageSelectionProbe(), ""));
});

test("password field: the password never becomes a cue and the held thought is unchanged", async () => {
  const w = await heldWorld();
  const before = w.storage.state();
  openPage(w, "https://example.com/login", "Sign in");
  w.browser.selection = ""; // what the probe answers for a password field (tested above)
  const r = await w.bg.handle({ type: "capture" });
  assert.deepEqual(r.state.thought, before.thought);
  assert.equal(r.state.pending!.cue, "Sign in");
});
