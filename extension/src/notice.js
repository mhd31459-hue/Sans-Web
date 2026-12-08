// The notice at the start of every filtered showing.
//
// Under the Family Movie Act of 2005, the maker of filtering technology is protected from
// trademark claims only if the technology gives a clear and conspicuous notice, at the
// beginning of each performance, that it's altered from what the director or copyright
// holder intended (15 U.S.C. 1114(3)(B)). So this isn't a setting and can't be turned off.
import { mount } from "./report.js";

export const NOTICE_TITLE = "Filtered by Sans";
export const NOTICE_TEXT = "This showing is altered from the performance intended by the director or copyright holder. " +
  "Parts may be muted, skipped or blacked out.";
export const NOTICE_MS = 8000;

const LONG_S = 300;       // shorter videos on a title's page are trailers and ads
const GONE_MS = 10000;    // the player was closed this long: pressing Play again is a new showing

// Decides when the notice is due; no DOM, so it can be tested in Node. Call it every tick:
//   titleId   the title on the page, or null
//   video     { t, duration, playing } for the main video, or null
//   active    Sans is linked and the profile filters something
//   altering  Sans is about to mute, cover or skip right now
// The film or episode gets the notice as soon as it plays. A trailer or ad doesn't, unless
// Sans is about to alter it, and showing it there never uses up the film's own notice.
export function noticeGate() {
  let title = null, lastT = 0, goneAt = null;
  const shown = new Set();
  const newShowing = () => { shown.clear(); lastT = 0; };

  return ({ titleId, video, active, altering, now }) => {
    if (titleId !== title) { title = titleId; goneAt = null; newShowing(); }
    if (!titleId) return false;
    if (!video) { goneAt ??= now; return false; }
    if (goneAt !== null) { if (now - goneAt >= GONE_MS) newShowing(); goneAt = null; }

    const long = !(video.duration < LONG_S);
    if (long) {
      // Back at the start: watched again, or the next episode began under the same URL.
      if (video.t < 30 && lastT > 120) newShowing();
      lastT = video.t;
    }
    const kind = long ? "main" : "clip";
    if (!video.playing || shown.has(kind) || !(altering || (active && long))) return false;
    shown.add(kind);
    return true;
  };
}

export function showNotice(ms = NOTICE_MS) {
  document.getElementById("sans-notice")?.remove();
  const el = document.createElement("div");
  el.id = "sans-notice";
  el.setAttribute("role", "status");
  el.style.cssText = "position:fixed;left:50%;top:8%;right:auto;bottom:auto;margin:0;transform:translateX(-50%);" +
    "z-index:2147483647;box-sizing:border-box;width:min(680px,90vw);padding:18px 24px;text-align:center;pointer-events:none;" +
    "background:#121212;color:#fff;border:2px solid #e0ff00;border-radius:12px;box-shadow:0 8px 30px #000a;" +
    "font:18px/1.5 system-ui,sans-serif";
  const head = document.createElement("div");
  head.textContent = NOTICE_TITLE;
  head.style.cssText = "color:#e0ff00;font-weight:700;margin-bottom:4px";
  const body = document.createElement("div");
  body.textContent = NOTICE_TEXT;
  el.append(head, body);
  mount(el);
  // People go full screen just after pressing Play, which would put the player on top of
  // the notice. Put it back in front.
  const front = () => { el.remove(); mount(el); };
  document.addEventListener("fullscreenchange", front);
  setTimeout(() => { document.removeEventListener("fullscreenchange", front); el.remove(); }, ms);
}
