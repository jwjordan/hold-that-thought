import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, loadSettings, readSettings } from "../src/io/settings.ts";

test("valid values are read", () => {
  const s = readSettings({
    version: 1,
    values: { held_label: "BUSY", idle_label: "off", activity_1: "Code", activity_2: "", activity_3: "  Calls  ", activity_4: "Café time" },
  });
  assert.deepEqual(s, { heldLabel: "BUSY", idleLabel: "off", activities: ["Code", "Calls", "Caf? time"] });
});

test("missing fields fall back field by field", () => {
  assert.deepEqual(readSettings({ version: 1, values: {} }), DEFAULTS);
  const s = readSettings({ version: 1, values: { held_label: "NOPE", idle_label: 3, activity_1: 5 } });
  assert.deepEqual(s, { heldLabel: "IN CHAT", idleLabel: "FOCUS", activities: ["Email", "Review", "Planning"] });
});

test("all activities blank gives Work", () => {
  const s = readSettings({ version: 1, values: { activity_1: "", activity_2: " ", activity_3: "", activity_4: "" } });
  assert.deepEqual(s.activities, ["Work"]);
});

test("an over-long activity is capped at 20", () => {
  const s = readSettings({ version: 1, values: { activity_1: "a".repeat(30) } });
  assert.equal(s.activities[0], "a".repeat(20));
});

test("wrong version, garbage and failures give the defaults", async () => {
  assert.deepEqual(readSettings({ version: 2, values: { held_label: "BUSY" } }), DEFAULTS);
  assert.deepEqual(readSettings(null), DEFAULTS);
  assert.deepEqual(readSettings("x"), DEFAULTS);
  assert.deepEqual(readSettings({ version: 1 }), DEFAULTS);
  const reports: string[] = [];
  const failed = await loadSettings(() => Promise.reject(new Error("404")), (m) => reports.push(m));
  assert.deepEqual(failed, DEFAULTS);
  assert.equal(reports.length, 1);
  const wrong = await loadSettings(() => Promise.resolve({ version: 9, values: {} }), (m) => reports.push(m));
  assert.deepEqual(wrong, DEFAULTS);
  assert.equal(reports.length, 2);
  const ok = await loadSettings(() => Promise.resolve({ version: 1, values: { held_label: "ONE SEC" } }), (m) => reports.push(m));
  assert.equal(ok.heldLabel, "ONE SEC");
  assert.equal(reports.length, 2);
});
