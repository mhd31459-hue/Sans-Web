// Content script: finds the service's own <video>, fetches the community map for this
// title, and applies it by MUTING, SEEKING, or COVERING the player — the same controls
// a viewer has. It never reads, captures, copies, or decrypts the video.
import { decide, prepare, actionFor, DEFAULT_PREFS } from "./segments.js";
import { parseTTML, parseVTT, looksLikeCaptions, estimateOffset, offsetReader, offsetAt, mapClock } from "./captions-core.js";
import { prime } from "./adapters/prime.js";
import { disney } from "./adapters/disney.js";
import { netflix } from "./adapters/netflix.js";
import { API } from "./config.js";
import { installReportHotkey, reportSegment, toast, fmt } from "./report.js";
import { activeSettings, refresh as refreshAccount, rate, deviceToken, noteRefusal } from "./account.js";
import { noticeGate, showNotice } from "./notice.js";
import { CATEGORIES, LABELS, STRENGTH } from "./profiles.js";

// The config ships with a placeholder. Until it's replaced, make NO network requests —
// otherwise caption text gets posted to an address nobody controls.
const API_READY = !/YOUR-PROJECT/i.test(API);

const adapter = [prime, disney, netflix].find(a => a.matches(location));
const state = {
  raw: [],            // the title's map as the server sent it (with ids, severity, status)
  mine: [],           // this viewer's own reports this visit, applied whatever the profile
  segments: [],       // what the active profile filters: prepare(raw + mine, prefs)
  prefs: DEFAULT_PREFS, cues: [], titleId: null, cover: null, weMuted: false,
  lastFiltered: null, // { category, action, start, end, at } for "rate what it just filtered"
  track: [],          // cues from the caption FILE, on the file's clock
  offset: null,       // player time − file time, measured from on-screen captions
  align: null,        // last alignment result, for debugging
  sentUpTo: 0,        // how many track cues have been sent
  // Staying in step for the whole film (see "Keeping in step" in captions-core.js):
  samples: [],        // { t, d } offset readings from on-screen captions, sorted by t
  sampled: 0,         // how many of state.cues have been read for them
  reader: null,       // offsetReader for the current caption file
  mapOffset: null,    // the offset the map's words were drafted with (mapClock)
  mapKey: "",         // what mapOffset was worked out from
  shift: 0,           // player clock − map clock right now (0 when in step)
  active: false,      // linked, approved, and the server answered for this title
};
window.__sansDebug = state;

