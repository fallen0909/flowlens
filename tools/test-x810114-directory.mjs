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
let statsMode = "normal";
const requests = [];
const response = data => ({ ok: true, json: async () => data });
const state = { active: true, xCurrentCard: alice, gallerySwitchGeneration: 0 };
const context = {
  document, state, URL, URLSearchParams, AbortController, DOMException, location: { origin: site },
  localStorage: { getItem: key => key === "block-map" ? '{"hidden":true}' : null },
  setTimeout: (f,ms) => setTimeout(f,ms===800 || ms===350 ? 1 : ms), clearTimeout,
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
    if (q.get("limit")==="100") {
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
const stats = el(".xd-stats"), totals = el(".xd-totals");
await stats.onclick();
assert.match(totals.textContent,/公开列表合计 3 位博主 · 27 条媒体 · 图片缺 1 人数据 · 视频缺 1 人数据/);
statsMode = "stuck";
await stats.onclick();
assert.match(totals.textContent,/读取中断/);
statsMode = "normal";
await stats.onclick();
assert.match(totals.textContent,/合计 3 位/);
statsMode = "interrupted";
await stats.onclick();
assert.match(totals.textContent,/读取中断/);
statsMode = "normal";
const pending = stats.onclick();
directory.stop();
await pending;
assert.match(totals.textContent,/暂停/);
console.log("PASS case-insensitive unique counts, incomplete fields, stuck cursor, resume, errors and cancellation");
