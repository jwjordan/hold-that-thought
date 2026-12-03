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

test("foldToAscii decomposes before mapping: a character that decomposes to a mapped one is not lost", () => {
  assert.equal(foldToAscii("a﹘b"), "a-b"); // SMALL EM DASH decomposes to EM DASH
  assert.equal(foldToAscii("ＡＢ․"), "AB."); // fullwidth letters, one dot leader
});

test("foldToAscii transliterates Cyrillic (Russian and Ukrainian, both cases)", () => {
  assert.equal(foldToAscii("Привет"), "Privet");
  assert.equal(foldToAscii("Щука"), "Shchuka");
  assert.equal(foldToAscii("ЩУКА"), "ShchUKA");
  assert.equal(foldToAscii("Київ"), "Kiyiv");
  assert.equal(foldToAscii("ї Ї є Є і І ґ Ґ"), "yi Yi ye Ye i I g G");
  assert.equal(foldToAscii("йод Йод ёж Ёж"), "yod Yod yozh Yozh");
  assert.equal(foldToAscii("объявление, мышь"), "obyavlenie, mysh");
  assert.equal(foldToAscii("съешь же ещё этих мягких французских булок"), "sesh zhe eshchyo etikh myagkikh frantsuzskikh bulok");
  assert.equal(foldToAscii("СЪЕШЬ ЖЕ ЕЩЁ ЭТИХ МЯГКИХ ФРАНЦУЗСКИХ БУЛОК"), "SESh ZhE EShchYo ETIKh MYaGKIKh FRANTsUZSKIKh BULOK");
  assert.equal(foldToAscii("за́мок"), "zamok", "a stress mark is dropped");
});

test("foldToAscii transliterates Greek, both cases, accents removed", () => {
  assert.equal(foldToAscii("Καλημέρα κόσμε"), "Kalimera kosme");
  assert.equal(foldToAscii("ΘΑΛΑΣΣΑ θάλασσα"), "ThALASSA thalassa");
  assert.equal(foldToAscii("ψυχή Ψ χ Χ ω Ω ς"), "psychi Ps ch Ch o O s");
  assert.equal(foldToAscii("ΐ ϋ"), "i y");
});

test("fold.ts source is pure ASCII", async () => {
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(new URL("../shared/fold.ts", import.meta.url), "utf8");
  assert.equal(/[^\x00-\x7f]/.test(text), false);
});

test("prepareCue: text that is mostly unknown to the bar's fonts is empty", () => {
  assert.equal(prepareCue("中文"), "");
  assert.equal(prepareCue("中文 ok"), "?? ok", "exactly half is not more than half");
  assert.equal(prepareCue("中文 o"), "", "2 of 3");
  assert.equal(prepareCue("中 ok"), "? ok", "1 of 3");
  assert.equal(prepareCue("日本語のページ abc"), "");
  assert.equal(prepareCue("Привет мир"), "Privet mir");
  assert.equal(prepareCue("Why? ok"), "Why? ok");
});
