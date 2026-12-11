import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTTML, parseVTT, looksLikeCaptions, estimateOffset } from "../extension/src/captions-core.js";

const TTML = `<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml" ttp:tickRate="10000000"><body><div>
<p begin="857200000t" end="880000000t">Your father's passing<br/>has left us in a tangle.</p>
<p begin="00:01:35.720" end="00:01:37.000">Your brother seems to be<br />gathering support.</p>
<p begin="96.97s" dur="2s">That is complete bullshit &amp; you know it.</p>
</div></body></tt>`;

test("TTML: ticks, clock time, seconds+dur; <br> becomes a space (no fused words)", () => {
  const c = parseTTML(TTML);
  assert.equal(c.length, 3);
  assert.equal(c[0].text, "Your father's passing has left us in a tangle.");
  assert.equal(+c[0].start.toFixed(2), 85.72);
  assert.equal(+c[1].start.toFixed(2), 95.72);
  assert.equal(+c[2].end.toFixed(2), 98.97);
  assert.equal(c[2].text, "That is complete bullshit & you know it.");
});

const VTT = `WEBVTT
X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000

1
00:00:12.500 --> 00:00:15.000 line:85%
What the <i>fuck</i>
was that?

2
01:02.000 --> 01:04.000
Theo. Lord of Pelargir.`;

test("VTT: hour and minute forms, cue settings ignored, tags stripped", () => {
  const c = parseVTT(VTT);
  assert.deepEqual(c.map(x => [x.start, x.end, x.text]),
    [[12.5, 15, "What the fuck was that?"], [62, 64, "Theo. Lord of Pelargir."]]);
});

test("format sniffing", () => {
  assert.equal(looksLikeCaptions(TTML), "ttml");
  assert.equal(looksLikeCaptions(VTT), "vtt");
  assert.equal(looksLikeCaptions('{"json":true}'), null);
  assert.equal(looksLikeCaptions("<html><p>hi</p></html>"), null);
});

test("alignment: recovers a constant offset from on-screen captions", () => {
  const file = parseTTML(TTML).concat(parseVTT(VTT));
  // screen saw each line 4.25s later than the file says (e.g. a pre-roll), one as a fragment
  const screen = [
    { t: 85.72 + 4.25, text: "Your father's passing has left us in a tangle." },
    { t: 95.72 + 4.25, text: "Your brother seems to be gathering support." },
    { t: 62 + 4.25, text: "Theo. Lord of Pelargir." },
  ];
  const r = estimateOffset(screen, file);
  assert.equal(r.matches, 3);
  assert.equal(+r.offset.toFixed(2), 4.25);
});

test("alignment: refuses to guess with too few or disagreeing matches", () => {
  const file = parseTTML(TTML);
  assert.equal(estimateOffset([{ t: 90, text: "Your father's passing has left us in a tangle." }], file).offset, null);
});

// ── Staying in step for the whole film ──
import { offsetReader, offsetAt, mapClock } from "../extension/src/captions-core.js";
import { profanitySegments } from "../supabase/functions/_shared/profanity.ts";
import { decide } from "../extension/src/segments.js";

// A made-up film: a line every 20 s, a swear in every third line.
const film = Array.from({ length: 300 }, (_, i) => ({
  start: 60 + i * 20, end: 62.5 + i * 20,
  text: i % 3 === 0 ? `Line ${i}: what the fuck is this, number ${i}?` : `Line ${i} is something only said once.`,
}));
const onScreen = (fileCues, offsetFor) => fileCues.map(c => ({ t: +(c.start + offsetFor(c.start)).toFixed(2), text: c.text }));

test("readings follow an ad break, and a rewind before it", () => {
  const read = offsetReader(film);
  // 4 s before the film starts; a 90 s ad break at film time 1800.
  const samples = onScreen(film, f => (f < 1800 ? 4 : 94)).map(read).filter(Boolean);
  assert.equal(samples.length, film.length);
  assert.equal(offsetAt(samples, 1000), 4);
  assert.equal(offsetAt(samples, 1804 + 90 + 20 * 4), 94);   // three lines after the break
  assert.equal(offsetAt(samples, 900), 4);                   // rewound to before it
  assert.equal(offsetAt(samples, 30), null);                 // not enough readings yet
});

test("one line matched to the wrong moment doesn't move the clock", () => {
  const samples = [10, 30, 50, 70, 90].map(t => ({ t, d: 4 }));
  samples.splice(3, 0, { t: 75, d: 300 });
  assert.equal(offsetAt(samples, 95), 4);
});

test("lines said more than once never count", () => {
  const read = offsetReader([...film, { start: 9000, end: 9002, text: "Line 1 is something only said once." }]);
  assert.equal(read({ t: 85, text: "Line 1 is something only said once." }), null);
  assert.deepEqual(read({ t: 105, text: "Line 2 is something only said once." }), { t: 105, d: 5 });
});

test("the map's clock is found from its words, whoever drafted it", () => {
  const drafted = profanitySegments(film.map(c => ({ t: c.start + 37.5, end: c.end + 37.5, text: c.text })));
  const scenes = [{ start: 500, end: 560, category: "violence", source: "ai" }];
  assert.equal(mapClock(film, [...drafted, ...scenes]), 37.5);
  assert.equal(mapClock(film, scenes), null);
});

// The Good Will Hunting miss, end to end: the map was drafted with no ad break; this
// viewer gets a 90 s break at 30 minutes. Without the live clock every swear after the
// break is muted 90 s early; with it, each is muted as it's heard.
test("after an ad break, swears are still muted as they're heard", () => {
  const map = profanitySegments(film.map(c => ({ t: c.start + 4, end: c.end + 4, text: c.text })));
  const read = offsetReader(film);
  const samples = onScreen(film, f => (f < 1800 ? 4 : 94)).map(read).filter(Boolean);
  const base = mapClock(film, map);
  const prefs = { profanity: { action: "mute", min: 1 } };
  let heard = 0, muted = 0, mutedWithoutClock = 0;
  for (const c of film.filter(c => c.start > 1900 && /fuck/.test(c.text))) {
    const said = c.start + 94 + 0.7;           // ~0.7 s into the line, on the player's clock
    heard++;
    const shift = offsetAt(samples, said) - base;
    if (decide(said - shift, map, prefs).mute) muted++;
    if (decide(said, map, prefs).mute) mutedWithoutClock++;
  }
  assert.equal(muted, heard);
  assert.equal(mutedWithoutClock, 0);
});
