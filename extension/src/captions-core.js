// Pure caption logic (no DOM, so it runs in Node tests):
//  - parse TTML/DFXP (Prime) and WebVTT (Disney+) caption files the player downloads
//  - align the file's timeline to the player's clock using captions seen on screen
import { wordSegments } from "./words.js";

const decode = (s) => s
  .replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/\s+/g, " ").trim();

// TTML time expressions: "00:01:25.720", "00:01:25:12" (frames), "85.72s", "1234567t" (ticks)
function ttmlTime(v, tickRate, frameRate) {
  if (!v) return NaN;
  let m;
  if ((m = v.match(/^(\d+):(\d{2}):(\d{2})(?:\.(\d+))?$/))) return +m[1] * 3600 + +m[2] * 60 + +m[3] + (m[4] ? +("0." + m[4]) : 0);
  if ((m = v.match(/^(\d+):(\d{2}):(\d{2}):(\d+)$/))) return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / frameRate;
  if ((m = v.match(/^([\d.]+)(h|m|s|ms|t|f)$/))) {
    const n = +m[1];
    return { h: n * 3600, m: n * 60, s: n, ms: n / 1000, t: n / tickRate, f: n / frameRate }[m[2]];
  }
  return NaN;
}

export function parseTTML(xml) {
  const tickRate = +(xml.match(/tickRate="(\d+)"/)?.[1] ?? 10000000);
  const frameRate = +(xml.match(/frameRate="(\d+)"/)?.[1] ?? 30);
  const cues = [];
  for (const m of xml.matchAll(/<(?:tt:)?p\b([^>]*)>([\s\S]*?)<\/(?:tt:)?p>/g)) {
    const attrs = m[1];
    const start = ttmlTime(attrs.match(/\bbegin="([^"]+)"/)?.[1], tickRate, frameRate);
    let end = ttmlTime(attrs.match(/\bend="([^"]+)"/)?.[1], tickRate, frameRate);
    if (isNaN(end)) end = start + ttmlTime(attrs.match(/\bdur="([^"]+)"/)?.[1], tickRate, frameRate);
    const text = decode(m[2]);
    if (!isNaN(start) && !isNaN(end) && text) cues.push({ start, end, text });
  }
  return cues;
}

const vttTime = (v) => {
  const p = v.trim().split(":").map(Number);
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
};
export function parseVTT(vtt) {
  const cues = [];
  for (const block of vtt.replace(/\r/g, "").split(/\n\n+/)) {
    const lines = block.split("\n");
    const i = lines.findIndex(l => l.includes("-->"));
    if (i < 0) continue;
    const [a, b] = lines[i].split("-->");
    const text = decode(lines.slice(i + 1).join(" "));
    const start = vttTime(a), end = vttTime(b.trim().split(/\s/)[0]);
    if (!isNaN(start) && !isNaN(end) && text) cues.push({ start, end, text });
  }
  return cues;
}

export function looksLikeCaptions(text) {
  const head = text.slice(0, 2000);
  if (/^﻿?WEBVTT/.test(head)) return "vtt";
  if (/<(?:tt:)?tt[\s>]/.test(head) && /<(?:tt:)?p\b/.test(text)) return "ttml";
  return null;
}

// The caption file's clock and the player's clock can differ (intros, ad stitching,
// HLS timestamp maps). Measure it: for captions seen ON SCREEN at player time t, find
// the file cue with the same text, and take the median of (t - cue.start).
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
export function estimateOffset(screenCues, fileCues) {
  const byText = new Map();
  for (const c of fileCues) { const k = norm(c.text); if (k.length >= 8 && !byText.has(k)) byText.set(k, c); }
  const diffs = [];
  for (const s of screenCues) {
    const k = norm(s.text);
    let hit = byText.get(k);
    if (!hit) for (const [ft, c] of byText) if (ft.length >= 12 && (k.includes(ft) || ft.includes(k))) { hit = c; break; }
    if (hit) diffs.push(s.t - hit.start);
  }
  if (diffs.length < 3) return { offset: null, matches: diffs.length };
  diffs.sort((a, b) => a - b);
  const offset = diffs[Math.floor(diffs.length / 2)];
  // Agreement: how many matches sit within 1.5s of the median. Low agreement = repeated
  // lines matched the wrong cue; don't trust it.
  const agree = diffs.filter(d => Math.abs(d - offset) < 1.5).length / diffs.length;
  return { offset: agree >= 0.6 ? offset : null, matches: diffs.length, agree };
}

// ── Keeping in step for the whole film ──────────────────────────────────────
// One offset measured in the first minutes isn't enough: the player's clock can move
// against the caption file later on (ad breaks stitched into the timeline, a slightly
// different frame rate), and every mute after that lands early or late. Good Will
// Hunting on Prime: the map held all 217 swears, the start was muted, and about half
// got through in the middle and end. So every on-screen caption keeps measuring.

// A reader for one caption file: on-screen caption → { t, d } (player time, and player
// time − file time at that moment), or null. Only lines said ONCE in the film count, so
// "What?" or "Yeah." can't be matched to the wrong moment.
export function offsetReader(fileCues) {
  const count = new Map(), first = new Map();
  for (const c of fileCues) {
    const k = norm(c.text);
    if (k.length < 8) continue;
    count.set(k, (count.get(k) || 0) + 1);
    if (!first.has(k)) first.set(k, c);
  }
  return (screenCue) => {
    const k = norm(screenCue.text);
    return count.get(k) === 1 ? { t: screenCue.t, d: +(screenCue.t - first.get(k).start).toFixed(2) } : null;
  };
}

// The offset in force at player time t, from the latest readings at or before t
// (sorted by t). Readings from later in the film don't describe earlier moments: after
// a rewind past an ad break, the older readings apply again. Needs 3 of the last 5 to
// agree, so one mismatched line can't move every mute; otherwise null.
export function offsetAt(samples, t) {
  let lo = 0, hi = samples.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (samples[mid].t <= t + 0.5) lo = mid + 1; else hi = mid; }
  const recent = samples.slice(Math.max(0, lo - 5), lo).map(s => s.d).sort((a, b) => a - b);
  if (recent.length < 3) return null;
  const m = recent[Math.floor(recent.length / 2)];
  return recent.filter(d => Math.abs(d - m) < 0.75).length >= 3 ? m : null;
}

// Which clock a map is on: the offset its subtitle words were drafted with (often by
// another viewer, whose ads and starting point differ). Redo the server's word timing on
// this caption file (same code: words.js) and find the one shift that lines most of
// them up with the map's words. null when the map has too few words to tell.
export function mapClock(fileCues, mapSegments) {
  const theirs = mapSegments.filter(s => s.source === "captions").map(s => s.start);
  if (theirs.length < 3) return null;
  const mine = wordSegments(fileCues.map(c => ({ t: c.start, end: c.end, text: c.text }))).map(s => s.start);
  const bins = new Map();
  for (const a of theirs) for (const b of mine) {
    const k = Math.round((a - b) * 20);       // 0.05 s bins
    bins.set(k, (bins.get(k) || 0) + 1);
  }
  let best = 0, n = 0;
  for (const [k, c] of bins) {
    const around = c + (bins.get(k - 1) || 0) + (bins.get(k + 1) || 0);
    if (around > n) { n = around; best = k; }
  }
  return n >= Math.max(3, 0.3 * Math.min(theirs.length, mine.length)) ? best / 20 : null;
}
