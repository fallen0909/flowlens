import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const core = fs.readFileSync(new URL("../src/core/flowlens-core.js", import.meta.url), "utf8");
const source = core.slice(core.indexOf("  function takeVideoPreload("), core.indexOf("  function unloadVideoElement("));
const timers = new Map();
const requests = new Map();
const seen = [];
const state = {
  index: 0,
  images: ["current.mp4", "photo.jpg", "blocked.mp4", "next.mp4", "third.mp4", "fourth.mp4", "fifth.mp4", "sixth.mp4"],
  videoPreloads: new Map(),
  videoTimeByImage: new Map(),
  lightbox: {
    dataset: { active: "true" },
    appendChild(frame) { frame.isConnected = true; seen.push(["attach", frame]); }
  },
  root: {
    appendChild(video) { video.isConnected = true; seen.push(["stage", video]); }
  }
};
const context = {
  state, VIDEO_PRELOAD_AHEAD: 4, VIDEO_PRELOAD_CONCURRENCY: 2,
  document: { visibilityState: "visible" },
  navigator: { connection: { saveData: false } },
  window: { __flowLensMediaFilter: { reasonFor: url => url === "blocked.mp4" } },
  setTimeout(fn) { const id = Symbol(); timers.set(id, fn); return id; },
  clearTimeout(id) { timers.delete(id); },
  isVideoUrl: url => url.endsWith(".mp4"),
  mediaMatchesFilter: () => true,
  normalizeMediaUrl: url => url,
  keyForUrl: url => url,
  unloadVideoElement(video) { seen.push(["unload", video]); },
  pauseLightboxMedia() {},
  removeDirectLightboxMedia(except) { seen.push(["keep", except]); },
  ensureLightboxChrome() {},
  updateFavoriteButton() {},
  videoSizeFromUrl() {},
  updateLightboxZoomHint() {},
  installVideoGestures() {},
  showVideoLoading: () => null,
  playVideoTransition() {},
  videoSourceRequests: requests,
  setVideoSourceWithFallback(video, url) { requests.set(video, { autoplay: false }); seen.push(["load", url]); },
  armVideoSourceTimeout() {},
  requestVideoPlayback(video) { seen.push(["play", video]); }
};
vm.createContext(context);
vm.runInContext(source, context);
context.createLightboxVideoPlayer = url => {
  const listeners = new Map();
  const video = {
    dataset: {}, readyState: 0,
    addEventListener(type, handler) { listeners.set(type, [...(listeners.get(type) || []), handler]); },
    removeEventListener(type, handler) { listeners.set(type, (listeners.get(type) || []).filter(fn => fn !== handler)); },
    emit(type) { for (const fn of [...(listeners.get(type) || [])]) fn(); },
    remove() { seen.push(["remove", this]); }
  };
  return { url, frame: null, video };
};

const owner = {
  url: "current.mp4", preloadFailures: new Set(),
  upcoming: context.nextVideosForPreload("current.mp4"),
  video: {
    isConnected: true, readyState: 3, currentTime: 5, duration: 90,
    buffered: { length: 1, start: () => 0, end: () => 6 }
  }
};
state.lightboxVideoPlayer = owner;
assert.deepEqual(Array.from(owner.upcoming), ["next.mp4", "third.mp4", "fourth.mp4", "fifth.mp4"]);
context.preloadNextVideos(owner);
assert.equal(state.videoPreloads.size, 0, "reserve bandwidth when the current video has little buffered");
owner.video.readyState = 4;
context.navigator.connection.saveData = true;
context.preloadNextVideos(owner);
assert.equal(state.videoPreloads.size, 0);
context.navigator.connection.saveData = false;
context.preloadNextVideos(owner);
assert.deepEqual([...state.videoPreloads.keys()], ["next.mp4", "third.mp4"]);
const pending = state.videoPreloads.get("next.mp4");
pending.player.video.readyState = 4;
pending.player.video.emit("loadeddata");
assert.deepEqual([...state.videoPreloads.keys()], ["next.mp4", "third.mp4", "fourth.mp4"]);
const third = state.videoPreloads.get("third.mp4");
third.player.video.readyState = 4;
third.player.video.emit("canplay");
assert.deepEqual([...state.videoPreloads.keys()], ["next.mp4", "third.mp4", "fourth.mp4", "fifth.mp4"]);
assert.equal(timers.has(pending.timer), false, "ready buffers persist for long current clips");

