import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("the build gives a valid manifest whose referenced files all exist", () => {
  const out = mkdtempSync(join(tmpdir(), "htt-dist-"));
  try {
    execFileSync(process.execPath, [join(root, "scripts/build.ts"), out], { cwd: root, stdio: "pipe" });
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.permissions, ["activeTab", "scripting", "storage", "alarms"]);
    assert.equal(manifest.background.type, "module");
    assert.ok(manifest.commands["hold-that-thought"], "command name main.ts listens for");

    const referenced = [
      manifest.background.service_worker,
      manifest.action.default_popup,
      ...Object.values(manifest.action.default_icon),
      ...Object.values(manifest.icons),
    ] as string[];
    for (const file of referenced) assert.ok(existsSync(join(out, file)), "missing " + file);

    const html = readFileSync(join(out, manifest.action.default_popup), "utf8");
    for (const [, ref] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
      assert.ok(existsSync(join(out, ref as string)), "popup references missing " + ref);
      assert.ok(!/^[a-z]+:/i.test(ref as string), "external reference " + ref);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
