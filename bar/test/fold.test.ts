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
  assert.equal(foldToAscii("中文"), "?");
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
  assert.equal(foldToAscii("ЩУКА"), "SHCHUKA");
  assert.equal(foldToAscii("Київ"), "Kiyiv");
  assert.equal(foldToAscii("ї Ї є Є і І ґ Ґ"), "yi Yi ye Ye i I g G");
  assert.equal(foldToAscii("йод Йод ёж Ёж"), "yod Yod yozh Yozh");
  assert.equal(foldToAscii("объявление, мышь"), "obyavlenie, mysh");
  assert.equal(foldToAscii("съешь же ещё этих мягких французских булок"), "sesh zhe eshchyo etikh myagkikh frantsuzskikh bulok");
  assert.equal(foldToAscii("СЪЕШЬ ЖЕ ЕЩЁ ЭТИХ МЯГКИХ ФРАНЦУЗСКИХ БУЛОК"), "SESH ZHE ESHCHYO ETIKH MYAGKIKH FRANTSUZSKIKH BULOK");
  assert.equal(foldToAscii("за́мок"), "zamok", "a stress mark is dropped");
});

test("foldToAscii: a double prime stays one double quote; the map runs before and after decomposition", () => {
  assert.equal(foldToAscii("12\u2033"), '12"');
  assert.equal(foldToAscii("5\u2032 10\u2033"), "5' 10\"");
  assert.equal(foldToAscii("a\ufe58b"), "a-b", "a decomposition the map knows is still mapped");
});

test("foldToAscii transliterates the Cyrillic letters beyond Russian and Ukrainian (U+0400-U+045F), both cases, composed or decomposed", () => {
  assert.equal(foldToAscii("\u045e \u040e"), "u U"); // Belarusian short u
  assert.equal(foldToAscii("\u0458 \u0408 \u0459 \u0409 \u045a \u040a \u045f \u040f"), "j J lj Lj nj Nj dz Dz");
  assert.equal(foldToAscii("\u0452 \u0402 \u045b \u040b"), "dj Dj c C"); // Serbian dje, tshe
  assert.equal(foldToAscii("\u045c \u040c \u0453 \u0403 \u0455 \u0405"), "k K g G dz Dz"); // Macedonian kje, gje, dze
  assert.equal(foldToAscii("\u045d \u040d \u0450 \u0400"), "i I e E"); // Bulgarian i grave, ie grave
  assert.equal(foldToAscii("\u040b\u0443\u043f\u0440\u0438\u0458\u0430"), "Cuprija"); // a Serbian town
  // The same letters typed decomposed (base letter and combining mark) fold the same way.
  assert.equal(foldToAscii("\u0443\u0306 \u043a\u0301 \u0438\u0300"), "u k i");
});

test("foldToAscii transliterates Greek, both cases, accents removed", () => {
  assert.equal(foldToAscii("Καλημέρα κόσμε"), "Kalimera kosme");
  assert.equal(foldToAscii("ΘΑΛΑΣΣΑ θάλασσα"), "THALASSA thalassa");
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
  assert.equal(prepareCue("中文 ok"), "? ok", "exactly half is not more than half");
  assert.equal(prepareCue("中文 o"), "", "2 of 3");
  assert.equal(prepareCue("中 ok"), "? ok", "1 of 3");
  assert.equal(prepareCue("日本語のページ abc"), "");
  assert.equal(prepareCue("Привет мир"), "Privet mir");
  assert.equal(prepareCue("Why? ok"), "Why? ok");
});

test("foldToAscii: composed and decomposed Cyrillic give the same letters (compose, map, then decompose)", () => {
  const pairs: [string, string, string][] = [
    // composed, decomposed (base letter + combining mark), expected
    ["й", "й", "y"], // short i
    ["Й", "Й", "Y"],
    ["ё", "ё", "yo"], // io
    ["Ё", "Ё", "Yo"],
    ["ї", "ї", "yi"], // yi
    ["Ї", "Ї", "Yi"],
    ["ў", "ў", "u"], // short u
    ["Ў", "Ў", "U"],
  ];
  for (const [composed, decomposed, expected] of pairs) {
    assert.equal(foldToAscii(composed), expected, composed);
    assert.equal(foldToAscii(decomposed), expected, "decomposed " + composed);
  }
  // The map's forms: io is yo, i is i, yi is yi, short i is y.
  for (const [text, expected] of [
    ["Ёлка", "Yolka"],
    ["Ёлка", "Yolka"],
    ["Київ", "Kiyiv"],
    ["Київ", "Kiyiv"],
    ["Сергей", "Sergey"],
    ["Сергей", "Sergey"],
  ]) {
    assert.equal(foldToAscii(text), expected, expected);
  }
  assert.equal(foldToAscii("″"), '"');
  assert.equal(foldToAscii("﹘"), "-");
});

