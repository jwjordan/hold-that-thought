import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** Reads a tsconfig file, dropping its block comments (each on its own line; "@shared/*" is not one). */
function config(name: string): { extends?: string; compilerOptions?: { types?: string[] }; include?: string[] } {
  const text = readFileSync(new URL("../" + name, import.meta.url), "utf8").replace(/^\s*\/\*[\s\S]*?\*\//gm, "");
  return JSON.parse(text);
}

test("fix 7: Node types reach the tests only, never the device code", () => {
  const app = config("tsconfig.json");
  assert.deepEqual(app.compilerOptions?.types, ["vite/client"]);
  assert.ok(!(app.include ?? []).some((p) => p.includes("test")));
  const tests = config("tsconfig.test.json");
  assert.equal(tests.extends, "./tsconfig.json");
  assert.ok(tests.compilerOptions?.types?.includes("node"));
  assert.ok(tests.include?.includes("./test"));
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts.typecheck, "tsc && tsc -p tsconfig.test.json");
});
