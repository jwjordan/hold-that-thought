import { test } from "node:test";
import assert from "node:assert/strict";
import { localDay } from "../shared/datetime.ts";

test("localDay is the local calendar date, zero-padded", () => {
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59).getTime()), "2026-01-05");
  assert.equal(localDay(new Date(2026, 11, 31, 0, 0).getTime()), "2026-12-31");
});
