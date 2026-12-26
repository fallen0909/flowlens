import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const core = fs.readFileSync(new URL("../src/core/flowlens-core.js", import.meta.url), "utf8");
const extract = name => core.match(new RegExp("  (?:async )?function " + name + "\\([^]*?\\n  \\}"))[0];

const box = {
  dataset: { active: "true", zoom: "actual" }, clientWidth: 400, clientHeight: 800,
  scrollLeft: 250, scrollTop: 200, querySelector: () => media
};
const media = {
  naturalWidth: 1800, isConnected: true, style: { setProperty(key, value) { this[key] = parseFloat(value); } },
  getBoundingClientRect() {
    return { left: -box.scrollLeft, top: -box.scrollTop,
      width: this.style["--xiv-actual-width"] || 900, height: this.style["--xiv-actual-height"] || 1350 };
  }
};
const state = { lightbox: box };
const ctx = vm.createContext({ state, claimEvent() {}, toggleLightboxZoom() { box.dataset.zoom = "fit"; } });
vm.runInContext(["beginImagePinch", "moveImagePinch", "onLightboxPointerDown", "onLightboxPointerMove", "endLightboxDrag"].map(extract).join("\n"), ctx);
const touch = (pointerId, clientX) => ({ pointerId, clientX, clientY: 400, button: 0, pointerType: "touch", target: media });
ctx.onLightboxPointerDown(touch(1, 150));
ctx.onLightboxPointerDown(touch(2, 250));
ctx.onLightboxPointerMove(touch(1, 100));
ctx.onLightboxPointerMove(touch(2, 300));
assert.equal(media.getBoundingClientRect().width, 1800);
assert.equal(box.scrollLeft, 700);
assert.equal(box.scrollTop, 800);
ctx.endLightboxDrag(touch(1, 100));
ctx.onLightboxPointerMove(touch(2, 250));
assert.equal(box.scrollLeft, 750, "the remaining finger pans without jumping");
ctx.onLightboxPointerDown(touch(3, 50));
ctx.onLightboxPointerMove(touch(3, 240));
assert.equal(media.getBoundingClientRect().width, 400);
ctx.endLightboxDrag(touch(3, 240));
ctx.endLightboxDrag(touch(2, 250));
assert.equal(box.dataset.zoom, "fit");
assert.equal(state.lightboxPinch, null);
assert.equal(state.lightboxSwipe, null);
assert(state.lightboxSuppressClickUntil > Date.now());
console.log("PASS pinch anchor, one-finger continuation, fit clamp and swipe suppression");