const video = pending.player.video;
const frame = {
  isConnected: true, hidden: true, dataset: { xivWarm: "true" },
  remove() { seen.push(["remove", this]); }
};
pending.player.frame = frame;
state.index = 3;
context.setLightboxVideo("next.mp4");
assert.deepEqual([...state.videoPreloads.keys()], ["third.mp4", "fourth.mp4", "fifth.mp4"], "retain upcoming players after promotion");
assert.equal(frame.hidden, false);
assert.equal(frame.dataset.mediaUrl, "next.mp4");
assert(seen.some(([action, node]) => action === "keep" && node === frame));
assert(seen.some(([action, node]) => action === "play" && node === video));
assert(!seen.some(([action]) => action === "attach" || action === "unload"));
assert.equal(seen.filter(([action, url]) => action === "load" && url === "next.mp4").length, 1, "promotion must not assign a new source");
assert.equal(requests.get(video).autoplay, true);

const incomplete = state.videoPreloads.get("fourth.mp4");
const expire = timers.get(incomplete.timer);
timers.delete(incomplete.timer);
expire();
assert(!state.videoPreloads.has("fourth.mp4"));
assert(state.videoPreloads.has("sixth.mp4"), "a stalled preload must not block later clips");
assert(seen.some(([action, node]) => action === "unload" && node === incomplete.player.video));
context.clearVideoPreloads();
assert.equal(state.videoPreloads.size, 0);
assert.equal(timers.size, 0);
state.index = 1;
state.lightboxVideoPlayer = null;
const runPhotoTimer = () => {
  const fn = timers.get(state.mediaPreloadTimer);
  timers.delete(state.mediaPreloadTimer);
  fn();
};
context.preloadVideoAfterPhoto(1);
state.lightbox.dataset.openToken = "changed";
runPhotoTimer();
assert.equal(state.videoPreloads.size, 0, "a rapid swipe cancels the old prediction");
context.navigator.connection.saveData = true;
context.preloadVideoAfterPhoto(1);
assert.equal(timers.size, 0);
context.navigator.connection.saveData = false;
context.preloadVideoAfterPhoto(1);
runPhotoTimer();
assert.deepEqual([...state.videoPreloads.keys()], ["next.mp4"], "warm one eligible clip while looking at a photo");
context.clearVideoPreloads();

state.index = 0;
state.lightboxVideoPlayer = owner;
owner.upcoming = ["next.mp4"];
requests.set(owner.video, { mobile: true });
owner.video.buffered.end = () => 8;
context.preloadNextVideos(owner);
assert.equal(state.videoPreloads.size, 0, "a mobile long clip needs more than 3 seconds even at readyState 4");
owner.video.buffered.end = () => 11;
context.preloadNextVideos(owner);
assert.equal(state.videoPreloads.size, 1);
context.clearVideoPreloads();
assert.equal(timers.size, 0);
console.log("PASS photo lookahead, long mobile video priority, in-place promotion, filtering and timeout cleanup");

vm.runInContext(core.slice(core.indexOf("  function clearGridVideoIntent("), core.indexOf("  function takeVideoPreload(")), context);
Object.assign(state, {active:true, xProfiles:{}, lightboxVideoPlayer:null, settings:{videoPreview:true}});
state.lightbox.dataset.active = "false";
context.videoSourceCandidates = url => [url, url + "?fallback"];
const tileFor = url => ({dataset:{url}, isConnected:true, querySelector:()=>true});
const first = tileFor("first.mp4"), second = tileFor("second.mp4");
const plan = () => context.planGridVideo([], [{tile:first}, {tile:second}], {top:0,bottom:800}, {});
const flushIntent = () => {
  const timer = state.gridVideoIntent.timer;
  const run = timers.get(timer);
  timers.delete(timer);
  run();
};
plan();
const initialTimer = state.gridVideoIntent.timer;
plan();
assert.equal(state.gridVideoIntent.timer, initialTimer);
flushIntent();
assert.deepEqual([...state.videoPreloads.keys()], ["first.mp4"]);
context.queueGridVideoIntent({type:"pointerdown", pointerType:"touch", button:0, target:{closest:()=>second}});
assert.deepEqual([...state.videoPreloads.keys()], ["second.mp4"]);
const staged = state.videoPreloads.get("second.mp4").player;
staged.video.readyState = 2;
staged.video.emit("loadeddata");
assert.equal(staged.video.preload, "metadata");
context.clearGridVideoIntent("second.mp4");
assert.equal(context.takeVideoPreload("second.mp4"), staged);
plan();
context.clearVideoPreloads();
assert.equal(timers.size, 0);
for (const connection of [{saveData:true}, {effectiveType:"3g"}, {effectiveType:"slow-2g"}]) {
  context.navigator.connection = connection;
  plan();
  assert.equal(state.gridVideoIntent, null);
}
context.navigator.connection = {};
state.settings.videoPreview = false;
plan();
assert.equal(state.gridVideoIntent, null);
console.log("PASS one grid player, stable prediction, touch takeover, promotion, teardown and data limits");
