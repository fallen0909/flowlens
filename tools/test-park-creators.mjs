import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { parseHTML } from "linkedom";

const core = fs.readFileSync(new URL("../src/core/flowlens-core.js", import.meta.url), "utf8");
const location = new URL("https://flj-park.com/creators?sort=hot");
const { document, MutationObserver } = parseHTML('<div id="grid"></div><button id="more"></button>');
const grid = document.querySelector("#grid"), more = document.querySelector("#more");
const first = location.origin + "/?code=A0B1C2D3", second = location.origin + "/?code=DEADBEEF";
const state = {
  parkDirectory: true, parkWaitingForCreators: true, active: true, gallerySwitchGeneration: 0,
  galleryQueueTitles: new Map(), galleryQueueCovers: new Map(), navigationGeneration: 0,
  images: ["old"], fetchedPages: new Set(), pageUrls: new Set(), stage: { scrollTop: 600 }
};
const visits = [], requests = [];
const noop = () => {};
const context = vm.createContext({
  document, location, state, URL, URLSearchParams, AbortController, MutationObserver, clearTimeout, setTimeout,
  window: { dispatchEvent: noop }, CustomEvent: class {}, syncGalleryQueueButtons: noop,
  saveViewerPosition: noop, closeLightbox: noop, renderImages: noop, updateStatus: noop,
  resetCollection() { state.images = []; },
  appendParkPage(feed, page) { state.images = page.posts.map(post => post.poster); },
  parkVideoPairs: () => new Map(), absoluteUrl: value => value, IMAGE_EXT: /\.jpg$/,
  switchGalleryTarget(url) { visits.push(url); state.galleryQueueCurrentUrl = url; state.gallerySwitchGeneration++; },
  fetch(url, options) { return new Promise(resolve => requests.push({ url: new URL(url), signal: options.signal, resolve })); }
});
for (const name of ["normalizedPageUrl", "samePageUrl", "activeGalleryQueueUrl", "galleryQueueIndexForUrl",
  "isQueueCandidateUrl", "refreshParkCreators", "advanceParkDirectory", "beginGalleryNavigation",
  "createParkFeed", "parseParkPage", "fetchParkPage", "loadParkCreatorInPlace", "positionStorageKey"]) {
  vm.runInContext(core.match(new RegExp("  (?:async )?function " + name + "\\([^]*?\\n  \\}"))[0], context);
}
function card(code, name, disabled = "") {
  return '<article class="creator"><button class="cover" ' + disabled + '><img src="https://cdn.test/c.jpg"></button>' +
    '<button class="title">' + name + '</button><button class="save-creator" data-id="' + code + '"></button></article>';
}
context.refreshParkCreators();
assert.equal(visits.length, 0);
grid.innerHTML = card("bad", "skip") + card("11223344", "skip", "disabled") +
  card("a0b1c2d3", "First") + card("A0B1C2D3", "duplicate");
context.refreshParkCreators();
context.refreshParkCreators();
assert.deepEqual(visits, [first]);
assert.deepEqual(Array.from(state.galleryQueue), [first]);
assert.equal(state.galleryQueueTitles.get(first), "First");
assert.equal(context.isQueueCandidateUrl(first), true);
assert.equal(context.isQueueCandidateUrl(location.href), false);
assert.equal(context.isQueueCandidateUrl(first + "Z"), false);
const key = context.positionStorageKey();
let clicks = 0;
more.onclick = () => {
  clicks++;
  more.disabled = true;
  queueMicrotask(() => {
    grid.insertAdjacentHTML("beforeend", card("deadbeef", "Second"));
    more.hidden = true;
    more.disabled = false;
  });
};
await Promise.all([context.advanceParkDirectory(more, first), context.advanceParkDirectory(more, first)]);
assert.equal(clicks, 1);
assert.deepEqual(visits, [first, second]);
assert.notEqual(context.positionStorageKey(), key);
assert.equal(state.galleryQueueTitles.get(second), "Second");
console.log("PASS delayed creator list, visible order, deduplication, one native load-more request, separate positions");

