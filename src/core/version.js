// ==UserScript==
// @name         FlowLens version center
// @namespace    local.flowlens.version
// @version      2.1.2
// @description  FlowLens runtime version center.
// @match        *://*/*
// @run-at       document-start
// @noframes
// @grant        none
// ==/UserScript==

(() => {
  const VERSION = "2.1.2";
  window.__FlowLensVersion = Object.freeze({ name: "FlowLens", version: VERSION, channel: "stable", releaseDate: "2026-12-29", features: Object.freeze(["settings-modules", "reliable-slideshow", "video-auto-advance", "flj-park-feed", "x810114-fast-start", "x810114-directory", "gallery-locale-dedupe", "gallery-previews", "xchina-album-pagination", "visible-media-recovery", "compact-media-filter", "mobile-video-gestures"]), source: "src/core/version.js" });
  window.__FLOWLENS_VERSION__ = VERSION;
  window.__flowLensGetVersion = () => window.__FlowLensVersion;
})();