function mainVideo() {
  // Services often keep several <video> elements (trailers, ads). Use the largest PLAYING
  // one, so a paused ad or preview player left in the page never stands in for the film.
  const playing = (v) => (v.paused || v.ended ? 0 : 1);
  return [...document.querySelectorAll("video")]
    .filter(v => v.readyState > 0)
    .sort((a, b) => playing(b) - playing(a) || b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || null;
}

// Where the playhead is on the MAP's clock. The map was drafted against the caption file
// at one offset; the player may now be ahead or behind it (an ad break, drift, another
// viewer's starting point), and on-screen captions say by how much. Without subtitles on,
// there's nothing to measure, so the map is used as it is.
function shiftAt(t) {
  const base = state.mapOffset ?? state.offset;
  if (base === null) return 0;
  const live = offsetAt(state.samples, t) ?? state.offset;
  const shift = live === null ? 0 : live - base;
  return Math.abs(shift) < 0.4 ? 0 : shift;     // ignore reading jitter
}
function mapNow() {
  const v = mainVideo();
  return v ? v.currentTime - state.shift : 0;
}

function ensureCover() {
  if (state.cover?.isConnected) return state.cover;
  const host = adapter.playerContainer() || document.body;
  const el = document.createElement("div");
  // Plain black, deliberately with no text or image. The Family Movie Act protects making
  // parts of a film imperceptible, not adding content over it (17 U.S.C. 110(11)). The
  // notice at the start (notice.js) tells viewers the screen may go black.
  el.style.cssText = "position:absolute;inset:0;background:#000;z-index:2147483646;display:none;pointer-events:none";
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  host.appendChild(el);
  return (state.cover = el);
}

// Recompute what the active profile filters. Called when the map or the profile changes.
function applyMap(serverSegments) {
  if (serverSegments) { state.raw = serverSegments; state.mapKey = ""; }
  state.segments = prepare([...state.raw, ...state.mine], state.prefs);
}

function noteFiltered(t) {
  const s = state.segments.find(x => t >= x.start && t < x.end);
  if (!s) return;
  const action = actionFor(state.prefs, s);
  state.lastFiltered = { category: s.category, action, start: s.start, end: s.end, at: Date.now() };
}

const noticeDue = noticeGate();
function tick() {
  const v = mainVideo();
  if (v) {
    const shift = shiftAt(v.currentTime);
    if (Math.abs(shift - state.shift) > 2)
      console.info(`Sans: subtitles moved ${(shift - state.shift).toFixed(1)}s at ${fmt(v.currentTime)} (ad break or drift); filtering follows them.`);
    state.shift = shift;
  }
  const t = v ? v.currentTime - state.shift : -1;     // on the map's clock
  const { mute, cover, skipTo } = decide(t, state.segments, state.prefs);
  const altering = mute || cover || skipTo !== null;
  // Before anything is altered: the required notice at the start of the showing.
  if (noticeDue({
    titleId: state.titleId, altering, now: Date.now(),
    video: v && { t: v.currentTime, duration: v.duration, playing: !v.paused && !document.hidden },
    active: state.active && CATEGORIES.some(c => state.prefs[c]?.action !== "off"),
  })) showNotice();
  if (!v) return;
  if (altering) noteFiltered(t);
  const to = skipTo === null ? null : skipTo + state.shift;    // back on the player's clock
  if (to !== null && to > v.currentTime + 0.05) {
    if (adapter.seekViaPage) {
      // Ask the page-context script to seek with the service's own player API; don't
      // re-ask every tick while the seek is in flight.
      if (state.pendingSeek !== to || Date.now() - state.pendingSeekAt > 1500) {
        state.pendingSeek = to; state.pendingSeekAt = Date.now();
        window.postMessage({ __sansSeek: true, to }, location.origin);
      }
    } else v.currentTime = to;
    return;
  }
  // Only undo a mute WE applied — never unmute a viewer who muted themselves.
  if (mute && !v.muted) { v.muted = true; state.weMuted = true; }
  else if (!mute && state.weMuted) { v.muted = false; state.weMuted = false; }
  if (cover) ensureCover().style.display = "block";
  else if (state.cover) state.cover.style.display = "none";
}

// ── Caption collection for AI drafting ──────────────────────────────────────
// Caption lines are what the service already shows the viewer. We record the line and
// the playhead time; the text is sent once for AI drafting and is NOT stored server-side.
function watchCaptions() {
  let last = "";
  new MutationObserver(() => {
    // innerText, not textContent: captions wrap onto two lines, and textContent drops the
    // break — observed on Prime as "passinghas", "armiesacross". A word fused to its
    // neighbour defeats the profanity matcher's word boundaries, so a swear word at a
    // line end would slip through.
    const text = [...document.querySelectorAll(adapter.captionSelector)]
      .map(n => n.innerText).join(" ").replace(/\s+/g, " ").trim();
    const v = mainVideo();
    if (!text || text === last || !v) return;
    last = text;
    state.cues.push({ t: +v.currentTime.toFixed(2), text });
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
}

// ── Invite-only ─────────────────────────────────────────────────────────────
// Sans does nothing until this browser is linked to an approved account: no map is
// fetched, no captions are sent, nothing is filtered. Say so once per title.
const LOCKED = {
  signin: "Sans is off. Sign in on the Sans website and link this browser to turn it on (click the Sans icon).",
  approval: "Sans is off: this account isn't approved yet. Sans is invite-only for now.",
};
function locked(why) {
  if (state.locked === why) return;
  state.locked = why;
  toast(LOCKED[why], 7000);
}
// The device header for every request, or null (and a notice) when not linked.
async function auth() {
  const token = await deviceToken();
  if (!token) { locked("signin"); return null; }
  return { "x-sans-device": token };
}
// 401: unlinked on the website; 403: the account isn't (or is no longer) approved.
async function refused(r) {
  if (r.status !== 401 && r.status !== 403) return false;
  state.active = false;
  applyMap([]);
  // 401 forgets the link; that storage change reloads the map, which shows the notice.
  if (r.status === 401) await noteRefusal(401);
  else locked("approval");
  return true;
}

async function loadMap() {
  state.mine = []; state.lastFiltered = null; state.locked = null; state.active = false;
  applyMap([]);
  state.titleId = adapter.titleId(location);
  if (!state.titleId || !API_READY) return;
  const headers = await auth();
  if (!headers) return;
  try {
    const r = await fetch(`${API}/map?service=${adapter.name}&title=${encodeURIComponent(state.titleId)}`, { headers });
    if (await refused(r)) return;
    if (r.ok) { applyMap((await r.json()).segments || []); state.active = true; }
  } catch { /* offline / no map yet — play unfiltered */ }
}

// Netflix's tab title is just "Netflix", so adapters can read the name from the player.
// A bare service name is sent as "" so the server keeps any real name it already has.
function titleName() {
  const fromPlayer = adapter.titleName?.();
  const name = (fromPlayer || document.title).replace(/^Watch\s+/i, "").replace(/^(Prime Video|Disney\+|Netflix):\s*/i, "")
    .replace(/\s*[|–-]\s*(Prime Video|Disney\+|Netflix).*$/i, "").trim().slice(0, 200);
  return /^(netflix|prime video|disney\+|amazon\.com)?$/i.test(name) ? "" : name;
}

// Send cues (already on the PLAYER's clock) and apply the map the server returns.
// One request at a time, and after a 429 (server rate limit) wait before trying again
// rather than retrying on every 3-second sync.
let sending = false, backoffUntil = 0;
async function sendCues(cues) {
  if (!API_READY || !state.titleId || !cues.length || sending || Date.now() < backoffUntil || state.locked) return false;
  const headers = await auth();
  if (!headers) return false;
  sending = true;
  try {
    const r = await fetch(`${API}/draft-map`, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ service: adapter.name, title: state.titleId, name: titleName(), cues }),
    });
    if (await refused(r)) return false;
    if (r.status === 429 || r.status === 503) {
      backoffUntil = Date.now() + 1000 * (+r.headers.get("Retry-After") || 60);
      return false;
    }
    if (!r.ok) return false;
    const body = await r.json();
    if (Array.isArray(body.segments)) { applyMap(body.segments); state.active = true; }
    return true;
  } catch { return false; } finally { sending = false; }
}

