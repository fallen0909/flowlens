// DOM dependency: npm install --prefix tools --no-save --package-lock=false linkedom
// Then run: node tools/test-xchina-gallery.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
const { parseHTML } = await import(process.env.FLOWLENS_TEST_DOM || 'linkedom');
const root = new URL('../', import.meta.url);
const core = fs.readFileSync(new URL('src/core/flowlens-core.js', root), 'utf8');
const fixture = fs.readFileSync(new URL('tools/fixtures/xchina-gallery.html', root), 'utf8');
const base = 'https://xchina.co/photo/6a180f8c1ac36';
const htmlFor = page => fixture.replaceAll('{{FIRST}}', String(page * 2 - 1).padStart(4, '0')).replaceAll('{{SECOND}}', String(page * 2).padStart(4, '0'));
const docFor = (html = htmlFor(1)) => parseHTML(html).document;
const names = [
  'isAdMediaUrl', 'isJavbusPage', 'absoluteUrl', 'normalizedPageUrl', 'samePageUrl', 'xchinaPhotoInfo', 'isXchinaPhotoUrl',
  'isQueueCandidateUrl', 'xchinaAdjacentLinksFromDocument', 'isPhotoGalleryPage', 'isKnownGalleryUrl',
  'siteAlbumIdFromUrl', 'siteAlbumPageNumberFromUrl', 'siteAlbumOriginalImageUrl',
  'siteAlbumImageUrlFromRaw', 'siteAlbumDirectImageCandidates', 'xchinaMainContainers', 'collectXchinaVideos',
  'isKnownXchinaPromoImage', 'closestText', 'unescapeEmbeddedUrl',
  'collectXchinaPhotoUrls', 'collectFromDocument', 'collectFallbackImageUrls', 'rememberExpectedImageCount',
  'discoverXchinaPageLinks', 'discoverPageLinksFromDocument', 'discoverNearbyPages',
  'sameGalleryPage', 'galleryPrefixFromUrl', 'pageNumberFromUrl', 'sortedPageUrls',
  'galleryPageUrlFromPrefix', 'galleryFetchLimit', 'fetchRemainingPages', 'invalidateCollectionRequests'
];
const extract = name => {
  const match = core.match(new RegExp(`  (?:async )?function ${name}\\([^]*?\\n  \\}`));
  assert(match, `missing ${name}`);
  return match[0];
};
function context() {
  const timers = new Map(); let timerId = 0, now = 10000;
  const state = { pageUrls: new Set([base]), fetchedPages: new Set([base]), pendingPages: new Set(), failedPages: new Map(), images: [], expectedImages: 0, collectionGeneration: 1, collectionController: new AbortController(), active: true, stage: {scrollTop:0,clientHeight:800,scrollHeight:1000}, fetching:false, lastGalleryFetchAt:0 };
  state.albumPreviews = new Map();
  const c = {
    state, URL, AbortController, DOMException, console, location: new URL(base), document: docFor(), window: {},
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, ms) { timers.set(++timerId, {fn, at:now+ms}); return timerId; },
    clearTimeout(id) { timers.delete(id); }, sleep: async () => {},
    DOMParser: class { parseFromString(html) { return docFor(html); } },
    activeGalleryQueueUrl: () => base, isZttaotuUrl: () => false,
    isPornpicsGalleryPage: () => false, isCloudDriveFilesPage: () => false, isBuonduaPage: () => false,
    collectVideoPosters() {}, refreshGalleryQueue() {}, renderImages() {}, applyMediaFilter() {}, updateStatus() {}, debugLog() {},
    isAdMedia: url => c.isAdMediaUrl(url),
    isMediaUrl: url => /\.(?:jpg|webp|png)(?:[?#]|$)/i.test(url), isVideoUrl: url => /\.(mp4|webm)(?:[?#]|$)/i.test(url),
    isFavoriteImageUrl: url => /\.(?:jpg|webp|png)(?:[?#]|$)/i.test(url), backgroundImageUrls: () => [],
    addImage(url) { if (state.images.includes(url)) return false; state.images.push(url); return true; },
    fetchSameOriginDocumentViaFrame: async () => { throw new Error('frame unavailable'); }
  };
  for (const name of ['AD_HOST_RE','AD_PATH_RE','PROMO_LINK_RE','BAD_IMAGE_RE','BLOCKED_PROMO_TEXT_RE','GALLERY_FETCH_BATCH','SITE_ALBUM_FETCH_BATCH','PAGE_RE','GALLERY_ROOT_RE','ZTTAOTU_PAGE_RE','SELFIE_GALLERY_PATH_RE','STATIC_ASSET_RE']) {
    const match = core.match(new RegExp(`  const ${name} = ([^]*?);`));
    c[name] = vm.runInNewContext(match[1]);
  }
  vm.createContext(c);
  vm.runInContext(names.map(extract).join('\n'), c);
  c.tick = async () => {
    const entry = [...timers].sort((a,b) => a[1].at-b[1].at)[0];
    if (!entry) return false;
    timers.delete(entry[0]); now = entry[1].at;
    await entry[1].fn(); await nextTurn();
    return true;
  };
  c.timers = timers;
  return c;
}

{
  const c = context();
  const id = "6a180fad1ac36";
  const media = "https://img.xchina.io/photos2/" + id + "/";
  const clips = [media + "0001.mp4", media + "0002.mp4"];
  const doc = docFor(htmlFor(1).replaceAll("6a180f8c1ac36", id)
    .replace("32P", "554P + 2V")
    .replace('<section id="pics">', clips.map(src => '<video src="' + src + '"></video>').join("") + '<section id="pics">')
    .replace('</main>', '<img src="' + media + '0508_600x0.webp"></main>'));
  assert(!c.isAdMediaUrl(media + '0001.jpg'));
  assert(!c.isAdMediaUrl(media.replace('/photos2/', '/video-posters/photos2/') + '0001.webp'));
  assert(c.isAdMediaUrl(media + 'banner.jpg'));
  assert(c.isAdMediaUrl(media + '0001.jpg?promo=true'));
  assert(c.isAdMediaUrl('https://adserver.test/a.jpg'));
  c.collectFromDocument(doc, "https://xchina.co/photo/" + id);
  assert.deepEqual(c.state.images, [...clips, media + '0001.jpg', media + '0002.jpg']);
  assert.equal(c.state.expectedImages, 556);
  assert.equal(c.state.albumPreviews.size, 2);
  console.log('PASS hexadecimal album IDs containing ad, scoped photos and active promo checks');
}

{
  const c = context();
  for (const url of [base, base+'?page=2', base+'/3', 'https://xchina.co/photo/id-6a180f8c1ac36.html', 'https://xchina.co/photo/id-6a180f8c1ac36/2.html']) {
    assert(c.isXchinaPhotoUrl(url)); assert(c.isPhotoGalleryPage(url)); assert.equal(c.siteAlbumIdFromUrl(url), '6a180f8c1ac36');
  }
  assert(!c.isXchinaPhotoUrl('https://xchina.co.evil.test/photo/6a180f8c1ac36'));
  assert(!c.isQueueCandidateUrl(base+'?page=2'));
  assert(c.isQueueCandidateUrl(base));
  c.collectFromDocument(c.document, base);
  assert.equal(c.state.images.length, 2);
  assert.equal(c.state.albumPreviews.size, 2);
  for (const src of c.state.images) assert.equal(c.state.albumPreviews.get(src), src.replace('.jpg','_600x0.webp'));
  assert(c.state.images.every(url => url.includes('/6a180f8c1ac36/') && url.endsWith('.jpg') && !url.includes('_600')));
  assert.equal(c.state.expectedImages, 32);
  assert.equal(c.state.pageUrls.size, 16);
  c.discoverNearbyPages(); assert.equal(c.state.pageUrls.size, 16);
  c.collectFromDocument(c.document, base); assert.equal(c.state.images.length, 2);
  c.collectFallbackImageUrls(c.document, base); assert.equal(c.state.images.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(c.xchinaAdjacentLinksFromDocument(c.document, base))), {previous:'',next:''});
  console.log('PASS new/legacy URLs, sidebar/HTML fallback exclusion, lazy image URLs, 16 bounded pages, no duplicate refresh');
}

{
  const c = context();
  const media = "https://img.xchina.io/photos/6a180f8c1ac36/";
  const clip = media + "00001.mp4?sig=abc%2F123";
  const poster = media.replace("/photos/", "/video-posters/photos/") + "00001.webp";
  const player = '<video class="aspect-video w-full" controls preload="metadata" playsinline src="' + clip + '" poster="' + poster + '"></video>';
  const page = htmlFor(1).replace("32P", "32P + 1V").replace('<section id="pics">', [
    '<video src="' + media.replace("1ac36", "fffff") + '00002.mp4"></video>',
    '<video src="https://ads.test/photos/6a180f8c1ac36/00003.mp4"></video>',
    '<aside><video src="' + media + '00004.mp4"></video></aside>',
    '<div data-ad><video src="' + media + '00005.mp4"></video></div>',
    '<div class="overflow-hidden rounded-xl bg-black">' + player + '</div>',
    '<section id="pics">'
  ].join(""));
  const doc = docFor(page);
  const found = [];
  assert.equal(c.collectXchinaPhotoUrls(doc, base, (url, detail, cover) => { found.push([url,cover]); return true; }), 3);
  assert.deepEqual(found[0], [clip, poster]);
  assert.equal(c.state.images.length, 0, "navigation checks must not insert media");
  c.collectFromDocument(doc, base);
  assert.equal(c.state.expectedImages, 33);
  assert.equal(c.state.images.length, 3, "poster must not create an extra JPG");
  assert.equal(c.state.images[0], clip);
  assert.equal(c.state.albumPreviews.size, 2);
  const page2 = htmlFor(2).replace("<main>", "<main>" + player.replace("abc", "new"));
  c.collectFromDocument(docFor(page2), base+"/2");
  assert.equal(c.state.images.length, 5);
  assert.equal(c.state.images.filter(c.isVideoUrl).length, 1);
  const lazy = docFor('<video src="blob:https://xchina.co/xyz"><source data-src="' + media + '00002.mp4"></video>');
  assert.equal(c.collectXchinaPhotoUrls(lazy, base), 1);
  assert.equal(c.state.images.at(-1), media + "00002.mp4");
  console.log("PASS album player before #pics, posters, signed pagination, lazy sources, unrelated video rejection");
}

{
  const c = context();
  const media = "https://img.xchina.io/photos2/6a180f8c1ac36/";
  const clips = Array.from({length: 8}, (_, i) => {
    const name = String(i + 1).padStart(4, "0");
    return {src: media + name + ".mp4", poster: media.replace("/photos2/", "/video-posters/photos2/") + name + ".webp"};
  });
  const playlist = [...clips, null, {src: "javascript:void(0)"}, {src: media + "0001.jpg?file=a.mp4"},
    {src: clips[0].src + "?duplicate"}, {src: media.replace("1ac36", "fffff") + "0009.mp4"}];
  const markup = list => '<div data-inline-videos="' + JSON.stringify(list).replaceAll('"', '&quot;') + '">'
    + '<button>Next</button><div><video src="' + clips[5].src + '" poster="' + clips[5].poster + '"></video></div></div>';
  const page = (n, list) => docFor(htmlFor(n).replace("32P", "32P + 8V").replace('<section id="pics">', markup(list) + '<section id="pics">'));
  const doc = page(1, playlist);
  const found = [];
  assert.equal(c.collectXchinaPhotoUrls(doc, base, (src, detail, poster) => { found.push({src, poster}); return true; }), 10);
  assert.deepEqual(found.slice(0, 8), clips, "active clip 6 must not be placed first or repeated");
  assert.equal(c.state.images.length, 0);
  c.collectFromDocument(doc, base);
  c.collectFromDocument(page(2, clips.map(item => ({...item, src: item.src + "?new"}))), base + "/2");
  assert.equal(c.state.images.length, 12);
  assert.equal(c.state.expectedImages, 40);
  assert.deepEqual(c.state.images.slice(0, 8), clips.map(item => item.src));
  assert.equal(c.state.albumPreviews.size, 4);
  const fallback = docFor(markup(clips).replace("data-inline-videos=", 'data-inline-videos="{" unused='));
  const urls = [];
  c.collectXchinaPhotoUrls(fallback, base, url => urls.push(url));
  assert.deepEqual(urls, [clips[5].src]);
  console.log("PASS ordered eight-clip album, paired covers, duplicate pages and malformed playlist fallback");
}

for (const kind of ['path', 'query-p', 'legacy']) {
  const c = context();
  const start = kind === 'legacy' ? 'https://xchina.co/photo/id-6a180f8c1ac36.html' : base;
  const href = page => kind === 'legacy' ? `/photo/id-6a180f8c1ac36/${page}.html` : kind === 'path' ? `${base}/${page}` : `?p=${page}`;
  const doc = docFor(`<nav aria-label="分页"><a href="${href(2)}">2</a> / 16<input max="16"></nav><aside>910P</aside>`);
  c.state.pageUrls = new Set([start]);
  c.discoverPageLinksFromDocument(doc, start);
  assert.equal(c.state.pageUrls.size,16);
  assert.equal(c.pageNumberFromUrl(c.sortedPageUrls().at(-1)),16);
  if (kind === 'query-p') assert([...c.state.pageUrls].every(url => !url.includes('page=')));
  console.log(`PASS pagination follows observed ${kind} links and fills omitted pages`);
}

{
  const c = context(); c.collectFromDocument(c.document,base);
  const scan = c.siteAlbumDirectImageCandidates;
  let scans = 0;
  c.siteAlbumDirectImageCandidates = (...args) => { scans++; return scan(...args); };
  const calls = []; let failedOnce = false, concurrent = 0, peak = 0;
  c.fetch = async url => {
    const page = c.pageNumberFromUrl(url); calls.push(page); concurrent++; peak=Math.max(peak,concurrent);
    assert(page >= 2 && page <= 16);
    await Promise.resolve(); concurrent--;
    if (page===9 && !failedOnce) { failedOnce=true; return {ok:false,status:503}; }
    return {ok:true,text:async()=>htmlFor(page)};
  };
  await c.fetchRemainingPages(6,true);
  assert.equal(c.state.fetchedPages.size,7);
  for (let i=0; i<10 && await c.tick(); i++) {}
  assert.equal(c.state.fetchedPages.size,16); assert.equal(c.state.failedPages.size,0);
  assert.equal(c.state.images.length,32); assert.equal(peak,1);
  assert.equal(calls.filter(n=>n===9).length,2);
  assert.equal(calls.length,16);
  assert.equal(scans, 15, "scan each additional page only once");
  console.log('PASS all 16 pages continue without extra scroll, transient failure retries, Cloudflare analytics accepted, serial fetches');
}

for (const html of ['<html><head><title>Just a moment...</title></head><body>challenge</body></html>', '<html><body><aside><img src="https://img.xchina.io/photos/6a180f8c99991/0001.jpg"></aside></body></html>']) {
  const c=context(); c.state.pageUrls.add(base+'?page=2');
  c.fetch=async()=>({ok:true,text:async()=>html});
  c.fetchSameOriginDocumentViaFrame=async()=>docFor(html);
  await c.fetchRemainingPages(1,true);
  assert.equal(c.state.fetchedPages.size,1); assert.equal(c.state.failedPages.size,1);
  console.log('PASS challenge/empty album page stays retryable, including iframe fallback');
}

{
  const c=context(); c.collectFromDocument(c.document,base);
  c.fetch=async url=>({ok:true,text:async()=>htmlFor(c.pageNumberFromUrl(url))});
  await c.fetchRemainingPages(1,true); assert(c.timers.size);
  c.invalidateCollectionRequests(); assert.equal(c.timers.size,0);
  console.log('PASS closing/switching galleries cancels scheduled continuation');
}
