/** main.ts against a fake `chrome`: the browser session id survives an extension update or reload. */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { STATE_KEY, type CompanionState } from "../src/shared/types.ts";
import { FakeStorage } from "./fakes.ts";

type Listener = (...args: unknown[]) => unknown;

function event() {
  const listeners: Listener[] = [];
  return {
    listeners,
    addListener: (fn: Listener) => void listeners.push(fn),
    fire: (...args: unknown[]) => listeners.forEach((fn) => fn(...args)),
  };
}

const session = new Map<string, unknown>();
const local = new FakeStorage();
const onInstalled = event();
const onStartup = event();
const onCommand = event();
const tab = { id: 5, url: "https://example.com/page", title: "A page", incognito: false, windowId: 1, active: true };

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
};

test("the session id is created lazily and kept across onInstalled and onStartup", async () => {
  // Timers never fire on their own here, so the loop cannot keep the test running.
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  globalThis.fetch = (async () => {
    throw new TypeError("no bar in this test");
  }) as typeof fetch;
  (globalThis as Record<string, unknown>).chrome = {
    storage: {
      local,
      session: {
        get: async (key: string) => (session.has(key) ? { [key]: session.get(key) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) session.set(k, v);
        },
      },
    },
    tabs: { query: async () => [tab], get: async () => tab, create: async () => tab, update: async () => tab },
    windows: { get: async () => ({ id: 1 }), getLastFocused: async () => ({ id: 1 }), create: async () => ({ id: 2 }), update: async () => ({}) },
    scripting: { executeScript: async () => [{ result: "selected words" }] },
    runtime: { onMessage: event(), onStartup, onInstalled, getPlatformInfo: async () => ({}) },
    commands: { onCommand },
    alarms: { onAlarm: event(), create: async () => {}, clear: async () => true },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
  };
  try {
    await import("../src/background/main.ts");
    onInstalled.fire({ reason: "install" });
    await settle();
    assert.equal(session.size, 0, "no id until one is needed");

    onCommand.fire("hold-that-thought");
    await settle();
    const state = (await local.get(STATE_KEY))[STATE_KEY] as CompanionState;
    const id = session.get("browserSessionId");
    assert.equal(typeof id, "string");
    assert.equal(state.thought?.browserSessionId, id);

    onInstalled.fire({ reason: "update" });
    onStartup.fire();
    await settle();
    assert.equal(session.get("browserSessionId"), id, "an update or reload keeps the id");
  } finally {
    mock.timers.reset();
  }
});