// ── Caption FILE capture (reads ahead, so profanity is muted before it's spoken) ──
window.addEventListener("message", (e) => {
  if (e.origin !== location.origin) return;
  // Catcher diagnostics, keyed by frame, so __sansDebug.intercept shows every frame's view.
  if (e.data?.__sansDiag) { (state.intercept ??= {})[e.data.diag.frame] = e.data.diag; return; }
  // Accept from this page or its same-origin frames (Prime's player may be in an iframe).
  if (!e.data?.__sansCaptions) return;
  const kind = looksLikeCaptions(e.data.text);
  if (!kind) return;
  const fresh = kind === "ttml" ? parseTTML(e.data.text) : parseVTT(e.data.text);
  const seen = new Set(state.track.map(c => c.start.toFixed(2) + c.text));
  for (const c of fresh) if (!seen.has(c.start.toFixed(2) + c.text)) state.track.push(c);
  state.track.sort((a, b) => a.start - b.start);
  state.reader = null; state.samples = []; state.sampled = 0; state.mapKey = "";
  syncTrack();
});

// Once the file's clock is aligned to the player's, send any not-yet-sent cues.
// Nothing is sent unaligned: a wrong offset would put every mute in the wrong place.
async function syncTrack() {
  if (!state.track.length) return;
  if (state.offset === null) {
    state.align = estimateOffset(state.cues, state.track);
    if (state.align.offset === null) return;
    state.offset = state.align.offset;
    state.sentUpTo = 0;
  }
  keepInStep();
  const batch = state.track.slice(state.sentUpTo).map(c => ({
    t: +(c.start + state.offset).toFixed(2), end: +(c.end + state.offset).toFixed(2), text: c.text,
  }));
  if (batch.length && await sendCues(batch)) state.sentUpTo = state.track.length;
}

