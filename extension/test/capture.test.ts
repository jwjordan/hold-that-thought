import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeCue, pageSelectionProbe } from "../src/background/capture.ts";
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

test("no selection and no title: the host is the cue", async () => {
  const w = makeWorld();
  openPage(w, "https://docs.example.org/a", "   ");
  w.browser.selection = null;
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.state.thought!.cue, "docs.example.org");
});

test("Unicode keeps the original in cue and folded ASCII in barCue", async () => {
  const w = makeWorld();
  openPage(w);
  w.browser.selection = "Café “naïve” — résumé…";
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.state.thought!.cue, "Café “naïve” — résumé…");
  assert.equal(r.state.thought!.barCue, 'Cafe "naive" - resume...');
});

test("a cue that folds to nothing falls back to the host for the bar", async () => {
  const w = makeWorld();
  openPage(w, "https://example.com/x");
  w.browser.selection = "​​";
  const r = await w.bg.handle({ type: "capture" });
  assert.equal(r.state.thought!.cue, "​​");
  assert.equal(r.state.thought!.barCue, "example.com");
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
  ["script failure", (w: Awaited<ReturnType<typeof heldWorld>>) => {
    openPage(w, "https://example.com/other");
    w.browser.failOn.add("scripting");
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
