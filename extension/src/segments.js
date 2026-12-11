// Pure decision logic: given the playhead, a map, and the viewer's preferences,
// what should the player do right now? No DOM here so it can be tested in Node.
//
// segment: { start, end, category, severity }   (seconds; category in CATEGORIES)
// prefs:   profile settings ({ [category]: { action, min } }, see profiles.js), or the
//          older { [category]: "off" | "mute" | "cover" | "skip" }
import { applies, clean, CATEGORIES, DEFAULT_SETTINGS } from "./profiles.js";
export { CATEGORIES };
export const DEFAULT_PREFS = DEFAULT_SETTINGS;

const actionOf = (prefs, category) => {
  const v = prefs?.[category];
  return (typeof v === "string" ? v : v?.action) ?? "off";
};
// A word found in the subtitles ("spread my legs" in the sex category) is muted, never
// skipped or covered: there's no scene to jump past or hide, only the word to silence.
export const actionFor = (prefs, seg) => {
  const a = actionOf(prefs, seg.category);
  return seg.source === "captions" && a !== "off" ? "mute" : a;
};

// The segments this profile filters, merged. Filter BEFORE merging: merging first would
// let a strong segment's severity spread over a mild neighbour the profile allows.
export function prepare(raw, settings) {
  const s = clean(settings);
  return normalize(raw.filter(seg => applies(seg, s)));
}

export function decide(t, segments, prefs = DEFAULT_PREFS) {
  prefs = clean(prefs);   // older saved prefs lack newer categories (e.g. blasphemy)
  let mute = false, cover = false, skipTo = null;
  for (const s of segments) {
    if (t < s.start || t >= s.end) continue;
    const action = actionFor(prefs, s);
    if (action === "mute") mute = true;
    else if (action === "cover") { cover = true; mute = true; }   // covering also mutes: a hidden scene with audible sex/violence isn't filtered
    else if (action === "skip") skipTo = Math.max(skipTo ?? 0, s.end);
  }
  // Chained skips: landing inside another skip segment should keep going.
  if (skipTo !== null) {
    let moved = true;
    while (moved) {
      moved = false;
      for (const s of segments) {
        if (actionFor(prefs, s) === "skip" && skipTo >= s.start && skipTo < s.end) {
          skipTo = s.end; moved = true;
        }
      }
    }
  }
  return { mute, cover, skipTo };
}

// Merge overlapping/adjacent segments of the same category (AI drafts often fragment).
// Subtitle words merge only with words, and scenes with scenes, because a word is
// always muted while a scene may be skipped (actionFor).
export function normalize(segments, gap = 1.0) {
  const out = [];
  const word = (s) => s.source === "captions" ? 1 : 0;
  const sorted = [...segments].filter(s => s.end > s.start)
    .sort((a, b) => a.category.localeCompare(b.category) || word(a) - word(b) || a.start - b.start);
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && last.category === s.category && word(last) === word(s) && s.start <= last.end + gap) {
      last.end = Math.max(last.end, s.end);
      last.severity = Math.max(last.severity ?? 1, s.severity ?? 1);
    } else out.push({ ...s });
  }
  return out.sort((a, b) => a.start - b.start);
}
