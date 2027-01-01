import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
const { parseHTML } = await import(process.env.FLOWLENS_TEST_DOM || "linkedom");
const core = fs.readFileSync(new URL("../src/core/flowlens-core.js", import.meta.url), "utf8");
const extract = name => core.match(new RegExp("  (?:async )?function " + name + "\\([^]*?\\n  \\}"))[0];
const site = "https://x.810114.xyz";
const { document, window } = parseHTML('<html><body><div id="xiv-root"><div data-open="true"></div></div></body></html>');
const panel = document.querySelector("[data-open]");
const el = selector => panel.querySelector(selector);
const alice = { username: "Alice", nick: "<b>Test</b>", avatar: "https://pbs.twimg.com/profile_images/alice.jpg", tags: { Island: 2, Old: -1 }, total_urls: 8, photo_count: 6, video_count: 2 };
const bob = { username: "Bob", tags: { Island: 1 }, total_urls: 18 };
const coral = { username: "Coral", tags: { Island: 1 }, photo_count: 1, video_count: 0 };
const blocked = { username: "Hidden", tags: { Island: 2 }, total_urls: 8 };
let url = site + "/Alice", failSwitch = false, staleResolve;
let statsMode = "sidebar";
const requests = [];
const saved = new Map();
const response = data => ({ ok: true, json: async () => data });
const state = { active: true, xCurrentCard: alice, gallerySwitchGeneration: 0 };
const context = {
  document, state, URL, URLSearchParams, AbortController, DOMException, location: { origin: site },
  localStorage: {
    getItem: key => key === "block-map" ? '{"hidden":true}' : saved.get(key) || null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key)
  },
  setTimeout: (f,ms) => setTimeout(f,ms===4000 || ms===350 || ms===1000 || ms===2000 ? 1 : ms), clearTimeout,
  activeGalleryQueueUrl: () => url, refreshGalleryQueue() {},
  switchGalleryTarget: async target => {
    state.gallerySwitchGeneration++;
    if (failSwitch) return false;
    url = target;
    return true;
  },
  fetch: async (target, options) => {
    assert.equal(options.credentials, "omit");
    const {pathname, searchParams: q} = new URL(target);
    requests.push(target);
    if (pathname.endsWith("/tags/Island/users")) {
      assert.equal(q.get("sort"), "weight");
      return response({users: q.get("offset") === "0" ? [alice, bob] : [coral], total: 3});
    }
    if (pathname.endsWith("/tags/Slow/users")) return new Promise(resolve => { staleResolve = resolve; });
    if (pathname.endsWith("/tags/Offline/users")) return {ok:false, status:404};
    if (pathname.endsWith("/search")) {
      if (q.get("q") === "Offline") return {ok:false,status:503};
      return response({users: [bob]});
    }
    assert.equal(q.get("limit"),"25");
    if (statsMode !== "sidebar") {
      if (statsMode === "interrupted") return {ok:false,status:503};
      if (statsMode === "stuck" || !q.has("after")) return response({users:[alice, bob]});
      assert.equal(q.get("after"), "Bob");
      return response({users:[{...bob,username:"BOB"}, coral],has_more:false});
    }
    return response({users:[alice,blocked],has_more:false});
  }
};
vm.runInNewContext(["x810114ProfileName","normalizeX810114ImageUrl","waitWithSignal","fetchXDirectoryPage","xDirectoryCounts","xDirectoryFilters","createXDirectory"].map(extract).join("\n"),context);
const tick = () => new Promise(resolve => setTimeout(resolve,18));
const directory = context.createXDirectory(panel);
directory.open();
await tick();
assert.equal(el(".xd-copy b").textContent, alice.nick);
assert.equal(el(".xd-copy b b"), null);
assert.equal(el(".xd-avatar img").src,"https://video-cf.twimg.com/profile_images/alice.jpg");
assert.equal(el("[data-person=hidden]"),null);
assert.equal(el("[data-tag=Old]"),null);
assert.match(el(".xd-counts").textContent,/6 图 · 2 视频/);
el("[data-tag=Island]").click();
await tick();
assert.equal(el(".xd-search").value,"#Island");
assert.match(el("[data-person=bob]").textContent,/18 媒体/);
assert.match(el(".xd-status").textContent,/标签共 3/);
el(".xd-more").click();
await tick();
assert.ok(el("[data-person=coral]"));
assert.equal(el(".xd-more"),null);
failSwitch = true;
el("[data-person=bob]").click();
await tick();
assert.equal(panel.dataset.open,"true");
assert.equal(url,site+"/Alice");
assert.match(el(".xd-status").textContent,/保留/);
failSwitch = false;
el("[data-person=bob]").click();
await tick();
assert.equal(panel.dataset.open,"false");
assert.equal(url,site+"/Bob");
assert.deepEqual([...state.xBrowseQueue],[site+"/Alice",site+"/Bob",site+"/Coral"]);
console.log("PASS safe card metadata, counts, tag pagination, blocked accounts, failed/successful in-place navigation");
panel.dataset.open = "true";
directory.open("Slow");
directory.open("Offline");
await tick();
staleResolve(response({users:[coral]}));
await tick();
assert.match(el(".xd-status").textContent,/联网失败/);
assert.equal(el("[data-person=coral]"),null);
el(".xd-search").value = "@Bob";
el(".xd-search").dispatchEvent(new window.Event("input"));
await tick();
assert.match(requests.at(-1),/by=username/);
assert.ok(el("[data-person=bob]"));
el(".xd-reset").click();
assert.equal(state.xBrowseQueue,null);
console.log("PASS offline state, superseded response, handle filter and reset");
statsMode = "normal";
const stats = el(".xd-stats"), totals = el(".xd-totals");
await stats.onclick();
assert.match(totals.textContent,/公开列表合计 3 位博主 · 27 条媒体 · 图片缺 1 人数据 · 视频缺 1 人数据/);
const restored = () => {
  const fresh = document.createElement("div");
  context.createXDirectory(fresh);
  return { stats: fresh.querySelector(".xd-stats"), totals: fresh.querySelector(".xd-totals") };
};
const beforeRestore = requests.length;
assert.equal(restored().stats.textContent, "重新统计");
assert.equal(restored().totals.textContent, totals.textContent);
assert.equal(requests.length, beforeRestore);
assert.equal(saved.size, 1);
assert.ok(![...saved.values()][0].includes("alice"));
await tick();
statsMode = "stuck";
await stats.onclick();
assert.match(totals.textContent,/读取中断/);
const fresh = restored();
assert.equal(fresh.stats.textContent, "继续统计");
assert.match(fresh.totals.textContent,/上次已统计 2 位/);
statsMode = "normal";
const beforeResume = requests.length;
await fresh.stats.onclick();
assert.match(fresh.totals.textContent,/合计 3 位/);
assert.equal(requests.length, beforeResume + 1);
assert.match(requests.at(-1), /after=Bob/);
assert.equal(saved.size, 1);
console.log("PASS persisted checkpoints resume after reload, completed counts restore without requests or saved usernames");
await stats.onclick();
assert.match(totals.textContent,/合计 3 位/);
statsMode = "interrupted";
const beforeFailure = requests.length;
await stats.onclick();
assert.equal(requests.length, beforeFailure + 3);
assert.match(totals.textContent,/读取中断/);
assert.match(totals.textContent,/HTTP 503/);
assert.doesNotMatch(totals.textContent,/0 位博主/);
assert.match(restored().totals.textContent,/合计 3 位/);
statsMode = "normal";
const pending = stats.onclick();
directory.stop();
await pending;
assert.match(totals.textContent,/暂停/);
console.log("PASS case-insensitive unique counts, incomplete fields, stuck cursor, resume, errors and cancellation");

