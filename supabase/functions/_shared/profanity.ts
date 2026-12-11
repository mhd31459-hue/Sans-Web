// Single source of truth for caption-based word segments (server-side; the extension
// no longer computes its own): swear words, blasphemy and sexual language. The lists
// themselves live in ./words.js, an identical copy of extension/src/words.js.
//
// WORD-LEVEL timing: a caption cue gives a start, an end, and the line. The word's
// time is estimated from its position in the SPOKEN part of the line, between a
// fast-speech and a whole-cue estimate, so "Get the fuck down, now!" shown 10–12s
// mutes ~10.0–11.3s instead of the whole 2s line.
import {
  PROFANITY_SRC, wordSeverity, spokenText, BLASPHEMY, SEXUAL, blasphemyHits, profanityHits, sexualHits,
} from "./words.js";
export { PROFANITY_SRC, wordSeverity, spokenText, BLASPHEMY, SEXUAL, blasphemyHits, sexualHits };

export type Cue = { t: number; end?: number; text: string };
export type Seg = { start: number; end: number; category: string; severity: number; source: string };
type Hit = { i: number; len: number; severity: number; category: string };

const PAD_BEFORE = 0.25;   // speech often leads the caption's character position
const PAD_AFTER = 0.25;
const MIN_MUTE = 0.6;      // never shorter than this — a clipped syllable still lands
// Captions stay on screen after the speech ends, so spreading the words across the whole
// cue places late words too LATE. Measured on a real leak: "It's kinda f— up." was shown
// for ~2s but spoken in 0.7s (~30 chars/s), and the mute began after the word ended.
// So the mute STARTS at the earlier of the proportional estimate and a fast-speech
// estimate, and ENDS at the proportional (slow) one: it covers the word at any pace.
const FAST_CPS = 28;

// Turns matches in one cue into timed segments (word-level timing, see the top).
function timedSegments(c: Cue, nextT: number | undefined, find: (spoken: string) => Hit[]): Seg[] {
  const spoken = spokenText(c.text);
  if (!spoken) return [];
  // Cues read off the screen have no end time; fall back to the next cue, capped.
  const end = c.end ?? Math.min(nextT ?? c.t + 3, c.t + 4);
  const dur = Math.min(Math.max(end - c.t, 0.5), 8);
  const n = spoken.length;
  const out: Seg[] = [];
  for (const h of find(spoken)) {
    let s = c.t + Math.min(dur * (h.i / n), h.i / FAST_CPS) - PAD_BEFORE;
    let e = c.t + dur * ((h.i + h.len) / n) + PAD_AFTER;
    if (e - s < MIN_MUTE) { const mid = (s + e) / 2; s = mid - MIN_MUTE / 2; e = mid + MIN_MUTE / 2; }
    s = Math.max(0, Math.max(s, c.t - 0.3));
    e = Math.min(e, end + 0.2);
    const last = out[out.length - 1];
    // Adjacent matches in one line share a mute only when they're the same strength;
    // otherwise "damn, f—" would mute the mild word for a strong-only profile.
    if (last && s <= last.end && last.severity === h.severity) last.end = Math.max(last.end, e);
    else out.push({ start: +s.toFixed(2), end: +e.toFixed(2), category: h.category, severity: h.severity, source: "captions" });
  }
  for (const o of out) o.end = +o.end.toFixed(2);
  return out;
}

export const profanityForCue = (c: Cue, nextT?: number): Seg[] => timedSegments(c, nextT, profanityHits);
export const blasphemyForCue = (c: Cue, nextT?: number): Seg[] => timedSegments(c, nextT, blasphemyHits);
export const sexualForCue = (c: Cue, nextT?: number): Seg[] => timedSegments(c, nextT, sexualHits);

// Every word list, from the subtitles: swears ("profanity"), God's name ("blasphemy")
// and sexual language ("sex").
export function profanitySegments(cues: Cue[]): Seg[] {
  return cues.flatMap((c, i) => [
    ...profanityForCue(c, cues[i + 1]?.t), ...blasphemyForCue(c, cues[i + 1]?.t), ...sexualForCue(c, cues[i + 1]?.t),
  ]);
}
