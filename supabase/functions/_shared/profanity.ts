// Single source of truth for caption-based word segments (server-side): swear words,
// blasphemy and sexual language. The lists AND the word timing live in ./words.js, an
// identical copy of extension/src/words.js, so the extension can redo the server's
// arithmetic and tell which clock a map is on (mapClock() in captions-core.js).
import {
  PROFANITY_SRC, wordSeverity, spokenText, BLASPHEMY, SEXUAL, blasphemyHits, profanityHits, sexualHits,
  timedSegments, wordSegments,
} from "./words.js";
export { PROFANITY_SRC, wordSeverity, spokenText, BLASPHEMY, SEXUAL, blasphemyHits, sexualHits };

export type Cue = { t: number; end?: number; text: string };
export type Seg = { start: number; end: number; category: string; severity: number; source: string };

export const profanityForCue = (c: Cue, nextT?: number): Seg[] => timedSegments(c, nextT, profanityHits);
export const blasphemyForCue = (c: Cue, nextT?: number): Seg[] => timedSegments(c, nextT, blasphemyHits);
export const sexualForCue = (c: Cue, nextT?: number): Seg[] => timedSegments(c, nextT, sexualHits);

// Every word list, from the subtitles: swears ("profanity"), God's name ("blasphemy")
// and sexual language ("sex").
export const profanitySegments = (cues: Cue[]): Seg[] => wordSegments(cues);
