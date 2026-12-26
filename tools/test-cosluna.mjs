import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

const core = fs.readFileSync(new URL("../src/core/flowlens-core.js", import.meta.url), "utf8");
const extract = name => core.match(new RegExp("  (?:async )?function " + name + "\\([^]*?\\n  \\}"))[0];

const { parseHTML } = await import(process.env.FLOWLENS_TEST_DOM || "linkedom");
const base = "https://cosluna.com/zh/";
const albums = ["a", "b", "c"].map(id => base + "albums/" + id + "/");
const list = (ids, page) => parseHTML("<main>" + ids.map(id => '<a href="' + albums[id] + '"><img alt="title' + id + '" src="/poster.jpg"></a>').join("")
  + '<a href="/ja/albums/b/">language</a><a href="/zh/models/x/">model</a>'
  + '<a href="https://elsewhere.test/zh/albums/x/">other</a><nav><a href="' + page + '">page</a></nav></main>').document;
const state = { active: true, galleryQueueTitles: new Map(), galleryQueueCovers: new Map(), gallerySwitchGeneration: 0, navigationGeneration: 0 };
const ctx = vm.createContext({
  state, URL, AbortController, location: new URL(base), document: list([0,0,1], "/zh/page/2/"),
  syncGalleryQueueButtons() {}, updateStatus() {}, galleryQueueIndexForUrl: (q, u) => q.indexOf(u),
  activeGalleryQueueUrl: () => albums[1], switchGalleryTarget: url => url
});
vm.runInContext(["absoluteUrl", "isQueueCandidateUrl", "readCoslunaList", "initCoslunaQueue", "beginGalleryNavigation",
  "extendCoslunaQueue", "navigateGalleryQueue", "loadCoslunaAlbum"].map(extract).join("\n"), ctx);
assert(ctx.initCoslunaQueue());
assert.deepEqual([...state.galleryQueue], albums.slice(0, 2));
assert.equal(state.cosluna.next, base + "page/2/");
ctx.coslunaDocument = async () => list([1,2], base);
assert.equal(await ctx.navigateGalleryQueue(1), albums[2]);
assert.deepEqual([...state.galleryQueue], albums);
assert.equal(state.cosluna.next, "");
const article = parseHTML('<article class="prose-gallery"><img src="/first.webp"><img data-src="/next.webp"><img src="/first.webp"></article><img src="/ad.webp">').document;
Object.assign(state, { images: ["old"], pageUrls: new Set(), fetchedPages: new Set(), stage: {} });
Object.assign(ctx, {
  MEDIA_EXT: /\.webp$/, coslunaDocument: async () => article, saveViewerPosition() {}, closeLightbox() {},
  stopGenericObserver() {}, clearTimeout() {}, resetCollection() { state.images = []; }, pageTitleFromDocument: () => "title",
  addImage: url => state.images.push(url), renderImages() {}, window: {dispatchEvent() {}}, CustomEvent: class {}
});
assert(await ctx.loadCoslunaAlbum(albums[2]));
assert.deepEqual(state.images, ["https://cosluna.com/first.webp", "https://cosluna.com/next.webp"]);
ctx.coslunaDocument = async () => list([1], base);
assert.equal(await ctx.loadCoslunaAlbum(albums[1]), false);
assert.equal(state.galleryQueueCurrentUrl, albums[2]);
assert.equal(state.images.length, 2);
console.log("PASS Cosluna language, album order, cross-page deduplication, article isolation and empty group recovery");