test("foldToAscii drops invisible marks instead of showing ?", () => {
  assert.equal(foldToAscii("co\u00adop"), "coop", "soft hyphen");
  assert.equal(foldToAscii("a\u200bb\u200ec\u200fd\u202ae\u202ef"), "abcdef", "zero-width and directional marks");
  assert.equal(foldToAscii("a\u2060b\u2064c"), "abc", "word joiner, invisible operators");
  assert.equal(foldToAscii("ok\u2764\ufe0f"), "ok?", "a variation selector");
  assert.equal(foldToAscii("a\ufe0fb"), "ab", "a variation selector is dropped, not collapsed into a ?");
  assert.equal(foldToAscii("\ufeffstart"), "start", "BOM");
  assert.equal(foldToAscii("a\ud83c\udffbb\ud83c\udfffc"), "abc", "skin-tone modifiers");
  assert.equal(prepareCue("\ud83d\udc4d\ud83c\udffd great"), "? great", "a thumbs-up with a skin tone is one mark");
});

test("foldToAscii collapses a run of ? into one", () => {
  // A family emoji: three people joined by zero-width joiners.
  assert.equal(foldToAscii("x \ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67 y"), "x ? y");
  assert.equal(foldToAscii("\ud83d\ude00\ud83d\ude00\ud83d\ude00"), "?");
  assert.equal(foldToAscii("why??"), "why??", "question marks in the text are kept");
  assert.equal(foldToAscii("x ?? y"), "x ?? y");
  assert.equal(foldToAscii("why? \ud83d\ude00\ud83d\ude00"), "why? ?");
  assert.equal(foldToAscii("why?\ud83d\ude00"), "why??", "an unknown character next to a typed ? stays separate");
  assert.equal(prepareCue("ok ??? ?"), "ok ??? ?", "typed question marks are not unknown characters");
  assert.equal(prepareCue("\u65e5\u672c\u8a9e\u306e\u30da\u30fc\u30b8 abc"), "", "the share of ? is judged before collapsing");
});

test("foldToAscii maps the micro sign to u and the fraction slash to /", () => {
  assert.equal(foldToAscii("5 \u00b5m"), "5 um");
  assert.equal(foldToAscii("\u00bd cup"), "1/2 cup");
  assert.equal(foldToAscii("3\u20444"), "3/4");
});

test("foldToAscii writes a multi-letter capital in capitals inside a word in capitals", () => {
  assert.equal(foldToAscii("\u042e\u0420\u0418\u0419"), "YURIY"); // capital Yuriy
  assert.equal(foldToAscii("\u042e\u0440\u0438\u0439"), "Yuriy");
  assert.equal(foldToAscii("\u03a8\u03a5\u03a7\u0397"), "PSYCHI");
  assert.equal(foldToAscii("\u0416 \u042e."), "Zh Yu.", "a single capital");
  assert.equal(foldToAscii("\u0411\u041e\u0420\u0429"), "BORSHCH", "a last letter after a capital");
  assert.equal(foldToAscii("\u0429\u0443\u043a\u0430"), "Shchuka");
});

test("foldToAscii drops more invisible characters: Arabic letter mark, Mongolian vowel separator, isolates, keycap, tags", () => {
  assert.equal(foldToAscii("a\u061cb\u180ec"), "abc");
  assert.equal(foldToAscii("a\u2066b\u2067c\u2068d\u2069e"), "abcde");
  assert.equal(foldToAscii("1\ufe0f\u20e3 go"), "1 go", "a keycap emoji is its digit");
  // A flag of England: black flag, tag letters g b e n g, cancel tag.
  assert.equal(
    foldToAscii("x \ud83c\udff4\udb40\udc67\udb40\udc62\udb40\udc65\udb40\udc6e\udb40\udc67\udb40\udc7f y"),
    "x ? y",
  );
  assert.equal(foldToAscii("a\udb40\udc20b\udb40\udc7fc"), "abc", "first and last tag character");
});

test("foldToAscii keeps a mixed number's value: a vulgar fraction after a digit gets a space", () => {
  assert.equal(foldToAscii("1\u00bd cups"), "1 1/2 cups");
  assert.equal(foldToAscii("2\u00bc\u2033"), '2 1/4"');
  assert.equal(foldToAscii("\u00bd cup"), "1/2 cup");
  assert.equal(foldToAscii("3\u215b"), "3 1/8");
});
