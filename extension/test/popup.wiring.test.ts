import assert from "node:assert/strict";
import { test } from "node:test";
import { REVOKED } from "../src/background/background.ts";
import { defaultState, type Request, type Response } from "../src/shared/types.ts";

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

test("Test connection with a revoked permission shows the answer once, under the button", async () => {
  const elements = new Map<string, FakeElement>();
  const g = globalThis as Record<string, unknown>;
  g.document = {
    getElementById(id: string) {
      if (!elements.has(id)) elements.set(id, new FakeElement());
      return elements.get(id);
    },
    createElement: () => new FakeElement(),
  };
  const state = defaultState(0);
  g.chrome = {
    runtime: {
      sendMessage: async (req: Request): Promise<Response> =>
        req.type === "testBar" ? { ok: false, error: REVOKED, state } : { ok: true, state },
    },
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
  elements.get("test")!.fire("click");
  await flush();
  await flush();
  assert.equal(elements.get("bar-message")!.textContent, REVOKED);
  assert.deepEqual(
    elements.get("notices")!.children.map((p) => p.textContent),
    [],
    "the notices area does not repeat it",
  );
});
