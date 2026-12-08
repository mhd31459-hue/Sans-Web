import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { noticeGate, NOTICE_TEXT } from "../extension/src/notice.js";

const film = (t, playing = true) => ({ t, duration: 7500, playing });
const trailer = (t, playing = true) => ({ t, duration: 120, playing });
// A gate with sensible defaults; each call overrides what matters to the test.
const gate = () => {
  const due = noticeGate();
  return (o) => due({ titleId: "A", video: film(0), active: true, altering: false, now: 0, ...o });
};

test("shown once as the film starts playing, not while it's paused", () => {
  const due = gate();
  assert.equal(due({ video: film(0, false) }), false);
  assert.equal(due({ video: film(0.1) }), true);
  assert.equal(due({ video: film(0.2) }), false);
  assert.equal(due({ video: film(3000), altering: true }), false);
});

test("shown when resuming partway through", () => {
  assert.equal(gate()({ video: film(2400) }), true);
});

test("a trailer or ad doesn't use up the film's notice", () => {
  const due = gate();
  assert.equal(due({ video: trailer(1) }), false);
  assert.equal(due({ video: trailer(5), altering: true }), true);    // about to be altered: say so
  assert.equal(due({ video: film(0) }), true);
  assert.equal(due({ video: trailer(1), altering: true }), false);   // mid-film ad
  assert.equal(due({ video: film(900) }), false);                    // back from the ad
});

test("each showing gets its own notice", () => {
  const due = gate();
  assert.equal(due({ video: film(0) }), true);
  assert.equal(due({ titleId: "B", video: film(0) }), true);         // another title
  assert.equal(due({ titleId: "B", video: film(5000) }), false);
  assert.equal(due({ titleId: "B", video: film(1) }), true);         // from the start again, or the next episode
  assert.equal(due({ titleId: null, video: null }), false);
  assert.equal(due({ titleId: "B", video: film(50) }), true);        // left the player and came back
});

test("closing the player ends the showing; a brief gap doesn't", () => {
  const due = gate();
  assert.equal(due({ video: film(600), now: 0 }), true);
  assert.equal(due({ video: null, now: 1000 }), false);
  assert.equal(due({ video: film(601), now: 3000 }), false);
  assert.equal(due({ video: null, now: 4000 }), false);
  assert.equal(due({ video: film(602), now: 20000 }), true);
});

test("not shown when Sans is off, but always before something is altered", () => {
  const due = gate();
  assert.equal(due({ active: false }), false);
  assert.equal(due({ active: false, altering: true }), true);
});

test("the notice says what the law requires, and the cover adds nothing to the picture", () => {
  assert.match(NOTICE_TEXT, /altered from the performance intended by the director or copyright holder/);
  const src = readFileSync(new URL("../extension/src/content.js", import.meta.url), "utf8");
  const cover = src.slice(src.indexOf("function ensureCover"), src.indexOf("// Recompute what"));
  assert.doesNotMatch(cover, /textContent|innerHTML|innerText|background-image/);
});
