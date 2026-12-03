import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  addressHost,
  ageText,
  describe,
  linkText,
  passwordAfterAddressChange,
  passwordToSave,
  planAddress,
} from "../src/popup/view.ts";
import { defaultState, type CompanionState, type LinkStatus, type ThoughtRecord } from "../src/shared/types.ts";

const T = 1_750_000_000_000;
const MIN = 60_000;

const rec = (over: Partial<ThoughtRecord> = {}): ThoughtRecord => ({
  schemaVersion: 1,
  thoughtId: "t1",
  capturedAt: T,
  title: "Quarterly plan - Docs",
  cue: "finish the risks section",
  barCue: "finish the risks section",
  url: "https://docs.example.com:8443/d/1#h",
  tabId: 1,
  windowId: 1,
  browserSessionId: "s1",
  ...over,
});

const state = (over: Partial<CompanionState> = {}): CompanionState => ({ ...defaultState(T), ...over });

test("nothing held: Ready with the shortcut Chrome reports", () => {
  assert.deepEqual(describe(state(), "⌥⇧H", T), { kind: "ready", shortcut: "⌥⇧H", notices: [] });
});

test("nothing held and no shortcut assigned: shortcut is null (Set a shortcut link)", () => {
  assert.equal((describe(state(), "", T) as { shortcut: unknown }).shortcut, null);
  assert.equal((describe(state(), undefined, T) as { shortcut: unknown }).shortcut, null);
});

test("thought held: cue, title, host, age and link line", () => {
  const v = describe(state({ thought: rec(), link: { status: "ok", lastOkAt: T } }), "x", T + 7 * MIN);
  assert.deepEqual(v, {
    kind: "held",
    cue: "finish the risks section",
    title: "Quarterly plan - Docs",
    host: "docs.example.com",
    age: "7 min ago",
    link: "On your BUSY Bar",
    notices: [],
  });
});

test("every link status", () => {
  const expected: Record<LinkStatus, string | null> = {
    ok: "On your BUSY Bar",
    "app-closed": "Open Hold That Thought on the bar",
    waiting: "Waiting for the bar. Your thought is saved here.",
    denied: "The bar refused the password. Check Bar connection.",
    unknown: null,
  };
  for (const status of Object.keys(expected) as LinkStatus[]) {
    assert.equal(linkText(status), expected[status]);
    const v = describe(state({ thought: rec(), link: { status, lastOkAt: null } }), "", T);
    assert.equal(v.kind === "held" ? v.link : "wrong kind", expected[status], status);
  }
});

test("second capture waiting: both cues", () => {
  const v = describe(
    state({ thought: rec(), pending: rec({ thoughtId: "t2", cue: "call Sam back" }), notice: "Already holding" }),
    "",
    T,
  );
  assert.deepEqual(v, {
    kind: "choice",
    firstCue: "finish the risks section",
    secondCue: "call Sam back",
    notices: ["Already holding"],
  });
});

test("notice line shows in any state; a response error comes first and duplicates collapse", () => {
  assert.deepEqual(describe(state({ notice: "Only web pages can be held." }), "", T).notices, [
    "Only web pages can be held.",
  ]);
  assert.deepEqual(describe(state({ thought: rec(), notice: "n" }), "", T, "Could not reopen the tab.").notices, [
    "Could not reopen the tab.",
    "n",
  ]);
  assert.deepEqual(describe(state({ notice: "same" }), "", T, "same").notices, ["same"]);
});

test("a bad saved URL gives an empty host instead of throwing", () => {
  const v = describe(state({ thought: rec({ url: "not a url" }) }), "", T);
  assert.equal(v.kind === "held" ? v.host : "?", "");
});

test("how long ago", () => {
  assert.equal(ageText(T, T), "just now");
  assert.equal(ageText(T, T + 59_999), "just now");
  assert.equal(ageText(T + 5000, T), "just now"); // clock skew
  assert.equal(ageText(T, T + MIN), "1 min ago");
  assert.equal(ageText(T, T + 59 * MIN + 59_000), "59 min ago");
  assert.equal(ageText(T, T + 60 * MIN), "1 h ago");
  assert.equal(ageText(T, T + 65 * MIN), "1 h 5 min ago");
  assert.equal(ageText(T, T + 23 * 60 * MIN + 59 * MIN), "23 h 59 min ago");
  assert.equal(ageText(T, T + 24 * 60 * MIN), "yesterday");
  assert.equal(ageText(T, T + 47 * 60 * MIN), "yesterday");
  assert.equal(ageText(T, T + 3 * 24 * 60 * MIN), "3 days ago");
});

test("address planning: default needs no permission", () => {
  assert.deepEqual(planAddress("http://10.0.4.20"), { ok: true, address: "http://10.0.4.20", origin: null });
  assert.deepEqual(planAddress(" 10.0.4.20/ "), { ok: true, address: "http://10.0.4.20", origin: null });
});

