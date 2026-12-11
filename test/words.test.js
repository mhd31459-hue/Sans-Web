import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spokenText, sexualHits } from "../extension/src/words.js";
import { profanitySegments } from "../supabase/functions/_shared/profanity.ts";
import { decide, normalize, prepare } from "../extension/src/segments.js";
import { PRESETS } from "../extension/src/profiles.js";

test("the server and the extension use the same word lists", () => {
  const a = readFileSync(new URL("../extension/src/words.js", import.meta.url), "utf8");
  const b = readFileSync(new URL("../supabase/functions/_shared/words.js", import.meta.url), "utf8");
  assert.equal(a, b, "copy extension/src/words.js to supabase/functions/_shared/words.js");
});

// Good Will Hunting: the subtitles bracketed a muttered "fuckin'", and it was dropped as a sound cue.
test("a listed word inside brackets is spoken, and muted", () => {
  assert.equal(spokenText("[fuckin'] Unbelievable."), "fuckin' Unbelievable.");
  assert.equal(spokenText("(muttering) [fuckin']"), "fuckin'");
  assert.equal(spokenText("[gunshot] [Will] Run! (whispering)"), "Run!");
  const [s] = profanitySegments([{ t: 50, end: 52, text: "[fuckin'] Unbelievable." }]);
  assert.deepEqual([s.category, s.severity, s.start < 50.5], ["profanity", 3, true]);
  assert.equal(profanitySegments([{ t: 50, end: 52, text: "[door slams] (sighs) Okay." }]).length, 0);
});

const sex = (line) => sexualHits(spokenText(line)).map(h => [line.slice(h.i, h.i + h.len).toLowerCase(), h.severity]);

test("sexual language is caught as the sex category", () => {
  assert.deepEqual(sex("Put your wiener away."), [["wiener", 1]]);
  assert.deepEqual(sex("He's got a weiner."), [["weiner", 1]]);
  assert.deepEqual(sex("I'd spread my legs for him."), [["spread my legs", 1]]);
  assert.deepEqual(sex("You just wanna get laid."), [["get laid", 1]]);
  assert.deepEqual(sex("Did you have sex with her?"), [["have sex", 1]]);
  assert.deepEqual(sex("He was jerkin' off."), [["jerkin' off", 2]]);
  assert.deepEqual(sex("a blow job"), [["blow job", 2]]);
  assert.deepEqual(sex("I got a hard-on."), [["hard-on", 2]]);
});

test("ordinary meanings are left alone", () => {
  for (const line of [
    "Two wiener dogs and a Wiener schnitzel.",
    "An Oscar Mayer wiener.",
    "Mr. Weiner will see you now.",
    "I talked to Anthony Weiner.",
    "Don't be so hard on yourself.",
    "Spread the blanket on the grass.",
    "What's the sex of the baby?",
    "A horny toad.",
    "I couldn't make out the words.",
  ]) assert.deepEqual(sex(line), [], line);
});

test("a sexual word is muted, even for a profile that skips sex scenes", () => {
  const segs = profanitySegments([{ t: 100, end: 103, text: "I'd spread my legs for him." }]);
  const word = segs.find(s => s.category === "sex");
  assert.ok(word && word.source === "captions");
  const kids = PRESETS.kids.settings;   // sex: skip, mild and up
  const map = prepare(segs, kids);
  const d = decide(word.start + 0.1, map, kids);
  assert.deepEqual(d, { mute: true, cover: false, skipTo: null });
  assert.equal(prepare(segs, PRESETS.adults.settings).length, 0);   // adults: moderate and up
});

test("a word next to a scene doesn't turn the scene into a mute", () => {
  const n = normalize([
    { start: 99.5, end: 100.5, category: "sex", source: "captions", severity: 1 },
    { start: 100.8, end: 160, category: "sex", source: "ai", severity: 2 },
  ]);
  assert.equal(n.length, 2);
  assert.equal(decide(130, n, PRESETS.kids.settings).skipTo, 160);
});
