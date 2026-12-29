import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const core = fs.readFileSync(new URL("../src/core/flowlens-core.js", import.meta.url), "utf8");
const ui = fs.readFileSync(new URL("../src/ui/interface.js", import.meta.url), "utf8");
assert.doesNotMatch(core + ui, /xiv-native-play|openProfileNativePlayer|nativePlayer|用原站方式播放/);
assert.match(core, /#xiv-root #xiv-grid \.xiv-tile > :is\(img, video\) \{\s+background: transparent !important/);
assert.match(core, /#xiv-root #xiv-grid \.xiv-tile:has\(> img, > video\) \{ background: transparent/);

const url = "https://video-cf.twimg.com/a/b.mp4?tag=29&key=A%2FB";
const alt = url.replace("video-cf.", "video.");
function setup() {
  let now = 1000, id = 0;
  const timers = new Map(), activations = [], children = new Set();
  const parentNode = {appendChild(video) {video.isConnected = true; children.add(video);}};
  function makeVideo() {
    const video = new EventTarget();
    return Object.assign(video, {
      dataset: {}, readyState: 0, isConnected: false, parentNode,
      style: {removeProperty(name) {delete this[name];}},
      load() {}, remove() {this.isConnected = false;children.delete(this);}
    });
  }
  const primary = makeVideo();
  parentNode.appendChild(primary);
  const player = {url, frame: {}, video: primary};
  const state = {lightboxVideoPlayer: player};
  const context = vm.createContext({
    state, location: new URL("https://x.810114.xyz/Example"), document: {visibilityState: "visible"},
    navigator: {connection: {}}, Date: {now: () => now},
    window: {setTimeout(fn, delay) {timers.set(++id, {fn, delay});return id;}},
    clearTimeout: i => timers.delete(i),
    videoSourceCandidates: () => [url, alt], requestVideoPlayback() {}, showVideoLoading() {},
    activateLightboxVideo(p) {activations.push(p.video);}, createVideoElement: makeVideo,
    unloadVideoElement(video) {requests.get(video)?.backup?.cancel();requests.delete(video);}
  });
  vm.runInContext(core.slice(core.indexOf("  const videoSourceRequests"),core.indexOf("  const videoPlayRequests")),context);
  const requests = vm.runInContext("videoSourceRequests",context);
  function tick() {
    const [key, task] = [...timers].sort((a,b) => a[1].delay - b[1].delay)[0];
    timers.delete(key);now += task.delay;task.fn();
  }
  return {context, children, primary, player, requests, activations, tick, timers,
    start: () => context.setVideoSourceWithFallback(primary,url,true)};
}

{
  const {context, primary, tick, timers} = setup();
  primary.dataset.previewLoading = "true";
  context.setVideoSourceWithFallback(primary,url,false);
  assert.equal([...timers.values()][0].delay,3200);
  tick();
  assert.equal(primary.src,alt);
}
{
  const {start, primary, player, requests, activations, children, tick} = setup();
  start();tick();
  const spare = [...children][1];
  assert.equal(spare.src, alt);
  assert.equal(primary.src, url);
  assert.equal(activations.length, 0);
  spare.readyState = 2;
  spare.dispatchEvent(new Event("loadeddata"));
  assert.deepEqual(activations,[spare]);
  assert.equal(player.video, spare);
  assert.equal(children.size, 1);
  assert.equal(requests.get(spare).index, 1);
  assert(!requests.has(primary));
}
{
  const {start,primary,context,children,activations,tick} = setup();
  start();tick();
  const spare = [...children][1];
  context.state.lightboxVideoPlayer = null;
  spare.dispatchEvent(new Event("loadeddata"));
  assert.equal(activations.length, 0);
  assert.deepEqual([...children],[primary]);
}
{
  const {start,primary,children,tick,requests} = setup();
  start();
  requests.get(primary).progressAt = 1900;
  tick();
  assert.equal(children.size, 1);
  primary.readyState = 2;
  tick();
  assert.equal(children.size, 1);
}
{
  const {start,context,timers} = setup();
  context.navigator.connection.saveData = true;
  start();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].delay, 8000);
}
{
  const {context, start, primary, requests, timers} = setup();
  context.window.innerWidth = 390;
  context.navigator.connection.saveData = true;
  start();
  const request = requests.get(primary);
  let now = request.startedAt;
  context.Date.now = () => now;
  for (let i = 0; i < 6; i++) {
    const id = Number(primary.dataset.loadTimer);
    const timer = timers.get(id);
    timers.delete(id);
    now += timer.delay;
    request.progressAt = now - 500;
    timer.fn();
    assert.equal(request.index, 0, "ongoing mobile transfer must survive the old 30s deadline");
  }
  now += 16000;
  timers.get(Number(primary.dataset.loadTimer)).fn();
  assert.equal(request.index, 1, "an actual stall still switches source");
}
{
  const {context, start, primary, requests} = setup();
  context.window.innerWidth = 390;
  context.videoSourceCandidates = () => [url];
  context.updateStatus = () => {};
  start();
  primary.currentTime = 92.3;
  primary.dataset.played = "true";
  primary.error = {code: 2};
  assert.equal(context.advanceVideoSource(primary), true);
  const request = requests.get(primary);
  assert.equal(request.resumeAt, 92.3);
  assert.equal(primary.dataset.sourceAttempt, "2");
  assert.equal(context.advanceVideoSource(primary), false, "network retry is bounded");
  assert.equal(primary.dataset.flSourceFailed, "true");
}
console.log("PASS mobile startup progress, range interruption, first-frame fallback, cancellation and data saver");