function respond(index, code) {
  requests[index].resolve({ ok: true, json: async () => ({
    items: [{ code, position: 0, media: [{ image: "https://cdn.test/" + code + ".jpg" }] }]
  }) });
}
const bad = context.loadParkCreatorInPlace(first);
respond(0, "DEADBEEF");
assert.equal(await bad, false);
assert.deepEqual(state.images, ["old"]);
const late = context.loadParkCreatorInPlace(first);
const latest = context.loadParkCreatorInPlace(second);
assert.equal(requests[1].signal.aborted, true);
assert.equal(requests[2].url.searchParams.get("code"), "DEADBEEF");
assert.equal(requests[2].url.searchParams.get("offset"), "0");
respond(2, "DEADBEEF");
assert.equal(await latest, true);
respond(1, "A0B1C2D3");
assert.equal(await late, false);
assert.deepEqual(Array.from(state.images), ["https://cdn.test/DEADBEEF.jpg"]);
assert.equal(state.stage.scrollTop, 0);
assert.equal(state.galleryQueueIndex, 1);
assert.equal(location.pathname, "/creators");
console.log("PASS mismatched author preserved current tiles and late responses cannot replace a newer creator");

// A direct profile link previously navigated to /static/find-by-name-zh-cn.html.
location.href = "https://flj-park.com/?code=8B02B8E8";
Object.assign(state, { parkDirectory: false, pendingGalleryUrl: "", galleryQueueCursorUrl: "" });
const storage = new Map();
Object.assign(context, {
  sessionStorage: { getItem: key => storage.get(key), removeItem: key => storage.delete(key) },
  x810114QueueTarget: () => "", isGenericX810114Page: () => false,
  refreshGalleryQueue: noop, rebuildGalleryQueueFromVisiblePage: noop
});
for (const name of ["startParkAuthors", "loadParkAuthors", "galleryQueueTarget", "navigateGalleryQueue"]) {
  vm.runInContext(core.match(new RegExp("  (?:async )?function " + name + "\\([^]*?\\n  \\}"))[0], context);
}
assert(context.isQueueCandidateUrl(first));
for (const path of ["/static/find-by-name-zh-cn.html", "/creators", "/privacy", "/?code=invalid"]) {
  assert.equal(context.isQueueCandidateUrl(path), false);
}
context.startParkAuthors();
const next = context.navigateGalleryQueue(1);
assert.equal(requests.length, 4, "next while preloading shares the pending directory request");
assert.equal(requests[3].url.pathname, "/api/creators");
assert.equal(requests[3].url.searchParams.get("code"), "");
const creator = code => ({ code, name: code, image: "https://cdn.test/a.jpg" });
requests[3].resolve({ ok: true, json: async () => ({
  total: 5, items: [{ ...creator("AA123456"), flagged: true }, creator("a0b1c2d3"), creator("A0B1C2D3"), creator("DEADBEEF")]
}) });
await next;
assert.deepEqual(Array.from(state.galleryQueue), [location.href, first, second]);
assert.equal(visits.at(-1), first);
await context.navigateGalleryQueue(-1);
assert.equal(visits.at(-1), location.href);
await context.navigateGalleryQueue(-1);
assert.equal(visits.at(-1), second);
const moreAuthors = context.navigateGalleryQueue(1);
assert.equal(requests[4].url.searchParams.get("offset"), "4");
requests[4].resolve({ ok: true, json: async () => ({ total: 5, items: [creator("AA123457")] }) });
await moreAuthors;
assert.equal(visits.at(-1), location.origin + "/?code=AA123457");
console.log("PASS profile page rejects help links, supports next/previous during preload and pages by raw author offset");

storage.set("flowlens-park-directory", JSON.stringify({
  code: "8B02B8E8", rows: [["DEADBEEF", "Previous"], ["8B02B8E8", "Current"], ["A0B1C2D3", "Next"]],
  query: "?sort=new&city=test", offset: 3, done: false, at: Date.now()
}));
context.startParkAuthors();
assert.deepEqual(Array.from(state.galleryQueue), [second, location.href, first]);
assert.equal(state.parkAuthors.endpoint.searchParams.get("city"), "test");
assert.equal(storage.size, 0);
await context.navigateGalleryQueue(-1);
assert.equal(visits.at(-1), second);
context.startParkAuthors();
await context.navigateGalleryQueue(1);
assert.equal(visits.at(-1), first);
const lateList = context.navigateGalleryQueue(1);
assert.equal(requests[5].url.searchParams.get("offset"), "3");
state.parkAuthors.controller.abort();
state.parkAuthors = null;
requests[5].resolve({ ok: true, json: async () => ({ total: 4, items: [creator("AA123458")] }) });
await lateList;
assert.equal(visits.at(-1), first);
assert.deepEqual(Array.from(state.galleryQueue), [second, location.href, first]);
console.log("PASS profile inherits filtered order on reopen and ignores late directory responses after close");