// Read every new on-screen caption against the file, and work out the map's clock once
// per map and file. Runs every 3 s with syncTrack.
function keepInStep() {
  state.reader ??= offsetReader(state.track);
  let unsorted = false;
  for (; state.sampled < state.cues.length; state.sampled++) {
    const r = state.reader(state.cues[state.sampled]);
    if (!r) continue;
    if (state.samples.length && r.t < state.samples[state.samples.length - 1].t) unsorted = true;
    state.samples.push(r);
  }
  if (unsorted) state.samples.sort((a, b) => a.t - b.t);
  const key = `${state.raw.length}:${state.track.length}`;
  if (state.mapKey !== key) { state.mapKey = key; state.mapOffset = mapClock(state.track, state.raw); }
}

// ── "Missed one" report (Alt/Option+M, then the category, then how strong) ──
// Applied locally first, so a scene that's still playing is skipped right now and a
// rewind into it is filtered, then sent so the next viewer gets it too.
// span: the exact word or moment the viewer picked (language and blasphemy), if any.
async function report(category, severity, span = null) {
  const v = mainVideo();
  if (!v || !state.titleId) { toast("Sans: no title found on this page."); return; }
  const headers = await auth();
  if (!headers) return;
  const t = v.currentTime - state.shift;     // on the map's clock, like everything in it
  state.mine.push(reportSegment(t, category, severity, span));
  applyMap();
  if (!API_READY) return;
  try {
    const r = await fetch(`${API}/report`, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ service: adapter.name, title: state.titleId, name: titleName(), t: +t.toFixed(2), category, severity,
        ...(span ? { start: span.start, end: span.end } : {}) }),
    });
    if (await refused(r)) { state.mine = []; applyMap([]); return; }
    if (!r.ok) throw new Error(String(r.status));
    const body = await r.json();
    if (Array.isArray(body.segments)) applyMap(body.segments);
    toast(`Sans: reported ${STRENGTH[severity].toLowerCase()} ${LABELS[category].toLowerCase()} at ${fmt(span ? span.start : t)}. Thanks, it's filtered for everyone now.`);
  } catch (err) {
    toast(`Sans: filtered here, but the report didn't send (${err.message}).`);
  }
}