saved.set("tp_v2_user_cards_cache_v1", JSON.stringify({bob:{savedAt:Date.now()-3600000,data:bob}}));
const offline = document.createElement("div");
const offlineDirectory = context.createXDirectory(offline);
const fetchOnline = context.fetch;
let failures = 0;
context.fetch = async () => { failures++; return {ok:false,status:503}; };
offlineDirectory.open();
assert.ok(offline.querySelector("[data-person=bob]"));
await tick();
assert.match(offline.querySelector(".xd-status").textContent,/HTTP 503/);
assert.ok(offline.querySelector("[data-person=bob]"));
offlineDirectory.open("Island");
await tick();
assert.ok(offline.querySelector("[data-person=bob]"));
assert.equal(failures,2,"do not wait for a second search against an unavailable server");
context.fetch = fetchOnline;
offlineDirectory.stop();

// An existing v2.1.4 checkpoint must survive a refusal, a pause and a reload.
const progressKey = "flowlens:x-directory:v1:progress";
const resultKey = "flowlens:x-directory:v1:result";
const checkpoint = JSON.stringify({done:false, savedAt:Date.now(), after:"User9295",
  count:9295, names:Array.from({length:9295},(_,i)=>"user"+(i+1)), total:2549457,
  photos:100, videos:50, missing:{photos:598,videos:1507,total:0}});
