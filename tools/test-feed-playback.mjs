import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const code = fs.readFileSync(new URL("../src/core/flowlens-core.js", import.meta.url), "utf8");
const state = { images: [], imageIndexByKey: new Map() };
const page = new URL("https://x.810114.xyz/Example");
const calls = [];
const context = vm.createContext({
  state, location: page, URL, Date, AbortController, setTimeout, clearTimeout,
  keyForUrl: url => url, absoluteUrl: (url, base) => new URL(url, base).href,
  isFavoriteImageUrl: () => true, siteAlbumOriginalImageUrl: url => url,
  isBlockedPromoItem: () => false, updateStatus() {}, renderImages() {},
  addImage(url) { state.images.push(url); state.imageIndexByKey.set(url, state.images.length - 1); return true; },
  openLightbox: index => calls.push(index),
  imageDimensions: async url => { throw new Error("unrelated probe: " + url); }
});
for (const name of ["VIDEO_EXT", "MEDIA_EXT", "IMAGE_EXT"]) {
  vm.runInContext(code.match(new RegExp("  const " + name + " = [^\\n]+;"))[0], context);
}
for (const name of ["isVideoUrl", "x810114MediaUrl", "normalizeX810114VideoUrl", "normalizeX810114ImageUrl",
  "x810114ProfileName", "x810114PosterUrl", "videoSourceCandidates", "fetchX810114ProfileData",
  "applyX810114ProfileData", "parkVideoPairs", "openSelectedTile", "samePhotoVariant", "chooseLargestImage"]) {
  vm.runInContext(code.match(new RegExp("  (?:async )?function " + name + "\\([^]*?\\n  \\}"))[0], context);
}

const poster = "https://pbs.twimg.com/cover/a.jpg?format=jpg&name=orig";
const raw = "https://video.twimg.com/media/a.mp4?tag=21&token=A%2BF";
const clip = { type: "article:video", url: raw, cover: poster };
const cf = raw.replace("video.", "video-cf.");
assert.equal(context.x810114MediaUrl(clip), cf);
assert.equal(context.x810114PosterUrl(clip), poster.replace("pbs.", "video-cf."));
assert.equal(context.videoSourceCandidates(cf)[0], cf);
assert.equal(context.videoSourceCandidates(cf)[1], raw);
console.log("PASS site player host, poster identity and original signed query on fallback");

let requests = 0;
const data = { username: "Example", total_urls: 2, timeline: [clip, {url:"https://pbs.twimg.com/media/B.jpg"}] };
const entry = { data, savedAt: Date.now(), lastModify: "2026-12-24" };
context.localStorage = { getItem: () => JSON.stringify({ example: entry }) };
context.fetch = async () => { requests++; return { ok: true, json: async () => data }; };
assert.equal((await context.fetchX810114ProfileData(page.href)).timeline.length, 2);
assert.equal(requests, 0);
entry.data = { ...data, timeline: [clip] };
const pending = context.fetchX810114ProfileData(page.href, undefined, context.applyX810114ProfileData);
assert.deepEqual(state.images, [cf]);
context.applyX810114ProfileData(await pending);
assert.deepEqual(state.images, [cf, "https://video-cf.twimg.com/media/B.jpg"]);
entry.data = { ...data, username: "SomeoneElse" };
await context.fetchX810114ProfileData(page.href);
entry.data = data;
entry.savedAt -= 1800001;
await context.fetchX810114ProfileData(page.href);
assert.equal(requests, 3);
console.log("PASS complete, partial, expired and wrong-account snapshots");

const selected = {image: poster, src: raw};
const other = {image: "https://site.test/b.jpg", src: "https://site.test/b.mp4"};
const posts = [{position:1,media:[other,selected]}, {position:0, media:[{image:"photo.jpg"},other]}];
const pairs = context.parkVideoPairs(posts);
assert.equal(pairs.size, 1);
assert.equal(pairs.get(poster), raw);
assert.equal(context.parkVideoPairs([...posts, {position:0,media:[{...selected,src:other.src}]}]).get(poster), "");
console.log("PASS FLJ selected media, image-only card and ambiguous cover");

context.openSelectedTile({isConnected:true, dataset:{url:cf,index:"1"}});
context.openSelectedTile({isConnected:true, dataset:{url:"deleted.jpg",index:"0"}});
assert.deepEqual(calls, [0]);
const original = "https://site.test/photos/Foo.jpg";
const thumb = "https://site.test/photos/thumbs/Foo_320x240.jpg";
assert.equal(await context.chooseLargestImage(["https://site.test/photos/Other.jpg",original],thumb),original);
assert.equal(await context.chooseLargestImage(["https://site.test/photos/foo.jpg"],thumb),thumb);
assert.equal(context.samePhotoVariant("https://site.test/photo.jpg?id=2","https://site.test/photo.jpg?id=1"),false);
console.log("PASS stale index recovery and unrelated high-resolution image exclusion");

// Replay a CDN whose first response arrives after the old 2.5 second timer.
{
  const timers = new Map();
  let now = 10000, id = 0;
  context.window = { setTimeout(fn, delay) { timers.set(++id, {fn, delay}); return id; } };
  context.clearTimeout = i => timers.delete(i);
  context.Date = {now: () => now};
  context.requestVideoPlayback = () => {};
  vm.runInContext(code.slice(code.indexOf("  const videoSourceRequests"), code.indexOf("  const videoPlayRequests")), context);
  const video = {isConnected:true, readyState:0, dataset:{}, load(){}};
  context.setVideoSourceWithFallback(video, cf, true);
  const request = vm.runInContext("videoSourceRequests",context).get(video);
  assert.equal(request.sources.length,2);
  const timer = () => timers.get(Number(video.dataset.loadTimer));
  assert.equal(timer().delay,8000);
  now += 3900;
  request.progressAt = now;
  now += 4100;
  timer().fn();
  assert.equal(video.src,cf);
  assert.equal(timer().delay,3900);
  now += 3900;
  timer().fn();
  assert.equal(video.src,raw);
  assert.equal(timer().delay,6000);
  video.readyState = 2;
  timer().fn();
  assert.equal(video.dataset.flSourceFailed,undefined);
  console.log("PASS X slow startup, idle deadline after progress and no timeout after decoding");
}
