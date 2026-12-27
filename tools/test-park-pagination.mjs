import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const core = fs.readFileSync(new URL("../src/core/flowlens-core.js", import.meta.url), "utf8");
const location = new URL("https://flj-park.com/?code=ABCDEF01");
const state = {
  active: true, images: [], imageIndexByKey: new Map(), highResByImage: new Map(), renderQueue: [],
  stage: { scrollHeight: 7000, scrollTop: 0, clientHeight: 800 }, collectionController: new AbortController()
};
const resources = [
  { name: location.origin + "/api/feed?code=ABCDEF01&sort=new&type=photo&lang=zh&q=test&offset=24" },
  { name: location.origin + "/api/feed?code=ABCDEF02&offset=0" }
];
const calls = [], timers = new Map();
let timerId = 0, fail = true, now = 100;
const document = { visibilityState: "visible", querySelector() { return null; } };
function row(i) {
  const selected = { image: "https://pbs.twimg.com/media/" + i + ".jpg?name=medium" };
  if (i % 3 === 0) selected.src = "https://video.twimg.com/clip/" + i + ".mp4";
  return { code: "ABCDEF01", media: [{ image: "https://site.test/unselected.jpg" }, selected], position: 1 };
}
const page = (start, end) => ({ total: 181, items: Array.from({length:end-start}, (_, i) => row(i+start)) });
const context = vm.createContext({
  state, document, location, URL, URLSearchParams, AbortController, Date: {now: () => now},
  performance: {getEntriesByType: () => resources},
  setTimeout(fn) {timers.set(++timerId, fn);return timerId;}, clearTimeout(id) {timers.delete(id);},
  absoluteUrl: value => value, keyForUrl: url => url,
  updateStatus() {}, renderImages() {}, scheduleTileMediaReconcile() {}, rememberMediaRatio() {},
  addImage(url) { state.images.push(url); state.imageIndexByKey.set(url, state.images.length - 1); return true; },
  fetch: async raw => {
    const url = new URL(raw);
    const start = Number(url.searchParams.get("offset"));
    calls.push(start);
    assert.equal(url.searchParams.get("code"), "ABCDEF01");
    assert.equal(url.searchParams.get("lang"), "zh");
    assert.equal(url.searchParams.get("q"), "test");
    if (start === 24 && fail) { fail = false; return { ok: false, status: 503 }; }
    return { ok: true, json: async () => page(start,Math.min(start+24,181)) };
  }
});
for (const name of ["IMAGE_EXT", "VIDEO_EXT"]) {
  vm.runInContext(core.match(new RegExp("  const " + name + " = [^\\n]+;"))[0],context);
}
for (const name of ["tileMediaRange","isVideoUrl","parkFeedEndpoint","parkVideoPairs","parseParkPage","appendParkPage","fetchParkPage","loadParkPage"]) {
  vm.runInContext(core.match(new RegExp("  (?:async )?function " + name + "\\([^]*?\\n  \\}"))[0],context);
}
const feed = state.parkFeed = {
  page: location.href, endpoint: context.parkFeedEndpoint(document), offset: 0, failures: 0, retryAt: 0,
  pending: new Map(), covers: new Set([row(0).media[1].image]), sources: new Map(), pageKeys: new Set()
};
const load = () => context.loadParkPage(feed);
await Promise.all([load(),load(),load()]);
await load();
assert.deepEqual(calls,[0],"catch up once, then wait for the user to approach the bottom");
state.stage.scrollTop = 3000; // 3,200 px left, outside the normal paging window
await load();
assert.deepEqual(calls,[0]);
state.lastStageScrollAt = now;
state.tileScrollVelocity = 4.5;
await Promise.all([load(),load()]);
assert.deepEqual(calls,[0,24],"fast scrolling requests the next page early and only once");
state.stage.scrollTop = 6000;
assert.equal(feed.offset,24);
assert.equal(timers.size,1);
now += 1000;
const retry = timers.get(state.galleryContinueTimer);
timers.clear();
await retry();
await new Promise(resolve => setImmediate(resolve));
assert.equal(feed.offset,48);
state.lightbox = {dataset:{active:"true"}};
await load();
state.lightbox.dataset.active = "false";
for(let i=0;i<10;i++) await Promise.all([load(),load()]);
assert.deepEqual(calls,[0,24,24,48,72,96,120,144,168]);
assert.equal(feed.done,true);
assert.equal(state.images.length,181);
assert.equal(state.imageIndexByKey.size,181);
assert.equal(state.expectedImages,181);
assert.equal(state.images[180],row(180).media[1].src);
assert.equal(state.highResByImage.get(state.images[179]), state.images[179].replace("medium","large"));
assert.equal(timers.size,0);
console.log("PASS FLJ parameters, viewport demand, single-flight retry, mixed media, final partial page and end stop");

const wrong = row(195);
wrong.code = "ABCDEF02";
assert.throws(()=>context.parseParkPage(feed,{items:[wrong]}),/作者/);
assert.throws(()=>context.parseParkPage(feed,page(24,48)),/重复/);
assert.equal(feed.offset,181);
context.appendParkPage(feed,context.parseParkPage(feed,{total:183,items:[row(180),row(181)]}));
assert.equal(state.images.length,182);
assert.equal(feed.offset,183);
feed.done = false;
let release;
context.fetch = async () => ({ok:true,json:()=>new Promise(resolve=>{release=resolve;})});
const late = load();
await new Promise(resolve=>setImmediate(resolve));
state.collectionController.abort();
state.parkFeed = null;
release(page(190,200));
await late;
assert.equal(state.images.length,182);
assert.equal(timers.size,0);
console.log("PASS FLJ author validation, replay guard, raw cursor across duplicates and cancelled late responses");
