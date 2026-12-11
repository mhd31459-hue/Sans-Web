# Sans-Web

Community content-filter maps for **Prime Video** and **Disney+**, applied by a browser
extension that mutes, skips, or covers scenes using the service's own player.

## The rule

Never touch the video. No capture, no download, no decryption, no saved copy. The
extension only does what a viewer can do: mute, seek, and put a panel over the player.
The database stores **facts** (start, end, category), never caption text or frames.

## How maps get made

| Category  | Source | Notes |
|-----------|--------|-------|
| profanity | caption lines, matched deterministically | word-level timing, padded for fast speech |
| sex, violence | Claude drafts from captions, SDH sound cues, uncaptioned gaps and the title | marked `draft` until people confirm |
| nudity    | Claude drafts, weakly; mostly community correction | captions rarely describe nudity |
| any       | **"Missed one" hotkey**: viewer presses **Alt/Option+M**, then 1 violence · 2 sex · 3 nudity · 4 language, then 1–3 strength | filtered at once locally and for everyone; `report` drafts merge and are tightened on the website |

Caption text is sent once to `draft-map`, used to draft timestamps, and discarded.
Reports store only the playhead time, category and strength.

## Strength (severity) and profiles

Every segment has a strength: 1 mild, 2 moderate, 3 strong (definitions in
`extension/src/profiles.js` → `RUBRIC`, shown wherever people rate).

- **Drafted** by the word lists (damn = 1; sh\*t, b\*tch, a\*\*hole… = 2; f-word, c-word = 3;
  and **blasphemy**, God's or Jesus's name as an exclamation, matched by phrase and context:
  "thank God" = 1, "oh my God" / "Jesus!" = 2, "goddamn" = 3; and **sexual language** in the
  sex category: "wiener", "get laid", "spread my legs" = 1, "blow job", "hard-on" = 2), by
  Claude for scenes, or by the viewer who reported it. The lists are `extension/src/words.js`,
  copied byte for byte to `supabase/functions/_shared/words.js` (a test checks). A word from
  the subtitles is always muted, even in a category the profile skips or covers.
- **Staying in step**: the map is drafted against the caption file at one offset, but the
  player's clock can move later (an ad break stitched into the timeline, drift, another viewer's
  starting point). Every on-screen caption is matched to the file, and the playhead is read on
  the map's clock (`offsetAt()` / `mapClock()` in `extension/src/captions-core.js`). Needs
  subtitles on; without them the map is used as is. Jumps of 2 s or more are logged to the console.
- **Family Movie Act notice**: whenever Sans may alter a showing, it says so for 8 seconds as
  the film starts (`extension/src/notice.js`, 15 U.S.C. 1114(3)(B)), and "cover" is plain
  black with nothing drawn over the picture (17 U.S.C. 110(11) protects making parts
  imperceptible, not adding content).
- **Rated** by people: on the website (Strength column) or in the player (Option/Alt+M → 6,
  offered for 20 s after Sans filters something; 0 = shouldn't be filtered). Once two or more
  people have rated it, the **median** replaces the drafted value (`severity_votes` trigger); `drafted_severity` keeps the original.
- **Reports** (Option/Alt+M): for Language and Blasphemy the video pauses and the last few
  subtitle lines are shown word by word; the viewer picks the word and only that word is muted
  (`wordSpan()` in `extension/src/report.js`). Without subtitles, they pick roughly when.
- **Votes** confirm a segment at net +2 and remove it at net −3 (`vote_status()`), so no
  single person decides for everyone.
- **Profiles** (Kids, Teens, Adults or custom) choose per category: allow / mute / cover / skip,
  and the weakest strength filtered. "Confirmed only" ignores unreviewed drafts. Pick the
  profile from the toolbar popup; edit there or at `#/account` on the website.
- Without an account, profiles live in the browser. Signing in on the website and linking the
  extension (a device token, `devices` table, `account` function) syncs them and enables
  rating from the player.

## Layout

- `extension/` — MV3 extension. `src/segments.js` is the pure decision logic (tested);
  `src/adapters/` hold per-service selectors (**unverified against the live sites**).
- `supabase/schema.sql` — titles, segments, votes, with row-level security.
- `supabase/functions/draft-map` — caption → draft segments (Claude).
- `supabase/functions/map` — map lookup for the extension.
- `supabase/functions/report` — "missed one" reports.
- `supabase/functions/account` — linked devices: profiles sync and in-player ratings.
- `docs/` — the website (GitHub Pages). `docs/profiles.js` is a copy of
  `extension/src/profiles.js`; a test keeps them identical.

## Run tests

    npm test

## Status

Non-commercial test. Not affiliated with Amazon or Disney. See the legal notes in
the project discussion: the main exposure is the services' terms of use, not copyright.