saved.clear();
saved.set(progressKey, checkpoint);
const fakeNow = {value:Date.now()};
context.Date = class extends Date { static now(){return fakeNow.value;} };
const realTimer = context.setTimeout;
const delays = [];
context.setTimeout = (fn,ms) => {
  if (ms >= 30000) {
    delays.push(ms);
    return setTimeout(()=>{fakeNow.value+=ms;fn();},25);
  }
  return realTimer(fn,ms);
};
const failed = status => ({ok:false,status});
const denied = failed(403);
const paths = [];
let mode = "denied";
context.fetch = async target => {
  const u = new URL(target);
  paths.push(u.pathname + u.search);
  if(mode === "limited") return {ok:false,status:429,headers:{get:()=>"120"}};
  if(mode === "public") return response({users:[coral],has_more:false});
  if(u.pathname.endsWith("/v2/users")) return denied;
  assert.equal(u.pathname,"/api/twitter/");
  assert.equal(u.searchParams.get("list"),"users");
  if(mode === "denied") return denied;
  if(mode === "empty") return response([]);
  return response(u.searchParams.get("after")==="User9295" ? [{username:"user9295"},coral] : []);
};
const paused = restored();
const stopping = paused.stats.onclick();
await new Promise(r=>setTimeout(r,5));
assert.match(paused.totals.textContent,/HTTP 403.*自动继续.*9,295/);
await paused.stats.onclick();
await stopping;
assert.match(paused.totals.textContent,/暂停/);
assert.equal(saved.get(progressKey),checkpoint);
assert.deepEqual(paths,["/api/twitter/v2/users?limit=25&after=User9295","/api/twitter/?list=users&after=User9295"]);
paths.length = 0;
mode = "empty";
const empty = restored();
await empty.stats.onclick();
assert.equal(paths.length,4,"one delayed attempt only, including public fallback");
assert.equal(saved.get(progressKey),checkpoint);
assert(!saved.has(resultKey));
assert.match(empty.totals.textContent,/已暂停.*403/);
mode = "limited";
paths.length=0;
const rate = restored();
const retrying = rate.stats.onclick();
await new Promise(r=>setTimeout(r,5));
assert.equal(delays.at(-1),120000);
assert.equal(paths.length,1);
mode="public";
await retrying;
assert.equal(paths.length,2);
assert.equal(paths[0],paths[1]);
assert.match(rate.totals.textContent,/合计 9,296 位博主 · 2,549,458 条媒体/);
saved.clear();
saved.set(progressKey,checkpoint);
mode="classic";
paths.length=0;
const resumed=restored();
await resumed.stats.onclick();
assert.equal(paths.length,3);
assert.equal(paths[2],"/api/twitter/?list=users&after=Coral");
assert.equal(saved.has(progressKey),false);
assert.match(resumed.totals.textContent,/合计 9,296 位博主 · 2,549,458 条媒体/);
assert.match(resumed.totals.textContent,/图片缺 598 人数据 · 视频缺 1,507 人数据/);
console.log("PASS 9295-person checkpoint, 403 cooldown, cancellation, empty fallback, Retry-After, cursor and duplicate handling");

