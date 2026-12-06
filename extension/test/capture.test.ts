import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeCue, pageSelectionProbe, pickFrameSelection, readSelectionInFrames, SAVED_PAGE, usableTitle, type ProbeAnswer } from "../src/background/capture.ts";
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

test("the address-as-title rule: each row is a title, a tab URL and whether the title is the address", () => {
  const long = "https://docs.example.org/" + "a".repeat(380);
  assert.equal(long.length >= 400, true);
  const rows: [title: string, url: string, isAddress: boolean][] = [
    // The address, as Chrome formats it for a page without a title.
    ["https://example.com/a", "https://example.com/a", true],
    ["example.com/a", "http://example.com/a", true],
    ["example.com/", "http://example.com/", true],
    ["example.com", "http://example.com/", true],
    ["https://example.com/", "https://example.com/", true],
    ["https://example.com", "https://example.com/", true],
    ["example.com/a b.txt", "http://example.com/a%20b.txt", true],
    ["https://example.com/a b.txt", "https://example.com/a%20b.txt", true],
    [long, long, true],
    [long.replace("https://", ""), long, true],
    ["https://bücher.de/regal", "https://xn--bcher-kva.de/regal", true],
    ["bücher.de/regal", "http://xn--bcher-kva.de/regal", true],
    ["localhost:3000", "http://localhost:3000/x", true],
    ["localhost:3000/x", "http://localhost:3000/x", true],
    ["[::1]:8080/x", "http://[::1]:8080/x", true],
    ["www.example.com/x", "http://example.com/x", true],
    ["example.com/x", "http://www.example.com/x", true],
    ["example.com./x", "http://example.com/x", true],
    ["example.com/x", "http://example.com./x", true],
    ["example.com?q=1", "http://example.com/?q=1", true],
    ["example.com#top", "http://example.com/#top", true],
    ["  docs.example.org/a  ", "http://docs.example.org/a", true],
    ["192.168.1.20:3000", "http://192.168.1.20:3000/", true],
    ["example.com:443/x", "http://example.com:443/x", true],
    ["https://example.com:80/x", "https://example.com:80/x", true],
    // A title that is a URL with no whitespace is an address whatever its host.
    ["https://other.example/secret?token=abc", "https://example.com/", true],
    ["ftp://elsewhere.example/", "https://example.com/", true],
    // Titles, on a matching host.
    ["Amazon.com: Kettle : Kitchen", "https://www.amazon.com/kettle", false],
    ["Booking.com | Official site", "https://www.booking.com/", false],
    ["X.com", "https://x.com/", false],
    ["Grafana", "http://grafana:3000/", false],
    ["Wiki - Home", "http://wiki/", false],
    ["Jira: Board", "http://jira:8080/", false],
    ["admin@example.com - Inbox", "https://example.com/", false],
    ["TCP://IP explained", "https://ip/", false],
    ["example.com - Sign in", "https://example.com/", false],
    ["Q3 plan", "https://docs.example.org/q3", false],
    ["File.txt", "https://files.example.com/File.txt", false],
    ["3:15 meeting notes", "https://notes.example.com/", false],
    ["grafana", "http://grafana:3000/", false],
    // Titles on another host or written as a name.
    ["example.org/a", "https://example.com/a", false],
    ["Example.COM?q=1", "https://example.com/?q=1", false],
    ["BÜCHER.de", "https://xn--bcher-kva.de/", false],
    ["Bücher kaufen", "https://xn--bcher-kva.de/", false],
    ["Inbox (3) - Mail", "https://mail.example.com/", false],
  ];
  for (const [title, url, isAddress] of rows) {
    assert.equal(usableTitle(title, url), isAddress ? "" : normalizeCue(title), `${title} on ${url}`);
  }
  assert.equal(usableTitle("wiki", "http://wiki/"), "", "known loss: a lower-case word equal to a portless host");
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

function withDom(
  active: FakeEl | null,
  selection: { text: string; anchor: FakeEl | null } | null,
  fn: () => void,
  origins: { location: string; self: string } = { location: "https://example.com", self: "https://example.com" },
) {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  const prevLoc = g.location;
  const prevSelf = Object.getOwnPropertyDescriptor(g, "self");
  g.location = { origin: origins.location };
  Object.defineProperty(g, "self", { value: { origin: origins.self }, configurable: true, writable: true });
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
    g.location = prevLoc;
    if (prevSelf === undefined) delete g.self;
    else Object.defineProperty(g, "self", prevSelf);
  }
}

const body: FakeEl = { tagName: "BODY", parentElement: null, nodeType: 1 };

test("probe: window selection", () => {
  withDom(body, { text: "hello", anchor: body }, () => assert.deepEqual(pageSelectionProbe(), { origin: "https://example.com", text: "hello" }));
});

test("probe: selected range of a focused textarea", () => {
  const ta: FakeEl = { tagName: "TEXTAREA", value: "abcdef", selectionStart: 1, selectionEnd: 4, parentElement: body, nodeType: 1 };
  withDom(ta, null, () => assert.deepEqual(pageSelectionProbe(), { origin: "https://example.com", text: "bcd" }));
});

test("probe: nothing from a focused password field", () => {
  const pw: FakeEl = { tagName: "INPUT", type: "password", value: "hunter2", selectionStart: 0, selectionEnd: 7, parentElement: body, nodeType: 1 };
  withDom(pw, { text: "hunter2", anchor: pw }, () => assert.equal(pageSelectionProbe().text, ""));
});

test("probe: nothing when the selection is inside a password field", () => {
  const pw: FakeEl = { tagName: "INPUT", type: "Password", parentElement: body, nodeType: 1 };
  withDom(body, { text: "secret", anchor: pw }, () => assert.equal(pageSelectionProbe().text, ""));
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

const O = "https://example.com";
const at = (frameId: number, text: string, origin = O) => ({ frameId, result: { origin, text } });

test("frames: the top frame's selection comes first, else the first frame that has one", () => {
  assert.equal(pickFrameSelection([at(0, "top"), at(7, "inner")]), "top");
  assert.equal(pickFrameSelection([at(7, "inner"), at(0, "top")]), "top");
  assert.equal(pickFrameSelection([at(0, ""), at(7, "  "), at(9, "framed")]), "framed");
  assert.equal(pickFrameSelection([at(0, ""), at(7, "")]), "");
  assert.equal(pickFrameSelection([{ frameId: 0 }, { frameId: 7, result: 3 }]), null);
  assert.equal(pickFrameSelection([]), null);
});

test("G2 item 1: frames: only frames on the top frame's origin supply the cue", () => {
  // Same origin: accepted.
  assert.equal(pickFrameSelection([at(0, ""), at(4, "same origin")]), "same origin");
  // Another origin (one the extension holds a host permission for) with a selection, none on top: ignored.
  assert.equal(pickFrameSelection([at(0, ""), at(4, "the bar's page", "http://127.0.0.1:8641")]), "");
  assert.equal(pickFrameSelection([at(4, "elsewhere", "http://127.0.0.1:8641"), at(0, ""), at(5, "here")]), "here");
  // No readable origin: ignored, in a frame and on top.
  assert.equal(pickFrameSelection([at(0, ""), { frameId: 4, result: { text: "no origin" } }, at(5, "opaque", "null")]), "");
  // An opaque top frame's own selection counts (item J1 below); the opaque frame beside it does not.
  assert.equal(pickFrameSelection([at(0, "top", "null"), at(4, "framed", "null")]), "top");
  // An answer without an origin (a bare string) is not trusted either.
  assert.equal(pickFrameSelection([at(0, ""), { frameId: 4, result: "bare" }]), "");
  // Missing top-frame result: nothing to compare with, so no frame counts.
  assert.equal(pickFrameSelection([at(4, "framed"), at(5, "other", "http://127.0.0.1:8641")]), null);
});

test("G2 item 1: a cross-origin frame's selection does not become the cue; the title does", async () => {
  const w = await heldWorld();
  openPage(w, "https://example.com/framed", "Framed notes");
  w.deps.readSelection = () =>
    readSelectionInFrames(async () => [at(0, ""), at(3, "Text on the bar's page.", "http://127.0.0.1:8641")]);
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.state.pending!.cue, "Framed notes");
});

test("frames: the probe runs in every frame; a selection inside a same-origin frame becomes the cue", async () => {
  const calls: boolean[] = [];
  const text = await readSelectionInFrames(async (allFrames) => {
    calls.push(allFrames);
    return allFrames ? [at(0, ""), at(4, "Inside the frame.")] : [at(0, "")];
  });
  assert.deepEqual(calls, [true]);
  assert.equal(text, "Inside the frame.");
});

test("frames: when the all-frames call throws, the top frame is read; when that throws too, the caller falls back to the title", async () => {
  const calls: boolean[] = [];
  const text = await readSelectionInFrames(async (allFrames) => {
    calls.push(allFrames);
    if (allFrames) throw new Error("Cannot access a frame");
    return [at(0, "top only")];
  });
  assert.deepEqual(calls, [true, false]);
  assert.equal(text, "top only");
  await assert.rejects(readSelectionInFrames(async () => {
    throw new Error("Cannot access contents of the page");
  }));
});

test("H item 1: an about:blank or srcdoc frame answers its inherited origin, so its selection counts", () => {
  let inner: ProbeAnswer | null = null;
  withDom(body, { text: "Inside the srcdoc frame.", anchor: body }, () => (inner = pageSelectionProbe()), { location: "null", self: O });
  assert.deepEqual(inner, { origin: O, text: "Inside the srcdoc frame." });
  assert.equal(pickFrameSelection([at(0, ""), { frameId: 6, result: inner }]), "Inside the srcdoc frame.");
});

test("H item 1: a sandboxed frame (effective origin null) is still rejected", () => {
  let inner: ProbeAnswer | null = null;
  withDom(body, { text: "Sandboxed text.", anchor: body }, () => (inner = pageSelectionProbe()), { location: O, self: "null" });
  assert.deepEqual(inner, { origin: "null", text: "Sandboxed text." });
  assert.equal(pickFrameSelection([at(0, ""), { frameId: 6, result: inner }]), "");
});

test("J item 1: a page served with a sandbox policy (top frame origin null): its own selection is the cue", () => {
  let top: ProbeAnswer | null = null;
  withDom(body, { text: "Selected on a sandboxed page.", anchor: body }, () => (top = pageSelectionProbe()), { location: "null", self: "null" });
  assert.deepEqual(top, { origin: "null", text: "Selected on a sandboxed page." });
  assert.equal(pickFrameSelection([{ frameId: 0, result: top }]), "Selected on a sandboxed page.");
  assert.equal(pickFrameSelection([at(4, "framed", "null"), at(0, "top", "null")]), "top");
});

test("J item 1: with an opaque top frame, no child frame counts", () => {
  // No selection on top; a child with the same opaque origin and a selection: rejected.
  assert.equal(pickFrameSelection([at(0, "", "null"), at(4, "opaque child", "null")]), "");
  // No selection on top; a child on a real origin with a selection: rejected.
  assert.equal(pickFrameSelection([at(0, "", "null"), at(4, "real child")]), "");
  assert.equal(pickFrameSelection([at(0, "", "null"), at(4, "the bar's page", "http://127.0.0.1:8641")]), "");
});
