import assert from "node:assert/strict";
import { test } from "node:test";
import { REVOKED } from "../src/background/background.ts";
import { defaultState, type CompanionState, type Request, type Response } from "../src/shared/types.ts";

/** A minimal element: what popup.ts reads and writes. */
class FakeElement {
  textContent = "";
  hidden = false;
  value = "";
  disabled = false;
  children: FakeElement[] = [];
  private readonly listeners = new Map<string, ((e: { preventDefault(): void }) => void)[]>();
  addEventListener(type: string, fn: (e: { preventDefault(): void }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children = nodes;
  }
  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn({ preventDefault() {} });
  }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

// popup.ts is a module with state: it is loaded once, and the tests below run in order against it.
const elements = new Map<string, FakeElement>();
const node = (id: string): FakeElement => {
  if (!elements.has(id)) elements.set(id, new FakeElement());
  return elements.get(id)!;
};
const SAVED = { address: "http://10.0.4.20", password: "saved-pw" };
let state: CompanionState = { ...defaultState(0), bar: { ...SAVED } };
/** How the stub background answers a request; each test sets what it needs. */
let answer: (req: Request) => Response = () => ({ ok: true, state });

async function loadPopup(): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  g.document = { getElementById: node, createElement: () => new FakeElement() };
  g.chrome = {
    runtime: { sendMessage: async (req: Request): Promise<Response> => answer(req) },
    commands: { getAll: async () => [] },
    storage: { onChanged: { addListener() {} } },
    tabs: { create: async () => undefined },
    permissions: { request: async () => true },
  };
  const realSetInterval = globalThis.setInterval;
  g.setInterval = () => 0;
  try {
    await import("../src/popup/popup.ts");
  } finally {
    g.setInterval = realSetInterval;
  }
  await flush();
}

const loaded = loadPopup();

/** Sets the address field and fires its change event, as the browser does when the field loses focus. */
function changeAddress(value: string): void {
  node("address").value = value;
  node("address").fire("change");
}

/** Types into the password field. */
function typePassword(value: string): void {
  node("password").value = value;
  node("password").fire("input");
}

async function settle(): Promise<void> {
  await flush();
  await flush();
  await flush();
}

test("Test connection with a revoked permission shows the answer once, under the button", async () => {
  await loaded;
  answer = (req) => (req.type === "testBar" ? { ok: false, error: REVOKED, state } : { ok: true, state });
  node("test").fire("click");
  await settle();
  assert.equal(node("bar-message").textContent, REVOKED);
  assert.deepEqual(
    node("notices").children.map((p) => p.textContent),
    [],
    "the notices area does not repeat it",
  );
});

test("an untouched password field empties for another origin and gets the saved password back for the saved one", async () => {
  await loaded;
  assert.equal(node("password").value, SAVED.password, "the form filled from the state");
  changeAddress("http://192.168.7.9");
  assert.equal(node("password").value, "");
  changeAddress(SAVED.address);
  assert.equal(node("password").value, SAVED.password);
});

test("a typed password survives a change of address to another origin", async () => {
  await loaded;
  typePassword("typed");
  changeAddress("http://192.168.7.9");
  assert.equal(node("password").value, "typed");
});

test("after a successful Save the password field counts as untouched again", async () => {
  await loaded;
  answer = (req) => {
    if (req.type === "setBar") state = { ...state, bar: { address: req.address, password: req.password } };
    return { ok: true, state };
  };
  changeAddress("http://192.168.7.9");
  typePassword("new-pw");
  node("bar-form").fire("submit");
  await settle();
  assert.equal(node("bar-message").textContent, "Saved.");
  assert.equal(node("password").value, "new-pw");
  changeAddress("http://10.9.9.9");
  assert.equal(node("password").value, "", "an untouched field empties for another origin");
});

test("a refused Save shows its error once, under the button", async () => {
  await loaded;
  const error = "Not saved: Chrome has no permission to reach 192.168.7.10.";
  answer = (req) => (req.type === "setBar" ? { ok: false, error, state } : { ok: true, state });
  changeAddress("http://192.168.7.10");
  node("bar-form").fire("submit");
  await settle();
  assert.equal(node("bar-message").textContent, error);
  assert.deepEqual(
    node("notices").children.map((p) => p.textContent),
    [],
    "the notices area does not repeat it",
  );
});