paths.length=0;
context.fetch=async target=>{
  const u = new URL(target);
  paths.push(u.pathname+u.search);
  if (u.pathname.includes("/v2/")) return denied;
  assert.equal(u.searchParams.get("by"),"tag");
  assert.equal(u.searchParams.get("search"),"Island");
  return response([coral]);
};
const tagPanel=document.createElement("div");
const tags=context.createXDirectory(tagPanel);
tags.open("Island");
await tick();
assert.ok(tagPanel.querySelector("[data-person=coral]"));
assert.equal(paths.length,3);
assert.match(paths[1],/search\?q=Island&by=tag&limit=25/);
tags.open("Island");
await tick();
assert.equal(paths.length,5,"skip unavailable tag pagination on subsequent searches");
tags.stop();
context.fetch=fetchOnline;
context.setTimeout=realTimer;
context.Date=Date;
console.log("PASS public sidebar tag search after 403, legacy array format and remembered endpoint");

const cacheState = { active:true, mediaFilter:"all", columns:3, stage:{clientWidth:1200}, galleryQueue:[], xProfiles:true };
let calls = 0, complete;
const mock = { state:cacheState, Date, setTimeout, clearTimeout, AbortController, navigator:{connection:{}},
  activeGalleryQueueUrl:()=>site + "/Alice", document:{hidden:false}, window:{devicePixelRatio:1}, URL,
  fetchX810114ProfileData: async (url,signal) => {
    calls++;
    return new Promise((resolve,reject) => {
      complete = resolve;
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  }
};
vm.runInNewContext(["x810114ProfileName","xGridPreview","createXProfileLoader"].map(extract).join("\n"), mock);
const loader = mock.createXProfileLoader();
const orig = "https://video-cf.twimg.com/media/photo?format=jpg&name=orig";
assert.equal(mock.xGridPreview(orig), orig.replace("orig","small"));
assert.equal(mock.xGridPreview(orig + "&sig=x"),orig + "&sig=x");
const cover = orig.replace("/media/", "/ext_tw_video_thumb/123/img/");
assert.equal(mock.xGridPreview(cover),cover.replace("orig","small"));
assert.equal(mock.xGridPreview(cover + "&sig=x"),cover + "&sig=x");
mock.window.devicePixelRatio = 2;
assert.equal(mock.xGridPreview(orig),orig.replace("orig","medium"));
const bobUrl = site + "/Bob";
const aborter = new AbortController();
const full = {timeline:[{url:orig}],total_urls:1};
loader.prepare(bobUrl, 0);
await tick();
assert.equal(calls,1);
const joined = loader.read(bobUrl, aborter.signal);
complete(full);
assert.equal(await joined,full);
assert.equal(await loader.read(bobUrl, aborter.signal),full);
assert.equal(calls,1);
loader.stop();
mock.navigator.connection.saveData = true;
loader.prepare(bobUrl,0);
await tick();
assert.equal(calls,1);
mock.navigator.connection.saveData = false;
loader.prepare(bobUrl,0);
await tick();
const interrupted = loader.read(bobUrl,aborter.signal);
aborter.abort();
await assert.rejects(interrupted,{name:"AbortError"});
assert.equal(calls,2);
console.log("PASS shared warm-up and navigation, repeat cache, cancellation, data saver and signed URLs");