test("address planning: bare IP, host with port, https", () => {
  assert.deepEqual(planAddress("192.168.1.20"), {
    ok: true,
    address: "http://192.168.1.20",
    origin: "http://192.168.1.20/*",
  });
  assert.deepEqual(planAddress("busybar.local:8080"), {
    ok: true,
    address: "http://busybar.local:8080",
    origin: "http://busybar.local/*",
  });
  assert.deepEqual(planAddress("https://Bar.Example.com/"), {
    ok: true,
    address: "https://bar.example.com",
    origin: "https://bar.example.com/*",
  });
});

test("address planning: rejected input", () => {
  for (const raw of ["", "   ", "ftp://10.0.4.20", "http://user:pw@10.0.4.20", "http://10.0.4.20/?q=1", "http://"]) {
    assert.equal(planAddress(raw).ok, false, raw);
  }
});

test("address host: what decides whether an address edit empties the password field", () => {
  assert.equal(addressHost("192.168.1.20"), "192.168.1.20");
  assert.equal(addressHost(" http://192.168.1.20:8080/ "), "192.168.1.20", "a port or a slash is the same host");
  assert.equal(addressHost("https://Bar.Example.com"), "bar.example.com");
  assert.notEqual(addressHost("192.168.1.21"), addressHost("192.168.1.20"));
  assert.equal(addressHost("ftp://x"), "");
  assert.equal(addressHost(""), "");
});

test("the popup says the password is sent unencrypted", () => {
  const html = readFileSync(new URL("../src/popup/popup.html", import.meta.url), "utf8");
  assert.ok(html.includes("The password is sent unencrypted on your local network."));
});

const saved = { address: "http://192.168.1.20", password: "secret" };
const field = (value: string, autoCleared = false, touched = false) => ({ value, autoCleared, touched });
const typed = (value: string) => field(value, false, true);

test("password field: another origin empties an untouched field; a field the user typed in stays", () => {
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.21", field("secret")), field("", true));
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.21", typed("typed")), typed("typed"));
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.21", typed("")), typed(""), "the user emptied it");
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.21", field("")), field("", true));
  assert.deepEqual(passwordAfterAddressChange(saved, "http://192.168.1.20:8080/", field("secret")), field("", true), "another port");
  assert.deepEqual(passwordAfterAddressChange(saved, "https://192.168.1.20", field("secret")), field("", true), "another scheme");
  assert.deepEqual(passwordAfterAddressChange(saved, "http://192.168.1.20/", field("secret")), field("secret"), "same origin");
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.21", typed("secret")), typed("secret"), "typed, equal to the saved one");
});

test("password field: back on the saved origin, a field the popup emptied gets the saved password again", () => {
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.20", field("", true)), field("secret"));
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.20", field("")), field(""), "not emptied by the popup");
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.20", typed("")), typed(""), "the user emptied it");
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.20", { value: "", autoCleared: true, touched: true }), {
    value: "",
    autoCleared: true,
    touched: true,
  }, "the user typed since the popup emptied it");
  assert.deepEqual(passwordAfterAddressChange(saved, "192.168.1.20", typed("typed")), typed("typed"));
});

test("Save keeps the saved password for the saved origin unless the user emptied the field", () => {
  assert.equal(passwordToSave(saved, "192.168.1.20", field("", true)), "secret", "the popup emptied it");
  assert.equal(passwordToSave(saved, "192.168.1.20", typed("")), "", "the user emptied it");
  assert.equal(passwordToSave(saved, "192.168.1.20", { value: "", autoCleared: true, touched: true }), "", "typed since");
  assert.equal(passwordToSave(saved, "192.168.1.21", field("", true)), "", "another host");
  assert.equal(passwordToSave(saved, "192.168.1.20:8080", field("", true)), "", "another port");
  assert.equal(passwordToSave(saved, "192.168.1.20", typed("new")), "new");
});

/** Runs the form as popup.ts does: address edits, typing (sets touched), then Save. */
function form(start: { value: string }) {
  let f: ReturnType<typeof field> = field(start.value);
  let address = saved.address;
  return {
    address(a: string) {
      address = a;
      f = passwordAfterAddressChange(saved, a, f);
    },
    type(v: string) {
      f = { value: v, autoCleared: false, touched: true };
    },
    get value() {
      return f.value;
    },
    save: () => passwordToSave(saved, address, f),
  };
}

test("sequence: new address, the password retyped, the address corrected: the typed password stays and is saved", () => {
  const f = form({ value: "secret" });
  f.address("192.168.1.21");
  assert.equal(f.value, "");
  f.type("secret");
  f.address("192.168.1.22");
  assert.equal(f.value, "secret");
  assert.equal(f.save(), "secret");
});

test("sequence: the user empties the password, then moves to another port: the field stays empty and is saved", () => {
  const f = form({ value: "secret" });
  f.type("");
  f.address("192.168.1.20:8080");
  assert.equal(f.value, "");
  assert.equal(f.save(), "");
});