// Rate what Sans just filtered: its strength (1–3), or 0 = it shouldn't be filtered.
// Needs a linked account, so one person can't flood ratings anonymously.
async function rateRecent(r, severity) {
  const ids = state.raw.filter(s => s.id && s.category === r.category && s.start < r.end && s.end > r.start).map(s => s.id);
  if (!ids.length) { toast("Sans: that was your own report, so there's nothing to rate yet."); return; }
  try {
    await rate(ids.slice(0, 10), severity);
  } catch (err) {
    toast(err.message === "not linked"
      ? "Sans: to rate scenes, sign in on the Sans website (click the Sans icon → Sign in)."
      : `Sans: rating didn't send (${err.message}).`, 5000);
    return;
  }
  // Apply the viewer's own rating here at once. For everyone else it changes only once
  // others agree (strength: 2+ ratings; removal: net -3 votes; see the votes migration).
  state.raw = severity
    ? state.raw.map(s => ids.includes(s.id) ? { ...s, severity } : s)
    : state.raw.filter(s => !ids.includes(s.id));
  applyMap();
  toast(severity
    ? `Sans: rated ${STRENGTH[severity].toLowerCase()}. Thanks. It changes for everyone once another viewer agrees.`
    : "Sans: unfiltered for you. It's removed for everyone once a few more viewers agree.", 5000);
}

// The last few subtitle lines before the playhead, on the MAP's clock (now = mapNow()), for
// picking the exact word that slipped through. The caption FILE once aligned (exact start
// and end), else the lines read off the screen (end = the next line, capped).
function recentLines(now, back = 25, max = 6) {
  let ls;
  const base = state.mapOffset ?? state.offset;
  if (base !== null && state.track.length)
    ls = state.track.map(c => ({ start: c.start + base, end: c.end + base, text: c.text }));
  else ls = state.cues.map((c, i) => ({ start: c.t, end: Math.min(state.cues[i + 1]?.t ?? c.t + 3, c.t + 4), text: c.text }));
  return ls.filter(l => l.start <= now + 0.5 && l.end >= now - back).slice(-max);
}

// Pause for the word picker; the returned function plays again only if it was playing.
function hold() {
  const v = mainVideo();
  if (!v || v.paused) return () => {};
  v.pause();
  return () => { mainVideo()?.play().catch(() => {}); };
}

// Fallback when no caption file was caught: send what was read off the screen.
async function submitScreenCues() {
  if (state.track.length || state.cues.length < 30) return;
  if (await sendCues(state.cues.slice())) state.cues = [];
}

if (adapter) {
  // Who's watching: the popup's active profile. Changes apply mid-title.
  const loadProfile = async () => { state.prefs = await activeSettings(); applyMap(); };
  loadProfile();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes.profiles || changes.activeProfile)) loadProfile();
    // Linked (or unlinked) on the website while this tab was open: start (or stop) at once.
    if (area === "local" && changes.account) loadMap();
  });
  refreshAccount().catch(() => { /* offline or not linked: use the cached profiles */ });
  loadMap();
  watchCaptions();
  const hotkey = installReportHotkey({
    onReport: report,
    onRate: rateRecent,
    // Offer "rate it" for 20s after something was filtered.
    recent: () => state.lastFiltered && Date.now() - state.lastFiltered.at < 20000 ? state.lastFiltered : null,
    lines: () => recentLines(mapNow()),
    now: mapNow,
    hold,
    blocked: () => state.locked ? LOCKED[state.locked] : null,
  });
  // The browser-level shortcut (manifest "commands" → background.js) arrives as a message.
  chrome.runtime.onMessage?.addListener((msg) => { if (msg?.sansReport) hotkey.toggle(); });
  setInterval(tick, 100);                 // 100ms: fine enough for mute/skip boundaries
  setInterval(syncTrack, 3000);            // alignment improves as on-screen captions arrive
  setInterval(submitScreenCues, 120000);
  // Both services navigate client-side with pushState, which fires no event. Poll the
  // URL; on a title change, reload the map and DROP collected captions so one title's
  // captions never end up drafting another title's map.
  let lastHref = location.href;
  setInterval(() => {
    if (location.href === lastHref) return;
    lastHref = location.href;
    const next = adapter.titleId(location);
    if (next !== state.titleId) {
      Object.assign(state, { cues: [], track: [], offset: null, align: null, sentUpTo: 0,
        samples: [], sampled: 0, reader: null, mapOffset: null, mapKey: "", shift: 0 });
      loadMap();
    }
  }, 500);
}
