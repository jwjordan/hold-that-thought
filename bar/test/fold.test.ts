import { test } from "node:test";
import assert from "node:assert/strict";
import { foldToAscii, prepareCue } from "../shared/fold.ts";
import { CUE_MAX } from "../shared/protocol.ts";

test("foldToAscii accents", () => {
  assert.equal(foldToAscii("Café déjà vu"), "Cafe deja vu");
});

test("foldToAscii punctuation and letters", () => {
  assert.equal(foldToAscii("‘a’ “b”"), "'a' \"b\"");
  assert.equal(foldToAscii("a—b–c"), "a-b-c");
  assert.equal(foldToAscii("wait…"), "wait...");
  assert.equal(foldToAscii("• item"), "* item");
  assert.equal(foldToAscii("a b c"), "a b c");
  assert.equal(foldToAscii("3×4 Straße æ ø ł"), "3x4 Strasse ae o l");
});

test("foldToAscii emoji and CJK", () => {
  assert.equal(foldToAscii("ok 😀"), "ok ?");
  assert.equal(foldToAscii("中文"), "??");
});

test("prepareCue", () => {
  assert.equal(prepareCue("  Café\n\tplan  "), "Cafe plan");
  assert.equal(prepareCue("中 — x"), "? - x");
  assert.equal(prepareCue(" \t  "), "");
  assert.equal(prepareCue("<b>Q3</b> plan"), "<b>Q3</b> plan");
});

test("prepareCue cuts by code point when the 240th is an emoji", () => {
  const input = "a".repeat(CUE_MAX - 1) + "😀" + "tail";
  const out = prepareCue(input);
  assert.equal(out, "a".repeat(CUE_MAX - 1) + "?");
  assert.equal(out.length, CUE_MAX);
  assert.equal(prepareCue("x".repeat(500)).length, CUE_MAX);
});
