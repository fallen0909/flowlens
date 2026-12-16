import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { setImmediate as nextTurn } from 'node:timers/promises';
const { parseHTML } = await import(process.env.FLOWLENS_TEST_DOM || 'linkedom');
const core = fs.readFileSync(new URL('../src/core/flowlens-core.js', import.meta.url), 'utf8');
const { document } = parseHTML('<html><body><div id="box" data-active="true" data-zoom="fit"></div></body></html>');
const box = document.getElementById('box');
const state = { lightbox: box, albumPreviews: new Map(), mediaPreloadCache: new Map(), albumGridLoads: new Map() };
const timers = new Map();
const frames = [];
const original = n => 'https://img.xchina.io/photos/6613cf47915e9/000' + n + '.jpg';
const preview = n => original(n).replace('.jpg', '_600x0.webp');
const alternate = url => url.replace('/photos/', '/photos2/');
for (const n of [1, 2, 3]) state.albumPreviews.set(original(n), preview(n));
function Image() {
  const node = document.createElement('img');
  node.decode = async () => {};
  return node;
}
const ctx = vm.createContext({
  document, state, Image, keyForUrl: url => url, isVideoUrl: () => false, shouldKeepReferrer: () => true,
  siteAlbumDerivedImageCandidates: url => [alternate(url), url],
  updateFavoriteButton(url) { box.dataset.favorite = url; },
  updateLightboxZoomHint() {}, pauseLightboxMedia() {}, removeDirectLightboxMedia() {}, scheduleTileMediaReconcile() {},
  prepareActualZoomMedia: () => true, centerActualLightboxMedia() {}, syncLightboxZoomButton() {},
  setTimeout(fn) { timers.set(fn, fn); return fn; }, clearTimeout(id) { timers.delete(id); },
  requestAnimationFrame(fn) { frames.push(fn); }, normalizeMediaUrl: url => url
});
for (const name of ['cancelAlbumImageLoad', 'showAlbumImage', 'loadAlbumOriginal', 'lightboxLoadedImageUrl',
  'upgradeVisibleAlbumTiles', 'releaseAlbumGridLoad', 'stopAlbumGridLoads', 'toggleLightboxZoom',
  'clearOldMediaPreloads', 'preloadLightboxImage', 'endLightboxDrag']) {
  const start = core.indexOf('  function ' + name + '(');
  assert.ok(start >= 0, name);
  vm.runInContext(core.slice(start, core.indexOf('\n  }', start) + 4), ctx);
}
function open(n) {
  ctx.cancelAlbumImageLoad();
  ctx.showAlbumImage(original(n));
  assert.equal(box.dataset.favorite, original(n));
  const job = state.albumImageLoad;
  assert.equal(box.querySelector('img'), job.preview);
  assert.equal(ctx.lightboxLoadedImageUrl(), '');
  if (job.preview.src) {
    assert.equal(job.preview.src, preview(n));
    job.preview.onload();
    assert.ok(job.status.hidden);
  }
  return job;
}
const first = open(1);
const decode = Promise.withResolvers();
first.pending.decode = () => decode.promise;
const pending = first.pending.onload();
assert.equal(box.querySelector('img'), first.preview);
ctx.preloadLightboxImage(original(2));
const warm = state.mediaPreloadCache.get(original(2)).media;
const second = open(2);
assert.equal(second.pending, warm);
assert.equal(state.mediaPreloadCache.size, 0);
decode.resolve();
await pending;
assert.equal(box.querySelector('img'), second.preview);
state.lightboxSwipe = { pointerId: 4 };
await warm.onload();
assert.equal(box.querySelector('img'), second.preview);
ctx.endLightboxDrag({ pointerId: 4, type: 'pointercancel' });
while (frames.length) frames.shift()();
assert.equal(box.querySelector('img'), warm);
assert.equal(ctx.lightboxLoadedImageUrl(), original(2));
assert.equal(timers.size, 0);
console.log('PASS pending decode cannot overwrite the next photo, warm original is reused after gesture completion');

const third = open(3);
third.pending.onerror();
assert.equal(third.pending.src, alternate(original(3)));
third.pending.decode = async () => { throw new Error('invalid response'); };
await third.pending.onload();
assert.equal(box.querySelector('img'), third.preview);
assert.ok(!third.status.disabled && !third.status.hidden);
assert.match(third.status.textContent, /重试/);
const missing = open(4);
assert.ok(!missing.status.hidden);
missing.timer();
assert.ok(!missing.status.disabled);
await missing.pending.onload();
assert.equal(ctx.lightboxLoadedImageUrl(), original(4));
assert.ok(!box.querySelector('button'));
const last = open(1);
const late = last.pending.onload();
ctx.cancelAlbumImageLoad();
await late;
await nextTurn();
while (frames.length) frames.shift()();
assert.equal(box.children.length, 0);
assert.equal(timers.size, 0);
console.log('PASS alternate same-photo URL, decode failure, retry, slow response without a preview and close during decode');

const grid = document.createElement('section');
document.body.append(grid);
const updates = [1, 2, 3].map(n => {
  const tile = document.createElement('div');
  tile.className = 'xiv-tile';
  tile.dataset.url = original(n);
  const img = new Image();
  Object.assign(img, { currentSrc: preview(n), naturalWidth: 600, naturalHeight: 900 });
  tile.append(img);
  grid.append(tile);
  return { tile, mounted: true, rect: { top: (n-1)*400, bottom: n*400 } };
});
const loads = state.albumGridLoads;
ctx.upgradeVisibleAlbumTiles(updates, { top: 0, bottom: 400 });
assert.deepEqual([...loads.keys()], [original(1)]);
ctx.upgradeVisibleAlbumTiles(updates, { top: 0, bottom: 1200 });
assert.equal(loads.size, 2);
const gridJob = loads.get(original(1));
const small = gridJob.pending;
Object.assign(small, { naturalWidth: 600, naturalHeight: 900 });
await small.onload();
assert.equal(gridJob.pending.src, alternate(original(1)), 'a thumbnail response should try the other original');
const full = gridJob.pending;
Object.assign(full, { naturalWidth: 1800, naturalHeight: 2700 });
await full.onload();
assert.equal(updates[0].tile.firstElementChild, full);
assert.equal(loads.size, 1);
const inflight = loads.get(original(2)).pending;
ctx.stopAlbumGridLoads(original(2));
assert.equal(loads.size, 0);
const promoted = open(2);
assert.equal(promoted.pending, inflight);
assert.equal(inflight.fetchPriority, 'high');
ctx.toggleLightboxZoom();
assert.equal(box.dataset.zoom, 'fit');
assert.ok(!promoted.status.hidden);
await inflight.onload();
assert.equal(box.dataset.zoom, 'actual');
assert.equal(box.querySelector('img'), inflight);
ctx.cancelAlbumImageLoad();
assert.equal(timers.size, 0);
console.log('PASS visible-only grid upgrades, two downloads, undersized response recovery, in-flight reuse and original-only zoom');
