// ==UserScript==
// @name         FlowLens mobile
// @namespace    local.flowlens.mobile.all
// @version      2.1.5
// @description  FlowLens mobile release.
// @match        *://*/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @connect      localhost
// @connect      127.0.0.1
// @connect      self
// @connect      video.twimg.com
// @connect      video-cf.twimg.com
// @connect      pbs.twimg.com
// @connect      twimg.moonchan.xyz
// @connect      x.moonchan.xyz
// @connect      img.xchina.io
// @connect      upload.xchina.io
// @downloadURL  https://raw.githubusercontent.com/fallen0909/flowlens/codex/extension-stability-performance/flowlens-mobile-all-preview.user.js
// @updateURL    https://raw.githubusercontent.com/fallen0909/flowlens/codex/extension-stability-performance/flowlens-mobile-all-preview.user.js
// ==/UserScript==

// FlowLens module: src/core/version.js
(() => {
  const VERSION = "2.1.5";
  window.__FlowLensVersion = Object.freeze({ name: "FlowLens", version: VERSION, channel: "stable", releaseDate: "2026-12-29", features: Object.freeze(["settings-modules", "reliable-slideshow", "video-auto-advance", "flj-park-feed", "x810114-fast-start", "x810114-directory", "gallery-locale-dedupe", "gallery-previews", "xchina-album-pagination", "visible-media-recovery", "compact-media-filter", "mobile-video-gestures"]), source: "src/core/version.js" });
  window.__FLOWLENS_VERSION__ = VERSION;
  window.__flowLensGetVersion = () => window.__FlowLensVersion;
})();

// FlowLens module: src/core/global-settings.js
(() => {
  if (window.__flowLensGlobalSettings) return;
  window.__flowLensGlobalSettings = true;
  if (window.__flowLensSettingsStore || typeof GM_getValue !== "function") return;
  const SETTINGS_KEY = "flowlens-settings-v2";
  const GLOBAL_KEY = "flowlens-global-settings-v2";
  const SYNC_KEYS = ["launchHidden", "launchCompact", "autoFullscreen", "videoPreview", "theme", "columns", "autoScrollSpeed", "lightboxAutoDelay"];
  const parse = value => { try { return typeof value === "string" ? JSON.parse(value) || {} : value || {}; } catch { return {}; } };
  const pick = value => Object.fromEntries(SYNC_KEYS.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
  function readLocal() { try { return parse(localStorage.getItem(SETTINGS_KEY)); } catch { return {}; } }
  function readGlobal() { try { return pick(parse(GM_getValue(GLOBAL_KEY, "{}"))); } catch { return {}; } }
  function apply() {
    const settings = { ...readLocal(), ...readGlobal() };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
    document.documentElement.classList.toggle("xiv-fl-launch-hidden", settings.launchHidden === true);
    window.dispatchEvent(new CustomEvent("flowlens:settings-updated", { detail: settings }));
    return settings;
  }
  // Save only explicit changes; a background tab cannot overwrite newer values.
  function sync(patch = {}) {
    const changed = pick(patch);
    if (Object.keys(changed).length) {
      try { GM_setValue(GLOBAL_KEY, JSON.stringify({ ...readGlobal(), ...changed })); } catch {}
    }
    return apply();
  }
  window.__flowLensApplyGlobalSettings = apply;
  window.__flowLensSyncGlobalSettings = sync;
  apply();
  if (typeof GM_addValueChangeListener === "function") {
    GM_addValueChangeListener(GLOBAL_KEY, (_key, _old, _next, remote) => { if (remote) apply(); });
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") apply(); });
})();

// FlowLens module: src/patches/x810114-safe-start.js
(() => {
  if (window.__flowLensX810114SafeStartPatch) return;
  window.__flowLensX810114SafeStartPatch = true;

  function isTarget() {
    try {
      return /(^|\.)x\.810114\.xyz$/i.test(location.hostname);
    } catch {
      return false;
    }
  }

  if (!isTarget()) return;

  const AUTO_OPEN_KEY = "flowlens-gallery-queue-auto-open";

  function clearAutoOpen() {
    try { sessionStorage.removeItem(AUTO_OPEN_KEY); } catch {}
  }

  clearAutoOpen();
  window.addEventListener("pageshow", clearAutoOpen, true);
  window.addEventListener("beforeunload", clearAutoOpen, true);

  try {
    const originalGetItem = Storage.prototype.getItem;
    if (!Storage.prototype.__flowLensX810114SafeGetItem) {
      Object.defineProperty(Storage.prototype, "__flowLensX810114SafeGetItem", { value: true, configurable: true });
      Storage.prototype.getItem = function flowLensSafeGetItem(key) {
        if (this === sessionStorage && key === AUTO_OPEN_KEY && isTarget()) return "";
        return originalGetItem.call(this, key);
      };
    }
  } catch {
    // Storage can be locked down on some browsers; clearing the key above is enough for normal cases.
  }
})();

// FlowLens module: src/patches/item-gallery.js
(() => {
  if (window.__flowLensItemGalleryPatch) return;
  window.__flowLensItemGalleryPatch = true;

  const VERSION = window.__FLOWLENS_VERSION__ || "1.7.3";
  const HOST_RE = /(^|\.)meitulu\.(?:me|cc|com|net|org)$/i;
  const ITEM_RE = /^\/item\/(\d+)(?:_(\d+))?\.html$/i;
  const IMAGE_RE = /\.(?:avif|gif|jpe?g|png|webp)(?:[?#]|$)/i;
  const BAD_URL_RE = /(?:^|[/?#&_.-])(?:logo|icon|favicon|sprite|button|btn|banner|ad|ads|advert|avatar|qrcode|weixin|wechat|loading|placeholder)(?:[/?#&_.=-]|$)/i;
  const BAD_CONTAINER_RE = /(?:recommend|related|rel-|sidebar|side-bar|footer|header|nav|menu|pager|pagebar|pagination|comment|share|tag|tags|广告|推薦|推荐|相關|相关|热门)/i;
  const MAX_PAGES = 120;
  const FETCH_CONCURRENCY = 2;
  const INJECT_ID = "flowlens-item-gallery-preload";

  const state = {
    started: false,
    done: false,
    pages: new Set(),
    images: new Set(),
    failures: 0
  };

  function isTargetUrl(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      return HOST_RE.test(parsed.hostname) && ITEM_RE.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function pageInfo(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      const match = parsed.pathname.match(ITEM_RE);
      if (!match || !HOST_RE.test(parsed.hostname)) return null;
      return {
        origin: parsed.origin,
        host: parsed.hostname,
        id: match[1],
        page: Number(match[2] || 1)
      };
    } catch {
      return null;
    }
  }

  function pageUrl(info, page) {
    if (!info || !page || page < 1) return "";
    return `${info.origin}/item/${info.id}${page === 1 ? "" : `_${page}`}.html`;
  }

  function pageNumberFromUrl(raw, info = pageInfo()) {
    try {
      const parsed = new URL(raw, location.href);
      const match = parsed.pathname.match(ITEM_RE);
      if (!match || !HOST_RE.test(parsed.hostname)) return 0;
      if (info?.id && match[1] !== info.id) return 0;
      return Number(match[2] || 1);
    } catch {
      return 0;
    }
  }

  function absoluteUrl(raw, base = location.href) {
    const text = String(raw || "").trim();
    if (!text || /^javascript:|^data:/i.test(text)) return "";
    try {
      return new URL(cleanUrlText(text), base).href;
    } catch {
      return "";
    }
  }

  function cleanUrlText(text) {
    return String(text || "")
      .replace(/&amp;/g, "&")
      .replace(/\\\//g, "/")
      .replace(/\\u002f/gi, "/")
      .replace(/\\u0026/gi, "&")
      .replace(/^['\"]|['\"]$/g, "")
      .trim();
  }

  function isImageUrl(url) {
    if (!url || !IMAGE_RE.test(url)) return false;
    if (BAD_URL_RE.test(url)) return false;
    try {
      const parsed = new URL(url, location.href);
      if (!/^https?:$/i.test(parsed.protocol)) return false;
      return true;
    } catch {
      return false;
    }
  }

  function isBlockedNode(node) {
    if (!node?.closest) return false;
    if (node.closest("script, style, noscript, iframe, header, footer, nav, aside")) return true;
    let current = node;
    for (let depth = 0; current && depth < 7; depth += 1) {
      const marker = [
        current.id,
        typeof current.className === "string" ? current.className : "",
        current.getAttribute?.("role"),
        current.getAttribute?.("aria-label"),
        current.getAttribute?.("title")
      ].join(" ");
      if (BAD_CONTAINER_RE.test(marker)) return true;
      current = current.parentElement;
    }
    return false;
  }

  function candidateFromImg(img, base) {
    const attrs = [
      "file",
      "zoomfile",
      "data-file",
      "data-zoomfile",
      "data-original",
      "data-src",
      "data-lazy-src",
      "data-url",
      "data-full",
      "data-large",
      "data-zoom",
      "currentSrc",
      "src"
    ];
    for (const attr of attrs) {
      const raw = attr === "currentSrc" ? img.currentSrc : img.getAttribute?.(attr);
      const url = absoluteUrl(raw, base);
      if (isImageUrl(url)) return url;
    }
    const srcset = img.getAttribute?.("srcset") || img.getAttribute?.("data-srcset") || "";
    if (srcset) {
      const last = srcset.split(",").map((item) => item.trim().split(/\s+/)[0]).filter(Boolean).pop();
      const url = absoluteUrl(last, base);
      if (isImageUrl(url)) return url;
    }
    return "";
  }

  function mainRoots(doc) {
    const selectors = [
      "article",
      "main",
      "#content",
      ".content",
      ".article",
      ".article-content",
      ".entry-content",
      ".post-content",
      ".photo",
      ".photos",
      ".picture",
      ".gallery",
      ".show",
      ".tuji",
      ".item",
      ".post",
      ".entry",
      ".box"
    ].join(",");
    const roots = Array.from(doc.querySelectorAll(selectors))
      .filter((node) => !isBlockedNode(node));
    return roots.length ? roots : [doc.body || doc.documentElement];
  }

  function addImage(url, list) {
    const clean = absoluteUrl(url, location.href);
    if (!isImageUrl(clean)) return;
    const key = clean.replace(/[#].*$/, "");
    if (state.images.has(key)) return;
    state.images.add(key);
    list.push(clean);
  }

  function extractImageUrls(doc, base) {
    const urls = [];
    const roots = mainRoots(doc);
    for (const root of roots) {
      root.querySelectorAll?.("img").forEach((img) => {
        if (isBlockedNode(img)) return;
        addImage(candidateFromImg(img, base), urls);
      });
      root.querySelectorAll?.("source[src], a[href], link[href]").forEach((node) => {
        if (isBlockedNode(node)) return;
        const raw = node.getAttribute("src") || node.getAttribute("href") || "";
        addImage(absoluteUrl(raw, base), urls);
      });
    }

    if (!urls.length) {
      const html = doc.documentElement?.innerHTML || "";
      const attrRe = /(?:src|href|file|zoomfile|data-file|data-zoomfile|data-original|data-src|data-lazy-src|data-url|data-full|data-large|data-zoom)=['\"]([^'\"]+\.(?:avif|gif|jpe?g|png|webp)(?:[^'\"]*)?)['\"]/gi;
      for (const match of html.matchAll(attrRe)) addImage(absoluteUrl(match[1], base), urls);
      const fullRe = /https?:\\?\/\\?\/[^'\"<>\s)]+\.(?:avif|gif|jpe?g|png|webp)(?:\?[^'\"<>\s)]*)?/gi;
      for (const match of html.matchAll(fullRe)) addImage(absoluteUrl(match[0], base), urls);
    }
    return urls;
  }

  function discoverPageNumbers(doc, base) {
    const info = pageInfo(base);
    if (!info) return [];
    const nums = new Set([info.page || 1]);
    doc.querySelectorAll("a[href]").forEach((link) => {
      const num = pageNumberFromUrl(absoluteUrl(link.getAttribute("href"), base), info);
      if (num > 0 && num <= MAX_PAGES) nums.add(num);
    });

    const text = (doc.body?.textContent || "").replace(/\s+/g, " ");
    for (const match of text.matchAll(/(?:^|\D)(\d{1,3})(?=\s*(?:下一页|尾页|末页|下页|>>|»|$))/g)) {
      const value = Number(match[1]);
      if (value > 1 && value <= MAX_PAGES) nums.add(value);
    }
    const max = Math.max(...nums);
    if (max > 1) {
      for (let i = 1; i <= max; i += 1) nums.add(i);
    }
    return Array.from(nums).sort((a, b) => a - b);
  }

  function ensureInjectContainer() {
    let container = document.getElementById(INJECT_ID);
    if (container) return container;
    container = document.createElement("div");
    container.id = INJECT_ID;
    container.setAttribute("aria-hidden", "true");
    container.style.cssText = "position:absolute!important;left:-99999px!important;top:0!important;width:360px!important;min-height:1px!important;opacity:.01!important;pointer-events:none!important;overflow:hidden!important;z-index:-1!important;";
    (document.body || document.documentElement).appendChild(container);
    return container;
  }

  function injectUrls(urls) {
    if (!urls.length) return 0;
    const container = ensureInjectContainer();
    let added = 0;
    for (const url of urls) {
      const key = url.replace(/[#].*$/, "");
      if (document.querySelector(`#${INJECT_ID} img[data-fl-key="${cssEscape(key)}"]`)) continue;
      const link = document.createElement("a");
      link.href = url;
      link.dataset.flItemGallery = "true";
      link.style.cssText = "display:block!important;width:320px!important;min-height:420px!important;margin:0!important;padding:0!important;";
      const img = document.createElement("img");
      img.src = url;
      img.dataset.original = url;
      img.dataset.flKey = key;
      img.loading = "eager";
      img.decoding = "async";
      img.alt = "FlowLens gallery image";
      img.style.cssText = "display:block!important;width:320px!important;height:480px!important;object-fit:contain!important;";
      link.appendChild(img);
      container.appendChild(link);
      added += 1;
    }
    if (added) {
      document.dispatchEvent(new CustomEvent("flowlens:item-gallery:ready", { detail: { added, total: state.images.size } }));
      const status = document.getElementById("xiv-status");
      if (status) status.textContent = `已补齐分页图片 ${state.images.size} 张`;
    }
    return added;
  }

  function cssEscape(value) {
    if (window.CSS?.escape) return CSS.escape(value);
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function gmFetchText(url) {
    const gmRequest = typeof GM_xmlhttpRequest === "function"
      ? GM_xmlhttpRequest
      : (typeof GM !== "undefined" && typeof GM.xmlHttpRequest === "function" ? GM.xmlHttpRequest.bind(GM) : null);
    if (!gmRequest) return Promise.reject(new Error("GM_xmlhttpRequest unavailable"));
    return new Promise((resolve, reject) => {
      gmRequest({
        method: "GET",
        url,
        timeout: 30000,
        headers: { Accept: "text/html,application/xhtml+xml" },
        onload: (response) => {
          const status = Number(response.status || 0);
          if (status >= 200 && status < 300) resolve(response.responseText || "");
          else reject(new Error(`HTTP ${status || 0}`));
        },
        onerror: () => reject(new Error("request failed")),
        ontimeout: () => reject(new Error("request timeout"))
      });
    });
  }

  async function fetchHtml(url) {
    try {
      const res = await fetch(url, { credentials: "include", cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (error) {
      return gmFetchText(url);
    }
  }

  async function run() {
    if (state.started || !isTargetUrl()) return;
    state.started = true;
    const info = pageInfo();
    if (!info) return;

    try {
      const currentUrls = extractImageUrls(document, location.href);
      injectUrls(currentUrls);
      const pageNumbers = discoverPageNumbers(document, location.href);
      const urls = pageNumbers
        .map((num) => pageUrl(info, num))
        .filter(Boolean)
        .filter((url, index, array) => array.indexOf(url) === index)
        .slice(0, MAX_PAGES);

      urls.forEach((url) => state.pages.add(url));
      let cursor = 0;
      const worker = async () => {
        while (cursor < urls.length) {
          const url = urls[cursor++];
          if (!url || url === location.href) continue;
          try {
            const html = await fetchHtml(url);
            if (/正在进行安全验证|cloudflare|cf-browser-verification|Just a moment/i.test(html)) {
              state.failures += 1;
              continue;
            }
            const doc = new DOMParser().parseFromString(html, "text/html");
            const found = extractImageUrls(doc, url);
            injectUrls(found);
          } catch {
            state.failures += 1;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, Math.max(1, urls.length)) }, worker));
    } finally {
      state.done = true;
      window.__FlowLensItemGallery = {
        version: VERSION,
        pages: state.pages.size,
        images: state.images.size,
        failures: state.failures,
        done: state.done
      };
    }
  }

  function scheduleRun(delay = 300) {
    window.setTimeout(run, delay);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => scheduleRun(500), { once: true });
  } else {
    scheduleRun(500);
  }
  document.addEventListener("click", (event) => {
    if (event.target?.closest?.("#xiv-launch")) scheduleRun(0);
  }, true);
})();

// FlowLens module: src/patches/xchina-ad-filter.js
(() => {
  if (window.__flowLensXchinaAdFilter) return;
  window.__flowLensXchinaAdFilter = true;

  const BLOCKED_NAMES = ["6a38baf0e4f9b.webp", "6914a1e352a47.webp"];

  function isXchinaPhotoPage() {
    try {
      const parsed = new URL(location.href);
      return /(^|\.)xchina\.co$/i.test(parsed.hostname) && /^\/photo\//i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function normalized(value) {
    return String(value || "").replaceAll("\\/", "/").replace(/\\u002f/gi, "/").replaceAll("&amp;", "&").toLowerCase();
  }

  function isBlockedValue(value) {
    const text = normalized(value);
    return !!text && BLOCKED_NAMES.some((name) => text.includes(name));
  }

  function nodeHasBlockedMedia(node) {
    if (!node?.getAttribute) return false;
    const attrs = ["src", "href", "poster", "file", "zoomfile", "data-file", "data-zoomfile", "data-src", "data-original", "data-lazy-src", "data-url", "data-full", "data-large", "srcset", "data-srcset", "style"];
    return attrs.some((attr) => isBlockedValue(node.getAttribute(attr)));
  }

  function removeBlockedNodes(root = document) {
    if (!isXchinaPhotoPage()) return;
    const scope = root?.querySelectorAll ? root : document;
    scope.querySelectorAll("img, source, picture, a, iframe, [style], [srcset], [data-srcset], [data-src], [data-original], [data-url], [data-full], [data-large]").forEach((node) => {
      if (!nodeHasBlockedMedia(node)) return;
      const container = node.closest?.("a, picture, figure, iframe") || node;
      container.remove?.();
    });
  }

  window.__flowLensIsBlockedXchinaMedia = isBlockedValue;
  window.__flowLensCleanXchinaText = (text) => {
    let next = String(text || "");
    for (const name of BLOCKED_NAMES) {
      next = next.replace(new RegExp(`https?:[^\"'()<>\\s]+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "gi"), "");
      next = next.replaceAll(name, "");
    }
    return next;
  };

  removeBlockedNodes(document);
  const observer = new MutationObserver(() => removeBlockedNodes(document));
  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset", "href", "style", "data-src", "data-original", "data-url", "data-full", "data-large"] });
  }
})();

// FlowLens module: src/patches/media-filter-center.js
(() => {
  if (window.__flowLensMediaFilterCenter) return;
  window.__flowLensMediaFilterCenter = true;

  const STORE_KEY = "flowlens-media-filter-center-v1";
  const MAX_LOG = 80;
  const defaultConfig = {
    enabled: true,
    smart: true,
    diagnostics: true,
    showTileButton: true,
    hosts: "",
    terms: "6a38baf0e4f9b.webp\n6914a1e352a47.webp"
  };
  const logs = [];
  const adapters = [];
  let timer = 0;
  let cachedConfig = null;
  let compiledTerms = [];
  let compiledHosts = [];
  let fullApplyPending = false;
  const pendingTiles = new Set();

  function readConfig() {
    if (!cachedConfig) {
      try { cachedConfig = { ...defaultConfig, ...(JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {}) }; }
      catch { cachedConfig = { ...defaultConfig }; }
      compiledTerms = splitLines(cachedConfig.terms).map(item => item.toLowerCase());
      compiledHosts = splitLines(cachedConfig.hosts).map(item => item.toLowerCase());
    }
    return { ...cachedConfig };
  }

  function writeConfig(next) {
    const config = { ...readConfig(), ...next };
    try { localStorage.setItem(STORE_KEY, JSON.stringify(config)); } catch {}
    cachedConfig = null;
    refreshUi();
    scheduleApply(10);
    return config;
  }

  function splitLines(text) { return String(text || "").split(/[\n,;]/).map((item) => item.trim()).filter(Boolean); }
  function clean(value) { return String(value || "").replaceAll("\\/", "/").replace(/\\u002f/gi, "/").replaceAll("&amp;", "&"); }

  function urlInfo(value) {
    try {
      const parsed = new URL(clean(value), location.href);
      return { href: parsed.href, host: parsed.hostname.toLowerCase(), path: parsed.pathname.toLowerCase(), name: (parsed.pathname.split("/").pop() || "").toLowerCase() };
    } catch {
      const text = clean(value).toLowerCase();
      return { href: text, host: "", path: text, name: text.split(/[/?#]/)[0].split("/").pop() || text };
    }
  }

  function currentAdapter() {
    const url = location.href;
    return adapters.find((item) => { try { return item.match?.(url); } catch { return false; } }) || null;
  }

  function registerAdapter(adapter) {
    if (!adapter?.id || adapters.some((item) => item.id === adapter.id)) return;
    adapters.push(adapter);
  }

  function reasonFor(value, node = null) {
    if (!value) return "";
    const config = readConfig();
    if (!config.enabled || !value) return "";
    const info = urlInfo(value);
    const hay = `${info.href} ${info.name} ${node?.textContent || ""}`.toLowerCase();
    const term = compiledTerms.find((item) => hay.includes(item));
    if (term) return `关键词：${term}`;
    const hostRule = compiledHosts.find((item) => info.host === item || info.host.endsWith(`.${item}`));
    if (hostRule) return `来源域名：${hostRule}`;
    const adapterReason = currentAdapter()?.reason?.(info, node, config);
    if (adapterReason) return adapterReason;
    if (config.smart && node) {
      const label = [node.getAttribute?.("alt"), node.getAttribute?.("title"), node.getAttribute?.("aria-label"), node.closest?.("a")?.textContent, node.textContent].join(" ");
      if (/广告|推广|下载|扫码|官方APP|APP下载|sponsor|promo|banner/i.test(label)) return "周边文字";
      // Decoded/source dimensions do not force layout or measure virtual placeholders.
      const media = node.matches?.("img,video") ? node : node.querySelector?.("img,video");
      const width = media?.naturalWidth || media?.videoWidth || Number(media?.getAttribute?.("width")) || 0;
      const height = media?.naturalHeight || media?.videoHeight || Number(media?.getAttribute?.("height")) || 0;
      if (width > 260 && height > 40 && width / height > 2.6) return "横幅比例";
    }
    return "";
  }

  function nodeReason(node) {
    if (!node?.getAttribute) return "";
    const attrs = ["src", "currentSrc", "href", "poster", "file", "zoomfile", "data-file", "data-zoomfile", "data-src", "data-original", "data-lazy-src", "data-url", "data-full", "data-large", "srcset", "data-srcset", "style"];
    for (const attr of attrs) {
      const value = attr === "currentSrc" ? node.currentSrc : node.getAttribute(attr);
      if (!value) continue;
      const reason = reasonFor(value, node);
      if (reason) return reason;
    }
    return "";
  }

  function logBlocked(url, reason) {
    if (!readConfig().diagnostics) return;
    const latest = logs[0];
    if (latest?.url === String(url || "").slice(0, 220) && latest?.reason === reason) return;
    logs.unshift({ url: String(url || "").slice(0, 220), reason, time: new Date().toLocaleTimeString() });
    logs.splice(MAX_LOG);
    refreshLog();
  }

  function hideTile(tile, reason) {
    const url = tile?.dataset?.url || tile?.querySelector?.("img,video")?.dataset?.sourceUrl || "";
    logBlocked(url, reason);
    tile.hidden = true;
    tile.dataset.flFilteredOut = "true";
    tile.dataset.flFilteredReason = reason;
  }

  function addTerm(value) {
    const info = urlInfo(value);
    const marker = info.name || info.href;
    if (!marker) return;
    const config = readConfig();
    const terms = splitLines(config.terms);
    if (!terms.some((item) => item.toLowerCase() === marker.toLowerCase())) terms.push(marker);
    writeConfig({ terms: terms.join("\n") });
  }

  function currentLightboxUrl() {
    const media = document.querySelector("#xiv-lightbox > img, #xiv-lightbox > video, #xiv-lightbox > iframe[data-media-url]");
    return media?.dataset?.mediaUrl || media?.currentSrc || media?.src || media?.dataset?.sourceUrl || "";
  }

  function decorateTile(tile, config = readConfig()) {
    if (!config.showTileButton || tile.querySelector(".fl-mf-block")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fl-mf-block";
    button.title = "拉黑这张图";
    button.textContent = "×";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const url = tile.dataset.url || tile.querySelector("img,video")?.src || "";
      addTerm(url);
      hideTile(tile, "手动拉黑");
      finishApply();
    }, true);
    tile.appendChild(button);
  }

  function finishApply(tiles) {
    window.__flowLensControl?.refreshMediaFilter?.(tiles);
    window.__flowLensControl?.compactVisibleLabels?.();
    window.dispatchEvent(new CustomEvent("flowlens:media-filter-applied"));
  }

  function applyFilters(candidates = null) {
    const config = readConfig();
    document.documentElement.dataset.flMediaFilter = config.enabled ? "true" : "false";
    const tiles = candidates ? [...candidates].filter(tile => tile.isConnected) : [...document.querySelectorAll("#xiv-grid .xiv-tile")];
    tiles.forEach((tile) => {
      decorateTile(tile, config);
      if (!config.enabled) {
        if (tile.dataset.flFilteredOut === "true") tile.hidden = false;
        delete tile.dataset.flFilteredOut;
        delete tile.dataset.flFilteredReason;
        return;
      }
      const reason = reasonFor(tile.dataset.url, tile) || nodeReason(tile);
      if (reason) hideTile(tile, reason);
      else if (tile.dataset.flFilteredOut === "true") {
        tile.hidden = false;
        delete tile.dataset.flFilteredOut;
        delete tile.dataset.flFilteredReason;
      }
    });
    const lb = document.querySelector("#xiv-lightbox[data-active='true']");
    const url = currentLightboxUrl();
    const reason = url ? reasonFor(url, lb) : "";
    if (reason && window.__flowLensControl?.showAdjacent) {
      logBlocked(url, reason);
      window.__flowLensControl.showAdjacent(1);
    }
    finishApply(tiles);
  }

  function scheduleApply(delay = 220, tiles = null) {
    if (tiles) tiles.forEach(tile => pendingTiles.add(tile));
    else fullApplyPending = true;
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      const candidates = fullApplyPending ? null : [...pendingTiles];
      fullApplyPending = false;
      pendingTiles.clear();
      applyFilters(candidates);
    }, delay);
  }

  function installStyle() {
    if (document.getElementById("fl-media-filter-style")) return;
    const style = document.createElement("style");
    style.id = "fl-media-filter-style";
    style.textContent = `
      .fl-mf-section { margin-top: 12px; border-radius: 12px; background: rgba(255,255,255,.055); overflow: hidden; }
      #xiv-root[data-theme='light'] .fl-mf-section { background: rgba(0,0,0,.035); }
      .fl-mf-section summary { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 11px 12px; cursor: pointer; list-style: none; font: 850 12px/1.3 system-ui, sans-serif; }
      .fl-mf-section summary::-webkit-details-marker { display: none; }
      .fl-mf-section summary::after { content: '›'; transform: rotate(90deg); font-size: 18px; opacity: .55; transition: transform .18s ease; }
      .fl-mf-section details[open] summary::after { transform: rotate(-90deg); }
      .fl-mf-body { padding: 0 12px 12px; }
      .fl-mf-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 34px; margin: 2px 0; font-size: 12px; }
      .fl-mf-row input[type='checkbox'] { appearance: none; width: 36px; height: 20px; margin: 0; border: 1px solid rgba(127,127,127,.28); border-radius: 999px; background: radial-gradient(circle at 10px 50%, #fff 0 6px, transparent 6.5px), rgba(127,127,127,.3); cursor: pointer; }
      .fl-mf-row input[type='checkbox']:checked { border-color: #4f72ff; background: radial-gradient(circle at 25px 50%, #fff 0 6px, transparent 6.5px), #4f72ff; }
      .fl-mf-hint { margin: 8px 0 5px; color: rgba(255,255,255,.56); font-size: 11px; line-height: 1.35; }
      #xiv-root[data-theme='light'] .fl-mf-hint { color: rgba(0,0,0,.5); }
      .fl-mf-section textarea { width: 100%; min-height: 48px; max-height: 110px; resize: vertical; box-sizing: border-box; border-radius: 9px; border: 1px solid rgba(255,255,255,.14); background: rgba(0,0,0,.16); color: inherit; padding: 8px; font: 12px/1.4 ui-monospace, monospace; }
      .fl-mf-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
      .fl-mf-actions button { width: auto !important; min-width: 0 !important; height: 32px !important; border: 0; border-radius: 9px; padding: 0 10px !important; font-size: 11px !important; font-weight: 800; cursor: pointer; }
      .fl-mf-log { max-height: 120px; overflow: auto; margin-top: 8px; font-size: 11px; opacity: .86; white-space: pre-wrap; }
      .fl-mf-block { position: absolute; top: 7px; right: 7px; z-index: 5; width: 25px; height: 25px; border-radius: 999px; border: 0; background: rgba(0,0,0,.56); color: white; font: 900 18px/1 system-ui; opacity: 0; pointer-events: auto; }
      .xiv-tile:hover .fl-mf-block, .fl-mf-block:focus { opacity: 1; }
      #xiv-root[data-theme='light'] .fl-mf-section textarea { background: rgba(255,255,255,.88); color: #151515; border-color: rgba(0,0,0,.16); }
    `;
    document.documentElement.appendChild(style);
  }

  function ensureUi() {
    const panel = document.querySelector(".xiv-panel[data-panel='settings']");
    if (!panel || panel.querySelector(".fl-mf-section")) return;
    const section = document.createElement("section");
    section.className = "fl-mf-section";
    section.innerHTML = `
        <h4>广告过滤</h4>
        <div class="fl-mf-body">
          <label class="fl-mf-row"><span>启用识别过滤</span><input type="checkbox" data-fl-mf="enabled"></label>
          <label class="fl-mf-row"><span>智能识别</span><input type="checkbox" data-fl-mf="smart"></label>
          <label class="fl-mf-row"><span>显示拉黑按钮</span><input type="checkbox" data-fl-mf="showTileButton"></label>
          <label class="fl-mf-row"><span>记录过滤原因</span><input type="checkbox" data-fl-mf="diagnostics"></label>
          <div class="fl-mf-hint">来源域名过滤（一行一个）</div>
          <textarea data-fl-mf="hosts" placeholder="例如：example.com"></textarea>
          <div class="fl-mf-hint">图片黑名单或关键词（一行一个）</div>
          <textarea data-fl-mf="terms"></textarea>
          <div class="fl-mf-actions"><button type="button" data-fl-mf-action="block-current">拉黑当前大图</button><button type="button" data-fl-mf-action="apply">重新过滤</button><button type="button" data-fl-mf-action="clear-log">清空日志</button></div>
          <div class="fl-mf-hint" data-fl-mf-adapter></div>
          <div class="fl-mf-log" data-fl-mf-log></div>
        </div>
    `;
    panel.appendChild(section);
    section.addEventListener("change", onUiChange);
    section.addEventListener("click", onUiClick);
    refreshUi();
  }

  function onUiChange(event) {
    const key = event.target?.dataset?.flMf;
    if (!key) return;
    const value = event.target.type === "checkbox" ? event.target.checked : event.target.value;
    writeConfig({ [key]: value });
  }

  function onUiClick(event) {
    const action = event.target?.dataset?.flMfAction;
    if (!action) return;
    if (action === "apply") applyFilters();
    if (action === "clear-log") { logs.length = 0; refreshLog(); }
    if (action === "block-current") {
      const url = currentLightboxUrl();
      if (url) addTerm(url);
      applyFilters();
    }
  }

  function refreshUi() {
    const section = document.querySelector(".fl-mf-section");
    if (!section) return;
    const config = readConfig();
    section.querySelectorAll("[data-fl-mf]").forEach((node) => {
      const key = node.dataset.flMf;
      if (node.type === "checkbox") node.checked = !!config[key];
      else node.value = String(config[key] || "");
    });
    const label = section.querySelector("[data-fl-mf-adapter]");
    const text = `当前站点适配器：${currentAdapter()?.name || "通用"}`;
    if (label && label.textContent !== text) label.textContent = text;
    refreshLog();
  }

  function refreshLog() {
    const log = document.querySelector("[data-fl-mf-log]");
    if (!log) return;
    const text = logs.length ? logs.map((item) => `${item.time}｜${item.reason}｜${item.url}`).join("\n") : "暂无过滤记录";
    if (log.textContent !== text) log.textContent = text;
  }

  registerAdapter({
    id: "xchina-photo",
    name: "xchina 图库",
    match: (url) => /^https?:\/\/(?:[a-z0-9-]+\.)*xchina\.co\/photo\//i.test(url),
    reason(info, node, config) {
      if (!config.smart) return "";
      const text = [node?.textContent, node?.getAttribute?.("alt"), node?.getAttribute?.("title")].join(" ");
      if (/galgameclub|姬游社|PC\+安卓|APP下载|删除被禁止|收录绝版/i.test(text)) return "xchina 推广图";
      return "";
    }
  });

  window.__flowLensMediaFilter = { readConfig, writeConfig, reasonFor, addTerm, registerAdapter, applyFilters };
  installStyle();
  const observer = new MutationObserver((records) => {
    const added = new Set();
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.id === "xiv-root") ensureUi();
      if (node.matches?.(".xiv-tile")) added.add(node);
      else node.querySelectorAll?.(".xiv-tile").forEach(tile => added.add(tile));
    }
    if (added.size) { ensureUi(); scheduleApply(80, added); }
  });
  if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("storage", event => {
    if (event.key !== STORE_KEY && event.key !== null) return;
    cachedConfig = null;
    refreshUi();
    scheduleApply(10);
  });
  document.addEventListener("load", event => {
    const tile = event.target?.closest?.("#xiv-grid .xiv-tile");
    if (tile) scheduleApply(80, [tile]);
  }, true);
  document.addEventListener("click", (event) => {
    if (event.target?.closest?.(".fl-mf-section, .fl-mf-block")) scheduleApply(80);
  }, true);
  ensureUi();
  scheduleApply(300);
})();

// FlowLens module: src/patches/site-adapter-center.js
(() => {
  if (window.__flowLensSiteAdapterCenter) return;
  window.__flowLensSiteAdapterCenter = true;

  let timer = 0;

  function root() { return document.getElementById("xiv-root"); }
  function panel() { return root()?.querySelector(".xiv-panel[data-panel='settings']"); }
  function status() {
    try { return window.__flowLensControl?.getAdapterStatus?.() || null; } catch { return null; }
  }
  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function installStyle() {
    if (document.getElementById("fl-site-adapter-style")) return;
    const style = document.createElement("style");
    style.id = "fl-site-adapter-style";
    style.textContent = `
      #xiv-root .fl-site-adapter-section {
        margin-top: 12px !important;
        padding-top: 12px !important;
        border-top: 1px solid rgba(255,255,255,.14) !important;
      }
      #xiv-root[data-theme="light"] .fl-site-adapter-section {
        border-top-color: rgba(0,0,0,.1) !important;
      }
      #xiv-root .fl-site-adapter-section h4 {
        margin: 0 0 9px !important;
        font-size: 14px !important;
      }
      #xiv-root .fl-site-adapter-grid {
        display: grid !important;
        grid-template-columns: 1fr 1fr !important;
        gap: 7px !important;
      }
      #xiv-root .fl-site-adapter-card {
        min-width: 0 !important;
        padding: 9px !important;
        border-radius: 10px !important;
        background: rgba(255,255,255,.08) !important;
      }
      #xiv-root[data-theme="light"] .fl-site-adapter-card {
        background: rgba(0,0,0,.045) !important;
      }
      #xiv-root .fl-site-adapter-card b,
      #xiv-root .fl-site-adapter-card span {
        display: block !important;
        min-width: 0 !important;
        overflow: hidden !important;
        text-overflow: ellipsis !important;
        white-space: nowrap !important;
      }
      #xiv-root .fl-site-adapter-card b {
        font-size: 11px !important;
        opacity: .62 !important;
        margin-bottom: 4px !important;
      }
      #xiv-root .fl-site-adapter-card span {
        font-size: 13px !important;
        font-weight: 850 !important;
      }
      #xiv-root .fl-site-adapter-tags {
        display: flex !important;
        flex-wrap: wrap !important;
        gap: 6px !important;
        margin: 8px 0 !important;
      }
      #xiv-root .fl-site-adapter-tags span {
        max-width: 100% !important;
        padding: 5px 8px !important;
        border-radius: 999px !important;
        background: rgba(79,140,255,.18) !important;
        color: inherit !important;
        font-size: 12px !important;
        font-weight: 850 !important;
        overflow: hidden !important;
        text-overflow: ellipsis !important;
        white-space: nowrap !important;
      }
      @media (max-width: 560px) {
        #xiv-root .fl-site-adapter-grid { grid-template-columns: 1fr !important; }
      }
    `;
    document.documentElement.appendChild(style);
  }

  function render() {
    const target = panel();
    if (!target) return;
    installStyle();
    let section = target.querySelector(".fl-site-adapter-section");
    if (!section) {
      section = document.createElement("section");
      section.className = "fl-site-adapter-section";
      target.appendChild(section);
    }
    if (target.dataset.open !== "true") return;
    const data = status();
    if (!data) {
      const html = "<h4>站点适配中心</h4><small>等待 FlowLens 初始化。</small>";
      if (section.__flowLensHtml !== html) { section.__flowLensHtml = html; section.innerHTML = html; }
      return;
    }
    const media = data.media || {};
    const pages = data.pages || {};
    const queue = data.queue || {};
    const html = `
      <h4>站点适配中心</h4>
      <div class="fl-site-adapter-tags">${(data.adapters || []).map((item) => `<span>${escapeHtml(item)}</span>`).join("")}</div>
      <div class="fl-site-adapter-grid">
        <div class="fl-site-adapter-card"><b>当前站点</b><span title="${escapeHtml(data.url)}">${escapeHtml(data.site)}</span></div>
        <div class="fl-site-adapter-card"><b>采集策略</b><span>${escapeHtml(data.strategy)}</span></div>
        <div class="fl-site-adapter-card"><b>媒体</b><span>${media.visible ?? 0}/${media.total ?? 0}${media.expected ? ` / 预估 ${media.expected}` : ""}</span></div>
        <div class="fl-site-adapter-card"><b>分页</b><span>${pages.fetched ?? 0}/${pages.known ?? 0}${pages.fetching ? " 采集中" : ""}${pages.failures ? `，失败 ${pages.failures}` : ""}</span></div>
        <div class="fl-site-adapter-card"><b>渲染</b><span>${media.rendered ?? 0}${media.queuedRender ? `，待渲染 ${media.queuedRender}` : ""}</span></div>
        <div class="fl-site-adapter-card"><b>组图队列</b><span>${queue.total ? `${Math.max(0, queue.index + 1)}/${queue.total}` : "未识别"}</span></div>
      </div>
      ${pages.failures ? `<button type="button" data-fl-retry-pages ${pages.fetching ? "disabled" : ""}>重试 ${pages.failures} 个失败分页</button>` : ""}
    `;
    if (section.__flowLensHtml !== html) { section.__flowLensHtml = html; section.innerHTML = html; }
  }

  function scheduleRender() {
    clearTimeout(timer);
    timer = window.setTimeout(render, 120);
  }

  const observer = new MutationObserver(records => {
    const target = panel();
    if (records.some(record => record.target === target || [...record.addedNodes].some(node => node.nodeType === 1 && node.id === "xiv-root"))) scheduleRender();
  });
  if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-active", "data-open"] });
  window.addEventListener("flowlens:gallery-items-rendered", scheduleRender);
  window.addEventListener("flowlens:media-filter-applied", scheduleRender);
  document.addEventListener("click", (event) => {
    if (event.target?.closest?.("[data-fl-retry-pages]")) {
      Promise.resolve(window.__flowLensControl?.retryFailedPages?.()).finally(scheduleRender);
      scheduleRender();
    } else if (event.target?.closest?.('#xiv-root [data-xiv="settings"]')) scheduleRender();
  }, true);
  scheduleRender();
})();

// FlowLens module: src/patches/pornpics-queue-hotfix.js
(() => {
  if (window.__flowLensPornpicsQueueHotfix) return;
  window.__flowLensPornpicsQueueHotfix = true;

  const ACTIVE_LIST_KEY = "flowlens-pornpics-active-list-v2";
  const CURRENT_GALLERY_KEY = "flowlens-pornpics-current-gallery-v2";
  const GLOBAL_QUEUE_KEY = "flowlens-pornpics-last-queue-v2";
  const AUTO_OPEN_KEY = "flowlens-gallery-queue-auto-open";
  const QUEUE_PREFIX = "flowlens-pornpics-list-queue-v2:";
  const GALLERY_PATH_RE = /^\/(?:[a-z]{2}\/)?galleries\/[^/?#]+-\d+\/?$/i;
  const PUBLIC_LIST_RE = /^\/(?:[a-z]{2}\/)?public\/?$/i;
  let syncTimer = 0;
  let referrerSeeded = false;
  let pendingGallery = "";
  let openGeneration = 0;

  function root() { return document.getElementById("xiv-root"); }
  function lightbox() { return document.getElementById("xiv-lightbox"); }
  function coreApi() { return window.__flowLensControl || null; }
  function viewerOpen() { return root()?.dataset.active === "true"; }

  function isHost(url = location.href) {
    try { return /(^|\.)pornpics\.com$/i.test(new URL(url, location.href).hostname); } catch { return false; }
  }

  function isGalleryUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      return isHost(parsed.href) && GALLERY_PATH_RE.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function normalizeUrl(raw, base = location.href) {
    try {
      const parsed = new URL(raw, base);
      parsed.hash = "";
      if (isGalleryUrl(parsed.href) && !parsed.pathname.endsWith("/")) parsed.pathname += "/";
      return parsed.href;
    } catch {
      return "";
    }
  }

  function listKey(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      parsed.hash = "";
      parsed.search = "";
      return `${QUEUE_PREFIX}${parsed.origin}${parsed.pathname}`;
    } catch {
      return "";
    }
  }

  function galleryInfo(url) {
    try {
      const parsed = new URL(url, location.href);
      const match = parsed.pathname.match(/^\/(?:([a-z]{2})\/)?galleries\/[^/?#]+-(\d+)\/?$/i);
      if (!isHost(parsed.href) || !match) return null;
      return { locale: (match[1] || "en").toLowerCase(), id: match[2] };
    } catch {
      return null;
    }
  }

  function isPublicListUrl(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      return isHost(parsed.href) && PUBLIC_LIST_RE.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function currentGalleryUrl() {
    if (pendingGallery) return pendingGallery;
    const active = viewerOpen() ? coreApi()?.currentPageBookmarkUrl?.() : "";
    if (isGalleryUrl(active)) return normalizeUrl(active);
    const stored = normalizeUrl(sessionStorage.getItem(CURRENT_GALLERY_KEY) || "");
    if (isGalleryUrl(stored)) return stored;
    const current = normalizeUrl(location.href);
    return isGalleryUrl(current) ? current : "";
  }

  function unique(urls) {
    const seen = new Set();
    const clean = [];
    const current = galleryInfo(currentGalleryUrl() || location.href);
    urls.forEach((url) => {
      const normalized = normalizeUrl(url);
      if (!normalized || !isGalleryUrl(normalized)) return;
      const info = galleryInfo(normalized);
      if (current && info && current.locale !== info.locale) return;
      const key = info ? `pornpics:${info.id}` : normalized.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      clean.push(normalized);
    });
    return clean;
  }

  function collectQueueFromDocument(doc = document, base = location.href) {
    const found = [];
    const roots = doc.querySelectorAll?.("#tiles, main, #main, .main, .content, .container, body") || [];
    const scanRoots = roots.length ? Array.from(roots) : [doc.body || doc.documentElement];
    scanRoots.forEach((scanRoot) => {
      const links = isPublicListUrl(base)
        ? scanRoot?.querySelectorAll?.("a[href*='/galleries/']")
        : scanRoot?.querySelectorAll?.("a[href]");
      links?.forEach((link) => {
        const url = normalizeUrl(link.getAttribute("href") || "", base);
        if (isGalleryUrl(url)) found.push(url);
      });
    });
    return unique(found);
  }

  function storeQueueForList(listUrl, queue) {
    const clean = unique(queue);
    if (clean.length < 2) return clean;
    const key = listKey(listUrl);
    if (!key) return clean;
    try {
      sessionStorage.setItem(key, JSON.stringify(clean.slice(0, 500)));
      sessionStorage.setItem(ACTIVE_LIST_KEY, key);
      sessionStorage.setItem(GLOBAL_QUEUE_KEY, JSON.stringify(clean.slice(0, 500)));
    } catch {}
    return clean;
  }

  function rememberVisibleList() {
    if (!isHost() || isGalleryUrl(location.href)) return [];
    const queue = collectQueueFromDocument(document, location.href);
    if (isPublicListUrl(location.href)) {
      try { sessionStorage.setItem("flowlens-pornpics-public-list-url-v2", normalizeUrl(location.href)); } catch {}
    }
    return storeQueueForList(location.href, queue);
  }

  function readQueueByKey(key) {
    if (!key) return [];
    try {
      const data = JSON.parse(sessionStorage.getItem(key) || "[]");
      return Array.isArray(data) ? unique(data) : [];
    } catch {
      return [];
    }
  }

  function activeQueue() {
    const current = currentGalleryUrl();
    const activeKey = sessionStorage.getItem(ACTIVE_LIST_KEY) || "";
    const active = readQueueByKey(activeKey);
    if (active.length > 1 && (!current || active.some((url) => url.toLowerCase() === current.toLowerCase()))) return active;
    const global = readQueueByKey(GLOBAL_QUEUE_KEY);
    if (global.length > 1 && (!current || global.some((url) => url.toLowerCase() === current.toLowerCase()))) return global;
    const visible = rememberVisibleList();
    return visible.length > 1 ? visible : active.length > 1 ? active : global;
  }

  function queueTarget(delta) {
    const queue = activeQueue();
    if (queue.length < 2) return "";
    const current = currentGalleryUrl();
    let index = queue.findIndex((url) => url.toLowerCase() === current.toLowerCase());
    if (index < 0) index = 0;
    return queue[(index + delta + queue.length) % queue.length] || "";
  }

  function syncButtons() {
    if (!isHost()) return;
    const queue = activeQueue();
    if (queue.length < 2) return;
    const current = currentGalleryUrl();
    const index = Math.max(0, queue.findIndex((url) => url.toLowerCase() === current.toLowerCase()));
    document.querySelectorAll('#xiv-root [data-xiv="prev-set"], #xiv-root [data-xiv="next-set"]').forEach((button) => {
      const label = button.dataset.xiv === "prev-set" ? "上一组" : "下一组";
      button.disabled = false;
      button.dataset.enabled = "true";
      button.title = `${label}（${index + 1}/${queue.length}，←/→）`;
    });
  }

  function scheduleSync(delay = 120) {
    clearTimeout(syncTimer);
    syncTimer = window.setTimeout(syncButtons, delay);
  }

  async function openGallery(target) {
    if (!target || !isGalleryUrl(target)) return false;
    if (viewerOpen() && typeof coreApi()?.loadSavedPage === "function") {
      const wasLightboxOpen = lightbox()?.dataset.active === "true";
      if (wasLightboxOpen) return false;
      const generation = ++openGeneration;
      pendingGallery = target;
      try {
        const api = coreApi();
        const ok = await (api.loadGallery ? api.loadGallery(target) : api.loadSavedPage(target));
        if (generation !== openGeneration || !ok || !viewerOpen()) return false;
        try { sessionStorage.setItem(CURRENT_GALLERY_KEY, target); sessionStorage.removeItem(AUTO_OPEN_KEY); } catch {}
        if (!api.loadGallery) {
          try { history.replaceState({ flowlensPornpicsInPlace: true }, "", target); } catch {}
          window.dispatchEvent(new CustomEvent("flowlens:page-url-changed", { detail: { url: target } }));
        }
        return true;
      } finally {
        if (generation === openGeneration) { pendingGallery = ""; scheduleSync(0); }
      }
    }
    try { sessionStorage.setItem(CURRENT_GALLERY_KEY, target); sessionStorage.setItem(AUTO_OPEN_KEY, target); } catch {}
    location.href = target;
    return true;
  }

  function onListClick(event) {
    if (!isHost()) return;
    const link = event.target?.closest?.("a[href]");
    if (!link) return;
    const target = normalizeUrl(link.getAttribute("href") || "", location.href);
    if (!isGalleryUrl(target)) return;
    rememberVisibleList();
    try { sessionStorage.setItem(CURRENT_GALLERY_KEY, target); } catch {}
  }

  function onQueueButton(event) {
    if (!isHost()) return;
    const button = event.target?.closest?.('#xiv-root [data-xiv="prev-set"], #xiv-root [data-xiv="next-set"]');
    if (!button) return;
    const target = queueTarget(button.dataset.xiv === "next-set" ? 1 : -1);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    void openGallery(target);
  }

  function isTypingTarget(target) {
    return !!target?.matches?.("input, textarea, select, [contenteditable='true'], [contenteditable='']");
  }

  function onKeydown(event) {
    if (!isHost()) return;
    if (isTypingTarget(event.target) || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    if (!viewerOpen() || lightbox()?.dataset.active === "true") return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const target = queueTarget(event.key === "ArrowRight" ? 1 : -1);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    void openGallery(target);
  }

  async function seedFromReferrer() {
    if (referrerSeeded || !isHost() || !isGalleryUrl(location.href)) return;
    referrerSeeded = true;
    let referrer = "";
    try { referrer = document.referrer || ""; } catch {}
    if (!referrer || !isHost(referrer) || isGalleryUrl(referrer)) return;
    try {
      const response = await fetch(referrer, { credentials: "include", cache: "force-cache" });
      if (!response.ok) return;
      const html = await response.text();
      const doc = new DOMParser().parseFromString(html, "text/html");
      const queue = collectQueueFromDocument(doc, referrer);
      storeQueueForList(referrer, queue);
      scheduleSync(30);
    } catch {}
  }

  document.addEventListener("click", onListClick, true);
  document.addEventListener("click", onQueueButton, true);
  window.addEventListener("keydown", onKeydown, true);
  const observer = new MutationObserver(() => {
    if (!isHost()) return;
    if (!isGalleryUrl(location.href)) rememberVisibleList();
    scheduleSync(120);
  });
  if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "disabled", "data-enabled"] });
  [0, 300, 900, 1800, 3200].forEach((delay) => window.setTimeout(() => {
    if (!isGalleryUrl(location.href)) rememberVisibleList();
    scheduleSync(30);
  }, delay));
  void seedFromReferrer();
})();

// FlowLens module: src/patches/visible-sequence-safe.js
(() => {
  if (window.__flowLensVisibleSequenceSafe) return;
  window.__flowLensVisibleSequenceSafe = true;

  function box() {
    const node = document.getElementById("xiv-lightbox");
    return node?.dataset.active === "true" ? node : null;
  }

  function filter() {
    return window.__flowLensMediaFilter || null;
  }

  function reason(url, node = null) {
    try { return filter()?.reasonFor?.(url, node) || ""; } catch { return ""; }
  }

  function tiles() {
    return [...document.querySelectorAll("#xiv-grid .xiv-tile")]
      .filter((tile) => tile.isConnected)
      .sort((a, b) => Number(a.dataset.index || 0) - Number(b.dataset.index || 0));
  }

  function isVisibleTile(tile) {
    if (!tile || tile.hidden || tile.style.display === "none") return false;
    return !reason(tile.dataset.url || "", tile);
  }

  function visibleTiles() {
    return tiles().filter(isVisibleTile);
  }

  function currentIndex() {
    return Number(window.__flowLensControl?.getLightboxIndex?.());
  }

  function relTile(delta) {
    const list = visibleTiles();
    if (!list.length) return null;
    const current = currentIndex();
    let pos = list.findIndex((tile) => Number(tile.dataset.index || -1) === current);
    if (pos < 0) pos = delta >= 0 ? 0 : list.length - 1;
    return list[(pos + (delta >= 0 ? 1 : -1) + list.length) % list.length] || null;
  }

  function openTile(tile) {
    if (!tile) return false;
    return window.__flowLensControl?.openLightboxIndex?.(Number(tile.dataset.index)) === true;
  }

  function jump(delta) {
    return openTile(relTile(delta));
  }

  window.__flowLensVisibleSequenceJump = jump;

  function currentUrl() {
    const lb = box();
    if (!lb) return "";
    const media = lb.querySelector(":scope > img, :scope > video, :scope > iframe[data-media-url]");
    return media?.currentSrc || media?.src || media?.dataset?.mediaUrl || media?.dataset?.sourceUrl || "";
  }

  function compactLabels() {
    const list = visibleTiles();
    list.forEach((tile, i) => {
      const nextIndex = String(i);
      if (tile.dataset.flVisibleIndex !== nextIndex) tile.dataset.flVisibleIndex = nextIndex;
      const label = [...tile.children].find((node) => node.tagName === "SPAN") || tile.querySelector("span");
      const nextText = String(i + 1).padStart(2, "0");
      if (label && label.textContent !== nextText) label.textContent = nextText;
    });
  }

  function patchControl() {
    const control = window.__flowLensControl;
    if (!control || control.__flVisibleSequenceSafe) return;
    control.compactVisibleLabels = compactLabels;
    control.__flVisibleSequenceSafe = true;
  }

  window.addEventListener("flowlens:media-filter-applied", compactLabels);
  window.addEventListener("flowlens:gallery-items-rendered", compactLabels);
  document.addEventListener("click", (event) => {
    if (event.target?.closest?.("#xiv-root [data-xiv='filter'], #xiv-root .fl-mf-section")) setTimeout(compactLabels, 80);
  }, true);
  const boot = new MutationObserver(() => patchControl());
  if (document.documentElement) boot.observe(document.documentElement, { childList: true, subtree: true });
  patchControl();
})();

// FlowLens module: src/patches/lightbox-event-guard.js
(() => {
  // Core handles its own controls without patching native event registration.
  window.__flowLensLightboxEventGuard = true;
})();

// FlowLens module: src/core/flowlens-core.js
(() => {
  if (window.__flowLensViewer) return;
  window.__flowLensViewer = true;

  const xivUserscriptMode = typeof GM_xmlhttpRequest === "function" || typeof GM_download === "function";

  function userscriptRequest(url, options = {}) {
    return new Promise((resolve) => {
      const signal = options.signal;
      let request = null;
      const finish = result => { signal?.removeEventListener("abort", abort); resolve(result); };
      const abort = () => { request?.abort?.(); finish({ ok: false, error: "request aborted" }); };
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener("abort", abort, { once: true });
      if (typeof GM_xmlhttpRequest !== "function") {
        finish({ ok: false, error: "GM_xmlhttpRequest unavailable" });
        return;
      }

      request = GM_xmlhttpRequest({
        method: options.method || "GET",
        url,
        responseType: options.responseType || "text",
        headers: options.headers || {},
        timeout: options.timeout || 45000,
        anonymous: false,
        onload: (response) => {
          const status = Number(response.status || 0);
          if (status >= 200 && status < 300) {
            finish({
              ok: true,
              status,
              contentType: response.responseHeaders?.match(/^content-type:\s*([^\r\n]+)/im)?.[1] || "",
              response: response.response,
              text: response.responseText || ""
            });
            return;
          }
          finish({ ok: false, error: `HTTP ${status || "unknown"}` });
        },
        onerror: (error) => finish({ ok: false, error: String(error?.error || error?.message || "request failed") }),
        onabort: () => finish({ ok: false, error: "request aborted" }),
        ontimeout: () => finish({ ok: false, error: "request timeout" })
      });
    });
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  const IMAGE_EXT = /(?:\.(avif|gif|jpe?g|png|webp)(?:\?|#|$)|[?&]format=(?:avif|gif|jpe?g|png|webp)\b)/i;
  const VIDEO_EXT = /\.(mp4|webm|mov|m4v)(?:\?|#|$)/i;
  const MEDIA_EXT = /(?:\.(avif|gif|jpe?g|png|webp|mp4|webm|mov|m4v)(?:\?|#|$)|[?&]format=(?:avif|gif|jpe?g|png|webp)\b)/i;
  const PAGE_RE = /\/photo\/id-[^/]+\/(\d+)\.html(?:[?#].*)?$/i;
  const GALLERY_ROOT_RE = /\/photo\/id-[^/]+\.html(?:[?#].*)?$/i;
  const SELFIE_GALLERY_PATH_RE = /\/(?:top_\d+_)?content_\d+\.html$/i;
  const ZTTAOTU_PAGE_RE = /^\/zhuanti\/taotu\/\d+\/(\d+)(?:_(\d+))?\.html$/i;
  const GENERIC_X810114_RE = /^https?:\/\/x\.810114\.xyz(?:\/(?!photo(?:\/|$)).*)?$/i;
  const HTTP_PAGE_RE = /^https?:\/\//i;
  const BAD_IMAGE_RE = /(\/profile_images\/|avatar|favicon|icon|ico|logo|sprite|blank|loading|placeholder|banner|ads?|advert|button|btn|nav|menu|play|camera|heart|badge|brand|qrcode)[^/]*\.(gif|jpe?g|png|webp|avif)/i;
  const AVATAR_URL_RE = /\/profile_images\/|(?:^|[_-])normal\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i;
  const STATIC_ASSET_RE = /\/(static|assets?|scripts?|styles?|css|js|fonts?|plugins?|themes?|template|common|public|images?\/(?:logo|icon|ico|btn|button|banner|ads?))\//i;
  const AD_HOST_RE = /(^|\.)((jads|juicyads|exoclick|trafficjunky|adnium|popads|popcash|adskeeper|mgid|doubleclick|googlesyndication|adservice|adnxs|taboola|outbrain)\.|.*(adserver|adservice|adsystem|adnetwork|ad-delivery|adsterra|popunder).*)/i;
  const AD_PATH_RE = /(?:^|[/?#&_.-])(ad|ads|adv|advert|advertise|advertisement|banner|bnr|sponsor|sponsored|promo|promotion|campaign|popunder|tracking|affiliate|click)(?:[/?#&_.=-]|$)/i;
  const JAVBUS_AD_TEXT_RE = /(廣告|广告|adblock|block ads|ad[s]?|banner|sponsor|jads|poweredby|投放)/i;
  const BLOCKED_PROMO_TEXT_RE = /(仅供访问推特被屏蔽图片|不推荐其他一切用法|不要相信账号内容中的一切广告|推广|广告|直播间|播放视频|扫码|二维码|下载官方套图app|模糊处理|仅限手机|VLM翻译插件|AI帮忙看色图|eh镜像|ex\.810114|x\.810114\.xyz\[推图\]|7she\.tv|7she|妻社|换妻|绿帽献妻|出租妻子|出租妻|专注换妻|真实换妻平台|立即访问|AI脱衣|黑迹)/i;
  const PROMO_LINK_RE = /(?:7she\.tv|7shemale|妻社|换妻|出租妻|casino|bet|promo|ads?|advert|download.*app|appdownload|live|cam|chat|ai.*undress|tuiguang|推广|广告|播放视频|直播间|立即访问|真实换妻平台)/i;
  const GALLERY_TEXT_RE = /\bNo\.\s*\d+\b/i;
  const GALLERY_PAGE_WINDOW = 16;
  const GALLERY_FETCH_BATCH = 3;
  const SITE_ALBUM_FETCH_BATCH = 6;
  const VIDEO_PREVIEW_CONCURRENCY = 3;
  const VIDEO_PRELOAD_AHEAD = 4;
  const VIDEO_PRELOAD_CONCURRENCY = 2;

  const state = {
    root: null,
    stage: null,
    grid: null,
    masonryColumns: [],
    masonryColumnHeights: [],
    lightbox: null,
    counter: null,
    status: null,
    launch: null,
    settingsPanel: null,
    diagnosticsPanel: null,
    images: [],
    detailByImage: new Map(),
    photoShowByImage: new Map(),
    highResByImage: new Map(),
    albumPreviews: new Map(),
    albumGridLoads: new Map(),
    albumImageLoad: null,
    highResPending: new Map(),
    posterByImage: new Map(),
    previewPosterCache: new Map(),
    mediaRatioByImage: new Map(),
    videoTimeByImage: new Map(),
    preferredVideoHost: "",
    videoConnectionHint: null,
    videoPreloads: new Map(),
    gridVideoIntent: null,
    lightboxVideoPlayer: null,
    videoLoading: null,
    videoTransition: null,
    favoriteKeys: new Set(),
    savingFavorite: false,
    imageIndexByKey: new Map(),
    renderedKeys: new Set(),
    pageUrls: new Set(),
    fetchedPages: new Set(),
    expectedImages: 0,
    fetching: false,
    galleryContinueTimer: 0,
    collectionGeneration: 0,
    navigationGeneration: 0,
    navigationController: null,
    gallerySwitchGeneration: 0,
    pendingGalleryUrl: "",
    galleryQueueCursorUrl: "",
    galleryNavigationError: "",
    galleryDocument: null,
    galleryDocumentUrl: "",
    viewerClosedAtUrl: "",
    collectionController: new AbortController(),
    pendingPages: new Set(),
    failedPages: new Map(),
    pageLock: null,
    downloading: false,
    downloadController: null,
    downloadFailures: [],
    downloadPanel: null,
    autoScroll: false,
    autoScrollSpeed: 3,
    autoScrollFrame: 0,
    autoScrollLastTime: 0,
    autoScrollRemainder: 0,
    autoScrollPausedForLightbox: false,
    active: false,
    index: 0,
    columns: 3,
    mediaFilter: "all",
    theme: systemTheme(),
    themeManual: false,
    settings: null,
    launchDrag: null,
    observer: null,
    galleryQueueObserver: null,
    galleryQueueRefreshTimer: 0,
    videoPreviewObserver: null,
    imageLoadObserver: null,
    tileMediaObserver: null,
    tileMediaReconcileTimer: 0,
    tileMediaDeadline: 0,
    tileScrollTop: null,
    tileScrollVelocity: 0,
    tileScrollPeakUntil: 0,
    nearMediaTiles: new Set(),
    videoPreviewQueue: [],
    videoPreviewLoading: 0,
    hostOverlayObserver: null,
    hostOverlayTimer: 0,
    genericCollectTimer: 0,
    originalScrollTimer: 0,
    originalScrollY: 0,
    lastGalleryFetchAt: 0,
    suppressLightboxUntil: 0,
    lightboxGestureToken: 0,
    lightboxSwipe: null,
    viewerSwipe: null,
    lastLightboxWheelAt: 0,
    mediaPreloadTimer: 0,
    highResResolveTimer: 0,
    mediaPreloadCache: new Map(),
    lightboxDrag: null,
    lightboxPinch: null,
    lightboxSuppressClickUntil: 0,
    lastStageScrollAt: 0,
    masonryLayoutTimer: 0,
    restorePosition: null,
    restoreStartedAt: 0,
    restoreTimer: 0,
    restoringPosition: false,
    positionSaveTimer: 0,
    renderQueue: [],
    renderScanIndex: 0,
    renderFrame: 0,
    renderBatchSize: 14,
    renderStartedAt: 0,
    galleryFailureCount: 0,
    rejectedCount: 0,
    collectedCount: 0,
    lastDownloadScope: "all",
    collectionBase: "",
    x810114ApiMode: false,
    xDirectory: null,
    xProfiles: null,
    xBrowseQueue: null,
    xCurrentCard: null,
    cosluna: null,
    parkDirectory: location.hostname === "flj-park.com" && /^\/creators\/?$/.test(location.pathname),
    parkAuthors: null,
    parkDirectoryContext: null,
    parkWaitingForCreators: false,
    parkLoadingMore: null,
    parkFeed: null,
    galleryQueue: [],
    galleryQueueIndex: -1,
    galleryQueueCurrentUrl: "",
    galleryQueueCurrentTitle: "",
    galleryQueueTitles: new Map(),
    galleryQueueCovers: new Map(),
    galleryQueuePanel: null,
    x810114RecentQueue: [],
    x810114ActiveSidebarQueue: []
  };

  function systemTheme() {
    try {
      return window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light";
    } catch {
      return "light";
    }
  }

  const DEFAULT_SETTINGS = {
    launchCompact: false,
    launchX: 0,
    launchY: 0,
    columns: 3,
    theme: "system",
    autoScrollSpeed: 3,
    autoFullscreen: true,
    videoPreview: true
  };

  function settingsStorageKey() {
    return "flowlens-settings-v2";
  }

  function chromeSettingsStorage() {
    try {
      return typeof chrome !== "undefined" ? chrome.storage?.sync || chrome.storage?.local || null : null;
    } catch {
      return null;
    }
  }

  function loadSettings() {
    const extensionSettings = window.__flowLensSettingsStore?.read?.();
    if (extensionSettings && typeof extensionSettings === "object") {
      state.settings = { ...DEFAULT_SETTINGS, ...extensionSettings };
    } else {
    try {
      const raw = localStorage.getItem(settingsStorageKey());
      const parsed = raw ? JSON.parse(raw) : {};
      state.settings = { ...DEFAULT_SETTINGS, ...parsed };
    } catch {
      state.settings = { ...DEFAULT_SETTINGS };
    }
    }
    state.columns = Math.max(2, Math.min(8, Number(state.settings.columns || DEFAULT_SETTINGS.columns)));
    state.autoScrollSpeed = Math.max(1, Math.min(10, Number(state.settings.autoScrollSpeed || DEFAULT_SETTINGS.autoScrollSpeed)));
    state.themeManual = state.settings.theme !== "system";
    state.theme = state.themeManual ? state.settings.theme : systemTheme();
  }

  function loadExtensionSettings() {
    const settingsStore = window.__flowLensSettingsStore;
    if (settingsStore?.read) {
      state.settings = { ...DEFAULT_SETTINGS, ...state.settings, ...settingsStore.read() };
      applySettings();
      settingsStore.load?.();
      return;
    }
    const storage = chromeSettingsStorage();
    if (!storage?.get) return;
    try {
      storage.get(settingsStorageKey(), (result) => {
        if (chrome.runtime?.lastError) return;
        const stored = result?.[settingsStorageKey()];
        if (!stored || typeof stored !== "object") return;
        state.settings = { ...DEFAULT_SETTINGS, ...state.settings, ...stored };
        applySettings();
      });
    } catch {
      // Keep the local fallback when extension storage is unavailable.
    }
  }

  function saveSettings(patch = {}) {
    state.settings = { ...(state.settings || DEFAULT_SETTINGS), ...patch };
    if (window.__flowLensSettingsStore?.write) {
      state.settings = { ...state.settings, ...window.__flowLensSettingsStore.write(patch) };
      return;
    }
    try {
      localStorage.setItem(settingsStorageKey(), JSON.stringify(state.settings));
      window.__flowLensSyncGlobalSettings?.(patch);
    } catch {
      // Storage can be blocked on restricted pages; settings remain active for this session.
    }
    const storage = chromeSettingsStorage();
    if (storage?.set) {
      try {
        storage.set({ [settingsStorageKey()]: state.settings });
      } catch {
        // Extension storage is best-effort in userscript or restricted contexts.
      }
    }
  }

  function setSetting(key, value) {
    saveSettings({ [key]: value });
    applySettings();
  }

  function applySettings() {
    if (!state.settings) loadSettings();
    state.columns = Math.max(2, Math.min(8, Number(state.settings.columns || DEFAULT_SETTINGS.columns)));
    state.autoScrollSpeed = Math.max(1, Math.min(10, Number(state.settings.autoScrollSpeed || DEFAULT_SETTINGS.autoScrollSpeed)));
    state.themeManual = state.settings.theme !== "system";
    state.theme = state.themeManual ? state.settings.theme : systemTheme();
    if (state.root) state.root.dataset.theme = state.theme;
    if (state.gridVideoIntent && state.settings.videoPreview === false) clearGridVideoIntent();
    if (state.grid) {
      state.grid.style.setProperty("--xiv-columns", state.columns);
      rebuildMasonry();
    }
    applyLaunchSettings();
    syncSettingsPanel();
  }

  function applySyncedSettings(event) {
    const settings = event?.detail?.settings;
    if (!settings || typeof settings !== "object") return;
    state.settings = { ...(state.settings || DEFAULT_SETTINGS), ...settings };
    applySettings();
  }

  const css = `
    #xiv-launch {
      position: fixed; right: 18px; bottom: 92px; z-index: 2147483646;
      min-width: 102px; height: 42px; border: 1px solid rgba(255,255,255,.22); border-radius: 999px;
      background: linear-gradient(135deg, rgba(24,24,27,.9), rgba(48,48,54,.86));
      color: white; cursor: pointer;
      box-shadow: 0 14px 34px rgba(0,0,0,.28), inset 0 1px 0 rgba(255,255,255,.18);
      font: 850 14px/1 system-ui, sans-serif;
      backdrop-filter: blur(14px); display: inline-flex; align-items: center; justify-content: center;
      gap: 8px; padding: 0 14px 0 12px; letter-spacing: .2px;
      transition: transform .16s ease, box-shadow .16s ease, background .16s ease;
      touch-action: none; user-select: none;
    }
    #xiv-launch:hover {
      transform: translateY(-2px);
      background: linear-gradient(135deg, rgba(36,36,40,.96), rgba(66,66,72,.92));
      box-shadow: 0 18px 42px rgba(0,0,0,.34), inset 0 1px 0 rgba(255,255,255,.2);
    }
    #xiv-launch:active { transform: translateY(0) scale(.98); }
    #xiv-launch[data-dragging="true"] {
      cursor: grabbing; transition: none; transform: scale(.98);
    }
    #xiv-launch[data-pinned="true"] {
      right: auto; bottom: auto;
    }
    #xiv-launch[data-compact="true"] {
      min-width: 0; width: 48px; height: 48px; padding: 0; gap: 0;
      border-radius: 999px;
    }
    #xiv-launch[data-compact="true"] span { display: none; }
    #xiv-launch svg {
      width: 19px; height: 19px; padding: 5px; border-radius: 10px;
      background: rgba(255,255,255,.12);
    }
    #xiv-launch[data-compact="true"] svg {
      width: 21px; height: 21px; padding: 0; background: transparent;
    }
    #xiv-launch[data-site="x810114"] {
      right: 92px; bottom: 92px;
    }
    #xiv-root {
      position: fixed; inset: 0; z-index: 2147483647; display: none;
      background: #050505; color: #fff; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    #xiv-root[data-theme="light"] { background: #f4f4f1; color: #141414; }
    #xiv-root[data-active="true"] { display: block; }
    #xiv-root[data-active="true"]:not([data-theme="light"])::before {
      content: ""; position: fixed; left: 0; right: 0;
      top: calc(-1 * env(safe-area-inset-top, 0px));
      height: calc(env(safe-area-inset-top, 0px) + 2px);
      background: #050505; z-index: 2; pointer-events: none;
    }
    #xiv-stage {
      position: absolute; inset: 0; overflow-y: auto; overscroll-behavior: contain;
      overflow-anchor: none;
      scroll-behavior: auto; -webkit-overflow-scrolling: touch;
      scrollbar-width: thin; scrollbar-color: #777 #111; padding: 54px 12px 18px;
      box-sizing: border-box;
    }
    #xiv-grid {
      display: grid; grid-template-columns: repeat(var(--xiv-columns, 5), minmax(0, 1fr));
      gap: 10px; align-items: start;
    }
    .xiv-masonry-column {
      min-width: 0; display: flex; flex-direction: column; gap: 10px; overflow-anchor: none;
    }
    .xiv-tile {
      position: relative; display: block; width: 100%; margin: 0;
      border: 0; border-radius: 7px; overflow: hidden;
      background: #171717; padding: 0; cursor: zoom-in; box-shadow: 0 1px 0 rgba(255,255,255,.08);
      min-height: 96px; contain: layout paint style; content-visibility: auto; contain-intrinsic-size: 260px 360px;
    }
    #xiv-root #xiv-grid .xiv-tile[hidden] { display: none !important; }
    #xiv-root[data-theme="light"] .xiv-tile {
      background: #fff; box-shadow: 0 1px 14px rgba(0,0,0,.13);
    }
    .xiv-tile img, .xiv-tile video {
      display: block !important; width: 100%; height: auto; min-height: 96px; max-height: 82vh; object-fit: contain; pointer-events: none;
      overflow-anchor: none; transform: translateZ(0); backface-visibility: hidden;
    }
    /* Keep rounding at fractional column widths from exposing a dark rim. */
    #xiv-root #xiv-grid .xiv-tile:has(> img, > video) { background: transparent; }
    #xiv-root #xiv-grid .xiv-tile > :is(img, video) {
      background: transparent !important; border: 0 !important; outline: none !important;
      padding: 0 !important; margin: 0 !important; box-shadow: none !important; border-radius: 0 !important;
    }
    .xiv-video-placeholder {
      display: grid; place-items: center; width: 100%; min-height: 132px;
      aspect-ratio: var(--xiv-video-ratio, 16 / 9); background: linear-gradient(145deg, #18181b, #0b0b0d);
      color: rgba(255,255,255,.72); pointer-events: none;
    }
    .xiv-video-placeholder::before {
      content: "视频"; padding: 6px 10px; border-radius: 999px; background: rgba(255,255,255,.1);
      font: 800 12px/1 system-ui, sans-serif; letter-spacing: 0;
    }
    .xiv-video-mark {
      position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
      width: 48px; height: 48px; border-radius: 999px; pointer-events: none;
      background: rgba(0,0,0,.42); border: 1px solid rgba(255,255,255,.3);
      display: grid; place-items: center; box-shadow: 0 8px 26px rgba(0,0,0,.35);
      backdrop-filter: blur(4px);
    }
    .xiv-video-mark::before {
      content: ""; display: block; margin-left: 4px;
      border-left: 15px solid rgba(255,255,255,.92);
      border-top: 10px solid transparent; border-bottom: 10px solid transparent;
    }
    .xiv-tile span {
      position: absolute; left: 0; right: 0; bottom: 0; box-sizing: border-box;
      padding: 18px 8px 7px; color: #fff; text-align: left; font: 600 11px/1.1 system-ui, sans-serif;
      background: linear-gradient(to top, rgba(0,0,0,.76), rgba(0,0,0,0)); opacity: .92;
    }
    #xiv-topbar {
      position: fixed; left: 0; right: 0; top: 0; z-index: 3;
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 9px 12px; box-sizing: border-box;
      background: linear-gradient(to bottom, rgba(0,0,0,.82), rgba(0,0,0,.22), rgba(0,0,0,0));
      pointer-events: none;
    }
    #xiv-root:not([data-theme="light"]) #xiv-topbar {
      background: linear-gradient(to bottom, #050505 0%, rgba(5,5,5,.96) 44px, rgba(5,5,5,.72) 68px, rgba(5,5,5,0) 100%);
      box-shadow: 0 -1px 0 #050505 inset;
    }
    .xiv-pill {
      pointer-events: auto; display: inline-flex; align-items: center; gap: 8px;
      min-height: 36px; border-radius: 0; padding: 0 4px;
      background: transparent; color: #fff; border: 0;
      backdrop-filter: none; font-size: 13px; white-space: nowrap;
      text-shadow: 0 1px 2px rgba(0,0,0,.72), 0 0 10px rgba(0,0,0,.46);
    }
    .xiv-actions {
      display: flex; gap: 8px; align-items: center; pointer-events: auto;
      max-width: calc(100vw - 132px); overflow-x: auto; scrollbar-width: none;
      padding-bottom: 2px;
    }
    .xiv-actions::-webkit-scrollbar { display: none; }
    .xiv-btn {
      min-width: 42px; width: 42px; height: 38px; border-radius: 999px; border: 1px solid rgba(255,255,255,.18);
      background: rgba(18,18,20,.76); color: #fff; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      padding: 0; font: 800 13px/1 system-ui, sans-serif;
      backdrop-filter: blur(12px);
    }
    .xiv-btn svg, #xiv-launch svg { display: block; flex: 0 0 auto; }
    .xiv-btn svg { width: 18px; height: 18px; }
    .xiv-btn span { display: none; }
    .xiv-btn-icon { min-width: 38px; width: 38px; padding: 0; }
    #xiv-root[data-theme="light"] .xiv-pill {
      background: transparent; color: #fff; border-color: transparent;
    }
    #xiv-root[data-theme="light"] .xiv-btn {
      background: rgba(255,255,255,.78); color: #151515; border-color: rgba(0,0,0,.12);
    }
    .xiv-btn:hover, #xiv-launch:hover { background: rgba(42,42,46,.9); }
    .xiv-btn:disabled {
      opacity: .38; cursor: default; filter: grayscale(.35);
    }
    .xiv-btn:disabled:hover {
      background: rgba(18,18,20,.76);
    }
    #xiv-root[data-theme="light"] .xiv-btn:disabled:hover {
      background: rgba(255,255,255,.78);
    }
    .xiv-select {
      height: 38px; min-width: 84px; border-radius: 999px; border: 1px solid rgba(255,255,255,.18);
      background: rgba(18,18,20,.76); color: #fff; padding: 0 30px 0 12px;
      font: 800 13px/1 system-ui, sans-serif; backdrop-filter: blur(12px); cursor: pointer;
    }
    #xiv-root[data-lightbox-active="true"] #xiv-topbar {
      justify-content: flex-end; gap: 0; padding: 8px 10px;
      pointer-events: none;
    }
    #xiv-root[data-lightbox-active="true"] .xiv-pill {
      display: none !important;
    }
    #xiv-root[data-lightbox-active="true"] .xiv-actions {
      max-width: calc(100vw - 20px); gap: 7px; justify-content: flex-end;
      flex-wrap: nowrap; overflow: visible; padding-bottom: 0; pointer-events: auto;
    }
    #xiv-root[data-lightbox-active="true"] .xiv-btn {
      min-width: 38px; width: 38px; height: 38px; flex: 0 0 38px; padding: 0;
    }
    #xiv-root[data-lightbox-active="true"] .xiv-btn[data-xiv="prev-set"],
    #xiv-root[data-lightbox-active="true"] .xiv-btn[data-xiv="next-set"],
    #xiv-root[data-lightbox-active="true"] .xiv-btn[data-xiv="queue-list"],
    #xiv-root[data-lightbox-active="true"] .xiv-btn[data-xiv="top"] {
      display: none;
    }
    #xiv-page-bookmarks-controls {
      position: fixed; top: 66px; right: 14px; z-index: 2147483647;
      display: flex; flex-direction: column; gap: 8px; pointer-events: auto;
    }
    #xiv-page-bookmarks-controls button {
      height: 38px; padding: 0 14px; border: 0; border-radius: 999px;
      background: rgba(18,18,20,.9); color: #fff; box-shadow: 0 10px 28px rgba(0,0,0,.28);
      backdrop-filter: blur(14px); font: 900 13px/1 system-ui, sans-serif; cursor: pointer;
    }
    #xiv-root[data-theme="light"] #xiv-page-bookmarks-controls button { background: rgba(255,255,255,.92); color: #16181e; }
    #xiv-root[data-lightbox-active="true"] #xiv-page-bookmarks-controls { display: none !important; }
    #xiv-root[data-theme="light"] .xiv-select {
      background: rgba(255,255,255,.78); color: #151515; border-color: rgba(0,0,0,.12);
    }
    .xiv-panel {
      position: fixed; right: 12px; top: 58px; z-index: 6; width: min(360px, calc(100vw - 24px));
      display: none; border: 1px solid rgba(255,255,255,.16); border-radius: 12px;
      background: rgba(18,18,20,.9); color: #fff; box-shadow: 0 18px 54px rgba(0,0,0,.42);
      backdrop-filter: blur(18px); padding: 12px; box-sizing: border-box; pointer-events: auto;
    }
    #xiv-root[data-theme="light"] .xiv-panel {
      background: rgba(255,255,255,.94); color: #151515; border-color: rgba(0,0,0,.12);
      box-shadow: 0 18px 54px rgba(0,0,0,.18);
    }
    .xiv-panel[data-open="true"] { display: block; }
    .xiv-panel h3 {
      margin: 0 0 10px; font: 850 15px/1.2 system-ui, sans-serif;
    }
    .xiv-setting-row {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      min-height: 36px; padding: 7px 0; border-top: 1px solid rgba(255,255,255,.1);
      font: 650 13px/1.2 system-ui, sans-serif;
    }
    #xiv-root[data-theme="light"] .xiv-setting-row { border-top-color: rgba(0,0,0,.08); }
    .xiv-setting-row:first-of-type { border-top: 0; }
    .xiv-setting-row input[type="checkbox"] { width: 18px; height: 18px; accent-color: #fff; }
    #xiv-root[data-theme="light"] .xiv-setting-row input[type="checkbox"] { accent-color: #111; }
    .xiv-panel small {
      display: block; margin-top: 8px; color: rgba(255,255,255,.62); line-height: 1.45;
    }
    #xiv-root[data-theme="light"] .xiv-panel small { color: rgba(0,0,0,.58); }
    .xiv-queue-panel {
      width: min(390px, calc(100vw - 24px)); padding: 0; overflow: hidden;
      border-radius: 18px; background: rgba(16,17,20,.94); box-shadow: 0 24px 70px rgba(0,0,0,.46);
    }
    #xiv-root[data-theme="light"] .xiv-queue-panel { background: rgba(250,250,248,.96); }
    .xiv-queue-head {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 15px 16px 12px; border-bottom: 1px solid rgba(255,255,255,.1);
    }
    #xiv-root[data-theme="light"] .xiv-queue-head { border-bottom-color: rgba(0,0,0,.08); }
    .xiv-queue-head h3 { margin: 0; font-size: 16px; }
    .xiv-queue-count { color: rgba(255,255,255,.58); font: 750 12px/1 system-ui, sans-serif; }
    #xiv-root[data-theme="light"] .xiv-queue-count { color: rgba(0,0,0,.5); }
    .xiv-queue-list { max-height: min(62vh, 520px); overflow: auto; padding: 8px; overscroll-behavior: contain; }
    #xiv-root .xiv-directory[data-open="true"] {
      display: flex; flex-direction: column; width: min(416px, calc(100vw - 24px));
      top: max(60px, calc(env(safe-area-inset-top, 0px) + 54px));
      max-height: calc(100vh - 80px); max-height: calc(100dvh - 80px - env(safe-area-inset-top, 0px));
      padding: 0; background: #181a20; color: #f6f7fb; font: 500 13px/1.45 system-ui,sans-serif;
      --xd-blue: #a9c5ff; --xd-muted: #abb2c3; --xd-line: #ffffff16; --xd-tint: #669aff24;
    }
    #xiv-root[data-theme="light"] .xiv-directory[data-open="true"] {
      background: #fff; color: #171c29; --xd-blue: #275bb1; --xd-muted: #58647b; --xd-line: #101b3315; --xd-tint: #eaf1ff;
    }
    .xiv-directory .xd-head { padding: 13px 15px 10px; border-bottom: 1px solid var(--xd-line); }
    .xiv-directory .xd-row { display:flex; align-items:center; gap:8px; }
    .xiv-directory .xd-row strong { font-size:17px; margin-right:auto; }
    .xiv-directory button { color:inherit; border:0; background:none; cursor:pointer; font:inherit; padding:0; }
    .xiv-directory button:focus-visible { outline:2px solid var(--xd-blue); outline-offset:-2px; }
    .xiv-directory .xd-link { color:var(--xd-blue); font-weight:650; padding:6px; }
    .xiv-directory .xd-close { width:30px; height:30px; font-size:21px; line-height:1; border-radius:50%; background:var(--xd-line); }
    .xiv-directory .xd-search { width:100%; box-sizing:border-box; margin:10px 0 6px; padding:9px 12px; background:var(--xd-line);
      color:inherit; border:1px solid transparent; border-radius:10px; font:500 14px/1.45 system-ui,sans-serif; }
    .xiv-directory .xd-search:focus { outline:1px solid var(--xd-blue); }
    .xiv-directory .xd-search::placeholder, .xiv-directory .xd-note { color:var(--xd-muted); }
    .xiv-directory .xd-note { font-size:12px; padding:3px 0; overflow-wrap:anywhere; }
    .xiv-directory .xd-list { min-height:0; max-height: min(68vh,640px); overflow:auto; overscroll-behavior:contain; padding:0 8px 6px; }
    #xiv-topbar .xd-switch svg { width:21px; height:21px; }
    #xiv-root:has(.xiv-directory[data-open="true"]) #xiv-topbar .xd-switch { background:#3266d8; color:white; }
    @media(max-width:820px) { #xiv-topbar .xd-switch { order:-1; } }
    .xiv-directory .xd-card { border-bottom:1px solid var(--xd-line); padding:4px 8px 9px; }
    .xiv-directory .xd-card[data-current=true] { background:var(--xd-tint); border-radius:12px; margin-top:6px; border:0; }
    .xiv-directory .xd-person { display:flex; align-items:center; text-align:left; gap:11px; width:100%; padding:6px 0; }
    .xiv-directory .xd-person:hover, .xiv-directory .xd-current { color:var(--xd-blue); }
    .xiv-directory .xd-person[aria-busy=true] { color:var(--xd-blue); cursor:progress; }
    .xiv-directory .xd-person[aria-busy=true] .xd-avatar { outline:2px solid var(--xd-blue); outline-offset:2px; }
    .xiv-directory .xd-avatar { flex:none; width:46px; height:46px; border-radius:50%; background:var(--xd-tint); color:var(--xd-blue);
      font:bold 18px/46px system-ui; text-align:center; overflow:hidden; position:relative; }
    .xiv-directory .xd-avatar img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
    .xiv-directory .xd-copy { flex:1; min-width:0; }
    .xiv-directory .xd-copy b, .xiv-directory .xd-copy span { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .xiv-directory .xd-copy b { font-size:15px; }
    .xiv-directory .xd-counts { color:var(--xd-muted); font-size:12px; white-space:nowrap; text-align:right; }
    .xiv-directory .xd-tags { margin-left:57px; display:flex; flex-wrap:wrap; gap:5px; }
    .xiv-directory .xd-tag { color:var(--xd-blue); background:var(--xd-tint); font-size:12px; font-weight:600; padding:5px 9px;
      border-radius:8px; max-width:100%; overflow-wrap:anywhere; }
    .xiv-directory .xd-tag:hover, .xiv-directory .xd-tag[aria-pressed=true] { background:#3266d8; color:white; }
    .xiv-directory .xd-more { display:block; margin:6px auto; padding:10px 20px; }
    .xiv-directory [hidden] { display:none !important; }
    @media(max-height:430px) { #xiv-root .xiv-directory[data-open="true"] { overflow:auto; } .xiv-directory .xd-list { flex:none; max-height:none; } }
    .xiv-queue-item {
      width: 100%; min-height: 66px; display: grid; grid-template-columns: 52px minmax(0,1fr) 18px;
      align-items: center; gap: 10px; padding: 8px 10px; border: 0; border-radius: 12px;
      background: transparent; color: inherit; text-align: left; cursor: pointer;
    }
    .xiv-queue-item:hover { background: rgba(255,255,255,.08); }
    #xiv-root[data-theme="light"] .xiv-queue-item:hover { background: rgba(0,0,0,.055); }
    .xiv-queue-item[data-current="true"] { background: rgba(89,126,255,.18); }
    #xiv-root[data-theme="light"] .xiv-queue-item[data-current="true"] { background: rgba(43,91,222,.1); }
    .xiv-queue-cover {
      position: relative; width: 52px; height: 52px; overflow: hidden; border-radius: 11px;
      background: linear-gradient(145deg, rgba(108,128,188,.28), rgba(255,255,255,.06));
    }
    #xiv-root[data-theme="light"] .xiv-queue-cover { background: linear-gradient(145deg, rgba(76,104,184,.14), rgba(0,0,0,.035)); }
    .xiv-queue-cover img { display: block; width: 100%; height: 100%; object-fit: cover; }
    .xiv-queue-number {
      position: absolute; left: 4px; bottom: 4px; min-width: 20px; height: 20px; display: grid; place-items: center;
      padding: 0 4px; border-radius: 7px; background: rgba(0,0,0,.66); color: #fff;
      box-shadow: 0 1px 4px rgba(0,0,0,.24); font: 850 10px/1 system-ui, sans-serif;
    }
    .xiv-queue-copy { min-width: 0; }
    .xiv-queue-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 800 13px/1.3 system-ui, sans-serif; }
    .xiv-queue-url { display: block; margin-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: rgba(255,255,255,.5); font: 600 11px/1.2 system-ui, sans-serif; }
    #xiv-root[data-theme="light"] .xiv-queue-url { color: rgba(0,0,0,.46); }
    .xiv-queue-arrow { opacity: .5; font-size: 18px; }
    .xiv-queue-empty { padding: 28px 16px; color: rgba(255,255,255,.58); text-align: center; font: 700 13px/1.5 system-ui, sans-serif; }
    #xiv-root[data-theme="light"] .xiv-queue-empty { color: rgba(0,0,0,.5); }
    .xiv-diagnostics pre {
      max-height: 48vh; overflow: auto; margin: 8px 0 0; white-space: pre-wrap;
      font: 12px/1.45 ui-monospace, SFMono-Regular, Consolas, monospace;
    }
    #xiv-lightbox {
      position: fixed; inset: 0; z-index: 4; display: none; place-items: center;
      background: rgba(0,0,0,.94); cursor: zoom-out; overflow: auto;
      overscroll-behavior: contain;
    }
    #xiv-root[data-theme="light"] #xiv-lightbox { background: rgba(245,245,242,.96); }
    #xiv-lightbox[data-active="true"] { display: grid; }
    html.xiv-active body { pointer-events: none !important; }
    html.xiv-active #xiv-root,
    html.xiv-active #xiv-launch { pointer-events: auto !important; }
    html.xiv-active .PhotoView-Portal,
    html.xiv-active [class*="PhotoView" i],
    html.xiv-active [class*="photo-view" i],
    html.xiv-active [class*="ReactPhoto" i],
    html.xiv-active [class*="react-photo" i] {
      display: none !important; visibility: hidden !important; pointer-events: none !important;
    }
    #xiv-lightbox img, #xiv-lightbox video {
      display: block; width: auto; height: auto; max-width: 100vw; max-height: 100vh; object-fit: contain; cursor: default;
      user-select: none; -webkit-user-drag: none;
    }
    #xiv-lightbox img[data-xiv-can-zoom="true"],
    #xiv-lightbox video[data-xiv-can-zoom="true"] {
      cursor: zoom-in;
    }
    #xiv-lightbox img[data-xiv-can-zoom="false"],
    #xiv-lightbox video[data-xiv-can-zoom="false"] {
      cursor: default;
    }
    #xiv-lightbox[data-zoom="actual"] {
      touch-action: none;
      display: block;
      scroll-behavior: auto;
    }
    #xiv-lightbox[data-zoom="actual"] img,
    #xiv-lightbox[data-zoom="actual"] video {
      width: var(--xiv-actual-width, auto) !important; height: var(--xiv-actual-height, auto) !important; max-width: none !important; max-height: none !important; margin: 28px auto; cursor: grab;
      touch-action: none;
    }
    #xiv-lightbox[data-zoom="actual"][data-dragging="true"] img,
    #xiv-lightbox[data-zoom="actual"][data-dragging="true"] video {
      cursor: grabbing;
    }
    #xiv-lightbox iframe {
      width: 100vw; height: 100vh; border: 0; background: transparent;
    }
    #xiv-lightbox .xiv-video-frame {
      width: min(96vw, calc((100vh - 92px) * var(--xiv-video-ratio, 1.7778)));
      height: min(calc(100vh - 92px), calc(96vw / var(--xiv-video-ratio, 1.7778)));
      max-width: 96vw; max-height: calc(100vh - 92px);
      border: 0; background: #000; border-radius: 7px;
      box-shadow: 0 16px 48px rgba(0,0,0,.42);
      align-self: center; justify-self: center;
    }
    .xiv-lightbox-arrow {
      position: fixed; top: 50%; transform: translateY(-50%); z-index: 5;
      width: 54px; height: 74px; border: 1px solid rgba(255,255,255,.18); border-radius: 999px;
      background: rgba(18,18,20,.34); color: #fff; display: grid; place-items: center;
      font: 700 38px/1 system-ui, sans-serif; pointer-events: auto; opacity: .72; cursor: pointer;
    }
    .xiv-lightbox-close {
      position: fixed; right: 18px; top: 18px; z-index: 6;
      width: 42px; height: 42px; border-radius: 999px; border: 1px solid rgba(255,255,255,.26);
      background: radial-gradient(circle at 32% 24%, rgba(255,255,255,.22), rgba(18,18,20,.72));
      color: #fff; display: grid; place-items: center;
      pointer-events: auto; cursor: pointer; padding: 0;
      box-shadow: 0 12px 30px rgba(0,0,0,.36), inset 0 1px 0 rgba(255,255,255,.18);
      backdrop-filter: blur(12px); transition: transform .14s ease, background .14s ease, border-color .14s ease, color .14s ease;
    }
    .xiv-lightbox-close:hover { transform: translateY(-1px) scale(1.04); background: radial-gradient(circle at 32% 24%, rgba(255,255,255,.28), rgba(42,42,46,.82)); }
    .xiv-lightbox-close:active { transform: scale(.96); }
    .xiv-lightbox-fav,
    .xiv-lightbox-zoom {
      position: fixed; right: 68px; top: 18px; z-index: 6;
      width: 42px; height: 42px; border-radius: 999px; border: 1px solid rgba(255,255,255,.26);
      background: radial-gradient(circle at 32% 24%, rgba(255,255,255,.22), rgba(18,18,20,.72));
      color: #fff; display: grid; place-items: center;
      pointer-events: auto; cursor: pointer; padding: 0;
      box-shadow: 0 12px 30px rgba(0,0,0,.36), inset 0 1px 0 rgba(255,255,255,.18);
      backdrop-filter: blur(12px); transition: transform .14s ease, background .14s ease, border-color .14s ease, color .14s ease;
    }
    .xiv-lightbox-zoom { right: 168px; }
    .xiv-lightbox-fav:hover,
    .xiv-lightbox-zoom:hover { transform: translateY(-1px) scale(1.04); background: radial-gradient(circle at 32% 24%, rgba(255,255,255,.28), rgba(42,42,46,.82)); }
    .xiv-lightbox-fav:active,
    .xiv-lightbox-zoom:active { transform: scale(.96); }
    .xiv-lightbox-fav svg,
    .xiv-lightbox-close svg,
    .xiv-lightbox-zoom svg { width: 21px; height: 21px; display: block; filter: drop-shadow(0 5px 10px rgba(0,0,0,.28)); }
    .xiv-lightbox-zoom[data-active="true"] { color: #315bd8; border-color: rgba(49,91,216,.34); background: rgba(255,255,255,.98); }
    .xiv-lightbox-fav[data-favorited="true"] {
      color: #ff3b6b; border-color: rgba(255,59,107,.68);
      background: radial-gradient(circle at 32% 24%, rgba(255,119,149,.36), rgba(82,10,28,.78));
    }
    .xiv-lightbox-fav[data-favorited="true"] svg { fill: currentColor; stroke: currentColor; }
    .xiv-lightbox-arrow[data-side="left"] { left: 18px; }
    .xiv-lightbox-arrow[data-side="right"] { right: 18px; }
    @media (max-width: 820px) {
      #xiv-stage { padding: 52px 4px 10px; }
      #xiv-grid { grid-template-columns: repeat(var(--xiv-columns, 3), minmax(0, 1fr)); gap: 4px; }
      .xiv-masonry-column { gap: 4px; }
      .xiv-tile { border-radius: 6px; }
      .xiv-pill { max-width: calc(100vw - 176px); overflow: hidden; text-overflow: ellipsis; }
      .xiv-actions { max-width: calc(100vw - 104px); }
      .xiv-btn { min-width: 36px; width: 36px; height: 36px; }
      #xiv-root[data-lightbox-active="true"] .xiv-btn {
        min-width: 34px; width: 34px; height: 34px; flex: 0 0 34px;
      }
    }
  `;

  const icons = {
    grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>',
    gridPlus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="6" height="6"/><rect x="3" y="15" width="6" height="6"/><rect x="15" y="3" width="6" height="6"/><path d="M18 14v7M14.5 17.5h7"/></svg>',
    gridMinus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="6" height="6"/><rect x="3" y="15" width="6" height="6"/><rect x="15" y="3" width="6" height="6"/><path d="M14.5 17.5h7"/></svg>',
    theme: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a9 9 0 1 0 9 9 6.5 6.5 0 0 1-9-9Z"/></svg>',
    fullscreen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M21 16v5h-5"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
    prevSet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6 9 12l6 6"/><path d="M20 6 14 12l6 6"/><path d="M4 5v14"/></svg>',
    nextSet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/><path d="M4 6l6 6-6 6"/><path d="M20 5v14"/></svg>',
    queueList: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="14" height="12" rx="2"/><path d="m6 15 3.1-3.2a1.4 1.4 0 0 1 2 0L14 15"/><circle cx="13.5" cy="10" r="1"/><path d="M7 3h12a2 2 0 0 1 2 2v10"/></svg>',
    creators: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="9" cy="7.5" r="3.8"/><path d="M2 20v-1.4C2 15.7 5 14 9 14s7 1.7 7 4.6V20M16 4a3.7 3.7 0 0 1 0 7.1M18.5 14.5c2.3.8 3.5 2.2 3.5 4.1V20"/></svg>',
    slow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M8 8l-4 4 4 4"/></svg>',
    fast: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M16 8l4 4-4 4"/></svg>',
    top: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16M6 15l6-6 6 6M12 9v10"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"/><path d="M19.4 15a1.8 1.8 0 0 0 .36 1.98l.05.05a2.1 2.1 0 0 1-2.97 2.97l-.05-.05a1.8 1.8 0 0 0-1.98-.36 1.8 1.8 0 0 0-1.1 1.66V21a2.1 2.1 0 0 1-4.2 0v-.07a1.8 1.8 0 0 0-1.1-1.66 1.8 1.8 0 0 0-1.98.36l-.05.05a2.1 2.1 0 0 1-2.97-2.97l.05-.05A1.8 1.8 0 0 0 3.6 15a1.8 1.8 0 0 0-1.66-1.1H1.9a2.1 2.1 0 0 1 0-4.2h.07A1.8 1.8 0 0 0 3.6 8a1.8 1.8 0 0 0-.36-1.98l-.05-.05A2.1 2.1 0 0 1 6.16 3l.05.05A1.8 1.8 0 0 0 8.2 3.4a1.8 1.8 0 0 0 1.1-1.66V1.7a2.1 2.1 0 0 1 4.2 0v.07a1.8 1.8 0 0 0 1.1 1.66 1.8 1.8 0 0 0 1.98-.36l.05-.05A2.1 2.1 0 0 1 19.6 6l-.05.05A1.8 1.8 0 0 0 19.2 8a1.8 1.8 0 0 0 1.66 1.1h.07a2.1 2.1 0 0 1 0 4.2h-.07A1.8 1.8 0 0 0 19.4 15Z"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 10v7M12 7h.01"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.1 0l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>'
  };

  function absoluteUrl(value, base = location.href) {
    if (!value) return "";
    try {
      return new URL(value, base).href;
    } catch {
      return "";
    }
  }

  function normalizedPageUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      parsed.hash = "";
      return parsed.href.replace(/\/$/, "/");
    } catch {
      return "";
    }
  }

  function samePageUrl(a, b) {
    return normalizedPageUrl(a) === normalizedPageUrl(b);
  }

  function galleryQueueStorageKey(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      return `flowlens-gallery-queue:${parsed.origin}`;
    } catch {
      return "flowlens-gallery-queue";
    }
  }

  function galleryQueueAutoOpenKey() {
    return "flowlens-gallery-queue-auto-open";
  }

  function activeGalleryQueueUrl() {
    return normalizedPageUrl(state.galleryQueueCurrentUrl || location.href);
  }

  function galleryQueueIndexForUrl(queue, url) {
    const clean = normalizedPageUrl(url);
    if (!clean) return -1;
    const lower = clean.toLowerCase();
    return queue.findIndex((item) => {
      const candidate = normalizedPageUrl(item);
      return samePageUrl(candidate, clean) || candidate.toLowerCase() === lower;
    });
  }

  function cleanPageTitle(value, fallback = "") {
    const text = String(value || "")
      .replace(/\s+/g, " ")
      .replace(/\s*[-_|–—]+\s*(?:xChina|PornPics|FlowLens|瀑光).*$/i, "")
      .trim();
    return text || fallback || "";
  }

  function pageTitleFromDocument(doc = document, fallbackUrl = location.href) {
    const raw = doc.querySelector?.('meta[property="og:title"], meta[name="twitter:title"]')?.getAttribute?.("content")
      || doc.querySelector?.("h1")?.textContent
      || doc.title
      || "";
    return cleanPageTitle(raw, pageBookmarkHost(fallbackUrl) || fallbackUrl);
  }

  function xchinaPhotoInfo(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      if (!/(^|\.)xchina\.co$/i.test(parsed.hostname)) return null;
      const legacy = parsed.pathname.match(/^\/photo\/id-([A-Za-z0-9_-]+)(?:\.html|\/(\d+)\.html)$/i);
      const modern = parsed.pathname.match(/^\/photo\/((?!id-)[A-Za-z0-9_-]+)(?:\/(\d+))?\/?$/i);
      const match = legacy || modern;
      if (!match) return null;
      const pageKey = ["page", "p"].find(key => parsed.searchParams.has(key));
      const page = Number(match[2] || (pageKey ? parsed.searchParams.get(pageKey) : 1));
      if (!Number.isInteger(page) || page < 1 || page > 1000) return null;
      const prefix = new URL(parsed.href);
      prefix.pathname = legacy ? `/photo/id-${match[1]}/` : `/photo/${match[1]}`;
      prefix.searchParams.delete("page");
      prefix.searchParams.delete("p");
      prefix.hash = "";
      return { id: match[1], page, prefix: prefix.href, legacy: !!legacy, pageKey };
    } catch {
      return null;
    }
  }

  function isXchinaPhotoUrl(url = location.href) {
    return !!xchinaPhotoInfo(url);
  }

  function isX810114Url(url = location.href) {
    try {
      return new URL(url, location.href).hostname === "x.810114.xyz";
    } catch {
      return false;
    }
  }

  function isSelfieGalleryQueueUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      return parsed.origin === location.origin && SELFIE_GALLERY_PATH_RE.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function isQueueCandidateUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      const host = parsed.hostname;
      const path = parsed.pathname;
      const current = new URL(location.href);
      if (/\.(?:avif|gif|jpe?g|png|webp|mp4|webm|mov|m4v)$/i.test(path)) return false;
      if (current.hostname === "cosluna.com") {
        const locale = current.pathname.match(/^\/(zh|ja|ko)\//)?.[1] || "";
        const album = path.match(/^\/(?:(zh|ja|ko)\/)?albums\/[^/]+\/?$/);
        return parsed.origin === current.origin && !!album && (album[1] || "") === locale;
      }
      if (host === "flj-park.com" && current.origin === parsed.origin) {
        return path === "/" && /^[a-f0-9]{8}$/i.test(parsed.searchParams.get("code") || "");
      }
      // 自拍图库 uses opaque internationalized hostnames, but its gallery pages
      // consistently use this path shape. Keep the rule same-origin so generic
      // article pages cannot pollute a gallery queue.
      if (parsed.origin === current.origin
        && SELFIE_GALLERY_PATH_RE.test(current.pathname)
        && SELFIE_GALLERY_PATH_RE.test(path)) {
        return true;
      }
      if (/^www\.pornpics\.com$/i.test(host) || /(^|\.)pornpics\.com$/i.test(host)) {
        return /\/(?:[a-z]{2}\/)?galleries\/[^/]+-\d+\/?$/i.test(path);
      }
      if (/(^|\.)xchina\.co$/i.test(host)) {
        return xchinaPhotoInfo(parsed.href)?.page === 1 || /^\/photos\/series-[A-Za-z0-9_-]+\/\d+\.html$/i.test(path);
      }
      if (/(^|\.)buondua\.com$/i.test(host)) {
        return /^\/[^?#]+-\d+(?:\/)?$/i.test(path) && !/\/(?:tag|category|page|collection)\//i.test(path);
      }
      if (/^x\.810114\.xyz$/i.test(host)) {
        const parts = path.split("/").filter(Boolean);
        return parts.length === 1 && /^[A-Za-z0-9_]{2,64}$/.test(parts[0]);
      }
      if (parsed.origin === current.origin) {
        if (path === "/" || /\.(?:css|js|json|xml|svg|ico|woff2?|ttf|map)(?:$|[?#])/i.test(path)) return false;
        if (/\/(?:tag|tags|category|categories|search|login|register|about|contact|privacy|terms|page)(?:\/|$)/i.test(path)) return false;
        if (/\.(?:html?|php|aspx?)$/i.test(path) || /\/(?:post|posts|article|articles|photo|photos|gallery|galleries|image|images|video|videos|jav|movie|movies)\//i.test(path)) return true;
        const parts = path.split("/").filter(Boolean);
        return parts.length >= 1 && parts.length <= 4 && /[A-Za-z0-9\u4e00-\u9fff]{3,}/.test(parts.at(-1) || "");
      }
    } catch {
      return false;
    }
    return false;
  }

  function pornpicsGalleryInfo(url) {
    try {
      const parsed = new URL(url, location.href);
      if (!/(^|\.)pornpics\.com$/i.test(parsed.hostname)) return null;
      const match = parsed.pathname.match(/^\/(?:([a-z]{2})\/)?galleries\/([^/?#]+)-(\d+)\/?$/i);
      if (!match) return null;
      return { locale: (match[1] || "en").toLowerCase(), slug: match[2].toLowerCase(), id: match[3] };
    } catch {
      return null;
    }
  }

  function galleryQueueDedupeKey(url) {
    const pornpics = pornpicsGalleryInfo(url);
    return pornpics ? `pornpics:${pornpics.id}` : normalizedPageUrl(url).toLowerCase();
  }

  function isPornpicsLanguageMirror(url, base = location.href) {
    const target = pornpicsGalleryInfo(url);
    const source = pornpicsGalleryInfo(base);
    if (!target || !source) return false;
    if (target.id === source.id) return !samePageUrl(url, base);
    return target.locale !== source.locale;
  }

  function collectX810114SidebarProfileQueue(doc = document) {
    const found = [];
    const seen = new Set();
    const banned = /^(static|manifest|favicon|photo|api|tag|search|assets|img|images|css|js)$/i;

    function add(name) {
      if (!name || !/^[A-Za-z0-9_]{2,64}$/.test(name) || banned.test(name)) return;
      const key = name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      found.push(`https://x.810114.xyz/${name}`);
    }

    function namesFrom(text) {
      return [...String(text || "").matchAll(/@\s*([A-Za-z0-9_]{2,64})/g)].map((match) => match[1]);
    }

    function scan(root) {
      if (!root) return;
      // React renders ["@", username, count] as separate text nodes. Read the
      // complete handle label, without joining neighbouring account cards or
      // interpreting the footer's email address as another account.
      const labels = [root, ...Array.from(root.querySelectorAll?.("*") || [])];
      for (const label of labels) {
        if (label.closest?.("#xiv-root, script, style, footer")) continue;
        const text = String(label.textContent || "").trim();
        const match = text.match(/^@\s*([A-Za-z0-9_]{2,64})(?:\s*[·•]\s*\d+\s*媒体)?$/);
        if (match) add(match[1]);
      }
    }

    // Prefer the site's sidebar before inspecting the entire React tree.
    for (const rail of doc.querySelectorAll?.("aside, .border-l, [class~='w-1/4']") || []) {
      if (rail.closest?.("#xiv-root, footer") || !rail.textContent.includes("@")) continue;
      scan(rail);
      if (found.length) return found;
    }
    const win = doc.defaultView || window;
    const viewportWidth = Number(win?.innerWidth || 0);
    const candidates = Array.from(doc.querySelectorAll?.("aside, section, div") || [])
      .map((el) => {
        if (el.closest?.("#xiv-root, footer")) return null;
        const names = namesFrom(el.textContent || "");
        if (names.length < 2) return null;
        const cls = String(el.className || "");
        let rect = { x: 0, y: 0, width: 0, height: 0 };
        try { rect = el.getBoundingClientRect?.() || rect; } catch {}
        const rightRail = viewportWidth ? rect.x > viewportWidth * 0.55 && rect.width > 120 : false;
        const railClass = /(?:\bw-1\/4\b|border-l|right-0|max-w-sm|overflow-auto|bg-white)/i.test(cls);
        const cardCount = Array.from(el.querySelectorAll?.("*") || [])
          .filter((node) => namesFrom(node.textContent || "").length === 1 && /(?:hover:cursor-pointer|cursor-pointer|rounded|shadow|items-center|bg-gray)/i.test(String(node.className || "")))
          .length;
        const score = names.length * 10 + cardCount * 40 + (rightRail ? 1000 : 0) + (railClass ? 300 : 0) - Math.max(0, el.children.length - 80);
        return { el, score, names };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    const best = candidates[0]?.el || doc.body || doc.documentElement;
    scan(best);
    return found;
  }

  function collectGalleryQueueFromDocument(doc = document, base = location.href, sidebar = null) {
    const queue = [];
    const seen = new Set();

    function remember(raw) {
      const url = normalizedPageUrl(absoluteUrl(raw, base));
      if (!url || !isQueueCandidateUrl(url)) return;
      if (isPornpicsLanguageMirror(url, base)) return;
      if (isPhotoGalleryPage(base) && sameGalleryPage(url, base)) return;
      const key = galleryQueueDedupeKey(url);
      if (seen.has(key)) return;
      seen.add(key);
      queue.push(url);
    }

    if (/^https?:\/\/x\.810114\.xyz(?:\/|$)/i.test(base)) {
      const sidebarQueue = sidebar ?? collectX810114SidebarProfileQueue(doc);
      if (sidebarQueue.length) {
        sidebarQueue.forEach(remember);
        return queue;
      }
    }

    if (isPornpicsGalleryPage(base)) {
      doc.querySelectorAll("a[href*='/galleries/']").forEach((link) => {
        const image = link.querySelector("img")
          || link.parentElement?.querySelector?.("img")
          || link.closest("article, li, [class*='card' i], [class*='tile' i], [class*='item' i]")?.querySelector?.("img");
        if (image) remember(link.getAttribute("href"));
      });
      return queue;
    }

    doc.querySelectorAll("a[href]").forEach((link) => remember(link.getAttribute("href")));
    collectGalleryQueueUrlsFromHtml(doc, base).forEach(remember);
    if (/^https?:\/\/x\.810114\.xyz(?:\/|$)/i.test(base)) {
      collectX810114ProfileQueueFromText(doc).forEach(remember);
    }
    return queue;
  }

  function xchinaAdjacentLinksFromDocument(doc = document, base = location.href) {
    if (!isXchinaPhotoUrl(base)) return { previous: "", next: "" };
    const result = { previous: "", next: "" };
    doc.querySelectorAll?.("a[href]").forEach((link) => {
      const href = normalizedPageUrl(absoluteUrl(link.getAttribute("href"), base));
      if (!href || !isQueueCandidateUrl(href)) return;
      if (sameGalleryPage(href, base)) return;
      const text = [
        link.textContent,
        link.getAttribute("title"),
        link.getAttribute("aria-label"),
        link.getAttribute("rel"),
        link.className,
        link.id
      ].join(" ");
      if (!result.previous && /(?:上一|上组|prev|previous|left)/i.test(text)) result.previous = href;
      if (!result.next && /(?:下一|下组|next|right)/i.test(text)) result.next = href;
    });
    return result;
  }

  function genericAdjacentLinksFromDocument(doc = document, base = location.href) {
    const result = { previous: "", next: "" };
    try {
      const current = new URL(base, location.href);
      doc.querySelectorAll?.("a[href]").forEach((link) => {
        const href = normalizedPageUrl(absoluteUrl(link.getAttribute("href"), base));
        if (!href || !isQueueCandidateUrl(href) || samePageUrl(href, base)) return;
        const parsed = new URL(href, base);
        if (parsed.origin !== current.origin) return;
        const text = [
          link.textContent,
          link.getAttribute("title"),
          link.getAttribute("aria-label"),
          link.getAttribute("rel"),
          link.className,
          link.id
        ].join(" ").replace(/\s+/g, " ");
        if (!result.previous && /(?:上一|上组|上一篇|prev|previous|older|left|back)/i.test(text)) result.previous = href;
        if (!result.next && /(?:下一|下组|下一篇|next|newer|right|forward)/i.test(text)) result.next = href;
      });
    } catch {}
    return result;
  }

  function collectGalleryQueueUrlsFromHtml(doc = document, base = location.href) {
    const found = [];
    const seen = new Set();
    const html = doc.documentElement?.innerHTML || "";
    if (!html) return found;

    function remember(raw) {
      const url = normalizedPageUrl(absoluteUrl(raw, base));
      if (!url || !isQueueCandidateUrl(url)) return;
      if (isPornpicsLanguageMirror(url, base)) return;
      const key = galleryQueueDedupeKey(url);
      if (seen.has(key)) return;
      seen.add(key);
      found.push(url);
    }

    if (!isPornpicsGalleryPage(base)) {
      for (const match of html.matchAll(/https?:\/\/(?:www\.)?pornpics\.com\/(?:[a-z]{2}\/)?galleries\/[^"'<>\\\s]+?-\d+\/?/gi)) remember(match[0]);
      for (const match of html.matchAll(/["'](\/(?:[a-z]{2}\/)?galleries\/[^"'<>\\\s]+?-\d+\/?)["']/gi)) remember(match[1]);
    }
    for (const match of html.matchAll(/https?:\/\/(?:www\.)?xchina\.co\/(?:photo\/id-[A-Za-z0-9_-]+\.html|photos\/series-[A-Za-z0-9_-]+\/\d+\.html)/gi)) remember(match[0]);
    for (const match of html.matchAll(/["'](\/(?:photo\/id-[A-Za-z0-9_-]+\.html|photos\/series-[A-Za-z0-9_-]+\/\d+\.html))["']/gi)) remember(match[1]);
    for (const match of html.matchAll(/https?:\/\/(?:www\.)?buondua\.com\/[^"'<>\\\s]+?-\d+\/?/gi)) remember(match[0]);
    for (const match of html.matchAll(/https?:\/\/x\.810114\.xyz\/([A-Za-z0-9_]{2,64})(?:[/?#"'<>\\\s]|$)/g)) remember(`https://x.810114.xyz/${match[1]}`);
    if (SELFIE_GALLERY_PATH_RE.test(new URL(base, location.href).pathname)) {
      for (const match of html.matchAll(/(?:https?:\/\/[^"'<>\\\s]+)?\/?(?:top_\d+_)?content_\d+\.html(?:[?#][^"'<>\\\s]*)?/gi)) remember(match[0]);
    }
    return found;
  }

  function collectX810114ProfileQueueFromText(doc = document) {
    const found = [];
    const seen = new Set();
    const banned = /^(static|manifest|favicon|photo|api|tag|search|assets|img|images|css|js)$/i;
    function add(name) {
      if (!name || !/^[A-Za-z0-9_]{2,64}$/.test(name) || banned.test(name)) return;
      const key = name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      found.push(`https://x.810114.xyz/${name}`);
    }
    function scan(text) {
      const matches = String(text || "").matchAll(/@\s*([A-Za-z0-9_]{2,64})/g);
      for (const match of matches) {
        add(match[1]);
      }
    }

    function scanRoot(root) {
      if (!root) return;
      try {
        const filter = doc.defaultView?.NodeFilter || window.NodeFilter;
        const walker = doc.createTreeWalker(root, filter.SHOW_TEXT);
        let node = null;
        while ((node = walker.nextNode())) scan(node.nodeValue);
      } catch {
        scan(root.textContent || "");
      }
      root.querySelectorAll?.("[title], [aria-label], [data-username], [data-user], [data-name], [href]").forEach((el) => {
        scan([
          el.getAttribute("title"),
          el.getAttribute("aria-label"),
          el.getAttribute("data-username"),
          el.getAttribute("data-user"),
          el.getAttribute("data-name"),
          el.getAttribute("href"),
          el.textContent
        ].filter(Boolean).join(" "));
      });
      root.querySelectorAll?.("*").forEach((el) => {
        if (el.shadowRoot) scanRoot(el.shadowRoot);
        if (el.tagName === "IFRAME") {
          try { scanRoot(el.contentDocument); } catch { /* Cross-origin frames are inaccessible. */ }
        }
      });
    }

    scanRoot(doc.body || doc.documentElement);
    scan(doc.body?.innerText || "");
    scan(doc.body?.textContent || "");

    doc.querySelectorAll("[title], [aria-label], [data-username], [data-user], [data-name]").forEach((el) => {
      scan([
        el.getAttribute("title"),
        el.getAttribute("aria-label"),
        el.getAttribute("data-username"),
        el.getAttribute("data-user"),
        el.getAttribute("data-name")
      ].filter(Boolean).join(" "));
    });
    const html = doc.documentElement?.innerHTML || "";
    for (const match of html.matchAll(/https?:\/\/x\.810114\.xyz\/([A-Za-z0-9_]{2,64})(?:[/?#"'<>\\\s]|$)|["']\/([A-Za-z0-9_]{2,64})(?:[/?#"'<>\\\s]|$)/g)) {
      const name = match[1] || match[2] || "";
      add(name);
    }
    return found;
  }

  function readStoredGalleryQueue() {
    try {
      const raw = sessionStorage.getItem(galleryQueueStorageKey());
      const data = JSON.parse(raw || "[]");
      if (!Array.isArray(data)) return [];
      const base = activeGalleryQueueUrl();
      const seen = new Set();
      return data.map(normalizedPageUrl).filter((url) => {
        if (!isQueueCandidateUrl(url) || isPornpicsLanguageMirror(url, base)) return false;
        const key = galleryQueueDedupeKey(url);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    } catch {
      return [];
    }
  }

  function writeStoredGalleryQueue(queue) {
    try {
      sessionStorage.setItem(galleryQueueStorageKey(), JSON.stringify(queue.slice(0, 300)));
    } catch {
      // Queue persistence is best-effort.
    }
  }

  function refreshGalleryQueue(doc = state.galleryDocument || document, base = state.galleryDocumentUrl || location.href) {
    if (location.hostname === "cosluna.com" && initCoslunaQueue()) return;
    if (state.parkDirectory) return refreshParkCreators();
    if (location.hostname === "flj-park.com" && location.pathname === "/") return;
    // Pagination can add media, but must not replace the current group's navigation.
    if (state.galleryDocument && doc !== state.galleryDocument && sameGalleryPage(base, activeGalleryQueueUrl()) && !samePageUrl(base, activeGalleryQueueUrl())) return;
    rememberGalleryQueueTitles(doc, base);
    const stored = readStoredGalleryQueue();
    const rail = isX810114Url(base) ? collectX810114SidebarProfileQueue(doc) : null;
    const discovered = collectGalleryQueueFromDocument(doc, base, rail);
    const current = isX810114Url(base) ? normalizedPageUrl(location.href) : activeGalleryQueueUrl();
    const merged = [];
    const seen = new Set();

    function remember(url) {
      const clean = normalizedPageUrl(url);
      if (!clean || !isQueueCandidateUrl(clean)) return;
      if (isPornpicsLanguageMirror(clean, current)) return;
      const key = galleryQueueDedupeKey(clean);
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(clean);
    }

    if (isX810114Url(base) || isX810114Url(current)) {
      const sidebar = (rail ?? collectX810114SidebarProfileQueue(doc)).map(normalizedPageUrl).filter(isQueueCandidateUrl);
      const docBase = normalizedPageUrl(doc?.documentElement?.dataset?.xivBase || base);
      if (sidebar.length && samePageUrl(docBase, activeGalleryQueueUrl())) {
        state.x810114ActiveSidebarQueue = sidebar;
      }
      const liveSidebar = state.xBrowseQueue || (sidebar.length ? sidebar : state.x810114ActiveSidebarQueue || []);
      const primary = liveSidebar.length ? liveSidebar : discovered.length > stored.length ? discovered : stored;
      const secondary = primary === discovered ? stored : discovered;
      primary.forEach(remember);
      if (!state.xBrowseQueue) secondary.forEach(remember);
      if (isQueueCandidateUrl(current)) remember(current);
      state.galleryQueue = merged;
      state.galleryQueueIndex = galleryQueueIndexForUrl(merged, current);
      if (!state.xBrowseQueue && merged.length > 1) writeStoredGalleryQueue(merged);
      syncGalleryQueueButtons();
      return;
    }

    const adjacent = isXchinaPhotoUrl(current)
      ? xchinaAdjacentLinksFromDocument(doc, base)
      : genericAdjacentLinksFromDocument(doc, base);
    if (adjacent.previous || adjacent.next) {
      if (adjacent.previous) remember(adjacent.previous);
      if (isQueueCandidateUrl(current)) remember(current);
      if (adjacent.next) remember(adjacent.next);
      discovered.forEach(remember);
      stored.forEach(remember);
    } else {
      stored.forEach(remember);
      discovered.forEach(remember);
      if (isQueueCandidateUrl(current)) remember(current);
    }
    state.galleryQueue = merged;
    state.galleryQueueIndex = galleryQueueIndexForUrl(merged, current);
    if (merged.length > 1) writeStoredGalleryQueue(merged);
    syncGalleryQueueButtons();
  }

  function rebuildGalleryQueueFromVisiblePage() {
    if (state.cosluna || state.parkDirectory || state.parkAuthors) return;
    const visibleDocument = state.galleryDocument || document;
    const visibleBase = state.galleryDocumentUrl || location.href;
    rememberGalleryQueueTitles(visibleDocument, visibleBase);
    const current = isX810114Url(visibleBase) ? normalizedPageUrl(location.href) : activeGalleryQueueUrl();
    const rail = isX810114Url(visibleBase) ? collectX810114SidebarProfileQueue(visibleDocument) : null;
    const discovered = collectGalleryQueueFromDocument(visibleDocument, visibleBase, rail);
    const stored = readStoredGalleryQueue();
    const merged = [];
    const seen = new Set();

    function remember(url) {
      const clean = normalizedPageUrl(url);
      if (!clean || !isQueueCandidateUrl(clean)) return;
      if (isPornpicsLanguageMirror(clean, current)) return;
      const key = galleryQueueDedupeKey(clean);
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(clean);
    }

    if (isX810114Url(visibleBase) || isX810114Url(current)) {
      const sidebar = (rail ?? collectX810114SidebarProfileQueue(visibleDocument)).map(normalizedPageUrl).filter(isQueueCandidateUrl);
      const docBase = normalizedPageUrl(visibleDocument.documentElement?.dataset?.xivBase || visibleBase);
      if (sidebar.length && samePageUrl(docBase, activeGalleryQueueUrl())) {
        state.x810114ActiveSidebarQueue = sidebar;
      }
      const liveSidebar = state.xBrowseQueue || (sidebar.length ? sidebar : state.x810114ActiveSidebarQueue || []);
      const primary = liveSidebar.length ? liveSidebar : discovered.length > stored.length ? discovered : stored;
      const secondary = primary === discovered ? stored : discovered;
      primary.forEach(remember);
      if (!state.xBrowseQueue) secondary.forEach(remember);
      if (isQueueCandidateUrl(current)) remember(current);
      if (merged.length < 2) {
        window.setTimeout(() => refreshGalleryQueue(), 120);
        return false;
      }
      state.galleryQueue = merged;
      state.galleryQueueIndex = galleryQueueIndexForUrl(merged, current);
      if (!state.xBrowseQueue) writeStoredGalleryQueue(merged);
      syncGalleryQueueButtons();
      return true;
    }

    const adjacent = isXchinaPhotoUrl(current)
      ? xchinaAdjacentLinksFromDocument(visibleDocument, visibleBase)
      : genericAdjacentLinksFromDocument(visibleDocument, visibleBase);
    if (adjacent.previous || adjacent.next) {
      if (adjacent.previous) remember(adjacent.previous);
      if (isQueueCandidateUrl(current)) remember(current);
      if (adjacent.next) remember(adjacent.next);
      discovered.forEach(remember);
      stored.forEach(remember);
    } else {
      discovered.forEach(remember);
      stored.forEach(remember);
      if (isQueueCandidateUrl(current)) remember(current);
    }
    if (merged.length < 2) {
      // x.810114 renders the recommendation rail lazily. A second pass after
      // layout catches cards that appeared between the original refresh and tap.
      if (isGenericX810114Page()) {
        window.setTimeout(() => refreshGalleryQueue(), 120);
      }
      return false;
    }
    state.galleryQueue = merged;
    state.galleryQueueIndex = galleryQueueIndexForUrl(merged, current);
    writeStoredGalleryQueue(merged);
    syncGalleryQueueButtons();
    return true;
  }

  function scheduleGalleryQueueRefresh() {
    clearTimeout(state.galleryQueueRefreshTimer);
    state.galleryQueueRefreshTimer = window.setTimeout(() => refreshGalleryQueue(), 180);
  }

  function startGalleryQueueObserver() {
    if (state.galleryQueueObserver || !document.documentElement) return;
    state.galleryQueueObserver = new MutationObserver((mutations) => {
      if (mutations.every((mutation) => {
        const target = mutation.target;
        return state.root?.contains(target) || state.launch?.contains(target) || !isGalleryQueueMutation(mutation);
      })) return;
      scheduleGalleryQueueRefresh();
    });
    state.galleryQueueObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href", "title", "aria-label", "data-username", "data-user", "data-name"]
    });
    [300, 900, 1800, 3200].forEach((delay) => window.setTimeout(() => refreshGalleryQueue(), delay));
  }

  function galleryQueueTarget(delta) {
    if (!state.galleryQueue.length) refreshGalleryQueue();
    if (state.galleryQueue.length < 2) rebuildGalleryQueueFromVisiblePage();
    const queue = state.galleryQueue;
    if (queue.length < 2) return "";
    const activeUrl = state.pendingGalleryUrl || state.galleryQueueCursorUrl || activeGalleryQueueUrl();
    const computedIndex = galleryQueueIndexForUrl(queue, activeUrl);
    let index = computedIndex >= 0 ? computedIndex : state.galleryQueueIndex;
    if (computedIndex >= 0 && !state.pendingGalleryUrl) state.galleryQueueIndex = computedIndex;
    if (index < 0 && isGenericX810114Page() && !isQueueCandidateUrl(activeUrl)) {
      return delta > 0 ? queue[0] : queue[queue.length - 1];
    }
    if (index < 0) index = 0;
    const next = (index + delta + queue.length) % queue.length;
    const url = queue[next];
    return samePageUrl(url, activeUrl) ? "" : url;
  }

  function x810114QueueTarget(delta) {
    if (!isGenericX810114Page()) return "";
    const activeUrl = state.pendingGalleryUrl || state.galleryQueueCursorUrl || activeGalleryQueueUrl();
    if (state.xBrowseQueue?.length > 1) {
      const list = state.xBrowseQueue;
      const at = list.findIndex(url => url.toLowerCase() === activeUrl.toLowerCase());
      if (at >= 0) return list[(at + (delta > 0 ? 1 : -1) + list.length) % list.length];
    }
    const sidebar = state.x810114ActiveSidebarQueue?.length
      ? state.x810114ActiveSidebarQueue : collectX810114SidebarProfileQueue(document);
    const queues = [state.xBrowseQueue, sidebar, state.galleryQueue, readStoredGalleryQueue()]
      .map(list => [...new Set((list || []).map(normalizedPageUrl).filter(isQueueCandidateUrl))]);
    const queue = queues.find(list => galleryQueueIndexForUrl(list, activeUrl) >= 0) || queues.find(list => list.length > 1) || [];
    if (queue.length < 2) return "";
    const index = galleryQueueIndexForUrl(queue, activeUrl);
    const direction = delta >= 0 ? 1 : -1;
    const target = index >= 0 ? queue[(index + direction + queue.length) % queue.length]
      : direction > 0 ? queue[0] : queue[queue.length - 1];
    return samePageUrl(target, activeUrl) ? "" : target;
  }

  function rememberX810114QueueVisit(target) {
    if (!isGenericX810114Page()) return;
    const visits = [
      ...(state.x810114RecentQueue || []),
      activeGalleryQueueUrl(),
      normalizedPageUrl(target)
    ].filter(isQueueCandidateUrl);
    const deduped = [];
    const seen = new Set();
    for (let i = visits.length - 1; i >= 0; i -= 1) {
      const url = visits[i];
      const key = url.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.unshift(url);
    }
    state.x810114RecentQueue = deduped.slice(-12);
  }

  function syncGalleryQueueButtons() {
    const hasQueue = state.galleryQueue.length > 1;
    const canLoadCreators = state.parkDirectory && document.querySelector("#more:not([hidden])") != null;
    const allowRefreshClick = !hasQueue && isGenericX810114Page();
    const total = state.galleryQueue.length || 0;
    const index = state.galleryQueueIndex >= 0 ? state.galleryQueueIndex + 1 : 0;
    state.root?.querySelectorAll('[data-xiv="prev-set"], [data-xiv="next-set"]').forEach((button) => {
      const label = button.dataset.xiv === "prev-set" ? "上一组" : "下一组";
      const canPage = state.cosluna && (button.dataset.xiv === "next-set" ? state.cosluna.next : state.cosluna.previous);
      const canSwitch = hasQueue || !!canPage || (state.parkAuthors && !state.parkAuthors.done) || (canLoadCreators && button.dataset.xiv === "next-set");
      const disabled = !canSwitch && !allowRefreshClick;
      if (button.disabled !== disabled) button.disabled = disabled;
      const enabled = canSwitch ? "true" : "false";
      if (button.dataset.enabled !== enabled) button.dataset.enabled = enabled;
      const shortcut = button.dataset.xiv === "prev-set" ? "," : ".";
      const title = canSwitch && index ? `${label}（${index}/${total}，${shortcut}）` : `${label}（未识别到队列，${shortcut}）`;
      if (button.title !== title) button.title = title;
    });
    const listButton = state.root?.querySelector('[data-xiv="queue-list"]');
    if (listButton) {
      const disabled = !total && !allowRefreshClick;
      if (listButton.disabled !== disabled) listButton.disabled = disabled;
      const enabled = total ? "true" : "false";
      if (listButton.dataset.enabled !== enabled) listButton.dataset.enabled = enabled;
      const title = isGenericX810114Page() ? "切换博主 · 搜索标签" : total ? `组列表（${index || 0}/${total}）` : "组列表（尚未识别到内容）";
      if (listButton.title !== title) listButton.title = title;
    }
    renderGalleryQueuePanel();
  }

  function galleryQueueCoverFromImage(image, base = location.href) {
    if (!image) return "";
    const identity = [
      image.getAttribute?.("alt"),
      image.getAttribute?.("title"),
      image.getAttribute?.("class"),
      image.getAttribute?.("id")
    ].filter(Boolean).join(" ");
    if (/(?:logo|google|language|locale|flag|avatar|icon|sprite)/i.test(identity)) return "";
    const declaredWidth = Number.parseInt(image.getAttribute?.("width") || "0", 10);
    const declaredHeight = Number.parseInt(image.getAttribute?.("height") || "0", 10);
    if (declaredWidth > 0 && declaredHeight > 0 && Math.max(declaredWidth, declaredHeight) < 140) return "";
    const srcset = image.getAttribute?.("srcset") || image.getAttribute?.("data-srcset") || "";
    const srcsetUrl = srcset.split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean).at(-1) || "";
    const raw = image.currentSrc
      || image.getAttribute?.("src")
      || image.getAttribute?.("data-src")
      || image.getAttribute?.("data-original")
      || image.getAttribute?.("data-lazy-src")
      || srcsetUrl;
    const url = absoluteUrl(String(raw || "").split(/\s+/)[0], base);
    if (!url || !/^(?:https?:|data:|blob:)/i.test(url)) return "";
    if (/(?:logo|favicon|icon|sprite|avatar|google|flag|language)[._\/-]/i.test(url)) return "";
    return url;
  }

  function rememberGalleryQueueTitles(doc = document, base = location.href) {
    if (!doc?.querySelectorAll) return;
    doc.querySelectorAll("a[href]").forEach((anchor) => {
      const url = normalizedPageUrl(absoluteUrl(anchor.getAttribute("href"), base));
      if (!isQueueCandidateUrl(url)) return;
      if (isPornpicsLanguageMirror(url, base)) return;
      const raw = anchor.getAttribute("title") || anchor.getAttribute("aria-label") || anchor.textContent || "";
      const title = String(raw).replace(/\s+/g, " ").trim();
      if (!title || /^(上一组|下一组|上一页|下一页|previous|next)$/i.test(title)) return;
      const previous = state.galleryQueueTitles.get(url);
      if (!previous || title.length > previous.length) state.galleryQueueTitles.set(url, title.slice(0, 100));
      if (!state.galleryQueueCovers.has(url)) {
        const nearby = anchor.querySelector("img")
          || anchor.parentElement?.querySelector?.("img")
          || anchor.closest("article, li, [class*='card' i], [class*='item' i]")?.querySelector?.("img");
        const cover = galleryQueueCoverFromImage(nearby, base);
        if (cover) state.galleryQueueCovers.set(url, cover);
      }
    });
    const currentUrl = normalizedPageUrl(doc?.documentElement?.dataset?.xivBase || base);
    const currentTitle = pageTitleFromDocument(doc, currentUrl);
    if (isQueueCandidateUrl(currentUrl) && currentTitle) state.galleryQueueTitles.set(currentUrl, currentTitle.slice(0, 100));
    if (isQueueCandidateUrl(currentUrl) && !state.galleryQueueCovers.has(currentUrl)) {
      const selectorGroups = isPornpicsGalleryPage(currentUrl)
        ? ["#tiles img", "[class*='thumb' i] img", "[class*='gallery' i] img", "main img"]
        : ["main article img, main img, article img"];
      for (const selectors of selectorGroups) {
        for (const image of doc.querySelectorAll?.(selectors) || []) {
          const cover = galleryQueueCoverFromImage(image, currentUrl);
          if (!cover) continue;
          state.galleryQueueCovers.set(currentUrl, cover);
          break;
        }
        if (state.galleryQueueCovers.has(currentUrl)) break;
      }
    }
  }

  function galleryQueueDisplayTitle(url, index) {
    const stored = state.galleryQueueTitles.get(normalizedPageUrl(url));
    if (stored) return stored;
    try {
      const parsed = new URL(url, location.href);
      const tail = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() || "")
        .replace(/\.(?:html?|php)$/i, "")
        .replace(/[-_]+/g, " ")
        .trim();
      return tail || parsed.hostname || `第 ${index + 1} 组`;
    } catch {
      return `第 ${index + 1} 组`;
    }
  }

  function galleryQueueDisplayUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      if (state.parkDirectory || state.parkAuthors) return parsed.hostname + parsed.pathname + parsed.search;
      return `${parsed.hostname}${decodeURIComponent(parsed.pathname)}`;
    } catch {
      return String(url || "");
    }
  }

  async function fetchXDirectoryPage(path, signal, { stats = false, legacy = false } = {}) {
    const root = "https://x.moonchan.xyz/api/twitter/";
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.throwIfAborted();
    signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(cancel, stats ? 11000 : 7500);
    // Match the public sidebar's two response formats and cursor conventions.
    const args = new URLSearchParams(path.split("?")[1]);
    const after = args.get("after");
    const classic = path.startsWith("users?") ? "?list=users" + (after ? "&after=" + encodeURIComponent(after) : "")
      : path.startsWith("search?") ? "?by=" + args.get("by") + "&search=" + encodeURIComponent(args.get("q")) : "";
    async function read(suffix) {
      const url = root + suffix;
      let response;
      try {
        response = await fetch(url, { credentials: "omit", signal: controller.signal });
      } catch (error) {
        controller.signal.throwIfAborted();
        if (!(error instanceof TypeError)) throw error;
        const reply = await waitWithSignal(fetchTextViaBackground(url, location.href, controller.signal, 6000), controller.signal);
        if (reply?.ok) return JSON.parse(reply.text);
        if (/^HTTP \d{3}$/.test(reply?.error)) throw new Error(reply.error);
        throw error;
      }
      if (!response.ok) {
        const error = new Error("HTTP " + response.status);
        const retry = response.headers?.get("Retry-After");
        const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
        if (Number.isFinite(until) && until > Date.now()) error.retryAt = until;
        throw error;
      }
      return response.json();
    }
    try {
      let data, primaryError;
      if (!legacy || !classic) {
        try {
          data = await read("v2/" + path);
        } catch (error) {
          controller.signal.throwIfAborted();
          if (!classic || error.retryAt || !/^HTTP (403|404|405|410|422)$/.test(error.message)) throw error;
          primaryError = error;
          legacy = true;
        }
      }
      if (legacy && classic) {
        try {
          data = await read(classic);
        } catch (error) {
          // Preserve the primary refusal if the compatibility endpoint is absent.
          if (primaryError?.message === "HTTP 403" && !error.retryAt && /^HTTP (404|405|410)$/.test(error.message)) throw primaryError;
          throw error;
        }
      }
      controller.signal.throwIfAborted();
      const rows = Array.isArray(data) ? data : data?.users;
      if (!Array.isArray(rows) || data.error || rows.some(row => !/^[A-Za-z0-9_]{1,64}$/.test(row?.username || ""))) {
        throw new Error("无效的博主列表");
      }
      // An empty fallback at a previously unverified cursor is not proof of completion.
      if (stats && primaryError && !rows.length) throw primaryError;
      return { rows, legacy, total: Number.isSafeInteger(data.total) ? data.total : null,
        done: data.has_more === false || (!rows.length && data.has_more !== true) };
    } catch (error) {
      if (controller.signal.aborted && !signal.aborted) throw new Error("请求超时");
      throw error;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
    }
  }

  function xDirectoryCounts(card) {
    const count = value => /^\d+$/.test(String(value)) && Number.isSafeInteger(+value) ? +value : null;
    const photos = count(card.photo_count), videos = count(card.video_count);
    const total = count(card.total_urls) ?? (photos != null && videos != null ? photos + videos : null);
    return { photos, videos, total };
  }

  function xDirectoryFilters() {
    const read = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
    const blocked = new Set(Object.entries(read("block-map") || {}).filter(([, v]) => v).map(([k]) => k.toLowerCase()));
    const mode = !!(read("gay-mode") ?? read("tp_gay_mode_v1"));
    const custom = read("gay-tags") || read("tp_gay_tags_v1");
    const group = new Set(Array.isArray(custom) && custom.length ? custom.map(t => String(t).replace(/^#+/, "")) :
      ["男性", "男娘", "人妖", "露屌", "阳痿", "男同"]);
    const rules = read("tag-rules")?.block;
    const excluded = Array.isArray(rules) ? rules.filter(t => !group.has(t)) : [];
    if (!excluded.length) excluded.push("无关内容");
    const categories = [["男性","女性","男女性交","二次元","其他","无关内容"], ["有马","AI去马","无马"]];
    return card => {
      const entries = Object.entries(card.tags || {});
      const tags = entries.filter(([tag, score]) => score > 0 && !categories.some(set =>
        set.includes(tag) && set.some(other => Number(card.tags[other]) > Number(score))))
        .sort((a,b) => b[1] - a[1]).map(([t]) => t);
      const inGroup = entries.some(([t, score]) => score >= 0 && group.has(t.replace(/^#+/, "")));
      const hide = blocked.has(card.username.toLowerCase()) || (card.tags && mode !== inGroup) || tags.some(t => excluded.includes(t));
      return { tags, hide };
    };
  }

  function createXDirectory(panel) {
    panel.classList.add("xiv-directory");
    panel.setAttribute("aria-label", "切换博主");
    panel.innerHTML = `
      <div class="xd-head">
        <div class="xd-row"><strong>切换博主</strong>
          <button type="button" class="xd-link xd-stats" title="逐页汇总公开列表，包含被筛选的账号，可随时暂停">统计全站</button>
          <button type="button" class="xd-close" aria-label="关闭博主列表">×</button>
        </div>
        <div class="xd-note xd-totals" hidden></div>
        <input class="xd-search" type="search" placeholder="搜索昵称、@账号或 #标签" aria-label="搜索昵称、账号或标签" autocomplete="off" maxlength="100">
        <div class="xd-row"><div class="xd-note xd-status" role="status" style="flex:1"></div>
          <button type="button" class="xd-link xd-reset" hidden>全部博主</button></div>
      </div>
      <div class="xd-list"></div>`;
    const find = selector => panel.querySelector(".xd-" + selector);
    const list = find("list"), search = find("search"), status = find("status"), reset = find("reset");
    const totals = find("totals"), stats = find("stats");
    const cards = new Map(), directory = new Set(), hits = new Set();
    const key = name => String(name || "").toLowerCase();
    const current = () => key(x810114ProfileName(activeGalleryQueueUrl()));
    const urlFor = id => location.origin + "/" + cards.get(id).username;
    let filter, active, lastCard, after = "", done = false, busy = false, failure = "";
    let job, timer, shown = 35, matches = [], tagOffset = 0, tagTotal = null, tagMore = false;
    let simpleTags = false;
    const listGate = { until: 0 }, searchGate = { until: 0 };
    function noteRestriction(error, gate) {
      if (!error.retryAt && !/^HTTP (403|429)$/.test(error.message)) return;
      const until = error.retryAt || Date.now() + 60000;
      const targets = error.retryAt || error.message === "HTTP 429" ? [listGate, searchGate] : [gate];
      for (const item of targets) {
        if (until > item.until) Object.assign(item, { until, code: error.message });
      }
    }
    function waitLabel(gate) {
      const time = new Date(gate.until).toLocaleString("zh-CN", { hour12: false });
      const label = gate.code === "HTTP 403" ? "访问被拒绝" : gate.code === "HTTP 429" ? "接口限流" : "接口暂不可用";
      return label + "（" + gate.code + "），" + time + " 后可重试";
    }
    const element = (type, cls, text) => {
      const node = document.createElement(type);
      node.className = "xd-" + cls;
      if (type === "button") node.type = "button";
      if (text != null) node.textContent = text;
      return node;
    };
    function remember(card, target, overwrite = true) {
      if (!/^[a-z0-9_]{2,64}$/i.test(card?.username || "")) return;
      const id = key(card.username);
      const old = cards.get(id) || {};
      const next = { ...old };
      for (const field of ["username", "nick", "avatar", "photo_count", "video_count", "total_urls", "tags", "last_modify"]) {
        if (card[field] != null && card[field] !== "" && (overwrite || old[field] == null)) next[field] = card[field];
      }
      cards.set(id, next);
      target?.add(id);
    }
    function seed() {
      filter = xDirectoryFilters();
      // The host stores only a small subset. Use it for immediate results while
      // fetching the same public list/search pages as the sidebar.
      const rail = state.x810114ActiveSidebarQueue || [];
      for (const url of rail) remember({ username: x810114ProfileName(url) }, directory, false);
      for (const label of document.querySelectorAll("aside span, .border-l span, [class~='w-1/4'] span")) {
        if (label.closest("#xiv-root")) continue;
        const match = label.textContent.trim().match(/^@\s*(\w+)(?:\s*[·•]\s*(\d+)\s*媒体)?$/);
        if (!match) continue;
        const container = label.closest(".cursor-pointer");
        remember({ username: match[1], nick: label.previousElementSibling?.textContent?.trim(),
          avatar: container?.querySelector("img")?.src, total_urls: match[2] }, directory, false);
      }
      try {
        const cache = JSON.parse(localStorage.getItem("tp_v2_user_cards_cache_v1") || "{}");
        for (const item of Object.values(cache)) {
          if (Date.now() - item?.savedAt < 7 * 86400000) remember(item.data, null, false);
        }
      } catch {}
      active = current();
      lastCard = state.xCurrentCard;
      remember(lastCard);
      if (active && !cards.has(active)) remember({ username: x810114ProfileName(activeGalleryQueueUrl()) });
    }

    function row(id, tags, selectedTag) {
      const card = cards.get(id);
      const wrapper = element("div", "card");
      wrapper.dataset.current = String(id === active);
      const person = element("button", "person");
      person.dataset.person = id;
      const avatar = element("span", "avatar", Array.from(String(card.nick || card.username))[0].toUpperCase());
      const src = normalizeX810114ImageUrl(String(card.avatar || ""));
      if (/^https:\/\/video-cf\.twimg\.com\//i.test(src)) {
        const img = document.createElement("img");
        img.alt = "";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        img.onerror = () => img.remove();
        img.src = src;
        avatar.append(img);
      }
      const copy = element("span", "copy");
      copy.append(element("b", "", card.nick || card.username), element("span", "note", "@" + card.username));
      const { photos, videos, total } = xDirectoryCounts(card);
      const counts = element("span", "counts");
      const split = [photos != null && photos + " 图", videos != null && videos + " 视频"].filter(Boolean);
      counts.append(element("div", "", split.length === 2 ? split.join(" · ") : total != null ? total + " 媒体" : split.join("") || "数量未知"));
      if (split.length === 1 && total != null) counts.append(element("div", "", split[0]));
      if (id === active) counts.append(element("b", "current", "正在浏览"));
      person.append(avatar, copy, counts);
      wrapper.append(person);
      if (tags.length) {
        const group = element("div", "tags");
        for (const tag of tags) {
          const chip = element("button", "tag", "#" + tag);
          chip.dataset.tag = tag;
          chip.setAttribute("aria-pressed", String(key(tag) === selectedTag));
          group.append(chip);
        }
        wrapper.append(group);
      }
      return wrapper;
    }

    function render() {
      const input = key(search.value.trim()), query = input.replace(/^[@#]/, "").trim();
      const tagOnly = input.startsWith("#"), handleOnly = input.startsWith("@");
      const localFallback = !query && (failure || (busy && !after));
      const ids = new Set([active, ...(query ? [...hits, ...cards.keys()] : directory)]);
      if (localFallback) for (const id of cards.keys()) ids.add(id);
      const view = document.createDocumentFragment();
      matches = [];
      for (const id of ids) {
        const card = cards.get(id);
        if (!card) continue;
        const { tags, hide } = filter(card);
        if (hide && id !== active) continue;
        const local = tagOnly ? tags.some(t => key(t) === query) :
          id.includes(query) || (!handleOnly && (key(card.nick).includes(query) || tags.some(t => key(t).includes(query))));
        if (query && !local && (!hits.has(id) || (tagOnly && card.tags))) continue;
        matches.push(id);
        if (matches.length <= shown) view.append(row(id, tags, tagOnly ? query : ""));
      }
      reset.hidden = !input;
      const summary = tagOnly && tagTotal != null ? "标签共 " + tagTotal + " 人 · 显示 " + Math.min(matches.length, shown) + " 人" :
        query ? matches.length + " 位匹配" : "已载入 " + matches.length + " 位";
      status.textContent = summary + (busy ? (localFallback && matches.length ? " · 本地列表，正在更新…" : " · 正在查询…") : failure ? " · " + failure :
        query && !matches.length ? " · 换个关键词试试" :
        tagOnly && simpleTags ? " · 站内搜索及本地结果" : " · 点标签找同类");
      if (matches.length > shown || (!busy && (failure || tagMore || (!query && !done)))) {
        const more = element("button", "link", matches.length > shown ? "显示更多" : failure ? "重试" : "加载更多博主");
        more.classList.add("xd-more");
        view.append(more);
      }
      list.replaceChildren(view);
    }
    function cancelQuery() {
      clearTimeout(timer);
      job?.abort();
      job = null;
      busy = false;
    }
    const reason = error => /^(HTTP [0-9]{3}|请求超时|无效的博主列表|分页停滞|空列表)$/.test(error?.message)
      ? error.message : "无法连接接口";
    async function load() {
      cancelQuery();
      const raw = search.value.trim(), q = raw.replace(/^[@#]/, "").trim();
      const gate = q ? searchGate : listGate;
      if (Date.now() < gate.until) {
        failure = waitLabel(gate) + "，仅显示本地结果";
        render();
        return;
      }
      const request = job = new AbortController();
      busy = true;
      failure = "";
      render();
      const byTag = raw.startsWith("#") && q && q !== "." && q !== "..";
      const modes = raw.startsWith("#") ? ["tag"] : raw.startsWith("@") ? ["username"] : ["username", "nick", "tag"];
      const paths = q ? modes.map(by => "search?" + new URLSearchParams({ q, by, limit: "25" })) :
        ["users?limit=25" + (after ? "&after=" + encodeURIComponent(after) : "")];
      const pages = await Promise.allSettled(paths.map(async path => {
        if (byTag && !simpleTags) {
          try {
            const tagPage = await fetchXDirectoryPage("tags/" + encodeURIComponent(q) + "/users?limit=25&offset=" + tagOffset + "&sort=weight", request.signal);
            return { ...tagPage, byTag: true };
          } catch (error) {
            if (request.signal.aborted || error.retryAt || tagOffset || !/^HTTP (400|403|404|405|422|501)$/.test(error.message)) throw error;
            // Stick to the sidebar's tag search if extended pagination is unavailable.
            simpleTags = true;
          }
        }
        const page = await fetchXDirectoryPage(path, request.signal);
        if (paths.length > 1 && request === job) {
          for (const card of page.rows) remember(card, hits);
          render();
        }
        return page;
      }));
      if (request !== job) return;
      for (const result of pages) {
        if (result.status === "rejected") {
          noteRestriction(result.reason, gate);
          failure = pages.some(p => p.status === "fulfilled") ? "部分查询失败" : Date.now() < gate.until
            ? waitLabel(gate) + "，仅显示本地结果" : "联网失败（" + reason(result.reason) + "），仅显示本地结果";
          continue;
        }
        const page = result.value;
        const before = hits.size;
        for (const card of page.rows) remember(card, q ? hits : directory);
        if (page.byTag) {
          tagOffset += page.rows.length;
          tagTotal = page.total ?? tagTotal;
          tagMore = !page.done && hits.size > before && (tagTotal == null || tagOffset < tagTotal);
        }
        if (!q) {
          const next = page.rows.at(-1)?.username;
          done = page.done || !next || key(next) === key(after);
          after = next || after;
        }
      }
      busy = false;
      render();
    }
    function change(immediate) {
      cancelQuery();
      hits.clear();
      tagMore = false;
      tagOffset = 0;
      tagTotal = null;
      failure = "";
      shown = 35;
      list.scrollTop = 0;
      const q = search.value.trim().replace(/^[@#]/, "").trim();
      if (!q && state.xBrowseQueue) {
        state.xBrowseQueue = null;
        refreshGalleryQueue();
      }
      if (q || (!after && !done)) {
        if (immediate) return void load();
        busy = true;
        timer = setTimeout(load, 350);
      }
      render();
    }
    search.addEventListener("input", event => { if (!event.isComposing) change(false); });
    search.addEventListener("compositionend", () => change(false));
    search.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); change(true); search.blur(); }
    });
    reset.onclick = () => { search.value = ""; change(true); };
    find("close").onclick = () => { panel.dataset.open = "false"; };
    let selecting = 0, intentTimer = 0;
    function preparePerson(event) {
      const person = event.target.closest(".xd-person");
      const id = person?.dataset.person;
      if (!id || !cards.has(id) || id === current() || selecting || person.contains(event.relatedTarget)) return;
      if (event.type === "pointerover" && event.pointerType !== "mouse") return;
      clearTimeout(intentTimer);
      const start = () => {
        if (person.isConnected && panel.dataset.open === "true") state.xProfiles?.prepare(urlFor(id), 0, person);
      };
      if (event.type === "pointerdown") start();
      else intentTimer = setTimeout(start, 160);
    }
    list.addEventListener("pointerover", preparePerson);
    list.addEventListener("pointerdown", preparePerson);
    list.addEventListener("focusin", preparePerson);
    for (const type of ["pointerout", "focusout"]) list.addEventListener(type, event => {
      const person = event.target.closest(".xd-person");
      if (person && !person.contains(event.relatedTarget)) clearTimeout(intentTimer);
    });
    list.addEventListener("click", async event => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.tag) {
        search.value = "#" + button.dataset.tag;
        change(true);
        return;
      }
      if (button.classList.contains("xd-more")) {
        if (matches.length > shown) { shown += 35; render(); }
        else await load();
        return;
      }
      const id = button.dataset.person;
      if (!cards.has(id)) return;
      const queue = matches.map(urlFor);
      const index = matches.indexOf(id);
      const changed = id !== current() || state.pendingGalleryUrl;
      if (changed) {
        const selection = ++selecting;
        status.textContent = "正在切换到 @" + cards.get(id).username + "…";
        button.setAttribute("aria-busy", "true");
        const operation = switchGalleryTarget(urlFor(id), status.textContent);
        const generation = state.gallerySwitchGeneration;
        const ok = await operation;
        button.removeAttribute("aria-busy");
        if (selecting !== selection) return;
        selecting = 0;
        if (!state.active || generation !== state.gallerySwitchGeneration) return;
        if (!ok) {
          status.textContent = "无法加载 @" + cards.get(id).username + "，已保留当前内容，可重试";
          return;
        }
      }
      panel.dataset.open = "false";
      state.xBrowseQueue = queue.length > 1 ? queue : null;
      state.galleryQueueCursorUrl = "";
      if (state.xBrowseQueue) {
        state.galleryQueue = queue;
        state.galleryQueueIndex = index;
        state.xProfiles?.queueChanged();
      } else refreshGalleryQueue();
    });

    // One atomic checkpoint per successful page. Only an unfinished scan
    // needs usernames for deduplication. Keep the last complete snapshot
    // separately so an interrupted refresh cannot destroy it.
    const statsKey = "flowlens:x-directory:v1:";
    let scan, running, saveFailed = false;
    function readStats(done) {
      try {
        const data = JSON.parse(localStorage.getItem(statsKey + (done ? "result" : "progress")));
        if (!data || data.done !== done || !Number.isSafeInteger(data.count) || data.count <= 0 ||
          !Number.isFinite(data.savedAt) || !["photos","videos","total"].every(field =>
            Number.isSafeInteger(data[field]) && data[field] >= 0 && Number.isSafeInteger(data.missing?.[field]) &&
            data.missing[field] >= 0 && data.missing[field] <= data.count)) return null;
        if (!done) {
          if (!/^[A-Za-z0-9_]{1,64}$/.test(data.after) || !Array.isArray(data.names) ||
            data.names.some(n => typeof n !== "string" || !/^[a-z0-9_]{1,64}$/.test(n))) return null;
          data.names = new Set(data.names);
          if (data.names.size !== data.count || !data.names.has(key(data.after))) return null;
        }
        return data;
      } catch { return null; }
    }
    function saveStats() {
      scan.count = scan.names.size;
      scan.savedAt = Date.now();
      try {
        const snapshot = { ...scan, names: scan.done ? undefined : [...scan.names], after: scan.done ? "" : scan.after };
        localStorage.setItem(statsKey + (scan.done ? "result" : "progress"), JSON.stringify(snapshot));
        if (scan.done) localStorage.removeItem(statsKey + "progress");
        saveFailed = false;
      } catch { saveFailed = true; }
      if (scan.done) scan.names = null;
    }
    function showTotal(label) {
      const n = value => value.toLocaleString("zh-CN");
      if (!scan.count) {
        totals.hidden = false;
        totals.textContent = label + (result ? " · 上次合计 " + n(result.count) + " 位博主" : "");
        return;
      }
      const parts = [label + " " + n(scan.count) + " 位博主"];
      for (const [field, unit] of [["total","条媒体"],["photos","张图片"],["videos","个视频"]]) {
        if (scan.missing[field]) parts.push(unit.slice(1) + "缺 " + n(scan.missing[field]) + " 人数据");
        else parts.push(n(scan[field]) + " " + unit);
      }
      if (scan.savedAt && (scan.done || !running)) parts.push(new Date(scan.savedAt).toLocaleString("zh-CN", { hour12: false }));
      if (saveFailed) parts.push("本地保存失败，仅本页可用");
      totals.hidden = false;
      totals.textContent = parts.join(" · ");
      if (!running && !scan.done && scan.count) {
        const restart = element("button", "link", "从头统计");
        restart.onclick = () => {
          if (!window.confirm("放弃本次统计进度，从第一页重新统计？")) return;
          try { localStorage.removeItem(statsKey + "progress"); } catch {}
          scan = null;
          void runStats();
        };
        totals.append(restart);
      }
    }
    let result = readStats(true);
    const progress = readStats(false);
    scan = progress && (!result || progress.savedAt > result.savedAt) ? progress : result;
    if (scan) {
      showTotal(scan.done ? "公开列表合计" : "上次已统计");
      stats.textContent = scan.done ? "重新统计" : "继续统计";
    }
    // Cancel the actual timer too, including when the user exits during a cooldown.
    function delayStats(ms, signal) {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(id); reject(signal.reason); };
        const id = setTimeout(() => {
          signal.removeEventListener("abort", abort);
          resolve();
        }, ms);
        signal.addEventListener("abort", abort, { once: true });
      });
    }
    async function statsPage(signal, legacy) {
      const path = "users?limit=25" + (scan.after ? "&after=" + encodeURIComponent(scan.after) : "");
      let waited = false;
      for (let attempt = 0; ; attempt++) {
        const remaining = listGate.until - Date.now();
        if (remaining > 0) {
          if (waited || remaining > 300000) throw new Error(listGate.code);
          showTotal(waitLabel(listGate) + "，届时自动继续" + (scan.count ? " · 已统计" : ""));
          waited = true;
          await delayStats(remaining, signal);
          signal.throwIfAborted();
          if (Date.now() < listGate.until) throw new Error(listGate.code);
          legacy = false;
          showTotal("正在恢复统计");
        }
        try {
          return await fetchXDirectoryPage(path, signal, { stats: true, legacy });
        } catch (error) {
          signal.throwIfAborted();
          noteRestriction(error, listGate);
          if (Date.now() < listGate.until) {
            if (waited) throw error;
            continue;
          }
          if (attempt >= 2 || /^HTTP 4/.test(error.message)) throw error;
          showTotal("统计" + reason(error) + "，重试 " + (attempt + 1) + "/2" + (scan.count ? " · 已统计" : ""));
          await delayStats(2000 * (attempt + 1), signal);
        }
      }
    }
    async function runStats() {
      if (running) { running.abort(); return; }
      if (!scan || scan.done) scan = { names: new Set(), count: 0, after: "", photos: 0, videos: 0, total: 0,
        missing: { photos: 0, videos: 0, total: 0 } };
      const request = running = new AbortController();
      // Start each explicit resume with the current public API. Reuse a working
      // sidebar fallback across pages in this run, without probing a failed path.
      let legacy = false;
      stats.textContent = "暂停统计";
      showTotal("统计中");
      try {
        while (!scan.done) {
          const page = await statsPage(request.signal, legacy);
          legacy = page.legacy;
          request.signal.throwIfAborted();
          const before = scan.names.size;
          const cursor = page.rows.at(-1)?.username;
          if (!page.done && (!cursor || key(cursor) === key(scan.after))) throw new Error("分页停滞");
          if (!cursor && !before) throw new Error("空列表");
          for (const card of page.rows) {
            const id = key(card.username);
            // Reuse cards already read this session for offline searches.
            // Only the existing counts and cursor are persisted.
            remember(card, null, false);
            if (scan.names.has(id)) continue;
            scan.names.add(id);
            for (const [field, value] of Object.entries(xDirectoryCounts(card))) {
              if (value == null) scan.missing[field]++;
              else scan[field] += value;
            }
          }
          if (!page.done && scan.names.size === before) {
            throw new Error("分页停滞");
          }
          scan.done = page.done;
          scan.after = cursor || scan.after;
          saveStats();
          if (scan.done) result = scan;
          showTotal(scan.done ? "公开列表合计" : "统计中");
          if (!scan.done) await delayStats((busy || legacy) ? 4000 : 2000, request.signal);
        }
      } catch (error) {
        running = null;
        const label = request.signal.aborted ? "已暂停" : Date.now() < listGate.until
          ? "统计已暂停，" + waitLabel(listGate) : "统计读取中断（" + reason(error) + "）";
        showTotal(label + (scan.count ? " · 已统计" : ""));
      } finally {
        running = null;
        stats.textContent = scan.done ? "重新统计" : scan.count ? "继续统计" : "重试统计";
      }
    }
    stats.onclick = runStats;
    return {
      open(tag) {
        seed();
        if (tag) {
          search.value = "#" + tag;
          change(true);
          return;
        }
        render();
        if (!busy && (failure || (!search.value && !after && !done) || (search.value && !hits.size))) void load();
        list.scrollTop = 0;
      },
      sync() {
        if (selecting || panel.dataset.open !== "true" || (active === current() && lastCard === state.xCurrentCard)) return;
        active = current();
        lastCard = state.xCurrentCard;
        remember(lastCard);
        render();
      },
      stamp(id) { return cards.get(id)?.last_modify; },
      stop() { clearTimeout(intentTimer); cancelQuery(); running?.abort(); }
    };
  }

  function renderGalleryQueuePanel() {
    const panel = state.galleryQueuePanel;
    if (!panel || panel.dataset.open !== "true") return;
    if (state.xDirectory) return state.xDirectory.sync();
    const list = panel.querySelector(".xiv-queue-list");
    const count = panel.querySelector(".xiv-queue-count");
    if (!list || !count) return;
    const queue = state.galleryQueue;
    const activeUrl = activeGalleryQueueUrl();
    const activeIndex = galleryQueueIndexForUrl(queue, activeUrl) >= 0
      ? galleryQueueIndexForUrl(queue, activeUrl)
      : state.galleryQueueIndex;
    const renderKey = JSON.stringify([activeIndex, queue.map((url, index) => [url, galleryQueueDisplayTitle(url, index), state.galleryQueueCovers.get(url) || ""])]);
    if (panel.__flowLensRenderKey === renderKey) return;
    panel.__flowLensRenderKey = renderKey;
    const text = queue.length ? `${activeIndex >= 0 ? activeIndex + 1 : 0} / ${queue.length}` : "0 组";
    if (count.textContent !== text) count.textContent = text;
    list.replaceChildren();
    if (!queue.length) {
      const empty = document.createElement("div");
      empty.className = "xiv-queue-empty";
      empty.textContent = "暂未识别到后续组，稍后打开列表会自动重试。";
      list.appendChild(empty);
      return;
    }
    queue.forEach((url, index) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "xiv-queue-item";
      item.dataset.queueIndex = String(index);
      item.dataset.current = index === activeIndex ? "true" : "false";
      item.title = galleryQueueDisplayTitle(url, index);

      const cover = document.createElement("span");
      cover.className = "xiv-queue-cover";
      const coverUrl = state.galleryQueueCovers.get(normalizedPageUrl(url));
      if (coverUrl) {
        const image = document.createElement("img");
        image.loading = "lazy";
        image.decoding = "async";
        image.referrerPolicy = "no-referrer";
        image.alt = "";
        image.src = coverUrl;
        image.addEventListener("error", () => image.remove(), { once: true });
        cover.appendChild(image);
      }
      const number = document.createElement("span");
      number.className = "xiv-queue-number";
      number.textContent = String(index + 1);
      cover.appendChild(number);
      const copy = document.createElement("span");
      copy.className = "xiv-queue-copy";
      const title = document.createElement("span");
      title.className = "xiv-queue-title";
      title.textContent = galleryQueueDisplayTitle(url, index);
      const path = document.createElement("span");
      path.className = "xiv-queue-url";
      path.textContent = galleryQueueDisplayUrl(url);
      const arrow = document.createElement("span");
      arrow.className = "xiv-queue-arrow";
      arrow.textContent = index === activeIndex ? "•" : "›";
      copy.append(title, path);
      item.append(cover, copy, arrow);
      list.appendChild(item);
    });
  }

  function toggleGalleryQueuePanel(tag = "") {
    if (!state.galleryQueuePanel) return;
    const open = state.galleryQueuePanel.dataset.open === "true";
    if (open && !tag) {
      state.galleryQueuePanel.dataset.open = "false";
      return;
    }
    if (!isGenericX810114Page()) {
      refreshGalleryQueue();
      rebuildGalleryQueueFromVisiblePage();
    } else if (!state.x810114ActiveSidebarQueue?.length) refreshGalleryQueue();
    if (state.parkAuthors && state.galleryQueue.length < 2) void loadParkAuthors(state.parkAuthors);
    closePanels("queue");
    state.galleryQueuePanel.dataset.open = "true";
    if (isGenericX810114Page()) {
      state.xDirectory ||= createXDirectory(state.galleryQueuePanel);
      state.xDirectory.open(tag);
      return;
    }
    renderGalleryQueuePanel();
    requestAnimationFrame(() => {
      state.galleryQueuePanel?.querySelector('.xiv-queue-item[data-current="true"]')?.scrollIntoView?.({ block: "nearest" });
    });
  }

  async function jumpToGalleryQueueIndex(index) {
    const target = state.galleryQueue[Number(index)];
    if (!target) return;
    state.galleryQueuePanel.dataset.open = "false";
    if (!state.pendingGalleryUrl && samePageUrl(target, activeGalleryQueueUrl())) {
      updateStatus(`当前已是第 ${Number(index) + 1} 组`);
      return;
    }
    return switchGalleryTarget(target, `正在加载第 ${Number(index) + 1} 组`);
  }

  function fetchSameOriginDocumentViaFrame(targetUrl, timeoutMs = 18000, signal = null) {
    return new Promise((resolve, reject) => {
      let done = false;
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;";

      function finish(error, doc = null) {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
        try { frame.remove(); } catch {}
        if (error) reject(error);
        else resolve(doc);
      }

      const timeout = window.setTimeout(() => finish(new Error("frame timeout")), timeoutMs);
      const onAbort = () => finish(new DOMException("Collection changed", "AbortError"));
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener("abort", onAbort, { once: true });
      frame.addEventListener("load", () => {
        window.setTimeout(() => {
          try {
            const doc = frame.contentDocument;
            if (!doc?.documentElement || !doc.body) {
              finish(new Error("frame returned an empty document"));
              return;
            }
            finish(null, doc);
          } catch (error) {
            finish(error);
          }
        }, 280);
      }, { once: true });
      frame.addEventListener("error", () => finish(new Error("frame failed")), { once: true });
      frame.src = targetUrl;
      document.documentElement.appendChild(frame);
    });
  }

  function beginGalleryNavigation() {
    state.navigationController?.abort();
    state.navigationController = new AbortController();
    state.galleryNavigationError = "";
    const generation = ++state.navigationGeneration;
    return { signal: state.navigationController.signal, isCurrent: () => state.active && generation === state.navigationGeneration };
  }

  function galleryDocumentHasMedia(doc, base) {
    if (!doc?.documentElement) return false;
    doc.documentElement.dataset.xivBase = base;
    if (isXchinaPhotoUrl(base)) return collectXchinaPhotoUrls(doc, base, () => true) > 0;
    if (isPornpicsGalleryPage(base)) return collectPornpicsGalleryUrls(doc, base, () => true) > 0;
    return [...doc.querySelectorAll("img,video,source,a[href]")].some(node => {
      const url = node.tagName === "IMG" ? imageCandidateFromImg(node, base)
        : node.tagName === "VIDEO" ? mediaCandidateFromVideo(node, base)
        : absoluteUrl(node.getAttribute("src") || node.getAttribute("href"), base);
      return isGoodImage(url, node);
    }) || [...doc.querySelectorAll("[style]")].some(node => backgroundImageUrls(node.getAttribute("style"), base).some(url => isGoodImage(url, node)));
  }

  async function switchGalleryTarget(target, message = "正在加载组图") {
    if (!state.active) return false;
    const targetUrl = normalizedPageUrl(target);
    if (!targetUrl || !isQueueCandidateUrl(targetUrl)) return false;
    const request = ++state.gallerySwitchGeneration;
    state.pendingGalleryUrl = targetUrl;
    let loaded = false;
    if (state.settings?.autoFullscreen !== false && !document.fullscreenElement) {
      try { state.root?.requestFullscreen?.()?.catch?.(() => {}); } catch {}
    }
    // A different origin cannot be committed using pushState.
    if (new URL(targetUrl).origin !== location.origin) {
      state.navigationGeneration += 1;
      state.navigationController?.abort();
      try { sessionStorage.setItem(galleryQueueAutoOpenKey(), targetUrl); } catch {}
      location.href = targetUrl;
      return true;
    }
    updateStatus(message);
    const operation = loadGalleryQueueTargetInPlace(targetUrl);
    const navigation = state.navigationGeneration;
    try {
      loaded = await operation;
      if (!state.active || request !== state.gallerySwitchGeneration || navigation !== state.navigationGeneration) return false;
      if (loaded) {
        rememberX810114QueueVisit(targetUrl);
        try { sessionStorage.removeItem(galleryQueueAutoOpenKey()); } catch {}
      } else updateStatus(state.galleryNavigationError
        ? `组图读取失败：${state.galleryNavigationError}；已保留当前组，再点下一组可继续，组列表可重试`
        : "此组暂无可用媒体，已保留当前组；再点下一组可继续，组列表可重试");
      return loaded;
    } catch {
      if (state.active && request === state.gallerySwitchGeneration && navigation === state.navigationGeneration) updateStatus("组图加载失败，已保留当前组，可重试");
      return false;
    } finally {
      if (request === state.gallerySwitchGeneration) {
        state.pendingGalleryUrl = "";
        if (state.active && navigation === state.navigationGeneration) state.galleryQueueCursorUrl = loaded ? "" : targetUrl;
      }
    }
  }

  async function loadGalleryQueueTargetInPlace(target) {
    const targetUrl = normalizedPageUrl(target);
    if (!targetUrl || !isQueueCandidateUrl(targetUrl)) return false;
    try {
      const parsed = new URL(targetUrl, location.href);
      if (parsed.origin !== location.origin) return false;
    } catch {
      return false;
    }

    if (state.cosluna) return loadCoslunaAlbum(targetUrl);
    if (state.parkDirectory || state.parkAuthors) return loadParkCreatorInPlace(targetUrl);
    if (isSelfieGalleryQueueUrl(targetUrl)) {
      return loadSelfieGalleryQueueTargetInPlace(targetUrl);
    }

    const { signal, isCurrent } = beginGalleryNavigation();
    const previousQueueUrl = state.galleryQueueCurrentUrl;
    const genericTarget = GENERIC_X810114_RE.test(targetUrl);
    let targetDoc = null;
    let queueDoc = null;
    const profileRequest = genericTarget ? (state.xProfiles?.read || fetchX810114ProfileData)(targetUrl, signal).catch(error => {
      if (isCurrent()) state.galleryNavigationError = error?.message || String(error);
      return null;
    }) : null;
    if (!genericTarget) {
      let html = "";
      try {
        html = await fetchHtml(targetUrl, previousQueueUrl || location.href, signal);
        targetDoc = new DOMParser().parseFromString(html, "text/html");
      } catch {
        if (!isCurrent()) return false;
        if (!isKnownGalleryUrl(targetUrl)) return false;
        try {
          targetDoc = await fetchSameOriginDocumentViaFrame(targetUrl, 18000, signal);
        } catch {
          return false;
        }
      }
      if (!targetDoc?.documentElement) return false;
      targetDoc.documentElement.dataset.xivBase = targetUrl;
      queueDoc = targetDoc;
    }
    const profileData = profileRequest ? await profileRequest : null;
    if (!isCurrent()) return false;
    const hasProfileMedia = profileData?.timeline?.some(item => !isBlockedPromoItem(item) && MEDIA_EXT.test(x810114MediaUrl(item)));
    if (!hasProfileMedia && !galleryDocumentHasMedia(targetDoc || queueDoc, targetUrl)) return false;
    // Commit the URL before clearing the old cards so a pushState failure is harmless.
    try { history.pushState({ flowlensGalleryQueue: true }, "", targetUrl); } catch { return false; }
    updateStatus("正在加载下一组");
    saveViewerPosition();
    closeLightbox(false);
    stopGenericObserver();
    resetCollection();
    state.galleryQueueCurrentUrl = targetUrl;
    state.collectionBase = targetUrl;
    state.active = true;
    state.root.dataset.active = "true";
    state.root.dataset.theme = state.theme;
    document.documentElement.classList.add("xiv-active");
    state.suppressLightboxUntil = Date.now() + (genericTarget ? 120 : 600);
    state.fetchedPages.add(targetUrl);
    state.pageUrls.add(targetUrl);
    state.galleryQueueCurrentTitle = targetDoc ? pageTitleFromDocument(targetDoc, targetUrl)
      : String(profileData?.account_info?.nick || profileData?.username || x810114ProfileName(targetUrl));

    if (genericTarget) {
      if (hasProfileMedia) applyX810114ProfileData(profileData);
      else collectFromDocument(queueDoc, targetUrl);
    } else {
      collectFromDocument(targetDoc, targetUrl);
      if (isPhotoGalleryPage(targetUrl)) {
        discoverNearbyPages();
        fetchRemainingPages(galleryFetchLimit());
      }
    }

    if (!state.images.length) return false;
    if (queueDoc || targetDoc) {
      state.galleryDocument = queueDoc || targetDoc;
      state.galleryDocumentUrl = targetUrl;
    }
    if (!queueDoc && !targetDoc) {
      state.galleryDocument = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
      state.galleryDocumentUrl = targetUrl;
    }
    if (genericTarget && state.xProfiles && state.galleryQueue.length > 1) {
      state.galleryQueueIndex = galleryQueueIndexForUrl(state.galleryQueue, targetUrl);
      state.xProfiles.queueChanged();
    } else refreshGalleryQueue(state.galleryDocument, targetUrl);
    renderImages();
    applyMediaFilter();
    updateCounter();
    updateStatus(`已切换到${state.galleryQueueIndex >= 0 ? `第 ${state.galleryQueueIndex + 1} 组` : "新套图"}`);
    window.dispatchEvent(new CustomEvent("flowlens:page-url-changed", { detail: { url: state.galleryQueueCurrentUrl } }));
    if (state.stage) state.stage.scrollTo({ top: 0, behavior: "auto" });
    return state.images.length > 0;
  }

  // Loads a saved page without navigating the browser. This is deliberately
  // separate from gallery-queue navigation: saved pages may belong to another
  // origin, and pushState cannot change origins while the viewer is open.
  async function loadSavedPageInPlace(target) {
    const targetUrl = normalizedPageUrl(target);
    if (!targetUrl || !HTTP_PAGE_RE.test(targetUrl)) return false;

    const { signal, isCurrent } = beginGalleryNavigation();
    let html = "";
    let doc = null;
    try {
      updateStatus("正在读取收藏页面");
      html = await fetchHtml(targetUrl, state.galleryQueueCurrentUrl || location.href, signal);
      doc = new DOMParser().parseFromString(html, "text/html");
    } catch {
      if (!isCurrent()) return false;
      if (isXchinaPhotoUrl(targetUrl)) {
        try {
          doc = await fetchSameOriginDocumentViaFrame(targetUrl, 18000, signal);
        } catch {}
      }
      if (!isCurrent()) return false;
      if (!doc) {
      updateStatus("收藏页面读取失败，已保留当前图片流");
      return false;
      }
    }

    if (!isCurrent()) return false;
    if (!galleryDocumentHasMedia(doc, targetUrl)) {
      updateStatus("收藏页面无法解析，已保留当前图片流");
      return false;
    }

    const previousUrl = state.galleryQueueCurrentUrl || location.href;
    const previousDoc = state.galleryDocument || document;
    saveViewerPosition();
    closeLightbox(false);
    stopGenericObserver();
    resetCollection();
    state.galleryQueueCurrentUrl = targetUrl;
    state.active = true;
    state.root.dataset.active = "true";
    state.root.dataset.theme = state.theme;
    document.documentElement.classList.add("xiv-active");
    state.suppressLightboxUntil = Date.now() + 600;
    state.fetchedPages.add(targetUrl);
    state.pageUrls.add(targetUrl);
    state.galleryQueueCurrentTitle = pageTitleFromDocument(doc, targetUrl);
    doc.documentElement.dataset.xivBase = targetUrl;
    collectFromDocument(doc, targetUrl);
    refreshGalleryQueue(doc, targetUrl);

    if (!state.images.length) {
      resetCollection();
      state.galleryQueueCurrentUrl = previousUrl;
      collectFromDocument(previousDoc, previousUrl);
      refreshGalleryQueue(previousDoc, previousUrl);
      renderImages();
      applyMediaFilter();
      updateCounter();
      updateStatus("收藏页面没有可用媒体，已保留当前图片流");
      return false;
    }

    renderImages();
    applyMediaFilter();
    updateCounter();
    updateStatus(`已打开收藏页面，共 ${state.images.length} 项`);
    window.dispatchEvent(new CustomEvent("flowlens:page-url-changed", { detail: { url: state.galleryQueueCurrentUrl } }));
    state.stage?.scrollTo({ top: 0, behavior: "auto" });
    return true;
  }

  async function loadSelfieGalleryQueueTargetInPlace(targetUrl) {
    const { signal, isCurrent } = beginGalleryNavigation();
    const previousQueueUrl = state.galleryQueueCurrentUrl || location.href;
    let doc = null;
    try {
      doc = await fetchSelfieGalleryDocument(targetUrl, previousQueueUrl, signal);
    } catch {
      if (!isCurrent()) return false;
      updateStatus("下一组加载失败，已保留当前全屏");
      return false;
    }

    if (!isCurrent()) return false;
    if (!galleryDocumentHasMedia(doc, targetUrl)) return false;
    const previousDoc = state.galleryDocument || document;
    doc.documentElement.dataset.xivBase = targetUrl;
    updateStatus("正在切换下一组");
    saveViewerPosition();
    closeLightbox(false);
    stopGenericObserver();
    resetCollection();
    state.galleryQueueCurrentUrl = targetUrl;
    state.active = true;
    state.root.dataset.active = "true";
    state.root.dataset.theme = state.theme;
    document.documentElement.classList.add("xiv-active");
    state.suppressLightboxUntil = Date.now() + 600;
    state.fetchedPages.add(targetUrl);
    state.pageUrls.add(targetUrl);
    state.galleryQueueCurrentTitle = pageTitleFromDocument(doc, targetUrl);
    collectFromDocument(doc, targetUrl);
    refreshGalleryQueue(doc, targetUrl);

    if (!state.images.length) {
      // Do not navigate the browser as a fallback: that would force Android to
      // leave Fullscreen. Restore the current document instead.
      state.galleryQueueCurrentUrl = previousQueueUrl;
      resetCollection();
      collectFromDocument(previousDoc, previousQueueUrl);
      refreshGalleryQueue(previousDoc, previousQueueUrl);
      renderImages();
      applyMediaFilter();
      updateCounter();
      updateStatus("下一组没有可用图片，已保留当前全屏");
      return false;
    }

    renderImages();
    applyMediaFilter();
    updateCounter();
    updateStatus(`已切换到${state.galleryQueueIndex >= 0 ? `第 ${state.galleryQueueIndex + 1} 组` : "新套图"}`);
    window.dispatchEvent(new CustomEvent("flowlens:page-url-changed", { detail: { url: state.galleryQueueCurrentUrl } }));
    if (state.stage) state.stage.scrollTo({ top: 0, behavior: "auto" });
    return true;
  }

  function isSelfieGalleryDocument(doc) {
    const text = (doc?.body?.innerText || doc?.body?.textContent || "").replace(/\s+/g, " ");
    const images = doc?.querySelectorAll?.("#imgviewer img, .imgviewer img, img")?.length || 0;
    return images > 0 && /(?:上一组|下一组)/.test(text);
  }

  async function fetchSelfieGalleryDocument(targetUrl, referrer, signal = null) {
    // Some 自拍图库 routes return the home page to fetch/XHR. Prefer it when it
    // is a genuine detail document, then retry as a same-origin frame so the
    // request has browser-navigation semantics without changing the top page.
    try {
      const html = await fetchHtml(targetUrl, referrer, signal);
      const doc = new DOMParser().parseFromString(html, "text/html");
      if (isSelfieGalleryDocument(doc)) return doc;
    } catch {
      // Continue with the Tampermonkey request and frame fallbacks.
    }

    signal?.throwIfAborted();
    try {
      const response = await waitWithSignal(fetchTextViaBackground(targetUrl, referrer, signal), signal);
      if (response?.ok) {
        const doc = new DOMParser().parseFromString(response.text || "", "text/html");
        if (isSelfieGalleryDocument(doc)) return doc;
      }
    } catch {
      // The frame attempt below is the navigation-context fallback.
    }

    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const frame = document.createElement("iframe");
      const timeout = window.setTimeout(() => finish(new Error("selfie gallery frame timeout")), 18000);
      let settled = false;
      const onAbort = () => finish(new DOMException("Navigation cancelled", "AbortError"));
      signal?.addEventListener("abort", onAbort, { once: true });
      function finish(error, doc = null) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
        frame.remove();
        if (error) reject(error);
        else resolve(doc);
      }
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.style.cssText = "position:fixed!important;width:1px!important;height:1px!important;left:-9999px!important;top:-9999px!important;opacity:0!important;pointer-events:none!important;border:0!important;";
      frame.addEventListener("load", () => {
        try {
          const frameDoc = frame.contentDocument;
          if (!isSelfieGalleryDocument(frameDoc)) {
            finish(new Error("selfie gallery frame returned a non-detail page"));
            return;
          }
          const copy = new DOMParser().parseFromString(frameDoc.documentElement.outerHTML, "text/html");
          finish(null, copy);
        } catch (error) {
          finish(error);
        }
      }, { once: true });
      frame.addEventListener("error", () => finish(new Error("selfie gallery frame failed")), { once: true });
      frame.src = targetUrl;
      document.documentElement.appendChild(frame);
    });
  }

  async function navigateGalleryQueue(delta) {
    if (state.cosluna) {
      const cursor = state.pendingGalleryUrl || state.galleryQueueCursorUrl || activeGalleryQueueUrl();
      const index = galleryQueueIndexForUrl(state.galleryQueue, cursor);
      const page = delta > 0 ? state.cosluna.next : state.cosluna.previous;
      if (page && index >= 0 && !state.galleryQueue[index + delta]) {
        return extendCoslunaQueue(page, delta, cursor);
      }
    }
    if (state.parkAuthors) {
      const authors = state.parkAuthors;
      const cursor = state.pendingGalleryUrl || state.galleryQueueCursorUrl || activeGalleryQueueUrl();
      const index = galleryQueueIndexForUrl(state.galleryQueue, cursor);
      if (!authors.done && (state.galleryQueue.length < 2 || (delta > 0 && index === state.galleryQueue.length - 1))) {
        const generation = state.gallerySwitchGeneration;
        updateStatus("正在加载作者列表…");
        const added = await loadParkAuthors(authors);
        if (!state.active || authors !== state.parkAuthors || generation !== state.gallerySwitchGeneration) return;
        if (!added && !authors.done) {
          updateStatus("暂未加载到新作者，请再点一次切组重试");
          return;
        }
      }
    }
    if (state.parkDirectory && delta > 0) {
      const cursor = state.pendingGalleryUrl || state.galleryQueueCursorUrl || activeGalleryQueueUrl();
      const more = document.querySelector("#more:not([hidden])");
      if (more && galleryQueueIndexForUrl(state.galleryQueue, cursor) === state.galleryQueue.length - 1) {
        return advanceParkDirectory(more, cursor);
      }
    }
    if (state.galleryQueue.length < 2) { refreshGalleryQueue(); rebuildGalleryQueueFromVisiblePage(); }
    const target = x810114QueueTarget(delta) || galleryQueueTarget(delta);
    if (!target) {
      updateStatus("没有可切换的套图");
      return;
    }
    return switchGalleryTarget(target, delta > 0 ? "正在加载下一组" : "正在加载上一组");
  }

  function maybeAutoOpenFromGalleryQueue() {
    let target = "";
    try {
      target = sessionStorage.getItem(galleryQueueAutoOpenKey()) || "";
      if (target && samePageUrl(target, location.href)) sessionStorage.removeItem(galleryQueueAutoOpenKey());
    } catch {
      return;
    }
    if (!target || !samePageUrl(target, location.href)) return;
    window.setTimeout(() => {
      refreshGalleryQueue();
      openViewer();
    }, 650);
  }

  function unescapeEmbeddedUrl(value) {
    return String(value || "")
      .replaceAll("\\/", "/")
      .replace(/\\u002f/gi, "/")
      .replaceAll("&amp;", "&")
      .replaceAll("\\u0026", "&")
      .replaceAll("\\x26", "&");
  }

  function detailUrlFromText(text, base = location.href) {
    const normalized = unescapeEmbeddedUrl(text);
    const match = normalized.match(/(?:https?:\/\/[^"'<>\\\s)]+)?\/?photoShow\.html\?id=[^"'<>\\\s)]+|(?:https?:\/\/[^"'<>\\\s)]+)?\/photo\/id-[^"'<>\\\s)]+\.html/i);
    if (!match) return "";
    const url = absoluteUrl(match[0], base);
    return isDetailPhotoPage(url) ? url : "";
  }

  function photoShowUrlFromText(text, base = location.href) {
    const normalized = unescapeEmbeddedUrl(text);
    const match = normalized.match(/(?:https?:\/\/[^"'<>\\\s)]+)?\/?photoShow\.html\?id=[^"'<>\\\s)]+/i);
    if (!match) return "";
    const url = absoluteUrl(match[0], base);
    return isPhotoShowPage(url) ? url : "";
  }

  function detailUrlFromElement(el, base = location.href) {
    if (!el?.getAttribute) return "";
    const attrs = [
      "href",
      "src",
      "data-href",
      "data-url",
      "data-link",
      "data-target",
      "data-src",
      "data-original",
      "onclick"
    ];
    for (const attr of attrs) {
      const url = detailUrlFromText(el.getAttribute(attr), base);
      if (url) return url;
    }
    return "";
  }

  function imageCandidateFromImg(img, base) {
    const attrs = [
      "file",
      "zoomfile",
      "data-file",
      "data-zoomfile",
      "data-original",
      "data-src",
      "data-lazy-src",
      "data-url",
      "data-full",
      "data-large",
      "data-zoom",
      "currentSrc",
      "src"
    ];
    for (const attr of attrs) {
      const raw = attr === "currentSrc" ? img.currentSrc : img.getAttribute(attr);
      const url = absoluteUrl(raw, base);
      if (url) return url;
    }
    const srcset = img.getAttribute("srcset") || img.getAttribute("data-srcset");
    if (srcset) {
      const last = srcset.split(",").map((item) => item.trim().split(/\s+/)[0]).filter(Boolean).pop();
      return absoluteUrl(last, base);
    }
    return "";
  }

  function mediaCandidateFromVideo(video, base) {
    const attrs = ["currentSrc", "src", "data-src", "data-url"];
    for (const attr of attrs) {
      const raw = attr === "currentSrc" ? video.currentSrc : video.getAttribute(attr);
      const url = absoluteUrl(raw, base);
      if (url) return url;
    }
    const source = video.querySelector?.("source[src]") || video;
    const sourceUrl = absoluteUrl(source?.getAttribute?.("src"), base);
    if (sourceUrl) return sourceUrl;
    return absoluteUrl(video.getAttribute?.("poster"), base);
  }

  function isVideoUrl(url) {
    return VIDEO_EXT.test(url);
  }

  function isGifUrl(url) {
    return /\.gif(?:[?#]|$)/i.test(url) || /[?&]format=gif\b/i.test(url);
  }

  function isDiscuzAttachmentUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      return /forum\.php$/i.test(parsed.pathname) && parsed.searchParams.get("mod") === "attachment";
    } catch {
      return false;
    }
  }

  function isMediaUrl(url) {
    return MEDIA_EXT.test(url) || isDiscuzAttachmentUrl(url);
  }

  function isFavoriteImageUrl(url) {
    if (!url || isVideoUrl(url) || isDetailPhotoPage(url)) return false;
    if (!isMediaUrl(url) || !IMAGE_EXT.test(url)) return false;
    try {
      const parsed = new URL(url, location.href);
      if (/\.html?$/i.test(parsed.pathname)) return false;
      return true;
    } catch {
      return false;
    }
  }

  function isMobilePointerEvent(event = null) {
    if (event?.pointerType && event.pointerType !== "mouse") return true;
    try {
      return window.matchMedia?.("(pointer: coarse)")?.matches || Math.min(window.innerWidth, window.innerHeight) <= 820;
    } catch {
      return Math.min(window.innerWidth, window.innerHeight) <= 820;
    }
  }

  function isFavoriteMediaUrl(url) {
    return isVideoUrl(url) || isFavoriteImageUrl(url);
  }

  function isSiteAlbumImageUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      return /(^|\.)img\.xchina\.io$/i.test(parsed.hostname) && isFavoriteImageUrl(parsed.href);
    } catch {
      return false;
    }
  }

  function closestText(node) {
    let current = node;
    let text = "";
    for (let depth = 0; current && depth < 8; depth += 1) {
      text = `${text} ${current.textContent || ""}`;
      current = current.parentElement;
    }
    return text.slice(0, 800);
  }

  function closestHref(node, base = location.href) {
    const directLink = node.closest?.("a[href]");
    const directHref = directLink?.getAttribute?.("href");
    if (directHref && isDetailPhotoPage(absoluteUrl(directHref, base))) return directHref;
    const directDetail = detailUrlFromElement(directLink, base) || detailUrlFromElement(node, base);
    if (directDetail) return directDetail;

    let current = node;
    for (let depth = 0; current && depth < 8; depth += 1) {
      const embeddedDetail = detailUrlFromElement(current, base);
      if (embeddedDetail) return embeddedDetail;
      const links = current.matches?.("a[href]")
        ? [current]
        : Array.from(current.querySelectorAll?.("a[href]") || []);
      const detail = links.find((link) => detailUrlFromElement(link, base) || isDetailPhotoPage(absoluteUrl(link.getAttribute("href"), base)));
      if (detail) return detailUrlFromElement(detail, base) || detail.getAttribute("href");
      const href = links[0]?.getAttribute?.("href");
      if (href) return href;
      current = current.parentElement;
    }
    return "";
  }

  function displayedLargeEnough(node) {
    if (!node || node.ownerDocument !== document) return null;
    const rect = node.getBoundingClientRect();
    const width = Math.max(rect.width, node.clientWidth || 0);
    const height = Math.max(rect.height, node.clientHeight || 0);
    if (!width || !height) return null;
    return width >= 180 && height >= 180;
  }

  function hasGalleryContext(url, node) {
    const text = closestText(node);
    const href = closestHref(node);
    return GALLERY_TEXT_RE.test(text) || /\/photo(?:Show)?/i.test(href) || /\/photo(?:Show)?/i.test(url);
  }

  function isX810114Avatar(url, node) {
    if (!isGenericX810114Page()) return false;
    if (AVATAR_URL_RE.test(url)) return true;
    const marker = [
      node?.className,
      node?.parentElement?.className,
      node?.closest?.("[class*='avatar' i], [class*='user' i], [class*='profile' i]")?.className
    ].join(" ");
    if (/(avatar|profile|user)/i.test(marker)) return true;
    const rect = node?.getBoundingClientRect?.();
    const text = node ? closestText(node) : "";
    return !!(rect && rect.width <= 150 && rect.height <= 150 && /@\w{2,}/.test(text));
  }

  function isJavbusPage(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      return /(^|\.)javbus\.(com|org)$/i.test(parsed.hostname);
    } catch {
      return false;
    }
  }

  function isAdMediaUrl(url) {
    if (!url) return false;
    try {
      const parsed = new URL(url, location.href);
      // A hexadecimal album ID can contain "ad" by chance. Keep the host,
      // filename and query in the ad checks, excluding only this ID segment.
      const path = parsed.hostname === "img.xchina.io"
        ? parsed.pathname.replace(/^(\/(?:video-posters\/)?photos\d*\/)[a-f0-9]{8,}(?=\/)/i, "$1")
        : parsed.pathname;
      const haystack = parsed.hostname + path + parsed.search;
      if (AD_HOST_RE.test(parsed.hostname) || AD_PATH_RE.test(haystack)) return true;
      if (isJavbusPage() && /(?:kaiyun|kyty|odds?|worldcup|fifa|casino|bet|sport|sports|promo|cdn.*banner)/i.test(haystack)) return true;
      if (PROMO_LINK_RE.test(haystack)) return true;
    } catch {
      return AD_PATH_RE.test(url);
    }
    return false;
  }

  function hasExternalPromoLink(node) {
    const link = node?.closest?.("a[href]");
    if (!link) return false;
    const raw = link.getAttribute("href") || "";
    const text = `${raw} ${link.getAttribute("title") || ""} ${link.getAttribute("aria-label") || ""} ${link.textContent || ""}`;
    if (BLOCKED_PROMO_TEXT_RE.test(text) || PROMO_LINK_RE.test(text)) return true;
    try {
      const href = new URL(raw, location.href);
      if (href.origin !== location.origin && !isMediaUrl(href.href) && !isDetailPhotoPage(href.href) && !sameGalleryPage(href.href)) {
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  function hasAdContainer(node) {
    if (!node) return false;
    let current = node;
    for (let depth = 0; current && depth < 7; depth += 1) {
      const marker = [
        current.id,
        typeof current.className === "string" ? current.className : "",
        current.getAttribute?.("role"),
        current.getAttribute?.("aria-label"),
        current.getAttribute?.("href"),
        current.getAttribute?.("src"),
        current.getAttribute?.("data-src"),
        current.getAttribute?.("data-url"),
        current.getAttribute?.("alt"),
        current.getAttribute?.("title"),
        current.getAttribute?.("data-ad"),
        current.getAttribute?.("data-ad-slot"),
        current.getAttribute?.("data-google-query-id")
      ].join(" ");
      const text = `${marker} ${current.textContent || ""}`.slice(0, 1600);
      if (JAVBUS_AD_TEXT_RE.test(text) || BLOCKED_PROMO_TEXT_RE.test(text) || PROMO_LINK_RE.test(text)) return true;
      current = current.parentElement;
    }
    return hasExternalPromoLink(node);
  }

  function isHiddenOrBlocked(node) {
    if (!node || node.ownerDocument !== document) return false;
    let current = node;
    for (let depth = 0; current && depth < 7; depth += 1) {
      const style = getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return true;
      const rect = current.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return true;
      current = current.parentElement;
    }
    return false;
  }

  function isAdMedia(url, node = null) {
    return isAdMediaUrl(url) || hasAdContainer(node) || isHiddenOrBlocked(node);
  }

  function isPhotoGalleryPage(url = location.href) {
    return galleryPrefixFromUrl(url) !== "";
  }

  function isKnownGalleryUrl(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      return /(^|\.)xchina\.co$/i.test(parsed.hostname) && !!galleryPrefixFromUrl(parsed.href);
    } catch {
      return false;
    }
  }

  function isZttaotuUrl(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      return /(^|\.)zttaotu\.com$/i.test(parsed.hostname) && ZTTAOTU_PAGE_RE.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function isCloudDriveFilesPage(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      const localHost = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(parsed.hostname);
      return localHost && parsed.searchParams.get("page") === "files";
    } catch {
      return false;
    }
  }

  function isCloudDriveThumbUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      return /^thumb\.115\.com$/i.test(parsed.hostname) && /\/thumb\/.+_\d+$/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function isCloudDriveMediaUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(parsed.hostname)
        && /\/static\/http\/[^/]+\/false\//i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function isCloudDriveVideoPath(path) {
    return /\.(?:mp4|m4v|mov|webm|mkv|avi|wmv|flv|ts)(?:[?#]|$)/i.test(String(path || ""));
  }

  function cloudDriveCloudNameFromPath(path) {
    const root = String(path || "").replace(/^\/+/, "").split("/")[0] || "";
    if (/^115$/i.test(root)) return "115open";
    return root;
  }

  function cloudDriveVideoUrlFromPath(path, base = location.href) {
    if (!isCloudDriveVideoPath(path)) return "";
    try {
      const parsed = new URL(base, location.href);
      const cleanPath = String(path).replace(/^\/+/, "");
      const url = new URL(`/static/http/${parsed.host}/false/${encodeURIComponent(cleanPath)}`, parsed.origin);
      const cloudName = cloudDriveCloudNameFromPath(cleanPath);
      if (cloudName) url.searchParams.set("cloudname", cloudName);
      if (cloudName === "115open") url.searchParams.set("membership", "年费VIP");
      return url.href;
    } catch {
      return "";
    }
  }

  function isCloudDriveVideoFolder(base = location.href) {
    try {
      const parsed = new URL(base, location.href);
      const path = parsed.searchParams.get("path") || "";
      return /(?:^|\/)(?:视频|video)(?:\/|$)/i.test(path);
    } catch {
      return false;
    }
  }

  function isBuonduaPage(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      return /(^|\.)buondua\.com$/i.test(parsed.hostname);
    } catch {
      return false;
    }
  }

  function isBuonduaImageUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      return /(^|\.)i\d*\.buondua\.us$/i.test(parsed.hostname)
        && /\/20\d{2}\/\d+\/.+\.(?:avif|jpe?g|png|webp)(?:$|[?#])/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function isBuonduaArticleImageNode(node) {
    if (!node) return true;
    if (node.closest?.("script, iframe, ins, [class*='ads' i], [id*='ads' i], [class*='sponsor' i], [id*='sponsor' i]")) return false;
    return !!node.closest?.(".article-fulltext, .article.content, article, [class*='article' i]");
  }

  function isKnownXchinaPromoImage(url, node = null, base = "") {
    const contextBase = base || node?.ownerDocument?.documentElement?.dataset?.xivBase || state.collectionBase || location.href;
    if (!isXchinaPhotoUrl(contextBase)) return false;
    const text = node ? closestText(node) : "";
    if (text && BLOCKED_PROMO_TEXT_RE.test(text)) return true;
    try {
      const parsed = new URL(url, location.href);
      if (!/(^|\.)(?:img|upload)\.xchina\.io$/i.test(parsed.hostname)) return false;
      const directLink = node?.closest?.("a[href]");
      const linkedPage = directLink ? absoluteUrl(directLink.getAttribute("href"), contextBase) : "";
      if (linkedPage && isQueueCandidateUrl(linkedPage) && !samePageUrl(linkedPage, contextBase)) return true;
      const contextAlbum = siteAlbumIdFromUrl(contextBase);
      const imageAlbum = siteAlbumIdFromUrl(parsed.href);
      if (contextAlbum && imageAlbum && imageAlbum !== contextAlbum) return true;
      if (contextAlbum && /(^|\.)upload\.xchina\.io$/i.test(parsed.hostname) && !imageAlbum) return true;
      if (/^6914a1e352a47\.webp$/i.test(parsed.pathname.split("/").pop() || "")) return true;
      const imageNo = siteAlbumPageNumberFromUrl(parsed.href);
      if (/id-6a33a26d508f4/i.test(contextBase) && imageNo === 5) return true;
      const path = `${parsed.pathname} ${parsed.search}`;
      return /(?:7she|qishe|wife|promo|advert|ad-?banner)/i.test(path);
    } catch {
      return false;
    }
  }

  function isPornpicsGalleryPage(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      return /(^|\.)pornpics\.com$/i.test(parsed.hostname) && /\/galleries\/[^/]+-\d+\/?$/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function isPornpicsMainGalleryNode(node) {
    if (!node || !isPornpicsGalleryPage(node.ownerDocument?.documentElement?.dataset?.xivBase || location.href)) return false;
    const tileRoot = node.closest?.("#main #tiles, #tiles");
    if (!tileRoot) return false;
    if (node.closest?.("#rel-main, #main2, .gallery-info, .comments, header, footer, [class*='related' i], [class*='recommend' i], [class*='suggest' i]")) return false;
    return true;
  }

  function isGoodImage(url, node) {
    if (!url || BAD_IMAGE_RE.test(url)) return false;
    if (isBlockedZttaotuImage(url, node)) return false;
    if (isKnownXchinaPromoImage(url, node)) return false;
    if (isBuonduaPage(node?.ownerDocument?.documentElement?.dataset?.xivBase || location.href) && isBuonduaImageUrl(url) && isBuonduaArticleImageNode(node)) return true;
    if (isAdMedia(url, node)) return false;
    if (isCloudDriveFilesPage() && isCloudDriveThumbUrl(url)) return true;
    if (isPornpicsGalleryPage() && node && !isPornpicsMainGalleryNode(node)) return false;
    if (!isMediaUrl(url)) return false;
    if (isVideoUrl(url)) return true;
    if (isX810114Avatar(url, node)) return false;
    if (isGenericX810114Page() && /\/\/[^/]*twimg\.moonchan\.xyz\//i.test(url)) return true;
    const galleryContext = node ? hasGalleryContext(url, node) : /\/photo\//i.test(url);
    const displayOk = node ? displayedLargeEnough(node) : null;
    const bigNatural = !!(node && node.naturalWidth >= 480 && node.naturalHeight >= 480);
    const photoishName = /(?:\d{3,}|[_-]\d+)\.(?:avif|gif|jpe?g|png|webp)(?:[?#].*)?$/i.test(url);
    const photoishPath = /\/(upload|uploads|media|photos?|files?)\//i.test(url);
    const contextBase = node?.ownerDocument?.documentElement?.dataset?.xivBase || state.collectionBase || location.href;
    const genericPage = !isPhotoGalleryPage(contextBase);
    if (/\b(xchina|logo|icon|favicon|sprite|button|banner|advert|ads?)\b/i.test(new URL(url).pathname)) return false;
    if (genericPage) {
      if (node && node.naturalWidth && node.naturalHeight) {
        if (node.naturalWidth < 260 || node.naturalHeight < 260) return false;
      }
      return displayOk === true || bigNatural || photoishPath || photoishName;
    }
    if (STATIC_ASSET_RE.test(url) && !galleryContext) return false;
    if (displayOk === false && !galleryContext) return false;
    if (node && node.naturalWidth && node.naturalHeight) {
      if (node.naturalWidth < 220 || node.naturalHeight < 220) return false;
    }
    return galleryContext || photoishPath || photoishName || (displayOk === true && bigNatural);
  }

  function isBlockedZttaotuImage(url, node, base = "") {
    const contextBase = base || node?.ownerDocument?.documentElement?.dataset?.xivBase || state.collectionBase || location.href;
    if (!url || !isZttaotuUrl(contextBase)) return false;
    const text = node ? closestText(node) : "";
    if (BLOCKED_PROMO_TEXT_RE.test(text)) return true;
    try {
      const parsed = new URL(url, location.href);
      const page = pageNumberFromUrl(contextBase) || pageNumberFromUrl(location.href);
      const placeholderPath = /\/photo\/zwebp\//i.test(parsed.pathname)
        || /(?:qrcode|qr|warning|notice|blocked|placeholder|sensitive)/i.test(parsed.pathname);
      return page > 1 && placeholderPath;
    } catch {
      return false;
    }
  }

  function pornpicsKey(url) {
    if (!/pornpics\.com/i.test(url)) return "";
    try {
      const parsed = new URL(url, location.href);
      if (!/(^|\.)pornpics\.com$/i.test(parsed.hostname)) return "";
      const parts = parsed.pathname.split("/").filter(Boolean);
      const filename = parts.at(-1) || "";
      const galleryId = parts.at(-2) || "";
      if (!/^\d+$/.test(galleryId) || !/\.(?:jpe?g|png|webp|avif)$/i.test(filename)) return "";
      return `pornpics:${galleryId}:${filename.toLowerCase()}`;
    } catch {
      return "";
    }
  }

  function pornpicsQualityScore(url) {
    try {
      const parsed = new URL(url, location.href);
      if (!/(^|\.)pornpics\.com$/i.test(parsed.hostname)) return 0;
      const parts = parsed.pathname.split("/").filter(Boolean);
      const size = Number(parts[0] || 0);
      return Number.isFinite(size) ? size : 0;
    } catch {
      return 0;
    }
  }

  function mediaQualityScore(url) {
    return pornpicsQualityScore(url);
  }

  function keyForUrl(url) {
    return pornpicsKey(url) || url.replace(/#.*$/, "");
  }

  function rejectImage(url) {
    const key = keyForUrl(url);
    const index = state.imageIndexByKey.get(key);
    if (index === undefined || state.images[index] !== url) return;
    if (state.lightbox?.dataset.active === "true") {
      if (index === state.index) return;
      if (index < state.index) state.index -= 1;
    }
    state.imageIndexByKey.delete(key);
    state.renderedKeys.delete(key);
    state.images.splice(index, 1);
    for (let i = index; i < state.images.length; i++) {
      state.imageIndexByKey.set(keyForUrl(state.images[i]), i);
    }
    state.renderScanIndex = Math.min(state.renderScanIndex || 0, index);
    if (state.renderQueue.length) {
      // Pending cards refer to collection indices. Removing an earlier image
      // must shift those indices before the next animation frame consumes them.
      state.renderQueue = state.renderQueue.filter(item => item.key !== key);
      for (const item of state.renderQueue) if (item.index > index) item.index -= 1;
    }
    state.rejectedCount += 1;
    state.grid?.querySelector(`[data-url-key="${CSS.escape(key)}"]`)?.remove();
    syncTileIndexes();
    layoutMasonry();
    updateCounter();
  }

  function isLoadedPhotoLike(img) {
    if (isGenericX810114Page() || state.parkFeed) return true;
    const url = img.currentSrc || img.src || "";
    if (isGifUrl(url)) return true;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) return true;
    const ratio = w / h;
    if (w < 180 || h < 180) return false;
    if (ratio < 0.18 || ratio > 5.5) return false;
    if (Math.abs(ratio - 1) < 0.08 && Math.max(w, h) < 900) return false;
    return true;
  }

  function isPhotoShowPage(url) {
    if (!url) return false;
    try {
      const parsed = new URL(url, location.href);
      return parsed.origin === location.origin && /^\/photoShow\.html$/i.test(parsed.pathname) && parsed.searchParams.has("id");
    } catch {
      return false;
    }
  }

  function isDetailPhotoPage(url) {
    if (!url) return false;
    try {
      const parsed = new URL(url, location.href);
      return parsed.origin === location.origin && (/^\/photo\/id-[^/]+\.html$/i.test(parsed.pathname) || isPhotoShowPage(url));
    } catch {
      return false;
    }
  }

  function rememberDetailUrl(imageUrl, detailUrl) {
    if (!imageUrl || !isDetailPhotoPage(detailUrl)) return;
    const key = keyForUrl(imageUrl);
    const url = absoluteUrl(detailUrl);
    if (isPhotoShowPage(url)) state.photoShowByImage.set(key, url);
    const current = state.detailByImage.get(key);
    if (!current || isPhotoShowPage(url)) state.detailByImage.set(key, url);
  }

  function findPhotoShowUrl(doc, base) {
    const link = doc.querySelector('a[href*="photoShow.html?id="], iframe[src*="photoShow.html?id="]');
    const direct = absoluteUrl(link?.getAttribute("href") || link?.getAttribute("src"), base);
    if (isPhotoShowPage(direct)) return direct;

    const html = doc.documentElement?.innerHTML || "";
    return photoShowUrlFromText(html, base);
  }

  function rememberPosterUrl(imageUrl, posterUrl) {
    if (posterUrl && isMediaUrl(posterUrl) && !isVideoUrl(posterUrl)) {
      state.posterByImage.set(keyForUrl(normalizeMediaUrl(imageUrl)), fastVideoPosterUrl(posterUrl));
    }
  }

  function fastVideoPosterUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      if (/^(twimg(?:\.l)?\.moonchan\.xyz|pbs\.moonchan\.xyz)$/i.test(parsed.hostname)) {
        parsed.hostname = "pbs.twimg.com";
        parsed.port = "";
      }
      return parsed.href;
    } catch { return url; }
  }

  function collectVideoPosters(doc, base) {
    const posterFor = node => {
      for (const attr of ["poster", "data-poster", "data-thumbnail", "data-thumb", "data-cover", "data-preview"]) {
        const url = absoluteUrl(node.getAttribute?.(attr), base);
        if (url && isMediaUrl(url) && !isVideoUrl(url)) return url;
      }
      const scope = node.closest?.("a, figure, article, li") || node.parentElement;
      // A shared container with several videos cannot safely identify a cover.
      if (!scope || scope.querySelectorAll?.("video, a[href$='.mp4']").length > 1) return "";
      const img = scope.querySelector?.("img");
      return img ? imageCandidateFromImg(img, base) : "";
    };
    doc.querySelectorAll("video, a[href]").forEach(node => {
      if (state.root?.contains(node)) return;
      const url = node.tagName === "VIDEO" ? mediaCandidateFromVideo(node, base) : absoluteUrl(node.getAttribute("href"), base);
      if (isVideoUrl(url)) rememberPosterUrl(url, posterFor(node));
    });
    doc.querySelectorAll("iframe[srcdoc]").forEach(frame => {
      if (state.root?.contains(frame)) return;
      const html = frame.getAttribute("srcdoc") || "";
      const inner = new DOMParser().parseFromString(html, "text/html");
      inner.querySelectorAll("video[poster]").forEach(video => {
        const poster = absoluteUrl(video.getAttribute("poster"), base);
        const urls = [mediaCandidateFromVideo(video, base), ...(unescapeEmbeddedUrl(html).match(/https?:\/\/[^\s"'<>]+\.mp4(?:\?[^\s"'<>]*)?/g) || [])];
        urls.filter(isVideoUrl).forEach(url => rememberPosterUrl(url, poster));
      });
    });
  }

  function addImage(url, detailUrl = "", posterUrl = "") {
    url = normalizeMediaUrl(url);
    const profile = state.xProfiles && state.collectionBase?.startsWith("https://x.810114.xyz/");
    if (!url || (!profile && (isBlockedZttaotuImage(url, null, state.collectionBase) || isKnownXchinaPromoImage(url, null, state.collectionBase)))) {
      state.rejectedCount += 1;
      return false;
    }
    const key = keyForUrl(url);
    const index = state.imageIndexByKey.get(key);
    if (index !== undefined) {
      state.rejectedCount += 1;
      const currentUrl = state.images[index];
      if (currentUrl !== url && mediaQualityScore(url) > mediaQualityScore(currentUrl)) {
        state.images[index] = url;
        updateRenderedTileUrl(key, url);
      }
      rememberDetailUrl(url, detailUrl);
      rememberPosterUrl(url, posterUrl);
      return false;
    }
    state.imageIndexByKey.set(key, state.images.length);
    state.images.push(url);
    state.collectedCount += 1;
    rememberDetailUrl(url, detailUrl);
    rememberPosterUrl(url, posterUrl);
    return true;
  }

  function updateRenderedTileUrl(key, url) {
    const tile = state.grid?.querySelector(`[data-url-key="${CSS.escape(key)}"]`);
    if (!tile) return;
    tile.dataset.url = url;
    const media = tile.querySelector("img, video");
    if (!media) return;
    if (media.tagName === "IMG") {
      media.dataset.fallbackTried = "";
      setImageSourceWithFallback(media, url);
    } else if (media.tagName === "VIDEO") {
      media.src = url;
      media.load();
    }
  }

  function collectCloudDriveMediaUrls(doc, base) {
    const imageUrls = new Set();
    const videoUrls = new Set();
    doc.querySelectorAll('img.wf-img[src], img[src*="thumb.115.com/thumb/"]').forEach((img) => {
      const url = absoluteUrl(img.currentSrc || img.getAttribute("src"), base);
      if (!isCloudDriveThumbUrl(url)) return;
      imageUrls.add(url);
      rememberMediaRatio(url, img.naturalWidth || 0, img.naturalHeight || 0);
    });
    doc.querySelectorAll("video[src], video source[src]").forEach((node) => {
      const ownerVideo = node.closest?.("video") || node;
      const raw = node.currentSrc || node.getAttribute("src") || ownerVideo.currentSrc || ownerVideo.getAttribute?.("src");
      const url = normalizeMediaUrl(absoluteUrl(raw, base));
      if (isVideoUrl(url)) videoUrls.add(url);
    });
    doc.querySelectorAll(".wf-item[data-path], [data-path]").forEach((item) => {
      const path = item.getAttribute("data-path") || "";
      if (!isCloudDriveVideoPath(path)) return;
      const existingVideo = item.querySelector?.("video[src], video source[src]");
      const existingUrl = existingVideo
        ? normalizeMediaUrl(absoluteUrl(existingVideo.currentSrc || existingVideo.getAttribute("src"), base))
        : "";
      const url = isVideoUrl(existingUrl) ? existingUrl : cloudDriveVideoUrlFromPath(path, base);
      if (!url) return;
      videoUrls.add(url);
      const rect = item.getBoundingClientRect?.();
      rememberMediaRatio(url, Math.round(rect?.width || 0), Math.round(rect?.height || 0));
    });
    let added = 0;
    for (const url of imageUrls) {
      if (addImage(url)) added += 1;
    }
    let addedVideos = 0;
    for (const url of videoUrls) {
      if (addImage(url)) {
        added += 1;
        addedVideos += 1;
      }
    }
    if (addedVideos && isCloudDriveVideoFolder(base)) {
      setMediaFilter("video");
    } else if (addedVideos && state.mediaFilter === "image" && !imageUrls.size) {
      setMediaFilter("video");
    }
    return added;
  }

  function collectPornpicsGalleryUrls(doc, base, accept = addImage) {
    const urls = new Set();
    doc.querySelectorAll("#main #tiles a[href], #tiles a[href]").forEach((link) => {
      if (!isPornpicsMainGalleryNode(link)) return;
      const href = absoluteUrl(link.getAttribute("href"), base);
      if (href && isMediaUrl(href) && !isVideoUrl(href) && !BAD_IMAGE_RE.test(href)) urls.add(href);
      const img = link.querySelector("img");
      const thumb = img ? imageCandidateFromImg(img, base) : "";
      if (!href && thumb && isMediaUrl(thumb) && !BAD_IMAGE_RE.test(thumb)) urls.add(thumb);
    });
    doc.querySelectorAll("#main #tiles img, #tiles img").forEach((img) => {
      if (!isPornpicsMainGalleryNode(img)) return;
      const url = imageCandidateFromImg(img, base);
      if (url && isMediaUrl(url) && !BAD_IMAGE_RE.test(url)) urls.add(url);
    });
    let added = 0;
    for (const url of urls) {
      if (accept(url)) added += 1;
    }
    if (accept === addImage) state.expectedImages = state.images.length;
    return added;
  }

  function collectBuonduaArticleUrls(doc, base) {
    const urls = new Set();
    doc.querySelectorAll(".article-fulltext img, .article.content img, article img").forEach((img) => {
      const url = imageCandidateFromImg(img, base);
      if (url && isBuonduaImageUrl(url) && isBuonduaArticleImageNode(img)) urls.add(url);
    });
    doc.querySelectorAll(".article-fulltext source[src], .article-fulltext a[href], .article.content source[src], .article.content a[href]").forEach((node) => {
      const raw = node.getAttribute("src") || node.getAttribute("href") || "";
      const url = absoluteUrl(raw, base);
      if (url && isBuonduaImageUrl(url) && isBuonduaArticleImageNode(node)) urls.add(url);
    });
    let added = 0;
    for (const url of urls) {
      if (addImage(url)) added += 1;
    }
    return added;
  }

  // FLJ renders only the poster until hover. Match the actual selected media
  // by its cover URL, never by feed rank (ads and live sorting change it).
  function parkVideoPairs(items) {
    const pairs = new Map();
    for (const post of items || []) {
      const media = post?.media?.[post.position];
      if (!media?.image || !media.src || !isVideoUrl(media.src)) continue;
      const poster = absoluteUrl(media.image, location.href);
      const src = absoluteUrl(media.src, location.href);
      if (!/^https?:\/\//i.test(src) || !poster) continue;
      pairs.set(poster, pairs.has(poster) && pairs.get(poster) !== src ? "" : src);
    }
    return pairs;
  }

  // Cosluna lists link each album twice, alongside taxonomy and locale links.
  function readCoslunaList(doc, base) {
    const urls = new Set();
    for (const link of doc.querySelectorAll("main a[href]")) {
      const href = absoluteUrl(link.getAttribute("href"), base);
      if (!isQueueCandidateUrl(href)) continue;
      const parsed = new URL(href);
      const url = parsed.origin + parsed.pathname;
      const img = link.querySelector("img");
      const title = img?.alt || link.textContent.trim();
      if (title && !state.galleryQueueTitles.has(url)) state.galleryQueueTitles.set(url, title.slice(0, 120));
      const cover = img && absoluteUrl(img.getAttribute("src"), base);
      if (cover && /^https?:/i.test(cover)) state.galleryQueueCovers.set(url, cover);
      urls.add(url);
    }
    const path = new URL(base).pathname;
    const number = Number(path.match(/\/page\/(\d+)\/?$/)?.[1] || 1);
    const root = path.replace(/page\/\d+\/?$/, "");
    const pages = new Set([...doc.querySelectorAll("main nav a[href]")]
      .map(link => absoluteUrl(link.getAttribute("href"), base)));
    const page = n => {
      const url = new URL(root + (n > 1 ? "page/" + n + "/" : ""), base).href;
      return n >= 1 && pages.has(url) ? url : "";
    };
    return { urls: [...urls], previous: page(number - 1), next: page(number + 1) };
  }

  function initCoslunaQueue() {
    if (state.cosluna) return true;
    const current = location.origin + location.pathname;
    const detail = isQueueCandidateUrl(current);
    const list = readCoslunaList(document, location.href);
    if (!list.urls.length && !detail) return false;
    if (detail) {
      // Prefer the clicked directory order over unrelated album suggestions.
      try {
        const saved = JSON.parse(sessionStorage.getItem("flowlens-cosluna-list") || "null");
        if (saved?.target === current && Date.now() - saved.time < 300000 && Array.isArray(saved.urls)
          && saved.urls.includes(current) && saved.urls.every(isQueueCandidateUrl)) {
          list.urls = saved.urls;
          const locale = current.split("/albums/")[0] + "/";
          for (const key of ["previous", "next"]) {
            const url = saved[key] && new URL(saved[key]);
            if (url && url.href.startsWith(locale) && !url.search && !url.hash
              && /^(?:[a-z-]+\/[^/]+\/)?(?:page\/\d+\/)?$/.test(url.href.slice(locale.length))) list[key] = url.href;
          }
          for (const [url, title] of saved.titles || []) {
            if (list.urls.includes(url) && typeof title === "string") state.galleryQueueTitles.set(url, title);
          }
        }
      } catch {}
      if (!list.urls.includes(current)) list.urls.unshift(current);
      state.galleryQueueTitles.set(current, pageTitleFromDocument(document, current));
    } else {
      document.addEventListener("click", event => {
        const target = event.target.closest?.("main a[href]")?.href;
        if (!list.urls.includes(target)) return;
        const titles = list.urls.map(url => [url, state.galleryQueueTitles.get(url)]);
        try {
          sessionStorage.setItem("flowlens-cosluna-list", JSON.stringify({ ...list, titles, target, time: Date.now() }));
        } catch {}
      }, true);
    }
    state.cosluna = { start: detail ? current : list.urls[0], previous: list.previous, next: list.next };
    state.galleryQueue = list.urls.slice();
    state.galleryQueueIndex = list.urls.indexOf(state.cosluna.start);
    syncGalleryQueueButtons();
    return true;
  }

  async function coslunaDocument(url, signal) {
    if (new URL(url).origin !== location.origin) throw new Error("图集地址无效");
    if (url === location.origin + location.pathname) return document;
    const deadline = typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.any([signal, AbortSignal.timeout(18000)]) : signal;
    const response = await fetch(url, { signal: deadline, credentials: "same-origin", mode: "same-origin" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const doc = new DOMParser().parseFromString(await response.text(), "text/html");
    const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute("href");
    if (canonical && new URL(canonical, url).pathname !== new URL(url).pathname) throw new Error("图集地址不匹配");
    return doc;
  }

  async function extendCoslunaQueue(page, delta, cursor) {
    const { signal, isCurrent } = beginGalleryNavigation();
    const request = ++state.gallerySwitchGeneration;
    state.pendingGalleryUrl = "";
    updateStatus("正在加载更多图集…");
    try {
      const doc = await coslunaDocument(page, signal);
      if (!isCurrent() || request !== state.gallerySwitchGeneration) return;
      const list = readCoslunaList(doc, page);
      const seen = new Set(state.galleryQueue);
      const added = list.urls.filter(url => !seen.has(url));
      if (!added.length) throw new Error();
      if (delta > 0) {
        state.galleryQueue.push(...added);
        state.cosluna.next = list.next;
      } else {
        state.galleryQueue.unshift(...added);
        state.cosluna.previous = list.previous;
      }
      state.galleryQueueIndex = galleryQueueIndexForUrl(state.galleryQueue, activeGalleryQueueUrl());
      syncGalleryQueueButtons();
      return switchGalleryTarget(state.galleryQueue[state.galleryQueue.indexOf(cursor) + delta]);
    } catch {
      if (isCurrent()) updateStatus("图集列表暂时无法读取，已保留当前组");
    }
  }

  async function loadCoslunaAlbum(target) {
    const { signal, isCurrent } = beginGalleryNavigation();
    const doc = await coslunaDocument(target, signal);
    if (!isCurrent()) return false;
    const urls = new Set();
    for (const media of doc.querySelectorAll("article.prose-gallery :is(img, video, video source)")) {
      const url = absoluteUrl(media.getAttribute("data-src") || media.getAttribute("src"), target);
      if (/^https?:\/\//i.test(url) && MEDIA_EXT.test(url)) urls.add(url);
    }
    if (!urls.size) return false;
    if (state.images.length) saveViewerPosition();
    closeLightbox(false);
    stopGenericObserver();
    clearTimeout(state.restoreTimer);
    clearTimeout(state.positionSaveTimer);
    state.restorePosition = null;
    resetCollection();
    state.galleryQueueCurrentUrl = state.collectionBase = target;
    state.galleryQueueCurrentTitle = pageTitleFromDocument(doc, target);
    state.galleryQueueTitles.set(target, state.galleryQueueCurrentTitle);
    state.galleryQueueIndex = state.galleryQueue.indexOf(target);
    state.fetchedPages.add(target);
    state.pageUrls.add(target);
    for (const url of urls) addImage(url);
    state.stage.scrollTop = 0;
    renderImages();
    syncGalleryQueueButtons();
    updateStatus("已加载 " + state.images.length + " 项");
    window.dispatchEvent(new CustomEvent("flowlens:page-url-changed", { detail: { url: target } }));
    return true;
  }

  // A native directory click navigates to a new document. Pass the order to
  // that tab only, without saving a browsing history or any media URLs.
  function rememberParkDirectory(event) {
    const card = event.target.closest?.("#grid article.creator .cover, #grid article.creator .title")?.closest("article.creator");
    const code = card?.querySelector(".save-creator[data-id]")?.dataset.id?.toUpperCase();
    if (!code || state.active) return;
    refreshParkCreators();
    const index = state.galleryQueue.indexOf(location.origin + "/?code=" + code);
    if (index < 0) return;
    const rows = state.galleryQueue.map(url => [new URL(url).searchParams.get("code"), state.galleryQueueTitles.get(url)]);
    const resource = performance.getEntriesByType("resource").reverse()
      .find(entry => entry.name.startsWith(location.origin + "/api/creators?"));
    const query = resource ? new URL(resource.name).search : "";
    const offset = document.querySelectorAll("#grid article.creator").length;
    const more = document.querySelector("#more");
    const done = !more || more.hidden || !query;
    try {
      sessionStorage.setItem("flowlens-park-directory", JSON.stringify({ code, rows, query, offset, done, at: Date.now() }));
    } catch {}
  }

  function startParkAuthors() {
    state.parkAuthors?.controller.abort();
    state.parkAuthors = null;
    state.galleryQueue = [];
    state.galleryQueueIndex = -1;
    const code = new URL(location.href).searchParams.get("code")?.toUpperCase();
    if (!/^[A-F0-9]{8}$/.test(code || "")) {
      syncGalleryQueueButtons();
      return;
    }
    const url = location.origin + "/?code=" + code;
    const endpoint = new URL("/api/creators", location.origin);
    endpoint.search = new URLSearchParams({ tab: "places", sort: "hot", type: "", lang: "", area: "", city: "", q: "", code: "" });
    const authors = state.parkAuthors = {
      controller: new AbortController(), endpoint, offset: 0, done: false, loading: null, page: location.href
    };
    state.galleryQueueCurrentUrl = url;
    const title = document.querySelector("#grid article .meta button")?.textContent.trim();
    state.galleryQueueTitles.set(url, title || code);
    try {
      if (state.parkDirectoryContext?.code !== code) {
        const saved = JSON.parse(sessionStorage.getItem("flowlens-park-directory") || "null");
        sessionStorage.removeItem("flowlens-park-directory");
        state.parkDirectoryContext = saved?.code === code && Date.now() - saved.at < 60000 ? saved : null;
      }
      const saved = state.parkDirectoryContext;
      if (Array.isArray(saved?.rows) && saved.rows.length <= 10000 && saved.rows.some(row => row?.[0] === code)
        && (saved.rows.length > 1 || !saved.done)) {
        const query = new URLSearchParams(saved.query);
        for (const key of ["sort", "type", "lang", "area", "city", "q"]) {
          if (query.has(key)) endpoint.searchParams.set(key, query.get(key));
        }
        for (const row of saved.rows) {
          if (!Array.isArray(row)) continue;
          const [id, name] = row;
          if (!/^[A-F0-9]{8}$/.test(id) || typeof name !== "string") continue;
          const target = location.origin + "/?code=" + id;
          state.galleryQueue.push(target);
          state.galleryQueueTitles.set(target, name.slice(0, 100));
        }
        authors.offset = Number(saved.offset) || 0;
        authors.done = !!saved.done;
      }
    } catch {}
    if (!state.galleryQueue.includes(url)) state.galleryQueue.unshift(url);
    state.galleryQueueCurrentTitle = state.galleryQueueTitles.get(url);
    state.galleryQueueIndex = state.galleryQueue.indexOf(url);
    syncGalleryQueueButtons();
    if (!authors.offset) void loadParkAuthors(authors);
  }

  // Direct links lack a directory. Keep the current author, then use the
  // site's popular list. Its offset is independent of the photo feed.
  function loadParkAuthors(authors) {
    if (authors.done) return false;
    if (authors.loading) return authors.loading;
    authors.loading = fetchParkPage(authors, authors.controller.signal).then(data => {
      if (!state.active || state.parkAuthors !== authors || location.href !== authors.page
        || data?.error || !Array.isArray(data?.items)) return false;
      const previousSize = state.galleryQueue.length;
      const queue = new Set(authors.offset ? state.galleryQueue : []);
      for (const item of data.items) {
        if (!item?.image || item.review || item.flagged || !/^[a-f0-9]{8}$/i.test(item.code)) continue;
        const url = location.origin + "/?code=" + item.code.toUpperCase();
        queue.add(url);
        state.galleryQueueTitles.set(url, String(item.name || item.code).slice(0, 100));
        if (/^https?:\/\//i.test(item.image)) state.galleryQueueCovers.set(url, item.image);
      }
      const current = activeGalleryQueueUrl();
      const prepend = !authors.offset && !queue.has(current);
      authors.offset += data.items.length;
      authors.done = !data.items.length || authors.offset >= Number(data.total);
      state.galleryQueue = prepend ? [current, ...queue] : [...queue];
      state.galleryQueueIndex = galleryQueueIndexForUrl(state.galleryQueue, current);
      syncGalleryQueueButtons();
      return state.galleryQueue.length > previousSize;
    }).catch(() => false).finally(() => { authors.loading = null; });
    return authors.loading;
  }

  // Keep the host's current sort, filters and scroll position intact.
  function refreshParkCreators() {
    const creators = new Set();
    for (const card of document.querySelectorAll("#grid article.creator")) {
      const code = card.querySelector(".save-creator[data-id]")?.dataset.id;
      const image = card.querySelector(".cover:not([disabled]) img");
      if (!image || !/^[a-f0-9]{8}$/i.test(code || "")) continue;
      const url = location.origin + "/?code=" + code.toUpperCase();
      if (creators.has(url)) continue;
      creators.add(url);
      const name = card.querySelector(".title")?.textContent.trim() || image.alt || code;
      state.galleryQueueTitles.set(url, name.slice(0, 100));
      if (/^https?:/i.test(image.src)) state.galleryQueueCovers.set(url, image.src);
    }
    state.galleryQueue = [...creators];
    state.galleryQueueIndex = galleryQueueIndexForUrl(state.galleryQueue, activeGalleryQueueUrl());
    syncGalleryQueueButtons();
    if (!state.active || !state.parkWaitingForCreators) return;
    const first = state.galleryQueue[0];
    if (!first) {
      updateStatus(document.querySelector("#grid article, #grid .blank") ? "当前列表暂无可用作者" : "正在等待作者列表…");
      return;
    }
    state.parkWaitingForCreators = false;
    void switchGalleryTarget(first, "正在加载 " + state.galleryQueueTitles.get(first));
  }

  async function advanceParkDirectory(more, cursor) {
    // The native button owns the current search, sort and offset.
    if (state.parkLoadingMore) return;
    const generation = state.gallerySwitchGeneration;
    const loading = new AbortController();
    state.parkLoadingMore = loading;
    updateStatus("正在加载更多作者…");
    try {
      const completed = await new Promise(resolve => {
        const finish = ok => {
          clearTimeout(timer);
          observer.disconnect();
          resolve(ok);
        };
        const observer = new MutationObserver(() => { if (!more.disabled) finish(true); });
        const timer = setTimeout(() => finish(false), 12000);
        loading.signal.addEventListener("abort", () => finish(false), { once: true });
        observer.observe(more, { attributes: true, attributeFilter: ["disabled"] });
        if (!more.disabled) more.click();
      });
      if (!state.active || generation !== state.gallerySwitchGeneration) return;
      refreshParkCreators();
      if (generation !== state.gallerySwitchGeneration) return;
      const index = galleryQueueIndexForUrl(state.galleryQueue, cursor);
      const target = state.galleryQueue[index + 1];
      if (completed && target) return switchGalleryTarget(target, "正在加载下一位作者");
      updateStatus(completed && more.hidden ? "已到最后一位作者" : "未加载到新作者，请再点下一组重试");
    } finally {
      if (state.parkLoadingMore === loading) state.parkLoadingMore = null;
    }
  }

  async function loadParkCreatorInPlace(targetUrl) {
    const { signal, isCurrent } = beginGalleryNavigation();
    const code = new URL(targetUrl).searchParams.get("code");
    const endpoint = new URL("/api/feed", location.origin);
    endpoint.search = new URLSearchParams({ tab: "home", sort: "new", type: "", lang: "", area: "", city: "", q: "", code, offset: 0 });
    const feed = createParkFeed(endpoint);
    let page;
    try {
      page = parseParkPage(feed, await fetchParkPage(feed, signal));
    } catch (error) {
      if (isCurrent()) state.galleryNavigationError = error.name === "AbortError" ? "请求超时" : error.message;
      return false;
    }
    if (!isCurrent() || location.href !== feed.page || !page.posts.length || !state.galleryQueue.includes(targetUrl)) return false;

    saveViewerPosition();
    closeLightbox(false);
    // The host DOM still contains the original author's cards.
    if (state.parkAuthors) stopGenericObserver();
    clearTimeout(state.restoreTimer);
    clearTimeout(state.positionSaveTimer);
    state.restorePosition = null;
    resetCollection();
    state.galleryQueueCurrentUrl = state.collectionBase = targetUrl;
    state.galleryQueueCurrentTitle = state.galleryQueueTitles.get(targetUrl) || code;
    state.galleryQueueIndex = state.galleryQueue.indexOf(targetUrl);
    state.fetchedPages.add(targetUrl);
    state.pageUrls.add(targetUrl);
    state.parkFeed = feed;
    appendParkPage(feed, page);
    state.stage.scrollTop = 0;
    renderImages();
    syncGalleryQueueButtons();
    updateStatus("已加载 " + state.galleryQueueCurrentTitle);
    window.dispatchEvent(new CustomEvent("flowlens:page-url-changed", { detail: { url: targetUrl } }));
    return true;
  }

  function parkFeedEndpoint(doc) {
    const code = new URL(location.href).searchParams.get("code") || "";
    const sort = doc.querySelector("[data-sort].on")?.dataset.sort;
    const type = doc.querySelector("[data-type].on")?.dataset.type;
    // Prefer the site's actual query, including language, search and location.
    // A previous author may still be in the resource timing buffer after SPA navigation.
    const resources = performance.getEntriesByType("resource");
    for (let i = resources.length - 1; i >= 0; i--) {
      if (!resources[i].name.startsWith(location.origin + "/api/feed?")) continue;
      const url = new URL(resources[i].name);
      if ((url.searchParams.get("code") || "").toLowerCase() !== code.toLowerCase()) continue;
      if (sort && sort !== url.searchParams.get("sort")) continue;
      if (type != null && type !== (url.searchParams.get("type") || "")) continue;
      url.searchParams.set("offset", "0");
      return url;
    }
    const url = new URL("/api/feed", location.origin);
    url.search = new URLSearchParams({ tab: "home", sort: sort || (code ? "new" : "hot"), type: type || "",
      lang: "", area: "", city: "", q: doc.querySelector("form input[type=search]")?.value || "", code, offset: 0 });
    return url;
  }

  function parseParkPage(feed, data) {
    const items = data?.items;
    if (!Array.isArray(items) || data.error) throw new Error("无法读取图流列表");
    const code = feed.endpoint.searchParams.get("code")?.toLowerCase();
    if (code && items.some(item => String(item?.code || "").toLowerCase() !== code)) {
      throw new Error("作者不匹配");
    }
    const pairs = parkVideoPairs(items);
    const posts = items.map(post => {
      const media = post?.media?.[post.position];
      const poster = absoluteUrl(media?.image, location.href);
      if (!/^https?:\/\//i.test(poster) || !IMAGE_EXT.test(poster)) return null;
      const src = media.src ? absoluteUrl(media.src, location.href) : "";
      if (media.src && (!/^https?:\/\//i.test(src) || !isVideoUrl(src))) return null;
      return { poster, src, media };
    }).filter(Boolean);
    if (items.length && !posts.length) throw new Error("该页没有可识别的媒体");
    if (!feed.offset && feed.covers.size && posts.length && !posts.some(post => feed.covers.has(post.poster))) {
      throw new Error("列表已变化，请重新打开图流");
    }
    const pageKey = JSON.stringify(posts.map(post => post.src || post.poster));
    if (posts.length && feed.pageKeys.has(pageKey)) throw new Error("返回了重复的分页");
    return { items, posts, pairs, pageKey, total: Number(data.total) };
  }

  function appendParkPage(feed, { items, posts, pairs, pageKey, total }) {
    for (const { poster, src, media } of posts) {
      const url = src || poster;
      // The first page may already have DOM covers waiting for a video URL.
      rememberMediaRatio(url, media.width, media.height);
      if (src) {
        const paired = pairs.get(poster);
        feed.sources.set(poster, paired);
        if (feed.pending.has(poster)) {
          if (paired) promoteParkCover(feed, poster, paired);
          continue;
        }
      }
      if (state.imageIndexByKey.has(keyForUrl(url))) continue;
      if (!addImage(url, "", src ? poster : "")) continue;
      if (!src && poster.includes("?name=medium")) {
        state.highResByImage.set(keyForUrl(poster), poster.replace("?name=medium", "?name=large"));
      }
    }
    // The server cursor counts raw rows, including duplicates and filtered items.
    feed.pageKeys.add(pageKey);
    feed.offset += items.length;
    if (Number.isSafeInteger(total) && total > 0) state.expectedImages = total;
    feed.done = !items.length || (state.expectedImages > 0 && feed.offset >= state.expectedImages);
  }

  async function fetchParkPage(feed, signal) {
    const page = new URL(feed.endpoint.href);
    page.searchParams.set("offset", String(feed.offset));
    const request = new AbortController();
    const cancel = () => request.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 10000);
    try {
      const res = await fetch(page.href, { signal: request.signal, credentials: "same-origin" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }

  async function loadParkPage(feed, manual = false) {
    if (!feed || feed !== state.parkFeed || feed.done || state.fetching || !state.active
      || !state.stage || state.lightbox?.dataset.active === "true" || document.visibilityState === "hidden"
      || location.href !== feed.page || (!feed.offset && !feed.covers.size) || Date.now() < feed.retryAt) return;
    if (feed.failures >= 3 && !manual) return;
    const stage = state.stage;
    const remaining = stage.scrollHeight - stage.scrollTop - stage.clientHeight;
    const restoring = state.restorePosition?.index >= state.images.length;
    const catchingUp = feed.offset < feed.covers.size;
    // Load the next list before the image lookahead runs out. The cursor,
    // render queue and fetching guard still allow only one page at a time.
    if (!catchingUp && (state.renderQueue.length || (!restoring && remaining > tileMediaRange().pageAhead))) return;

    const signal = state.collectionController.signal;
    const current = () => !signal.aborted && state.active && feed === state.parkFeed && feed.page === location.href;
    state.fetching = true;
    if (!catchingUp) updateStatus("正在加载下一页…");
    try {
      const data = await fetchParkPage(feed, signal);
      if (!current()) return;
      appendParkPage(feed, parseParkPage(feed, data));
      feed.failures = feed.retryAt = 0;
      renderImages();
      updateStatus(feed.done ? "已加载全部 " + state.images.length + " 项" : "已加载 " + state.images.length + " 项");
    } catch (error) {
      if (!current()) return;
      feed.failures++;
      const delay = feed.failures === 1 ? 900 : 2400;
      feed.retryAt = Date.now() + delay;
      updateStatus(feed.failures < 3 ? "列表加载失败，正在重试…" : "列表加载失败，向下滚动重试");
      if (feed.failures < 3) {
        state.galleryContinueTimer = setTimeout(() => { if (current()) void loadParkPage(feed); }, delay + 20);
      }
    } finally {
      if (state.parkFeed === feed && !signal.aborted) {
        state.fetching = false;
        // Also fill a short viewport or a page hidden entirely by a filter.
        if (current() && !feed.done && !feed.failures) scheduleTileMediaReconcile(0);
      }
    }
  }

  function promoteParkCover(feed, poster, src) {
    const posterKey = keyForUrl(poster);
    const videoKey = keyForUrl(src);
    const index = state.imageIndexByKey.get(posterKey);
    if (index === undefined || state.images[index] !== poster || state.imageIndexByKey.has(videoKey)) return;
    const cover = feed.pending.get(poster);
    if (!cover?.isConnected || cover.querySelector("img")?.src !== poster) return;
    feed.pending.delete(poster);
    state.imageIndexByKey.delete(posterKey);
    state.imageIndexByKey.set(videoKey, index);
    state.images[index] = src;
    rememberPosterUrl(src, poster);
    if (state.renderedKeys.delete(posterKey)) state.renderedKeys.add(videoKey);
    const queued = state.renderQueue.find(item => item.key === posterKey);
    if (queued) Object.assign(queued, { key: videoKey, url: src });
    const tile = state.grid.querySelector('.xiv-tile[data-url-key="' + CSS.escape(posterKey) + '"]');
    if (tile) {
      tile.dataset.url = src;
      tile.dataset.urlKey = videoKey;
      applyMediaFilter([tile]);
      scheduleTileMediaReconcile();
      const mark = document.createElement("i");
      mark.className = "xiv-video-mark";
      mark.setAttribute("aria-hidden", "true");
      tile.appendChild(mark);
    }
    if (state.lightbox?.dataset.active === "true" && state.index === index) {
      clearTimeout(state.highResResolveTimer);
      setLightboxVideo(src);
    }
    updateCounter();
  }

  function createParkFeed(endpoint) {
    return {
      page: location.href, endpoint, offset: 0, done: false, failures: 0, retryAt: 0,
      pageKeys: new Set(), covers: new Set(), pending: new Map(), sources: new Map(), seen: new WeakMap()
    };
  }

  function collectParkFeed(doc) {
    const cards = doc.querySelectorAll("#grid article[data-index] > .cover");
    if (!cards.length) return;
    const feed = state.parkFeed ||= createParkFeed(parkFeedEndpoint(doc));
    if (feed.page !== location.href) return;
    for (const cover of cards) {
      const image = cover.querySelector("img");
      const poster = image?.src;
      if (!poster || !IMAGE_EXT.test(poster) || feed.seen.get(cover) === poster) continue;
      feed.seen.set(cover, poster);
      feed.covers.add(poster);
      const preview = cover.querySelector("video.preview")?.src?.split("#")[0];
      const src = isVideoUrl(preview) ? preview : cover.hasAttribute("data-watch") && feed.sources.get(poster);
      rememberMediaRatio(src || poster, image.naturalWidth, image.naturalHeight);
      if (src) {
        addImage(src, "", poster);
      } else if (addImage(poster)) {
        if (cover.hasAttribute("data-watch")) feed.pending.set(poster, cover);
        else if (cover.href === poster.replace("?name=medium", "?name=large")) state.highResByImage.set(poster, cover.href);
      }
    }
    renderImages();
    if (feed.offset < feed.covers.size) void loadParkPage(feed);
  }

  function collectFromDocument(doc, base, albumPage = null) {
    let added = 0;
    if (samePageUrl(base, activeGalleryQueueUrl())) {
      state.galleryDocument = doc;
      state.galleryDocumentUrl = base;
    }
    state.collectionBase = base;
    doc.documentElement.dataset.xivBase = base;
    if (location.hostname === "flj-park.com" && location.pathname === "/" && doc === document && doc.querySelector("#grid")) {
      collectParkFeed(doc);
      return;
    }
    if (location.hostname === "x.810114.xyz" && isX810114ProfilePage() && doc === document && doc.querySelector("main")) {
      seedX810114FromPage(doc);
      if (state.images.length) return;
    }
    // XChina's player collector already pairs each playlist entry with its cover.
    if (!isXchinaPhotoUrl(base)) collectVideoPosters(doc, base);
    refreshGalleryQueue(doc, base);
    rememberExpectedImageCount(doc);
    if (isCloudDriveFilesPage(base)) {
      added += collectCloudDriveMediaUrls(doc, base);
    }
    if (isBuonduaPage(base)) {
      added += collectBuonduaArticleUrls(doc, base);
    }
    if (isPornpicsGalleryPage(base)) {
      added += collectPornpicsGalleryUrls(doc, base);
      renderImages();
      applyMediaFilter();
      updateStatus(added ? `新增 ${added} 张` : "就绪");
      return;
    }
    if (isXchinaPhotoUrl(base)) {
      discoverPageLinksFromDocument(doc, base);
      added += collectXchinaPhotoUrls(doc, base, addImage, albumPage);
      renderImages();
      if (!albumPage) applyMediaFilter();
      updateStatus(added ? `新增 ${added} 张` : "就绪");
      return;
    }
    if (isPhotoGalleryPage(base)) discoverPageLinksFromDocument(doc, base);

    doc.querySelectorAll("img").forEach((img) => {
      if (state.root?.contains(img) || state.launch?.contains(img)) return;
      const url = imageCandidateFromImg(img, base);
      const detailUrl = absoluteUrl(closestHref(img, base), base);
      if (isGoodImage(url, img) && addImage(url, detailUrl)) {
        if (img.naturalWidth > 1 && img.naturalHeight > 1 && (img.currentSrc || img.src) === url) {
          rememberMediaRatio(url, img.naturalWidth, img.naturalHeight);
        }
        added += 1;
      }
    });

    doc.querySelectorAll("video").forEach((video) => {
      if (state.root?.contains(video)) return;
      const url = mediaCandidateFromVideo(video, base);
      const poster = state.posterByImage.get(keyForUrl(normalizeMediaUrl(url))) || absoluteUrl(video.getAttribute?.("poster"), base);
      if (isGoodImage(url, video) && addImage(url, "", poster)) added += 1;
    });

    doc.querySelectorAll("source[src]").forEach((source) => {
      if (state.root?.contains(source)) return;
      const url = absoluteUrl(source.getAttribute("src"), base);
      if (isGoodImage(url, source.closest("video") || source) && addImage(url)) added += 1;
    });

    if (isZttaotuUrl(base)) {
      doc.querySelectorAll("link[href]").forEach((link) => {
        const rel = link.getAttribute("rel") || "";
        if (!/(prefetch|preload)/i.test(rel)) return;
        const url = absoluteUrl(link.getAttribute("href"), base);
        if (isGoodImage(url, link) && addImage(url)) added += 1;
      });
    }

    doc.querySelectorAll("a[href]").forEach((a) => {
      if (state.root?.contains(a)) return;
      const href = absoluteUrl(a.getAttribute("href"), base);
      const img = a.querySelector("img");
      if (img && isDetailPhotoPage(href)) {
        const imgUrl = imageCandidateFromImg(img, base);
        if (isGoodImage(imgUrl, img) && addImage(imgUrl, href)) added += 1;
      }
      if (!isZttaotuUrl(base) && isGoodImage(href) && addImage(href)) added += 1;
      if (isPhotoGalleryPage(base) && sameGalleryPage(href, base)) state.pageUrls.add(href);
    });

    doc.querySelectorAll("[style]").forEach((el) => {
      if (state.root?.contains(el)) return;
      for (const url of backgroundImageUrls(el.getAttribute("style"), base)) {
        if (isGoodImage(url, el) && addImage(url)) added += 1;
      }
    });

    added += collectArticleImageUrls(doc, base);

    if (isKnownGalleryUrl(base)) {
      added += collectFallbackImageUrls(doc, base);
    }

    if (!added) {
      added += collectFallbackImageUrls(doc, base);
    }

    if (!isPhotoGalleryPage(base) || !added) {
      added += collectVisibleLargeImages(doc, base);
    }

    renderImages();
    applyMediaFilter();
    updateStatus(added ? `新增 ${added} 张` : "就绪");
  }

  function isGenericX810114Page() {
    return GENERIC_X810114_RE.test(location.href);
  }

  function isX810114ProfilePage() {
    try {
      const parsed = new URL(location.href);
      return parsed.hostname === "x.810114.xyz" && parsed.pathname !== "/" && parsed.pathname.length > 1;
    } catch {
      return false;
    }
  }

  function isSupportedPage() {
    return HTTP_PAGE_RE.test(location.href);
  }

  function invalidateCollectionRequests() {
    state.collectionGeneration += 1;
    clearTimeout(state.galleryContinueTimer);
    state.galleryContinueTimer = 0;
    state.collectionController.abort();
    state.collectionController = new AbortController();
    state.pendingPages.clear();
    state.failedPages.clear();
    state.fetching = false;
    state.lastGalleryFetchAt = 0;
  }

  function resetCollection() {
    invalidateCollectionRequests();
    cancelAlbumImageLoad();
    state.albumPreviews.clear();
    state.downloadController?.abort();
    state.downloadPanel?.remove();
    state.downloadPanel = null;
    state.downloadFailures = [];
    clearOldMediaPreloads(true);
    clearVideoPreloads();
    clearTimeout(state.masonryLayoutTimer);
    stopTileMediaObserver();
    state.imageLoadObserver?.disconnect();
    state.imageLoadObserver = null;
    state.images = [];
    state.parkFeed = null;
    state.detailByImage.clear();
    state.photoShowByImage.clear();
    state.highResByImage.clear();
    state.highResPending.clear();
    state.posterByImage.clear();
    state.mediaRatioByImage.clear();
    state.videoTimeByImage.clear();
    state.videoPreviewObserver?.disconnect();
    state.videoPreviewObserver = null;
    state.videoPreviewQueue = [];
    state.videoPreviewLoading = 0;
    cancelAnimationFrame(state.renderFrame);
    state.renderFrame = 0;
    state.renderQueue = [];
    state.renderScanIndex = 0;
    state.renderStartedAt = 0;
    state.imageIndexByKey.clear();
    state.renderedKeys.clear();
    state.masonryColumns = [];
    state.pageUrls.clear();
    state.fetchedPages.clear();
    state.expectedImages = 0;
    state.galleryFailureCount = 0;
    state.rejectedCount = 0;
    state.collectedCount = 0;
    state.x810114ApiMode = false;
    state.grid?.replaceChildren();
    updateCounter();
  }

  function findButtonByText(pattern) {
    return Array.from(document.querySelectorAll("button, [role='button'], a"))
      .find((node) => pattern.test((node.textContent || "").replace(/\s+/g, "")));
  }

  function x810114ProfileName(url = location.href) {
    try {
      const parsed = new URL(url);
      if (parsed.hostname !== "x.810114.xyz") return "";
      const name = parsed.pathname.split("/").filter(Boolean)[0] || "";
      return /^[A-Za-z0-9_]{2,64}$/.test(name) ? name : "";
    } catch {
      return "";
    }
  }

  function x810114MediaUrl(item) {
    const raw = typeof item?.url === "string" ? item.url.trim() : "";
    if (!/^https?:\/\//i.test(raw)) return "";
    if (isVideoUrl(raw)) return normalizeX810114VideoUrl(raw);
    if (["video", "animated_gif", "article:video"].includes(item.type)) {
      return /^https?:\/\//i.test(item.ouo_url) && isVideoUrl(item.ouo_url)
        ? normalizeX810114VideoUrl(item.ouo_url) : "";
    }
    return normalizeX810114ImageUrl(raw);
  }

  function normalizeX810114VideoUrl(url) {
    return normalizeX810114ImageUrl(url);
  }

  function normalizeMediaUrl(url) {
    if (isGenericX810114Page() && isVideoUrl(url)) return normalizeX810114VideoUrl(url);
    return url;
  }

  function siteAlbumOriginalImageUrl(url) {
    if (!url || isVideoUrl(url)) return url;
    try {
      const parsed = new URL(url, location.href);
      if (!/(^|\.)img\.xchina\.io$/i.test(parsed.hostname)) return url;
      if (!/^\/photos\d*\/.+\/[^/]+\.(?:avif|jpe?g|png|webp)$/i.test(parsed.pathname)) return url;
      const originalPath = parsed.pathname
        .replace(/([_-])\d+x\d+(?=\.[^/.]+$)/i, "")
        .replace(/\.(?:avif|jpe?g|png|webp)$/i, ".jpg");
      if (originalPath === parsed.pathname) return url;
      return `${parsed.origin}${originalPath}`;
    } catch {
      return url;
    }
  }

  function siteAlbumIdFromUrl(url) {
    try {
      const photo = xchinaPhotoInfo(url);
      if (photo) return photo.id;
      const parsed = new URL(url, location.href);
      const pathMatch = parsed.pathname.match(/\/(?:photo\/id-|photos\d*\/)([A-Za-z0-9_-]{8,})(?:\/|\.html|$)/i);
      if (pathMatch) return pathMatch[1].replace(/^id-/i, "");
      const queryId = parsed.searchParams.get("id") || "";
      const queryMatch = queryId.match(/([A-Za-z0-9_-]{8,})/);
      return queryMatch?.[1] || "";
    } catch {
      return "";
    }
  }

  function siteAlbumPageNumberFromUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      const imageMatch = parsed.pathname.match(/\/photos\d*\/[^/]+\/(\d+)(?:[_-]\d+x\d+)?\.(?:avif|jpe?g|png|webp)$/i);
      if (imageMatch) return Number(imageMatch[1]);
      return 0;
    } catch {
      return 0;
    }
  }

  function siteAlbumDerivedImageCandidates(url) {
    const albumId = siteAlbumIdFromUrl(url);
    const pageNumber = siteAlbumPageNumberFromUrl(url);
    if (!albumId || !pageNumber) return [];
    const filename = `${String(pageNumber).padStart(4, "0")}.jpg`;
    return [
      `https://img.xchina.io/photos2/${albumId}/${filename}`,
      `https://img.xchina.io/photos/${albumId}/${filename}`
    ];
  }

  function siteAlbumImageUrlFromRaw(raw, base = location.href, previews = null) {
    const value = unescapeEmbeddedUrl(raw).replace(/\\/g, "");
    if (!value) return "";
    const url = absoluteUrl(value, /^\/photos\d*\//i.test(value) ? "https://img.xchina.io" : base);
    if (!/^https?:\/\/img\.xchina\.io\/photos\d*\//i.test(url)) return "";
    const original = siteAlbumOriginalImageUrl(url);
    if (previews && original !== url) {
      if (/[_-]\d+x\d+\.[a-z]+(?:[?#]|$)/i.test(url) && !previews.has(original)) previews.set(original, url);
    }
    return original;
  }

  function siteAlbumDirectImageCandidates(doc, base, previews = null) {
    const albumId = siteAlbumIdFromUrl(base) || siteAlbumIdFromUrl(location.href);
    const candidates = [];
    // Only #pics belongs to this page. A caption or recommendation outside
    // it may reference a much later photo from the same album.
    const pics = doc.querySelector?.("#pics");
    const scope = pics || doc;
    function remember(url) {
      const direct = siteAlbumImageUrlFromRaw(url, base, previews);
      if (!direct || !isFavoriteImageUrl(direct)) return;
      if (albumId && siteAlbumIdFromUrl(direct) !== albumId) return;
      candidates.push(direct);
    }

    scope.querySelectorAll("img, source, a, meta, link, [style]").forEach((node) => {
      if (pics) {
        if (node.closest("[data-ad], [data-ad-slot], [id^='core-zone-'], aside, nav, #xiv-root")) return;
        const href = node.closest("a[href]")?.getAttribute("href");
        if (href) {
          const link = absoluteUrl(href, base);
          if (!link || ![new URL(base).origin, "https://img.xchina.io"].includes(new URL(link).origin)) return;
          if (isXchinaPhotoUrl(link) && siteAlbumIdFromUrl(link) !== albumId) return;
        }
      }
      for (const attr of ["src", "href", "content", "data-src", "data-original", "data-url", "data-full", "data-large"]) {
        const value = node.getAttribute(attr);
        if (value) remember(value);
      }
      if (node.currentSrc) remember(node.currentSrc);
      for (const attr of ["srcset", "data-srcset"]) {
        const value = node.getAttribute(attr);
        if (value) for (const part of value.split(",")) remember(part.trim().split(/\s+/)[0]);
      }
      if (node.hasAttribute("style")) backgroundImageUrls(node.getAttribute("style"), base).forEach(remember);
    });
    if (pics && !xchinaPhotoInfo(base)?.legacy) return [...new Set(candidates)];

    // Keep entity-encoded playlist JSON out of the raw photo scan: an MP4
    // and its following WebP poster can otherwise look like one image URL.
    const html = (pics || doc.documentElement)?.innerHTML || "";
    const photoHtml = html.replace(/\bdata-inline-videos\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
    const normalizedHtml = unescapeEmbeddedUrl(photoHtml)
      .replace(/\\\//g, "/")
      .replace(/\\/g, "");

    const directRe = /(?:https?:)?\/\/img\.xchina\.io\/photos\d*\/[A-Za-z0-9_-]+\/[^"'()<>\\\s]+\.(?:avif|jpe?g|png|webp)(?:\?[^"'()<>\\\s]*)?/gi;
    const pathRe = /\/photos\d*\/[A-Za-z0-9_-]+\/[^"'()<>\\\s]+\.(?:avif|jpe?g|png|webp)(?:\?[^"'()<>\\\s]*)?/gi;
    for (const re of [directRe, pathRe]) {
      let match;
      while ((match = re.exec(normalizedHtml))) {
        // /video-posters/photos/<id>/00001.webp is not /photos/<id>/00001.jpg.
        if (re === pathRe && match.index && /[\w./-]/.test(normalizedHtml[match.index - 1])) continue;
        remember(match[0]);
      }
    }

    const noMatch = normalizedHtml.match(/\bNo\.\s*(\d{1,6})\b/i) || normalizedHtml.match(/(?:第|序号|编号)\s*(\d{1,6})\s*(?:张|图|P)?/i);
    const imageNo = Number(noMatch?.[1] || 0);
    if (albumId && imageNo > 0 && (!isXchinaPhotoUrl(base) || xchinaPhotoInfo(base).legacy)) {
      candidates.push(`https://img.xchina.io/photos2/${albumId}/${String(imageNo).padStart(4, "0")}.jpg`);
      candidates.push(`https://img.xchina.io/photos/${albumId}/${String(imageNo).padStart(4, "0")}.jpg`);
    }

    return [...new Set(candidates)];
  }

  function xchinaMainContainers(doc) {
    const pics = doc.querySelector?.("#pics");
    if (pics) return [pics];
    const selectors = [
      "#photo_body",
      "#photoBox",
      ".photoShow",
      ".photo-show",
      ".photo-content",
      ".photo-content-box",
      ".content_left",
      ".main-content",
      "article",
      "main",
      ".detail"
    ].join(",");
    const nodes = Array.from(doc.querySelectorAll?.(selectors) || [])
      .filter((node) => !node.closest?.("header, footer, nav, aside, [class*='related' i], [class*='recommend' i], [class*='popular' i], [class*='sidebar' i], [class*='list' i]"));
    return nodes.length ? nodes : [doc.body || doc.documentElement];
  }

  // The switcher precedes #pics. Its ordered list and the visible player
  // share a clip, even when the viewer opens midway through the playlist.
  function collectXchinaVideos(doc, base, album, accept) {
    const players = doc.querySelectorAll("[data-inline-videos], video");
    if (!players.length) return 0;
    let added = 0;
    const seen = new Set();
    // Pagination may return the same path with a different query signature.
    if (accept === addImage) {
      for (const item of state.images) {
        if (isVideoUrl(item)) seen.add(new URL(item, base).pathname);
      }
    }

    function remember(raw, poster) {
      if (typeof raw !== "string" || !raw) return false;
      const url = absoluteUrl(raw, /^\/photos\d*\//i.test(raw) ? "https://img.xchina.io" : base);
      if (!/^https?:\/\/img\.xchina\.io\/photos\d*\/[^/]+\/[^/?#]+(?:[?#]|$)/i.test(url)) return false;
      const path = new URL(url).pathname;
      if (!isVideoUrl(path) || siteAlbumIdFromUrl(url) !== album || isAdMediaUrl(url)) return false;
      if (seen.has(path)) return true;
      seen.add(path);
      const cover = typeof poster === "string" ? absoluteUrl(poster, base) : "";
      const validCover = /^https?:\/\/img\.xchina\.io\//i.test(cover) && siteAlbumIdFromUrl(cover) === album;
      if (accept(url, "", validCover ? cover : "")) added += 1;
      return true;
    }

    for (const node of players) {
      if (node.closest("#xiv-root, aside, footer, nav, #comments, [data-ad], [data-ad-slot], [id^='core-zone-'], a[href]")) continue;
      const list = node.getAttribute("data-inline-videos");
      if (list) {
        let entries;
        try { entries = JSON.parse(list); } catch { entries = null; }
        if (Array.isArray(entries)) {
          for (const entry of entries) remember(entry?.src, entry?.poster);
        }
      }
      if (node.tagName !== "VIDEO") continue;
      const poster = node.getAttribute("poster") || node.getAttribute("data-poster");
      if (remember(node.currentSrc, poster)) continue;
      for (const source of [node, ...node.querySelectorAll("source")]) {
        if (["src", "data-src", "data-url"].some(attr => remember(source.getAttribute(attr), poster))) break;
      }
    }
    return added;
  }

  function collectXchinaPhotoUrls(doc, base, accept = addImage, albumPage = null) {
    const album = siteAlbumIdFromUrl(base);
    if (!album) return 0;
    const urls = new Set();
    const previews = albumPage?.previews || new Map();

    function remember(raw, node = null) {
      const url = siteAlbumImageUrlFromRaw(raw, base, previews);
      if (!url || !isMediaUrl(url) || isVideoUrl(url)) return;
      const imageAlbum = siteAlbumIdFromUrl(url);
      if (imageAlbum !== album) return;
      const directLink = node?.closest?.("a[href]");
      const linkedPage = directLink ? absoluteUrl(directLink.getAttribute("href"), base) : "";
      if (linkedPage && isQueueCandidateUrl(linkedPage) && !samePageUrl(linkedPage, base)) return;
      if (BAD_IMAGE_RE.test(url) || isAdMedia(url, node) || isKnownXchinaPromoImage(url, node, base)) return;
      urls.add(url);
    }

    const candidates = albumPage?.urls || siteAlbumDirectImageCandidates(doc, base, previews);
    for (const url of candidates) remember(url);
    // Keep legacy unstructured pages on their original fallback path.
    for (const container of doc.querySelector?.("#pics") ? [] : xchinaMainContainers(doc)) {
      container.querySelectorAll?.("img, source, a, meta, link").forEach((node) => {
        ["src", "currentSrc", "href", "content", "poster", "data-src", "data-original", "data-url", "data-full", "data-large", "srcset", "data-srcset"].forEach((attr) => {
          const value = attr === "currentSrc" ? node.currentSrc : node.getAttribute?.(attr);
          if (!value) return;
          if (attr === "srcset" || attr === "data-srcset") {
            value.split(",").map((item) => item.trim().split(/\s+/)[0]).filter(Boolean).forEach((part) => remember(part, node));
          } else {
            remember(value, node);
          }
        });
      });
      container.querySelectorAll?.("[style]").forEach((node) => {
        backgroundImageUrls(node.getAttribute("style"), base).forEach((url) => remember(url, node));
      });
    }

    let added = collectXchinaVideos(doc, base, album, accept);
    for (const url of urls) {
      // A navigation probe must not mutate the active gallery.
      if (accept === addImage && previews.has(url)) state.albumPreviews.set(url, previews.get(url));
      if (accept(url)) added += 1;
    }
    return added;
  }

  function normalizeX810114ImageUrl(url) {
    // Match the host used by the site's no-referrer player, preserving signed paths.
    return (url || "").replace(/^https?:\/\/(?:(?:twimg(?:\.l)?|pbs)\.moonchan\.xyz|(?:pbs|video(?:-cf)?)\.twimg\.com)(?::\d+)?\//i, "https://video-cf.twimg.com/");
  }

  function x810114ImageValues(item) {
    const keys = new Set([
      "poster",
      "thumbnail",
      "thumb",
      "preview",
      "preview_image_url",
      "media_url",
      "media_url_https",
      "image",
      "image_url",
      "cover",
      "cover_url"
    ]);
    const values = [];
    const seen = new Set();

    function visit(value, key = "") {
      if (!value || values.length >= 40) return;
      if (typeof value === "string") {
        if (keys.has(key) || IMAGE_EXT.test(value)) values.push(value);
        return;
      }
      if (typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) {
        value.forEach((entry) => visit(entry, key));
        return;
      }
      Object.entries(value).forEach(([entryKey, entryValue]) => visit(entryValue, entryKey));
    }

    visit(item);
    return values;
  }

  function x810114PosterUrl(item) {
    if (typeof item?.cover === "string" && IMAGE_EXT.test(item.cover)) return normalizeX810114ImageUrl(item.cover);
    const raw = x810114ImageValues(item)
      .map((url) => fastVideoPosterUrl(url))
      .find((url) => url && isMediaUrl(url) && !isVideoUrl(url));
    return normalizeX810114ImageUrl(raw);
  }

  function isBlockedPromoItem(item) {
    const text = [
      item?.text,
      item?.full_text,
      item?.content,
      item?.title,
      item?.description,
      item?.url,
      item?.poster,
      item?.thumbnail
    ].filter(Boolean).join(" ");
    return BLOCKED_PROMO_TEXT_RE.test(text);
  }

  function alternateVideoUrl(url) {
    if (url.includes("https://twimg.moonchan.xyz")) return url.replace("https://twimg.moonchan.xyz", "https://video.twimg.com");
    if (url.includes("https://video.twimg.com")) return url.replace("https://video.twimg.com", "https://video-cf.twimg.com");
    if (url.includes("https://video-cf.twimg.com")) return url.replace("https://video-cf.twimg.com", "https://video.twimg.com");
    return "";
  }

  function videoSourceCandidates(url) {
    try {
      const parsed = new URL(url, location.href);
      if (!/^(twimg(?:\.l)?\.moonchan\.xyz|pbs\.moonchan\.xyz|video(?:-cf)?\.twimg\.com)$/i.test(parsed.hostname)) return [url];
      const hosts = parsed.hostname === "video-cf.twimg.com"
        ? ["video-cf.twimg.com", "video.twimg.com", "twimg.moonchan.xyz"]
        : ["video.twimg.com", "video-cf.twimg.com", "twimg.moonchan.xyz"];
      // Use only the two matching media hosts for profile clips.
      if (location.hostname === "x.810114.xyz") hosts.pop();
      if (hosts.includes(state.preferredVideoHost)) hosts.sort((a, b) => Number(b === state.preferredVideoHost) - Number(a === state.preferredVideoHost));
      return hosts.map(host => { const source = new URL(parsed.href); source.hostname = host; source.port = ""; return source.href; });
    } catch { return [url]; }
  }

  function alternateImageUrl(url) {
    if (/^https:\/\/video-cf\.twimg\.com\//i.test(url)) return url.replace("video-cf.twimg.com", "pbs.twimg.com");
    if (/^https:\/\/pbs\.twimg\.com\//i.test(url) && isGenericX810114Page()) return normalizeX810114ImageUrl(url);
    if (/^https:\/\/twimg\.moonchan\.xyz\//i.test(url)) {
      return url.replace(/^https:\/\/twimg\.moonchan\.xyz\//i, "https://pbs.twimg.com/");
    }
    if (/^https:\/\/pbs\.twimg\.com\//i.test(url)) {
      return url.replace(/^https:\/\/pbs\.twimg\.com\//i, "https://twimg.moonchan.xyz/");
    }
    return "";
  }

  function setImageSourceWithFallback(img, url, fallbackUrl = "") {
    img.dataset.sourceUrl = url || "";
    img.referrerPolicy = shouldKeepReferrer(url) ? "no-referrer-when-downgrade" : "no-referrer";
    img.dataset.fallbackTried = "";
    img.dataset.awaitingFallback = "";
    img.onload = () => {
      img.dataset.awaitingFallback = "";
    };
    img.onerror = () => {
      if (img.dataset.fallbackTried === "true") {
        img.dataset.awaitingFallback = "";
        return;
      }
      const fallback = fallbackUrl || alternateImageUrl(url);
      if (!fallback) {
        loadImageViaBlob(img, img.currentSrc || img.src || url);
        img.dataset.awaitingFallback = "";
        return;
      }
      img.dataset.fallbackTried = "true";
      img.dataset.awaitingFallback = "true";
      img.src = fallback;
    };
    img.src = url;
  }

  function loadImageViaBlob(img, url) {
    if (!img?.isConnected || !url || img.dataset.blobFallbackTried === "true") return;
    if (typeof GM_xmlhttpRequest !== "function") return;
    img.dataset.blobFallbackTried = "true";
    GM_xmlhttpRequest({
      method: "GET",
      url,
      responseType: "blob",
      headers: {
        "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
      },
      timeout: 30000,
      anonymous: false,
      onload: (response) => {
        if (!img.isConnected || img.dataset.sourceUrl !== url || response.status < 200 || response.status >= 300 || !response.response) return;
        const objectUrl = URL.createObjectURL(response.response);
        const previousObjectUrl = img.dataset.objectUrl || "";
        img.dataset.objectUrl = objectUrl;
        img.dataset.sourceUrl = url;
        img.dataset.awaitingFallback = "";
        img.src = objectUrl;
        if (previousObjectUrl) setTimeout(() => URL.revokeObjectURL(previousObjectUrl), 30000);
      },
      onerror: () => {},
      ontimeout: () => {}
    });
  }

  function shouldKeepReferrer(url) {
    try {
      const parsed = new URL(url, location.href);
      return /(^|\.)xchina\.co$/i.test(parsed.hostname)
        || /(^|\.)xchina\.co$/i.test(location.hostname)
        || /(^|\.)155picpic\.com$/i.test(parsed.hostname)
        || /(^|\.)155zy\.com$/i.test(location.hostname);
    } catch {
      return false;
    }
  }

  function sizeFromUrl(url) {
    const text = String(url || "");
    const match = text.match(/(?:^|[/_-])(\d{2,5})x(\d{2,5})(?=[/_.-]|\.[a-z0-9]+(?:[?#]|$))/i);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    return { width, height };
  }

  function rememberMediaRatio(url, width, height) {
    if (!url || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    const ratio = width / height;
    if (ratio < 0.12 || ratio > 8) return;
    state.mediaRatioByImage.set(keyForUrl(url), ratio);
  }

  function initialMediaRatio(url, fallback = 0.72) {
    return state.mediaRatioByImage.get(keyForUrl(url))
      || ratioFromSize(sizeFromUrl(url))
      || fallback;
  }

  function applyInitialAspectRatio(media, url, fallback = 0.72) {
    const ratio = initialMediaRatio(url, fallback);
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    media.style.aspectRatio = `${ratio} / 1`;
  }

  async function repairBrokenImage(url, img) {
    if (img.dataset.repairTried === "true") {
      rejectImage(url);
      return;
    }
    img.dataset.repairTried = "true";
    const generation = state.collectionGeneration;
    const highResUrl = await resolveHighResUrl(url);
    if (generation !== state.collectionGeneration || !img.isConnected || img.closest(".xiv-tile")?.dataset.url !== url) return;
    if (!highResUrl || highResUrl === url) {
      rejectImage(url);
      return;
    }
    setImageSourceWithFallback(img, highResUrl);
  }

  function createImageElement(url, index, priority = "") {
    const img = document.createElement("img");
    const eagerLimit = isKnownGalleryUrl() ? 32 : 16;
    img.loading = (priority || index < eagerLimit) ? "eager" : "lazy";
    if (priority) img.fetchPriority = priority;
    else if (index < 6) img.fetchPriority = "high";
    else if (index >= eagerLimit) img.dataset.xivDeferredImage = "true";
    img.decoding = "async";
    applyInitialAspectRatio(img, url);
    const rendition = xGridPreview(url);
    if (rendition !== url) state.albumPreviews.set(url, rendition);
    const preview = state.albumPreviews.get(url);
    setImageSourceWithFallback(img, preview || url, preview ? url : "");
    img.addEventListener("load", () => {
      if (preview && img.currentSrc === url) state.albumPreviews.delete(url);
      if (preview && img.currentSrc === preview && !isGenericX810114Page()) scheduleTileMediaReconcile();
      if (!img.isConnected || img.closest(".xiv-tile")?.dataset.url !== url) return;
      if (!preview && !isLoadedPhotoLike(img)) rejectImage(url);
      const previousRatio = state.mediaRatioByImage.get(keyForUrl(url)) || 0;
      rememberMediaRatio(url, img.naturalWidth || 0, img.naturalHeight || 0);
      if (img.naturalWidth > 0 && img.naturalHeight > 0) img.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
      const tile = img.closest?.(".xiv-tile");
      if (tile) tile.dataset.estimatedHeight = "";
      const nextRatio = img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 0;
      if (!previousRatio || (nextRatio && Math.abs(nextRatio - previousRatio) > 0.08)) scheduleMasonryLayout();
    }, { once: true });
    img.addEventListener("error", () => {
      setTimeout(() => {
        if (!img.isConnected || img.naturalWidth || img.naturalHeight) return;
        if (img.dataset.awaitingFallback === "true") return;
        repairBrokenImage(url, img);
      }, 350);
    });
    return img;
  }

  function createVideoPreviewElement(url, index, priority = "") {
    const poster = state.posterByImage.get(keyForUrl(url)) || state.previewPosterCache.get(keyForUrl(url));
    if (!poster) {
      if (isCloudDriveMediaUrl(url)) {
        const placeholder = document.createElement("div");
        placeholder.className = "xiv-video-placeholder";
        placeholder.dataset.sourceUrl = url;
        const ratio = state.mediaRatioByImage.get(keyForUrl(url)) || ratioFromSize(videoSizeFromUrl(url)) || 16 / 9;
        placeholder.style.setProperty("--xiv-video-ratio", String(ratio));
        return placeholder;
      }
      if (videoSourceCandidates(url).length > 1) return createVideoPreviewFrame(url);
      const video = createVideoElement(url, {
        autoplay: false,
        controls: false,
        preload: "none",
        keepFirstFrame: true,
        previewTime: 0,
        previewMode: "seek",
        deferSource: true
      });
      const size = videoSizeFromUrl(url);
      if (size) {
        video.style.aspectRatio = `${size.width} / ${size.height}`;
        rememberMediaRatio(url, size.width, size.height);
      }
      video.dataset.previewUrl = url;
      if (state.settings?.videoPreview !== false) observeVideoPreview(video);
      return video;
    }

    const img = document.createElement("img");
    const eagerLimit = isKnownGalleryUrl() ? 24 : 12;
    img.loading = (priority || index < eagerLimit) ? "eager" : "lazy";
    if (priority) img.fetchPriority = priority;
    else if (index < 6) img.fetchPriority = "high";
    else if (index >= eagerLimit) img.dataset.xivDeferredImage = "true";
    img.decoding = "async";
    applyInitialAspectRatio(img, url, 16 / 9);
    img.referrerPolicy = shouldKeepReferrer(poster) ? "no-referrer-when-downgrade" : "no-referrer";
    const rendition = state.xProfiles ? xGridPreview(poster) : poster;
    img.src = rendition;
    img.addEventListener("load", () => {
      rememberMediaRatio(url, img.naturalWidth || 0, img.naturalHeight || 0);
      if (img.naturalWidth > 0 && img.naturalHeight > 0) img.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
      const tile = img.closest?.(".xiv-tile");
      if (tile) tile.dataset.estimatedHeight = "";
      scheduleMasonryLayout();
    }, { once: true });
    img.addEventListener("error", () => {
      if (img.isConnected === false) return;
      if (rendition !== poster && img.src === rendition) {
        img.src = poster;
        return;
      }
      if (img.dataset.fallbackTried === "true") {
        state.posterByImage.delete(keyForUrl(url));
        state.previewPosterCache.delete(keyForUrl(url));
        const video = createVideoPreviewElement(url, index);
        img.replaceWith(video);
        scheduleMasonryLayout();
        return;
      }
      const fallback = alternateImageUrl(img.currentSrc || img.src || poster);
      if (!fallback) {
        img.dataset.fallbackTried = "true";
        img.dispatchEvent(new Event("error"));
        return;
      }
      img.dataset.fallbackTried = "true";
      img.src = fallback;
    });
    return img;
  }

  function createVideoPreviewFrame(url) {
    const frame = document.createElement("iframe");
    frame.className = "xiv-preview-frame";
    frame.title = "视频首帧预览";
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.referrerPolicy = "no-referrer";
    frame.sandbox = "allow-scripts allow-same-origin";
    frame.style.cssText = "display:block;width:100%;height:auto;border:0;pointer-events:none;aspect-ratio:" + initialMediaRatio(url, 16 / 9);
    frame.addEventListener("load", () => {
      if (!frame.isConnected || !state.active || !frame.contentDocument?.body) return;
      if (frame.contentDocument.querySelector("video")) return;
      if (frame.__flowLensPreviewVideo) cancelVideoPreview(frame.__flowLensPreviewVideo);
      const video = createVideoElement(url, { preload: "none", keepFirstFrame: true, previewMode: "seek", previewTime: 0, deferSource: true });
      video.dataset.previewUrl = url;
      frame.contentDocument.body.appendChild(video);
      frame.__flowLensPreviewVideo = video;
      if (state.settings?.videoPreview !== false) observeVideoPreview(frame);
    });
    frame.srcdoc = videoFrameSrcDoc();
    return frame;
  }

  function videoSizeFromUrl(url) {
    return sizeFromUrl(url);
  }

  function ensureVideoPreviewObserver() {
    if (state.videoPreviewObserver) return state.videoPreviewObserver;
    const margin = state.xProfiles && state.stage ? tileMediaRange().videoAhead || 360 : 360;
    state.videoPreviewObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const target = entry.target;
        const video = target.__flowLensPreviewVideo || target;
        state.videoPreviewObserver?.unobserve(target);
        queueVideoPreview(video, true);
      }
      pumpVideoPreviewQueue();
    }, { root: state.stage || null, rootMargin: margin + "px 0px", threshold: 0.01 });
    return state.videoPreviewObserver;
  }

  function observeVideoPreview(video) {
    if (!("IntersectionObserver" in window) || !state.stage) {
      queueVideoPreview(video);
      return;
    }
    ensureVideoPreviewObserver().observe(video);
  }

  function queueVideoPreview(video, batch = false) {
    if (!video?.isConnected || video.dataset.previewLoaded === "true" || video.dataset.previewQueued === "true") return;
    video.dataset.previewQueued = "true";
    state.videoPreviewQueue.push(video);
    if (!batch) pumpVideoPreviewQueue();
  }

  function pumpVideoPreviewQueue() {
    if (!state.active || state.lightbox?.dataset.active === "true" || document.visibilityState === "hidden") return;
    state.videoPreviewQueue = state.videoPreviewQueue
      .filter((video) => video?.isConnected && video.dataset.previewLoaded !== "true")
      .sort((a, b) => videoPreviewDistance(a) - videoPreviewDistance(b));
    while (state.videoPreviewLoading < VIDEO_PREVIEW_CONCURRENCY && state.videoPreviewQueue.length) {
      // Reserve a slot for a newly visible card during long offscreen requests.
      if (state.xProfiles && state.videoPreviewLoading >= VIDEO_PREVIEW_CONCURRENCY - 1
        && videoPreviewDistance(state.videoPreviewQueue[0]) > 0) break;
      const video = state.videoPreviewQueue.shift();
      if (!video?.isConnected || video.dataset.previewLoaded === "true") continue;
      startVideoPreviewLoad(video);
    }
  }

  function videoPreviewDistance(video) {
    const rect = (video.ownerDocument?.defaultView?.frameElement || video).getBoundingClientRect();
    const viewportCenter = window.innerHeight / 2;
    if (rect.top <= window.innerHeight && rect.bottom >= 0) return 0;
    return Math.min(Math.abs(rect.top - viewportCenter), Math.abs(rect.bottom - viewportCenter));
  }

  function finishVideoPreviewLoad(video, timer, ready = false) {
    clearTimeout(timer);
    if (video.dataset.previewLoading !== "true") return;
    video.__flowLensPreviewCleanup?.();
    video.__flowLensPreviewCleanup = null;
    video.dataset.previewLoading = "false";
    state.videoPreviewLoading = Math.max(0, state.videoPreviewLoading - 1);
    if (ready) captureVideoPreviewFrame(video);
    else unloadVideoElement(video);
    pumpVideoPreviewQueue();
  }

  function startVideoPreviewLoad(video) {
    if (!video?.isConnected || video.dataset.previewLoaded === "true") return;
    const url = video.dataset.previewUrl || video.dataset.sourceUrl || "";
    if (!url) return;
    video.dataset.previewLoaded = "true";
    video.dataset.previewLoading = "true";
    state.videoPreviewLoading += 1;
    video.preload = "auto";
    let timer = 0;
    const onReady = () => finishVideoPreviewLoad(video, timer, true);
    const onTimeout = () => finishVideoPreviewLoad(video, timer, false);
    const onError = () => { if (video.dataset.flSourceFailed === "true") onTimeout(); };
    video.__flowLensPreviewCleanup = () => {
      clearTimeout(timer);
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("error", onError);
    };
    timer = window.setTimeout(onTimeout, 10000);
    video.addEventListener("loadeddata", onReady);
    video.addEventListener("error", onError);
    setVideoSourceWithFallback(video, url, false);
  }

  function cancelVideoPreview(video) {
    if (!video) return;
    video.__flowLensPreviewCleanup?.();
    video.__flowLensPreviewCleanup = null;
    if (video.dataset.previewLoading === "true") state.videoPreviewLoading = Math.max(0, state.videoPreviewLoading - 1);
    video.dataset.previewLoading = "false";
    state.videoPreviewObserver?.unobserve(video.ownerDocument?.defaultView?.frameElement || video);
    state.videoPreviewQueue = state.videoPreviewQueue.filter(item => item !== video);
    unloadVideoElement(video);
  }

  function captureVideoPreviewFrame(video) {
    if (!video?.isConnected || video.dataset.previewCaptured === "true") return;
    const width = video.videoWidth || 0;
    const height = video.videoHeight || 0;
    if (!width || !height) return;

    const maxSide = 400;
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;

    try {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const img = document.createElement("img");
      img.loading = "lazy";
      img.decoding = "async";
      img.alt = "";
      img.src = canvas.toDataURL("image/jpeg", 0.7);
      img.style.aspectRatio = `${width} / ${height}`;
      video.dataset.previewCaptured = "true";
      rememberMediaRatio(video.dataset.previewUrl || video.dataset.sourceUrl || "", width, height);
      const key = keyForUrl(video.dataset.previewUrl || video.dataset.sourceUrl || "");
      state.previewPosterCache.delete(key);
      state.previewPosterCache.set(key, img.src);
      if (state.previewPosterCache.size > 100) state.previewPosterCache.delete(state.previewPosterCache.keys().next().value);
      clearTimeout(Number(video.dataset.loadTimer || 0));
      const objectUrl = video.dataset.previewObjectUrl || "";
      video.pause();
      video.removeAttribute("src");
      video.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      const frame = video.ownerDocument?.defaultView?.frameElement;
      (frame || video).replaceWith(img);
      scheduleMasonryLayout();
    } catch {
      // If canvas capture is blocked, keep the video preview fallback.
      video.pause();
      video.preload = "none";
      const frame = video.ownerDocument?.defaultView?.frameElement;
      if (frame) frame.style.aspectRatio = `${width} / ${height}`;
      rememberMediaRatio(video.dataset.previewUrl || video.dataset.sourceUrl || "", width, height);
      scheduleMasonryLayout();
    }
  }

  function isMostlyDarkFrame(context, width, height) {
    const sampleWidth = Math.min(64, width);
    const sampleHeight = Math.min(64, height);
    const data = context.getImageData(0, 0, sampleWidth, sampleHeight).data;
    let brightPixels = 0;
    let total = 0;
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (luma > 28) brightPixels += 1;
      total += 1;
    }
    return total > 0 && brightPixels / total < 0.04;
  }

  const videoSourceRequests = new WeakMap();
  function setVideoSourceWithFallback(video, url, autoplay = false) {
    const sources = video.dataset.allowFallback === "false" ? [url] : videoSourceCandidates(url);
    const mobile = window.innerWidth <= 820 || !!window.matchMedia?.("(pointer: coarse)")?.matches;
    const request = { sources, index: 0, autoplay, mobile, profile: location.hostname === "x.810114.xyz" && sources.length > 1 };
    delete video.dataset.played;
    videoSourceRequests.set(video, request);
    loadVideoSourceAttempt(video, request);
  }

  function loadVideoSourceAttempt(video, request) {
    request.startedAt = Date.now();
    request.progressAt = 0;
    video.dataset.sourceUrl = request.sources[request.index];
    video.dataset.sourceAttempt = String(Number(video.dataset.sourceAttempt || 0) + 1);
    delete video.dataset.flPlaybackBlocked;
    delete video.dataset.flSourceFailed;
    video.src = video.dataset.sourceUrl;
    video.load();
    armVideoSourceTimeout(video, request);
    if (request.autoplay && video.isConnected) requestVideoPlayback(video);
  }

  // If the first CDN is silent, let a second copy of the same clip compete
  // for the first frame. Never restart a healthy download just to try a host.
  function prepareVideoBackup(video, request) {
    const player = state.lightboxVideoPlayer;
    if (!request.autoplay || request.index !== 0 || request.backup || player?.video !== video || !player.frame
      || !(request.profile || location.hostname === "flj-park.com")
      || navigator.connection?.saveData || /^(?:slow-)?2g$/.test(navigator.connection?.effectiveType || "")) return;
    const valid = () => state.lightboxVideoPlayer === player && player.video === video
      && videoSourceRequests.get(video) === request && video.isConnected && request.index === 0
      && video.readyState < 2 && video.dataset.played !== "true" && document.visibilityState === "visible";
    let spare = null, timer;
    const cancel = () => {
      clearTimeout(timer);
      request.backup = null;
      if (!spare) return;
      const old = spare;
      spare = null;
      old.removeEventListener("loadeddata", use);
      old.removeEventListener("error", cancel);
      unloadVideoElement(old);
      old.remove();
    };
    const use = () => {
      if (!spare || !valid() || spare.error) { cancel(); return false; }
      const next = spare;
      spare = null;
      next.removeEventListener("loadeddata", use);
      next.removeEventListener("error", cancel);
      cancel();
      // Keep the winning element in its frame. Reassigning src here would
      // discard the buffered range and repeat the transfer.
      unloadVideoElement(video);
      video.remove();
      next.style.removeProperty("display");
      player.video = next;
      request.index = 1;
      request.progressAt = 0;
      request.startedAt = Date.now();
      videoSourceRequests.set(next, request);
      state.videoLoading?.remove();
      state.videoLoading = null;
      showVideoLoading(player);
      activateLightboxVideo(player);
      return true;
    };
    const start = () => {
      if (!valid()) { cancel(); return; }
      const idle = Date.now() - (request.progressAt || request.startedAt);
      // A range request for a long clip may pause between metadata and the
      // first frame. Give an active mobile transfer time before racing a CDN.
      const grace = request.mobile && request.progressAt ? 4000 : 1200;
      if (idle < grace) { timer = window.setTimeout(start, grace - idle); return; }
      spare = createVideoElement(player.url, { preload: "auto", deferSource: true, loop: false });
      spare.style.display = "none";
      spare.dataset.sourceAttempt = "1";
      spare.dataset.sourceUrl = request.sources[1];
      spare.addEventListener("loadeddata", use);
      spare.addEventListener("error", cancel);
      video.parentNode.appendChild(spare);
      spare.src = request.sources[1];
    };
    request.backup = { cancel, use };
    timer = window.setTimeout(start, Math.max(0, 1200 - (Date.now() - request.startedAt)));
  }

  function armVideoSourceTimeout(video, request) {
    clearTimeout(Number(video.dataset.loadTimer || 0));
    const mobilePlayback = request.mobile && request.autoplay && state.lightboxVideoPlayer?.video === video;
    if (video.readyState >= 2 || (request.sources.length < 2 && !mobilePlayback)) return;
    prepareVideoBackup(video, request);
    const index = request.index;
    const stillLoading = () => videoSourceRequests.get(video) === request && request.index === index
      && video.isConnected && video.readyState < 2 && video.dataset.played !== "true";
    const elapsed = Date.now() - request.startedAt;
    if (request.profile || mobilePlayback) {
      // A slow first byte is common on the profile CDN. Count idle time, not
      // download duration. Errors still move to the next host immediately.
      // A grid preview has a ten-second deadline for both hosts together.
      // Preserve a progressing transfer, but leave time for the backup CDN.
      const preview = request.profile && !request.autoplay && video.dataset.previewLoading === "true";
      const idleLimit = index === 0 ? (preview ? 3200 : 8000) : 6000;
      const checkIdle = () => {
        if (!stillLoading()) return;
        const now = Date.now();
        const idle = now - (request.progressAt || request.startedAt);
        const remaining = mobilePlayback
          ? (request.progressAt || index > 0 || request.sources.length === 1 ? 15000 : idleLimit) - idle
          : Math.min((preview && request.progressAt ? 6000 : idleLimit) - idle, 30000 - (now - request.startedAt));
        if (remaining > 0) {
          video.dataset.loadTimer = String(window.setTimeout(checkIdle, remaining));
        } else {
          advanceVideoSource(video);
        }
      };
      video.dataset.loadTimer = String(window.setTimeout(checkIdle, Math.max(0, idleLimit - elapsed)));
      return;
    }
    const last = request.index + 1 >= request.sources.length;
    const firstDeadline = last ? 10000 : request.autoplay ? 2500 : 5000;
    video.dataset.loadTimer = String(window.setTimeout(() => {
      if (!stillLoading()) return;
      const now = Date.now();
      if (!last && request.autoplay && (video.readyState >= 1 || (request.progressAt && now - request.progressAt < 1200))) {
        video.dataset.loadTimer = String(window.setTimeout(() => {
          if (stillLoading()) advanceVideoSource(video);
        }, Math.max(0, 6000 - (now - request.startedAt))));
        return;
      }
      advanceVideoSource(video);
    }, Math.max(0, firstDeadline - elapsed)));
  }

  function advanceVideoSource(video) {
    const request = videoSourceRequests.get(video);
    if (!request || !video.isConnected) return false;
    if (request.backup?.use()) return true;
    if (video.dataset.played === "true") {
      // Only a genuine transfer error should change hosts after playback starts.
      if (state.lightboxVideoPlayer?.video !== video || !video.error || video.ended || video.error.code === 1) return false;
      request.resumeAt = video.currentTime || 0;
      delete video.dataset.played;
      if (!state.videoLoading) showVideoLoading(state.lightboxVideoPlayer);
    }
    clearTimeout(Number(video.dataset.loadTimer || 0));
    if (request.index + 1 >= request.sources.length) {
      // A disrupted range transfer can be resumed even for single-source clips.
      // Retry only MEDIA_ERR_NETWORK, never decode failures or explicit aborts.
      if (request.mobile && request.autoplay && state.lightboxVideoPlayer?.video === video
        && video.error?.code === 2 && !request.networkRetried) {
        request.networkRetried = true;
        loadVideoSourceAttempt(video, request);
        return true;
      }
      video.dataset.flSourceFailed = "true";
      video.dataset.flPlaybackBlocked = "true";
      if (state.lightboxVideoPlayer?.video === video) {
        const label = state.videoLoading?.querySelector("span");
        if (label) label.textContent = "加载失败，点此重试";
        updateStatus("视频源无法加载，请点击重试");
      }
      return false;
    }
    request.index += 1;
    if (video.dataset.flLightboxVideo === "true" || state.lightbox?.contains(video)) updateStatus("正在切换备用视频源");
    loadVideoSourceAttempt(video, request);
    return true;
  }

  const videoPlayRequests = new WeakMap();
  function requestVideoPlayback(video, userInitiated = false) {
    if (!video || !video.isConnected || video.ended || (!userInitiated && video.dataset.played === "true")) return Promise.resolve(false);
    const sourceAttempt = video.dataset.sourceAttempt;
    const existing = videoPlayRequests.get(video);
    if (existing && existing.sourceAttempt === sourceAttempt) return existing.promise;
    video.playsInline = true;
    if (userInitiated) { video.muted = false; video.volume = 1; }
    const play = async () => {
      try {
        await video.play();
        delete video.dataset.flPlaybackBlocked;
        return true;
      } catch (error) {
        if (!video.isConnected || video.ended || sourceAttempt !== video.dataset.sourceAttempt) return false;
        if (error?.name === "NotAllowedError" && !video.muted) {
          video.muted = true;
          try { await video.play(); delete video.dataset.flPlaybackBlocked; return true; } catch (mutedError) { error = mutedError; }
        }
        if (!video.isConnected || sourceAttempt !== video.dataset.sourceAttempt) return false;
        if (error?.name !== "AbortError") {
          video.dataset.flPlaybackBlocked = "true";
          if (video.dataset.flLightboxVideo === "true" || state.lightbox?.contains(video)) updateStatus("视频未能自动播放，请点击视频播放控件");
        }
        return false;
      }
    };
    const request = { sourceAttempt, promise: null };
    const pending = play().finally(() => { if (videoPlayRequests.get(video) === request) videoPlayRequests.delete(video); });
    request.promise = pending;
    videoPlayRequests.set(video, request);
    return pending;
  }

  function createVideoElement(url, options = {}) {
    const {
      autoplay = false,
      controls = false,
      preload = "auto",
      keepFirstFrame = false,
      allowFallback = true,
      muted = true,
      loop = true,
      previewTime = 0,
      previewMode = "seek",
      deferSource = false
    } = typeof options === "boolean"
      ? { autoplay: options, controls: options, preload: options ? "auto" : "metadata", keepFirstFrame: !options }
      : options;
    const video = document.createElement("video");
    const poster = state.posterByImage.get(keyForUrl(url));
    if (poster) video.poster = poster;
    if (previewMode === "canvas") video.crossOrigin = "anonymous";
    video.muted = muted;
    video.defaultMuted = muted;
    video.volume = muted ? 0 : 1;
    video.loop = loop;
    video.autoplay = autoplay;
    video.playsInline = true;
    video.controls = controls;
    video.preload = preload;
    video.dataset.allowFallback = allowFallback ? "true" : "false";
    video.dataset.previewMode = previewMode;
    video.dataset.previewTime = String(previewTime || 0);
    video.referrerPolicy = shouldKeepReferrer(url) ? "no-referrer-when-downgrade" : "no-referrer";
    video.addEventListener("loadedmetadata", () => {
      const request = videoSourceRequests.get(video);
      if (request?.profile || request?.mobile || request?.backup) request.progressAt = Date.now();
      if (request?.resumeAt > 0 && request.resumeAt < video.duration) {
        try { video.currentTime = request.resumeAt; } catch {}
      }
    });
    video.addEventListener("loadedmetadata", () => {
      if (keepFirstFrame && (previewMode === "seek" || previewMode === "canvas") && previewTime > 0 && Number.isFinite(video.duration) && video.duration > 0.8) {
        try {
          video.currentTime = Math.min(previewTime, Math.max(0, video.duration - 0.25));
        } catch {
          // Keep the first decoded frame if the browser rejects preview seeking.
        }
      }
      scheduleMasonryLayout();
    }, { once: true });
    video.addEventListener("loadeddata", () => {
      videoSourceRequests.get(video)?.backup?.cancel();
      clearTimeout(Number(video.dataset.loadTimer || 0));
      if (keepFirstFrame) {
        if (previewMode === "play" && previewTime > 0) {
          video.play().catch(() => {});
        } else {
          video.pause();
        }
      }
      scheduleMasonryLayout();
    });
    video.addEventListener("timeupdate", () => {
      if (!keepFirstFrame || previewMode !== "play" || previewTime <= 0) return;
      if (video.currentTime < previewTime) return;
      video.pause();
      scheduleMasonryLayout();
    });
    video.addEventListener("seeked", () => {
      if (keepFirstFrame && previewMode === "canvas") {
        captureVideoPreviewFrame(video);
        return;
      }
      if (keepFirstFrame) video.pause();
      scheduleMasonryLayout();
    });
    video.addEventListener("canplay", () => {
      clearTimeout(Number(video.dataset.loadTimer || 0));
      if (video.autoplay) requestVideoPlayback(video);
    });
    video.addEventListener("progress", () => {
      const request = videoSourceRequests.get(video);
      if (request && video.currentSrc === video.dataset.sourceUrl) request.progressAt = Date.now();
    });
    video.addEventListener("playing", () => {
      video.dataset.played = "true";
      clearTimeout(Number(video.dataset.loadTimer || 0));
      const request = videoSourceRequests.get(video);
      if (request?.sources.length > 1) {
        try { state.preferredVideoHost = new URL(video.currentSrc || video.src).hostname; } catch {}
      }
    });
    video.addEventListener("error", () => {
      advanceVideoSource(video);
    });
    if (deferSource) {
      video.dataset.sourceUrl = url;
    } else {
      setVideoSourceWithFallback(video, url, autoplay);
    }
    return video;
  }

  // Use the same rendition for warm-up and the grid. Never rewrite signed
  // or unfamiliar links. Downloads and the lightbox still use the original.
  function xGridPreview(url) {
    if (!/^https:\/\/video-cf\.twimg\.com\/(?:media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//.test(url) || !/[?&]name=(?:orig|large)(?:&|$)/.test(url)) return url;
    const params = new URL(url).searchParams;
    if (![...params.keys()].every(k => k === "name" || k === "format")) return url;
    const width = (state.stage?.clientWidth || window.innerWidth) / Math.max(1, state.columns || 3);
    const size = state.xProfiles && width * (window.devicePixelRatio || 1) <= 600 ? "small" : "medium";
    return url.replace(/([?&]name=)(?:orig|large)(?=&|$)/, "$1" + size);
  }

  function createXProfileLoader() {
    const cache = new Map();
    let warm = null, timer = 0, previewKey = "", previews = [];
    const idFor = url => x810114ProfileName(url).toLowerCase();
    function cached(id) {
      const entry = cache.get(id);
      if (!entry) return null;
      cache.delete(id);
      if (Date.now() - entry.time > 300000) return null;
      cache.set(id, entry);
      return entry.data;
    }
    function remember(id, data) {
      const count = data?.timeline?.length;
      if (!count || count > 12000 || Number(data.total_urls) > count) return;
      cache.set(id, { data, time: Date.now() });
      let items = 0;
      for (const entry of cache.values()) items += entry.data.timeline.length;
      while (cache.size > 6 || items > 12000) {
        const oldest = cache.keys().next().value;
        items -= cache.get(oldest).data.timeline.length;
        cache.delete(oldest);
      }
    }
    function clearPreviews() {
      for (const img of previews) if (!img.complete) img.removeAttribute("src");
      previews = [];
      previewKey = "";
    }
    function prime(id, data, priority) {
      if (!id || !data?.timeline?.length || typeof Image !== "function") return;
      if (previewKey === id + state.mediaFilter) {
        if (priority === "high") previews.forEach(img => { img.fetchPriority = priority; });
        return;
      }
      clearPreviews();
      previewKey = id + state.mediaFilter;
      const limit = Math.min(5, state.columns || 3);
      for (const item of data.timeline.slice(0, 36)) {
        const url = x810114MediaUrl(item);
        if (!url || !MEDIA_EXT.test(url) || !mediaMatchesFilter(url) || isBlockedPromoItem(item)) continue;
        const src = xGridPreview(isVideoUrl(url) ? x810114PosterUrl(item) : url);
        if (!src || !/^https:\/\/video-cf\.twimg\.com\//.test(src)) continue;
        const img = new Image();
        img.referrerPolicy = "no-referrer";
        img.fetchPriority = priority;
        img.src = src;
        previews.push(img);
        if (previews.length >= limit) break;
      }
    }
    function stopWarm() {
      clearTimeout(timer);
      warm?.controller.abort();
      warm = null;
    }
    function prepare(url, delay, person = null) {
      const connection = globalThis.navigator?.connection;
      if (connection?.saveData || /^(?:slow-)?2g$/.test(connection?.effectiveType || "")) return;
      const id = idFor(url);
      if (!id || id === idFor(activeGalleryQueueUrl())) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!state.active || state.pendingGalleryUrl || document.hidden) return;
        if (person && (state.galleryQueuePanel.dataset.open !== "true" || !person.isConnected)) return;
        const hit = cached(id);
        if (hit) {
          if (person) prime(id, hit, "low");
          return;
        }
        if (warm?.id === id) { if (person) warm.prime = true; return; }
        stopWarm();
        const job = warm = { id, controller: new AbortController(), prime: !!person };
        job.promise = fetchX810114ProfileData(url, job.controller.signal, null, state.xDirectory?.stamp(id)).then(data => {
          if (job.controller.signal.aborted) return null;
          remember(id, data);
          if (job === warm && job.prime) prime(id, data, "low");
          return data;
        }).catch(() => null).finally(() => { if (warm === job) warm = null; });
      }, delay);
    }
    async function read(url, signal, onPartial) {
      const id = idFor(url);
      signal.throwIfAborted();
      clearTimeout(timer);
      let data = cached(id);
      if (warm?.id === id && !data) {
        // Transfer the pending request to this navigation. A later switch
        // cancels it through the normal gallery AbortController.
        const job = warm;
        warm = null;
        const abort = () => job.controller.abort();
        signal.addEventListener("abort", abort, { once: true });
        try { data = await job.promise; } finally { signal.removeEventListener("abort", abort); }
        signal.throwIfAborted();
      } else stopWarm();
      if (!data) {
        data = await fetchX810114ProfileData(url, signal, partial => {
          prime(id, partial, "high");
          onPartial?.(partial);
        }, state.xDirectory?.stamp(id));
        signal.throwIfAborted();
        remember(id, data);
      }
      prime(id, data, "high");
      return data;
    }
    function queueChanged() {
      syncGalleryQueueButtons();
      const queue = state.xBrowseQueue || state.galleryQueue;
      const index = state.galleryQueueIndex;
      if (queue.length > 1 && index >= 0) prepare(queue[(index + 1) % queue.length], 1500);
    }
    return { read, prepare, queueChanged, stop() { stopWarm(); clearPreviews(); cache.clear(); } };
  }

  async function fetchX810114ProfileData(url, signal, onPartial = null, modified = "") {
    const name = x810114ProfileName(url);
    if (!name) return null;
    // Match the host's timeline cache key, including its last modification stamp.
    const version = typeof modified === "string" ? modified.trim() : "";
    let stamp = version || new Date().toISOString().slice(0, 10);
    // The site's timeline is capped at 150 entries in storage. A partial
    // snapshot can paint the grid immediately, but must not truncate navigation.
    let entry;
    try {
      entry = JSON.parse(localStorage.getItem("tp_v2_timelines_cache_v1") || "{}")[name.toLowerCase()];
    } catch { /* Storage is optional in private browsing. */ }
    if (entry && !(version && entry.lastModify && version !== entry.lastModify)) {
      const cached = entry?.data;
      const age = Date.now() - Number(entry?.savedAt);
      if (age >= 0 && age < 1800000 && String(cached?.username || "").toLowerCase() === name.toLowerCase()
        && !cached.error && Array.isArray(cached.timeline) && cached.timeline.length
        && cached.timeline.some(item => MEDIA_EXT.test(x810114MediaUrl(item)))) {
        signal?.throwIfAborted();
        if (Number(cached.total_urls) > 0 && cached.timeline.length >= Number(cached.total_urls)) return cached;
        if (entry.lastModify) stamp = String(entry.lastModify);
        onPartial?.(cached);
      }
    }
    stamp = encodeURIComponent(stamp).replace(/%20/g, "+");
    const base = "https://x.moonchan.xyz/api/twitter";
    const urls = [`${base}/v2/users/${encodeURIComponent(name)}/timeline?t=${stamp}`,
      `${base}/${encodeURIComponent(name)}.json.gz?t=${stamp}`];
    const errors = [];
    const deadline = Date.now() + 10000;
    const validate = data => {
      if (!data || !Array.isArray(data.timeline) || data.error) throw new Error(data?.error || "站点数据格式不正确");
      if (Number(data.total_urls) > 0 && !data.timeline.length) throw new Error("站点返回了不完整的分组数据");
      if (data.username && data.username.toLowerCase() !== name.toLowerCase()) throw new Error("站点返回了其他分组的数据");
      return data;
    };
    for (const apiUrl of urls) {
      signal?.throwIfAborted();
      if (Date.now() >= deadline) break;
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, Math.min(4000, deadline - Date.now()));
      try {
        const res = await fetch(apiUrl, { credentials: "omit", cache: "default", signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = validate(await res.json());
        signal?.throwIfAborted();
        return data;
      } catch (error) {
        signal?.throwIfAborted();
        errors.push(controller.signal.aborted ? "接口读取超时" : error?.message || String(error));
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
      // Tampermonkey/extension transport can recover a blocked cross-origin
      // page request while preserving cancellation and bounded timeouts.
      const remaining = Math.min(2500, deadline - Date.now());
      if (remaining <= 0) break;
      const backgroundController = new AbortController();
      const abortBackground = () => backgroundController.abort();
      signal?.addEventListener("abort", abortBackground, { once: true });
      const backgroundTimer = setTimeout(abortBackground, remaining);
      try {
        const res = await waitWithSignal(fetchTextViaBackground(apiUrl, url, backgroundController.signal, remaining), backgroundController.signal);
        signal?.throwIfAborted();
        if (!res?.ok) throw new Error(res?.error || "备用读取失败");
        return validate(JSON.parse(res.text || ""));
      } catch (error) {
        signal?.throwIfAborted();
        errors.push(backgroundController.signal.aborted ? "备用接口读取超时" : error?.message || String(error));
      } finally {
        clearTimeout(backgroundTimer);
        signal?.removeEventListener("abort", abortBackground);
      }
    }
    throw new Error(errors.slice(-2).join(" / ") || "分组数据读取失败");
  }

  async function collectX810114ProfileFromApi() {
    const generation = state.collectionGeneration;
    const signal = state.collectionController.signal;
    updateStatus("读取站点数据");
    let data;
    const profileUrl = location.href;
    const current = () => !signal.aborted && generation === state.collectionGeneration && location.href === profileUrl;
    try {
      data = await (state.xProfiles?.read || fetchX810114ProfileData)(profileUrl, signal, partial => {
        if (current()) applyX810114ProfileData(partial);
      });
    }
    catch (error) {
      if (signal.aborted || generation !== state.collectionGeneration) return false;
      throw error;
    }
    if (!data || !current()) return false;
    const loaded = applyX810114ProfileData(data);
    if (loaded) state.xProfiles?.queueChanged();
    return loaded;
  }

  function applyX810114ProfileData(data) {
    if (data.username || data.account_info) {
      const { username, account_info, tags, photo_count, video_count, total_urls } = data;
      state.xCurrentCard = { username: username || account_info?.name || x810114ProfileName(), nick: account_info?.nick,
        avatar: account_info?.profile_image, tags, photo_count, video_count, total_urls };
      state.xDirectory?.sync();
    }
    const timeline = Array.isArray(data.timeline) ? data.timeline : [];
    state.expectedImages = Math.max(state.expectedImages || 0, Number(data.total_urls || timeline.length || 0));
    for (const item of timeline) {
      if (isBlockedPromoItem(item)) continue;
      const url = x810114MediaUrl(item);
      if (!url || !MEDIA_EXT.test(url) || state.imageIndexByKey?.has(url)) continue;
      addImage(url, "", isVideoUrl(url) ? x810114PosterUrl(item) : "");
    }
    state.x810114ApiMode = state.images.length > 0;
    renderImages();
    updateStatus(`已收集 ${state.images.length} 张`);
    return state.x810114ApiMode;
  }

  function seedX810114FromPage(doc) {
    const timeline = [];
    for (const node of doc.querySelectorAll('main img.object-contain, main iframe[title="video-player"][srcdoc], main video')) {
      if (state.root?.contains(node)) continue;
      const frame = node.tagName === "IFRAME";
      const video = frame ? new DOMParser().parseFromString(node.getAttribute("srcdoc"), "text/html").querySelector("video") : node;
      const url = video?.currentSrc || video?.getAttribute("src") || video?.querySelector("source")?.getAttribute("src");
      if (!url || !/^https:\/\/(?:video(?:-cf)?\.twimg\.com|pbs\.twimg\.com|twimg\.moonchan\.xyz)\//i.test(url)) continue;
      if (isVideoUrl(url)) timeline.push({ url, type: "video", cover: video.getAttribute("poster") });
      else if (/\/media\//.test(url)) timeline.push({ url, type: "photo" });
    }
    if (timeline.length) applyX810114ProfileData({ timeline });
  }

  async function prepareGenericX810114Page(sourceDoc = document, sourceUrl = location.href) {
    const generation = state.collectionGeneration;
    const isCurrent = () => generation === state.collectionGeneration && !state.collectionController.signal.aborted;
    if (!isX810114ProfilePage()) {
      collectFromDocument(sourceDoc, sourceUrl);
      updateStatus(`已收集 ${state.images.length} 张`);
      return;
    }
    const seed = () => {
      if (isCurrent() && !state.images.length && sourceUrl === location.href) seedX810114FromPage(sourceDoc);
    };
    // React may mount the feed after FlowLens is opened. Stop checking
    // once the first cards are visible, on cancellation, or after the request.
    let earlyPaint;
    const paintWhenReady = () => {
      seed();
      if (isCurrent() && !state.images.length && sourceUrl === location.href) earlyPaint = setTimeout(paintWhenReady, 300);
    };
    earlyPaint = setTimeout(paintWhenReady, 80);
    try {
      if (await collectX810114ProfileFromApi()) return;
    } catch {
      if (!isCurrent()) return;
      updateStatus("接口失败，改用页面收集");
    } finally {
      clearTimeout(earlyPaint);
    }
    if (!isCurrent() || sourceUrl !== location.href) return;
    seed();
    state.x810114ApiMode = false;
    const expand = sourceDoc === document ? findButtonByText(/展开全部/) : null;
    if (expand) {
      updateStatus("正在展开全部");
      expand.click();
      await sleep(900);
    }
    if (!isCurrent() || sourceUrl !== location.href) return;
    collectFromDocument(sourceDoc, sourceUrl);
    updateStatus(`已收集 ${state.images.length} 张`);
  }

  function startGenericObserver() {
    if (!isSupportedPage() || isPhotoGalleryPage() || state.observer) return;
    if (isX810114ProfilePage() && state.x810114ApiMode) return;
    state.observer = new MutationObserver((mutations) => {
      if (!state.active || mutations.every((mutation) => {
        const target = mutation.target;
        return state.root?.contains(target) || state.launch?.contains(target) || !isMediaCollectionMutation(mutation);
      })) return;
      clearTimeout(state.genericCollectTimer);
      state.genericCollectTimer = setTimeout(() => {
        const before = state.images.length;
        collectFromDocument(document, location.href);
        if (state.images.length > before) updateStatus(`新增 ${state.images.length - before} 张`);
      }, 160);
    });
    state.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "srcset", "data-src", "data-original", "style"]
    });
  }

  function isMediaCollectionMutation(mutation) {
    if (mutation.type === "attributes") return mutation.attributeName !== "style" || /url\(/i.test(mutation.target.getAttribute?.("style") || "");
    if (mutation.target?.tagName === "SCRIPT") return true;
    const selector = 'img, video, source, picture, a[href], script, [style*="url("]';
    return [...mutation.addedNodes].some(node => node.nodeType === 1 && (node.matches?.(selector) || node.querySelector?.(selector)));
  }

  function isGalleryQueueMutation(mutation) {
    if (mutation.type === "attributes" || mutation.target?.closest?.("a[href]")) return true;
    const selector = "a[href], [data-username], [data-user], [data-name], article.creator, .save-creator[data-id], #grid .blank";
    return [...mutation.addedNodes].some(node => node.nodeType === 1 && (node.matches?.(selector) || node.querySelector?.(selector)));
  }

  function stopGenericObserver() {
    state.observer?.disconnect();
    state.observer = null;
    clearTimeout(state.genericCollectTimer);
    state.genericCollectTimer = 0;
    clearInterval(state.originalScrollTimer);
    state.originalScrollTimer = 0;
  }

  function rememberExpectedImageCount(doc) {
    const base = doc.documentElement?.dataset?.xivBase || location.href;
    if (isPornpicsGalleryPage(base)) return;
    if (isXchinaPhotoUrl(base) && !xchinaPhotoInfo(base).legacy) {
      for (const node of doc.querySelectorAll("header .tabular-nums, header h1 + div span, h1 + div")) {
        const match = (node.textContent || "").match(/\b(\d{1,5})\s*P\b(?:\s*\+\s*(\d{1,4})\s*V\b)?/i);
        const count = Number(match?.[1] || 0) + Number(match?.[2] || 0);
        if (count > state.expectedImages && count < 20000) state.expectedImages = count;
      }
      return;
    }
    if (isKnownGalleryUrl(base)) {
      const pagerMax = maxPagerNumberFromDocument(doc);
      if (pagerMax > state.expectedImages) state.expectedImages = pagerMax;
      return;
    }
    const text = doc.body?.textContent || "";
    const match = text.match(/(?:^|\s)(\d{2,5})\s*P(?:\s|$)/i)
      || text.match(/\((\d{2,5})\s*photos?\)/i)
      || text.match(/\b(\d{2,5})\s*photos?\b/i)
      || text.match(/下载\s*(\d{2,5})/);
    const count = Number(match?.[1] || 0);
    if (count > state.expectedImages && count < 20000) state.expectedImages = count;
  }

  function backgroundImageUrls(styleText, base) {
    if (!styleText) return [];
    const urls = [];
    const re = /url\((['"]?)(.*?)\1\)/gi;
    let match;
    while ((match = re.exec(styleText))) {
      const url = absoluteUrl(match[2], base);
      if (url) urls.push(url);
    }
    return urls;
  }

  function collectFallbackImageUrls(doc, base) {
    // Raw HTML fallback must enforce the same album boundary, including retries.
    if (isXchinaPhotoUrl(base)) return collectXchinaPhotoUrls(doc, base);
    const html = doc.documentElement?.innerHTML || "";
    const urls = new Set();
    const patterns = [
      /(?:src|href|poster|file|zoomfile|data-file|data-zoomfile|data-src|data-original|data-lazy-src|data-url|data-full|data-large)=["']([^"']+\.(?:gif|jpe?g|png|webp|avif|mp4|webm|mov|m4v)(?:[^"']*)?)["']/gi,
      /(?:src|href|file|zoomfile|data-file|data-zoomfile)=["']([^"']*forum\.php\?mod=attachment[^"']*)["']/gi,
      /url\((['"]?)([^'")]+\.(?:gif|jpe?g|png|webp|avif|mp4|webm|mov|m4v)(?:[^'")]*)?)\1\)/gi,
      /https?:\\?\/\\?\/[^"'()<>\\\s]+\.(?:gif|jpe?g|png|webp|avif|mp4|webm|mov|m4v)(?:\?[^"'()<>\\\s]*)?/gi
    ];

    for (const re of patterns) {
      let match;
      while ((match = re.exec(html))) {
        const raw = unescapeEmbeddedUrl(match[2] || match[1] || match[0]);
        const url = absoluteUrl(raw, base);
        if (!url) continue;
        if (BAD_IMAGE_RE.test(url) || isAdMedia(url) || isX810114Avatar(url) || isKnownXchinaPromoImage(url, null, base) || (STATIC_ASSET_RE.test(url) && !isDiscuzAttachmentUrl(url))) continue;
        if (isXchinaPhotoUrl(base)) {
          const album = siteAlbumIdFromUrl(base);
          const imageAlbum = siteAlbumIdFromUrl(url);
          if (album && imageAlbum && album !== imageAlbum) continue;
          let host = "";
          try { host = new URL(url, base).hostname; } catch {}
          if (album && /(^|\.)upload\.xchina\.io$/i.test(host) && !imageAlbum) continue;
        }
        if (!isPhotoGalleryPage(base) && !isGenericX810114Page()) {
          const genericLikelyPhoto = /\/(upload|uploads|media|photos?|files?)\//i.test(url)
            || /(?:\d{3,}|[_-]\d+)\.(?:avif|gif|jpe?g|png|webp)(?:[?#].*)?$/i.test(url)
            || isDiscuzAttachmentUrl(url);
          if (!genericLikelyPhoto) continue;
        }
        urls.add(url);
      }
    }

    let added = 0;
    for (const url of urls) {
      if (addImage(url)) added += 1;
    }
    return added;
  }

  function articleContainers(doc) {
    const selectors = [
      "article",
      "#read_tpc",
      "#content",
      "#article",
      ".article",
      ".content",
      ".detail",
      ".post",
      ".entry",
      ".main",
      "[class*='article' i]",
      "[class*='content' i]",
      "[class*='detail' i]",
      "[id*='article' i]",
      "[id*='content' i]"
    ].join(",");
    const nodes = Array.from(doc.querySelectorAll(selectors));
    return nodes.length ? nodes : [doc.body || doc.documentElement];
  }

  function collectArticleImageUrls(doc, base) {
    const urls = new Set();

    function remember(raw) {
      const url = absoluteUrl(unescapeEmbeddedUrl(raw), base);
      if (!url || (!MEDIA_EXT.test(url) && !isDiscuzAttachmentUrl(url))) return;
      if (BAD_IMAGE_RE.test(url) || isX810114Avatar(url)) return;
      const path = new URL(url).pathname;
      const likelyArticleMedia = /\/(upload|uploads|media|photos?|files?|art|attachment)\//i.test(path)
        || /(?:^|[/_-])\d{2,}(?:[/_-]\d{2,})*[/_-][A-Za-z0-9_-]{6,}\.(?:avif|gif|jpe?g|png|webp)(?:[?#].*)?$/i.test(url)
        || isDiscuzAttachmentUrl(url);
      if (!likelyArticleMedia) return;
      if (STATIC_ASSET_RE.test(url) && !/\/(upload|uploads|media|photos?|files?|art|attachment)\//i.test(path)) return;
      urls.add(url);
    }

    for (const container of articleContainers(doc)) {
      container.querySelectorAll?.("img, source, a, meta, link").forEach((node) => {
        ["src", "currentSrc", "href", "content", "poster", "file", "zoomfile", "data-file", "data-zoomfile", "data-src", "data-original", "data-lazy-src", "data-url", "data-full", "data-large"].forEach((attr) => {
          const value = attr === "currentSrc" ? node.currentSrc : node.getAttribute?.(attr);
          if (value) remember(value);
        });
        const srcset = node.getAttribute?.("srcset") || node.getAttribute?.("data-srcset");
        if (srcset) {
          srcset.split(",").map((item) => item.trim().split(/\s+/)[0]).filter(Boolean).forEach(remember);
        }
      });
      container.querySelectorAll?.("[style]").forEach((node) => {
        backgroundImageUrls(node.getAttribute("style"), base).forEach(remember);
      });
      const html = container.innerHTML || "";
      const re = /(?:https?:\\?\/\\?\/|\/\/|\/)[^"'()<>\\\s]+\.(?:gif|jpe?g|png|webp|avif|mp4|webm|mov|m4v)(?:\?[^"'()<>\\\s]*)?/gi;
      let match;
      while ((match = re.exec(html))) remember(match[0]);
    }

    let added = 0;
    for (const url of urls) {
      if (addImage(url)) added += 1;
    }
    return added;
  }

  function collectVisibleLargeImages(doc, base) {
    if (doc !== document) return 0;
    let added = 0;
    doc.querySelectorAll("img").forEach((img) => {
      if (state.root?.contains(img) || state.launch?.contains(img)) return;
      const url = imageCandidateFromImg(img, base);
      if (!url || !isMediaUrl(url) || BAD_IMAGE_RE.test(url) || isAdMediaUrl(url)) return;
      if (STATIC_ASSET_RE.test(url) && !isDiscuzAttachmentUrl(url)) return;
      const rect = img.getBoundingClientRect();
      const displayLarge = rect.width >= 140 && rect.height >= 140;
      const naturalLarge = img.naturalWidth >= 180 && img.naturalHeight >= 140;
      if (!displayLarge && !naturalLarge) return;
      if (addImage(url, absoluteUrl(closestHref(img, base), base))) added += 1;
    });
    return added;
  }

  function discoverXchinaPageLinks(doc, base) {
    const current = xchinaPhotoInfo(base);
    if (!current) return;
    const pages = new Map();
    let template = "";
    let maxPage = current.page;
    const remember = raw => {
      const url = normalizedPageUrl(absoluteUrl(raw, base));
      if (!sameGalleryPage(url, base)) return;
      const info = xchinaPhotoInfo(url);
      if (!pages.has(info.page)) pages.set(info.page, url);
      maxPage = Math.max(maxPage, info.page);
      if (info.page > 1 && !template) template = url;
    };
    // Keep the active page's spelling so ?page=1 and /1 are not fetched again.
    remember(base);
    for (const url of state.pageUrls) remember(url);
    doc.querySelectorAll("a[href]").forEach(link => remember(link.getAttribute("href")));
    if (!template) return;
    // Use only a pager that links to this album; sidebar counts are unrelated.
    doc.querySelectorAll("nav, .pagination, .pager, [role='navigation']").forEach(pager => {
      if (![...pager.querySelectorAll("a[href]")].some(link => sameGalleryPage(absoluteUrl(link.getAttribute("href"), base), base))) return;
      const text = (pager.textContent || "").replace(/\s+/g, " ");
      for (const match of text.matchAll(/\/\s*(\d{1,4})\b/g)) {
        const total = Number(match[1]);
        if (total <= 1000) maxPage = Math.max(maxPage, total);
      }
      pager.querySelectorAll("input[max]").forEach(input => {
        const total = Number(input.getAttribute("max"));
        if (Number.isInteger(total) && total <= 1000) maxPage = Math.max(maxPage, total);
      });
    });
    const info = xchinaPhotoInfo(template);
    for (let page = 1; page <= maxPage; page += 1) {
      if (pages.has(page)) continue;
      const url = new URL(template);
      url.hash = "";
      if (info.legacy) url.pathname = `/photo/id-${info.id}/${page}.html`;
      else if (/\/\d+\/?$/.test(url.pathname)) url.pathname = url.pathname.replace(/\/\d+\/?$/, `/${page}`);
      else url.searchParams.set(info.pageKey || "page", String(page));
      pages.set(page, url.href);
    }
    // Deduplicate aliases of a page already scheduled, without losing its URL.
    const scheduled = new Set([...state.pageUrls].filter(url => sameGalleryPage(url, base)).map(pageNumberFromUrl));
    for (const [page, url] of pages) {
      if (!scheduled.has(page)) { state.pageUrls.add(url); scheduled.add(page); }
    }
  }

  function discoverPageLinksFromDocument(doc, base) {
    if (isXchinaPhotoUrl(base)) {
      discoverXchinaPageLinks(doc, base);
      return;
    }
    const pageNums = new Set();
    let prefixUrl = "";
    const centerPage = pageNumberFromUrl(base) || pageNumberFromUrl(location.href) || 1;
    const discoveryWindow = galleryDiscoveryWindow(base);

    function rememberPage(url) {
      if (!sameGalleryPage(url, base)) return false;
      const parsed = new URL(url);
      const pageNumber = pageNumberFromUrl(parsed.href);
      if (pageNumber) pageNums.add(pageNumber);
      prefixUrl = galleryPrefixFromUrl(parsed.href) || prefixUrl;
      if (pageNumber && Math.abs(pageNumber - centerPage) <= discoveryWindow) {
        state.pageUrls.add(url);
      }
      return true;
    }

    rememberPage(base);

    doc.querySelectorAll("a[href]").forEach((a) => {
      const href = absoluteUrl(a.getAttribute("href"), base);
      const isPageLink = rememberPage(href);
      const label = (a.textContent || "").trim();
      if (isPageLink && /^\d{1,4}$/.test(label)) pageNums.add(Number(label));
    });

    doc.querySelectorAll("a, button, [role='button'], li, span").forEach((node) => {
      const pageNumber = pagerNumberFromNode(node);
      if (pageNumber) pageNums.add(pageNumber);
    });
    const pagerMax = maxPagerNumberFromDocument(doc);
    if (pagerMax) pageNums.add(pagerMax);

    const maxPage = Math.max(0, ...pageNums);
    if (!prefixUrl || maxPage < 2) return;
    if (isKnownGalleryUrl(base) && maxPage > state.expectedImages) state.expectedImages = maxPage;

    const startPage = Math.max(1, centerPage - discoveryWindow);
    const endPage = Math.min(maxPage, centerPage + discoveryWindow);
    for (let i = startPage; i <= endPage; i += 1) {
      if ([...state.pageUrls].some((url) => pageNumberFromUrl(url) === i)) continue;
      state.pageUrls.add(galleryPageUrlFromPrefix(prefixUrl, i));
    }
  }

  function galleryDiscoveryWindow(url = location.href) {
    if (isKnownGalleryUrl(url)) return 1000;
    return isZttaotuUrl(url) ? 120 : GALLERY_PAGE_WINDOW;
  }

  function galleryFetchLimit() {
    const current = activeGalleryQueueUrl();
    if (isKnownGalleryUrl(current)) return SITE_ALBUM_FETCH_BATCH;
    return isZttaotuUrl(current) ? Math.max(GALLERY_FETCH_BATCH, state.pageUrls.size) : GALLERY_FETCH_BATCH;
  }

  function pagerNumberFromNode(node) {
    const label = (node.textContent || "").trim();
    if (!/^\d{1,4}$/.test(label)) return 0;
    if (!hasPagerContext(node)) return 0;
    const value = Number(label);
    return value >= 1 && value <= 1000 ? value : 0;
  }

  function hasPagerContext(node) {
    let current = node;
    for (let depth = 0; current && depth < 5; depth += 1) {
      const marker = [
        current.id,
        current.className,
        current.getAttribute?.("role"),
        current.getAttribute?.("aria-label")
      ].join(" ");
      if (/(page|pager|pagination|laypage|paginator|分页|页码)/i.test(marker)) return true;
      current = current.parentElement;
    }
    const parentText = (node.parentElement?.textContent || "").replace(/\s+/g, " ").trim();
    return /1\s*2\s*3.*(\.\.\.|…).*?\d{1,4}/.test(parentText) || /上一页|下一页|首页|尾页/.test(parentText);
  }

  function maxPagerNumberFromDocument(doc) {
    let max = 0;
    if (isKnownGalleryUrl(doc.documentElement?.dataset?.xivBase || location.href)) {
      const text = (doc.body?.textContent || "").replace(/\s+/g, " ").trim();
      for (const match of text.matchAll(/\b\d{1,4}\s*\/\s*(\d{1,4})\b/g)) {
        const value = Number(match[1]);
        if (value > max && value <= 1000) max = value;
      }
    }
    doc.querySelectorAll("nav, [class*='page' i], [class*='pager' i], [class*='pagination' i], [class*='laypage' i], [role='navigation']").forEach((node) => {
      const text = (node.textContent || "").replace(/\s+/g, " ").trim();
      if (!/(\.\.\.|…)|上一页|下一页|首页|尾页/.test(text)) return;
      for (const match of text.matchAll(/\b(\d{1,5})\b/g)) {
        const value = Number(match[1]);
        if (value > max && value < 20000) max = value;
      }
    });
    return max;
  }

  function sameGalleryPage(url, base = activeGalleryQueueUrl()) {
    if (!url) return false;
    try {
      const currentPrefix = galleryPrefixFromUrl(base || location.href);
      const candidatePrefix = galleryPrefixFromUrl(url);
      return !!currentPrefix && currentPrefix === candidatePrefix && !!pageNumberFromUrl(url);
    } catch {
      return false;
    }
  }

  function galleryPrefixFromUrl(url) {
    try {
      const photo = xchinaPhotoInfo(url);
      if (photo) return photo.prefix;
      const parsed = new URL(url, location.href);
      if (/zttaotu\.com$/i.test(parsed.hostname) && ZTTAOTU_PAGE_RE.test(parsed.pathname)) {
        return new URL(parsed.pathname.replace(/(?:_\d+)?\.html$/i, ""), parsed.origin).href;
      }
      if (PAGE_RE.test(parsed.pathname)) {
        return new URL(parsed.pathname.replace(/\/\d+\.html$/i, "/"), parsed.origin).href;
      }
      if (GALLERY_ROOT_RE.test(parsed.pathname)) {
        return new URL(parsed.pathname.replace(/\.html$/i, "/"), parsed.origin).href;
      }
    } catch {
      return "";
    }
    return "";
  }

  function pageNumberFromUrl(url) {
    try {
      const photo = xchinaPhotoInfo(url);
      if (photo) return photo.page;
      const parsed = new URL(url, location.href);
      const zttaotuMatch = parsed.pathname.match(ZTTAOTU_PAGE_RE);
      if (zttaotuMatch) return Number(zttaotuMatch[2] || 1);
      const pageMatch = parsed.pathname.match(PAGE_RE);
      if (pageMatch) return Number(pageMatch[1]);
      return GALLERY_ROOT_RE.test(parsed.pathname) ? 1 : 0;
    } catch {
      return 0;
    }
  }

  function sortedPageUrls() {
    return [...state.pageUrls].sort((a, b) => {
      return pageNumberFromUrl(a) - pageNumberFromUrl(b);
    });
  }

  function galleryPageUrlFromPrefix(prefixUrl, pageNumber) {
    try {
      const parsed = new URL(prefixUrl, location.href);
      const photo = xchinaPhotoInfo(prefixUrl);
      if (photo && !photo.legacy) {
        if (pageNumber > 1) parsed.searchParams.set("page", String(pageNumber));
        return parsed.href;
      }
      if (/zttaotu\.com$/i.test(parsed.hostname)) {
        return `${parsed.href}${pageNumber === 1 ? "" : `_${pageNumber}`}.html`;
      }
      return new URL(`${pageNumber}.html`, parsed.href).href;
    } catch {
      return "";
    }
  }

  async function fetchRemainingPages(limit = GALLERY_FETCH_BATCH, force = false) {
    if (state.parkFeed) return loadParkPage(state.parkFeed, force);
    const generation = state.collectionGeneration;
    const signal = state.collectionController.signal;
    const isCurrent = () => generation === state.collectionGeneration && !signal.aborted;
    const activeUrl = activeGalleryQueueUrl();
    if (!isPhotoGalleryPage(activeUrl)) {
      updateStatus("当前页模式");
      return;
    }
    if (state.fetching) return;
    const now = Date.now();
    if (!force && now - state.lastGalleryFetchAt < 900) return;
    state.lastGalleryFetchAt = now;
    const maxBatch = isKnownGalleryUrl(activeUrl)
      ? SITE_ALBUM_FETCH_BATCH
      : isZttaotuUrl(activeUrl) ? Math.max(GALLERY_FETCH_BATCH, state.pageUrls.size) : GALLERY_FETCH_BATCH;
    limit = Math.max(1, Math.min(maxBatch, limit));
    state.fetching = true;

    function validatePageDoc(doc, url) {
      const html = doc.documentElement?.innerHTML || "";
      // The analytics beacon also contains "cloudflare" on normal pages.
      if (/正在进行安全验证|cf-browser-verification|<title[^>]*>\s*Just a moment|\b_cf_chl_opt\s*=/i.test(html)) throw new Error("security page");
      let albumPage = null;
      if (isXchinaPhotoUrl(url)) {
        const previews = new Map();
        const urls = siteAlbumDirectImageCandidates(doc, url, previews);
        if (!urls.length) throw new Error("未读取到本套图图片");
        albumPage = { urls, previews };
      }
      doc.documentElement.dataset.xivBase = url;
      return { doc, albumPage };
    }

    async function fetchPageDoc(url) {
      let lastError = "";
      try {
        const requestController = new AbortController();
        const abort = () => requestController.abort();
        signal.addEventListener("abort", abort, { once: true });
        const timeout = setTimeout(abort, 25000);
        let res;
        try {
          res = await fetch(url, { credentials: "include", cache: "no-store", referrer: activeUrl, signal: requestController.signal });
          if (res.ok) {
            const html = await res.text();
            if (!isCurrent()) throw new DOMException("Collection changed", "AbortError");
            const doc = new DOMParser().parseFromString(html, "text/html");
            return validatePageDoc(doc, url);
          }
        } finally {
          clearTimeout(timeout);
          signal.removeEventListener("abort", abort);
        }
        lastError = `HTTP ${res.status}`;
      } catch (error) {
        if (!isCurrent()) throw error;
        lastError = String(error?.message || error);
      }
      if (isKnownGalleryUrl(url)) {
        try {
          const doc = await fetchSameOriginDocumentViaFrame(url, 22000, signal);
          return validatePageDoc(doc, url);
        } catch (error) {
          lastError = `${lastError || "fetch failed"}; frame ${String(error?.message || error)}`;
        }
      }
      throw new Error(lastError || "fetch failed");
    }

    try {
      let loaded = 0;
      let claimed = 0;
      const nextPage = () => {
        if (!isCurrent()) return "";
        if (claimed >= limit) return "";
        const url = sortedPageUrls().find((candidate) => {
          const failure = state.failedPages.get(candidate);
          return !state.fetchedPages.has(candidate) && !state.pendingPages.has(candidate) && !samePageUrl(candidate, activeUrl)
            && (!failure || (failure.attempts < 3 && (force || Date.now() >= failure.retryAt)));
        });
        if (!url) return "";
        state.pendingPages.add(url);
        claimed += 1;
        return url;
      };
      const worker = async () => {
        while (true) {
          const url = nextPage();
          if (!url) break;
          updateStatus(`加载分页 ${loaded + 1}/${state.pageUrls.size}`);
          try {
            const { doc, albumPage } = await fetchPageDoc(url);
            if (!isCurrent()) return;
            collectFromDocument(doc, url, albumPage);
            state.fetchedPages.add(url);
            state.failedPages.delete(url);
            state.galleryFailureCount = state.failedPages.size;
          } catch (error) {
            if (!isCurrent()) return;
            const attempts = (state.failedPages.get(url)?.attempts || 0) + 1;
            state.failedPages.set(url, { attempts, retryAt: Date.now() + attempts * 1000 });
            state.galleryFailureCount = state.failedPages.size;
            debugLog("分页加载异常", { url, error: String(error?.message || error) });
            updateStatus(`分页异常：${String(error?.message || error).slice(0, 36)}`);
          } finally {
            if (isCurrent()) state.pendingPages.delete(url);
            loaded += 1;
            if (isKnownGalleryUrl(activeUrl)) await sleep(isXchinaPhotoUrl(activeUrl) ? 1100 : 160);
          }
        }
      };
      const workers = isXchinaPhotoUrl(activeUrl) ? 1 : Math.min(2, Math.max(1, limit));
      await Promise.all(Array.from({ length: workers }, worker));
    } finally {
      if (!isCurrent()) return;
      state.fetching = false;
      const hasMore = sortedPageUrls().some((url) => !state.fetchedPages.has(url) && !samePageUrl(url, activeUrl));
      if (hasMore && state.active) {
        updateStatus(state.galleryFailureCount
          ? `已收集 ${state.images.length} 张，失败 ${state.galleryFailureCount} 页`
          : `已收集 ${state.images.length} 张，继续滚动加载`);
      } else {
        updateStatus(state.galleryFailureCount ? `就绪，失败 ${state.galleryFailureCount} 页` : "就绪");
      }
      // A short/filtered page may not produce another scroll event at the end.
      if (hasMore && state.active && isXchinaPhotoUrl(activeUrl)) {
        clearTimeout(state.galleryContinueTimer);
        state.galleryContinueTimer = setTimeout(() => {
          if (!isCurrent() || !state.active || !state.stage) return;
          const nearBottom = state.stage.scrollTop + state.stage.clientHeight > state.stage.scrollHeight - 1800;
          const retryable = sortedPageUrls().some(url => {
            const failure = state.failedPages.get(url);
            return !state.fetchedPages.has(url) && !samePageUrl(url, activeUrl) && (!failure || failure.attempts < 3);
          });
          if (nearBottom && retryable) fetchRemainingPages(galleryFetchLimit());
        }, 1100);
      }
    }
  }

  function clampLaunchPosition(x, y) {
    const width = state.launch?.offsetWidth || 48;
    const height = state.launch?.offsetHeight || 48;
    const margin = 8;
    return {
      x: Math.max(margin, Math.min(window.innerWidth - width - margin, Math.round(x))),
      y: Math.max(margin, Math.min(window.innerHeight - height - margin, Math.round(y)))
    };
  }

  function applyLaunchSettings() {
    if (!state.launch || !state.settings) return;
    state.launch.dataset.compact = state.settings.launchCompact ? "true" : "false";
    const hasPosition = Number(state.settings.launchX) > 0 || Number(state.settings.launchY) > 0;
    state.launch.dataset.pinned = hasPosition ? "true" : "false";
    if (!hasPosition) {
      state.launch.style.left = "";
      state.launch.style.top = "";
      return;
    }
    const pos = clampLaunchPosition(Number(state.settings.launchX || 0), Number(state.settings.launchY || 0));
    state.launch.style.left = `${pos.x}px`;
    state.launch.style.top = `${pos.y}px`;
  }

  function onLaunchPointerDown(event) {
    if (event.button !== 0) return;
    claimEvent(event);
    event.preventDefault();
    const rect = state.launch.getBoundingClientRect();
    state.launchDrag = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top,
      moved: false
    };
    state.launch.dataset.dragging = "true";
    state.launch.setPointerCapture?.(event.pointerId);
  }

  function onLaunchPointerMove(event) {
    const drag = state.launchDrag;
    if (!drag || drag.id !== event.pointerId) return;
    claimEvent(event);
    event.preventDefault();
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
    const pos = clampLaunchPosition(drag.left + dx, drag.top + dy);
    state.launch.dataset.pinned = "true";
    state.launch.style.left = `${pos.x}px`;
    state.launch.style.top = `${pos.y}px`;
  }

  function endLaunchDrag(event) {
    const drag = state.launchDrag;
    if (!drag || drag.id !== event.pointerId) return;
    claimEvent(event);
    event.preventDefault();
    state.launch.releasePointerCapture?.(event.pointerId);
    state.launch.dataset.dragging = "false";
    state.launchDrag = null;
    if (!drag.moved) return;
    state.launch.dataset.dragged = "true";
    const rect = state.launch.getBoundingClientRect();
    const pos = clampLaunchPosition(rect.left, rect.top);
    saveSettings({ launchX: pos.x, launchY: pos.y });
  }

  function closePanels(except = "") {
    [state.settingsPanel, state.diagnosticsPanel, state.galleryQueuePanel].forEach((panel) => {
      if (!panel) return;
      if (panel.dataset.panel === except) return;
      panel.dataset.open = "false";
    });
  }

  function toggleSettingsPanel() {
    const open = state.settingsPanel?.dataset.open === "true";
    closePanels(open ? "" : "settings");
    if (state.settingsPanel) state.settingsPanel.dataset.open = open ? "false" : "true";
    syncSettingsPanel();
  }

  function toggleDiagnosticsPanel() {
    const open = state.diagnosticsPanel?.dataset.open === "true";
    closePanels(open ? "" : "diagnostics");
    if (state.diagnosticsPanel) {
      state.diagnosticsPanel.dataset.open = open ? "false" : "true";
      const pre = state.diagnosticsPanel.querySelector("pre");
      if (pre) pre.textContent = diagnosticsText();
    }
  }

  function syncSettingsPanel() {
    if (!state.settingsPanel || !state.settings) return;
    state.settingsPanel.querySelectorAll("[data-setting]").forEach((control) => {
      const key = control.dataset.setting;
      if (control.type === "checkbox") control.checked = !!state.settings[key];
      else control.value = String(state.settings[key] ?? "");
    });
  }

  function onSettingsControlChange(event) {
    const control = event.currentTarget;
    const key = control.dataset.setting;
    const value = control.type === "checkbox" ? control.checked : control.value;
    setSetting(key, value);
    updateStatus("设置已保存");
  }

  function diagnosticsText() {
    const imageCount = state.images.filter((url) => !isVideoUrl(url)).length;
    const videoCount = state.images.filter(isVideoUrl).length;
    const pendingPages = sortedPageUrls().filter((url) => !state.fetchedPages.has(url) && url !== location.href).length;
    const lines = [
      `页面：${location.href}`,
      `站点模式：${isGenericX810114Page() ? "x810114" : isKnownGalleryUrl() ? "已适配套图" : isPhotoGalleryPage() ? "通用套图" : "通用页面"}`,
      `媒体：${state.images.length} 个（图片 ${imageCount}，视频 ${videoCount}）`,
      `已渲染：${state.renderedKeys.size} 个`,
      `分页：发现 ${state.pageUrls.size} 页，已取 ${state.fetchedPages.size} 页，待取 ${pendingPages} 页，失败 ${state.galleryFailureCount} 页`,
      `收藏：${state.favoriteKeys.size} 个`,
      `过滤/去重：${state.rejectedCount} 个`,
      `入口：${state.settings?.launchCompact ? "圆形图标" : "图标文字"}，坐标 ${Math.round(state.settings?.launchX || 0)}, ${Math.round(state.settings?.launchY || 0)}`,
      `设置：列数 ${state.columns}，主题 ${state.settings?.theme || "system"}，自动滚动速度 ${state.autoScrollSpeed}，自动全屏 ${state.settings?.autoFullscreen ? "开" : "关"}，视频预览 ${state.settings?.videoPreview ? "开" : "关"}`
    ];
    return lines.join("\n");
  }

  const PAGE_BOOKMARKS_KEY = "flowlens-page-bookmarks-v1";
  const PAGE_BOOKMARKS_LIMIT = 300;

  function normalizePageBookmarkUrl(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      parsed.hash = "";
      return parsed.href;
    } catch {
      return String(url || "").split("#")[0];
    }
  }

  function pageBookmarkHost(url) {
    try { return new URL(url, location.href).hostname; } catch { return ""; }
  }

  function parsePageBookmarks(value) {
    try {
      const parsed = typeof value === "string" ? JSON.parse(value) : value;
      return Array.isArray(parsed) ? parsed.filter((item) => item?.url) : [];
    } catch {
      return [];
    }
  }

  async function readPageBookmarks() {
    try {
      if (typeof GM_getValue === "function") {
        return parsePageBookmarks(await GM_getValue(PAGE_BOOKMARKS_KEY, "[]"));
      }
    } catch {}
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const result = await chrome.storage.local.get(PAGE_BOOKMARKS_KEY);
        return parsePageBookmarks(result?.[PAGE_BOOKMARKS_KEY]);
      }
    } catch {}
    try { return parsePageBookmarks(localStorage.getItem(PAGE_BOOKMARKS_KEY)); } catch { return []; }
  }

  async function writePageBookmarks(items) {
    const clean = items.slice(0, PAGE_BOOKMARKS_LIMIT);
    const value = JSON.stringify(clean);
    let stored = false;
    try {
      if (typeof GM_setValue === "function") {
        await GM_setValue(PAGE_BOOKMARKS_KEY, value);
        stored = true;
      }
    } catch {}
    if (!stored) {
      try {
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          await chrome.storage.local.set({ [PAGE_BOOKMARKS_KEY]: clean });
          stored = true;
        }
      } catch {}
    }
    if (!stored) {
      try { localStorage.setItem(PAGE_BOOKMARKS_KEY, value); } catch {}
    }
    window.dispatchEvent(new CustomEvent("flowlens:bookmarks-changed", { detail: { items: clean } }));
    return clean;
  }

  function currentPageBookmarkCover() {
    const node = document.querySelector('meta[property="og:image"], meta[name="twitter:image"], #xiv-root .xiv-tile img[src], img[src]');
    const raw = node?.getAttribute?.("content") || node?.getAttribute?.("src") || "";
    try { return raw ? new URL(raw, location.href).href : ""; } catch { return ""; }
  }

  async function syncPageBookmarkControls() {
    const button = state.root?.querySelector('[data-xiv="page-bookmark-toggle"]');
    if (!button) return;
    const currentUrl = normalizePageBookmarkUrl();
    const saved = (await readPageBookmarks()).some((item) => normalizePageBookmarkUrl(item.url) === currentUrl);
    button.dataset.saved = saved ? "true" : "false";
    button.textContent = saved ? "已收藏本页" : "收藏本页";
  }

  async function togglePageBookmarkFromCore() {
    const currentUrl = normalizePageBookmarkUrl();
    const bookmarks = await readPageBookmarks();
    const existing = bookmarks.some((item) => normalizePageBookmarkUrl(item.url) === currentUrl);
    const next = existing
      ? bookmarks.filter((item) => normalizePageBookmarkUrl(item.url) !== currentUrl)
      : [{
          url: currentUrl,
          title: (document.title || pageBookmarkHost(currentUrl) || "未命名页面").replace(/\s+/g, " ").trim(),
          host: pageBookmarkHost(currentUrl),
          cover: currentPageBookmarkCover(),
          mediaCount: state.grid?.querySelectorAll(".xiv-tile").length || 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }, ...bookmarks];
    await writePageBookmarks(next);
    await syncPageBookmarkControls();
    updateStatus(existing ? "已取消收藏当前页面" : "已收藏当前页面");
  }

  function ensureUi() {
    if (state.root) return;
    if (!state.settings) loadSettings();
    loadExtensionSettings();

    const style = document.createElement("style");
    style.textContent = css;
    document.documentElement.appendChild(style);

    state.launch = document.createElement("button");
    state.launch.id = "xiv-launch";
    state.launch.type = "button";
    state.launch.dataset.site = isGenericX810114Page() ? "x810114" : "";
    state.launch.title = "打开瀑光 FlowLens (G)";
    state.launch.innerHTML = `${icons.grid}<span>瀑光</span>`;
    ["pointerdown", "mousedown", "mouseup", "touchstart", "touchend"].forEach((type) => {
      state.launch.addEventListener(type, (event) => event.stopPropagation());
    });
    state.launch.addEventListener("click", (event) => {
      claimEvent(event);
      if (state.launch.dataset.dragged === "true") {
        state.launch.dataset.dragged = "false";
        return;
      }
      openViewer();
    });
    state.launch.addEventListener("pointerdown", onLaunchPointerDown);
    state.launch.addEventListener("pointermove", onLaunchPointerMove);
    state.launch.addEventListener("pointerup", endLaunchDrag);
    state.launch.addEventListener("pointercancel", endLaunchDrag);
    window.addEventListener("pointermove", onLaunchPointerMove, true);
    window.addEventListener("pointerup", endLaunchDrag, true);
    window.addEventListener("pointercancel", endLaunchDrag, true);
    window.addEventListener("flowlens:settings-sync", applySyncedSettings);
    document.documentElement.appendChild(state.launch);
    applyLaunchSettings();

    state.root = document.createElement("div");
    state.root.id = "xiv-root";
    state.root.innerHTML = `
      <div id="xiv-stage"><div id="xiv-grid"></div></div>
      <div id="xiv-topbar">
        <div class="xiv-pill"><span id="xiv-counter">0 张</span><span id="xiv-status">就绪</span></div>
        <div class="xiv-actions">
          <select class="xiv-select" data-xiv="filter" title="筛选媒体">
            <option value="all">全部</option>
            <option value="image">图片</option>
            <option value="video">视频</option>
          </select>
          <button class="xiv-btn" type="button" data-xiv="less" title="减少列数">${icons.gridPlus}<span>减少列数</span></button>
          <button class="xiv-btn" type="button" data-xiv="more" title="增加列数">${icons.gridMinus}<span>增加列数</span></button>
          <button class="xiv-btn" type="button" data-xiv="theme" title="切换主题">${icons.theme}<span>主题</span></button>
          <button class="xiv-btn" type="button" data-xiv="full" title="全屏">${icons.fullscreen}<span>全屏</span></button>
          <button class="xiv-btn" type="button" data-xiv="favzip" title="下载收藏 ZIP">${icons.heart}<span>收藏</span></button>
          <button class="xiv-btn" type="button" data-xiv="links" title="导出链接">${icons.link}<span>链接</span></button>
          <button class="xiv-btn" type="button" data-xiv="auto" title="自动滚动">${icons.play}<span>自动</span></button>
          <button class="xiv-btn" type="button" data-xiv="prev-set" title="上一组">${icons.prevSet}<span>上一组</span></button>
          <button class="xiv-btn" type="button" data-xiv="next-set" title="下一组">${icons.nextSet}<span>下一组</span></button>
          <button class="xiv-btn" type="button" data-xiv="queue-list" title="组列表">${icons.queueList}<span>组列表</span></button>
          <button class="xiv-btn" type="button" data-xiv="slower" title="减慢自动滚动">${icons.slow}<span>减速</span></button>
          <button class="xiv-btn" type="button" data-xiv="faster" title="加快自动滚动">${icons.fast}<span>加速</span></button>
          <button class="xiv-btn" type="button" data-xiv="top" title="回到顶部">${icons.top}<span>顶部</span></button>
          <button class="xiv-btn" type="button" data-xiv="diag" title="诊断">${icons.info}<span>诊断</span></button>
          <button class="xiv-btn" type="button" data-xiv="settings" title="设置">${icons.settings}<span>设置</span></button>
          <button class="xiv-btn xiv-btn-icon" type="button" data-xiv="close" title="关闭">${icons.close}</button>
        </div>
      </div>
      <div id="xiv-page-bookmarks-controls" aria-label="页面收藏">
        <button type="button" data-xiv="page-bookmark-toggle">收藏本页</button>
        <button type="button" data-xiv="page-bookmark-list">收藏列表</button>
      </div>
      <div class="xiv-panel" data-panel="settings">
        <h3>瀑光设置</h3>
        <button type="button" class="xiv-download-zip" data-xiv="download" title="下载当前组的全部媒体（D）">
          ${icons.download}<span>下载本组 ZIP</span><kbd>D</kbd>
        </button>
        <label class="xiv-setting-row"><span>入口缩成圆形图标</span><input type="checkbox" data-setting="launchCompact"></label>
        <label class="xiv-setting-row"><span>打开时自动全屏</span><input type="checkbox" data-setting="autoFullscreen"></label>
        <label class="xiv-setting-row"><span>网格视频预览</span><input type="checkbox" data-setting="videoPreview"></label>
        <label class="xiv-setting-row"><span>主题</span><select class="xiv-select" data-setting="theme"><option value="system">跟随系统</option><option value="dark">深色</option><option value="light">浅色</option></select></label>
        <small>入口可以直接拖动，位置会保存。设置会自动保存，刷新网页后完全生效。</small>
      </div>
      <div class="xiv-panel xiv-diagnostics" data-panel="diagnostics">
        <h3>诊断报告</h3>
        <pre></pre>
      </div>
      <div class="xiv-panel xiv-queue-panel" data-panel="queue" aria-label="组列表">
        <div class="xiv-queue-head"><h3>后续组</h3><span class="xiv-queue-count">0 组</span></div>
        <div class="xiv-queue-list"></div>
      </div>
      <div id="xiv-lightbox"><img alt=""></div>
    `;
    document.documentElement.appendChild(state.root);
    ["pointerdown", "mousedown", "mouseup", "touchstart", "touchend", "click", "dblclick", "contextmenu"].forEach((type) => {
      state.root.addEventListener(type, (event) => event.stopPropagation());
    });

    state.stage = state.root.querySelector("#xiv-stage");
    state.grid = state.root.querySelector("#xiv-grid");
    state.lightbox = state.root.querySelector("#xiv-lightbox");
    state.counter = state.root.querySelector("#xiv-counter");
    state.status = state.root.querySelector("#xiv-status");
    state.settingsPanel = state.root.querySelector('[data-panel="settings"]');
    state.diagnosticsPanel = state.root.querySelector('[data-panel="diagnostics"]');
    state.galleryQueuePanel = state.root.querySelector('[data-panel="queue"]');
    if (isGenericX810114Page()) {
      state.xProfiles = createXProfileLoader();
      const button = state.root.querySelector('[data-xiv="queue-list"]');
      button.innerHTML = icons.creators;
      button.classList.add("xd-switch");
      button.title = "切换博主 · 搜索标签";
      button.setAttribute("aria-label", button.title);
      // Host profile chips are passive spans. Ignore the site's tag editor.
      const selector = '#root span[title^="权重:"]';
      style.textContent += selector + '{cursor:pointer}' + selector + ':hover{text-decoration:underline}';
      document.addEventListener("click", event => {
        if (state.active || event.defaultPrevented || !event.isTrusted || !isGenericX810114Page()) return;
        const chip = event.target?.closest?.(selector);
        const tag = chip?.textContent?.trim();
        if (!tag || chip.closest("button, a, [role=dialog]")) return;
        void openViewer();
        if (state.active) toggleGalleryQueuePanel(tag);
      }, true);
    }

    state.root.querySelector('[data-xiv="close"]').addEventListener("click", closeViewer);
    state.root.querySelector('[data-xiv="filter"]').addEventListener("change", (event) => setMediaFilter(event.target.value));
    state.root.querySelector('[data-xiv="less"]').addEventListener("click", () => setColumns(state.columns - 1));
    state.root.querySelector('[data-xiv="more"]').addEventListener("click", () => setColumns(state.columns + 1));
    state.root.querySelector('[data-xiv="theme"]').addEventListener("click", toggleTheme);
    state.root.querySelector('[data-xiv="full"]').addEventListener("click", toggleFullscreen);
    state.root.querySelector('[data-xiv="download"]').addEventListener("click", () => {
      closePanels();
      void downloadZip();
    });
    state.root.querySelector('[data-xiv="favzip"]').addEventListener("click", () => downloadZip("favorites"));
    state.root.querySelector('[data-xiv="links"]').addEventListener("click", exportLinks);
    state.root.querySelector('[data-xiv="auto"]').addEventListener("click", toggleAutoScroll);
    state.root.querySelector('[data-xiv="prev-set"]').addEventListener("click", () => navigateGalleryQueue(-1));
    state.root.querySelector('[data-xiv="next-set"]').addEventListener("click", () => navigateGalleryQueue(1));
    state.root.querySelector('[data-xiv="queue-list"]').addEventListener("click", () => toggleGalleryQueuePanel());
    state.galleryQueuePanel.addEventListener("click", (event) => {
      const item = event.target?.closest?.(".xiv-queue-item[data-queue-index]");
      if (item) void jumpToGalleryQueueIndex(item.dataset.queueIndex);
    });
    state.root.querySelector('[data-xiv="slower"]').addEventListener("click", () => setAutoScrollSpeed(state.autoScrollSpeed - 1));
    state.root.querySelector('[data-xiv="faster"]').addEventListener("click", () => setAutoScrollSpeed(state.autoScrollSpeed + 1));
    state.root.querySelector('[data-xiv="top"]').addEventListener("click", () => state.stage.scrollTo({ top: 0, behavior: "smooth" }));
    state.root.querySelector('[data-xiv="diag"]').addEventListener("click", toggleDiagnosticsPanel);
    state.root.querySelector('[data-xiv="settings"]').addEventListener("click", toggleSettingsPanel);
    state.root.querySelector('[data-xiv="page-bookmark-toggle"]').addEventListener("click", () => {
      void togglePageBookmarkFromCore();
    });
    state.root.querySelector('[data-xiv="page-bookmark-list"]').addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("flowlens:bookmark-list"));
    });
    state.root.querySelectorAll("[data-setting]").forEach((control) => {
      control.addEventListener("change", onSettingsControlChange);
    });
    state.stage.addEventListener("scroll", onScroll, { passive: true });
    state.stage.addEventListener("wheel", event => {
      cancelViewerPositionRestoreForUser(event);
      // At the hard bottom the browser emits wheel events but no more scroll events.
      if (event.deltaY > 0 && state.parkFeed?.failures >= 3) void loadParkPage(state.parkFeed, true);
    }, { passive: true });
    state.stage.addEventListener("touchstart", cancelViewerPositionRestoreForUser, { passive: true });
    state.stage.addEventListener("pointerdown", cancelViewerPositionRestoreForUser, { passive: true });
    state.stage.addEventListener("click", onStageCaptureClick, true);
    if (location.hostname === "x.810114.xyz" || location.hostname === "flj-park.com") {
      state.grid.addEventListener("pointerover", queueGridVideoIntent);
      if (state.xProfiles) state.grid.addEventListener("pointerdown", queueGridVideoIntent, { passive: true });
      state.grid.addEventListener("pointerout", event => {
        const tile = state.gridVideoIntent?.tile;
        if (!tile || tile.contains(event.relatedTarget)) return;
        if (!state.xProfiles) return clearGridVideoIntent();
        state.gridVideoIntent.pointed = false;
        scheduleTileMediaReconcile(120);
      });
    }
    state.stage.addEventListener("pointerdown", onStagePointerDown);
    state.stage.addEventListener("pointermove", onStagePointerMove);
    state.stage.addEventListener("pointerup", endStageSwipe);
    state.stage.addEventListener("pointercancel", endStageSwipe);
    state.lightbox.addEventListener("click", onLightboxClick);
    state.lightbox.addEventListener("wheel", onLightboxWheel, { passive: false });
    state.lightbox.addEventListener("pointerdown", onLightboxPointerDown);
    state.lightbox.addEventListener("pointermove", onLightboxPointerMove);
    state.lightbox.addEventListener("pointerup", endLightboxDrag);
    state.lightbox.addEventListener("pointercancel", endLightboxDrag);
    window.addEventListener("click", onLightboxClick, true);
    window.addEventListener("wheel", onLightboxWheel, { capture: true, passive: false });
    window.addEventListener("message", onVideoFrameMessage);
    window.addEventListener("keydown", onKeydown, true);
    window.addEventListener("keyup", onKeyRelease, true);
    window.addEventListener("keypress", onKeyRelease, true);
    window.addEventListener("beforeunload", saveViewerPosition);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        stopAlbumGridLoads();
        videoSourceRequests.get(state.lightboxVideoPlayer?.video)?.backup?.cancel();
        clearVideoPreloads();
        clearVideoTransition();
        saveViewerPosition();
        cancelAnimationFrame(state.renderFrame);
        state.renderFrame = 0;
      } else {
        scheduleRenderQueue();
        scheduleTileMediaReconcile();
        pumpVideoPreviewQueue();
        if (state.lightbox?.dataset.active === "true") scheduleLightboxMediaPreload();
      }
    });
    state.root.addEventListener("pointerdown", (event) => {
      const queueOpen = state.galleryQueuePanel?.dataset.open === "true";
      if (!queueOpen) return;
      if (event.target?.closest?.('[data-panel="queue"], [data-xiv="queue-list"]')) return;
      if (state.galleryQueuePanel) state.galleryQueuePanel.dataset.open = "false";
    });
    watchSystemTheme();
    syncSettingsPanel();
    void syncPageBookmarkControls();
    setColumns(state.columns, false);
    refreshGalleryQueue();
    startGalleryQueueObserver();
  }

  function watchSystemTheme() {
    try {
      const query = window.matchMedia?.("(prefers-color-scheme: dark)");
      query?.addEventListener?.("change", () => {
        if (state.themeManual) return;
        state.theme = systemTheme();
        if (state.root) state.root.dataset.theme = state.theme;
      });
    } catch {
      // Theme following is best-effort on older mobile browsers.
    }
  }

  function renderImages() {
    if (!state.grid) return;
    let queued = 0;
    // Collection growth is append-only; rejection rewinds this cursor and
    // collection reset clears it. Quality upgrades update their existing tile.
    for (let i = Math.min(state.renderScanIndex || 0, state.images.length); i < state.images.length; i += 1) {
      const url = state.images[i];
      const key = keyForUrl(url);
      if (state.renderedKeys.has(key)) continue;
      state.renderedKeys.add(key);
      state.renderQueue.push({ url, index: i, key });
      queued += 1;
    }
    state.renderScanIndex = state.images.length;
    if (queued) scheduleRenderQueue();
    updateCounter();
    scheduleRestoreViewerPosition();
  }

  function scheduleRenderQueue() {
    if (state.renderFrame || !state.renderQueue.length) return;
    if (document.visibilityState === "hidden") return;
    if (state.lightbox?.dataset.active === "true") return;
    state.renderFrame = requestAnimationFrame(processRenderQueue);
  }

  function processRenderQueue() {
    state.renderFrame = 0;
    if (!state.grid || !state.renderQueue.length) return;
    if (document.visibilityState === "hidden") return;
    if (state.lightbox?.dataset.active === "true") return;
    const fragment = document.createDocumentFragment();
    const start = performance.now();
    let created = 0;
    const maxBatch = state.renderStartedAt ? state.renderBatchSize : Math.max(10, Math.min(24, state.renderBatchSize + 6));
    if (!state.renderStartedAt) state.renderStartedAt = Date.now();

    while (state.renderQueue.length && created < maxBatch && performance.now() - start < 5) {
      const item = state.renderQueue.shift();
      const index = Math.max(0, Math.min(state.images.length - 1, item.index));
      const url = state.images[index] || item.url;
      const key = keyForUrl(url) || item.key;
      const tile = document.createElement("div");
      tile.className = "xiv-tile";
      tile.tabIndex = 0;
      tile.role = "button";
      tile.dataset.index = String(index);
      tile.dataset.url = url;
      tile.dataset.urlKey = key;
      tile.hidden = !mediaMatchesFilter(url);
      const media = !tile.hidden && (index < (state.xProfiles ? Math.max(6, state.columns * 2) : 18) || typeof IntersectionObserver !== "function")
        ? createTileMedia(url, index)
        : createTileMediaPlaceholder(url);
      tile.dataset.mediaMounted = media.className === "xiv-media-placeholder" ? "false" : "true";
      if (tile.dataset.mediaMounted === "true") tile.style.contentVisibility = "visible";
      if (media.tagName === "VIDEO") {
        media.controls = false;
      }
      const label = document.createElement("span");
      label.textContent = String(index + 1).padStart(2, "0");
      tile.append(media, label);
      if (isVideoUrl(url)) {
        const mark = document.createElement("i");
        mark.className = "xiv-video-mark";
        mark.setAttribute("aria-hidden", "true");
        tile.appendChild(mark);
      }
      tile.addEventListener("pointerdown", (event) => {
        tile.dataset.downX = String(event.clientX);
        tile.dataset.downY = String(event.clientY);
      });
      tile.addEventListener("click", (event) => {
        claimEvent(event);
        if (event.button !== 0) return;
        if (Date.now() < state.suppressLightboxUntil) return;
        const dx = Math.abs(event.clientX - Number(tile.dataset.downX || event.clientX));
        const dy = Math.abs(event.clientY - Number(tile.dataset.downY || event.clientY));
        if (dx > 8 || dy > 8) return;
        if (!state.autoScroll && Date.now() - state.lastStageScrollAt < 120 && (dx > 2 || dy > 2)) return;
        openSelectedTile(tile);
      });
      tile.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          claimEvent(event);
          if (Date.now() < state.suppressLightboxUntil) return;
          openSelectedTile(tile);
        }
      });
      fragment.appendChild(tile);
      created += 1;
    }
    if (fragment.childNodes.length) {
      const addedTiles = [...fragment.childNodes];
      ensureMasonryColumns();
      appendTilesToMasonry(addedTiles);
      observeDeferredImages(addedTiles);
      observeTileMedia(addedTiles);
    }
    updateCounter();
    if (state.renderQueue.length) {
      scheduleRenderQueue();
    } else {
      state.renderStartedAt = 0;
      scheduleRestoreViewerPosition();
      if (state.parkFeed && !state.parkFeed.done) scheduleTileMediaReconcile(0);
      window.dispatchEvent(new CustomEvent("flowlens:gallery-items-rendered"));
    }
  }

  function ensureImageLoadObserver() {
    if (state.imageLoadObserver || !state.stage || typeof IntersectionObserver !== "function") return;
    state.imageLoadObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = entry.target;
        img.loading = "eager";
        if (img.fetchPriority !== "high") img.fetchPriority = "auto";
        delete img.dataset.xivDeferredImage;
        state.imageLoadObserver?.unobserve(img);
      }
    }, { root: state.stage, rootMargin: "900px 0px", threshold: 0.01 });
  }

  function createTileMedia(url, index, priority = "") {
    return isVideoUrl(url) ? createVideoPreviewElement(url, index, priority) : createImageElement(url, index, priority);
  }

  function createTileMediaPlaceholder(url, ratio = initialMediaRatio(url, isVideoUrl(url) ? 16 / 9 : 0.72)) {
    const node = document.createElement("div");
    node.className = "xiv-media-placeholder";
    node.style.cssText = `display:block;width:100%;min-height:96px;max-height:82vh;background:transparent;aspect-ratio:${ratio}`;
    return node;
  }

  function setTileMediaMounted(tile, mounted, observedRect = null, priority = "auto") {
    if (!tile?.isConnected || (mounted && tile.hidden)) return;
    // Mounted cards already have a small bounded lifetime. Keep their paint and
    // image loading eager instead of stacking a second browser lazy-load gate.
    if (tile.style) tile.style.contentVisibility = mounted ? "visible" : "auto";
    if ((tile.dataset.mediaMounted === "true") === mounted) {
      if (mounted) {
        const img = tile.querySelector(":scope > img");
        if (img && img.loading !== "eager") img.loading = "eager";
        if (img && !img.complete && img.fetchPriority !== priority) img.fetchPriority = priority;
      }
      return;
    }
    const url = tile.dataset.url;
    if (mounted) {
      const placeholder = tile.querySelector(":scope > .xiv-media-placeholder");
      if (!placeholder) return;
      const media = createTileMedia(url, Number(tile.dataset.index), priority);
      placeholder.replaceWith(media);
      tile.dataset.mediaMounted = "true";
      if (media.tagName === "IMG") { media.loading = "eager"; state.imageLoadObserver?.unobserve(media); }
      return;
    }
    const media = tile.querySelector(":scope > img, :scope > video, :scope > iframe, :scope > .xiv-video-placeholder");
    if (!media) return;
    const rect = observedRect || media.getBoundingClientRect();
    const { width, height } = rect;
    const ratio = width > 0 && height > 0 ? width / height : initialMediaRatio(url, 0.72);
    const placeholder = createTileMediaPlaceholder(url, ratio);
    // Keep the occupied height exactly, including max-height constrained images.
    placeholder.style.maxHeight = "82vh";
    const video = media.tagName === "VIDEO" ? media : media.__flowLensPreviewVideo;
    if (video) cancelVideoPreview(video);
    state.imageLoadObserver?.unobserve(media);
    media.replaceWith(placeholder);
    if (media.tagName === "IMG") {
      media.onerror = null;
      media.removeAttribute("src");
      media.removeAttribute("srcset");
    }
    if (media.tagName === "IFRAME") { media.__flowLensPreviewVideo = null; media.srcdoc = ""; }
    tile.dataset.mediaMounted = "false";
  }

  function ensureTileMediaObserver() {
    if (state.tileMediaObserver || typeof IntersectionObserver !== "function") return;
    // Entries may describe an earlier scroll position. Only the live geometry
    // pass below decides which requests to keep, including directional preloads.
    state.tileMediaObserver = new IntersectionObserver(() => {
      if (state.active && document.visibilityState !== "hidden" && state.lightbox?.dataset.active !== "true") {
        scheduleTileMediaReconcile(24);
      }
    }, { root: state.stage, threshold: 0 });
  }

  function observeTileMedia(tiles = null) {
    ensureTileMediaObserver();
    if (!state.tileMediaObserver) return;
    (tiles || state.grid.querySelectorAll('.xiv-tile:not([data-media-observed])')).forEach(tile => {
      if (tile.dataset.mediaObserved) return;
      tile.dataset.mediaObserved = "true";
      if (tile.dataset.mediaMounted === "true") state.nearMediaTiles.add(tile);
      state.tileMediaObserver.observe(tile);
    });
    scheduleTileMediaReconcile();
  }

  function tileMediaRange() {
    const height = Math.max(1, state.stage.clientHeight);
    const connection = globalThis.navigator?.connection;
    const limited = connection?.saveData || /^(?:slow-)?2g$/.test(connection?.effectiveType || "");
    const compact = state.stage.clientWidth <= 820 || connection?.effectiveType === "3g";
    const velocity = Date.now() - state.lastStageScrollAt < 300 ? state.tileScrollVelocity || 0 : 0;
    const speed = Math.abs(velocity);
    // Reserve about 850 ms of travel. Bound both distance and number of
    // offscreen images so a scrollbar jump cannot start hundreds of requests.
    const ahead = limited ? Math.min(height, 800)
      : Math.min(5200, height * (compact ? 3.5 : 4.5), Math.max(1200, height * 1.9, speed * 850));
    const behind = limited ? 400 : Math.min(1200, Math.max(720, height));
    const videoAhead = state.xProfiles && state.settings?.videoPreview !== false && !limited
      ? Math.min(5600, Math.max(1800, height * (connection?.effectiveType === "3g" ? 2 : 4))) : 0;
    return {
      videoAhead,
      up: velocity < 0 ? ahead : behind,
      down: velocity < 0 ? behind : ahead,
      reverse: velocity < 0,
      fast: speed > 1.5,
      forwardLimit: limited ? 6 : connection?.effectiveType === "3g" ? 24 : compact ? 42 : 44,
      trailingLimit: limited ? 3 : 12,
      pageAhead: limited || velocity < 0 ? Math.max(900, height * 1.5) : Math.max(ahead, videoAhead) + height
    };
  }

  function scheduleTileMediaReconcile(delay = 64) {
    if (!state.active) return;
    const deadline = Date.now() + delay;
    if (state.tileMediaReconcileTimer) {
      if (state.tileMediaDeadline <= deadline) return;
      clearTimeout(state.tileMediaReconcileTimer);
    }
    state.tileMediaDeadline = deadline;
    state.tileMediaReconcileTimer = setTimeout(() => {
      state.tileMediaReconcileTimer = 0;
      reconcileTileMedia();
    }, delay);
  }

  function reconcileTileMedia() {
    if (!state.active || !state.stage || !state.grid || state.lightbox?.dataset.active === "true" || document.visibilityState === "hidden") return;
    if (state.parkFeed) void loadParkPage(state.parkFeed);
    const viewport = state.stage.getBoundingClientRect();
    if (state.tileScrollTop == null) state.tileScrollTop = state.stage.scrollTop;
    const range = tileMediaRange();
    const top = viewport.top - Math.max(range.up, range.reverse ? range.videoAhead : 0);
    const bottom = viewport.bottom + Math.max(range.down, range.reverse ? 0 : range.videoAhead);
    const columns = state.masonryColumns.filter(column => column.isConnected);
    const groups = columns.length ? columns.map(column => column.children)
      : [state.grid.querySelectorAll(".xiv-tile:not([hidden])")];
    const visible = [], forward = [], trailing = [];
    // Binary search each column without copying the entire gallery. Hidden
    // cards have no coordinates, so compare the next visible sibling instead.
    for (const tiles of groups) {
      let low = 0, high = tiles.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        let probe = mid;
        while (probe < high && tiles[probe].hidden) probe++;
        if (probe < high && tiles[probe].getBoundingClientRect().bottom < top) low = probe + 1;
        else high = mid;
      }
      for (let i = low; i < tiles.length; i++) {
        const tile = tiles[i];
        if (tile.hidden) continue;
        const rect = tile.getBoundingClientRect();
        if (rect.top > bottom) break;
        if (rect.width <= 0 || rect.height <= 0 || rect.bottom < top) continue;
        const above = rect.bottom <= viewport.top;
        const distance = Math.max(0, viewport.top - rect.bottom, rect.top - viewport.bottom);
        if (!distance) {
          visible.push({ tile, rect, mounted: true, priority: "high" });
          continue;
        }
        const url = tile.dataset.url;
        const ahead = above === range.reverse;
        const extra = distance > (above ? range.up : range.down);
        const video = isVideoUrl(url);
        if (extra && !video) continue;
        const frame = video && !state.posterByImage.has(keyForUrl(url)) && !state.previewPosterCache?.has(keyForUrl(url));
        if (frame && distance > (ahead && range.videoAhead || 1000)) continue;
        const priority = ahead && distance < 900 ? "auto" : "low";
        (ahead ? forward : trailing).push({ tile, rect, mounted: true, distance, priority, frame, extra });
      }
    }
    // Independent limits prevent rows crossing the back edge from repeatedly
    // evicting and re-requesting the last row of the forward buffer.
    const nearest = (a, b) => a.distance - b.distance;
    let frames = 0, extra = 0;
    const upcoming = forward.sort(nearest).filter(item => {
      if (range.videoAhead && item.frame && ++frames > 6) return false;
      return !item.extra || ++extra <= 12;
    }).slice(0, range.forwardLimit);
    const updates = visible.concat(upcoming,
      trailing.sort(nearest).slice(0, range.trailingLimit));
    const keep = new Set(updates.map(item => item.tile));
    const release = [];
    for (const tile of state.nearMediaTiles) {
      if (!keep.has(tile)) release.push({ tile, rect: tile.getBoundingClientRect() });
    }
    // Cancel obsolete work before requesting visible cards, then prefetch.
    for (const { tile, rect } of release) {
      state.nearMediaTiles.delete(tile);
      setTileMediaMounted(tile, false, rect);
    }
    for (const { tile, rect, priority } of updates) {
      state.nearMediaTiles.add(tile);
      setTileMediaMounted(tile, true, rect, priority);
    }
    if (state.xProfiles) planGridVideo(visible, upcoming, viewport, range);
    if (range.fast) {
      if (state.albumGridLoads?.size) stopAlbumGridLoads();
      scheduleTileMediaReconcile(320);
    } else if ((state.albumPreviews?.size || state.albumGridLoads?.size) && !isGenericX810114Page()) {
      upgradeVisibleAlbumTiles(visible, viewport);
    }
    pumpVideoPreviewQueue();
  }

  // Use the viewport measurements from reconciliation, not the much larger
  // mounting margin. Keep at most two original downloads behind the previews.
  function upgradeVisibleAlbumTiles(updates, viewport) {
    const visible = new Map();
    for (const { tile, mounted, rect } of updates) {
      if (!mounted || rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
      const url = tile.dataset.url;
      const preview = state.albumPreviews.get(url);
      if (!preview) continue;
      const img = tile.querySelector(":scope > img");
      if (img?.currentSrc === preview && img.naturalWidth && !img.dataset.albumFailed) visible.set(url, img);
    }
    for (const [url, job] of state.albumGridLoads) {
      if (visible.get(url) !== job.preview) releaseAlbumGridLoad(url, job);
    }
    for (const [url, preview] of visible) {
      if (state.albumGridLoads.size >= 2) break;
      if (state.albumGridLoads.has(url)) continue;
      const job = { preview, grid: true };
      state.albumGridLoads.set(url, job);
      const finish = (img) => {
        if (state.albumGridLoads.get(url) !== job) return;
        if (img && preview.isConnected && preview.closest(".xiv-tile")?.dataset.url === url) {
          img.dataset.albumOriginal = "true";
          preview.replaceWith(img);
          job.pending = null;
        } else {
          preview.dataset.albumFailed = "true";
        }
        releaseAlbumGridLoad(url, job);
        scheduleTileMediaReconcile();
      };
      loadAlbumOriginal(url, job, finish, () => finish(null));
    }
  }

  function releaseAlbumGridLoad(url, job, promote = false) {
    state.albumGridLoads.delete(url);
    clearTimeout(job.timer);
    const img = job.pending;
    job.pending = null;
    if (!img) return;
    img.onload = img.onerror = null;
    if (promote && img.src === url) {
      state.mediaPreloadCache.set(keyForUrl(url), { media: img, time: Date.now() });
    } else {
      img.removeAttribute("src");
    }
  }

  function stopAlbumGridLoads(target = "") {
    for (const [url, job] of state.albumGridLoads) releaseAlbumGridLoad(url, job, url === target);
  }

  function resumeTileMedia() {
    if (!state.active || state.lightbox?.dataset.active === "true") return;
    reconcileTileMedia();
  }

  function stopTileMediaObserver() {
    if (state.albumGridLoads?.size) stopAlbumGridLoads();
    clearTimeout(state.tileMediaReconcileTimer);
    state.tileMediaReconcileTimer = 0;
    state.tileMediaObserver?.disconnect();
    state.tileMediaObserver = null;
    state.tileScrollTop = null;
    state.tileScrollVelocity = 0;
    state.tileScrollPeakUntil = 0;
    if (state.xProfiles) {
      for (const tile of state.nearMediaTiles) {
        const img = tile.querySelector(":scope > img");
        if (!img || img.complete) continue;
        img.onerror = null;
        img.removeAttribute("src");
      }
    }
    state.nearMediaTiles.clear();
    state.grid?.querySelectorAll('video, .xiv-preview-frame').forEach(media => {
      const video = media.__flowLensPreviewVideo || (media.tagName === "VIDEO" ? media : null);
      if (video) cancelVideoPreview(video);
    });
  }

  function observeDeferredImages(tiles = null) {
    ensureImageLoadObserver();
    if (!state.imageLoadObserver) return;
    const images = tiles ? tiles.flatMap(tile => [...tile.querySelectorAll('img[data-xiv-deferred-image="true"]')])
      : state.grid?.querySelectorAll('img[data-xiv-deferred-image="true"]');
    images?.forEach((img) => {
      state.imageLoadObserver.observe(img);
    });
  }

  function useSimpleGridLayout() {
    return false;
  }

  function allTiles() {
    return [...(state.grid?.querySelectorAll(".xiv-tile") || [])]
      .sort((a, b) => Number(a.dataset.index || 0) - Number(b.dataset.index || 0));
  }

  function syncTileIndexes() {
    state.grid?.querySelectorAll(".xiv-tile").forEach((tile) => {
      const i = state.imageIndexByKey.get(tile.dataset.urlKey || keyForUrl(tile.dataset.url || ""));
      if (!Number.isInteger(i) || i < 0) return;
      if (tile.dataset.index !== String(i)) tile.dataset.index = String(i);
      const label = tile.querySelector("span");
      const text = String(i + 1).padStart(2, "0");
      if (label && label.textContent !== text) label.textContent = text;
    });
  }

  function setMediaFilter(value) {
    state.mediaFilter = ["image", "video"].includes(value) ? value : "all";
    const select = state.root?.querySelector('[data-xiv="filter"]');
    if (select && select.value !== state.mediaFilter) select.value = state.mediaFilter;
    try {
      localStorage.setItem("flowlens-media-filter-v1", state.mediaFilter);
    } catch {
      // Filter persistence is best-effort.
    }
    applyMediaFilter();
    if (state.stage) state.stage.scrollTop = 0;
    scheduleTileMediaReconcile(0);
    updateCounter();
  }

  function mediaMatchesFilter(url) {
    if (state.mediaFilter === "video") return isVideoUrl(url);
    if (state.mediaFilter === "image") return !isVideoUrl(url);
    return true;
  }

  function filteredImages() {
    return state.images.filter(mediaMatchesFilter);
  }

  function applyMediaFilter(candidates = null) {
    let changed = false;
    (candidates || allTiles()).forEach((tile) => {
      const blocked = tile.dataset.flDuplicate === "true" || tile.dataset.flFilteredOut === "true" || !!window.__flowLensMediaFilter?.reasonFor?.(tile.dataset.url, tile);
      const hidden = !mediaMatchesFilter(tile.dataset.url || "") || blocked;
      if (tile.hidden !== hidden) { tile.hidden = hidden; changed = true; }
      if (hidden && tile.dataset.mediaMounted === "true") setTileMediaMounted(tile, false);
      if (tile.style.display) tile.style.removeProperty("display");
    });
    if (changed) compactFilteredMasonry();
  }

  function compactFilteredMasonry() {
    if (!state.grid) return;
    const tiles = allTiles();
    ensureMasonryColumns();
    state.masonryColumnHeights = state.masonryColumns.map(() => 0);
    // Repack only when visibility changes. Ordinary loads keep stable cards.
    appendTilesToMasonry(tiles);
    scheduleTileMediaReconcile(0);
  }

  function rebuildMasonry() {
    if (!state.grid) return;
    const tiles = allTiles();
    tiles.forEach((tile) => { tile.dataset.estimatedHeight = ""; });
    state.grid.replaceChildren();
    state.masonryColumns = [];
    state.masonryColumnHeights = [];
    ensureMasonryColumns();
    appendTilesToMasonry(tiles);
    applyMediaFilter();
  }

  function ensureMasonryColumns() {
    if (!state.grid) return [];
    const count = Math.max(1, state.columns);
    if (state.masonryColumns.length === count && state.masonryColumns.every((column) => column.isConnected)) {
      return state.masonryColumns;
    }
    const tiles = allTiles();
    state.grid.replaceChildren();
    state.masonryColumns = Array.from({ length: count }, () => {
      const column = document.createElement("div");
      column.className = "xiv-masonry-column";
      state.grid.appendChild(column);
      return column;
    });
    state.masonryColumnHeights = new Array(count).fill(0);
    appendTilesToMasonry(tiles);
    return state.masonryColumns;
  }

  function appendTilesToMasonry(tiles) {
    if (!tiles.length) return;
    const columns = ensureMasonryColumns();
    if (state.masonryColumnHeights.length !== columns.length) {
      state.masonryColumnHeights = columns.map((column) => columnHeight(column));
    }
    const columnHeights = state.masonryColumnHeights;
    // Grid tracks have equal widths. For nearly level columns prefer reading
    // order. A large height difference still wins, so short columns catch up.
    const width = columns[0].clientWidth || 0;
    const gap = masonryGap();
    for (const tile of tiles) {
      const height = tile.hidden ? 0 : estimatedTileHeight(tile, columns[0], width, gap);
      // Keep the allowance within half the shorter edge of the next card.
      const tolerance = Math.max(0, Math.min(width, height - gap) / 2);
      const index = shortestColumnIndex(columnHeights, tolerance);
      columns[index].appendChild(tile);
      columnHeights[index] += height;
    }
  }

  function shortestColumnIndex(heights, tolerance = 0) {
    const lowest = Math.min(...heights);
    // Never place a second card while a column is empty.
    const limit = lowest === 0 ? 0 : lowest + tolerance;
    return heights.findIndex(height => height <= limit);
  }

  function columnHeight(column) {
    const width = column.clientWidth;
    const gap = masonryGap();
    return [...column.children].reduce((sum, tile) => sum + (tile.hidden ? 0 : estimatedTileHeight(tile, column, width, gap)), 0);
  }

  function estimatedTileHeight(tile, column, knownWidth = 0, knownGap = -1) {
    const cached = Number(tile.dataset.estimatedHeight || 0);
    if (cached > 20) return cached;
    const url = tile.dataset.url || "";
    const media = tile.querySelector("img, video, iframe, .xiv-media-placeholder");
    const naturalWidth = media?.naturalWidth || media?.videoWidth || 0;
    const naturalHeight = media?.naturalHeight || media?.videoHeight || 0;
    if (naturalWidth > 0 && naturalHeight > 0) {
      rememberMediaRatio(url, naturalWidth, naturalHeight);
    }
    const ratio = state.mediaRatioByImage.get(keyForUrl(url))
      || ratioFromStyle(media)
      || ratioFromSize(sizeFromUrl(url))
      || ratioFromSize(sizeFromUrl(media?.currentSrc || media?.src || ""))
      || 0;
    const columnWidth = knownWidth || column?.clientWidth || Math.max(160, Math.floor((state.stage?.clientWidth || window.innerWidth || 1000) / Math.max(1, state.columns)));
    const height = Math.max(96, Math.min(columnWidth / (ratio || 0.72), window.innerHeight * 0.82));
    const estimated = height + (knownGap >= 0 ? knownGap : masonryGap());
    // Let skipped content reserve its own height instead of a fixed 340px.
    // This does not set the height of the visible image or stretch the tile.
    tile.style.containIntrinsicHeight = height + "px";
    tile.dataset.estimatedHeight = String(estimated);
    return estimated;
  }

  function ratioFromSize(size) {
    return size?.width > 0 && size?.height > 0 ? size.width / size.height : 0;
  }

  function ratioFromStyle(media) {
    const raw = media?.style?.aspectRatio || "";
    if (/^\s*\d+(?:\.\d+)?\s*$/.test(raw)) return Number(raw);
    const match = raw.match(/^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/);
    if (!match) return 0;
    const width = Number(match[1]);
    const height = Number(match[2]);
    return width > 0 && height > 0 ? width / height : 0;
  }

  function masonryGap() {
    const raw = getComputedStyle(state.grid || document.documentElement).getPropertyValue("gap");
    const gap = Number.parseFloat(raw);
    return Number.isFinite(gap) ? gap : 10;
  }

  function layoutMasonry() {
    scheduleTileMediaReconcile();
    if (!state.grid) return;
    if (useSimpleGridLayout()) return;
    // Media loading must not detach every card: moving an iframe reloads its
    // document and decoding hundreds of images again makes scrolling stutter.
    if (state.masonryColumns.length === state.columns && state.masonryColumns.every(column => column.isConnected)) {
      const width = state.grid.clientWidth;
      if (state.lastMasonryWidth !== width) {
        state.grid.querySelectorAll('.xiv-tile[data-estimated-height]').forEach(tile => {
          if (tile.dataset.estimatedHeight) tile.dataset.estimatedHeight = "";
        });
        state.lastMasonryWidth = width;
      }
      state.masonryColumnHeights = state.masonryColumns.map(columnHeight);
      return;
    }
    withStageScrollPreserved(() => {
      const tiles = allTiles();
      tiles.forEach((tile) => { tile.dataset.estimatedHeight = ""; });
      state.grid.replaceChildren();
      state.masonryColumns = [];
      state.masonryColumnHeights = [];
      ensureMasonryColumns();
      appendTilesToMasonry(tiles);
    });
  }

  function withStageScrollPreserved(run) {
    const stage = state.stage;
    const scrollTop = stage?.scrollTop || 0;
    const scrollLeft = stage?.scrollLeft || 0;
    run();
    if (!stage) return;
    stage.scrollTop = scrollTop;
    stage.scrollLeft = scrollLeft;
    requestAnimationFrame(() => {
      stage.scrollTop = scrollTop;
      stage.scrollLeft = scrollLeft;
    });
  }

  function scheduleMasonryLayout() {
    if (!state.active) return;
    clearTimeout(state.masonryLayoutTimer);
    const scrolling = Date.now() - state.lastStageScrollAt < 220;
    const delay = state.renderQueue.length ? 700 : scrolling ? 520 : 240;
    state.masonryLayoutTimer = setTimeout(layoutMasonry, delay);
  }

  function openSelectedTile(tile) {
    const url = tile.dataset.url;
    if (!url || !tile.isConnected) return;
    let index = Number(tile.dataset.index);
    if (state.images[index] !== url) index = state.images.indexOf(url);
    if (index < 0) return;
    state.lightboxGestureToken = Date.now();
    openLightbox(index, 0, tile);
  }

  function onStageCaptureClick(event) {
    if (!isGenericX810114Page() || !state.active) return;
    const tile = event.target?.closest?.(".xiv-tile");
    if (!tile || !state.stage.contains(tile)) return;
    claimEvent(event);
    if (event.button !== 0) return;
    if (Date.now() < state.suppressLightboxUntil) return;
    const dx = Math.abs(event.clientX - Number(tile.dataset.downX || event.clientX));
    const dy = Math.abs(event.clientY - Number(tile.dataset.downY || event.clientY));
    if (dx > 8 || dy > 8) return;
    if (!state.autoScroll && Date.now() - state.lastStageScrollAt < 120 && (dx > 2 || dy > 2)) return;
    openSelectedTile(tile);
  }

  function positionStorageKey() {
    try {
      const parsed = new URL(activeGalleryQueueUrl());
      const code = parsed.searchParams.get("code");
      if (parsed.hostname === "flj-park.com" && /^[a-f0-9]{8}$/i.test(code || "")) {
        return "xiv-viewer-position:" + parsed.origin + "/?code=" + code.toUpperCase();
      }
      return `xiv-viewer-position:${parsed.origin}${parsed.pathname}`;
    } catch {
      return `xiv-viewer-position:${location.href.split("#")[0]}`;
    }
  }

  function firstVisibleTile() {
    if (!state.stage) return null;
    const stageRect = state.stage.getBoundingClientRect();
    let best = null;
    let bestDistance = Infinity;
    const candidates = state.tileMediaObserver ? [...state.nearMediaTiles] : allTiles();
    for (const tile of candidates) {
      if (!tile.isConnected || tile.hidden) continue;
      const rect = tile.getBoundingClientRect();
      if (rect.bottom < stageRect.top + 54) continue;
      const distance = Math.abs(rect.top - (stageRect.top + 54));
      if (distance < bestDistance) {
        best = tile;
        bestDistance = distance;
      }
    }
    return best || state.grid?.querySelector(".xiv-tile:not([hidden])") || null;
  }

  function currentViewerPosition() {
    const lightboxOpen = state.lightbox?.dataset.active === "true";
    const tile = lightboxOpen ? null : firstVisibleTile();
    const index = lightboxOpen ? state.index : Number(tile?.dataset.index || 0);
    return {
      url: state.images[index] || tile?.dataset.url || "",
      index: Number.isFinite(index) ? index : 0,
      scrollTop: Math.max(0, Math.round(state.stage?.scrollTop || 0)),
      mediaFilter: state.mediaFilter,
      lightboxOpen,
      lightboxIndex: state.index,
      lightboxUrl: lightboxOpen ? state.images[state.index] || "" : "",
      time: Date.now()
    };
  }

  function saveViewerPosition() {
    if (!state.active || !state.stage || !state.images.length) return;
    try {
      localStorage.setItem(positionStorageKey(), JSON.stringify(currentViewerPosition()));
    } catch {
      // Some pages restrict storage; position restore is best-effort.
    }
  }

  function scheduleViewerPositionSave() {
    if (!state.active) return;
    clearTimeout(state.positionSaveTimer);
    state.positionSaveTimer = window.setTimeout(saveViewerPosition, 450);
  }

  function loadViewerPosition() {
    try {
      const raw = localStorage.getItem(positionStorageKey());
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || Date.now() - Number(data.time || 0) > 30 * 24 * 60 * 60 * 1000) return null;
      return {
        url: String(data.url || ""),
        index: Math.max(0, Number(data.index || 0)),
        scrollTop: Math.max(0, Number(data.scrollTop || 0)),
        mediaFilter: ["all", "image", "video"].includes(data.mediaFilter) ? data.mediaFilter : "all",
        lightboxOpen: data.lightboxOpen === true,
        lightboxIndex: Math.max(0, Number(data.lightboxIndex || data.index || 0)),
        lightboxUrl: String(data.lightboxUrl || "")
      };
    } catch {
      return null;
    }
  }

  function startViewerPositionRestore() {
    state.restorePosition = loadViewerPosition();
    state.restoreStartedAt = Date.now();
    if (state.restorePosition?.mediaFilter) setMediaFilter(state.restorePosition.mediaFilter);
    scheduleRestoreViewerPosition();
  }

  function scheduleRestoreViewerPosition() {
    if (!state.active || !state.restorePosition || !state.stage) return;
    clearTimeout(state.restoreTimer);
    state.restoreTimer = window.setTimeout(restoreViewerPosition, 90);
  }

  function cancelViewerPositionRestoreForUser(event = null) {
    if (!state.restorePosition || state.restoringPosition) return;
    if (event && event.isTrusted === false) return;
    clearTimeout(state.restoreTimer);
    state.restorePosition = null;
  }

  function restoreViewerPosition() {
    const saved = state.restorePosition;
    if (!state.active || !saved || !state.stage) return;
    const key = saved.url ? keyForUrl(saved.url) : "";
    const tile = key
      ? state.grid?.querySelector(`[data-url-key="${CSS.escape(key)}"]`)
      : allTiles().find((item) => Number(item.dataset.index || 0) === saved.index);

    if (tile) {
      state.restoringPosition = true;
      tile.scrollIntoView({ block: "start", inline: "nearest", behavior: "auto" });
      state.stage.scrollTop = Math.max(0, state.stage.scrollTop - 54);
      requestAnimationFrame(() => { state.restoringPosition = false; });
      if (saved.lightboxOpen) restoreLightboxFromPosition(saved);
      state.restorePosition = null;
      return;
    }

    const timedOut = Date.now() - state.restoreStartedAt > 12000;
    if (!timedOut) {
      if (state.parkFeed && saved.index >= state.images.length) void loadParkPage(state.parkFeed);
      if (isPhotoGalleryPage() && !state.fetching && (saved.index >= state.images.length || (key && !state.imageIndexByKey.has(key)))) {
        fetchRemainingPages(galleryFetchLimit(), true);
      }
      scheduleRestoreViewerPosition();
      return;
    }

    state.restoringPosition = true;
    state.stage.scrollTop = Math.min(saved.scrollTop, Math.max(0, state.stage.scrollHeight - state.stage.clientHeight));
    requestAnimationFrame(() => { state.restoringPosition = false; });
    if (saved.lightboxOpen) restoreLightboxFromPosition(saved);
    state.restorePosition = null;
  }

  function restoreLightboxFromPosition(saved) {
    if (!saved?.lightboxOpen || state.lightbox?.dataset.active === "true" || !state.images.length) return;
    const key = saved.lightboxUrl ? keyForUrl(saved.lightboxUrl) : "";
    let index = key ? (state.imageIndexByKey.get(key) ?? -1) : -1;
    if (key && index < 0) return;
    if (index < 0) index = saved.lightboxIndex ?? saved.index ?? 0;
    if (index < 0 || !state.images[index]) return;
    const expected = state.images[index];
    const generation = state.collectionGeneration;
    const token = state.lightbox?.dataset.openToken;
    window.setTimeout(() => {
      if (!state.active || state.lightbox?.dataset.active === "true" || token !== state.lightbox?.dataset.openToken
        || generation !== state.collectionGeneration || state.images[index] !== expected) return;
      openLightbox(index);
    }, 120);
  }

  function updateCounter() {
    if (!state.counter) return;
    const visibleCount = state.mediaFilter === "all" ? state.images.length : filteredImages().length;
    const suffix = state.mediaFilter === "all" ? "" : ` / 显示 ${visibleCount}`;
    const expected = isPornpicsGalleryPage() ? 0 : state.expectedImages;
    const text = expected ? `${state.images.length}/${state.expectedImages} 张${suffix}` : `${state.images.length} 张${suffix}`;
    if (state.counter.textContent !== text) state.counter.textContent = text;
  }

  function updateStatus(text) {
    if (state.status && state.status.textContent !== text) state.status.textContent = text;
  }

  function setColumns(next, persist = true) {
    state.columns = Math.max(2, Math.min(8, next));
    if (state.grid) state.grid.style.setProperty("--xiv-columns", state.columns);
    if (state.grid) layoutMasonry();
    if (persist) saveSettings({ columns: state.columns });
  }

  function toggleTheme() {
    state.themeManual = true;
    state.theme = state.theme === "dark" ? "light" : "dark";
    state.root.dataset.theme = state.theme;
    saveSettings({ theme: state.theme });
    syncSettingsPanel();
  }

  async function toggleFullscreen() {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }
    await state.root.requestFullscreen?.();
  }

  function setAutoScrollSpeed(next) {
    state.autoScrollSpeed = Math.max(1, Math.min(10, next));
    saveSettings({ autoScrollSpeed: state.autoScrollSpeed });
    updateStatus(`速度 ${state.autoScrollSpeed}`);
  }

  function toggleAutoScroll() {
    state.autoScroll = !state.autoScroll;
    state.autoScrollPausedForLightbox = false;
    updateStatus(state.autoScroll ? `自动滚动 ${state.autoScrollSpeed}` : "已暂停");
    if (state.autoScroll) runAutoScroll();
    else cancelAnimationFrame(state.autoScrollFrame);
  }

  function pauseAutoScrollForLightbox() {
    if (!state.autoScroll) return;
    state.autoScrollPausedForLightbox = true;
    state.autoScroll = false;
    cancelAnimationFrame(state.autoScrollFrame);
    updateStatus("已暂停自动滚动");
  }

  function resumeAutoScrollAfterLightbox() {
    if (!state.autoScrollPausedForLightbox || !state.active || !state.stage) return;
    state.autoScrollPausedForLightbox = false;
    state.autoScroll = true;
    updateStatus(`自动滚动 ${state.autoScrollSpeed}`);
    runAutoScroll();
  }

  function runAutoScroll() {
    cancelAnimationFrame(state.autoScrollFrame);
    if (!state.autoScroll || !state.active || !state.stage) return;
    state.autoScrollLastTime = 0;
    state.autoScrollRemainder = 0;
    const step = (timestamp) => {
      if (!state.autoScroll || !state.active || !state.stage) return;
      if (state.lightbox?.dataset.active === "true") return;
      const before = state.stage.scrollTop;
      const elapsed = state.autoScrollLastTime ? Math.min(34, Math.max(0, timestamp - state.autoScrollLastTime)) : 16.67;
      state.autoScrollLastTime = timestamp;
      const distance = state.autoScrollSpeed * 60 * elapsed / 1000 + state.autoScrollRemainder;
      const pixels = Math.max(1, Math.floor(distance));
      state.autoScrollRemainder = distance - pixels;
      state.stage.scrollTop += pixels;
      const nearBottom = state.stage.scrollTop + state.stage.clientHeight > state.stage.scrollHeight - 12;
      if (nearBottom) {
        fetchRemainingPages();
        if (state.stage.scrollTop === before && !state.fetching && !(state.parkFeed && !state.parkFeed.done && state.parkFeed.failures < 3)) {
          state.autoScroll = false;
          updateStatus("已到底部");
          return;
        }
      }
      state.autoScrollFrame = requestAnimationFrame(step);
    };
    state.autoScrollFrame = requestAnimationFrame(step);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function extensionFromUrl(url, contentType) {
    const parsed = new URL(url);
    const format = parsed.searchParams.get("format")?.toLowerCase();
    if (format && ["jpg", "jpeg", "png", "webp", "avif", "gif"].includes(format)) return format === "jpeg" ? "jpg" : format;
    const pathExt = parsed.pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
    if (pathExt && ["jpg", "jpeg", "png", "webp", "avif", "gif", "mp4", "webm", "mov", "m4v"].includes(pathExt)) return pathExt === "jpeg" ? "jpg" : pathExt;
    if (/mp4/i.test(contentType)) return "mp4";
    if (/webm/i.test(contentType)) return "webm";
    if (/quicktime/i.test(contentType)) return "mov";
    if (/gif/i.test(contentType)) return "gif";
    if (/png/i.test(contentType)) return "png";
    if (/webp/i.test(contentType)) return "webp";
    if (/avif/i.test(contentType)) return "avif";
    return "jpg";
  }

  function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function fetchImageViaBackground(url, signal = null) {
    if (xivUserscriptMode) {
      return userscriptRequest(url, {
        responseType: "arraybuffer",
        signal,
        headers: {
          "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
        }
      }).then((response) => {
        if (!response.ok || !response.response) return response;
        return {
          ok: true,
          contentType: response.contentType || "",
          base64: arrayBufferToBase64(response.response)
        };
      });
    }

    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
        resolve({ ok: false, error: "extension runtime unavailable" });
        return;
      }
      chrome.runtime.sendMessage({
        type: "XIV_FETCH_IMAGE",
        url,
        referrer: location.href
      }, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response);
      });
    });
  }

  function fetchTextViaBackground(url, referrer = location.href, signal = null, timeout = 45000) {
    if (xivUserscriptMode) {
      return userscriptRequest(url, {
        responseType: "text",
        signal,
        timeout,
        headers: {
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        }
      }).then((response) => {
        if (!response.ok) return response;
        return {
          ok: true,
          contentType: response.contentType || "",
          text: response.text || ""
        };
      });
    }

    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
        resolve({ ok: false, error: "extension runtime unavailable" });
        return;
      }
      chrome.runtime.sendMessage({
        type: "XIV_FETCH_TEXT",
        url,
        referrer
      }, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response);
      });
    });
  }

  function waitWithSignal(promise, signal) {
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException("Operation cancelled", "AbortError"));
      Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
      if (signal.aborted) { abort(); return; }
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  async function fetchHtml(url, referrer = location.href, signal = null) {
    signal?.throwIfAborted();
    let lastError = "";
    try {
      const res = await fetch(url, { credentials: "include", cache: "no-store", referrer, signal });
      if (res.ok) return await res.text();
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error?.message || String(error);
    }

    signal?.throwIfAborted();
    const res = await waitWithSignal(fetchTextViaBackground(url, referrer, signal), signal);
    if (res?.ok) return res.text || "";
    throw new Error(res?.error || lastError || "fetch failed");
  }

  async function fetchImageBytes(url, signal = null) {
    let lastError = "";
    for (let attempt = 0; attempt < 2; attempt += 1) {
      signal?.throwIfAborted();
      const res = await waitWithSignal(fetchImageViaBackground(url, signal), signal);
      if (res?.ok && res.base64) {
        return {
          bytes: base64ToBytes(res.base64),
          contentType: res.contentType || ""
        };
      }
      lastError = res?.error || "background failed";
      await waitWithSignal(sleep(260 + attempt * 500), signal);
    }

    try {
      signal?.throwIfAborted();
      const res = await fetch(url, { credentials: "include", cache: "force-cache", signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return {
        bytes: new Uint8Array(await res.arrayBuffer()),
        contentType: res.headers.get("content-type") || ""
      };
    } catch (error) {
      throw new Error(`${lastError}; page ${error?.message || error}`);
    }
  }

  function detailImageCandidates(doc, base) {
    const urls = [];
    if (isKnownGalleryUrl(base) || siteAlbumIdFromUrl(base)) {
      urls.push(...siteAlbumDirectImageCandidates(doc, base));
    }
    doc.querySelectorAll('meta[property="og:image"], meta[name="twitter:image"], link[rel="image_src"]').forEach((node) => {
      const raw = node.getAttribute("content") || node.getAttribute("href");
      const url = absoluteUrl(raw, base);
      if (url && isMediaUrl(url) && !isAdMedia(url, node)) urls.push(url);
    });

    doc.querySelectorAll("img").forEach((img) => {
      const url = imageCandidateFromImg(img, base);
      if (url && isMediaUrl(url) && !BAD_IMAGE_RE.test(url) && !isAdMedia(url, img) && !isX810114Avatar(url, img)) urls.push(url);
    });
    doc.querySelectorAll("[style]").forEach((el) => {
      for (const url of backgroundImageUrls(el.getAttribute("style"), base)) {
        if (url && isMediaUrl(url) && !BAD_IMAGE_RE.test(url) && !isAdMedia(url, el) && !isX810114Avatar(url, el)) urls.push(url);
      }
    });

    const html = doc.documentElement?.innerHTML || "";
    const re = /https?:\\?\/\\?\/[^"'()<>\\\s]+\.(?:gif|jpe?g|png|webp|avif|mp4|webm|mov|m4v)(?:\?[^"'()<>\\\s]*)?/gi;
    let match;
    while ((match = re.exec(html))) {
      const url = absoluteUrl(unescapeEmbeddedUrl(match[0]), base);
      if (url) urls.push(url);
    }
    const stringRe = /["'`]((?:https?:\\?\/\\?\/|\/\/|\/)[^"'()<>\\\s]+?\.(?:gif|jpe?g|png|webp|avif|mp4|webm|mov|m4v)(?:\?[^"'`]*)?)["'`]/gi;
    while ((match = stringRe.exec(html))) {
      const url = absoluteUrl(unescapeEmbeddedUrl(match[1]), base);
      if (url) urls.push(url);
    }
    const attrRe = /(?:src|href|file|zoomfile|data-file|data-zoomfile|data-src|data-original|data-lazy-src|data-url|data-full|data-large)=["']([^"']+(?:\.(?:gif|jpe?g|png|webp|avif|mp4|webm|mov|m4v)|forum\.php\?mod=attachment)(?:[^"']*)?)["']/gi;
    while ((match = attrRe.exec(html))) {
      const url = absoluteUrl(unescapeEmbeddedUrl(match[1]), base);
      if (url) urls.push(url);
    }

    return [...new Set(urls)].filter((url) => {
      if (!isMediaUrl(url) || BAD_IMAGE_RE.test(url) || isAdMedia(url) || isX810114Avatar(url) || isBlockedZttaotuImage(url)) return false;
      const path = new URL(url).pathname;
      if (STATIC_ASSET_RE.test(url) && !/(upload|uploads|media|photos?|files?)/i.test(path)) return false;
      return true;
    });
  }

  function scoreHighResCandidate(url, thumbUrl) {
    let score = 0;
    const path = new URL(url).pathname;
    if (url !== thumbUrl) score += 20;
    if (/\/(upload|uploads|media|photos?|files?)\//i.test(path)) score += 60;
    if (/\d{4,}/.test(path)) score += 20;
    if (/\.(jpe?g|webp|png)(?:[?#].*)?$/i.test(url)) score += 10;
    if (/thumb|small|cover|list|preview/i.test(path)) score -= 50;
    return score;
  }

  function imageDimensions(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.referrerPolicy = "no-referrer-when-downgrade";
      const timer = setTimeout(() => resolve({ url, width: 0, height: 0, area: 0 }), 8000);
      img.onload = () => {
        clearTimeout(timer);
        const width = img.naturalWidth || 0;
        const height = img.naturalHeight || 0;
        resolve({ url, width, height, area: width * height });
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve({ url, width: 0, height: 0, area: 0 });
      };
      img.src = url;
    });
  }

  function samePhotoVariant(candidate, thumb) {
    if (candidate === thumb || keyForUrl(candidate) === keyForUrl(thumb)) return true;
    const identity = raw => {
      const url = new URL(raw, location.href);
      // Preserve case-sensitive media IDs and identity query parameters.
      for (const key of ["name", "format", "width", "height", "w", "h", "quality", "size"]) url.searchParams.delete(key);
      url.searchParams.sort();
      const path = url.pathname.replace(/\/(?:thumbnails?|thumbs?|small|large|originals?|previews?|full)\//gi, "/")
        .replace(/(?:[-_](?:thumb|small|large|preview|original|\d+x\d+))?\.(?:jpg|jpeg|png|webp|avif)$/i, "");
      return url.host + path + url.search;
    };
    try { return identity(candidate) === identity(thumb); } catch { return false; }
  }

  async function chooseLargestImage(candidates, thumbUrl) {
    const sorted = [...new Set(candidates.map((url) => siteAlbumOriginalImageUrl(url)).filter(isFavoriteImageUrl))]
      .filter(url => samePhotoVariant(url, thumbUrl))
      .sort((a, b) => scoreHighResCandidate(b, thumbUrl) - scoreHighResCandidate(a, thumbUrl))
      .slice(0, 3);
    if (!sorted.length) return isFavoriteImageUrl(thumbUrl) ? thumbUrl : "";
    if (sorted.length === 1) return sorted[0];
    const measured = await Promise.all(sorted.map(imageDimensions));
    measured.sort((a, b) => {
      if (b.area !== a.area) return b.area - a.area;
      return scoreHighResCandidate(b.url, thumbUrl) - scoreHighResCandidate(a.url, thumbUrl);
    });
    return measured.find((item) => item.area > 0)?.url || sorted[0] || (isFavoriteImageUrl(thumbUrl) ? thumbUrl : "");
  }

  async function resolveHighResUrl(imageUrl, quiet = false) {
    const key = keyForUrl(imageUrl);
    if (state.highResByImage.has(key)) return state.highResByImage.get(key);
    if (state.highResPending.has(key)) return state.highResPending.get(key);
    const generation = state.collectionGeneration;
    const pending = resolveHighResUncached(imageUrl, quiet, generation);
    state.highResPending.set(key, pending);
    try { return await pending; }
    finally { if (state.highResPending.get(key) === pending) state.highResPending.delete(key); }
  }

  async function resolveHighResUncached(imageUrl, quiet, generation) {
    const key = keyForUrl(imageUrl);
    if (state.highResByImage.has(key)) return state.highResByImage.get(key);
    const directOriginal = siteAlbumOriginalImageUrl(imageUrl);
    if (directOriginal && directOriginal !== imageUrl && isFavoriteImageUrl(directOriginal)) {
      state.highResByImage.set(key, directOriginal);
      return directOriginal;
    }
    // A direct album original also wins for downloads. Other paths are fallbacks.
    if (/^https?:\/\/img\.xchina\.io\/photos\d*\//i.test(imageUrl) && isFavoriteImageUrl(imageUrl)) return imageUrl;
    const siteAlbumDerived = siteAlbumDerivedImageCandidates(imageUrl).find(isFavoriteImageUrl) || "";
    if (siteAlbumDerived) {
      state.highResByImage.set(key, siteAlbumDerived);
      return siteAlbumDerived;
    }
    const detailUrl = state.photoShowByImage.get(key) || state.detailByImage.get(key) || (isDetailPhotoPage(imageUrl) ? imageUrl : "");
    if (!detailUrl) return imageUrl;

    try {
      if (!quiet) updateStatus("解析高清图");
      let targetUrl = detailUrl;
      const referrerBase = activeGalleryQueueUrl();
      const signal = state.collectionController.signal;
      let html = await fetchHtml(targetUrl, referrerBase, signal);
      let doc = new DOMParser().parseFromString(html, "text/html");
      const photoShowUrl = isPhotoShowPage(targetUrl) ? targetUrl : findPhotoShowUrl(doc, targetUrl);
      if (photoShowUrl) {
        if (generation !== state.collectionGeneration) return imageUrl;
        state.photoShowByImage.set(key, photoShowUrl);
        const referrer = targetUrl;
        targetUrl = photoShowUrl;
        try {
          html = await fetchHtml(targetUrl, referrer, signal);
          doc = new DOMParser().parseFromString(html, "text/html");
        } catch {
          targetUrl = referrer;
        }
      }
      const candidates = detailImageCandidates(doc, targetUrl);
      if (generation !== state.collectionGeneration || signal.aborted) return imageUrl;
      const highRes = await chooseLargestImage(candidates, imageUrl);
      if (generation === state.collectionGeneration && !signal.aborted) state.highResByImage.set(key, highRes);
      return highRes;
    } catch {
      return imageUrl;
    }
  }
  function crc32(bytes) {
    let table = crc32.table;
    if (!table) {
      table = new Uint32Array(256);
      for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[i] = c >>> 0;
      }
      crc32.table = table;
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function writeU16(out, value) {
    out.push(value & 0xff, (value >>> 8) & 0xff);
  }

  function writeU32(out, value) {
    out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
  }

  function dosTimeDate(date = new Date()) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const day = Math.max(1, date.getDate());
    const month = date.getMonth() + 1;
    const year = Math.max(1980, date.getFullYear()) - 1980;
    return { time, date: (year << 9) | (month << 5) | day };
  }

  async function crc32Async(bytes, signal = null) {
    crc32(new Uint8Array());
    const table = crc32.table;
    let crc = 0xffffffff;
    for (let start = 0; start < bytes.length; start += 1024 * 1024) {
      signal?.throwIfAborted();
      const end = Math.min(bytes.length, start + 1024 * 1024);
      for (let i = start; i < end; i += 1) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
      await sleep(0);
    }
    signal?.throwIfAborted();
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function makeZip(files, signal = null) {
    const encoder = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    const stamp = dosTimeDate();

    for (const file of files) {
      const name = encoder.encode(file.name);
      const data = file.data;
      const crc = await crc32Async(data, signal);
      const local = [];
      writeU32(local, 0x04034b50);
      writeU16(local, 20);
      writeU16(local, 0x0800);
      writeU16(local, 0);
      writeU16(local, stamp.time);
      writeU16(local, stamp.date);
      writeU32(local, crc);
      writeU32(local, data.length);
      writeU32(local, data.length);
      writeU16(local, name.length);
      writeU16(local, 0);
      chunks.push(new Uint8Array(local), name, data);

      const entry = [];
      writeU32(entry, 0x02014b50);
      writeU16(entry, 20);
      writeU16(entry, 20);
      writeU16(entry, 0x0800);
      writeU16(entry, 0);
      writeU16(entry, stamp.time);
      writeU16(entry, stamp.date);
      writeU32(entry, crc);
      writeU32(entry, data.length);
      writeU32(entry, data.length);
      writeU16(entry, name.length);
      writeU16(entry, 0);
      writeU16(entry, 0);
      writeU16(entry, 0);
      writeU16(entry, 0);
      writeU32(entry, 0);
      writeU32(entry, offset);
      central.push(new Uint8Array(entry), name);

      offset += local.length + name.length + data.length;
    }

    const centralOffset = offset;
    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = [];
    writeU32(end, 0x06054b50);
    writeU16(end, 0);
    writeU16(end, 0);
    writeU16(end, files.length);
    writeU16(end, files.length);
    writeU32(end, centralSize);
    writeU32(end, centralOffset);
    writeU16(end, 0);

    return new Blob([...chunks, ...central, new Uint8Array(end)], { type: "application/zip" });
  }

  async function waitForGalleryFetch(signal = state.collectionController.signal) {
    signal?.throwIfAborted();
    while (state.fetching) await waitWithSignal(sleep(180), signal);
    while (state.fetchedPages.size < state.pageUrls.size) {
      signal?.throwIfAborted();
      const before = state.fetchedPages.size;
      await waitWithSignal(fetchRemainingPages(GALLERY_FETCH_BATCH, true), signal);
      while (state.fetching) await waitWithSignal(sleep(180), signal);
      if (state.fetchedPages.size === before) break;
    }
    signal?.throwIfAborted();
  }

  function urlsForScope(scope = "all") {
    if (scope === "favorites") {
      return state.images.filter((url) => state.favoriteKeys.has(keyForUrl(url)));
    }
    if (scope === "filtered") return filteredImages();
    return [...state.images];
  }

  function downloadTextFile(text, filename) {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = filename;
    document.documentElement.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
  }

  async function exportLinks() {
    try { await waitForGalleryFetch(); }
    catch (error) { if (error?.name !== "AbortError") updateStatus("链接导出失败，可重试"); return; }
    const urls = urlsForScope(state.mediaFilter === "all" ? "all" : "filtered");
    if (!urls.length) {
      updateStatus("没有可导出的链接");
      return;
    }
    downloadTextFile(urls.join("\n"), `flowlens-links-${urls.length}.txt`);
    updateStatus(`已导出 ${urls.length} 条链接`);
  }

  function showDownloadTask(text, running = false) {
    if (!state.active || !state.root) return;
    let panel = state.downloadPanel;
    if (!panel?.isConnected) {
      panel = document.createElement("div");
      panel.id = "xiv-download-task";
      panel.setAttribute("role", "status");
      panel.style.cssText = "position:fixed;right:16px;bottom:20px;z-index:2147483646;max-width:calc(100vw - 32px);padding:14px;border-radius:12px;background:#20242c;color:#fff;box-shadow:0 4px 24px #0006;font:13px/1.5 system-ui;";
      panel.innerHTML = '<div data-download-status></div><div style="display:flex;gap:8px;margin-top:8px"><button type="button" data-download-cancel>取消</button><button type="button" data-download-retry>重试失败项</button><button type="button" data-download-list>导出失败列表</button><button type="button" data-download-close>关闭</button></div>';
      panel.querySelector("[data-download-cancel]").onclick = () => state.downloadController?.abort();
      panel.querySelector("[data-download-retry]").onclick = () => downloadZip("retry");
      panel.querySelector("[data-download-list]").onclick = () => downloadTextFile(state.downloadFailures.map(item => `${item.url}\t${item.error}`).join("\n"), "flowlens-download-failures.txt");
      panel.querySelector("[data-download-close]").onclick = () => { panel.remove(); state.downloadPanel = null; };
      state.root.appendChild(panel);
      state.downloadPanel = panel;
    }
    panel.querySelector("[data-download-status]").textContent = text;
    panel.querySelector("[data-download-cancel]").hidden = !running;
    panel.querySelector("[data-download-retry]").hidden = running || !state.downloadFailures.length;
    panel.querySelector("[data-download-list]").hidden = running || !state.downloadFailures.length;
    panel.querySelector("[data-download-close]").hidden = running;
  }

  async function saveDownloadBlob(blob, name) {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = objectUrl; a.download = name;
      document.documentElement.appendChild(a); a.click(); a.remove();
      // Release each part before starting the next; otherwise object URLs keep
      // every completed archive alive while the remaining files download.
      await sleep(1500);
    } finally { URL.revokeObjectURL(objectUrl); }
  }

  async function downloadZip(scope = "all") {
    if (state.downloading || !state.active) return;
    if (typeof scope !== "string") scope = "all";
    state.downloading = true;
    const controller = new AbortController();
    state.downloadController = controller;
    const signal = controller.signal;
    const generation = state.collectionGeneration;
    const current = () => state.active && generation === state.collectionGeneration;
    const progress = text => { if (current()) { updateStatus(text); showDownloadTask(text, true); } };
    const retry = scope === "retry" ? state.downloadFailures.map(item => item.url) : null;
    const failures = [];
    let files = [], bytes = 0, saved = 0, part = 0;
    const maxPartBytes = 64 * 1024 * 1024;
    const prefix = scope === "favorites" ? "flowlens-favorites" : "photo-stream";
    const batchId = Date.now();
    const flush = async () => {
      if (!files.length) return;
      signal.throwIfAborted();
      progress(`正在打包第 ${part + 1} 包（${files.length} 项）`);
      const zip = await makeZip(files, signal);
      signal.throwIfAborted();
      const count = files.length;
      files = []; bytes = 0;
      await saveDownloadBlob(zip, `${prefix}-${batchId}-part-${++part}.zip`);
      saved += count;
    };
    try {
      progress("准备下载（大图库自动分包）");
      if (!retry) await waitForGalleryFetch(signal);
      signal.throwIfAborted();
      const urls = retry || urlsForScope(scope);
      if (!urls.length) { progress("没有可下载的媒体"); return; }
      state.downloadFailures = [];
      for (let i = 0; i < urls.length; i += 1) {
        signal.throwIfAborted();
        progress(`下载 ${i + 1}/${urls.length}，已保存 ${saved} 项`);
        try {
          const highResUrl = await waitWithSignal(resolveHighResUrl(urls[i], true), signal);
          signal.throwIfAborted();
          const result = await fetchImageBytes(highResUrl, signal);
          signal.throwIfAborted();
          if (bytes + result.bytes.length > maxPartBytes) await flush();
          const ext = extensionFromUrl(highResUrl, result.contentType || "");
          const name = `${String(i + 1).padStart(4, "0")}.${ext}`;
          if (result.bytes.length > maxPartBytes) {
            await saveDownloadBlob(new Blob([result.bytes]), `${prefix}-${batchId}-${name}`);
            saved += 1;
          } else {
            files.push({name, data: result.bytes}); bytes += result.bytes.length;
          }
        } catch (error) {
          if (signal.aborted) throw error;
          failures.push({url: urls[i], error: error?.message || String(error)});
        }
      }
      await flush();
      signal.throwIfAborted();
      if (current()) {
        state.downloadFailures = failures;
        const message = `已发起保存 ${saved} 项，失败 ${failures.length} 项`;
        updateStatus(message); showDownloadTask(message);
      }
    } catch (error) {
      if (current()) {
        state.downloadFailures = failures;
        const message = signal.aborted ? `已取消，已发起保存 ${saved} 项；未保存的分包已释放` : `下载未完成：${error?.message || error}`;
        updateStatus(message); showDownloadTask(message);
      }
    } finally {
      files = [];
      if (state.downloadController === controller) {
        state.downloading = false;
        state.downloadController = null;
        if (current() && state.downloadPanel) showDownloadTask(state.downloadPanel.querySelector("[data-download-status]").textContent);
      }
    }
  }

  function closeHostPhotoViewer() {
    if (!isGenericX810114Page()) return;
    document.querySelectorAll(".PhotoView-Portal, [class*='PhotoView' i], [class*='photo-view' i], [class*='ReactPhoto' i], [class*='react-photo' i]").forEach((node) => {
      if (node.getAttribute("aria-hidden") !== "true") node.setAttribute("aria-hidden", "true");
      for (const [name, value] of [["display", "none"], ["visibility", "hidden"], ["pointer-events", "none"]]) {
        if (node.style.getPropertyValue(name) !== value || node.style.getPropertyPriority(name) !== "important") node.style.setProperty(name, value, "important");
      }
    });
  }

  function startHostOverlayGuard() {
    if (!isGenericX810114Page() || state.hostOverlayObserver) return;
    closeHostPhotoViewer();
    clearInterval(state.hostOverlayTimer);
    state.hostOverlayObserver = new MutationObserver(records => {
      const selector = ".PhotoView-Portal, [class*='PhotoView' i], [class*='photo-view' i], [class*='ReactPhoto' i], [class*='react-photo' i]";
      if (state.active && records.some(record => !state.root?.contains(record.target) && (record.target?.matches?.(selector) || [...record.addedNodes].some(node => node.nodeType === 1 && (node.matches?.(selector) || node.querySelector?.(selector)))))) closeHostPhotoViewer();
    });
    state.hostOverlayObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style"]
    });
  }

  function stopHostOverlayGuard() {
    state.hostOverlayObserver?.disconnect();
    state.hostOverlayObserver = null;
    clearInterval(state.hostOverlayTimer);
    state.hostOverlayTimer = 0;
  }

  function acquirePageLock() {
    if (state.pageLock) return;
    state.pageLock = [document.documentElement, document.body].filter(Boolean).map(node => ({
      node, value: node.style.getPropertyValue("overflow"), priority: node.style.getPropertyPriority("overflow")
    }));
    state.pageLock.forEach(({ node }) => node.style.setProperty("overflow", "hidden"));
  }

  function restorePageLock() {
    if (state.active || !state.pageLock) return;
    for (const { node, value, priority } of state.pageLock) {
      if (node.style.getPropertyValue("overflow") !== "hidden") continue;
      if (value) node.style.setProperty("overflow", value, priority);
      else node.style.removeProperty("overflow");
    }
    state.pageLock = null;
  }

  async function openViewer() {
    ensureUi();
    if (!isSupportedPage()) {
      updateStatus("当前页面不支持");
      alert("瀑光只支持 http/https 网页。");
      return;
    }

    const sourceDoc = state.galleryDocument && state.viewerClosedAtUrl === location.href ? state.galleryDocument : document;
    const sourceUrl = sourceDoc === document ? location.href : state.galleryDocumentUrl;
    const navigation = ++state.navigationGeneration;
    state.navigationController?.abort();
    state.galleryDocument = sourceDoc;
    state.galleryDocumentUrl = sourceUrl;
    state.galleryQueueCursorUrl = "";
    resetCollection();
    state.galleryQueueCurrentUrl = normalizedPageUrl(sourceUrl);
    state.collectionBase = sourceUrl;
    state.galleryQueueCurrentTitle = pageTitleFromDocument(sourceDoc, sourceUrl);
    if (!state.parkDirectory && !state.cosluna) startViewerPositionRestore();
    closeHostPhotoViewer();
    state.active = true;
    state.suppressLightboxUntil = Date.now() + 120;
    document.documentElement.classList.add("xiv-active");
    startHostOverlayGuard();
    state.root.dataset.active = "true";
    state.root.dataset.theme = state.theme;
    // Use the activation from the launch gesture before awaiting a slow API.
    if (state.settings?.autoFullscreen !== false && !document.fullscreenElement) {
      try { state.root.requestFullscreen?.()?.catch?.(() => {}); } catch {}
    }
    if (!isGenericX810114Page()) {
      acquirePageLock();
    }

    if (state.cosluna) {
      const target = state.cosluna.start;
      await switchGalleryTarget(target, "正在加载图集…");
      return;
    }
    if (location.hostname === "flj-park.com" && location.pathname === "/") {
      startParkAuthors();
    }
    if (state.parkDirectory) {
      state.parkWaitingForCreators = true;
      refreshParkCreators();
      return;
    }

    if (!state.images.length) {
      state.fetchedPages.add(sourceUrl);
      state.pageUrls.add(sourceUrl);
      if (isGenericX810114Page()) {
        await prepareGenericX810114Page(sourceDoc, sourceUrl);
        if (!state.active || navigation !== state.navigationGeneration) return;
      } else {
        collectFromDocument(sourceDoc, sourceUrl);
      }
      if (isGenericX810114Page()) {
        if (!state.x810114ApiMode && sourceDoc === document) startGenericObserver();
      } else if (isPhotoGalleryPage(sourceUrl)) {
        discoverNearbyPages();
        fetchRemainingPages(galleryFetchLimit());
      } else if (sourceDoc === document) {
        startGenericObserver();
      }
    } else if (isGenericX810114Page() || !isPhotoGalleryPage()) {
      startGenericObserver();
    }

    preconnectVideoSource(state.images.find(isVideoUrl));
  }

  async function closeViewer() {
    if (!state.root) return;
    state.xDirectory?.stop();
    state.xProfiles?.stop();
    state.xBrowseQueue = null;
    state.parkWaitingForCreators = false;
    state.parkLoadingMore?.abort();
    state.parkAuthors?.controller.abort();
    state.parkAuthors = null;
    state.viewerClosedAtUrl = location.href;
    state.navigationGeneration += 1;
    state.navigationController?.abort();
    state.gallerySwitchGeneration += 1;
    state.pendingGalleryUrl = "";
    state.galleryQueueCursorUrl = "";
    state.downloadController?.abort();
    state.downloadPanel?.remove();
    state.downloadPanel = null;
    invalidateCollectionRequests();
    closePanels();
    saveViewerPosition();
    closeLightbox(false);
    state.autoScrollPausedForLightbox = false;
    state.autoScroll = false;
    cancelAnimationFrame(state.autoScrollFrame);
    clearTimeout(state.restoreTimer);
    clearTimeout(state.positionSaveTimer);
    state.restorePosition = null;
    stopGenericObserver();
    stopHostOverlayGuard();
    state.videoConnectionHint?.remove();
    state.videoConnectionHint = null;
    state.active = false;
    state.grid?.querySelectorAll('.xiv-tile[data-media-mounted="true"]').forEach(tile => setTileMediaMounted(tile, false));
    stopTileMediaObserver();
    state.galleryQueueCurrentUrl = "";
    state.galleryQueueCurrentTitle = "";
    document.documentElement.classList.remove("xiv-active");
    state.root.dataset.active = "false";
    restorePageLock();
    if (document.fullscreenElement === state.root) {
      try {
        await document.exitFullscreen();
      } catch {
        // Ignore fullscreen exit failures.
      }
    }
  }

  function clearOldMediaPreloads(all = false) {
    const now = Date.now();
    for (const [key, item] of state.mediaPreloadCache) {
      if (!all && item && now - item.time < 45000 && state.mediaPreloadCache.size < 16) continue;
      if (!item) { state.mediaPreloadCache.delete(key); continue; }
      const media = item.media;
      try {
        media?.remove?.();
        if (media?.tagName === "IMG") media.removeAttribute("src");
      } catch {
        // Ignore preload teardown failures.
      }
      state.mediaPreloadCache.delete(key);
    }
  }

  function preloadLightboxImage(url) {
    if (!url || isVideoUrl(url)) return;
    const key = keyForUrl(url);
    const cached = state.mediaPreloadCache.get(key);
    if (cached && Date.now() - cached.time < 45000) return;
    clearOldMediaPreloads();
    const img = new Image();
    img.decoding = "async";
    try { img.fetchPriority = "low"; } catch {}
    img.referrerPolicy = shouldKeepReferrer(url) ? "no-referrer-when-downgrade" : "no-referrer";
    img.onerror = () => {
      if (state.mediaPreloadCache.get(key)?.media === img) state.mediaPreloadCache.delete(key);
    };
    img.src = url;
    state.mediaPreloadCache.set(key, { media: img, time: Date.now() });
  }

  function scheduleLightboxMediaPreload(centerIndex = state.index) {
    clearTimeout(state.mediaPreloadTimer);
    state.mediaPreloadTimer = setTimeout(() => {
      if (state.lightbox?.dataset.active !== "true" || !state.images.length) return;
      if (state.lightboxVideoPlayer?.video?.readyState < 3) return;
      if (state.videoPreloads && !state.lightboxVideoPlayer && !isVideoUrl(state.images[centerIndex])) {
        preloadVideoAfterPhoto(centerIndex);
      }
      const urls = [];
      const seen = new Set();
      // Walk consecutive eligible items, including when the gallery is filtered.
      for (const [direction, count] of [[1, 2], [-1, 1]]) {
        let index = centerIndex;
        let found = 0;
        for (let step = 0; step < state.images.length - 1 && found < count; step += 1) {
          index = (index + direction + state.images.length) % state.images.length;
          const url = state.images[index];
          if (!mediaMatchesFilter(url)) continue;
          const key = keyForUrl(url);
          if (!seen.has(key)) {
            seen.add(key);
            urls.push(url);
            found += 1;
          }
        }
      }
      // Release distant album originals when the user jumps through a long gallery.
      if (state.albumImageLoad) {
        for (const [key, item] of state.mediaPreloadCache) {
          if (seen.has(key)) continue;
          state.mediaPreloadCache.delete(key);
          item.media.removeAttribute("src");
        }
      }
      urls.forEach(preloadLightboxImage);
    }, 30);
  }

  function cancelAlbumImageLoad() {
    const job = state.albumImageLoad;
    if (!job) return;
    state.albumImageLoad = null;
    clearTimeout(job.timer);
    clearTimeout(job.hintTimer);
    job.status.remove();
    // Return the decoded original to its card, even if it finished in the viewer.
    if (job.displayed && job.slot?.isConnected && job.slot.closest(".xiv-tile")?.dataset.url === job.url) {
      const img = job.displayed;
      img.dataset.albumOriginal = "true";
      img.style.removeProperty("--xiv-actual-width");
      img.style.removeProperty("--xiv-actual-height");
      delete img.dataset.xivWheelBaseWidth;
      delete img.dataset.xivWheelBaseHeight;
      delete img.dataset.xivWheelZoomKey;
      img.title = "";
      job.slot.replaceWith(img);
      job.displayed = null;
    }
    for (const img of [job.preview, job.pending, job.displayed]) {
      if (!img) continue;
      img.onload = img.onerror = null;
      img.removeAttribute("src");
      img.remove();
    }
  }

  // Keep the gallery key and download URL on the original. Only swap the
  // displayed node once the same photo's full-size pixels are ready to paint.
  function showAlbumImage(url) {
    const box = state.lightbox;
    pauseLightboxMedia();
    removeDirectLightboxMedia();
    updateFavoriteButton(url);
    const status = document.createElement("button");
    status.type = "button";
    status.className = "xiv-image-status";
    status.setAttribute("aria-live", "polite");
    status.disabled = true;
    status.textContent = "正在加载原图…";
    const preview = new Image();
    preview.alt = "";
    preview.dataset.sourceUrl = url;
    preview.dataset.albumPreview = "true";
    preview.decoding = "async";
    preview.referrerPolicy = shouldKeepReferrer(url) ? "no-referrer-when-downgrade" : "no-referrer";
    const tile = state.grid?.querySelector(`.xiv-tile[data-index="${state.index}"]`);
    const slot = tile?.dataset.url === url ? tile.querySelector(":scope > img") : null;
    const job = { url, slot, preview, status, pending: null, displayed: null, timer: 0, commit: null };
    state.albumImageLoad = job;
    const current = () => state.albumImageLoad === job && box.dataset.active === "true";
    if (slot?.complete && slot.naturalWidth && (slot.dataset.albumOriginal === "true" || slot.currentSrc === url)) {
      job.slot = createTileMediaPlaceholder(url, slot.naturalWidth / slot.naturalHeight);
      slot.replaceWith(job.slot);
      slot.style.removeProperty("aspect-ratio");
      job.preview = null;
      job.displayed = slot;
      box.append(slot);
      requestAnimationFrame(() => { if (current()) updateLightboxZoomHint(slot); });
      return;
    }
    box.append(preview, status);
    const previewUrl = state.albumPreviews.get(url);
    if (previewUrl) {
      preview.onload = () => {
        if (!current()) return;
        if (status.disabled && !job.zoomRequested && job.hintTimer) status.hidden = true;
        updateLightboxZoomHint(preview);
      };
      preview.onerror = () => { preview.removeAttribute("src"); };
      preview.src = previewUrl;
    }

    const retry = (message) => {
      if (!current()) return;
      status.textContent = message;
      status.disabled = false;
      status.hidden = false;
    };
    job.hintTimer = setTimeout(() => {
      job.hintTimer = 0;
      if (current() && job.pending) status.hidden = false;
    }, 500);
    loadAlbumOriginal(url, job, commit, retry);

    function commit(img) {
      if (!current() || job.pending !== img) return;
      // Preserve pointer capture and the tap target until the gesture finishes.
      if (state.lightboxSwipe || state.lightboxDrag) {
        job.commit = () => commit(img);
        return;
      }
      clearTimeout(job.hintTimer);
      status.remove();
      preview.onload = preview.onerror = null;
      preview.replaceWith(img);
      job.preview = job.pending = null;
      job.displayed = img;
      if (job.zoomRequested) {
        toggleLightboxZoom();
      } else if (job.wheel) {
        lightboxWheelZoom(job.wheel);
      } else if (box.dataset.zoom === "actual") {
        if (box.dataset.wheelZoom) {
          for (const prop of ["--xiv-actual-width", "--xiv-actual-height"]) {
            img.style.setProperty(prop, preview.style.getPropertyValue(prop));
          }
        } else {
          prepareActualZoomMedia(img);
          centerActualLightboxMedia();
        }
      }
      requestAnimationFrame(() => { if (current()) updateLightboxZoomHint(img); });
    }
  }

  function loadAlbumOriginal(url, job, commit, retry) {
    const twitter = /^https:\/\/video-cf\.twimg\.com\/media\//.test(url);
    const candidates = twitter ? [url, alternateImageUrl(url)] : [...new Set([url, ...siteAlbumDerivedImageCandidates(url)])];
    load(candidates.shift());
    function load(src) {
      const key = keyForUrl(src);
      const cached = !job.grid && state.mediaPreloadCache.get(key);
      if (cached) state.mediaPreloadCache.delete(key);
      const img = cached?.media || new Image();
      job.pending = img;
      img.alt = "";
      img.dataset.sourceUrl = url;
      img.decoding = "async";
      img.fetchPriority = job.grid ? "low" : "high";
      img.referrerPolicy = twitter ? "no-referrer" : "no-referrer-when-downgrade";
      const active = () => job.pending === img && (job.grid ? state.albumGridLoads.get(url) === job : state.albumImageLoad === job);
      const failed = () => {
        if (!active()) return;
        img.onload = img.onerror = null;
        job.pending = null;
        clearTimeout(job.timer);
        if (candidates.length) load(candidates.shift());
        else retry("原图加载失败，点击重试");
      };
      img.onerror = failed;
      img.onload = async () => {
        img.onload = null;
        try { await img.decode?.(); } catch { return failed(); }
        if (!active()) return;
        const preview = job.preview?.naturalWidth ? job.preview : job.slot;
        if (!twitter && preview?.naturalWidth && img.naturalWidth <= preview.naturalWidth && img.naturalHeight <= preview.naturalHeight) return failed();
        clearTimeout(job.timer);
        img.onerror = null;
        commit(img);
      };
      job.timer = setTimeout(() => retry("原图加载较慢，点击重试"), job.grid ? 30000 : 8000);
      if (!cached) img.src = src;
      else if (img.complete) {
        if (img.naturalWidth) img.onload();
        else failed();
      }
    }
  }

  function scheduleLightboxHighResUpgrade(index, thumbUrl, openToken) {
    clearTimeout(state.highResResolveTimer);
    if (!thumbUrl || isVideoUrl(thumbUrl) || isGenericX810114Page()) return;
    const key = keyForUrl(thumbUrl);
    if (!state.highResByImage.has(key) && !state.detailByImage.has(key) && !state.photoShowByImage.has(key) && !isDetailPhotoPage(thumbUrl)) return;
    const current = () => state.lightbox?.dataset.active === "true" && state.images[state.index] === thumbUrl && state.lightbox.dataset.openToken === openToken;
    state.highResResolveTimer = setTimeout(async () => {
      if (!current()) return;
      const highResUrl = await resolveHighResUrl(thumbUrl, true);
      if (!highResUrl || highResUrl === thumbUrl) return;
      if (!current()) return;
      if (isVideoUrl(highResUrl)) {
        setLightboxVideo(highResUrl);
      } else {
        const img = ensureLightboxImage();
        img.dataset.xivCanZoom = "false";
        img.addEventListener("load", () => updateLightboxZoomHint(img), { once: true });
        setImageSourceWithFallback(img, highResUrl, thumbUrl);
        updateFavoriteButton(highResUrl, thumbUrl);
      }
      scheduleLightboxMediaPreload(index);
    }, state.highResByImage.has(key) ? 0 : 100);
  }

  function clearVideoTransition() {
    const transition = state.videoTransition;
    if (!transition) return;
    state.videoTransition = null;
    clearTimeout(transition.deadline);
    transition.outgoing?.cancel();
    transition.incoming?.cancel();
    transition.cover?.remove();
    delete state.lightbox.dataset.xivVideoTransition;
  }

  function beginVideoTransition(index, direction) {
    clearVideoTransition();
    const box = state.lightbox;
    if (box?.dataset.active !== "true" || box.dataset.zoom === "actual" || index === state.index
      || !isVideoUrl(state.images[state.index] || "") || !isVideoUrl(state.images[index] || "")) return null;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
      || !(window.innerWidth <= 820 || window.matchMedia?.("(pointer: coarse)")?.matches)) return null;

    const frame = box.querySelector(":scope > iframe[data-media-url]");
    const video = box.querySelector(":scope > video") || frame?.contentDocument?.querySelector("video");
    let canvas = null;
    if (video?.readyState >= 2 && !video.seeking && video.videoWidth && video.videoHeight) {
      const rect = (frame || video).getBoundingClientRect();
      const bounds = box.getBoundingClientRect();
      const scale = Math.min(1, 960 / Math.max(bounds.width, bounds.height));
      const snapshot = document.createElement("canvas");
      snapshot.width = Math.max(1, Math.round(bounds.width * scale));
      snapshot.height = Math.max(1, Math.round(bounds.height * scale));
      try {
        const ctx = snapshot.getContext("2d");
        const fit = Math.min(rect.width / video.videoWidth, rect.height / video.videoHeight);
        const width = video.videoWidth * fit, height = video.videoHeight * fit;
        const x = rect.left - bounds.left + (rect.width - width) / 2;
        const y = rect.top - bounds.top + (rect.height - height) / 2;
        // A cross-origin frame can be drawn for display. Never read or export its pixels.
        ctx.drawImage(video, x * scale, y * scale, width * scale, height * scale);
        canvas = snapshot;
      } catch {
        // Some protected streams cannot be painted to a canvas.
      }
    }
    let cover = null;
    if (canvas) {
      cover = document.createElement("div");
      cover.className = "xiv-video-switch-cover";
      canvas.setAttribute("aria-hidden", "true");
      cover.appendChild(canvas);
      box.appendChild(cover);
    }
    const transition = { cover, direction: direction || Math.sign(index - state.index) };
    state.videoTransition = transition;
    box.dataset.xivVideoTransition = "true";
    return transition;
  }

  function playVideoTransition(transition, incoming) {
    if (!transition || state.videoTransition !== transition) return;
    if (!incoming.animate) { clearVideoTransition(); return; }
    const motion = { duration: 250, easing: "cubic-bezier(.22,.68,.2,1)" };
    const direction = transition.direction > 0 ? 1 : -1;
    transition.incoming = incoming.animate([{ translate: `0 ${direction * 26}%` }, { translate: "0 0%" }], motion);
    transition.outgoing = transition.cover?.animate([{ translate: "0 0%" }, { translate: `0 ${direction * -100}%` }], motion);
    const finish = () => {
      if (state.videoTransition === transition) clearVideoTransition();
    };
    transition.incoming.onfinish = finish;
    transition.deadline = setTimeout(finish, 350);
  }

  function showVideoLoading(player) {
    if (player.video.readyState >= 2 && !player.video.error) return;
    const loading = document.createElement("div");
    loading.className = "xiv-video-loading";
    const label = document.createElement("span");
    label.setAttribute("role", "status");
    label.textContent = "正在加载视频…";
    loading.appendChild(label);
    state.videoLoading = loading;
    state.lightbox.appendChild(loading);
    const ready = () => {
      if (state.lightboxVideoPlayer !== player || player.video.readyState < 2) return;
      loading.remove();
      if (state.videoLoading === loading) state.videoLoading = null;
    };
    player.video.addEventListener("loadeddata", ready, { once: true });
    player.video.addEventListener("canplay", ready, { once: true });
    player.video.addEventListener("error", () => {
      if (state.lightboxVideoPlayer === player && player.video.dataset.flSourceFailed === "true") {
        label.textContent = "加载失败，点此重试";
      }
    });
  }

  async function openLightbox(index, direction = 0, selectedTile = null) {
    if (!Number.isInteger(index) || !state.images[index]) return;
    if (isGenericX810114Page() && Date.now() - state.lightboxGestureToken > 500) {
      closeHostPhotoViewer();
      return;
    }
    if (state.gridVideoIntent) clearGridVideoIntent(normalizeMediaUrl(state.images[index]));
    if (state.lightboxPinch || state.lightboxDrag) endLightboxDrag();
    const transition = beginVideoTransition(index, direction);
    cancelAlbumImageLoad();
    if (state.renderFrame) {
      cancelAnimationFrame(state.renderFrame);
      state.renderFrame = 0;
    }
    clearTimeout(state.masonryLayoutTimer);
    pauseAutoScrollForLightbox();
    state.index = index;
    const openToken = `${Date.now()}:${index}:${Math.random()}`;
    state.lightbox.dataset.openToken = openToken;
    state.lightbox.dataset.zoom = "fit";
    delete state.lightbox.dataset.pinchZoom;
    delete state.lightbox.dataset.wheelZoom;
    state.lightbox.querySelectorAll(":scope > img, :scope > video").forEach((media) => {
      delete media.dataset.xivWheelBaseWidth;
      delete media.dataset.xivWheelBaseHeight;
      delete media.dataset.xivWheelZoomKey;
      media.style.removeProperty("--xiv-actual-width");
      media.style.removeProperty("--xiv-actual-height");
    });
    state.root.dataset.lightboxActive = "true";
    state.lightbox.dataset.flVideoEnded = "false";
    state.lightbox.scrollTo?.({ top: 0, left: 0, behavior: "auto" });
    clearTimeout(state.highResResolveTimer);
    const thumbUrl = state.images[index];
    ensureLightboxChrome();
    const entering = state.lightbox.dataset.active !== "true";
    state.lightbox.dataset.active = "true";
    // Stop in-flight grid previews, not just queued work, while the player loads.
    if (entering) {
      stopAlbumGridLoads(thumbUrl);
      state.grid?.querySelectorAll('.xiv-tile[data-media-mounted="true"]').forEach(tile => {
        if (isVideoUrl(tile.dataset.url || "")) setTileMediaMounted(tile, false);
      });
    }
    if (state.albumPreviews.has(thumbUrl) || (isSiteAlbumImageUrl(thumbUrl) && /\/photos\d*\//i.test(thumbUrl))) {
      showAlbumImage(thumbUrl);
      scheduleLightboxMediaPreload(index);
      return;
    }
    const cover = state.parkFeed?.pending.get(thumbUrl);
    if (cover?.isConnected && cover.querySelector("img")?.src === thumbUrl) {
      // A changed feed may no longer contain this exact card. Read only its
      // own native hover preview; never open a page link or a neighbouring post.
      const preview = () => cover.querySelector("video.preview")?.src?.split("#")[0];
      let src = preview();
      if (!src && typeof PointerEvent === "function") {
        cover.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
        src = preview();
        cover.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
      }
      if (isVideoUrl(src)) {
        promoteParkCover(state.parkFeed, thumbUrl, src);
        if (state.images[index] === src) {
          scheduleLightboxMediaPreload(index);
          return;
        }
      }
    }
    if (isVideoUrl(thumbUrl)) {
      setLightboxVideo(thumbUrl, transition);
      state.root.dataset.lightboxActive = "true";
      scheduleLightboxMediaPreload(index);
      return;
    } else {
      const shown = state.lightbox.querySelector(":scope > img");
      // Reusing a still-decoding img leaves the previous photo visible on slow networks.
      if (shown && shown.dataset.sourceUrl !== thumbUrl) shown.remove();
      const img = ensureLightboxImage();
      img.dataset.xivCanZoom = "false";
      img.fetchPriority = "high";
      img.addEventListener("load", () => updateLightboxZoomHint(img), { once: true });
      const preview = selectedTile?.querySelector(":scope > img");
      const cached = preview?.complete && preview.naturalWidth && preview.dataset.sourceUrl === thumbUrl
        && preview.currentSrc === alternateImageUrl(thumbUrl) ? preview.currentSrc : "";
      setImageSourceWithFallback(img, cached || thumbUrl);
      updateFavoriteButton(thumbUrl);
    }
    state.root.dataset.lightboxActive = "true";
    scheduleLightboxMediaPreload(index);
    scheduleLightboxHighResUpgrade(index, thumbUrl, openToken);
  }

  function closeLightbox(resumeAutoScroll = true) {
    if (!state.lightbox) return;
    cancelAlbumImageLoad();
    clearVideoTransition();
    pauseLightboxMedia();
    endLightboxDrag();
    endStageSwipe();
    state.lightbox.dataset.active = "false";
    state.root.dataset.lightboxActive = "false";
    state.lightbox.dataset.zoom = "fit";
    clearTimeout(state.mediaPreloadTimer);
    clearTimeout(state.highResResolveTimer);
    clearOldMediaPreloads(true);
    clearVideoPreloads();
    if (state.renderQueue.length) scheduleRenderQueue();
    if (resumeAutoScroll) { resumeTileMedia(); resumeAutoScrollAfterLightbox(); }
  }

  function lightboxArrows() {
    return `<button class="xiv-lightbox-zoom" type="button" title="放大（之后可双指或滚轮缩放、拖动查看）">${zoomInIcon()}</button><button class="xiv-lightbox-fav" type="button" title="\u6536\u85cf">${heartIcon()}</button><button class="xiv-lightbox-close" type="button" title="关闭">${closeIcon()}</button><button class="xiv-lightbox-arrow" type="button" data-side="left" aria-label="上一张"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg></button><button class="xiv-lightbox-arrow" type="button" data-side="right" aria-label="下一张"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg></button>`;
  }

  function ensureLightboxChrome() {
    const box = state.lightbox;
    if (!box) return;
    const template = document.createElement("template");
    template.innerHTML = lightboxArrows();
    [...template.content.children].forEach((node) => {
      const selector = node.classList.contains("xiv-lightbox-arrow")
        ? `.xiv-lightbox-arrow[data-side="${node.dataset.side}"]`
        : `.${node.className}`;
      if (!box.querySelector(`:scope > ${selector}`)) box.appendChild(node);
    });
    syncLightboxZoomButton();
  }

  function removeDirectLightboxMedia(except = null) {
    state.lightbox?.querySelectorAll(":scope > img, :scope > video, :scope > iframe, :scope > .xiv-video-frame").forEach((node) => {
      if (node !== except && node.dataset.xivWarm !== "true") node.remove();
    });
  }

  function ensureLightboxImage() {
    ensureLightboxChrome();
    let img = state.lightbox?.querySelector(":scope > img");
    if (!img) {
      pauseLightboxMedia();
      removeDirectLightboxMedia();
      img = document.createElement("img");
      img.alt = "";
      state.lightbox.appendChild(img);
    } else {
      removeDirectLightboxMedia(img);
    }
    return img;
  }

  function heartIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 4.9c-2-2.1-5.2-1.9-7.1.3L12 7.1l-1.7-1.9C8.4 3 5.2 2.8 3.2 4.9 1 7.1 1.1 10.7 3.4 13l8.1 7.6c.3.3.7.3 1 0l8.1-7.6c2.3-2.3 2.4-5.9.2-8.1Z"/></svg>';
  }

  function closeIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5"/></svg>';
  }

  function updateFavoriteButton(saveUrl, sourceUrl = saveUrl) {
    const button = state.lightbox?.querySelector(".xiv-lightbox-fav");
    if (!button) return;
    const key = keyForUrl(sourceUrl || saveUrl);
    button.dataset.url = isFavoriteMediaUrl(saveUrl) ? saveUrl : "";
    button.dataset.sourceUrl = sourceUrl || saveUrl || "";
    button.dataset.favorited = state.favoriteKeys.has(key) ? "true" : "false";
    button.innerHTML = heartIcon();
    button.title = button.dataset.favorited === "true" ? "\u5df2\u4fdd\u5b58" : "\u6536\u85cf";
  }

  function lightboxCurrentImageUrl() {
    const buttonUrl = state.lightbox?.querySelector(".xiv-lightbox-fav")?.dataset.url || "";
    const mediaUrl = state.lightbox?.querySelector("img")?.currentSrc || state.lightbox?.querySelector("img")?.src || "";
    return normalizeMediaUrl(buttonUrl || mediaUrl || state.images[state.index] || "");
  }

  function lightboxLoadedImageUrl() {
    const img = state.lightbox?.querySelector("img");
    if (img?.dataset.albumPreview === "true") return "";
    const loaded = img?.currentSrc || img?.src || "";
    const source = img?.dataset?.sourceUrl || "";
    return normalizeMediaUrl(loaded.startsWith("blob:") ? source : loaded);
  }

  function favoriteFilename(url, index = state.index) {
    let basename = `image-${String(index + 1).padStart(4, "0")}.jpg`;
    let prefix = "";
    try {
      const parsed = new URL(url, location.href);
      const parts = parsed.pathname.split("/").filter(Boolean);
      const last = parts.at(-1) || basename;
      const gallery = parts.length >= 2 ? parts.at(-2) || "" : "";
      const ext = favoriteExtension(url);
      basename = /\.[a-z0-9]{2,5}$/i.test(last)
        ? last.replace(/\.[a-z0-9]{2,5}$/i, `.${ext}`)
        : `${last}.${ext}`;
      prefix = /^[A-Za-z0-9_-]{5,80}$/.test(gallery) ? `${gallery}-` : "";
    } catch {
      // Keep the generated fallback filename.
    }
    const safeName = `${prefix}${basename}`.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim();
    const folder = isVideoUrl(url) ? "视频" : "图片";
    return `${folder}/${safeName || basename}`;
  }

  function favoriteExtension(url) {
    try {
      const parsed = new URL(url, location.href);
      const format = parsed.searchParams.get("format")?.toLowerCase();
      if (format && ["jpg", "jpeg", "png", "webp", "avif", "gif", "mp4", "webm", "mov", "m4v"].includes(format)) return format === "jpeg" ? "jpg" : format;
      const ext = parsed.pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      if (ext && ["jpg", "jpeg", "png", "webp", "avif", "gif", "mp4", "webm", "mov", "m4v"].includes(ext)) return ext === "jpeg" ? "jpg" : ext;
    } catch {
      // Fall through to jpg for image-like URLs without extensions.
    }
    return isVideoUrl(url) ? "mp4" : "jpg";
  }

  function downloadUrlViaBackground(url, filename, options = {}) {
    if (xivUserscriptMode && typeof GM_download === "function") {
      return new Promise((resolve) => {
        try {
          GM_download({
            url,
            name: filename.replace(/^(?:图片|视频)\//, ""),
            saveAs: false,
            onload: () => resolve({ ok: true, via: "GM_download" }),
            onerror: (error) => resolve({ ok: false, error: String(error?.error || error?.message || "download failed") }),
            ontimeout: () => resolve({ ok: false, error: "download timeout" })
          });
        } catch (error) {
          resolve({ ok: false, error: String(error?.message || error) });
        }
      });
    }

    return new Promise((resolve) => {
      try {
        if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
          resolve({ ok: false, error: "extension runtime unavailable" });
          return;
        }
        chrome.runtime.sendMessage({
          type: "XIV_DOWNLOAD_URL",
          url,
          filename,
          referrer: location.href,
          direct: options.direct === true
        }, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(response || { ok: false, error: "no response" });
        });
      } catch (error) {
        resolve({ ok: false, error: String(error?.message || error) });
      }
    });
  }

  function isExtensionContextError(error) {
    return /Extension context invalidated|context invalidated|runtime unavailable|Extension context/i.test(String(error || ""));
  }

  async function downloadUrlViaPageBlob(url, filename) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(url, {
        credentials: "include",
        cache: "force-cache",
        referrer: location.href,
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`page HTTP ${res.status}`);
      const contentType = res.headers.get("content-type") || "";
      if (contentType && !/^image\//i.test(contentType)) throw new Error(`page not image: ${contentType}`);
      const blob = await res.blob();
      if (!blob.size) throw new Error("page empty image");
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename.replace(/^(?:图片|视频)\//, "");
      document.documentElement.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
      return { ok: true, via: "page-blob", bytes: blob.size, contentType: blob.type || contentType };
    } finally {
      clearTimeout(timer);
    }
  }

  function downloadUrlViaDirectAnchor(url, filename) {
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename.replace(/^(?:图片|视频)\//, "");
      a.rel = "noopener";
      document.documentElement.appendChild(a);
      a.click();
      a.remove();
      return { ok: true, via: "direct-anchor" };
    } catch (error) {
      return { ok: false, error: String(error?.message || error), via: "direct-anchor" };
    }
  }

  function debugLog(...args) {
    try {
      console.info("[瀑光]", ...args);
    } catch {
      // Ignore console failures on restricted pages.
    }
  }

  async function siteAlbumFavoriteCandidates(sourceUrl, currentUrl) {
    if (!isKnownGalleryUrl(location.href) && !siteAlbumIdFromUrl(sourceUrl) && !siteAlbumIdFromUrl(currentUrl)) return [];
    const candidates = [];
    const seen = new Set();

    function remember(url) {
      const direct = siteAlbumOriginalImageUrl(url);
      if (!isFavoriteImageUrl(direct)) return;
      const key = keyForUrl(direct);
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push(direct);
    }

    const sourceKey = keyForUrl(sourceUrl || currentUrl || state.images[state.index] || "");
    const urls = [
      currentUrl,
      sourceUrl,
      state.images[state.index] || "",
      state.photoShowByImage.get(sourceKey) || "",
      state.detailByImage.get(sourceKey) || "",
      location.href
    ].filter(Boolean);

    for (const url of [...new Set(urls)]) {
      remember(url);
      siteAlbumDerivedImageCandidates(url).forEach(remember);
    }

    return candidates;
  }

  async function favoriteCurrentImage() {
    if (state.savingFavorite) {
      updateStatus("正在保存，请稍等");
      return;
    }
    if (state.lightbox?.dataset.active !== "true") {
      updateStatus("请先打开大图");
      return;
    }
    const button = state.lightbox?.querySelector(".xiv-lightbox-fav");
    if (!button) {
      updateStatus("当前不是图片或视频");
      return;
    }
    const sourceUrl = button.dataset.sourceUrl || state.images[state.index] || "";
    const loadedUrl = lightboxLoadedImageUrl();
    const currentUrl = loadedUrl || lightboxCurrentImageUrl();
    if (!currentUrl) {
      updateStatus("图片还没有加载出来");
      return;
    }
    const currentIsVideo = isVideoUrl(currentUrl)
      || isVideoUrl(sourceUrl)
      || !!state.lightbox?.querySelector("video, .xiv-video-frame");

    const favoriteKey = keyForUrl(sourceUrl || currentUrl);
    if (button.dataset.favorited === "true" && state.favoriteKeys.has(favoriteKey)) {
      updateStatus("已保存");
      return;
    }

    state.savingFavorite = true;
    button.title = "正在保存";
    try {
      const candidates = [];
      const candidateKeys = new Set();

      function rememberCandidate(candidate) {
        if (!candidate) return;
        if (currentIsVideo ? !isVideoUrl(candidate) : !isFavoriteImageUrl(candidate)) return;
        const key = keyForUrl(candidate);
        if (candidateKeys.has(key)) return;
        candidateKeys.add(key);
        candidates.push(candidate);
      }

      if (currentIsVideo) {
        [currentUrl, sourceUrl, state.images[state.index] || ""].forEach(rememberCandidate);
      } else {
        const siteAlbumCandidates = await siteAlbumFavoriteCandidates(sourceUrl, currentUrl);
        const highResUrl = siteAlbumCandidates.length
          ? ""
          : await resolveHighResUrl(sourceUrl || currentUrl, true);
        [loadedUrl, ...siteAlbumCandidates, highResUrl, currentUrl, sourceUrl]
          .filter(Boolean)
          .forEach((url) => {
            [url, siteAlbumOriginalImageUrl(url)].forEach(rememberCandidate);
          });
      }

      if (!candidates.length && currentIsVideo) {
        const frameUrl = state.lightbox?.querySelector(".xiv-video-frame")?.dataset.mediaUrl || "";
        const videoUrl = state.lightbox?.querySelector("video")?.dataset.mediaUrl || state.lightbox?.querySelector("video")?.currentSrc || "";
        [frameUrl, videoUrl].forEach(rememberCandidate);
      }

      if (!candidates.length) {
        button.title = currentIsVideo ? "没有可保存的视频地址" : "没有可保存的图片地址";
        debugLog("红心保存无候选", { sourceUrl, currentUrl, index: state.index, currentIsVideo });
        updateStatus(currentIsVideo ? "没有可保存的视频地址" : "没有可保存的图片地址");
        return;
      }

      const saveUrl = candidates[0];
      updateStatus(`保存 ${saveUrl.split("/").pop() || (currentIsVideo ? "视频" : "图片")}`);
      let result = null;
      if (currentIsVideo || isSiteAlbumImageUrl(saveUrl)) {
        result = await downloadUrlViaBackground(saveUrl, favoriteFilename(saveUrl), { direct: true });
      } else {
        try {
          result = await downloadUrlViaPageBlob(saveUrl, favoriteFilename(saveUrl));
        } catch (error) {
          result = { ok: false, error: String(error?.message || error), via: "page-blob" };
        }
      }
      if (!result?.ok && !currentIsVideo && !isSiteAlbumImageUrl(saveUrl)) {
        const fallback = await downloadUrlViaBackground(saveUrl, favoriteFilename(saveUrl));
        result = fallback?.ok ? fallback : {
          ok: false,
          error: `${result?.error || "page failed"}; ${fallback?.error || "background failed"}`
        };
      }
      if (!result?.ok && (currentIsVideo || isExtensionContextError(result?.error))) {
        result = downloadUrlViaDirectAnchor(saveUrl, favoriteFilename(saveUrl));
      }
      debugLog("红心保存结果", { url: saveUrl, result });
      if (!result?.ok) {
        button.title = "保存失败，可重试";
        button.dataset.favorited = "false";
        updateStatus(isExtensionContextError(result?.error)
          ? "扩展已重载，请刷新页面后再保存"
          : result?.error ? `保存失败：${result.error}` : "保存失败");
        return;
      }

      state.favoriteKeys.add(keyForUrl(sourceUrl || saveUrl));
      state.favoriteKeys.add(keyForUrl(saveUrl));
      updateFavoriteButton(saveUrl, sourceUrl || saveUrl);
      updateStatus("已保存");
    } catch (error) {
      button.title = "保存失败，可重试";
      button.dataset.favorited = "false";
      const message = error?.message || error;
      updateStatus(`保存失败：${message}`);
    } finally {
      state.savingFavorite = false;
    }
  }

  function videoGestureSeekTime(video, value) {
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !Number.isFinite(value)) return null;
    // A VOD seek can fetch a new range. Restricting it to the currently
    // advertised seekable window can silently turn a forward swipe into no-op.
    return Math.max(0, Math.min(video.duration - 0.05, value));
  }

  function createVideoGestureSurface(video) {
    const doc = video.ownerDocument, view = doc.defaultView;
    const coarse = view.matchMedia?.("(any-pointer: coarse)")?.matches || view.innerWidth <= 820
      || (typeof window !== "undefined" && window.__flowLensMobileCenterPatch);
    if (!coarse) return { element: video, cleanup() {} };
    const element = doc.createElement("div");
    element.className = "xiv-video-gesture-surface";
    element.setAttribute("aria-label", "视频手势区：左右滑动快进快退，长按两倍速");
    element.style.cssText = "position:fixed;z-index:4;background:transparent;touch-action:none;user-select:none;-webkit-user-select:none;pointer-events:auto;";
    const sync = () => {
      const rect = video.getBoundingClientRect();
      const controls = Math.min(64, Math.max(40, rect.height * 0.2));
      Object.assign(element.style, {left:`${rect.left || 0}px`,top:`${rect.top || 0}px`,width:`${rect.width}px`,height:`${Math.max(0, rect.height - controls)}px`});
      element.hidden = !video.isConnected || rect.width <= 0 || rect.height <= controls;
    };
    let frame = 0, disposed = false;
    const scheduleSync = () => {
      if (disposed || frame) return;
      frame = view.requestAnimationFrame(() => {
        frame = 0;
        if (!disposed) sync();
      });
    };
    (video.closest("#xiv-lightbox") || doc.body).appendChild(element);
    sync();
    const resize = view.ResizeObserver ? new view.ResizeObserver(scheduleSync) : null;
    resize?.observe(video);
    view.addEventListener("resize", scheduleSync);
    view.visualViewport?.addEventListener("resize", scheduleSync);
    view.visualViewport?.addEventListener("scroll", scheduleSync);
    doc.addEventListener("scroll", scheduleSync, { capture: true, passive: true });
    video.addEventListener("loadedmetadata", scheduleSync);
    return {element, cleanup() {
      disposed = true;
      if (frame) view.cancelAnimationFrame(frame);
      resize?.disconnect();
      view.removeEventListener("resize", scheduleSync);
      view.visualViewport?.removeEventListener("resize", scheduleSync);
      view.visualViewport?.removeEventListener("scroll", scheduleSync);
      doc.removeEventListener("scroll", scheduleSync, true);
      video.removeEventListener("loadedmetadata", scheduleSync);
      element.remove();
    }};
  }

  function installVideoGestures(video) {
    if (video.__flowLensGestureCleanup) return;
    const doc = video.ownerDocument;
    const view = doc.defaultView;
    const surface = createVideoGestureSurface(video);
    const target = surface.element;
    const rawTouch = "ontouchstart" in view || typeof view.TouchEvent === "function";
    let gesture = null, holdTimer = 0, feedbackTimer = 0, hud = null, suppressUntil = 0;
    const bindings = [];
    const listen = (target, name, handler, options = false) => {
      target.addEventListener(name, handler, options);
      bindings.push(() => target.removeEventListener(name, handler, options));
    };
    const claim = event => { event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.(); };
    const show = text => {
      clearTimeout(feedbackTimer);
      if (!hud) {
        hud = doc.createElement("div");
        hud.className = "xiv-video-gesture-hint";
        hud.setAttribute("role", "status");
        hud.style.cssText = "position:fixed;left:50%;top:18%;transform:translateX(-50%);z-index:2147483647;padding:9px 16px;border-radius:20px;background:#000b;color:#fff;font:600 15px/1.4 system-ui;pointer-events:none;white-space:nowrap";
        (video.closest("#xiv-lightbox") || doc.body).appendChild(hud);
      }
      hud.textContent = text;
      hud.hidden = false;
    };
    const hide = () => { if (hud) hud.hidden = true; };
    const reset = () => {
      clearTimeout(holdTimer); holdTimer = 0;
      clearTimeout(feedbackTimer);
      const old = gesture; gesture = null;
      if (old?.boosted) {
        try { video.playbackRate = old.rate; } catch {}
      }
      if (old?.captured) { try { target.releasePointerCapture?.(old.id); } catch {} }
      hide();
    };
    const current = () => gesture && video.isConnected && state.lightbox?.dataset.active === "true"
      && gesture.source === video.dataset.sourceAttempt;
    const clock = seconds => {
      const value = Math.max(0, Math.floor(seconds));
      return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
    };
    const down = event => {
      if (event.pointerType !== "touch" && event.pointerType !== "pen" && !(target !== video && event.pointerType === "mouse")) return;
      if (gesture) { reset(); return; }
      if (event.isPrimary === false || event.button > 0 || state.lightbox?.dataset.active !== "true") return;
      const rect = video.getBoundingClientRect();
      // The bottom native play/seek/volume/fullscreen controls own their input.
      if (rect.width <= 0 || rect.height <= 0 || event.clientY >= rect.bottom - Math.min(56, rect.height * 0.25)) return;
      gesture = {id:event.pointerId,x:event.clientX,y:event.clientY,width:rect.width,height:rect.height,time:Number(video.currentTime)||0,
        rate:video.playbackRate || 1,source:video.dataset.sourceAttempt,mode:"pending",boosted:false,target:null,input:event.input || "pointer"};
      if (target !== video || event.input === "touch") claim(event);
      holdTimer = view.setTimeout(() => {
        if (!current() || gesture.mode !== "pending" || video.paused || video.ended) return;
        try {
          video.playbackRate = 2;
          gesture.boosted = true; gesture.mode = "hold";
          suppressUntil = Date.now() + 800;
          show("2× 播放 · 松手恢复");
        } catch { reset(); }
      }, 450);
    };
    const move = event => {
      if (!gesture || gesture.id !== event.pointerId) return;
      if (!current()) { reset(); return; }
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (gesture.mode === "pending" && Math.max(Math.abs(dx), Math.abs(dy)) > 12) {
        clearTimeout(holdTimer);
        if (event.pointerType !== "mouse" && Math.abs(dy) >= Math.abs(dx) * 1.2) {
          gesture.mode = "navigate";
        } else if (Math.abs(dx) >= Math.abs(dy) * 1.2 && videoGestureSeekTime(video, gesture.time) !== null) {
          gesture.mode = "seek";
        } else { reset(); return; }
        if (gesture.input !== "touch") { try { target.setPointerCapture?.(event.pointerId); gesture.captured = true; } catch {} }
      }
      if (gesture.mode === "hold" || gesture.mode === "navigate") { claim(event); return; }
      if (gesture.mode !== "seek") return;
      claim(event);
      const span = Math.min(120, Math.max(15, video.duration * 0.25));
      gesture.target = videoGestureSeekTime(video, gesture.time + dx / gesture.width * span);
      if (gesture.target === null) return;
      const delta = Math.round(gesture.target - gesture.time);
      show(`${delta >= 0 ? "快进 +" : "快退 "}${delta}秒  ${clock(gesture.target)} / ${clock(video.duration)}`);
    };
    const up = event => {
      if (!gesture || gesture.id !== event.pointerId) return;
      // Quick flicks may contain only a final coordinate or lose pointer capture.
      if (current() && gesture.mode !== "hold" && Number.isFinite(event.clientX)) move(event);
      if (!gesture) return;
      const consumed = gesture.mode === "seek" || gesture.mode === "navigate" || gesture.boosted;
      const distance = event.clientY - gesture.y;
      const navigate = current() && gesture.mode === "navigate"
        && Math.abs(distance) >= Math.max(40, Math.min(72, gesture.height * .12));
      const tap = current() && gesture.mode === "pending" && target !== video;
      if (consumed) {
        claim(event);
        suppressUntil = Date.now() + 700;
        state.lightboxSuppressClickUntil = suppressUntil;
      }
      let feedback = "";
      if (current() && gesture.mode === "seek" && gesture.target !== null) {
        const time = videoGestureSeekTime(video, gesture.target);
        if (time !== null) {
          try {
            video.currentTime = time;
            feedback = Math.abs(video.currentTime - time) > 1 && !video.seeking ? "视频源未能跳转，请使用底部进度条重试" : `跳转到 ${clock(time)}`;
          } catch { feedback = "视频源暂不支持跳转"; }
        }
      }
      reset();
      if (navigate) { showAdjacentImage(distance < 0 ? 1 : -1, true); return; }
      if (feedback) { show(feedback); feedbackTimer = view.setTimeout(hide, 1200); }
      if (tap) {
        claim(event); suppressUntil = Date.now() + 700;
        if (video.paused || video.ended) requestVideoPlayback(video, true);
        else video.pause();
      }
    };
    const cancel = event => {
      if (!event || event.pointerId === undefined || gesture?.id === event.pointerId) {
        if (gesture?.boosted || gesture?.mode === "seek" || gesture?.mode === "navigate") suppressUntil = Date.now() + 700;
        reset();
      }
    };
    const oldTouchAction = video.style.touchAction;
    video.style.touchAction = "none";
    const pointer = handler => event => { if (event.pointerType !== "touch" || (!rawTouch && gesture?.input !== "touch")) handler(event); };
    listen(target, "pointerdown", pointer(down), true);
    listen(target, "pointermove", pointer(move), {capture:true,passive:false});
    listen(target, "pointerup", pointer(up), true);
    listen(target, "pointercancel", pointer(cancel), true);
    // Listen to raw touch events even when PointerEvent exists. Native video
    // controls can cancel the pointer stream while touchend is still delivered.
    const touchEvent = (event, touch) => ({input:"touch",pointerType:"touch",pointerId:touch.identifier,
      clientX:touch.clientX,clientY:touch.clientY,button:0,isPrimary:true,
      preventDefault:()=>event.preventDefault(),stopPropagation:()=>event.stopPropagation(),stopImmediatePropagation:()=>event.stopImmediatePropagation?.()});
    const touchStart = event => {
      if (event.touches.length !== 1) { cancel(); return; }
      if (gesture?.input === "pointer") reset();
      down(touchEvent(event, event.touches[0]));
    };
    const touchMove = event => {
      if (!gesture || gesture.input !== "touch") return;
      if (event.touches.length !== 1) { cancel(); return; }
      const touch = [...event.touches].find(t => t.identifier === gesture.id);
      if (touch) move(touchEvent(event, touch));
    };
    const touchEnd = event => {
      if (!gesture || gesture.input !== "touch") return;
      const touch = [...event.changedTouches].find(t => t.identifier === gesture.id);
      if (touch) up(touchEvent(event, touch));
    };
    listen(target, "touchstart", touchStart, {capture:true,passive:false});
    listen(view, "touchmove", touchMove, {capture:true,passive:false});
    listen(view, "touchend", touchEnd, {capture:true,passive:false});
    listen(view, "touchcancel", () => cancel(), {capture:true,passive:false});
    listen(target, "click", event => {
      if (Date.now() < suppressUntil) { claim(event); return; }
      if (target !== video) { claim(event); if (video.paused || video.ended) requestVideoPlayback(video, true); else video.pause(); }
    }, true);
    listen(target, "contextmenu", event => { if (gesture || Date.now() < suppressUntil) claim(event); }, true);
    // A native control pause during a drag must not discard the pending seek.
    listen(video, "pause", () => { if (gesture?.mode !== "seek" && gesture?.mode !== "navigate") cancel(); });
    listen(video, "ended", () => cancel());
    listen(doc, "visibilitychange", () => { if (doc.visibilityState === "hidden") cancel(); });
    listen(view, "blur", () => cancel());
    // A finger may leave the video before a capture was established.
    listen(view, "pointermove", pointer(move), {capture:true,passive:false});
    listen(view, "pointerup", pointer(up), true);
    listen(view, "pointercancel", pointer(cancel), true);
    video.__flowLensGestureCleanup = () => {
      reset();
      bindings.forEach(remove => remove());
      surface.cleanup();
      hud?.remove();
      video.style.touchAction = oldTouchAction;
      delete video.__flowLensGestureCleanup;
    };
  }

  function videoFrameSrcDoc() {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#000}video{display:block;width:100%;height:100%;object-fit:contain;background:#000}</style></head><body></body></html>`;
  }

  function preconnectVideoSource(url) {
    if (!url || navigator.connection?.saveData || /^(?:slow-)?2g$/.test(navigator.connection?.effectiveType || "")) return;
    try {
      const source = new URL(videoSourceCandidates(normalizeMediaUrl(url))[0], location.href);
      if (!/^https?:$/.test(source.protocol) || source.origin === location.origin) return;
      if (state.videoConnectionHint?.href === `${source.origin}/`) return;
      state.videoConnectionHint?.remove();
      const hint = document.createElement("link");
      hint.rel = "preconnect";
      hint.href = source.origin;
      document.head?.appendChild(hint);
      state.videoConnectionHint = hint;
    } catch {
      // Connection hints are optional; the media request still starts normally.
    }
  }

  function rememberVideoTime(video) {
    const url = video?.dataset?.mediaUrl || video?.dataset?.sourceUrl || video?.currentSrc || video?.src || "";
    const time = Number(video?.currentTime || 0);
    if (!url || !Number.isFinite(time) || time <= 0) return;
    state.videoTimeByImage.set(keyForUrl(normalizeMediaUrl(url)), time);
  }

  function clearGridVideoIntent(keepUrl = "") {
    const intent = state.gridVideoIntent;
    if (!intent) return;
    state.gridVideoIntent = null;
    clearTimeout(intent.timer);
    if (intent.url !== keepUrl) discardVideoPreload(intent.url);
  }

  function canWarmGridVideo() {
    const connection = navigator.connection;
    return state.active && state.lightbox.dataset.active !== "true" && !document.hidden
      && state.settings?.videoPreview !== false && !connection?.saveData
      && !/^(?:(?:slow-)?2g|3g)$/.test(connection?.effectiveType || "");
  }

  // Warm a single reusable player. Wait for the candidate to settle so a
  // fling across many rows does not issue a request for each passing clip.
  function warmGridVideo(tile, pointed = false, pressed = false) {
    const url = normalizeMediaUrl(tile.dataset.url);
    const previous = state.gridVideoIntent;
    if (previous?.tile === tile && previous.url === url) {
      if (state.videoPreloads.has(url) || (!pressed && (!pointed || previous.pointed))) {
        previous.pointed ||= pointed;
        return;
      }
    }
    clearGridVideoIntent(url);
    const intent = state.gridVideoIntent = { tile, url, pointed };
    const start = () => {
      if (intent !== state.gridVideoIntent || !canWarmGridVideo() || !tile.isConnected
        || tile.hidden || normalizeMediaUrl(tile.dataset.url) !== url || state.videoPreloads.size) return;
      startVideoPreload(url, false, true);
    };
    if (pressed) start();
    else intent.timer = setTimeout(start, pointed ? 80 : 180);
  }

  function planGridVideo(visible, upcoming, viewport, range) {
    if (!canWarmGridVideo()) return clearGridVideoIntent();
    const current = state.gridVideoIntent;
    if (current?.pointed && visible.some(item => item.tile === current.tile)) return;
    if (range.fast) {
      if (current && (!state.nearMediaTiles.has(current.tile) || !state.videoPreloads.has(current.url))) clearGridVideoIntent();
      return;
    }
    // A card without a poster already has its own first-frame request.
    const eligible = ({ tile }) => isVideoUrl(tile.dataset.url) && tile.querySelector(":scope > img")
      && videoSourceCandidates(tile.dataset.url).length > 1;
    const center = (viewport.top + viewport.bottom) / 2;
    const distance = ({ rect }) => Math.abs((rect.top + rect.bottom) / 2 - center);
    const candidate = visible.filter(eligible).sort((a, b) => distance(a) - distance(b))[0]
      || upcoming.find(eligible);
    if (candidate) warmGridVideo(candidate.tile);
    else clearGridVideoIntent();
  }

  function queueGridVideoIntent(event) {
    if (state.xProfiles) {
      const pressed = event.type === "pointerdown";
      if (pressed ? event.button !== 0 : event.pointerType !== "mouse" || event.buttons) return;
      const tile = event.target.closest?.(".xiv-tile");
      if (canWarmGridVideo() && tile && !tile.hidden && isVideoUrl(tile.dataset.url)
        && tile.querySelector(":scope > img") && videoSourceCandidates(tile.dataset.url).length > 1) {
        warmGridVideo(tile, true, pressed);
      }
      return;
    }
    if (event.pointerType !== "mouse" || event.buttons || !state.active || state.lightbox.dataset.active === "true"
      || state.settings?.videoPreview === false || navigator.connection?.saveData
      || /^(?:(?:slow-)?2g|3g)$/.test(navigator.connection?.effectiveType || "")) return;
    const tile = event.target.closest?.(".xiv-tile");
    if (!tile || tile.hidden || state.gridVideoIntent?.tile === tile || !isVideoUrl(tile.dataset.url)
      || !tile.querySelector(":scope > img")) return;
    const url = normalizeMediaUrl(tile.dataset.url);
    if (videoSourceCandidates(url).length < 2) return;
    clearGridVideoIntent();
    const intent = state.gridVideoIntent = { tile, url };
    // Hover only the poster under the pointer, never all visible videos.
    intent.timer = setTimeout(() => {
      if (state.gridVideoIntent !== intent || !state.active || !tile.isConnected || !tile.matches(":hover")
        || tile.hidden || state.lightbox.dataset.active === "true" || document.visibilityState !== "visible"
        || normalizeMediaUrl(tile.dataset.url) !== url || state.videoPreloads.size) return;
      startVideoPreload(url, true);
      intent.timer = setTimeout(() => { if (state.gridVideoIntent === intent) clearGridVideoIntent(); }, 5000);
    }, 220);
  }

  function takeVideoPreload(url) {
    const entry = state.videoPreloads.get(url);
    if (!entry) return null;
    state.videoPreloads.delete(url);
    clearTimeout(entry.timer);
    entry.cleanup();
    return entry.player;
  }

  function discardVideoPreload(url) {
    const player = takeVideoPreload(url);
    if (!player) return;
    unloadVideoElement(player.video);
    (player.frame || player.video).remove();
  }

  function clearVideoPreloads() {
    if (state.gridVideoIntent) clearGridVideoIntent();
    for (const url of state.videoPreloads.keys()) discardVideoPreload(url);
  }

  function nextVideosForPreload(current) {
    const urls = new Set();
    const limited = navigator.connection?.saveData || /^(?:slow-)?2g$/.test(navigator.connection?.effectiveType || "");
    if (limited) return [];
    const limit = !current || window.innerWidth <= 820 || navigator.connection?.effectiveType === "3g"
      ? 1 : window.location?.hostname === "x.810114.xyz" ? 2 : VIDEO_PRELOAD_AHEAD;
    for (let step = 1; step < state.images.length && urls.size < limit; step += 1) {
      const index = (state.index + step) % state.images.length;
      const url = state.images[index];
      if (!isVideoUrl(url) || !mediaMatchesFilter(url)) continue;
      const tile = state.grid?.querySelector(`.xiv-tile[data-index="${index}"]`);
      if (tile?.hidden || tile?.style.display === "none" || window.__flowLensMediaFilter?.reasonFor?.(url, tile)) continue;
      const normalized = normalizeMediaUrl(url);
      if (normalized !== current) urls.add(normalized);
    }
    return [...urls];
  }

  function preloadVideoAfterPhoto(index) {
    if (state.index !== index || document.visibilityState === "hidden" || state.lightbox?.dataset.active !== "true") return;
    const [next] = nextVideosForPreload("");
    for (const url of state.videoPreloads.keys()) {
      if (url !== next) discardVideoPreload(url);
    }
    if (!next || state.videoPreloads.has(next)) return;
    // Keep the current original at high priority. During rapid swipes the
    // lightbox timer is cancelled before any speculative video is requested.
    const token = state.lightbox.dataset.openToken;
    state.mediaPreloadTimer = setTimeout(() => {
      if (state.lightbox?.dataset.active !== "true" || state.lightbox.dataset.openToken !== token
        || state.index !== index || state.lightboxVideoPlayer || document.visibilityState === "hidden"
        || state.videoPreloads.has(next) || nextVideosForPreload("")[0] !== next) return;
      startVideoPreload(next);
    }, 160);
  }

  function preloadNextVideos(player) {
    const { video } = player;
    if (state.lightboxVideoPlayer !== player || !video.isConnected || video.paused || video.seeking
      || video.ended || video.readyState < 3 || document.visibilityState === "hidden"
      || state.lightbox?.dataset.active !== "true") return;
    const connection = navigator.connection;
    if (connection?.saveData || /^(?:slow-)?2g$/.test(connection?.effectiveType || "")) return;
    let capacity = VIDEO_PRELOAD_CONCURRENCY;
    const mobileLongClip = videoSourceRequests.get(video)?.mobile && video.duration >= 30;
    if (video.readyState < 4 || mobileLongClip) {
      const time = video.currentTime;
      const remaining = Math.max(0, video.duration - time);
      const ahead = Math.min(mobileLongClip ? 5 : 1.25, remaining);
      let buffered = false;
      for (let i = 0; i < video.buffered.length; i += 1) {
        if (video.buffered.start(i) <= time && video.buffered.end(i) >= time + ahead) {
          if (video.buffered.end(i) < time + Math.min(3, remaining)) {
            if (state.videoPreloads.size) return;
            capacity = 1;
          }
          buffered = true;
          break;
        }
      }
      if (!buffered) return;
    }
    let loading = 0;
    for (const entry of state.videoPreloads.values()) if (entry.player.video.readyState < 2) loading += 1;
    for (const url of player.upcoming) {
      if (loading >= capacity) break;
      if (state.videoPreloads.has(url) || player.preloadFailures.has(url)) continue;
      startVideoPreload(url);
      loading += 1;
    }
  }

  function startVideoPreload(url, metadataOnly = false, grid = false) {
    const player = createLightboxVideoPlayer(url);
    const { video, frame } = player;
    if (metadataOnly) video.preload = "metadata";
    const refill = () => {
      const current = state.lightboxVideoPlayer;
      if (current) preloadNextVideos(current);
    };
    const failed = () => {
      const current = state.lightboxVideoPlayer;
      current?.preloadFailures.add(url);
      discardVideoPreload(url);
      refill();
    };
    const onError = () => { if (video.dataset.flSourceFailed === "true") failed(); };
    const ready = () => {
      if (video.readyState < 2) return;
      clearTimeout(timer);
      if (grid && !player.active) video.preload = "metadata";
      refill();
    };
    const timer = setTimeout(() => { if (video.readyState < 2) failed(); }, 30000);
    video.addEventListener("canplay", ready);
    video.addEventListener("loadeddata", ready);
    video.addEventListener("error", onError);
    state.videoPreloads.set(url, { player, timer, cleanup() {
      video.removeEventListener("canplay", ready);
      video.removeEventListener("loadeddata", ready);
      video.removeEventListener("error", onError);
    } });
    if (frame) state.lightbox.appendChild(frame);
    else {
      state.root.appendChild(video);
      setVideoSourceWithFallback(video, url);
    }
  }

  function createLightboxVideoPlayer(url) {
    const framed = videoSourceCandidates(url).length > 1;
    const player = {
      url,
      active: false,
      video: createVideoElement(url, {
        preload: "auto", allowFallback: !isCloudDriveMediaUrl(url), loop: false, deferSource: true
      }),
      frame: null
    };
    if (!framed) {
      player.video.hidden = true;
      return player;
    }

    const iframe = document.createElement("iframe");
    player.frame = iframe;
    iframe.title = "video-player";
    iframe.dataset.xivWarm = "true";
    iframe.hidden = true;
    iframe.referrerPolicy = "no-referrer";
    iframe.allow = "autoplay; fullscreen; encrypted-media; picture-in-picture";
    iframe.sandbox = "allow-scripts allow-same-origin allow-forms allow-presentation";
    iframe.addEventListener("load", () => {
      if (!iframe.isConnected || (state.lightbox?.dataset.active !== "true"
        && state.videoPreloads.get(url)?.player !== player)) return;
      const frameDoc = iframe.contentDocument;
      if (!frameDoc?.body || player.video.isConnected) return;
      // Keep the no-referrer document and its media element attached when this
      // player becomes visible. Reparenting the iframe would restart the load.
      frameDoc.body.appendChild(player.video);
      if (player.active) activateLightboxVideo(player);
      else setVideoSourceWithFallback(player.video, url);
    }, { once: true });
    iframe.srcdoc = videoFrameSrcDoc();
    return player;
  }

  function activateLightboxVideo(player) {
    const { video, frame, url } = player;
    video.hidden = false;
    if (video.preload === "metadata") video.preload = "auto";
    video.dataset.mediaUrl = url;
    video.dataset.flLightboxVideo = "true";
    video.dataset.xivCanZoom = "false";
    video.controls = true;
    video.muted = false;
    video.defaultMuted = false;
    video.volume = 1;
    video.autoplay = true;
    const startTime = state.videoTimeByImage.get(keyForUrl(url)) || 0;
    const resume = () => {
      if (startTime > 0 && Number.isFinite(video.duration) && startTime < video.duration - 0.5) {
        try { video.currentTime = startTime; } catch {}
      }
      if (!frame) updateLightboxZoomHint(video);
    };
    if (video.readyState >= 1) resume();
    else video.addEventListener("loadedmetadata", resume, { once: true });
    if (frame) {
      for (const name of ["timeupdate", "pause", "seeked"]) video.addEventListener(name, () => rememberVideoTime(video));
      video.addEventListener("ended", () => {
        if (!frame.isConnected || !video.isConnected || state.lightbox?.dataset.active !== "true") return;
        state.lightbox.dataset.flVideoEnded = "true";
        window.dispatchEvent(new CustomEvent("flowlens:video-ended", { detail: { url } }));
      });
    } else {
      video.addEventListener("loadeddata", () => updateLightboxZoomHint(video));
    }
    const warm = () => preloadNextVideos(player);
    video.addEventListener("playing", warm);
    video.addEventListener("progress", warm);
    video.addEventListener("timeupdate", warm);
    const yieldBandwidth = () => {
      if (state.lightboxVideoPlayer !== player || video.readyState >= 3) return;
      for (const [url, entry] of state.videoPreloads) {
        if (entry.player.video.readyState < 2 || (videoSourceRequests.get(video)?.mobile && video.duration >= 30)) {
          discardVideoPreload(url);
        }
      }
    };
    for (const name of ["waiting", "seeking"]) video.addEventListener(name, yieldBandwidth);
    installVideoGestures(video);

    const request = videoSourceRequests.get(video);
    if (request) {
      // Do not let an old background timer consume the user's startup budget.
      if ((request.profile || request.mobile) && !request.autoplay && video.readyState < 2) {
        request.startedAt = Date.now();
        request.progressAt = request.mobile && (request.progressAt || video.readyState >= 1) ? request.startedAt : 0;
      }
      // Reuse the actual buffer, including a request still in flight. Changing
      // src or calling load() here would discard the buffered first frame.
      request.autoplay = true;
      armVideoSourceTimeout(video, request);
      requestVideoPlayback(video);
    } else {
      setVideoSourceWithFallback(video, url, true);
    }
  }

  function setLightboxVideo(url, transition = null) {
    url = normalizeMediaUrl(url);
    let player = takeVideoPreload(url);
    if (player?.video.error || player?.video.dataset.flSourceFailed === "true") {
      unloadVideoElement(player.video);
      (player.frame || player.video).remove();
      player = null;
    }
    player ||= createLightboxVideoPlayer(url);

    pauseLightboxMedia();
    ensureLightboxChrome();
    removeDirectLightboxMedia(player.frame);
    updateFavoriteButton(url);
    player.active = true;
    player.upcoming = nextVideosForPreload(url);
    player.preloadFailures = new Set();
    state.lightboxVideoPlayer = player;
    for (const cached of state.videoPreloads.keys()) {
      if (!player.upcoming.includes(cached)) discardVideoPreload(cached);
    }
    showVideoLoading(player);
    if (player.frame) {
      const { frame, video } = player;
      delete frame.dataset.xivWarm;
      frame.hidden = false;
      frame.className = "xiv-video-frame";
      frame.dataset.mediaUrl = url;
      const size = videoSizeFromUrl(url);
      if (size) frame.style.setProperty("--xiv-video-ratio", String(size.width / size.height));
      if (!frame.isConnected) state.lightbox.appendChild(frame);
      if (video.isConnected) activateLightboxVideo(player);
    } else {
      state.lightbox.appendChild(player.video);
      activateLightboxVideo(player);
    }
    playVideoTransition(transition, player.frame || player.video);
  }

  function unloadVideoElement(video) {
    if (!video) return;
    videoSourceRequests.get(video)?.backup?.cancel();
    video.__flowLensGestureCleanup?.();
    try {
      rememberVideoTime(video);
      video.pause();
    } catch {
      // Ignore media pause failures.
    }
    try {
      clearTimeout(Number(video.dataset.loadTimer || 0));
      videoSourceRequests.delete(video);
      video.dataset.sourceAttempt = String(Number(video.dataset.sourceAttempt || 0) + 1);
      delete video.dataset.flLightboxVideo;
      video.removeAttribute("src");
      video.querySelectorAll("source").forEach((source) => source.removeAttribute("src"));
      video.load();
    } catch {
      // Some browser media elements can throw while being torn down.
    }
  }

  function pauseLightboxMedia() {
    state.lightboxVideoPlayer = null;
    state.videoLoading?.remove();
    state.videoLoading = null;
    state.lightbox?.querySelectorAll("video").forEach((video) => {
      unloadVideoElement(video);
    });
    state.lightbox?.querySelectorAll("iframe[data-media-url]").forEach((iframe) => {
      try { iframe.contentDocument?.querySelectorAll("video").forEach(unloadVideoElement); } catch {}
      const url = normalizeMediaUrl(iframe.dataset.mediaUrl || "");
      iframe.contentWindow?.postMessage({ type: "XIV_VIDEO_CONTROL", action: "pause", url }, "*");
      iframe.remove();
    });
  }

  function onVideoFrameMessage(event) {
    const message = event.data || {};
    if (message.type !== "XIV_VIDEO_TIME") return;
    const frame = state.lightbox?.querySelector("iframe[data-media-url]");
    if (!frame || event.source !== frame.contentWindow || message.url !== frame.dataset.mediaUrl) return;
    const url = normalizeMediaUrl(String(message.url || ""));
    const time = Number(message.currentTime || 0);
    if (message.eventName === "ended" && state.lightbox?.dataset.active === "true") {
      state.lightbox.dataset.flVideoEnded = "true";
    }
    if (!url || !Number.isFinite(time) || time <= 0) return;
    state.videoTimeByImage.set(keyForUrl(url), time);
  }

  function showAdjacentImage(delta, videosOnly = false) {
    if (!state.images.length) return false;
    let next = state.index;
    for (let step = 0; step < state.images.length; step += 1) {
      next = (next + delta + state.images.length) % state.images.length;
      if (videosOnly && next === state.index) return false;
      if (videosOnly && !isVideoUrl(state.images[next])) continue;
      const tile = state.grid?.querySelector(`.xiv-tile[data-index="${next}"]`);
      const blocked = window.__flowLensMediaFilter?.reasonFor?.(state.images[next], tile);
      if (mediaMatchesFilter(state.images[next]) && !blocked && (!tile || (!tile.hidden && tile.style.display !== "none"))) break;
      if (step === state.images.length - 1) return false;
    }
    state.lightboxGestureToken = Date.now();
    openLightbox(next, delta);
    return true;
  }

  function actualZoomCssSize(media) {
    if (!media) return null;
    const width = media.naturalWidth || media.videoWidth || 0;
    const height = media.naturalHeight || media.videoHeight || 0;
    if (!width || !height) return null;
    const dpr = Math.max(1, Number(window.devicePixelRatio || 1));
    return {
      width: Math.max(1, Math.round(width / dpr)),
      height: Math.max(1, Math.round(height / dpr))
    };
  }

  function canActualZoomMedia(media) {
    const size = actualZoomCssSize(media);
    if (!size) return false;
    const rect = media.getBoundingClientRect?.();
    const currentWidth = Math.max(1, rect?.width || media.clientWidth || 1);
    const currentHeight = Math.max(1, rect?.height || media.clientHeight || 1);
    return size.width > currentWidth + 1 || size.height > currentHeight + 1;
  }

  function updateLightboxZoomHint(media = state.lightbox?.querySelector("img, video")) {
    if (!media) return;
    const zoomable = canActualZoomMedia(media);
    media.dataset.xivCanZoom = zoomable ? "true" : "false";
    media.title = zoomable ? "1:1 放大" : "";
  }

  function syncLightboxZoomButton() {
    const button = state.lightbox?.querySelector(".xiv-lightbox-zoom");
    if (!button) return;
    const active = state.lightbox?.dataset.zoom === "actual";
    const percent = Math.max(100, Math.round(Number(state.lightbox?.dataset.wheelZoom || 1) * 100));
    button.dataset.active = active ? "true" : "false";
    button.title = active
      ? `恢复适应屏幕（当前 ${percent}%）`
      : "放大（之后可双指或滚轮缩放、拖动查看）";
    button.setAttribute("aria-label", button.title);
    const wanted = active ? "out" : "in";
    if (button.dataset.zoomIcon !== wanted) {
      button.dataset.zoomIcon = wanted;
      button.innerHTML = active ? zoomOutIcon() : zoomInIcon();
    }
  }

  function waitForVideoActualZoom(video) {
    if (!video || video.tagName !== "VIDEO" || video.dataset.xivPendingActual === "true") return;
    video.dataset.xivPendingActual = "true";
    updateStatus("等待视频尺寸");
    const apply = () => {
      video.dataset.xivPendingActual = "false";
      if (!video.isConnected || state.lightbox?.dataset.active !== "true") return;
      if (!prepareActualZoomMedia(video)) return;
      state.lightbox.dataset.zoom = "actual";
      centerActualLightboxMedia();
      updateStatus("1:1");
    };
    video.addEventListener("loadedmetadata", apply, { once: true });
    video.addEventListener("loadeddata", apply, { once: true });
  }

  function prepareActualZoomMedia(media) {
    const size = actualZoomCssSize(media);
    const lb = state.lightbox;
    if (!size || !lb) return false;
    const srcKey = media.currentSrc || media.src || media.dataset?.mediaUrl || "";
    const cachedKey = `${srcKey}|${media.naturalWidth || media.videoWidth || 0}x${media.naturalHeight || media.videoHeight || 0}|${window.devicePixelRatio || 1}`;
    media.dataset.xivActualKey = cachedKey;
    const currentFitWidth = Number(media.dataset.xivFitWidth || 0) || Math.max(1, media.getBoundingClientRect?.().width || media.clientWidth || 1);
    const currentFitHeight = Number(media.dataset.xivFitHeight || 0) || Math.max(1, media.getBoundingClientRect?.().height || media.clientHeight || 1);
    if (size.width <= currentFitWidth + 1 && size.height <= currentFitHeight + 1) {
      media.dataset.xivCanZoom = "false";
      media.title = "";
      return false;
    }
    media.style.setProperty("--xiv-actual-width", `${size.width}px`);
    media.style.setProperty("--xiv-actual-height", `${size.height}px`);
    media.dataset.xivCanZoom = "true";
    media.title = "1:1 放大";
    return true;
  }

  function centerActualLightboxMedia() {
    const lb = state.lightbox;
    if (!lb || lb.dataset.active !== "true" || lb.dataset.zoom !== "actual") return;
    const media = lb.querySelector("img, video");
    if (!media) return;
    const openToken = lb.dataset.openToken;
    const run = () => {
      if (state.lightbox !== lb || lb.dataset.active !== "true" || lb.dataset.zoom !== "actual" || lb.dataset.openToken !== openToken
        || lb.querySelector("img, video") !== media || lb.dataset.dragging === "true" || lb.dataset.flDragging === "true") return;
      const left = Math.max(0, Math.round((lb.scrollWidth - lb.clientWidth) / 2));
      const top = Math.max(0, Math.round((lb.scrollHeight - lb.clientHeight) / 2));
      if (Math.abs(lb.scrollLeft - left) >= 1 || Math.abs(lb.scrollTop - top) >= 1) lb.scrollTo({ left, top, behavior: "auto" });
    };
    // Reading scroll extents flushes the new zoom layout. Commit its position
    // in the same task, without painting at the old position for one frame.
    run();
    if (media.tagName === "IMG" && !media.complete) media.addEventListener("load", run, { once: true });
  }

  function toggleLightboxZoom() {
    if (!state.lightbox) return;
    const job = state.albumImageLoad;
    if (job?.preview) {
      job.zoomRequested = !job.zoomRequested;
      job.wheel = null;
      job.status.hidden = false;
      return;
    }
    const zoomed = state.lightbox.dataset.zoom === "actual";
    if (zoomed) {
      state.lightbox.dataset.zoom = "fit";
      delete state.lightbox.dataset.pinchZoom;
      delete state.lightbox.dataset.wheelZoom;
      state.lightbox.scrollTo?.({ top: 0, left: 0, behavior: "auto" });
    } else {
      const media = state.lightbox.querySelector("img, video");
      if (!prepareActualZoomMedia(media)) {
        if (media?.tagName === "VIDEO" && !(media.videoWidth && media.videoHeight)) {
          waitForVideoActualZoom(media);
          return;
        }
        const rect = media?.getBoundingClientRect?.();
        if (!media || !rect?.width || !rect?.height) return;
        const factor = 1.5;
        media.dataset.xivWheelBaseWidth = String(Math.max(1, Math.round(rect.width)));
        media.dataset.xivWheelBaseHeight = String(Math.max(1, Math.round(rect.height)));
        media.dataset.xivWheelZoomKey = `${media.currentSrc || media.src || media.dataset?.mediaUrl || ""}|${media.naturalWidth || media.videoWidth || 0}x${media.naturalHeight || media.videoHeight || 0}`;
        media.style.setProperty("--xiv-actual-width", `${Math.round(rect.width * factor)}px`);
        media.style.setProperty("--xiv-actual-height", `${Math.round(rect.height * factor)}px`);
        state.lightbox.dataset.wheelZoom = String(factor);
      }
      state.lightbox.dataset.zoom = "actual";
      centerActualLightboxMedia();
    }
    syncLightboxZoomButton();
  }

  function onLightboxClick(event) {
    if (state.lightbox?.dataset.active !== "true") return;
    if (!state.lightbox.contains(event.target)) return;
    if (event.target?.closest?.(".xiv-lightbox-slideshow")) return;
    if (event.target?.closest?.("#xiv-lightbox video")) return;
    if (event.target?.closest?.(".xiv-video-gesture-surface, .xiv-video-gesture-hint")) return;
    claimEvent(event);
    if (Date.now() < state.lightboxSuppressClickUntil) return;
    if (event.target?.closest?.(".xiv-image-status")) {
      state.lightboxGestureToken = Date.now();
      openLightbox(state.index);
      return;
    }
    if (event.target?.closest?.(".xiv-video-loading") || (event.target === state.lightbox && state.videoLoading)) {
      const video = state.lightboxVideoPlayer?.video;
      if (video?.dataset.flSourceFailed === "true") {
        setLightboxVideo(state.images[state.index]);
      } else if (video?.paused) requestVideoPlayback(video, true);
      return;
    }
    if (event.target?.closest?.(".xiv-lightbox-zoom")) {
      toggleLightboxZoom();
      return;
    }
    if (event.target?.closest?.(".xiv-lightbox-fav")) {
      favoriteCurrentImage();
      return;
    }
    if (event.target?.closest?.(".xiv-lightbox-close")) {
      closeLightbox();
      return;
    }
    const arrow = event.target?.closest?.(".xiv-lightbox-arrow");
    if (arrow) {
      showAdjacentImage(arrow.dataset.side === "right" ? 1 : -1);
      return;
    }
    if (event.target?.matches?.("img, video, iframe")) {
      toggleLightboxZoom();
      return;
    }
    closeLightbox();
  }

  function beginImagePinch(event, media) {
    const box = state.lightbox;
    const drag = state.lightboxDrag;
    if (!drag?.touch || drag.pointerId === event.pointerId) return false;
    claimEvent(event);
    if (state.lightboxPinch) return true;
    const rect = media.getBoundingClientRect();
    if (!rect.width || !rect.height) return true;
    const a = { id: drag.pointerId, x: drag.currentX, y: drag.currentY };
    const b = { id: event.pointerId, x: event.clientX, y: event.clientY };
    const fit = Math.min(media.naturalWidth || rect.width, box.clientWidth, box.clientHeight * rect.width / rect.height);
    state.lightboxPinch = {
      media, a, b, fit, width: rect.width, height: rect.height,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      anchorX: ((a.x + b.x) / 2 - rect.left) / rect.width,
      anchorY: ((a.y + b.y) / 2 - rect.top) / rect.height
    };
    state.lightboxSwipe = null;
    drag.moved = true;
    box.dataset.pinchZoom = "true";
    event.target.setPointerCapture?.(event.pointerId);
    return true;
  }

  function moveImagePinch(event, pinch) {
    const { a, b, media, width, height, fit } = pinch;
    const point = event.pointerId === a.id ? a : event.pointerId === b.id ? b : null;
    if (!point || !media.isConnected) return;
    claimEvent(event);
    point.x = event.clientX;
    point.y = event.clientY;
    const box = state.lightbox;
    const scale = Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance;
    const next = Math.min(Math.max(width, fit * 5), Math.max(fit, width * scale));
    media.style.setProperty("--xiv-actual-width", next + "px");
    media.style.setProperty("--xiv-actual-height", (height * next / width) + "px");
    box.dataset.wheelZoom = String(next / fit);
    // Correct for automatic margins when one axis is smaller than the screen.
    const rect = media.getBoundingClientRect();
    box.scrollLeft += rect.left + rect.width * pinch.anchorX - (a.x + b.x) / 2;
    box.scrollTop += rect.top + rect.height * pinch.anchorY - (a.y + b.y) / 2;
  }

  function onLightboxPointerDown(event) {
    if (state.lightbox?.dataset.active !== "true" || event.button !== 0) return;
    if (event.target?.closest?.("#xiv-lightbox video")) return;
    if (event.target?.closest?.(".xiv-video-gesture-surface, .xiv-video-gesture-hint")) return;
    if (event.target?.closest?.(".xiv-lightbox-fav, .xiv-lightbox-close, .xiv-lightbox-arrow, .xiv-lightbox-slideshow, .xiv-lightbox-zoom, .xiv-image-status")) return;
    const touchImage = event.pointerType === "touch" && state.lightbox.dataset.zoom === "actual"
      && state.lightbox.querySelector(":scope > img");
    if (touchImage && beginImagePinch(event, touchImage)) return;
    if (touchImage || (state.lightbox.dataset.zoom === "actual" && event.target?.matches?.("img, video"))) {
      claimEvent(event);
      state.lightboxDrag = {
        pointerId: event.pointerId,
        touch: !!touchImage, currentX: event.clientX, currentY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        left: state.lightbox.scrollLeft,
        top: state.lightbox.scrollTop,
        moved: false
      };
      state.lightbox.dataset.dragging = "true";
      event.target.setPointerCapture?.(event.pointerId);
      return;
    }
    const loadingVideo = !!event.target?.closest?.(".xiv-video-loading");
    state.lightboxSwipe = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      loadingVideo,
      moved: false
    };
    // The poster may disappear if the video becomes ready mid-swipe.
    (loadingVideo ? state.lightbox : event.target)?.setPointerCapture?.(event.pointerId);
  }

  function onLightboxPointerMove(event) {
    if (state.lightboxPinch) return moveImagePinch(event, state.lightboxPinch);
    const drag = state.lightboxDrag;
    if (drag && drag.pointerId === event.pointerId && state.lightbox) {
      claimEvent(event);
      drag.currentX = event.clientX;
      drag.currentY = event.clientY;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
      state.lightbox.scrollLeft = drag.left - dx;
      state.lightbox.scrollTop = drag.top - dy;
      return;
    }
    const swipe = state.lightboxSwipe;
    if (!swipe || swipe.pointerId !== event.pointerId) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      swipe.moved = true;
      claimEvent(event);
    }
  }

  function endLightboxDrag(event = null) {
    const pinch = state.lightboxPinch;
    if (pinch && event) {
      const point = event.pointerId === pinch.a.id ? pinch.b : event.pointerId === pinch.b.id ? pinch.a : null;
      if (!point) return;
      state.lightboxPinch = null;
      state.lightboxSuppressClickUntil = Date.now() + 350;
      state.lightboxDrag = {
        pointerId: point.id, touch: true, moved: true, pinched: true,
        x: point.x, y: point.y, currentX: point.x, currentY: point.y,
        left: state.lightbox.scrollLeft, top: state.lightbox.scrollTop
      };
      return;
    }
    state.lightboxPinch = null;
    const job = state.albumImageLoad;
    if (job?.commit) {
      requestAnimationFrame(job.commit);
      job.commit = null;
    }
    const drag = state.lightboxDrag;
    if (drag) {
      if (event && drag.pointerId !== event.pointerId) return;
      if (drag.moved) state.lightboxSuppressClickUntil = Date.now() + (drag.pinched ? 350 : 180);
      if (drag.pinched && event && Number(state.lightbox.dataset.wheelZoom) <= 1.01) toggleLightboxZoom();
      state.lightboxDrag = null;
      if (state.lightbox) delete state.lightbox.dataset.dragging;
      return;
    }
    const swipe = state.lightboxSwipe;
    if (!swipe) return;
    if (event && swipe.pointerId !== event.pointerId) return;
    state.lightboxSwipe = null;
    if (!event || event.type === "pointercancel" || state.lightbox?.dataset.active !== "true") return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const threshold = Math.max(42, Math.min(window.innerWidth, window.innerHeight) * 0.09);
    if (swipe.loadingVideo) {
      if (absY < threshold || absY < absX * 1.2) return;
      claimEvent(event);
      state.lightboxSuppressClickUntil = Date.now() + 260;
      showAdjacentImage(dy < 0 ? 1 : -1, true);
      return;
    }
    if (!swipe.moved) return;
    if (Math.max(absX, absY) < threshold) return;
    claimEvent(event);
    state.lightboxSuppressClickUntil = Date.now() + 260;
    if (absX >= absY) {
      showAdjacentImage(dx < 0 ? 1 : -1);
    } else {
      showAdjacentImage(dy < 0 ? 1 : -1);
    }
  }

  function onStagePointerDown(event) {
    // Edge swipes used to close the image stream. They conflict with normal
    // horizontal browsing and are intentionally disabled on touch devices.
    state.viewerSwipe = null;
  }

  function onStagePointerMove(event) {
    state.viewerSwipe = null;
  }

  function endStageSwipe(event = null) {
    state.viewerSwipe = null;
  }

  function zoomInIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M10.5 7.5v6M7.5 10.5h6"/></svg>';
  }

  function zoomOutIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5M7.5 10.5h6"/></svg>';
  }

  function lightboxWheelZoom(event) {
    const lb = state.lightbox;
    const media = lb?.querySelector("img, video");
    if (!lb || !media) return false;
    const job = state.albumImageLoad;
    if (job?.preview === media) {
      const { deltaX, deltaY, clientX, clientY } = event;
      job.wheel = { deltaX, deltaY, clientX, clientY };
      job.zoomRequested = false;
      job.status.hidden = false;
      return true;
    }
    const rect = media.getBoundingClientRect?.();
    if (!rect?.width || !rect?.height) return false;

    const sourceKey = media.currentSrc || media.src || media.dataset?.mediaUrl || "";
    const zoomKey = `${sourceKey}|${media.naturalWidth || media.videoWidth || 0}x${media.naturalHeight || media.videoHeight || 0}`;
    if (media.dataset.xivWheelZoomKey !== zoomKey || !media.dataset.xivWheelBaseWidth) {
      media.dataset.xivWheelZoomKey = zoomKey;
      media.dataset.xivWheelBaseWidth = String(Math.max(1, Math.round(rect.width)));
      media.dataset.xivWheelBaseHeight = String(Math.max(1, Math.round(rect.height)));
      lb.dataset.wheelZoom = "1";
    }

    const current = Number(lb.dataset.wheelZoom || 1);
    const direction = event.deltaY < 0 || event.deltaX < 0 ? 1 : -1;
    const next = Math.max(1, Math.min(4, current * (direction > 0 ? 1.12 : 0.89)));
    const anchorX = (event.clientX + lb.scrollLeft) / Math.max(1, lb.scrollWidth);
    const anchorY = (event.clientY + lb.scrollTop) / Math.max(1, lb.scrollHeight);

    if (next <= 1.03) {
      lb.dataset.zoom = "fit";
      delete lb.dataset.pinchZoom;
      delete lb.dataset.wheelZoom;
      delete media.dataset.xivWheelBaseWidth;
      delete media.dataset.xivWheelBaseHeight;
      delete media.dataset.xivWheelZoomKey;
      media.style.removeProperty("--xiv-actual-width");
      media.style.removeProperty("--xiv-actual-height");
      lb.scrollTo?.({ left: 0, top: 0, behavior: "auto" });
      updateStatus("适应屏幕");
      syncLightboxZoomButton();
      return true;
    }

    const baseWidth = Number(media.dataset.xivWheelBaseWidth || rect.width);
    const baseHeight = Number(media.dataset.xivWheelBaseHeight || rect.height);
    media.style.setProperty("--xiv-actual-width", `${Math.round(baseWidth * next)}px`);
    media.style.setProperty("--xiv-actual-height", `${Math.round(baseHeight * next)}px`);
    lb.dataset.zoom = "actual";
    lb.dataset.wheelZoom = String(next);
    media.dataset.xivCanZoom = "true";
    updateStatus(`${Math.round(next * 100)}%`);
    syncLightboxZoomButton();
    requestAnimationFrame(() => {
      lb.scrollLeft = Math.max(0, Math.round(anchorX * lb.scrollWidth - event.clientX));
      lb.scrollTop = Math.max(0, Math.round(anchorY * lb.scrollHeight - event.clientY));
    });
    return true;
  }

  function onLightboxWheel(event) {
    if (state.lightbox?.dataset.active !== "true") return;
    if (!state.lightbox.contains(event.target)) return;
    claimEvent(event);
    if (state.lightbox.dataset.zoom === "actual" || event.ctrlKey || event.altKey) {
      lightboxWheelZoom(event);
      return;
    }
    const now = Date.now();
    if (now - state.lastLightboxWheelAt < 220) return;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(delta) < 4) return;
    state.lastLightboxWheelAt = now;
    showAdjacentImage(delta > 0 ? 1 : -1);
  }

  window.__flowLensHandleLightboxZoomWheel = lightboxWheelZoom;

  function claimEvent(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  }

  function discoverNearbyPages() {
    const activeUrl = activeGalleryQueueUrl();
    if (isXchinaPhotoUrl(activeUrl)) return;
    if (isZttaotuUrl(activeUrl)) return;
    const prefix = galleryPrefixFromUrl(activeUrl);
    const n = pageNumberFromUrl(activeUrl);
    if (!prefix || !n) return;
    const discoveryWindow = galleryDiscoveryWindow(activeUrl);
    for (let i = Math.max(1, n - discoveryWindow); i <= n + discoveryWindow; i += 1) {
      const url = galleryPageUrlFromPrefix(prefix, i);
      if (url) state.pageUrls.add(url);
    }
  }

  function onKeydown(event) {
    const target = event.target;
    if (target?.matches?.(".xd-search") && event.key !== "Escape") return;
    const isTyping = target?.matches?.("input, textarea, select, [contenteditable='true'], [contenteditable='']");
    if (!state.active && !isTyping && event.key.toLowerCase() === "g") {
      claimEvent(event);
      openViewer();
      return;
    }
    if (!state.active) return;
    if (!isTyping && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) {
      cancelViewerPositionRestoreForUser(event);
    }
    if (state.lightbox?.dataset.active === "true" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      claimEvent(event);
      if (event.repeat) return;
      showAdjacentImage(event.key === "ArrowRight" ? 1 : -1);
      return;
    }
    const queuePrevKey = event.key === "ArrowLeft";
    const queueNextKey = event.key === "ArrowRight";
    if (!isTyping && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && (queuePrevKey || queueNextKey)) {
      claimEvent(event);
      if (event.repeat) return;
      navigateGalleryQueue(queueNextKey ? 1 : -1);
      return;
    }
    if (event.key === "Escape") {
      claimEvent(event);
      const openPanel = [state.galleryQueuePanel, state.settingsPanel, state.diagnosticsPanel]
        .find((panel) => panel?.dataset.open === "true");
      if (openPanel) openPanel.dataset.open = "false";
      else if (state.lightbox?.dataset.active === "true") closeLightbox();
      else closeViewer();
    } else if (!isTyping && event.key.toLowerCase() === "g") {
      claimEvent(event);
      closeViewer();
    } else if (event.key === "+" || event.key === "=") {
      claimEvent(event);
      setColumns(state.columns + 1);
    } else if (event.key === "-" || event.key === "_") {
      claimEvent(event);
      setColumns(state.columns - 1);
    } else if (event.key.toLowerCase() === "f") {
      claimEvent(event);
      toggleFullscreen();
    } else if (event.key.toLowerCase() === "t") {
      claimEvent(event);
      toggleTheme();
    } else if (event.key.toLowerCase() === "d") {
      claimEvent(event);
      downloadZip();
    } else if (event.key.toLowerCase() === "a") {
      claimEvent(event);
      toggleAutoScroll();
    } else if (event.key === "[" || event.key === "{") {
      claimEvent(event);
      setAutoScrollSpeed(state.autoScrollSpeed - 1);
    } else if (event.key === "]" || event.key === "}") {
      claimEvent(event);
      setAutoScrollSpeed(state.autoScrollSpeed + 1);
    } else if (event.key === "Home") {
      claimEvent(event);
      state.stage.scrollTo({ top: 0, behavior: "smooth" });
    } else if (event.key === "End") {
      claimEvent(event);
      state.stage.scrollTo({ top: state.stage.scrollHeight, behavior: "smooth" });
    }
  }

  function onKeyRelease(event) {
    if (!state.active || state.lightbox?.dataset.active !== "true") return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      claimEvent(event);
    }
  }

  function onScroll() {
    if (!state.stage) return;
    const now = Date.now();
    const position = state.stage.scrollTop;
    const delta = position - (state.tileScrollTop ?? position);
    const elapsed = Math.max(16, now - (state.lastStageScrollAt || 0));
    if (delta) {
      const speed = delta / Math.min(80, elapsed);
      const previous = state.tileScrollVelocity || 0;
      // Hold the peak briefly over uneven wheel events. A slower frame should
      // not cancel a row that will be requested again on the next tick.
      if (speed * previous <= 0 || now >= state.tileScrollPeakUntil || Math.abs(speed) >= Math.abs(previous)) {
        state.tileScrollVelocity = speed;
        state.tileScrollPeakUntil = now + 300;
      }
    }
    state.tileScrollTop = position;
    state.lastStageScrollAt = now;
    scheduleTileMediaReconcile(Math.abs(delta) > state.stage.clientHeight / 2 ? 0 : 24);
    scheduleViewerPositionSave();
    pumpVideoPreviewQueue();
    const nearBottom = state.stage.scrollTop + state.stage.clientHeight > state.stage.scrollHeight - 1800;
    if (nearBottom && state.parkFeed?.failures >= 3) void loadParkPage(state.parkFeed, true);
    else if (nearBottom) fetchRemainingPages();
  }

  function installControlApi() {
    window.__flowLensControl = {
      openProfileTag(tag) {
        if (state.active && isGenericX810114Page() && typeof tag === "string" && tag) toggleGalleryQueuePanel(tag);
      },
      refreshMediaFilter(tiles) { applyMediaFilter(tiles); updateCounter(); },
      getMediaFilter() {
        return state.mediaFilter;
      },
      setMediaFilter(value) {
        setMediaFilter(value);
        return state.mediaFilter;
      },
      isLightboxOpen() {
        return state.lightbox?.dataset.active === "true";
      },
      getLightboxIndex() {
        return state.index;
      },
      showAdjacent(delta = 1) {
        if (state.lightbox?.dataset.active !== "true") return false;
        return showAdjacentImage(delta >= 0 ? 1 : -1);
      },
      openLightboxIndex(index) {
        if (!state.active || !Number.isInteger(index) || index < 0 || index >= state.images.length) return false;
        state.lightboxGestureToken = Date.now();
        void openLightbox(index);
        return true;
      },
      restorePageLock,
      playVideo: requestVideoPlayback,
      retryFailedPages() {
        if (state.fetching) return Promise.resolve(false);
        state.failedPages.clear();
        state.galleryFailureCount = 0;
        return fetchRemainingPages(GALLERY_FETCH_BATCH, true);
      },
      currentPageBookmarkUrl() {
        return normalizedPageUrl(state.galleryQueueCurrentUrl || location.href);
      },
      currentPageBookmarkTitle() {
        return cleanPageTitle(state.galleryQueueCurrentTitle || document.title, pageBookmarkHost(state.galleryQueueCurrentUrl || location.href));
      },
      loadSavedPage(url) {
        return loadSavedPageInPlace(url);
      },
      loadGallery(url) { return switchGalleryTarget(url); },
      getSessionSnapshot() {
        return currentViewerPosition();
      },
      getAdapterStatus() {
        return siteAdapterStatus();
      },
      getPerformanceStatus() {
        const tiles = state.grid?.querySelectorAll(".xiv-tile") || [];
        return { tiles: tiles.length, mountedMedia: state.grid?.querySelectorAll('.xiv-tile[data-media-mounted="true"]')?.length || 0, previewLoading: state.videoPreviewLoading, previewCached: state.previewPosterCache.size };
      }
    };
  }

  function siteAdapterStatus() {
    const adapters = [];
    if (isGenericX810114Page()) adapters.push("x.810114 通用页");
    if (isX810114ProfilePage()) adapters.push("x.810114 主页队列");
    if (state.cosluna) adapters.push("Cosluna 图集");
    if (state.parkDirectory || state.parkAuthors) adapters.push("FLJ 作者切组");
    if (state.parkFeed) adapters.push("FLJ 分页与视频");
    if (isXchinaPhotoUrl(state.galleryQueueCurrentUrl || location.href)) adapters.push("xchina 图库");
    if (isPhotoGalleryPage(state.galleryQueueCurrentUrl || location.href)) adapters.push("分页图库");
    if (isPornpicsGalleryPage(state.galleryQueueCurrentUrl || location.href)) adapters.push("PornPics 图集");
    if (isCloudDriveFilesPage(state.galleryQueueCurrentUrl || location.href)) adapters.push("115/CloudDrive 文件页");
    if (isBuonduaPage(state.galleryQueueCurrentUrl || location.href)) adapters.push("Buondua 文章");
    if (isZttaotuUrl(state.galleryQueueCurrentUrl || location.href)) adapters.push("ZTTaoTu 专题");
    if (window.__flowLensMediaFilter?.readConfig?.().enabled) adapters.push("广告识别中心");
    if (window.__flowLensVirtualMasonry) adapters.push("虚拟瀑布流");

    const sourceUrl = state.galleryQueueCurrentUrl || location.href;
    const strategy = state.parkFeed ? "按原站列表滚动加载" : isGenericX810114Page()
      ? (state.x810114ApiMode ? "API 采集 + 动态观察" : "页面采集 + 动态观察")
      : isPhotoGalleryPage(sourceUrl)
        ? "分页发现 + 后台补齐"
        : "当前页面扫描 + 动态观察";

    return {
      site: (() => { try { return new URL(sourceUrl).hostname; } catch { return location.hostname; } })(),
      url: sourceUrl,
      adapters: adapters.length ? adapters : ["通用媒体扫描"],
      strategy,
      media: {
        total: state.images.length,
        visible: filteredImages().length,
        expected: state.expectedImages || 0,
        rejected: state.rejectedCount,
        collected: state.collectedCount,
        rendered: state.renderedKeys.size,
        queuedRender: state.renderQueue.length
      },
      pages: {
        known: state.pageUrls.size,
        fetched: state.fetchedPages.size,
        failures: state.galleryFailureCount,
        fetching: state.fetching
      },
      queue: {
        index: state.galleryQueueIndex,
        total: state.galleryQueue.length,
        title: state.galleryQueueCurrentTitle || document.title || ""
      },
      settings: {
        filter: state.mediaFilter,
        columns: state.columns,
        videoPreview: state.settings?.videoPreview !== false
      }
    };
  }

  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === "XIV_TOGGLE") {
        if (state.active) closeViewer();
        else openViewer();
      }
    });
  }

  if (state.parkDirectory) document.addEventListener("click", rememberParkDirectory, true);
  installControlApi();
  window.addEventListener("flowlens:settings-updated", () => { loadSettings(); if (state.root) applySettings(); });
  ensureUi();
  maybeAutoOpenFromGalleryQueue();
})();

// FlowLens module: src/core/optimizer.js
(() => {
  if (window.__flowLensUxPatch) return;
  window.__flowLensUxPatch = true;

  const SETTINGS_KEY = "flowlens-settings-v2";
  const FILTER_KEY = "flowlens-media-filter-v1";
  const KEEP_ACTIONS = new Set(["auto", "full", "prev-set", "next-set", "queue-list", "top", "settings", "close"]);
  const VIDEO_RE = /\.(mp4|webm|mov|m4v)(?:[?#]|$)/i;
  let mutationTimer = 0;
  let lightboxObserver = null;
  let lastSwitchDirection = "fade";
  let swipeStart = null;

  const css = `
    html.xiv-active,
    html.xiv-active body { margin: 0 !important; padding: 0 !important; background: #000 !important; overscroll-behavior: none !important; }
    #xiv-root { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100dvh !important; max-height: 100dvh !important; overflow: hidden !important; background: #050505 !important; transform: none !important; }
    #xiv-root[data-theme="light"] { background: #f4f4f1 !important; color: #141414 !important; }
    @supports not (height: 100dvh) { #xiv-root { height: 100vh !important; max-height: 100vh !important; } }
    #xiv-root::before { content: ""; position: fixed; left: 0; right: 0; top: 0; height: max(env(safe-area-inset-top, 0px), 1px); background: #050505; z-index: 2; pointer-events: none; }
    #xiv-root[data-theme="light"]::before { background: #f4f4f1; }
    #xiv-stage { inset: 0 !important; width: 100% !important; height: 100% !important; box-sizing: border-box !important; padding-top: calc(54px + env(safe-area-inset-top, 0px)) !important; padding-right: max(6px, env(safe-area-inset-right, 0px)) !important; padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px)) !important; padding-left: max(6px, env(safe-area-inset-left, 0px)) !important; background: transparent !important; }
    #xiv-topbar { top: 0 !important; padding-top: calc(8px + env(safe-area-inset-top, 0px)) !important; background: linear-gradient(to bottom, rgba(0,0,0,.9), rgba(0,0,0,.36), rgba(0,0,0,0)) !important; }
    #xiv-root[data-theme="light"] #xiv-topbar { background: linear-gradient(to bottom, rgba(244,244,241,.92), rgba(244,244,241,.45), rgba(244,244,241,0)) !important; }
    #xiv-topbar .xiv-pill { background: transparent !important; border: 0 !important; color: #fff !important; padding: 0 4px !important; box-shadow: none !important; backdrop-filter: none !important; text-shadow: 0 1px 2px rgba(0,0,0,.72), 0 0 10px rgba(0,0,0,.46) !important; }
    #xiv-topbar [data-xiv]:not([data-xiv="auto"]):not([data-xiv="full"]):not([data-xiv="prev-set"]):not([data-xiv="next-set"]):not([data-xiv="queue-list"]):not([data-xiv="top"]):not([data-xiv="settings"]):not([data-xiv="close"]), #xiv-topbar .xiv-select[data-xiv="filter"] { display: none !important; }
    #xiv-topbar .xiv-actions { gap: 8px !important; flex-wrap: nowrap !important; }
    #xiv-root[data-lightbox-active="true"] #xiv-topbar { justify-content: flex-end !important; gap: 0 !important; padding: 8px 10px !important; pointer-events: none !important; }
    #xiv-root[data-lightbox-active="true"] #xiv-topbar .xiv-pill { display: none !important; }
    #xiv-root[data-lightbox-active="true"] #xiv-topbar .xiv-actions { max-width: calc(100vw - 20px) !important; gap: 7px !important; flex-wrap: nowrap !important; justify-content: flex-end !important; overflow: visible !important; pointer-events: auto !important; }
    #xiv-root[data-lightbox-active="true"] #xiv-topbar .xiv-btn { min-width: 38px !important; width: 38px !important; height: 38px !important; padding: 0 !important; flex: 0 0 38px !important; }
    #xiv-root[data-lightbox-active="true"] #xiv-topbar [data-xiv="prev-set"], #xiv-root[data-lightbox-active="true"] #xiv-topbar [data-xiv="next-set"], #xiv-root[data-lightbox-active="true"] #xiv-topbar [data-xiv="queue-list"], #xiv-root[data-lightbox-active="true"] #xiv-topbar [data-xiv="top"] { display: none !important; }
    html.xiv-fl-launch-hidden #xiv-launch { display: none !important; }
    .xiv-fl-filter-select { height: 34px; min-width: 108px; border-radius: 999px; border: 1px solid rgba(255,255,255,.18); background: rgba(18,18,20,.72); color: #fff; padding: 0 28px 0 12px; font: 800 13px/1 system-ui, sans-serif; }
    #xiv-root[data-theme="light"] .xiv-fl-filter-select { background: rgba(255,255,255,.86); color: #151515; border-color: rgba(0,0,0,.12); }
    .xiv-fl-stepper { display: inline-flex; align-items: center; gap: 8px; min-height: 34px; }
    .xiv-fl-stepper button { width: 34px; height: 34px; border: 1px solid rgba(255,255,255,.18); border-radius: 999px; background: rgba(18,18,20,.72); color: #fff; font: 900 18px/1 system-ui, sans-serif; cursor: pointer; }
    .xiv-fl-stepper strong { min-width: 46px; text-align: center; font: 850 13px/1 system-ui, sans-serif; }
    #xiv-root[data-theme="light"] .xiv-fl-stepper button { background: rgba(255,255,255,.86); color: #151515; border-color: rgba(0,0,0,.12); }
    #xiv-root [data-panel="settings"] small { display: none !important; }
    #xiv-lightbox img, #xiv-lightbox video, #xiv-lightbox iframe, #xiv-lightbox .xiv-video-frame { will-change: transform, opacity; backface-visibility: hidden; }
    #xiv-lightbox .xiv-fl-media-anim { animation: none !important; opacity: 1 !important; transform: none !important; }
    #xiv-lightbox[data-fl-dir="next-y"] .xiv-fl-media-anim { animation-name: xivFlNextY; }
    #xiv-lightbox[data-fl-dir="prev-y"] .xiv-fl-media-anim { animation-name: xivFlPrevY; }
    #xiv-lightbox[data-fl-dir="next-x"] .xiv-fl-media-anim { animation-name: xivFlNextX; }
    #xiv-lightbox[data-fl-dir="prev-x"] .xiv-fl-media-anim { animation-name: xivFlPrevX; }
    #xiv-lightbox[data-fl-dir="fade"] .xiv-fl-media-anim { animation-name: xivFlFade; }
    @keyframes xivFlNextY { from { opacity:.18; transform:translate3d(0,8vh,0) scale(.985); } to { opacity:1; transform:translate3d(0,0,0) scale(1); } }
    @keyframes xivFlPrevY { from { opacity:.18; transform:translate3d(0,-8vh,0) scale(.985); } to { opacity:1; transform:translate3d(0,0,0) scale(1); } }
    @keyframes xivFlNextX { from { opacity:.18; transform:translate3d(8vw,0,0) scale(.985); } to { opacity:1; transform:translate3d(0,0,0) scale(1); } }
    @keyframes xivFlPrevX { from { opacity:.18; transform:translate3d(-8vw,0,0) scale(.985); } to { opacity:1; transform:translate3d(0,0,0) scale(1); } }
    @keyframes xivFlFade { from { opacity:.25; transform:scale(.985); } to { opacity:1; transform:scale(1); } }
    @media (max-width: 820px) { #xiv-topbar { justify-content: space-between !important; align-items:flex-start !important; gap: 6px !important; padding-right: max(8px, env(safe-area-inset-right, 0px)) !important; padding-left: max(8px, env(safe-area-inset-left, 0px)) !important; } #xiv-topbar .xiv-pill { display: inline-flex !important; } #xiv-topbar .xiv-actions { flex-wrap: nowrap !important; justify-content:flex-end !important; max-width: calc(100vw - 104px) !important; gap: 6px !important; overflow: visible !important; } #xiv-topbar .xiv-btn { min-width: 36px !important; width: 36px !important; height: 36px !important; padding: 0 !important; flex: 0 0 36px !important; } #xiv-topbar .xiv-btn span { display: none !important; } #xiv-root[data-lightbox-active="true"] #xiv-topbar .xiv-btn { min-width: 34px !important; width: 34px !important; height: 34px !important; flex: 0 0 34px !important; } #xiv-stage { padding-top: calc(58px + env(safe-area-inset-top, 0px)) !important; } #xiv-lightbox img, #xiv-lightbox video { max-width: 100vw !important; max-height: 100dvh !important; } }
  `;

  function injectStyle() { if (document.getElementById("xiv-fl-ux-patch-style")) return; const style = document.createElement("style"); style.id = "xiv-fl-ux-patch-style"; style.textContent = css; document.documentElement.appendChild(style); }
  function readSettings() { const extensionSettings = window.__flowLensSettingsStore?.read?.(); if (extensionSettings) return extensionSettings; try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") || {}; } catch { return {}; } }
  function saveSettings(patch) { if (window.__flowLensSettingsStore?.write) return window.__flowLensSettingsStore.write(patch); const settings = { ...readSettings(), ...patch }; try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); window.__flowLensSyncGlobalSettings?.(patch); } catch { /* ignore */ } return settings; }
  function launchHidden() { return readSettings().launchHidden === true; }
  function applyLaunchVisibility() { document.documentElement.classList.toggle("xiv-fl-launch-hidden", launchHidden()); }
  function getStoredFilter() { const nativeSelect = document.querySelector('#xiv-root [data-xiv="filter"]'); const value = localStorage.getItem(FILTER_KEY) || (nativeSelect ? nativeSelect.value : "all") || "all"; return ["all", "image", "video"].includes(value) ? value : "all"; }
  function mediaTypeOfTile(tile) { const url = (tile && tile.dataset && tile.dataset.url) || ""; if (VIDEO_RE.test(url)) return "video"; if (tile && tile.querySelector && tile.querySelector("video, .xiv-video-mark")) return "video"; return "image"; }
  function applyFilterDom(value = getStoredFilter()) { const api = window.__flowLensControl; if (api && api.getMediaFilter?.() !== value) api.setMediaFilter?.(value); }
  function setStoredFilter(value) { const next = ["all", "image", "video"].includes(value) ? value : "all"; try { localStorage.setItem(FILTER_KEY, next); } catch { /* ignore */ } const nativeSelect = document.querySelector('#xiv-root [data-xiv="filter"]'); if (nativeSelect && nativeSelect.value !== next) { nativeSelect.value = next; nativeSelect.dispatchEvent(new Event("change", { bubbles: true })); } [0, 80, 180].forEach((delay) => setTimeout(() => applyFilterDom(next), delay)); syncAddonControls(); }
  function ensureToolbarCompact() { document.querySelectorAll("#xiv-topbar [data-xiv]").forEach((el) => { const show = KEEP_ACTIONS.has(el.dataset.xiv); if (el.hidden !== !show) el.hidden = !show; const display = show ? "" : "none"; if (el.style.display !== display) el.style.display = display; }); const filter = document.querySelector('#xiv-topbar .xiv-select[data-xiv="filter"]'); if (filter) { if (!filter.hidden) filter.hidden = true; if (filter.style.display !== "none") filter.style.display = "none"; } }
  function createSettingRow(labelText, control, id) { const label = document.createElement("label"); label.className = "xiv-setting-row"; label.dataset.flAddon = id || "true"; const span = document.createElement("span"); span.textContent = labelText; label.append(span, control); return label; }
  function createStepper(id, minusAction, plusAction) { const box = document.createElement("span"); box.className = "xiv-fl-stepper"; box.dataset.flStepper = id; box.innerHTML = `<button type="button" data-fl-minus>−</button><strong data-fl-value>--</strong><button type="button" data-fl-plus>+</button>`; box.querySelector("[data-fl-minus]").addEventListener("click", (event) => { event.preventDefault(); document.querySelector(`#xiv-root [data-xiv="${minusAction}"]`)?.click(); setTimeout(refreshSteppers, 120); }); box.querySelector("[data-fl-plus]").addEventListener("click", (event) => { event.preventDefault(); document.querySelector(`#xiv-root [data-xiv="${plusAction}"]`)?.click(); setTimeout(refreshSteppers, 120); }); return box; }
  function refreshSteppers() { const settings = readSettings(); const columns = Math.max(2, Math.min(8, Number(settings.columns || 3))); const speed = Math.max(1, Math.min(10, Number(settings.autoScrollSpeed || 3))); const colValue = document.querySelector('[data-fl-stepper="columns"] [data-fl-value]'); const speedValue = document.querySelector('[data-fl-stepper="speed"] [data-fl-value]'); if (colValue && colValue.textContent !== `${columns}列`) colValue.textContent = `${columns}列`; if (speedValue && speedValue.textContent !== `${speed}档`) speedValue.textContent = `${speed}档`; }
  function ensureSettingsAddons() { const panel = document.querySelector('#xiv-root [data-panel="settings"]'); if (!panel) return; if (panel.querySelector('[data-fl-addon="launch-hidden"]')) { refreshSteppers(); return; } const themeRow = panel.querySelector('[data-setting="theme"]')?.closest?.(".xiv-setting-row"); const insertBefore = themeRow || null; const columnsRow = createSettingRow("图片流列数", createStepper("columns", "less", "more"), "columns"); const speedRow = createSettingRow("自动滚动速度", createStepper("speed", "slower", "faster"), "speed"); const hideInput = document.createElement("input"); hideInput.type = "checkbox"; hideInput.dataset.flSetting = "launchHidden"; hideInput.checked = launchHidden(); hideInput.addEventListener("change", () => { saveSettings({ launchHidden: hideInput.checked }); applyLaunchVisibility(); syncAddonControls(); }); const hideRow = createSettingRow("隐藏入口图标（用 G 或 Alt+F 打开）", hideInput, "launch-hidden"); const filterSelect = document.createElement("select"); filterSelect.className = "xiv-fl-filter-select"; filterSelect.dataset.flSetting = "mediaFilter"; filterSelect.innerHTML = '<option value="all">全部</option><option value="image">只看图片</option><option value="video">只看视频</option>'; filterSelect.value = getStoredFilter(); filterSelect.addEventListener("change", () => setStoredFilter(filterSelect.value)); const filterRow = createSettingRow("图片流筛选", filterSelect, "media-filter"); panel.insertBefore(columnsRow, insertBefore); panel.insertBefore(speedRow, insertBefore); panel.insertBefore(hideRow, insertBefore); panel.insertBefore(filterRow, insertBefore); refreshSteppers(); }
  function syncAddonControls() { const hideInput = document.querySelector('[data-fl-setting="launchHidden"]'); if (hideInput) hideInput.checked = launchHidden(); const filterSelect = document.querySelector('[data-fl-setting="mediaFilter"]'); if (filterSelect) filterSelect.value = getStoredFilter(); refreshSteppers(); }
  function isTypingTarget(target) { return target && target.matches && target.matches("input, textarea, select, [contenteditable='true'], [contenteditable='']"); }
  function toggleViewerByPatch() { const root = document.getElementById("xiv-root"); if (root && root.dataset.active === "true") { const close = document.querySelector('#xiv-root [data-xiv="close"]'); if (close) close.click(); return; } const launch = document.getElementById("xiv-launch"); if (launch) launch.click(); }
  function closePanelsOnOutside(event) { const settingsPanel = document.querySelector('#xiv-root [data-panel="settings"]'); const diagnosticsPanel = document.querySelector('#xiv-root [data-panel="diagnostics"]'); const queuePanel = document.querySelector('#xiv-root [data-panel="queue"]'); if ((!settingsPanel || settingsPanel.dataset.open !== "true") && (!diagnosticsPanel || diagnosticsPanel.dataset.open !== "true") && (!queuePanel || queuePanel.dataset.open !== "true")) return; if (event.target && event.target.closest && event.target.closest('[data-panel="settings"], [data-panel="diagnostics"], [data-panel="queue"], [data-xiv="settings"], [data-xiv="diag"], [data-xiv="queue-list"]')) return; if (settingsPanel) settingsPanel.dataset.open = "false"; if (diagnosticsPanel) diagnosticsPanel.dataset.open = "false"; if (queuePanel) queuePanel.dataset.open = "false"; }
  function bindShortcuts() { document.addEventListener("pointerdown", closePanelsOnOutside, true); document.addEventListener("keydown", (event) => { if (isTypingTarget(event.target)) return; if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "f") { event.preventDefault(); event.stopPropagation(); toggleViewerByPatch(); } const lightbox = document.getElementById("xiv-lightbox"); if (lightbox && lightbox.dataset.active === "true") { if (event.key === "ArrowRight") lastSwitchDirection = "next-x"; else if (event.key === "ArrowLeft") lastSwitchDirection = "prev-x"; } }, true); document.addEventListener("wheel", (event) => { const lightbox = document.getElementById("xiv-lightbox"); if (!lightbox || lightbox.dataset.active !== "true" || !lightbox.contains(event.target)) return; const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX; if (Math.abs(delta) > 4) lastSwitchDirection = delta > 0 ? "next-y" : "prev-y"; }, true); document.addEventListener("pointerdown", (event) => { const lightbox = document.getElementById("xiv-lightbox"); if (!lightbox || lightbox.dataset.active !== "true" || !lightbox.contains(event.target)) return; if (event.target && event.target.closest && event.target.closest(".xiv-lightbox-fav, .xiv-lightbox-close, .xiv-lightbox-arrow")) return; swipeStart = { x: event.clientX, y: event.clientY }; }, true); document.addEventListener("pointerup", (event) => { if (!swipeStart) return; const dx = event.clientX - swipeStart.x; const dy = event.clientY - swipeStart.y; swipeStart = null; if (Math.max(Math.abs(dx), Math.abs(dy)) < 28) return; lastSwitchDirection = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? "next-x" : "prev-x") : (dy < 0 ? "next-y" : "prev-y"); }, true); }
  function animateLightboxMedia() { lastSwitchDirection = "fade"; }
  function setImportantStyle(el, key, value) { if (el && (el.style.getPropertyValue(key) !== value || el.style.getPropertyPriority(key) !== "important")) el.style.setProperty(key, value, "important"); }
  function clearStyle(el, keys) { if (!el) return; keys.forEach((key) => { if (el.style.getPropertyValue(key)) el.style.removeProperty(key); }); }
  function isTouchLikeDevice() { return matchMedia("(pointer: coarse)").matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent); }
  function applyLightboxToolbarLayout(active) {
    const topbar = document.getElementById("xiv-topbar");
    const pill = document.querySelector("#xiv-topbar .xiv-pill");
    const actions = document.querySelector("#xiv-topbar .xiv-actions");
    const buttons = document.querySelectorAll("#xiv-topbar .xiv-btn");
    const hidden = document.querySelectorAll('#xiv-topbar [data-xiv="prev-set"], #xiv-topbar [data-xiv="next-set"], #xiv-topbar [data-xiv="queue-list"], #xiv-topbar [data-xiv="top"]');
    if (active) {
      setImportantStyle(topbar, "justify-content", "flex-end");
      setImportantStyle(topbar, "gap", "0");
      setImportantStyle(topbar, "padding", "8px 10px");
      setImportantStyle(topbar, "pointer-events", "none");
      setImportantStyle(pill, "display", "none");
      if (isTouchLikeDevice()) {
        setImportantStyle(actions, "display", "none");
        return;
      }
      setImportantStyle(actions, "max-width", "calc(100vw - 20px)");
      setImportantStyle(actions, "gap", "7px");
      setImportantStyle(actions, "flex-wrap", "nowrap");
      setImportantStyle(actions, "justify-content", "flex-end");
      setImportantStyle(actions, "overflow", "visible");
      setImportantStyle(actions, "pointer-events", "auto");
      buttons.forEach((button) => {
        setImportantStyle(button, "min-width", "38px");
        setImportantStyle(button, "width", "38px");
        setImportantStyle(button, "height", "38px");
        setImportantStyle(button, "padding", "0");
        setImportantStyle(button, "flex", "0 0 38px");
      });
      hidden.forEach((button) => setImportantStyle(button, "display", "none"));
      return;
    }
    clearStyle(topbar, ["justify-content", "gap", "padding", "pointer-events"]);
    clearStyle(pill, ["display"]);
    clearStyle(actions, ["display", "max-width", "gap", "flex-wrap", "justify-content", "overflow", "pointer-events"]);
    buttons.forEach((button) => clearStyle(button, ["min-width", "width", "height", "padding", "flex", "display"]));
  }
  function syncLightboxState() {
    const root = document.getElementById("xiv-root");
    const lightbox = document.getElementById("xiv-lightbox");
    const active = lightbox?.dataset.active === "true";
    if (root && lightbox && root.dataset.lightboxActive !== String(active)) root.dataset.lightboxActive = String(active);
    applyLightboxToolbarLayout(active);
  }
  function observeLightbox() { const lightbox = document.getElementById("xiv-lightbox"); if (!lightbox || lightbox.dataset.flObserved === "true") return; lightbox.dataset.flObserved = "true"; if (lightboxObserver && lightboxObserver.disconnect) lightboxObserver.disconnect(); lightboxObserver = new MutationObserver(() => requestAnimationFrame(() => { syncLightboxState(); animateLightboxMedia(); })); lightboxObserver.observe(lightbox, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "data-active"] }); }
  function applyAll() { injectStyle(); applyLaunchVisibility(); ensureToolbarCompact(); ensureSettingsAddons(); syncAddonControls(); observeLightbox(); syncLightboxState(); applyFilterDom(getStoredFilter()); }
  function scheduleApplyAll() { clearTimeout(mutationTimer); mutationTimer = setTimeout(applyAll, 80); }

  injectStyle();
  bindShortcuts();
  applyAll();
  new MutationObserver((records) => { if (records.some(record => record.target.closest?.("#xiv-root") || [...record.addedNodes].some(node => node.id === "xiv-root"))) scheduleApplyAll(); }).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("resize", () => applyFilterDom(getStoredFilter()), { passive: true });
})();

// FlowLens module: src/patches/product.js
(() => {
  if (window.__flowLensProductLayer) return;
  window.__flowLensProductLayer = true;

  const HISTORY_KEY = "flowlens-history-v1";
  const SETTINGS_KEY = "flowlens-settings-v2";
  const FILTER_KEY = "flowlens-media-filter-v1";
  const VIDEO_RE = /\.(mp4|webm|mov|m4v)(?:[?#]|$)/i;
  const IMAGE_RE = /(?:\.(avif|gif|jpe?g|png|webp)(?:[?#]|$)|[?&]format=(?:avif|gif|jpe?g|png|webp)\b)/i;
  const selectedKeys = new Set();
  let selectionMode = false;
  let applyTimer = 0;
  let historyTimer = 0;
  let preloadTimer = 0;
  let mediaObserver = null;
  let lightboxAutoTimer = 0;
  let lightboxAutoPlaying = false;

  const css = `
    #xiv-topbar .xiv-fl-product-btn { display: none !important; }
    #xiv-root[data-fl-selecting="true"] .xiv-tile { cursor: copy !important; }
    #xiv-root .xiv-tile[data-fl-selected="true"] {
      outline: 3px solid #4f8cff !important;
      outline-offset: -3px !important;
      box-shadow: 0 0 0 3px rgba(79,140,255,.25), 0 18px 42px rgba(0,0,0,.34) !important;
    }
    #xiv-root .xiv-tile[data-fl-selected="true"]::after {
      content: "✓";
      position: absolute;
      right: 8px;
      top: 8px;
      width: 26px;
      height: 26px;
      display: grid;
      place-items: center;
      border-radius: 999px;
      background: #1d6fff;
      color: #fff;
      font: 900 17px/1 system-ui, sans-serif;
      box-shadow: 0 8px 24px rgba(0,0,0,.28);
      z-index: 4;
      pointer-events: none;
    }
    #xiv-fl-help {
      position: fixed;
      inset: 0;
      z-index: 999999;
      display: none;
      place-items: center;
      background: rgba(0,0,0,.42);
      backdrop-filter: blur(8px);
      color: #fff;
      pointer-events: auto;
    }
    #xiv-fl-help[data-open="true"] { display: grid; }
    #xiv-fl-help-card {
      width: min(680px, calc(100vw - 32px));
      max-height: min(78vh, 680px);
      overflow: auto;
      border-radius: 18px;
      background: rgba(18,18,22,.96);
      border: 1px solid rgba(255,255,255,.16);
      box-shadow: 0 28px 90px rgba(0,0,0,.45);
      padding: 20px;
      box-sizing: border-box;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    #xiv-fl-help-card h2 { margin: 0 0 14px; font-size: 20px; }
    #xiv-fl-help-card table { width: 100%; border-collapse: collapse; font-size: 14px; }
    #xiv-fl-help-card td { padding: 9px 6px; border-top: 1px solid rgba(255,255,255,.1); vertical-align: top; }
    #xiv-fl-help-card kbd { display: inline-block; min-width: 28px; padding: 4px 8px; border-radius: 8px; background: rgba(255,255,255,.12); text-align: center; font: 800 13px/1 system-ui, sans-serif; }
    #xiv-fl-help-close { float: right; border: 0; border-radius: 999px; background: rgba(255,255,255,.12); color: #fff; width: 34px; height: 34px; cursor: pointer; font-size: 18px; }
    #xiv-fl-toast {
      position: fixed;
      left: 50%;
      bottom: 28px;
      transform: translateX(-50%);
      z-index: 999999;
      max-width: min(720px, calc(100vw - 28px));
      padding: 10px 14px;
      border-radius: 999px;
      background: rgba(18,18,22,.88);
      color: #fff;
      border: 1px solid rgba(255,255,255,.16);
      box-shadow: 0 16px 46px rgba(0,0,0,.38);
      font: 760 13px/1.35 system-ui, sans-serif;
      display: none;
      pointer-events: none;
    }
    #xiv-fl-toast[data-open="true"] { display: block; }
    .xiv-fl-lightbox-auto {
      position: absolute;
      right: 82px;
      top: max(18px, env(safe-area-inset-top, 0px) + 14px);
      z-index: 12;
      width: 58px;
      height: 58px;
      border: 0;
      border-radius: 999px;
      background: rgba(0,0,0,.46);
      color: #fff;
      cursor: pointer;
      display: grid;
      place-items: center;
      box-shadow: 0 12px 34px rgba(0,0,0,.28), inset 0 1px 0 rgba(255,255,255,.16);
      backdrop-filter: blur(10px);
      font: 900 22px/1 system-ui, sans-serif;
    }
    .xiv-fl-lightbox-auto[data-playing="true"] { background: rgba(29,111,255,.75); }
    .xiv-fl-lightbox-auto::before { content: "▶"; margin-left: 3px; }
    .xiv-fl-lightbox-auto[data-playing="true"]::before { content: "Ⅱ"; margin-left: 0; letter-spacing: -2px; }
    @media (max-width: 820px) {
      #xiv-fl-help-card { padding: 16px; }
      #xiv-fl-help-card table { font-size: 13px; }
      .xiv-fl-lightbox-auto { right: 74px; width: 54px; height: 54px; }
    }
  `;

  function root() { return document.getElementById("xiv-root"); }
  function active() { return root()?.dataset.active === "true"; }
  function lightbox() { return document.getElementById("xiv-lightbox"); }
  function lightboxActive() { return lightbox()?.dataset.active === "true"; }
  function tiles() { return [...document.querySelectorAll("#xiv-grid .xiv-tile")].sort((a, b) => Number(a.dataset.index || 0) - Number(b.dataset.index || 0)); }
  function visibleTiles() { return tiles().filter((tile) => !tile.hidden && tile.style.display !== "none" && tile.dataset.flDuplicate !== "true"); }
  function selectedTiles() { return tiles().filter((tile) => selectedKeys.has(tileKey(tile))); }

  function injectStyle() {
    if (document.getElementById("xiv-fl-product-style")) return;
    const style = document.createElement("style");
    style.id = "xiv-fl-product-style";
    style.textContent = css;
    document.documentElement.appendChild(style);
  }

  function readJson(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || "") || fallback; } catch { return fallback; }
  }

  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  }

  function settings() { return window.__flowLensSettingsStore?.read?.() || readJson(SETTINGS_KEY, {}); }

  function safePart(text, fallback = "FlowLens") {
    return String(text || fallback)
      .replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 90) || fallback;
  }

  function pageTitle() {
    const title = document.title.replace(/[-_—|]+\s*知乎.*/i, "").trim();
    return safePart(title || location.hostname || "FlowLens");
  }

  function mediaUrl(tile) { return tile?.dataset?.url || tile?.querySelector?.("img, video")?.currentSrc || tile?.querySelector?.("img, video")?.src || ""; }

  function tileKey(tile) {
    const url = mediaUrl(tile);
    try {
      const parsed = new URL(url, location.href);
      parsed.hash = "";
      const zhihu = parsed.hostname.includes("zhimg.com") && parsed.pathname.match(/\/(?:\d+\/)?(v2-[A-Za-z0-9]+)(?:[_-][^/.]+)?\./i)?.[1];
      return zhihu ? `zhihu:${zhihu.toLowerCase()}` : parsed.href;
    } catch {
      return url.replace(/#.*$/, "");
    }
  }

  function isVideo(url) { return VIDEO_RE.test(String(url || "")); }
  function isImage(url) { return IMAGE_RE.test(String(url || "")) && !isVideo(url); }

  function extFromUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      const format = parsed.searchParams.get("format")?.toLowerCase();
      if (format && ["jpg", "jpeg", "png", "webp", "avif", "gif"].includes(format)) return format === "jpeg" ? "jpg" : format;
      const ext = parsed.pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      if (ext) return ext === "jpeg" ? "jpg" : ext;
    } catch { /* ignore */ }
    return isVideo(url) ? "mp4" : "jpg";
  }

  function filenameFor(url, index) {
    const folder = safePart(settings().downloadFolder || pageTitle());
    const mediaFolder = isVideo(url) ? "视频" : "图片";
    const ext = extFromUrl(url);
    return `${folder}/${mediaFolder}/${String(index + 1).padStart(4, "0")}.${ext}`;
  }

  function mountInRoot(node) {
    const r = root();
    if (r && node.parentElement !== r) r.appendChild(node);
    else if (!node.parentElement) document.documentElement.appendChild(node);
  }

  function toast(text, ms = 1600) {
    let node = document.getElementById("xiv-fl-toast");
    if (!node) {
      node = document.createElement("div");
      node.id = "xiv-fl-toast";
    }
    mountInRoot(node);
    node.textContent = text;
    node.dataset.open = "true";
    clearTimeout(Number(node.dataset.timer || 0));
    node.dataset.timer = String(window.setTimeout(() => { node.dataset.open = "false"; }, ms));
  }

  function setStatus(text) {
    const status = document.getElementById("xiv-status");
    if (status) status.textContent = text;
    toast(text);
  }

  function ensureHelp() {
    let help = document.getElementById("xiv-fl-help");
    if (!help) {
      help = document.createElement("div");
      help.id = "xiv-fl-help";
      help.innerHTML = `
        <div id="xiv-fl-help-card">
          <button id="xiv-fl-help-close" type="button">×</button>
          <h2>瀑光 FlowLens 快捷键</h2>
          <table>
            <tr><td><kbd>G</kbd></td><td>打开 / 关闭图片流</td></tr>
            <tr><td><kbd>Esc</kbd></td><td>关闭大图；再次按关闭图片流</td></tr>
            <tr><td><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd></td><td>筛选：全部 / 图片 / 视频</td></tr>
            <tr><td><kbd>V</kbd></td><td>循环切换全部、图片、视频</td></tr>
            <tr><td><kbd>S</kbd></td><td>开启 / 关闭选择模式</td></tr>
            <tr><td><kbd>Shift</kbd> + <kbd>D</kbd></td><td>下载已选；没有选择时下载当前可见内容</td></tr>
            <tr><td><kbd>E</kbd></td><td>复制已选或可见链接</td></tr>
            <tr><td><kbd>X</kbd></td><td>清空选择</td></tr>
            <tr><td><kbd>A</kbd></td><td>瀑布流自动滚动</td></tr>
            <tr><td><kbd>P</kbd></td><td>大图自动播放下一张</td></tr>
            <tr><td><kbd>←</kbd> / <kbd>→</kbd></td><td>切换上一组 / 下一组</td></tr>
            <tr><td><kbd>+</kbd> <kbd>-</kbd></td><td>调整列数</td></tr>
            <tr><td><kbd>F</kbd></td><td>全屏</td></tr>
            <tr><td><kbd>T</kbd></td><td>切换主题</td></tr>
            <tr><td><kbd>?</kbd></td><td>打开 / 关闭本说明</td></tr>
          </table>
        </div>`;
      help.addEventListener("click", (event) => {
        if (event.target === help || event.target?.id === "xiv-fl-help-close") toggleHelp(false);
      });
    }
    mountInRoot(help);
    return help;
  }

  function toggleHelp(force) {
    const help = ensureHelp();
    const open = force ?? help.dataset.open !== "true";
    help.dataset.open = open ? "true" : "false";
  }

  function syncSelectionUi() {
    const r = root();
    if (r && r.dataset.flSelecting !== String(selectionMode)) r.dataset.flSelecting = String(selectionMode);
    for (const tile of tiles()) {
      const selected = String(selectedKeys.has(tileKey(tile)));
      if (tile.dataset.flSelected !== selected) tile.dataset.flSelected = selected;
    }
    const count = selectedKeys.size;
    if (selectionMode) setStatus(count ? `已选择 ${count} 个` : "选择模式：点击图片加入选择");
  }

  function toggleSelectionMode(force) {
    selectionMode = force ?? !selectionMode;
    syncSelectionUi();
  }

  function clearSelection() {
    selectedKeys.clear();
    syncSelectionUi();
    setStatus("已清空选择");
  }

  function toggleTile(tile) {
    const key = tileKey(tile);
    if (!key) return;
    if (selectedKeys.has(key)) selectedKeys.delete(key);
    else selectedKeys.add(key);
    syncSelectionUi();
  }

  document.addEventListener("click", (event) => {
    if (!active() || !selectionMode || lightboxActive()) return;
    const tile = event.target?.closest?.("#xiv-grid .xiv-tile");
    if (!tile) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    toggleTile(tile);
  }, true);

  function targetTiles() {
    const picked = selectedTiles();
    return picked.length ? picked : visibleTiles();
  }

  async function sendDownload(url, filename) {
    if (!url) return { ok: false, error: "empty url" };
    if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage && isImage(url)) {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "XIV_DOWNLOAD_URL", url, filename, referrer: location.href, direct: true }, (response) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(response || { ok: false, error: "no response" });
        });
      });
    }
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename.split("/").pop() || "flowlens-media";
      a.rel = "noopener";
      document.documentElement.appendChild(a);
      a.click();
      a.remove();
      return { ok: true, via: "anchor" };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  }

  async function downloadSelectedOrVisible() {
    const list = targetTiles();
    if (!list.length) { setStatus("没有可下载内容"); return; }
    setStatus(`开始下载 ${list.length} 个`);
    let ok = 0;
    let fail = 0;
    for (let i = 0; i < list.length; i += 1) {
      const url = mediaUrl(list[i]);
      const res = await sendDownload(url, filenameFor(url, i));
      if (res?.ok) ok += 1;
      else fail += 1;
      if (i % 6 === 5) await sleep(260);
    }
    setStatus(fail ? `下载完成 ${ok} 个，失败 ${fail} 个` : `下载完成 ${ok} 个`);
  }

  async function copySelectedOrVisibleLinks() {
    const urls = targetTiles().map(mediaUrl).filter(Boolean);
    if (!urls.length) { setStatus("没有可复制链接"); return; }
    const text = [...new Set(urls)].join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      document.documentElement.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setStatus(`已复制 ${urls.length} 条链接`);
  }

  function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

  function stopLightboxAuto() {
    lightboxAutoPlaying = false;
    clearInterval(lightboxAutoTimer);
    lightboxAutoTimer = 0;
    syncLightboxAutoButton();
  }

  function playNextLightbox() {
    const lb = lightbox();
    if (!lb || lb.dataset.active !== "true") {
      stopLightboxAuto();
      return;
    }
    const right = lb.querySelector('.xiv-lightbox-arrow[data-side="right"]');
    if (right) right.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    else document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  }

  function toggleLightboxAuto() {
    if (lightboxAutoPlaying) {
      stopLightboxAuto();
      setStatus("大图自动播放已暂停");
      return;
    }
    lightboxAutoPlaying = true;
    clearInterval(lightboxAutoTimer);
    lightboxAutoTimer = window.setInterval(playNextLightbox, Math.max(800, Number(settings().lightboxAutoDelay || 1200)));
    syncLightboxAutoButton();
    setStatus("大图自动播放已开启");
  }

  function syncLightboxAutoButton() {
    const button = document.querySelector(".xiv-fl-lightbox-auto");
    if (!button) return;
    button.dataset.playing = lightboxAutoPlaying ? "true" : "false";
    button.title = lightboxAutoPlaying ? "暂停自动播放 (P)" : "自动播放下一张 (P)";
  }

  function ensureLightboxAutoButton() {
    lightbox()?.querySelector(".xiv-fl-lightbox-auto")?.remove();
    if (lightboxAutoPlaying) stopLightboxAuto();
  }

  function isTypingTarget(target) { return target?.matches?.("input, textarea, select, [contenteditable='true'], [contenteditable='']"); }

  document.addEventListener("keydown", (event) => {
    if (isTypingTarget(event.target)) return;
    if (event.key === "?" || (event.shiftKey && event.key === "/")) {
      if (active() || lightboxActive()) {
        event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.(); toggleHelp();
      }
      return;
    }
    if (!active() && !lightboxActive()) return;
    if (lightboxActive() && !event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "p") {
      const button = lightbox()?.querySelector(".xiv-lightbox-slideshow");
      if (button) {
        event.preventDefault();
        event.stopPropagation();
        button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      }
    } else if (!event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "s") {
      event.preventDefault(); event.stopPropagation(); toggleSelectionMode();
    } else if (!event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "x") {
      event.preventDefault(); event.stopPropagation(); clearSelection();
    } else if (event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "d") {
      event.preventDefault(); event.stopPropagation(); downloadSelectedOrVisible();
    } else if (!event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "e") {
      event.preventDefault(); event.stopPropagation(); copySelectedOrVisibleLinks();
    } else if (event.key === "Escape" && lightboxAutoPlaying) {
      stopLightboxAuto();
    }
  }, true);

  function recordHistory() {
    if (!active()) return;
    const first = root()?.querySelector('.xiv-tile[data-media-mounted="true"]:not([hidden])') || tiles()[0];
    const stage = document.getElementById("xiv-stage");
    const history = readJson(HISTORY_KEY, []);
    const item = {
      url: location.href,
      title: document.title || location.href,
      time: Date.now(),
      count: tiles().length,
      filter: localStorage.getItem(FILTER_KEY) || "all",
      scrollTop: stage?.scrollTop || 0,
      firstUrl: mediaUrl(first)
    };
    const next = [item, ...history.filter((old) => old.url !== item.url)].slice(0, 80);
    writeJson(HISTORY_KEY, next);
  }

  function scheduleHistory() {
    clearTimeout(historyTimer);
    historyTimer = window.setTimeout(recordHistory, 500);
  }

  function preloadAroundLightbox() {
    clearTimeout(preloadTimer);
    if (window.__flowLensControl) return; // The core owns the bounded preload queue.
    preloadTimer = window.setTimeout(() => {
      if (!lightboxActive()) return;
      const lb = lightbox();
      const current = lb?.querySelector("img, video")?.currentSrc
        || lb?.querySelector("img, video")?.src
        || lb?.querySelector(".xiv-video-frame")?.dataset.mediaUrl
        || "";
      const list = tiles();
      let index = list.findIndex((tile) => mediaUrl(tile) === current || current.includes(mediaUrl(tile)) || mediaUrl(tile).includes(current));
      if (index < 0) index = Number(list.find((tile) => tile.getBoundingClientRect().top >= 0)?.dataset.index || 0);
      const urls = [];
      for (const offset of [1, 2, 3, -1]) {
        const tile = list[index + offset];
        const url = mediaUrl(tile);
        if (url) urls.push(url);
      }
      let videoCount = 0;
      for (const url of urls.slice(0, 4)) {
        if (isVideo(url)) {
          if (videoCount >= 1) continue;
          videoCount += 1;
          const video = document.createElement("video");
          video.preload = "metadata";
          video.muted = true;
          video.playsInline = true;
          video.referrerPolicy = "no-referrer";
          video.src = url;
          try { video.load(); } catch { /* ignore */ }
          window.setTimeout(() => {
            try {
              video.removeAttribute("src");
              video.load();
            } catch { /* ignore */ }
          }, 30000);
          continue;
        }
        if (!isImage(url)) continue;
        const img = new Image();
        img.decoding = "async";
        img.referrerPolicy = "no-referrer";
        img.src = url;
      }
    }, 120);
  }

  function ensureMediaObserver() {
    if (mediaObserver || !("IntersectionObserver" in window)) return;
    mediaObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const tile = entry.target;
        tile.dataset.flNearViewport = entry.isIntersecting ? "true" : "false";
        if (!entry.isIntersecting) {
          tile.querySelectorAll("video").forEach((video) => {
            try { video.pause(); } catch { /* ignore */ }
          });
        }
      }
    }, { root: document.getElementById("xiv-stage") || null, rootMargin: "900px 0px", threshold: 0.01 });
  }

  function observeTiles() {
    ensureMediaObserver();
    if (!mediaObserver) return;
    for (const tile of tiles()) {
      if (tile.dataset.flObserved === "true") continue;
      tile.dataset.flObserved = "true";
      mediaObserver.observe(tile);
      const media = tile.querySelector("img, video");
      if (media) {
        media.decoding = "async";
        if (media.tagName === "IMG" && !media.loading) media.loading = "lazy";
        if (media.tagName === "VIDEO" && !media.dataset.previewUrl) media.preload = "metadata";
      }
    }
  }

  function applyAll() {
    if (!active()) {
      mediaObserver?.disconnect();
      mediaObserver = null;
      return;
    }
    injectStyle();
    ensureHelp();
    observeTiles();
    syncSelectionUi();
    ensureLightboxAutoButton();
    scheduleHistory();
    preloadAroundLightbox();
    if (!lightboxActive() && lightboxAutoPlaying) stopLightboxAuto();
  }

  function scheduleApplyAll() {
    clearTimeout(applyTimer);
    applyTimer = window.setTimeout(applyAll, 120);
  }

  let observedRoot = null;
  let rootObserver = null;
  let bootstrapObserver = null;
  function observeViewerRoot() {
    const root = document.getElementById("xiv-root");
    if (!root || root === observedRoot) return;
    rootObserver?.disconnect();
    observedRoot = root;
    rootObserver = new MutationObserver(records => {
      if (records.some(record => record.type === "attributes" && record.attributeName === "data-active"
        || [...record.addedNodes].some(node => node.nodeType === 1 && (node.matches?.(".xiv-tile") || node.querySelector?.(".xiv-tile"))))) scheduleApplyAll();
    });
    rootObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-active", "src"] });
    bootstrapObserver?.disconnect();
    bootstrapObserver = null;
    scheduleApplyAll();
  }

  injectStyle();
  bootstrapObserver = new MutationObserver(observeViewerRoot);
  bootstrapObserver.observe(document.documentElement, { childList: true, subtree: true });
  observeViewerRoot();
  window.addEventListener("flowlens:page-url-changed", () => {
    mediaObserver?.disconnect();
    mediaObserver = null;
    document.querySelectorAll('#xiv-grid .xiv-tile[data-fl-observed="true"]').forEach(tile => delete tile.dataset.flObserved);
    scheduleApplyAll();
  });
  window.addEventListener("scroll", scheduleHistory, { passive: true });
  window.addEventListener("resize", scheduleApplyAll, { passive: true });
})();

// FlowLens module: src/patches/fixes.js
(() => {
  if (window.__flowLensStabilityFixes) return;
  window.__flowLensStabilityFixes = true;

  const FILTER_KEY = "flowlens-media-filter-v1";
  const VIDEO_RE = /\.(mp4|webm|mov|m4v)(?:[?#]|$)/i;
  const FILTER_SHORTCUTS = { "1": "all", "2": "image", "3": "video" };
  const FILTER_LABELS = { all: "全部", image: "图片", video: "视频" };
  let applyTimer = 0;
  let recoveryTimer = 0;

  const css = `
    #xiv-stage, #xiv-grid, .xiv-masonry-column {
      contain: layout style paint;
    }
    #xiv-grid .xiv-tile {
      contain: layout paint style;
      content-visibility: auto;
      contain-intrinsic-size: 260px 340px;
    }
    #xiv-grid .xiv-tile[data-fl-duplicate="true"] {
      display: none !important;
    }
    #xiv-grid .xiv-tile img,
    #xiv-grid .xiv-tile video {
      backface-visibility: hidden;
      transform: translateZ(0);
    }
  `;

  function injectStyle() {
    if (document.getElementById("xiv-fl-stability-style")) return;
    const style = document.createElement("style");
    style.id = "xiv-fl-stability-style";
    style.textContent = css;
    document.documentElement.appendChild(style);
  }

  function viewerIsActive() {
    return document.getElementById("xiv-root")?.dataset.active === "true";
  }

  function cleanupPageLockIfClosed() {
    if (viewerIsActive()) return;
    window.__flowLensControl?.restorePageLock?.();
  }

  function schedulePageLockRecovery() {
    clearTimeout(recoveryTimer);
    recoveryTimer = window.setTimeout(cleanupPageLockIfClosed, 80);
  }

  function getStoredFilter() {
    const value = localStorage.getItem(FILTER_KEY) || document.querySelector('#xiv-root [data-xiv="filter"]')?.value || "all";
    return ["all", "image", "video"].includes(value) ? value : "all";
  }

  function mediaTypeOfTile(tile) {
    const url = tile?.dataset?.url || "";
    if (VIDEO_RE.test(url)) return "video";
    if (tile?.querySelector?.("video, .xiv-video-mark")) return "video";
    return "image";
  }

  function zhimgIdentityKey(url) {
    if (!url) return "";
    try {
      const parsed = new URL(url, location.href);
      if (!/(^|\.)zhimg\.com$/i.test(parsed.hostname)) return "";
      const pathname = decodeURIComponent(parsed.pathname || "");
      const match = pathname.match(/\/(?:\d+\/)?(v2-[A-Za-z0-9]+)(?:[_-][^/.]+)?\.(?:webp|jpe?g|png)$/i);
      if (match) return `zhihu:${match[1].toLowerCase()}`;
      return `zhihu:${pathname.replace(/_(?:\d+w|r|b|hd)(?=\.)/i, "").toLowerCase()}`;
    } catch {
      const match = String(url).match(/\/(?:\d+\/)?(v2-[A-Za-z0-9]+)(?:[_-][^/.]+)?\.(?:webp|jpe?g|png)/i);
      return match ? `zhihu:${match[1].toLowerCase()}` : "";
    }
  }

  function mediaIdentityKey(tile) {
    const url = tile?.dataset?.url || "";
    const zhihu = zhimgIdentityKey(url);
    if (zhihu) return zhihu;
    try {
      const parsed = new URL(url, location.href);
      parsed.hash = "";
      return parsed.href;
    } catch {
      return url.replace(/#.*$/, "");
    }
  }

  function tileQualityScore(tile) {
    const url = tile?.dataset?.url || "";
    let score = 0;
    const width = Number(url.match(/_(\d+)w\./i)?.[1] || 0);
    if (width) score += width;
    if (/_r\./i.test(url)) score += 1400;
    if (/_b\./i.test(url)) score += 1200;
    const media = tile?.querySelector?.("img, video");
    const area = (media?.naturalWidth || media?.videoWidth || 0) * (media?.naturalHeight || media?.videoHeight || 0);
    if (area) score += Math.min(area / 1000, 1800);
    score -= Number(tile?.dataset?.index || 0) / 10000;
    return score;
  }

  function dedupeTilesDom(tiles) {
    const bestByKey = new Map();
    for (const tile of tiles) {
      const key = mediaIdentityKey(tile);
      if (!key) continue;
      const current = bestByKey.get(key);
      if (!current || tileQualityScore(tile) > tileQualityScore(current)) bestByKey.set(key, tile);
    }
    let duplicates = 0;
    for (const tile of tiles) {
      const key = mediaIdentityKey(tile);
      const duplicate = !!(key && bestByKey.get(key) && bestByKey.get(key) !== tile);
      tile.dataset.flDuplicate = duplicate ? "true" : "false";
      if (duplicate) duplicates += 1;
    }
    return duplicates;
  }

  function applyFilterDom(value = getStoredFilter()) {
    const root = document.getElementById("xiv-root");
    if (!root || root.dataset.active !== "true") return;
    const tiles = [...document.querySelectorAll("#xiv-grid .xiv-tile")];
    if (!tiles.length) return;
    dedupeTilesDom(tiles);
    const api = window.__flowLensControl;
    if (api?.getMediaFilter?.() !== value) api?.setMediaFilter?.(value);
    else api?.refreshMediaFilter?.();
  }

  function setStoredFilter(value) {
    const next = ["all", "image", "video"].includes(value) ? value : "all";
    try { localStorage.setItem(FILTER_KEY, next); } catch { /* ignore */ }
    const nativeSelect = document.querySelector('#xiv-root [data-xiv="filter"]');
    if (nativeSelect && nativeSelect.value !== next) {
      nativeSelect.value = next;
      nativeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    }
    [0, 80, 180].forEach((delay) => window.setTimeout(() => applyFilterDom(next), delay));
    const addonSelect = document.querySelector('[data-fl-setting="mediaFilter"]');
    if (addonSelect) addonSelect.value = next;
  }

  function setStatus(text) {
    const status = document.getElementById("xiv-status");
    if (status) status.textContent = text;
  }

  function cycleFilter() {
    const order = ["all", "image", "video"];
    const current = getStoredFilter();
    const next = order[(order.indexOf(current) + 1) % order.length] || "all";
    setStoredFilter(next);
    setStatus(`筛选：${FILTER_LABELS[next]}（1全部 2图片 3视频）`);
  }

  function isTypingTarget(target) {
    return target?.matches?.("input, textarea, select, [contenteditable='true'], [contenteditable='']");
  }

  document.addEventListener("keydown", (event) => {
    if (isTypingTarget(event.target)) return;
    if (viewerIsActive() && !event.altKey && !event.ctrlKey && !event.metaKey && FILTER_SHORTCUTS[event.key]) {
      event.preventDefault();
      event.stopPropagation();
      const next = FILTER_SHORTCUTS[event.key];
      setStoredFilter(next);
      setStatus(`筛选：${FILTER_LABELS[next]}（1全部 2图片 3视频）`);
    }
    if (viewerIsActive() && !event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "v") {
      event.preventDefault();
      event.stopPropagation();
      cycleFilter();
    }
    if (event.key === "Escape" || event.key.toLowerCase() === "g") schedulePageLockRecovery();
  }, true);

  function applyAll() {
    injectStyle();
    cleanupPageLockIfClosed();
    applyFilterDom(getStoredFilter());
  }

  function scheduleApplyAll() {
    clearTimeout(applyTimer);
    applyTimer = window.setTimeout(applyAll, 160);
  }

  injectStyle();
  applyAll();
  new MutationObserver((mutations) => {
    const important = mutations.some((mutation) => {
      const target = mutation.target;
      if (target?.id === "xiv-root" || target?.id === "xiv-grid") return true;
      return [...mutation.addedNodes].some((node) => node?.nodeType === 1 && (node.id === "xiv-root" || node.id === "xiv-grid" || node.querySelector?.("#xiv-root, #xiv-grid, .xiv-tile")));
    });
    if (important) scheduleApplyAll();
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-active"] });
  window.addEventListener("resize", () => applyFilterDom(getStoredFilter()), { passive: true });
})();

// FlowLens module: src/patches/ui-cleanup.js
(() => {
  if (window.__flowLensUiCleanup) return;
  window.__flowLensUiCleanup = true;

  const css = `
    .xiv-fl-lightbox-auto {
      display: none !important;
      visibility: hidden !important;
      pointer-events: none !important;
      opacity: 0 !important;
    }
  `;

  function injectStyle() {
    if (document.getElementById("xiv-fl-ui-cleanup-style")) return;
    const style = document.createElement("style");
    style.id = "xiv-fl-ui-cleanup-style";
    style.textContent = css;
    document.documentElement.appendChild(style);
  }

  function removeIntrusiveAutoButtons() {
    document.querySelectorAll("#xiv-root .xiv-fl-lightbox-auto").forEach((button) => button.remove());
  }

  let observedRoot = null;
  let rootObserver = null;
  let bootstrapObserver = null;
  function observeViewerRoot() {
    const root = document.getElementById("xiv-root");
    if (!root || root === observedRoot) return;
    rootObserver?.disconnect();
    observedRoot = root;
    rootObserver = new MutationObserver(removeIntrusiveAutoButtons);
    rootObserver.observe(root, { childList: true, subtree: true });
    bootstrapObserver?.disconnect();
    bootstrapObserver = null;
    removeIntrusiveAutoButtons();
  }

  injectStyle();
  bootstrapObserver = new MutationObserver(observeViewerRoot);
  bootstrapObserver.observe(document.documentElement, { childList: true, subtree: true });
  observeViewerRoot();
})();

// FlowLens module: src/patches/lightbox-stable.js
(() => {
  if (window.__flowLensLightboxStable) return;
  window.__flowLensLightboxStable = true;

  const VIDEO_RE = /\.(mp4|webm|mov|m4v)(?:[?#]|$)/i;
  let lastKey = "";
  let skipLockUntil = 0;

  const css = `
    #xiv-lightbox,
    #xiv-lightbox *,
    #xiv-lightbox .xiv-fl-media-anim,
    #xiv-lightbox[data-fl-dir] .xiv-fl-media-anim {
      animation: none !important;
      transition: none !important;
    }
    #xiv-lightbox img,
    #xiv-lightbox video,
    #xiv-lightbox iframe,
    #xiv-lightbox .xiv-video-frame {
      opacity: 1 !important;
      filter: none !important;
      transform: none !important;
    }
  `;

  function injectStyle() {
    if (document.getElementById("xiv-fl-lightbox-stable-style")) return;
    const style = document.createElement("style");
    style.id = "xiv-fl-lightbox-stable-style";
    style.textContent = css;
    document.documentElement.appendChild(style);
  }

  function activeLightbox() {
    const lightbox = document.getElementById("xiv-lightbox");
    return lightbox?.dataset.active === "true" ? lightbox : null;
  }

  function mediaUrlFromLightbox() {
    const lb = activeLightbox();
    if (!lb) return "";
    const media = lb.querySelector("img, video, iframe[data-media-url], .xiv-video-frame[data-media-url]");
    return media?.dataset?.mediaUrl || media?.dataset?.sourceUrl || media?.currentSrc || media?.src || "";
  }

  function mediaKey(url) {
    const text = String(url || "");
    if (!text) return "";
    try {
      const parsed = new URL(text, location.href);
      parsed.hash = "";
      const zhihu = parsed.hostname.includes("zhimg.com") && parsed.pathname.match(/\/(?:\d+\/)?(v2-[A-Za-z0-9]+)(?:[_-][^/.]+)?\./i)?.[1];
      if (zhihu) return `zhihu:${zhihu.toLowerCase()}`;
      if (VIDEO_RE.test(parsed.pathname)) return `video:${parsed.href}`;
      parsed.search = parsed.search.replace(/([?&])(source|utm_[^=&]+|from|fd|fmt|width|height|quality|token)=[^&]*/gi, "");
      return parsed.href.replace(/_(?:\d+w|r|b|hd)(?=\.)/i, "");
    } catch {
      const zhihu = text.match(/\/(?:\d+\/)?(v2-[A-Za-z0-9]+)(?:[_-][^/.]+)?\./i)?.[1];
      return zhihu ? `zhihu:${zhihu.toLowerCase()}` : text.replace(/[?#].*$/, "");
    }
  }

  function clickArrow(direction) {
    const lb = activeLightbox();
    if (!lb) return false;
    const selector = direction > 0 ? '.xiv-lightbox-arrow[data-side="right"]' : '.xiv-lightbox-arrow[data-side="left"]';
    const arrow = lb.querySelector(selector);
    if (!arrow) return false;
    arrow.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    return true;
  }

  function currentKey() {
    return mediaKey(mediaUrlFromLightbox());
  }

  function skipDuplicate(direction) {
    if (Date.now() < skipLockUntil) return;
    const key = currentKey();
    if (!key || !lastKey || key !== lastKey) {
      lastKey = key;
      return;
    }
    skipLockUntil = Date.now() + 500;
    let hops = 0;
    const hop = () => {
      if (!activeLightbox() || hops >= 4) return;
      hops += 1;
      clickArrow(direction);
      window.setTimeout(() => {
        const nextKey = currentKey();
        if (nextKey && nextKey !== lastKey) {
          lastKey = nextKey;
          return;
        }
        hop();
      }, 90);
    };
    hop();
  }

  function rememberDirection(direction) {
    window.__flowLensLastLightboxDirection = direction;
    lastKey = currentKey() || lastKey;
    window.setTimeout(() => skipDuplicate(direction), 120);
  }

  document.addEventListener("keydown", (event) => {
    if (!activeLightbox()) return;
    if (event.key === "ArrowRight") rememberDirection(1);
    else if (event.key === "ArrowLeft") rememberDirection(-1);
  }, true);

  document.addEventListener("click", (event) => {
    const arrow = event.target?.closest?.(".xiv-lightbox-arrow");
    if (!arrow || !activeLightbox()) return;
    rememberDirection(arrow.dataset.side === "left" ? -1 : 1);
  }, true);

  document.addEventListener("wheel", (event) => {
    if (!activeLightbox()) return;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(delta) > 4) rememberDirection(delta > 0 ? 1 : -1);
  }, true);

  new MutationObserver(() => {
    injectStyle();
    const lb = activeLightbox();
    if (!lb) {
      lastKey = "";
      return;
    }
    const key = currentKey();
    if (key && !lastKey) lastKey = key;
    lb.querySelectorAll(".xiv-fl-media-anim").forEach((node) => node.classList.remove("xiv-fl-media-anim"));
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "class", "data-active"] });

  injectStyle();
})();

// FlowLens module: src/patches/settings-compact.js
(() => {
  if (window.__flowLensSettingsCompactV3) return;
  window.__flowLensSettingsCompactV3 = true;

  const STYLE_ID = "xiv-fl-settings-modules-v3-style";
  let timer = 0;

  const icons = {
    display: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 21h8M12 18v3"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18l-6-4-6 4Z"/></svg>',
    advanced: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>'
  };

  const css = `
    #xiv-root [data-panel="settings"] {
      --fl-ink: #17191f;
      --fl-muted: #737986;
      --fl-line: rgba(29,35,48,.12);
      --fl-surface: rgba(255,255,255,.82);
      --fl-soft: #f1f3f7;
      --fl-accent: #315bd8;
      width: min(500px, calc(100vw - 24px)) !important;
      max-width: min(500px, calc(100vw - 24px)) !important;
      max-height: min(84vh, 780px) !important;
      box-sizing: border-box !important;
      padding: 18px !important;
      overflow: auto !important;
      border: 1px solid rgba(255,255,255,.7) !important;
      border-radius: 22px !important;
      background: rgba(247,248,250,.96) !important;
      color: var(--fl-ink) !important;
      box-shadow: 0 24px 80px rgba(24,29,40,.28) !important;
      backdrop-filter: blur(12px) !important;
      scrollbar-width: thin !important;
      font-family: "MiSans", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif !important;
    }
    #xiv-root[data-theme="dark"] [data-panel="settings"] {
      --fl-ink: #f3f4f6;
      --fl-muted: #9da3af;
      --fl-line: rgba(255,255,255,.11);
      --fl-surface: rgba(30,33,40,.84);
      --fl-soft: #252832;
      background: rgba(20,22,27,.96) !important;
      border-color: rgba(255,255,255,.1) !important;
    }
    #xiv-root [data-panel="settings"] > h3 {
      margin: 0 !important;
      color: var(--fl-ink) !important;
      font-size: 24px !important;
      font-weight: 900 !important;
      line-height: 1.1 !important;
      letter-spacing: -.04em !important;
    }
    #xiv-root [data-panel="settings"] > .fl-version-row {
      min-height: 28px !important;
      margin: 4px 0 14px !important;
      padding: 0 !important;
      border: 0 !important;
      color: var(--fl-muted) !important;
      font-size: 11px !important;
      font-weight: 750 !important;
    }
    #xiv-root [data-panel="settings"] > .fl-version-row strong {
      min-width: 0 !important;
      padding: 5px 9px !important;
      border-radius: 999px !important;
      background: rgba(49,91,216,.1) !important;
      color: var(--fl-accent) !important;
      font-size: 12px !important;
      font-weight: 900 !important;
    }
    #xiv-root [data-panel="settings"] > .xiv-download-zip {
      display:flex; align-items:center; gap:10px; width:100%; min-height:46px; margin:10px 0;
      padding:8px 14px; border:1px solid var(--fl-line); border-radius:14px;
      background:var(--fl-surface); color:var(--fl-ink); font:inherit; cursor:pointer;
    }
    #xiv-root .xiv-download-zip svg { width:19px; height:19px; color:var(--fl-accent); }
    #xiv-root .xiv-download-zip span { font-size:14px; font-weight:700; }
    #xiv-root .xiv-download-zip kbd { margin-left:auto; color:var(--fl-muted); padding:2px 7px; border:1px solid var(--fl-line); border-radius:6px; }
    #xiv-root [data-panel="settings"] > .xiv-download-zip:hover { background:var(--fl-soft); }
    @media (pointer:coarse) { #xiv-root .xiv-download-zip kbd { display:none; } }
    #xiv-root .xiv-settings-group {
      margin: 0 0 10px !important;
      overflow: clip !important;
      border: 1px solid var(--fl-line) !important;
      border-radius: 15px !important;
      background: var(--fl-surface) !important;
    }
    #xiv-root .xiv-settings-group > summary {
      min-height: 62px !important;
      box-sizing: border-box !important;
      display: grid !important;
      grid-template-columns: 34px minmax(0,1fr) 18px !important;
      align-items: center !important;
      gap: 10px !important;
      padding: 10px 13px !important;
      color: var(--fl-ink) !important;
      cursor: pointer !important;
      list-style: none !important;
      user-select: none !important;
    }
    #xiv-root .xiv-settings-group > summary::-webkit-details-marker { display: none !important; }
    #xiv-root .xiv-settings-group > summary:hover { background: rgba(49,91,216,.045) !important; }
    #xiv-root .xiv-settings-group-icon {
      width: 34px !important;
      height: 34px !important;
      display: grid !important;
      place-items: center !important;
      border-radius: 10px !important;
      background: var(--fl-soft) !important;
      color: var(--fl-accent) !important;
    }
    #xiv-root .xiv-settings-group-icon svg { width: 18px !important; height: 18px !important; }
    #xiv-root .xiv-settings-group-copy { min-width: 0 !important; }
    #xiv-root .xiv-settings-group-copy b,
    #xiv-root .xiv-settings-group-copy small { display: block !important; }
    #xiv-root .xiv-settings-group-copy b { font-size: 14px !important; font-weight: 900 !important; line-height: 1.2 !important; }
    #xiv-root .xiv-settings-group-copy small { margin-top: 3px !important; color: var(--fl-muted) !important; font-size: 10px !important; font-weight: 650 !important; line-height: 1.25 !important; }
    #xiv-root .xiv-settings-group-chevron {
      width: 8px !important;
      height: 8px !important;
      justify-self: center !important;
      border-right: 2px solid currentColor !important;
      border-bottom: 2px solid currentColor !important;
      opacity: .48 !important;
      transform: rotate(45deg) translate(-2px,-2px) !important;
      transition: transform .18s ease !important;
    }
    #xiv-root .xiv-settings-group[open] > summary .xiv-settings-group-chevron { transform: rotate(225deg) translate(-2px,-2px) !important; }
    #xiv-root .xiv-settings-group-body { padding: 0 13px 12px !important; border-top: 1px solid var(--fl-line) !important; }
    #xiv-root .xiv-settings-group .xiv-setting-row,
    #xiv-root .xiv-settings-group .fl-mf-row {
      min-height: 50px !important;
      box-sizing: border-box !important;
      margin: 0 !important;
      padding: 8px 1px !important;
      border: 0 !important;
      border-bottom: 1px solid var(--fl-line) !important;
      color: var(--fl-ink) !important;
      font-size: 13px !important;
      font-weight: 800 !important;
      line-height: 1.25 !important;
    }
    #xiv-root .xiv-settings-group .xiv-setting-row:last-child { border-bottom: 0 !important; }
    #xiv-root .xiv-settings-group .xiv-setting-row > span:first-child { color: var(--fl-ink) !important; font-size: 13px !important; font-weight: 800 !important; }
    #xiv-root .xiv-settings-group .xiv-setting-row input[type="checkbox"],
    #xiv-root .xiv-settings-group .fl-mf-row input[type="checkbox"] {
      appearance: none !important;
      width: 40px !important;
      height: 23px !important;
      flex: 0 0 auto !important;
      margin: 0 !important;
      border: 1px solid rgba(127,127,127,.3) !important;
      border-radius: 999px !important;
      background: radial-gradient(circle at 11px 50%, #fff 0 7px, transparent 7.5px), rgba(127,127,127,.3) !important;
      cursor: pointer !important;
    }
    #xiv-root .xiv-settings-group .xiv-setting-row input[type="checkbox"]:checked,
    #xiv-root .xiv-settings-group .fl-mf-row input[type="checkbox"]:checked {
      border-color: var(--fl-accent) !important;
      background: radial-gradient(circle at 28px 50%, #fff 0 7px, transparent 7.5px), var(--fl-accent) !important;
    }
    #xiv-root .xiv-settings-group .xiv-setting-row select {
      min-width: 146px !important;
      height: 36px !important;
      padding: 0 34px 0 13px !important;
      border: 1px solid var(--fl-line) !important;
      border-radius: 10px !important;
      background-color: var(--fl-soft) !important;
      color: var(--fl-ink) !important;
      font: 850 12px/1 "MiSans", "Microsoft YaHei UI", sans-serif !important;
    }
    #xiv-root .xiv-settings-group .xiv-setting-row button {
      width: 34px !important;
      height: 34px !important;
      min-width: 34px !important;
      border-radius: 10px !important;
      font-size: 18px !important;
    }
    #xiv-root .xiv-settings-group .xiv-setting-row strong,
    #xiv-root .xiv-settings-group .xiv-setting-row b { min-width: 48px !important; font-size: 14px !important; text-align: center !important; }
    #xiv-root .xiv-settings-group .fl-page-bookmark-settings {
      margin: 0 !important;
      padding: 12px 0 0 !important;
      border: 0 !important;
      border-radius: 0 !important;
      background: transparent !important;
    }
    #xiv-root .xiv-settings-group .fl-page-bookmark-settings-title { display: none !important; }
    #xiv-root .xiv-settings-group .fl-page-bookmark-settings-btn { min-height: 46px !important; border-radius: 11px !important; background: var(--fl-soft) !important; color: var(--fl-ink) !important; }
    #xiv-root .xiv-settings-group[data-settings-group="advanced"] .xiv-settings-group-body > details {
      margin: 10px 0 0 !important;
      border: 1px solid var(--fl-line) !important;
      border-radius: 11px !important;
      background: var(--fl-soft) !important;
      overflow: hidden !important;
    }
    #xiv-root .xiv-settings-group[data-settings-group="advanced"] .xiv-settings-group-body > details > summary {
      padding: 11px 12px !important;
      color: var(--fl-ink) !important;
      font-size: 12px !important;
      font-weight: 850 !important;
      cursor: pointer !important;
    }
    #xiv-root .xiv-fl-shortcuts-mini { display: grid !important; grid-template-columns: 1fr 1fr !important; gap: 8px !important; padding: 0 11px 11px !important; color: var(--fl-muted) !important; font-size: 11px !important; }
    #xiv-root .xiv-fl-shortcuts-mini kbd { display: inline-grid !important; min-width: 28px !important; margin-right: 6px !important; padding: 3px 5px !important; place-items: center !important; border-radius: 6px !important; background: rgba(127,127,127,.14) !important; color: var(--fl-ink) !important; font-size: 10px !important; font-weight: 950 !important; }
    #xiv-root .xiv-settings-group h4 {
      margin: 16px 0 8px !important; color: var(--fl-ink) !important;
      font-size: 13px !important; font-weight: 850 !important; line-height: 1.4 !important;
    }
    #xiv-root .xiv-settings-group .fl-mf-section,
    #xiv-root .xiv-settings-group .fl-site-adapter-section {
      margin: 0 !important; padding: 0 !important; border: 0 !important;
      border-radius: 0 !important; background: transparent !important;
    }
    #xiv-root .xiv-settings-group .fl-mf-body { padding: 0 !important; }
    #xiv-root .xiv-settings-group .fl-mf-hint,
    #xiv-root .xiv-settings-note { color: var(--fl-muted) !important; font-size: 11px !important; line-height: 1.6 !important; }
    #xiv-root .xiv-settings-note { margin: 12px 0 0 !important; }
    #xiv-root .xiv-settings-group .fl-mf-section textarea {
      background: var(--fl-soft) !important; border: 1px solid var(--fl-line) !important;
      color: var(--fl-ink) !important; border-radius: 10px !important; padding: 10px !important;
      min-height: 62px !important; font-size: 12px !important;
    }
    #xiv-root .xiv-settings-group .fl-mf-actions button,
    #xiv-root .xiv-settings-group [data-fl-retry-pages] {
      appearance: none !important; min-height: 34px !important; height: auto !important;
      width: auto !important; padding: 8px 11px !important; border: 1px solid var(--fl-line) !important;
      border-radius: 10px !important; background: var(--fl-soft) !important;
      color: var(--fl-ink) !important; font: 750 11px/1.4 "Microsoft YaHei UI", sans-serif !important;
      cursor: pointer !important;
    }
    #xiv-root .xiv-settings-group [data-fl-mf-action="apply"] { background: var(--fl-accent) !important; border-color: var(--fl-accent) !important; color: white !important; }
    #xiv-root .xiv-settings-group [data-fl-retry-pages] { margin-top: 10px !important; }
    #xiv-root .xiv-settings-group button:disabled { opacity: .45 !important; cursor: default !important; }
    #xiv-root .xiv-settings-group .fl-site-adapter-grid { grid-template-columns: 1fr 1fr !important; }
    #xiv-root .xiv-settings-group .fl-site-adapter-card { background: var(--fl-soft) !important; border: 1px solid var(--fl-line) !important; border-radius: 10px !important; padding: 10px !important; }
    #xiv-root .xiv-settings-group .fl-site-adapter-card b { color: var(--fl-muted) !important; opacity: 1 !important; font-weight: 650 !important; }
    #xiv-root .xiv-settings-group .fl-site-adapter-card span { color: var(--fl-ink) !important; font-size: 12px !important; font-weight: 750 !important; }
    #xiv-root .xiv-settings-group .fl-site-adapter-tags span { background: var(--fl-soft) !important; color: var(--fl-muted) !important; border: 1px solid var(--fl-line) !important; font-size: 10px !important; font-weight: 650 !important; }
    #xiv-root .xiv-fl-shortcuts-mini { padding: 0 !important; }
    #xiv-root .xiv-settings-group input:focus-visible,
    #xiv-root .xiv-settings-group select:focus-visible,
    #xiv-root .xiv-settings-group textarea:focus-visible,
    #xiv-root .xiv-settings-group button:focus-visible,
    #xiv-root .xiv-settings-group summary:focus-visible { outline: 2px solid var(--fl-accent) !important; outline-offset: 2px !important; }
    #xiv-root .xiv-fl-compact-section { display: none !important; }
    @media (max-width: 560px) {
      #xiv-root [data-panel="settings"] {
        position: fixed !important;
        top: max(58px, calc(env(safe-area-inset-top, 0px) + 50px)) !important;
        right: max(8px, env(safe-area-inset-right, 0px)) !important;
        left: auto !important;
        bottom: auto !important;
        width: min(380px, calc(100vw - 16px)) !important;
        max-width: calc(100vw - 16px) !important;
        max-height: min(78vh, calc(100vh - 74px - env(safe-area-inset-bottom, 0px))) !important;
        padding: 14px !important;
      }
      #xiv-root .xiv-fl-shortcuts-mini { grid-template-columns: 1fr !important; }
    }
  `;

  function injectStyle() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = css;
      document.documentElement.appendChild(style);
    } else if (style !== document.documentElement.lastElementChild) {
      document.documentElement.appendChild(style);
    }
  }

  function findPanel() {
    return document.querySelector('#xiv-root [data-panel="settings"]');
  }

  function makeGroup(key, title, description, open = false) {
    const group = document.createElement("details");
    group.className = "xiv-settings-group";
    group.dataset.settingsGroup = key;
    group.open = open;
    group.innerHTML = `
      <summary>
        <span class="xiv-settings-group-icon">${icons[key]}</span>
        <span class="xiv-settings-group-copy"><b>${title}</b><small>${description}</small></span>
        <i class="xiv-settings-group-chevron" aria-hidden="true"></i>
      </summary>
      <div class="xiv-settings-group-body"></div>`;
    return group;
  }

  function ensureGroup(panel, key, title, description, open = false) {
    let group = panel.querySelector(`:scope > .xiv-settings-group[data-settings-group="${key}"]`);
    if (!group) {
      group = makeGroup(key, title, description, open);
      panel.appendChild(group);
    }
    return group;
  }

  function makeShortcuts() {
    const node = document.createElement("section");
    node.className = "xiv-fl-shortcuts-wrap";
    node.innerHTML = `
      <h4>快捷键</h4>
      <div class="xiv-fl-shortcuts-mini">
        <span><kbd>G</kbd>开关图片流</span><span><kbd>Esc</kbd>退出/关闭</span>
        <span><kbd>1/2/3</kbd>全部/图/视频</span><span><kbd>V</kbd>循环筛选</span>
        <span><kbd>A</kbd>自动滚动</span><span><kbd>P</kbd>大图自动切换</span>
        <span><kbd>←/→</kbd>上一组/下一组</span>
        <span><kbd>S</kbd>选择模式</span><span><kbd>D</kbd>下载本组 ZIP</span><span><kbd>Shift+D</kbd>下载已选</span>
      </div>`;
    return node;
  }

  function apply() {
    injectStyle();
    const panel = findPanel();
    if (!panel) return;
    panel.querySelectorAll(":scope > .xiv-fl-compact-section").forEach((node) => node.remove());
    panel.querySelectorAll(".xiv-fl-speed-row").forEach((node) => node.remove());

    const display = ensureGroup(panel, "display", "显示与播放", "入口、布局、筛选和连播速度");
    const bookmark = ensureGroup(panel, "bookmark", "页面收藏", "收藏当前页面和查看收藏列表");
    const advanced = ensureGroup(panel, "advanced", "过滤与诊断", "广告过滤、站点状态和快捷键");
    const displayBody = display.querySelector(".xiv-settings-group-body");
    const bookmarkBody = bookmark.querySelector(".xiv-settings-group-body");
    const advancedBody = advanced.querySelector(".xiv-settings-group-body");

    panel.querySelectorAll(":scope > .xiv-setting-row").forEach((row) => displayBody.appendChild(row));
    panel.querySelectorAll(":scope > .fl-page-bookmark-settings").forEach((section) => bookmarkBody.appendChild(section));
    panel.querySelectorAll(":scope > .fl-mf-section, :scope > .fl-site-adapter-section").forEach((section) => advancedBody.appendChild(section));
    let zoomNote = displayBody.querySelector(".xiv-settings-note");
    if (!zoomNote) {
      zoomNote = document.createElement("p");
      zoomNote.className = "xiv-settings-note";
      zoomNote.textContent = "图片放大时暂停连播，恢复适应屏幕后继续。设置自动保存。";
      displayBody.appendChild(zoomNote);
    } else if (displayBody.lastElementChild !== zoomNote) displayBody.appendChild(zoomNote);

    if (!advancedBody.querySelector(".xiv-fl-shortcuts-wrap")) advancedBody.appendChild(makeShortcuts());
    const sections = [advancedBody.querySelector(".fl-mf-section"), advancedBody.querySelector(".fl-site-adapter-section"), advancedBody.querySelector(".xiv-fl-shortcuts-wrap")].filter(Boolean);
    const currentSections = [...advancedBody.children].filter(node => sections.includes(node));
    if (sections.some((node, index) => currentSections[index] !== node)) sections.forEach(node => advancedBody.appendChild(node));
    [...panel.children].forEach((node) => {
      if (node.matches("h3, .fl-version-row, .xiv-settings-group, style")) return;
      if (node.matches("small") || node.matches("details")) advancedBody.appendChild(node);
    });

    const desiredGroups = [display, bookmark, advanced];
    const currentGroups = [...panel.querySelectorAll(":scope > .xiv-settings-group")];
    if (desiredGroups.some((group, index) => currentGroups[index] !== group)) {
      desiredGroups.forEach((group) => panel.appendChild(group));
    }
    const bookmarkHidden = !bookmarkBody.querySelector(".fl-page-bookmark-settings");
    if (bookmark.hidden !== bookmarkHidden) bookmark.hidden = bookmarkHidden;
  }

  function schedule() {
    clearTimeout(timer);
    timer = window.setTimeout(apply, 90);
  }

  injectStyle();
  schedule();
  new MutationObserver(records => {
    const panel = findPanel();
    if (records.some(record => record.target === panel || [...record.addedNodes].some(node => node.nodeType === 1 && node.id === "xiv-root"))) schedule();
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-open", "data-active"]
  });
})();

// FlowLens module: src/patches/zhihu.js
(() => {
  if (window.__flowLensZhihuCollector) return;
  window.__flowLensZhihuCollector = true;

  function isZhihuPage() {
    try {
      return /(^|\.)zhihu\.com$/i.test(location.hostname);
    } catch {
      return false;
    }
  }

  if (!isZhihuPage()) return;

  const CONTAINER_ID = "xiv-zhihu-precollector";
  const ZHIMG_RE = /https?:\/\/pic\d?\.zhimg\.com\/(?:\d+\/)?v2-[^"'<>\s\\)]+?\.(?:webp|jpe?g|png)(?:\?[^"'<>\s\\)]*)?/gi;
  const LOAD_BUTTON_RE = /(展开阅读全文|阅读全文|查看全部|显示全部|更多回答|加载更多|继续浏览内容|查看剩余|展开更多)/;
  const MAX_AUTOLOAD_TIME = 90000;
  let scheduled = 0;
  let loaderRunning = false;
  let loaderStartedAt = 0;
  let originalScrollY = 0;
  let originalHtmlOverflow = "";
  let originalBodyOverflow = "";
  let lastHeight = 0;
  let lastCount = 0;
  let idleTicks = 0;

  function cleanupUrl(raw) {
    let value = String(raw || "")
      .replace(/\\\//g, "/")
      .replace(/\\u002f/gi, "/")
      .replace(/&amp;/g, "&")
      .replace(/\\u0026/gi, "&")
      .trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep undecoded values when URL contains incomplete escape sequences.
    }
    const match = value.match(ZHIMG_RE);
    return match ? match[0].replace(/&amp;/g, "&") : "";
  }

  function zhimgKey(url) {
    const text = String(url || "");
    const match = text.match(/\/(?:\d+\/)?(v2-[A-Za-z0-9]+)(?:[_-][^/.]+)?\.(?:webp|jpe?g|png)/i);
    return match ? match[1].toLowerCase() : text.replace(/[?#].*$/, "");
  }

  function qualityScore(url) {
    const width = Number(String(url || "").match(/_(\d+)w\./i)?.[1] || 0);
    if (width) return width;
    if (/_r\./i.test(url)) return 1200;
    if (/_b\./i.test(url)) return 1000;
    return 1;
  }

  function rememberUrl(map, raw) {
    const url = cleanupUrl(raw);
    if (!url) return;
    const key = zhimgKey(url);
    const current = map.get(key);
    if (!current || qualityScore(url) > qualityScore(current)) map.set(key, url);
  }

  function collectZhimgUrls() {
    const result = new Map();
    document.querySelectorAll("img, source").forEach((node) => {
      [
        node.currentSrc,
        node.src,
        node.srcset,
        node.getAttribute?.("src"),
        node.getAttribute?.("srcset"),
        node.getAttribute?.("data-src"),
        node.getAttribute?.("data-srcset"),
        node.getAttribute?.("data-original"),
        node.getAttribute?.("data-actualsrc"),
        node.getAttribute?.("data-lazy-src"),
        node.getAttribute?.("data-thumbnail")
      ].forEach((value) => {
        if (!value) return;
        String(value).split(",").forEach((part) => rememberUrl(result, part.trim().split(/\s+/)[0]));
      });
    });

    return [...result.values()];
  }

  function ensureContainer() {
    let container = document.getElementById(CONTAINER_ID);
    if (container) return container;
    container = document.createElement("div");
    container.id = CONTAINER_ID;
    container.setAttribute("aria-hidden", "true");
    container.style.cssText = [
      "position:absolute",
      "left:-10000px",
      "top:0",
      "width:360px",
      "min-height:240px",
      "overflow:visible",
      "opacity:.01",
      "pointer-events:none",
      "z-index:0",
      "contain:content"
    ].join(";");
    document.body?.insertBefore(container, document.body.firstChild);
    return container;
  }

  function syncPrecollector() {
    if (!document.body) return 0;
    const urls = collectZhimgUrls();
    if (!urls.length) return 0;
    const container = ensureContainer();
    const existingByKey = new Map([...container.querySelectorAll("img[data-xiv-zhimg]")].map((img) => [zhimgKey(img.src), img]));
    let added = 0;
    urls.forEach((url, index) => {
      const key = zhimgKey(url);
      const existing = existingByKey.get(key);
      if (existing) {
        if (qualityScore(url) > qualityScore(existing.src)) existing.src = url;
        return;
      }
      const img = document.createElement("img");
      img.dataset.xivZhimg = "true";
      img.dataset.xivZhimgKey = key;
      img.alt = `知乎图片 ${index + 1}`;
      img.loading = index < 24 ? "eager" : "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.src = url;
      img.style.cssText = "display:block;width:360px;height:240px;object-fit:cover;margin:0 0 2px 0;content-visibility:auto;contain-intrinsic-size:360px 240px;";
      container.appendChild(img);
      existingByKey.set(key, img);
      added += 1;
    });
    return added;
  }

  function scheduleSync() {
    clearTimeout(scheduled);
    scheduled = window.setTimeout(() => {
      syncPrecollector();
      maybeStartAnswerAutoload();
    }, 180);
  }

  function viewerActive() {
    return document.getElementById("xiv-root")?.dataset.active === "true";
  }

  function setStatus(text) {
    const status = document.getElementById("xiv-status");
    if (status) status.textContent = text;
  }

  function isVisibleElement(el) {
    const rect = el?.getBoundingClientRect?.();
    return !!(rect && rect.width > 0 && rect.height > 0);
  }

  function clickLoadButtons() {
    let clicked = 0;
    document.querySelectorAll("button, a, [role='button']").forEach((el) => {
      if (clicked >= 3) return;
      if (!isVisibleElement(el)) return;
      const text = (el.textContent || el.getAttribute("aria-label") || el.getAttribute("title") || "").replace(/\s+/g, "");
      if (!text || text.length > 28 || !LOAD_BUTTON_RE.test(text)) return;
      try {
        el.click();
        clicked += 1;
      } catch {
        // Ignore click failures.
      }
    });
    return clicked;
  }

  function pageHeight() {
    const doc = document.documentElement;
    const body = document.body;
    return Math.max(doc?.scrollHeight || 0, body?.scrollHeight || 0);
  }

  function currentImageCount() {
    return document.querySelectorAll(`#${CONTAINER_ID} img[data-xiv-zhimg]`).length;
  }

  function safeOriginalOverflow(value) {
    return value === "hidden" && viewerActive() ? "" : value;
  }

  function restoreOriginalPagePosition() {
    try {
      document.documentElement.classList.remove("xiv-active");
      document.documentElement.style.overflow = safeOriginalOverflow(originalHtmlOverflow);
      if (document.body) {
        document.body.style.overflow = safeOriginalOverflow(originalBodyOverflow);
        if (document.body.style.pointerEvents === "none") document.body.style.pointerEvents = "";
      }
      window.scrollTo({ top: originalScrollY, behavior: "auto" });
    } catch {
      // Keep current position if restoring is blocked.
    }
  }

  function stopAnswerAutoload(reason = "就绪") {
    if (!loaderRunning) return;
    loaderRunning = false;
    syncPrecollector();
    restoreOriginalPagePosition();
    setStatus(reason);
  }

  function answerAutoloadTick() {
    if (!loaderRunning) return;
    if (!viewerActive()) {
      stopAnswerAutoload("就绪");
      return;
    }
    if (Date.now() - loaderStartedAt > MAX_AUTOLOAD_TIME) {
      stopAnswerAutoload("知乎加载完成");
      return;
    }

    try {
      document.documentElement.style.overflow = "auto";
      if (document.body) document.body.style.overflow = "auto";
    } catch {
      // Ignore style restrictions.
    }

    clickLoadButtons();
    const added = syncPrecollector();
    const beforeHeight = pageHeight();
    const step = Math.max(900, Math.round(window.innerHeight * 0.9));
    const nextTop = Math.min(beforeHeight, window.scrollY + step);
    window.scrollTo({ top: nextTop, behavior: "auto" });

    window.setTimeout(() => {
      const height = pageHeight();
      const count = currentImageCount();
      const progressed = height > lastHeight + 80 || count > lastCount || added > 0;
      if (progressed) {
        idleTicks = 0;
        lastHeight = height;
        lastCount = count;
        setStatus(`知乎加载中 ${count} 张`);
      } else {
        idleTicks += 1;
      }
      const nearBottom = window.scrollY + window.innerHeight >= height - 360;
      if (nearBottom && idleTicks >= 8) {
        stopAnswerAutoload("知乎加载完成");
        return;
      }
      answerAutoloadTick();
    }, 650);
  }

  function maybeStartAnswerAutoload() {
    if (loaderRunning || !viewerActive()) return;
    if (!/\/question\//i.test(location.pathname)) return;
    loaderRunning = true;
    loaderStartedAt = Date.now();
    originalScrollY = window.scrollY || document.documentElement.scrollTop || 0;
    originalHtmlOverflow = safeOriginalOverflow(document.documentElement.style.overflow || "");
    originalBodyOverflow = safeOriginalOverflow(document.body?.style?.overflow || "");
    lastHeight = pageHeight();
    lastCount = currentImageCount();
    idleTicks = 0;
    setStatus("知乎加载更多答案");
    answerAutoloadTick();
  }

  syncPrecollector();
  window.addEventListener("load", scheduleSync, { once: true });
  window.addEventListener("keydown", () => setTimeout(maybeStartAnswerAutoload, 200), true);
  window.addEventListener("click", () => setTimeout(maybeStartAnswerAutoload, 200), true);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") maybeStartAnswerAutoload();
  });
  new MutationObserver(scheduleSync).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src", "srcset", "data-src", "data-srcset", "data-original", "data-actualsrc"]
  });
})();

// FlowLens module: src/patches/topfix.js
(() => {
  if (window.__flowLensTopFix) return;
  window.__flowLensTopFix = true;

  const OVERBLEED = 3;
  const css = `
    html.xiv-active,
    html.xiv-active body {
      background: #050505 !important;
    }
    #xiv-root[data-active="true"] {
      top: -${OVERBLEED}px !important;
      right: -${OVERBLEED}px !important;
      bottom: -${OVERBLEED}px !important;
      left: -${OVERBLEED}px !important;
      width: calc(100vw + ${OVERBLEED * 2}px) !important;
      height: calc(100dvh + ${OVERBLEED * 2}px) !important;
      max-height: none !important;
      border: 0 !important;
      outline: 0 !important;
      box-shadow: none !important;
    }
    #xiv-root[data-active="true"][data-theme="dark"] {
      background: #050505 !important;
    }
    #xiv-root[data-active="true"][data-theme="dark"] #xiv-stage {
      background: #050505 !important;
    }
    #xiv-root[data-active="true"][data-theme="dark"] .xiv-stage-safe-cover {
      background: #050505 !important;
    }
    #xiv-root[data-active="true"] #xiv-stage {
      padding-top: max(13px, calc(env(safe-area-inset-top, 0px) + 13px)) !important;
      padding-left: calc(max(6px, env(safe-area-inset-left, 0px)) + ${OVERBLEED}px) !important;
      padding-right: calc(max(6px, env(safe-area-inset-right, 0px)) + ${OVERBLEED}px) !important;
    }
    #xiv-root[data-active="true"] #xiv-grid {
      margin-top: 0 !important;
      padding-top: 0 !important;
      border-top: 0 !important;
      box-shadow: none !important;
    }
    #xiv-root[data-active="true"] #xiv-topbar {
      top: 0 !important;
      padding-top: calc(13px + env(safe-area-inset-top, 0px)) !important;
      padding-left: calc(max(8px, env(safe-area-inset-left, 0px)) + ${OVERBLEED}px) !important;
      padding-right: calc(max(8px, env(safe-area-inset-right, 0px)) + ${OVERBLEED}px) !important;
      background: transparent !important;
      pointer-events: none !important;
      box-shadow: none !important;
      border: 0 !important;
    }
    #xiv-root[data-active="true"] #xiv-topbar .xiv-pill,
    #xiv-root[data-active="true"] #xiv-topbar .xiv-actions,
    #xiv-root[data-active="true"] #xiv-topbar .xiv-btn,
    #xiv-root[data-active="true"] #xiv-topbar .xiv-select {
      pointer-events: auto !important;
    }
    #xiv-root[data-active="true"]::before,
    #xiv-root[data-active="true"]::after,
    #xiv-root[data-active="true"] #xiv-topbar::before,
    #xiv-root[data-active="true"] #xiv-topbar::after {
      content: none !important;
      display: none !important;
      height: 0 !important;
      background: transparent !important;
      border: 0 !important;
      box-shadow: none !important;
    }
    @media (max-width: 820px) {
      #xiv-root[data-active="true"] #xiv-topbar {
        display: flex !important;
        align-items: flex-start !important;
        justify-content: space-between !important;
        gap: 6px !important;
        min-height: calc(54px + env(safe-area-inset-top, 0px)) !important;
        z-index: 2147483647 !important;
      }
      #xiv-root[data-active="true"] #xiv-topbar .xiv-pill {
        display: inline-flex !important;
        visibility: visible !important;
        opacity: 1 !important;
        flex: 0 1 auto !important;
        min-width: 0 !important;
        max-width: calc(100vw - 178px) !important;
        min-height: 28px !important;
        padding: 0 !important;
        overflow: hidden !important;
        white-space: nowrap !important;
        background: transparent !important;
        color: #fff !important;
        border: 0 !important;
        box-shadow: none !important;
        backdrop-filter: none !important;
        text-shadow: 0 1px 2px rgba(0,0,0,.72), 0 0 10px rgba(0,0,0,.46) !important;
      }
      #xiv-root[data-active="true"][data-theme="light"] #xiv-topbar .xiv-pill {
        background: transparent !important;
        color: #fff !important;
        border-color: transparent !important;
      }
      #xiv-root[data-active="true"] #xiv-counter,
      #xiv-root[data-active="true"] #xiv-status {
        display: inline !important;
        visibility: visible !important;
      }
      #xiv-root[data-active="true"] #xiv-status {
        overflow: hidden !important;
        text-overflow: ellipsis !important;
      }
      #xiv-root[data-active="true"] #xiv-topbar .xiv-actions {
        flex: 0 0 auto !important;
      }
    }
  `;

  function inject() {
    let style = document.getElementById("xiv-fl-topfix-style");
    if (!style) {
      style = document.createElement("style");
      style.id = "xiv-fl-topfix-style";
      document.documentElement.appendChild(style);
    }
    if (style.textContent !== css) style.textContent = css;
  }

  inject();
  new MutationObserver(inject).observe(document.documentElement, { childList: true, subtree: true });
})();

// FlowLens module: src/patches/media-sync.js
(() => {
  if (window.__flowLensMediaSyncPatch) return;
  window.__flowLensMediaSyncPatch = true;

  const VERSION = window.__FLOWLENS_VERSION__ || "dev";
  const FILTER_ORDER = ["all", "image", "video"];
  const FILTER_TEXT = { all: "全部", image: "图片", video: "视频" };
  const FILTER_KEY = "flowlens-media-filter-v1";
  const LEGACY_FILTER_KEY = "flowlens-media-filter-v2";
  const SPEED_KEY = "flowlens-lightbox-slideshow-delay-v1";
  const SETTINGS_KEY = "flowlens-settings-v2";
  const SPEED_OPTIONS = [800, 1200, 1800, 2400, 3200];
  const DEFAULT_DELAY = 1200;

  let currentMode = localStorage.getItem(FILTER_KEY) || localStorage.getItem(LEGACY_FILTER_KEY) || "all";
  if (!FILTER_ORDER.includes(currentMode)) currentMode = "all";
  function readSettings() {
    const extensionSettings = window.__flowLensSettingsStore?.read?.();
    if (extensionSettings) return extensionSettings;
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") || {}; } catch { return {}; }
  }

  function writeSettings(patch) {
    if (window.__flowLensSettingsStore?.write) return window.__flowLensSettingsStore.write(patch);
    const next = { ...readSettings(), ...patch };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch {}
    try { (chrome?.storage?.sync || chrome?.storage?.local)?.set?.({ [SETTINGS_KEY]: next }); } catch {}
    try { window.__flowLensSyncGlobalSettings?.(); } catch {}
    return next;
  }

  function readSlideshowDelay() {
    const settings = readSettings();
    const stored = Number(settings.lightboxAutoDelay || 0);
    if (SPEED_OPTIONS.includes(stored)) return stored;
    try {
      const legacy = Number(localStorage.getItem(SPEED_KEY) || 0);
      if (SPEED_OPTIONS.includes(legacy)) return legacy;
    } catch {}
    return DEFAULT_DELAY;
  }

  function writeSlideshowDelay(value) {
    writeSettings({ lightboxAutoDelay: value });
    try { localStorage.setItem(SPEED_KEY, String(value)); } catch {}
  }

  let slideshowDelay = readSlideshowDelay();
  if (!SPEED_OPTIONS.includes(slideshowDelay)) slideshowDelay = DEFAULT_DELAY;
  let slideshowTimer = 0;
  let slideshowActive = false;
  let lightboxObserver = null;
  let lightboxObserverTarget = null;
  let refreshTimer = 0;
  let bootTimer = 0;

  function root() { return document.getElementById("xiv-root"); }
  function lightbox() { return root()?.querySelector("#xiv-lightbox"); }
  function filterSelect() { return root()?.querySelector('#xiv-topbar .xiv-select[data-xiv="filter"]'); }
  function isLightboxOpen() { return lightbox()?.dataset.active === "true"; }
  function coreApi() { return window.__flowLensControl || null; }
  function nativeSlideshowOwnsButton() { return !!window.__flowLensSlideshowNativePatch; }

  function liveFilter() {
    const apiValue = coreApi()?.getMediaFilter?.();
    if (FILTER_ORDER.includes(apiValue)) return apiValue;
    const selectValue = filterSelect()?.value;
    if (FILTER_ORDER.includes(selectValue)) return selectValue;
    const stored = localStorage.getItem(FILTER_KEY) || localStorage.getItem(LEGACY_FILTER_KEY);
    return FILTER_ORDER.includes(stored) ? stored : "all";
  }

  function ensureStyle() {
    if (document.getElementById("xiv-media-sync-style")) return;
    const style = document.createElement("style");
    style.id = "xiv-media-sync-style";
    style.textContent = `
      #xiv-root .xiv-media-switch { display: none !important; }
      #xiv-root .fl-top-filter-btn { display: inline-grid !important; place-items: center !important; align-items: center !important; justify-content: center !important; padding: 0 !important; font-size: 0 !important; letter-spacing: 0 !important; }
      #xiv-root .fl-top-filter-btn svg { width: 23px; height: 23px; display: block; pointer-events: none; margin: 0 auto; }
      #xiv-root .fl-version-row { display: flex; align-items: center; justify-content: space-between; min-height: 28px; padding: 0 0 8px; margin: -2px 0 2px; border-bottom: 1px solid rgba(0,0,0,.08); color: rgba(0,0,0,.52); font: 700 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      #xiv-root[data-theme="dark"] .fl-version-row, #xiv-root:not([data-theme="light"]) .fl-version-row { border-bottom-color: rgba(255,255,255,.12); color: rgba(255,255,255,.66); }
      #xiv-root .fl-version-row strong { padding: 4px 8px; border-radius: 999px; background: rgba(79,114,255,.1); color: #4668df; font-weight: 850; }
      #xiv-root[data-theme="dark"] .fl-version-row strong, #xiv-root:not([data-theme="light"]) .fl-version-row strong { background: rgba(117,145,255,.16); color: #aebdff; }
      #xiv-root .fl-slideshow-speed { min-width: 120px; }
      #xiv-root .xiv-lightbox-slideshow { position: fixed; right: 118px; top: 18px; z-index: 2147483647; width: 42px; height: 42px; border-radius: 999px; border: 1px solid rgba(255,255,255,.26); background: radial-gradient(circle at 32% 24%, rgba(255,255,255,.22), rgba(18,18,20,.72)); color: #fff; display: none; place-items: center; pointer-events: auto; cursor: pointer; padding: 0; box-shadow: 0 12px 30px rgba(0,0,0,.36), inset 0 1px 0 rgba(255,255,255,.18); backdrop-filter: blur(12px); }
      #xiv-root[data-fl-lightbox="true"] .xiv-lightbox-slideshow { display: grid; }
      #xiv-root .xiv-lightbox-slideshow[data-active="true"] { color: #111; background: radial-gradient(circle at 32% 24%, rgba(255,255,255,.95), rgba(255,255,255,.76)); border-color: rgba(255,255,255,.7); }
      #xiv-root .xiv-lightbox-slideshow svg { width: 20px; height: 20px; display: block; }
      @media (max-width: 820px) {
        #xiv-root .xiv-panel[data-panel="settings"] { position: fixed !important; top: max(54px, calc(env(safe-area-inset-top, 0px) + 48px)) !important; right: max(8px, env(safe-area-inset-right, 0px)) !important; left: auto !important; bottom: auto !important; width: min(420px, calc(100vw - 16px)) !important; max-width: calc(100vw - 16px) !important; height: auto !important; max-height: min(76vh, calc(100vh - 74px - env(safe-area-inset-bottom, 0px))) !important; padding: 12px !important; border-radius: 18px !important; overflow-y: auto !important; overscroll-behavior: contain !important; }
        #xiv-root .xiv-panel[data-panel="settings"] h3 { font-size: 20px !important; margin: 0 0 6px !important; line-height: 1.2 !important; }
        #xiv-root .xiv-panel[data-panel="settings"] .xiv-setting-row { min-height: 38px !important; padding: 7px 2px !important; gap: 10px !important; font-size: 13px !important; line-height: 1.25 !important; }
        #xiv-root .xiv-panel[data-panel="settings"] .xiv-setting-row > span { font-size: 13px !important; font-weight: 750 !important; }
        #xiv-root .xiv-panel[data-panel="settings"] .xiv-setting-row input[type="checkbox"] { width: 38px !important; height: 22px !important; }
        #xiv-root .xiv-panel[data-panel="settings"] .xiv-select { min-height: 36px !important; padding: 0 32px 0 12px !important; border-radius: 18px !important; font-size: 13px !important; font-weight: 800 !important; }
        #xiv-root .xiv-panel[data-panel="settings"] .xiv-setting-row button { width: 36px !important; height: 36px !important; min-width: 36px !important; }
        #xiv-root .xiv-panel[data-panel="settings"] small { display: block !important; margin-top: 6px !important; font-size: 11px !important; line-height: 1.35 !important; opacity: .66 !important; }
        #xiv-root .fl-version-row { min-height: 24px !important; padding-bottom: 7px !important; margin-bottom: 2px !important; font-size: 11px !important; }
        #xiv-root .xiv-lightbox-slideshow { right: 118px; top: 18px; width: 42px; height: 42px; }
      }
    `;
    document.documentElement.appendChild(style);
  }

  function filterIcon(mode) {
    if (mode === "image") return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2"/><path d="m4 15 4.2-4.2a2 2 0 0 1 2.8 0L16 16"/><path d="m14 14 1.2-1.2a2 2 0 0 1 2.8 0L20 15"/><circle cx="15.5" cy="9.5" r="1.2"/></svg>';
    if (mode === "video") return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="6" width="12" height="12" rx="2"/><path d="m16 10 4-2.5v9L16 14"/></svg>';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1.4"/><rect x="14" y="4" width="6" height="6" rx="1.4"/><rect x="4" y="14" width="6" height="6" rx="1.4"/><rect x="14" y="14" width="6" height="6" rx="1.4"/></svg>';
  }

  function setFilter(mode) {
    if (!FILTER_ORDER.includes(mode)) mode = "all";
    currentMode = mode;
    try {
      localStorage.setItem(FILTER_KEY, mode);
      localStorage.setItem(LEGACY_FILTER_KEY, mode);
    } catch {}
    coreApi()?.setMediaFilter?.(mode);
    const select = filterSelect();
    if (select) {
      select.value = mode;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    document.querySelectorAll('[data-fl-setting="mediaFilter"]').forEach((node) => {
      node.value = mode;
    });
    [0, 80, 180].forEach((delay) => setTimeout(() => {
      coreApi()?.setMediaFilter?.(mode);
    }, delay));
    updateTopFilterButton();
  }

  function cycleFilter() {
    currentMode = liveFilter();
    const next = FILTER_ORDER[(FILTER_ORDER.indexOf(currentMode) + 1 + FILTER_ORDER.length) % FILTER_ORDER.length];
    setFilter(next);
  }

  function ensureTopFilterButton() {
    const button = root()?.querySelector('[data-xiv="top"]');
    if (!button) return;
    button.classList.add("fl-top-filter-btn");
    if (button.dataset.flFilterBound !== "true") {
      button.dataset.flFilterBound = "true";
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        cycleFilter();
      }, true);
    }
    updateTopFilterButton();
  }

  function updateTopFilterButton() {
    const button = root()?.querySelector('[data-xiv="top"]');
    if (!button) return;
    currentMode = liveFilter();
    button.title = `切换图/视频：当前${FILTER_TEXT[currentMode]}`;
    button.setAttribute("aria-label", button.title);
    if (button.dataset.flIconMode !== currentMode) { button.dataset.flIconMode = currentMode; button.innerHTML = filterIcon(currentMode); }
  }

  function speedLabel(ms) {
    if (ms <= 800) return "极速 0.8秒";
    if (ms <= 1200) return "默认 1.2秒";
    if (ms <= 1800) return "较快 1.8秒";
    if (ms <= 2400) return "普通 2.4秒";
    return "慢速 3.2秒";
  }

  function setSlideshowDelay(ms) {
    const next = SPEED_OPTIONS.includes(Number(ms)) ? Number(ms) : DEFAULT_DELAY;
    slideshowDelay = next;
    writeSlideshowDelay(next);
    const select = root()?.querySelector(".fl-slideshow-speed");
    if (select) select.value = String(next);
    if (slideshowActive) restartSlideshowTimer();
  }

  function ensureSettingsRows() {
    const panel = root()?.querySelector('[data-panel="settings"]');
    if (!panel) return;
    let versionRow = panel.querySelector(".fl-version-row");
    if (!versionRow) {
      versionRow = document.createElement("div");
      versionRow.className = "fl-version-row";
      const h3 = panel.querySelector("h3");
      if (h3?.nextSibling) panel.insertBefore(versionRow, h3.nextSibling);
      else panel.prepend(versionRow);
    }
    if (versionRow.dataset.version !== VERSION) { versionRow.dataset.version = VERSION; versionRow.innerHTML = `<span>瀑光版本</span><strong>v${VERSION}</strong>`; }

    let speedRow = panel.querySelector(".fl-slideshow-speed-row");
    if (!speedRow) {
      speedRow = document.createElement("label");
      speedRow.className = "xiv-setting-row fl-slideshow-speed-row";
      speedRow.innerHTML = `<span>大图切换速度</span><select class="xiv-select fl-slideshow-speed"></select>`;
      const autoScrollRow = [...panel.querySelectorAll(".xiv-setting-row")].find((row) => /自动滚动速度/.test(row.textContent || ""));
      const rowContainer = autoScrollRow?.parentNode || panel;
      if (autoScrollRow?.nextSibling) rowContainer.insertBefore(speedRow, autoScrollRow.nextSibling);
      else rowContainer.appendChild(speedRow);
      speedRow.querySelector("select")?.addEventListener("change", (event) => setSlideshowDelay(event.target.value));
    }
    const select = speedRow.querySelector("select");
    if (select && !select.options.length) {
      SPEED_OPTIONS.forEach((ms) => {
        const option = document.createElement("option");
        option.value = String(ms);
        option.textContent = speedLabel(ms);
        select.appendChild(option);
      });
    }
    if (select) select.value = String(slideshowDelay);
  }

  function slideshowIcon() {
    return slideshowActive
      ? '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7" y="5" width="3.8" height="14" rx="1.2"/><rect x="13.2" y="5" width="3.8" height="14" rx="1.2"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.8v12.4c0 .8.9 1.3 1.6.9l9.2-6.2c.6-.4.6-1.4 0-1.8L9.6 4.9C8.9 4.5 8 5 8 5.8Z"/></svg>';
  }

  function ensureSlideshowButton() {
    const app = root();
    if (!app) return;
    if (nativeSlideshowOwnsButton()) {
      // lightbox-enhance owns the only slideshow button. Remove the legacy
      // root-level copy so clicks cannot land on a controller that immediately
      // stops itself.
      app.querySelectorAll(":scope > .xiv-lightbox-slideshow").forEach((node) => node.remove());
      if (slideshowActive) stopSlideshow(false);
      if (app.dataset.flLightbox !== String(isLightboxOpen())) app.dataset.flLightbox = String(isLightboxOpen());
      return;
    }
    let button = app.querySelector(".xiv-lightbox-slideshow");
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "xiv-lightbox-slideshow";
      button.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
      }, true);
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        toggleSlideshow();
      }, true);
      app.appendChild(button);
    }
    const open = isLightboxOpen();
    if (app.dataset.flLightbox !== String(open)) app.dataset.flLightbox = String(open);
    if (!open) {
      stopSlideshow(false);
      return;
    }
    button.dataset.active = slideshowActive ? "true" : "false";
    button.title = slideshowActive ? "暂停大图自动切换" : `开始大图自动切换（${speedLabel(slideshowDelay)}）`;
    button.setAttribute("aria-label", button.title);
    button.innerHTML = slideshowIcon();
  }

  function clickNextInLightbox() {
    const box = lightbox();
    if (!box || box.dataset.active !== "true") {
      stopSlideshow(false);
      return;
    }
    const before = box.innerHTML;
    const arrow = box.querySelector('.xiv-lightbox-arrow[data-side="right"]');
    if (arrow) arrow.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    setTimeout(() => {
      if (box.dataset.active !== "true") return;
      if (box.innerHTML === before) {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", code: "ArrowRight", bubbles: true, cancelable: true }));
      }
      setTimeout(checkLightbox, 120);
    }, 120);
  }

  function restartSlideshowTimer() {
    clearInterval(slideshowTimer);
    slideshowTimer = window.setInterval(clickNextInLightbox, slideshowDelay);
    ensureSlideshowButton();
  }

  function startSlideshow() {
    if (slideshowActive) return;
    slideshowActive = true;
    restartSlideshowTimer();
  }

  function stopSlideshow(update = true) {
    slideshowActive = false;
    clearInterval(slideshowTimer);
    slideshowTimer = 0;
    if (update) ensureSlideshowButton();
  }

  function toggleSlideshow() {
    if (slideshowActive) stopSlideshow();
    else startSlideshow();
  }

  function checkLightbox() {
    const app = root();
    const open = isLightboxOpen();
    if (app) if (app.dataset.flLightbox !== String(open)) app.dataset.flLightbox = String(open);
    if (!open) stopSlideshow(false);
    ensureSlideshowButton();
  }

  function ensureLightboxObserver() {
    const box = lightbox();
    if (!box || box === lightboxObserverTarget) return;
    lightboxObserver?.disconnect?.();
    lightboxObserverTarget = box;
    lightboxObserver = new MutationObserver(() => scheduleRefresh());
    lightboxObserver.observe(box, { childList: true, subtree: false, attributes: true, attributeFilter: ["data-active"] });
  }

  function refreshAll() {
    ensureStyle();
    document.querySelectorAll(".xiv-media-switch").forEach((node) => node.remove());
    ensureTopFilterButton();
    ensureSettingsRows();
    ensureSlideshowButton();
    ensureLightboxObserver();
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshAll, 140);
  }

  function boot() {
    refreshAll();
    clearTimeout(bootTimer);
    if (!root()) bootTimer = setTimeout(boot, 500);
  }

  document.addEventListener("click", () => setTimeout(checkLightbox, 120), true);
  document.addEventListener("keydown", () => setTimeout(checkLightbox, 120), true);
  document.addEventListener("fullscreenchange", scheduleRefresh, true);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();

// FlowLens module: src/patches/lightbox-enhance.js
(() => {
  if (window.__flowLensLightboxEnhancePatch) return;
  window.__flowLensLightboxEnhancePatch = true;
  window.__flowLensSlideshowNativePatch = true;
  window.__flowLensSlideshowOwner = "lightbox-enhance";

  const SETTINGS_KEY = "flowlens-settings-v2";
  const LEGACY_SPEED_KEY = "flowlens-lightbox-slideshow-delay-v1";
  const STYLE_ID = "flowlens-lightbox-enhance-style";
  const SPEED_OPTIONS = [800, 1200, 1800, 2400, 3200];
  const DEFAULT_DELAY = 1200;
  const ZOOM_MAP = { "1": 1.5, "2": 2, "3": 4, "0": 1 };

  let slideshowActive = false;
  let slideshowZoomPaused = false;
  let slideshowTimer = 0;
  let refreshTimer = 0;
  let observer = null;
  let lightboxObserver = null;
  let lightboxObserverTarget = null;
  let zoomFactor = 1;
  let zoomMediaKey = "";
  let drag = null;
  let videoAdvanceTimer = 0;
  let lastEndedMediaKey = "";
  let lastEndedAt = 0;

  function root() { return document.getElementById("xiv-root"); }
  function lightbox() { return root()?.querySelector("#xiv-lightbox"); }
  function isOpen() { return lightbox()?.dataset.active === "true"; }
  function coreApi() { return window.__flowLensControl || null; }
  function ownsSlideshow() {
    return window.__flowLensSlideshowOwner === "lightbox-enhance";
  }

  function readSettings() {
    const extensionSettings = window.__flowLensSettingsStore?.read?.();
    if (extensionSettings) return extensionSettings;
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") || {}; } catch { return {}; }
  }

  function slideshowDelay() {
    const stored = Number(readSettings().lightboxAutoDelay || 0);
    if (SPEED_OPTIONS.includes(stored)) return stored;
    try {
      const legacy = Number(localStorage.getItem(LEGACY_SPEED_KEY) || 0);
      if (SPEED_OPTIONS.includes(legacy)) return legacy;
    } catch {}
    return DEFAULT_DELAY;
  }

  function speedLabel(ms) {
    if (ms <= 800) return "极速 0.8秒";
    if (ms <= 1200) return "默认 1.2秒";
    if (ms <= 1800) return "较快 1.8秒";
    if (ms <= 2400) return "普通 2.4秒";
    return "慢速 3.2秒";
  }

  function installStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      #xiv-lightbox[data-fl-shortcut-zoom="true"] {
        overflow: auto !important;
        align-items: flex-start !important;
        justify-content: flex-start !important;
        scroll-behavior: auto !important;
      }
      #xiv-lightbox[data-fl-shortcut-zoom="true"] img,
      #xiv-lightbox[data-fl-shortcut-zoom="true"] video,
      #xiv-lightbox[data-fl-shortcut-zoom="true"] iframe[data-media-url],
      #xiv-lightbox[data-fl-shortcut-zoom="true"] .xiv-video-frame {
        max-width: none !important;
        max-height: none !important;
        object-fit: contain !important;
        flex: 0 0 auto !important;
        cursor: grab !important;
      }
      #xiv-lightbox[data-fl-dragging="true"] img,
      #xiv-lightbox[data-fl-dragging="true"] video,
      #xiv-lightbox[data-fl-dragging="true"] iframe[data-media-url],
      #xiv-lightbox[data-fl-dragging="true"] .xiv-video-frame { cursor: grabbing !important; }
      #xiv-lightbox .fl-zoom-hint {
        position: fixed;
        left: 50%;
        bottom: max(20px, env(safe-area-inset-bottom, 0px) + 18px);
        transform: translateX(-50%);
        z-index: 2147483647;
        padding: 8px 12px;
        border-radius: 999px;
        color: #fff;
        background: rgba(0,0,0,.58);
        backdrop-filter: blur(10px);
        font: 850 13px/1 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        pointer-events: none;
        opacity: 0;
        transition: opacity .16s ease;
      }
      #xiv-lightbox .fl-zoom-hint[data-show="true"] { opacity: 1; }
    `;
    document.documentElement.appendChild(style);
  }

  function ensureButton() {
    const box = lightbox();
    if (!box || box.dataset.active !== "true") return null;
    if (!ownsSlideshow()) return box.querySelector(".xiv-lightbox-slideshow");
    let btn = box.querySelector(".xiv-lightbox-slideshow");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "xiv-lightbox-slideshow";
      const fav = box.querySelector(".xiv-lightbox-fav");
      if (fav?.parentNode === box) box.insertBefore(btn, fav);
      else box.appendChild(btn);
    }
    const active = String(slideshowActive);
    if (btn.dataset.active !== active) btn.dataset.active = active;
    if (btn.getAttribute("aria-pressed") !== active) btn.setAttribute("aria-pressed", active);
    const title = slideshowActive
      ? (slideshowZoomPaused ? "放大查看中，恢复适应屏幕后继续（点击停止连播）" : "暂停大图自动切换")
      : `开始大图自动切换（${speedLabel(slideshowDelay())}）`;
    if (btn.title !== title) btn.title = title;
    if (btn.getAttribute("aria-label") !== title) btn.setAttribute("aria-label", title);
    return btn;
  }

  function removeButton() {
    if (!ownsSlideshow()) {
      stopSlideshow(false);
      return;
    }
    stopSlideshow(false);
    lightbox()?.querySelector(".xiv-lightbox-slideshow")?.remove();
  }

  function mediaEl() { return lightbox()?.querySelector("img, video, iframe[data-media-url], .xiv-video-frame") || null; }
  function mediaKey(el = mediaEl()) { return el?.currentSrc || el?.src || el?.dataset?.mediaUrl || el?.getAttribute?.("src") || el?.getAttribute?.("srcdoc")?.slice(0, 120) || ""; }

  function iframeVideo(frame) {
    try { return frame?.contentDocument?.querySelector?.("video") || null; } catch { return null; }
  }

  function activeVideo() {
    const box = lightbox();
    return box?.querySelector("video") || iframeVideo(box?.querySelector("iframe[data-media-url], .xiv-video-frame"));
  }

  let waitingVideoKey = "";
  let waitingVideoSince = 0;
  function playVideo(video) {
    if (!video || video.ended) return false;
    if (video.paused && video.dataset.played !== "true") coreApi()?.playVideo?.(video);
    return !video.error && video.dataset.flPlaybackBlocked !== "true";
  }
  function videoRunning() {
    const video = activeVideo();
    if (!video || video.ended || video.error || video.dataset.flPlaybackBlocked === "true") return false;
    const key = mediaKey(video);
    if (key !== waitingVideoKey) { waitingVideoKey = key; waitingVideoSince = Date.now(); }
    playVideo(video);
    if (video.readyState < 2 || video.paused) return Date.now() - waitingVideoSince < 15000;
    waitingVideoSince = Date.now();
    return true;
  }

  function goNext() {
    resetZoom(false);
    const api = coreApi();
    if (typeof api?.showAdjacent === "function") {
      const moved = api.showAdjacent(1);
      return moved !== false;
    }
    const arrow = lightbox()?.querySelector?.('.xiv-lightbox-arrow[data-side="right"]');
    if (arrow) {
      arrow.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      return true;
    }
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", code: "ArrowRight", bubbles: true, cancelable: true }));
    return false;
  }

  function scheduleSlideshow(wait = slideshowDelay()) {
    if (!ownsSlideshow()) return;
    clearTimeout(slideshowTimer);
    if (!slideshowActive || slideshowZoomPaused) return;
    slideshowTimer = window.setTimeout(slideshowTick, Math.max(250, Number(wait) || DEFAULT_DELAY));
    ensureButton();
    window.dispatchEvent(new CustomEvent("flowlens:slideshow-state", { detail: { active: slideshowActive } }));
  }

  function slideshowTick() {
    if (!slideshowActive) return;
    if (!isOpen()) { removeButton(); return; }
    if (imageIsZoomed()) { syncZoomPause(); return; }
    if (videoRunning()) { scheduleSlideshow(650); return; }
    goNext();
    window.setTimeout(() => {
      const video = activeVideo();
      if (video) playVideo(video);
      ensureButton();
      window.dispatchEvent(new CustomEvent("flowlens:slideshow-state", { detail: { active: slideshowActive } }));
    }, 120);
    scheduleSlideshow(slideshowDelay());
  }

  function advanceAfterVideoEnded(sourceKey = "") {
    if (!slideshowActive || !isOpen()) return;
    const key = sourceKey || mediaKey();
    const now = Date.now();
    const currentKey = mediaKey();
    if (key && currentKey && key !== currentKey) return;
    if (key && key === lastEndedMediaKey && now - lastEndedAt < 1200) return;
    lastEndedMediaKey = key;
    lastEndedAt = now;
    clearTimeout(videoAdvanceTimer);
    clearTimeout(slideshowTimer);
    videoAdvanceTimer = window.setTimeout(() => {
      if (!slideshowActive || !isOpen()) return;
      const current = activeVideo();
      if (current && !current.ended && mediaKey(current) === key) return;
      goNext();
      window.setTimeout(() => {
        const nextVideo = activeVideo();
        if (nextVideo) playVideo(nextVideo);
      }, 120);
      scheduleSlideshow(slideshowDelay());
    }, 140);
  }

  function startSlideshow() {
    if (!ownsSlideshow()) return;
    if (!isOpen()) return;
    slideshowActive = true;
    syncZoomPause();
    const video = activeVideo();
    if (video) playVideo(video);
    scheduleSlideshow(video ? 650 : Math.min(480, slideshowDelay()));
    ensureButton();
    window.dispatchEvent(new CustomEvent("flowlens:slideshow-state", { detail: { active: true } }));
  }

  function stopSlideshow(update = true) {
    const changed = slideshowActive;
    slideshowActive = false;
    slideshowZoomPaused = false;
    const box = lightbox();
    if (box?.dataset.flSlideshowPaused) delete box.dataset.flSlideshowPaused;
    clearTimeout(slideshowTimer);
    clearTimeout(videoAdvanceTimer);
    slideshowTimer = 0;
    if (update && isOpen()) ensureButton();
    if (changed) window.dispatchEvent(new CustomEvent("flowlens:slideshow-state", { detail: { active: false } }));
  }

  function toggleSlideshow() { slideshowActive ? stopSlideshow() : startSlideshow(); }

  function imageIsZoomed() {
    const box = lightbox();
    return mediaEl()?.tagName === "IMG" && (box?.dataset.zoom === "actual" || box?.dataset.flShortcutZoom === "true" || box?.dataset.dragging === "true" || box?.dataset.flDragging === "true");
  }

  function syncZoomPause() {
    const paused = slideshowActive && imageIsZoomed();
    if (paused === slideshowZoomPaused) return;
    slideshowZoomPaused = paused;
    const box = lightbox();
    if (paused) {
      clearTimeout(slideshowTimer);
      clearTimeout(videoAdvanceTimer);
      slideshowTimer = 0;
      if (box) box.dataset.flSlideshowPaused = "zoom";
    } else {
      if (box?.dataset.flSlideshowPaused) delete box.dataset.flSlideshowPaused;
      if (slideshowActive) scheduleSlideshow(slideshowDelay());
    }
    ensureButton();
    window.dispatchEvent(new CustomEvent("flowlens:slideshow-state", { detail: { active: slideshowActive, paused, reason: paused ? "zoom" : "" } }));
  }

  function ensureZoomHint() {
    const box = lightbox();
    if (!box) return null;
    let hint = box.querySelector(".fl-zoom-hint");
    if (!hint) {
      hint = document.createElement("div");
      hint.className = "fl-zoom-hint";
      box.appendChild(hint);
    }
    return hint;
  }

  function showZoomHint(text) {
    const hint = ensureZoomHint();
    if (!hint) return;
    hint.textContent = text;
    hint.dataset.show = "true";
    clearTimeout(Number(hint.dataset.timer || 0));
    hint.dataset.timer = String(window.setTimeout(() => { hint.dataset.show = "false"; }, 900));
  }

  function clearMediaStyle(el) {
    if (!el) return;
    ["width", "height", "max-width", "max-height", "margin", "margin-left", "margin-top", "margin-right", "margin-bottom"].forEach((p) => el.style.removeProperty(p));
  }

  function resetZoom(notify = false) {
    const box = lightbox();
    clearMediaStyle(mediaEl());
    if (box) {
      delete box.dataset.flShortcutZoom;
      delete box.dataset.flZoomFactor;
      delete box.dataset.flDragging;
      box.scrollTo?.({ left: 0, top: 0, behavior: "auto" });
    }
    zoomFactor = 1;
    zoomMediaKey = "";
    if (notify) showZoomHint("已恢复适应屏幕");
  }

  function baseSize(el) {
    const rect = el.getBoundingClientRect?.();
    return {
      width: Math.max(1, Math.round(rect?.width || el.clientWidth || el.naturalWidth || el.videoWidth || 1)),
      height: Math.max(1, Math.round(rect?.height || el.clientHeight || el.naturalHeight || el.videoHeight || 1))
    };
  }

  function applyZoom(factor, notify = true) {
    const box = lightbox();
    const el = mediaEl();
    if (!box || box.dataset.active !== "true" || !el) return;
    const next = Number(factor) > 1 ? Number(factor) : 1;
    if (next === 1) { resetZoom(true); return; }
    if (el.tagName === "IMG" && !el.complete) {
      el.addEventListener("load", () => applyZoom(next, notify), { once: true });
      return;
    }
    const key = mediaKey(el);
    if (zoomMediaKey && zoomMediaKey !== key) resetZoom(false);
    zoomMediaKey = key;
    const size = baseSize(el);
    const width = Math.round(size.width * next);
    const height = Math.round(size.height * next);
    const marginX = Math.max(40, Math.round((box.clientWidth - width) / 2));
    const marginY = Math.max(40, Math.round((box.clientHeight - height) / 2));
    el.style.setProperty("width", `${width}px`, "important");
    el.style.setProperty("height", `${height}px`, "important");
    el.style.setProperty("max-width", "none", "important");
    el.style.setProperty("max-height", "none", "important");
    el.style.setProperty("margin", `${marginY}px ${marginX}px`, "important");
    box.dataset.flShortcutZoom = "true";
    box.dataset.flZoomFactor = String(next);
    zoomFactor = next;
    const center = () => {
      if (!box.isConnected || box.dataset.active !== "true" || box.dataset.flDragging === "true") return;
      box.scrollTo?.({
        left: Math.max(0, Math.round(marginX + width / 2 - box.clientWidth / 2)),
        top: Math.max(0, Math.round(marginY + height / 2 - box.clientHeight / 2)),
        behavior: "auto"
      });
    };
    requestAnimationFrame(center);
    window.setTimeout(center, 120);
    if (notify) showZoomHint(`已放大 ${next}×`);
  }

  function claim(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  }

  function onSlideshowPointerDown(event) {
    if (!event.target?.closest?.(".xiv-lightbox-slideshow")) return;
    if (!isOpen()) return;
    if (!ownsSlideshow()) return;
    claim(event);
  }

  function onClick(event) {
    if (event.target?.closest?.(".xiv-lightbox-slideshow")) {
      if (!ownsSlideshow()) return;
      claim(event);
      toggleSlideshow();
      return;
    }
    if (event.target?.closest?.(".xiv-lightbox-close")) window.setTimeout(removeButton, 40);
    if (event.target?.closest?.(".xiv-lightbox-arrow")) window.setTimeout(() => resetZoom(false), 40);
  }

  function onKeydown(event) {
    if (!isOpen()) return;
    const target = event.target;
    if (target?.matches?.("input, textarea, select, [contenteditable='true'], [contenteditable='']")) return;
    if (event.key === "Escape") { window.setTimeout(removeButton, 40); return; }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") window.setTimeout(() => resetZoom(false), 40);
    if (!(event.key in ZOOM_MAP) || event.ctrlKey || event.metaKey || event.altKey) return;
    claim(event);
    applyZoom(ZOOM_MAP[event.key]);
  }

  function onPointerDown(event) {
    if (event.target?.tagName === "VIDEO") return;
    const box = lightbox();
    if (!box || box.dataset.active !== "true" || box.dataset.flShortcutZoom !== "true") return;
    if (!event.target?.closest?.("#xiv-lightbox img, #xiv-lightbox video, #xiv-lightbox iframe")) return;
    if (event.target?.closest?.(".xiv-lightbox-fav, .xiv-lightbox-close, .xiv-lightbox-arrow, .xiv-lightbox-slideshow")) return;
    drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop };
    box.dataset.flDragging = "true";
    event.target?.setPointerCapture?.(event.pointerId);
    claim(event);
  }

  function onPointerMove(event) {
    const box = lightbox();
    if (!box || !drag || drag.pointerId !== event.pointerId) return;
    box.scrollLeft = drag.left - (event.clientX - drag.x);
    box.scrollTop = drag.top - (event.clientY - drag.y);
    claim(event);
  }

  function onPointerUp(event) {
    const box = lightbox();
    if (!drag || (event && drag.pointerId !== event.pointerId)) return;
    drag = null;
    if (box) delete box.dataset.flDragging;
  }

  function watchLightbox() {
    const box = lightbox();
    if (!box || box === lightboxObserverTarget) return;
    lightboxObserver?.disconnect?.();
    lightboxObserverTarget = box;
    lightboxObserver = new MutationObserver(() => { syncZoomPause(); scheduleRefresh(50); });
    lightboxObserver.observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-active", "data-zoom", "data-fl-shortcut-zoom", "data-dragging", "data-fl-dragging"] });
  }

  function refresh() {
    installStyle();
    watchLightbox();
    if (!isOpen()) { removeButton(); resetZoom(false); return; }
    syncZoomPause();
    const key = mediaKey();
    if (zoomMediaKey && key && zoomMediaKey !== key) resetZoom(false);
    ensureButton();
  }

  function scheduleRefresh(delay = 80) {
    clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(refresh, delay);
  }

  window.addEventListener("message", (event) => {
    const msg = event.data || {};
    const frame = lightbox()?.querySelector("iframe[data-media-url]");
    if (!frame || event.source !== frame.contentWindow) return;
    if (msg.type === "XIV_VIDEO_TIME" && msg.eventName === "ended") advanceAfterVideoEnded(String(msg.url || ""));
  });
  window.addEventListener("flowlens:video-ended", event => advanceAfterVideoEnded(String(event.detail?.url || "")));
  document.addEventListener("pointerdown", onSlideshowPointerDown, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKeydown, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointermove", onPointerMove, true);
  document.addEventListener("pointerup", onPointerUp, true);
  document.addEventListener("pointercancel", onPointerUp, true);
  document.addEventListener("ended", (event) => {
    if (event.target?.matches?.("#xiv-lightbox video")) advanceAfterVideoEnded(mediaKey(event.target));
  }, true);

  observer = new MutationObserver(() => scheduleRefresh(80));
  if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-active"] });
  scheduleRefresh(0);
})();

// FlowLens module: src/patches/lightbox-ios-smooth.js
(() => {
  if (window.__flowLensIosSmoothPatch) return;
  window.__flowLensIosSmoothPatch = true;

  // The core owns image sources and the bounded neighbour preload queue.
  // An async src setter can commit an old image after navigation; a second
  // Image cache also retains the entire gallery. Keep this patch visual only.
  const style = document.createElement("style");
  style.id = "flowlens-lightbox-ios-smooth-style";
  style.textContent = `
    #xiv-lightbox[data-active="true"] { contain: none !important; }
    #xiv-lightbox img, #xiv-lightbox video {
      opacity: 1 !important;
      transition: none !important;
      backface-visibility: visible !important;
    }
  `;
  document.documentElement.appendChild(style);
})();

// FlowLens module: src/patches/lightbox-gallery-swipe.js
(() => {
  window.__flowLensLightboxGallerySwipe = true;
})();

// FlowLens module: src/patches/lightbox-icon-dom-fix.js
(() => {
  // Disabled: live-page DOM pruning caused loading issues on some sites.
})();

// FlowLens module: src/patches/lightbox-icons-unified.js
(() => {
  if (window.__flowLensLightboxIconsUnified) return;
  window.__flowLensLightboxIconsUnified = true;

  const STYLE_ID = "flowlens-lightbox-icons-unified-style";
  const SIZE = 46;
  const GAP = 8;
  const RIGHT = 14;
  const HEART_RED = "#e11d48";
  let timer = 0;

  function root() { return document.getElementById("xiv-root"); }
  function box() { return root()?.querySelector("#xiv-lightbox"); }

  function installStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      #xiv-root > .xiv-lightbox-slideshow,
      body > .xiv-lightbox-slideshow,
      html > .xiv-lightbox-slideshow,
      .xiv-lightbox-slideshow[data-fl-legacy-hidden="true"] {
        display: none !important;
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
      #xiv-root {
        contain: none !important;
        transform: none !important;
      }
      #xiv-lightbox[data-active="true"] {
        contain: none !important;
        transform: none !important;
      }
      #xiv-lightbox .xiv-lightbox-slideshow,
      #xiv-lightbox .xiv-lightbox-zoom,
      #xiv-lightbox .xiv-lightbox-fav,
      #xiv-lightbox .xiv-lightbox-close {
        position: fixed !important;
        top: max(10px, env(safe-area-inset-top, 0px) + 10px) !important;
        bottom: auto !important;
        left: auto !important;
        inset-block-end: auto !important;
        inset-inline-start: auto !important;
        width: ${SIZE}px !important;
        height: ${SIZE}px !important;
        min-width: ${SIZE}px !important;
        min-height: ${SIZE}px !important;
        border-radius: 999px !important;
        border: 1px solid rgba(0,0,0,.14) !important;
        background: rgba(255,255,255,.96) !important;
        background-image: none !important;
        color: #111 !important;
        box-shadow: 0 1px 4px rgba(0,0,0,.10) !important;
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        padding: 0 !important;
        margin: 0 !important;
        opacity: 1 !important;
        visibility: visible !important;
        pointer-events: auto !important;
        cursor: pointer !important;
        z-index: 2147483647 !important;
        transform: none !important;
        translate: none !important;
        scale: none !important;
        rotate: none !important;
        transform-origin: center center !important;
        contain: layout paint style !important;
        transition: none !important;
        will-change: auto !important;
        overflow: hidden !important;
        text-indent: 0 !important;
        filter: none !important;
      }
      #xiv-lightbox .xiv-lightbox-close { right: ${RIGHT}px !important; }
      #xiv-lightbox .xiv-lightbox-fav { right: ${RIGHT + SIZE + GAP}px !important; }
      #xiv-lightbox .xiv-lightbox-slideshow { right: ${RIGHT + (SIZE + GAP) * 2}px !important; }
      #xiv-lightbox .xiv-lightbox-zoom { right: ${RIGHT + (SIZE + GAP) * 3}px !important; }
      #xiv-lightbox .xiv-lightbox-arrow {
        position: fixed !important;
        top: 50dvh !important;
        bottom: auto !important;
        width: ${SIZE}px !important;
        height: ${SIZE}px !important;
        margin-top: -${SIZE / 2}px !important;
        transform: none !important;
        translate: none !important;
        scale: none !important;
        rotate: none !important;
        transform-origin: center center !important;
        contain: layout paint style !important;
        transition: none !important;
        will-change: auto !important;
        z-index: 2147483647 !important;
      }
      #xiv-lightbox .xiv-lightbox-arrow[data-side="left"] {
        left: max(${RIGHT}px, env(safe-area-inset-left, 0px) + ${RIGHT}px) !important;
        right: auto !important;
      }
      #xiv-lightbox .xiv-lightbox-arrow[data-side="right"] {
        right: max(${RIGHT}px, env(safe-area-inset-right, 0px) + ${RIGHT}px) !important;
        left: auto !important;
      }
      #xiv-lightbox .xiv-lightbox-fav[data-favorited="true"] {
        color: ${HEART_RED} !important;
        border-color: rgba(225,29,72,.28) !important;
      }
      #xiv-lightbox .xiv-lightbox-slideshow::before,
      #xiv-lightbox .xiv-lightbox-slideshow::after,
      #xiv-lightbox .xiv-lightbox-zoom::before,
      #xiv-lightbox .xiv-lightbox-zoom::after,
      #xiv-lightbox .xiv-lightbox-fav::before,
      #xiv-lightbox .xiv-lightbox-fav::after,
      #xiv-lightbox .xiv-lightbox-close::before,
      #xiv-lightbox .xiv-lightbox-close::after {
        content: none !important;
        display: none !important;
      }
      #xiv-lightbox .xiv-lightbox-slideshow svg,
      #xiv-lightbox .xiv-lightbox-zoom svg,
      #xiv-lightbox .xiv-lightbox-fav svg,
      #xiv-lightbox .xiv-lightbox-close svg {
        display: block !important;
        width: 24px !important;
        height: 24px !important;
        min-width: 24px !important;
        min-height: 24px !important;
        opacity: 1 !important;
        visibility: visible !important;
        color: currentColor !important;
        stroke: currentColor !important;
        filter: none !important;
        flex: 0 0 auto !important;
      }
      #xiv-lightbox .xiv-lightbox-slideshow svg path,
      #xiv-lightbox .xiv-lightbox-slideshow svg rect { fill: currentColor !important; stroke: none !important; }
      #xiv-lightbox .xiv-lightbox-zoom[data-active="true"] { color: #315bd8 !important; border-color: rgba(49,91,216,.3) !important; }
      #xiv-lightbox .xiv-lightbox-fav[data-favorited="true"] svg,
      #xiv-lightbox .xiv-lightbox-fav[data-favorited="true"] svg path {
        color: ${HEART_RED} !important;
        fill: ${HEART_RED} !important;
        stroke: ${HEART_RED} !important;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function hideLegacyDuplicates(lb) {
    document.querySelectorAll(".xiv-lightbox-slideshow").forEach((btn) => {
      if (lb && lb.contains(btn)) return;
      btn.dataset.flLegacyHidden = "true";
      btn.style.setProperty("display", "none", "important");
      btn.style.setProperty("visibility", "hidden", "important");
      btn.style.setProperty("opacity", "0", "important");
      btn.style.setProperty("pointer-events", "none", "important");
    });
  }

  function svgEl(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    if (name === "pause") {
      [[7, 5], [13.2, 5]].forEach(([x, y]) => {
        const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        rect.setAttribute("x", String(x));
        rect.setAttribute("y", String(y));
        rect.setAttribute("width", "3.8");
        rect.setAttribute("height", "14");
        rect.setAttribute("rx", "1.2");
        rect.setAttribute("fill", "currentColor");
        svg.appendChild(rect);
      });
    } else {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M8 5.8v12.4c0 .8.9 1.3 1.6.9l9.2-6.2c.6-.4.6-1.4 0-1.8L9.6 4.9C8.9 4.5 8 5 8 5.8Z");
      path.setAttribute("fill", "currentColor");
      svg.appendChild(path);
    }
    return svg;
  }

  function ensureSlideshowButton(lb) {
    const buttons = Array.from(lb.querySelectorAll(".xiv-lightbox-slideshow"));
    let btn = buttons[0];
    buttons.slice(1).forEach((dup) => dup.remove());
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.className = "xiv-lightbox-slideshow";
      btn.dataset.active = "false";
      const fav = lb.querySelector(".xiv-lightbox-fav");
      if (fav?.parentNode === lb) lb.insertBefore(btn, fav);
      else lb.appendChild(btn);
    }
    return btn;
  }

  function drawButton(btn) {
    if (!btn) return;
    const wanted = btn.dataset.active === "true" ? "pause" : "play";
    if (btn.dataset.flUnifiedIcon === wanted && btn.querySelector("svg")) return;
    btn.dataset.flUnifiedIcon = wanted;
    btn.textContent = "";
    btn.appendChild(svgEl(wanted));
  }

  function scan() {
    installStyle();
    const lb = box();
    hideLegacyDuplicates(lb);
    if (!lb || lb.dataset.active !== "true") return;
    drawButton(ensureSlideshowButton(lb));
  }

  function schedule(delay = 30) {
    clearTimeout(timer);
    timer = window.setTimeout(scan, delay);
  }

  document.addEventListener("click", () => schedule(20), true);
  document.addEventListener("keydown", () => schedule(20), true);
  window.addEventListener("flowlens:slideshow-state", () => schedule(0));
  const observer = new MutationObserver(() => schedule(60));
  if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-active", "data-favorited"] });
  schedule(0);
})();

// FlowLens module: src/patches/lightbox-toolbar-stable.js
(() => {
  window.__flowLensLightboxStableToolbar = true;
})();

// FlowLens module: src/patches/page-bookmarks.js
(() => {
  if (window.__flowLensPageBookmarksPatch) return;
  window.__flowLensPageBookmarksPatch = true;

  const KEY = "flowlens-page-bookmarks-v2";
  const MAX_ITEMS = 300;
  const extensionStorage = typeof chrome !== "undefined" ? chrome.storage?.local || null : null;
  let extensionItems = [];
  const SAVE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4.5h12a1 1 0 0 1 1 1v15l-7-4-7 4v-15a1 1 0 0 1 1-1Z"/></svg>';
  const LIST_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h11M8 12h11M8 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg>';

  const root = () => document.getElementById("xiv-root");
  const settingsPanel = () => root()?.querySelector('[data-panel="settings"]') || null;

  function normalizeUrl(url = location.href) {
    try {
      const parsed = new URL(url, location.href);
      parsed.hash = "";
      return parsed.href;
    } catch {
      return String(url || "").split("#")[0];
    }
  }

  function hostOf(url) {
    try { return new URL(url, location.href).hostname; } catch { return ""; }
  }

  function currentUrl() {
    return normalizeUrl(window.__flowLensControl?.currentPageBookmarkUrl?.() || location.href);
  }

  function currentTitle(url = currentUrl()) {
    const title = window.__flowLensControl?.currentPageBookmarkTitle?.()
      || document.querySelector('meta[property="og:title"], meta[name="twitter:title"]')?.getAttribute?.("content")
      || document.querySelector("h1")?.textContent
      || document.title
      || "";
    return String(title || hostOf(url) || url)
      .replace(/\s+/g, " ")
      .replace(/\s*[-_|–—]+\s*(?:xChina|PornPics|FlowLens|瀑光).*$/i, "")
      .trim();
  }

  function status(text) {
    const node = document.getElementById("xiv-status");
    if (node) node.textContent = text;
  }

  function escapeHtml(value) {
    return String(value || "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
  }

  function readItems() {
    if (extensionStorage) return extensionItems.slice(0, MAX_ITEMS);
    try {
      const items = JSON.parse(localStorage.getItem(KEY) || "[]");
      return Array.isArray(items) ? items.filter((item) => item?.url).slice(0, MAX_ITEMS) : [];
    } catch {
      return [];
    }
  }

  function writeItems(items) {
    const seen = new Set();
    const clean = [];
    for (const item of items) {
      const url = normalizeUrl(item?.url || "");
      if (!url || seen.has(url)) continue;
      seen.add(url);
      clean.push({
        url,
        title: item.title || hostOf(url) || url,
        host: item.host || hostOf(url),
        cover: item.cover || "",
        mediaCount: Number(item.mediaCount || 0),
        createdAt: item.createdAt || new Date().toISOString(),
        updatedAt: item.updatedAt || item.createdAt || new Date().toISOString()
      });
    }
    const result = clean.slice(0, MAX_ITEMS);
    if (extensionStorage) {
      extensionItems = result;
      extensionStorage.set({ [KEY]: result });
    } else {
      localStorage.setItem(KEY, JSON.stringify(result));
    }
    return result;
  }

  async function loadExtensionItems() {
    if (!extensionStorage) return;
    try {
      const result = await extensionStorage.get(KEY);
      extensionItems = Array.isArray(result?.[KEY]) ? result[KEY].filter((item) => item?.url).slice(0, MAX_ITEMS) : [];
    } catch {
      extensionItems = [];
    }
    syncButton();
    renderPanel();
  }

  function coverOfCurrentPage() {
    const node = document.querySelector('#xiv-root .xiv-tile img[src], meta[property="og:image"], meta[name="twitter:image"], img[src]');
    const raw = node?.getAttribute?.("content") || node?.currentSrc || node?.getAttribute?.("src") || "";
    try { return raw ? new URL(raw, location.href).href : ""; } catch { return ""; }
  }

  function injectStyle() {
    if (document.getElementById("fl-page-bookmarks-style")) return;
    const style = document.createElement("style");
    style.id = "fl-page-bookmarks-style";
    style.textContent = `
      #xiv-root .fl-page-bookmark-btn svg { width: 20px !important; height: 20px !important; display: block !important; }
      #xiv-root #xiv-page-bookmarks-controls { display: none !important; visibility: hidden !important; pointer-events: none !important; }
      #xiv-root #xiv-topbar .fl-page-bookmark-btn { display: none !important; }
      #xiv-root .fl-page-bookmark-settings {
        display: grid !important;
        grid-template-columns: 1fr 1fr !important;
        gap: 8px !important;
        margin: 10px 0 2px !important;
        padding: 10px !important;
        border-radius: 14px !important;
        background: rgba(92,104,132,.07) !important;
        border: 1px solid rgba(127,127,127,.12) !important;
      }
      #xiv-root[data-theme="dark"] .fl-page-bookmark-settings { background: rgba(255,255,255,.06) !important; }
      #xiv-root .fl-page-bookmark-settings-title {
        grid-column: 1 / -1 !important;
        color: #6d7482 !important;
        font-size: 11px !important;
        font-weight: 900 !important;
        letter-spacing: .08em !important;
      }
      #xiv-root[data-theme="dark"] .fl-page-bookmark-settings-title { color: #b7bdc9 !important; }
      #xiv-root .fl-page-bookmark-settings-btn {
        min-width: 0 !important;
        height: 40px !important;
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        gap: 8px !important;
        padding: 0 12px !important;
        border: 1px solid rgba(127,127,127,.18) !important;
        border-radius: 12px !important;
        background: rgba(255,255,255,.78) !important;
        color: inherit !important;
        font-size: 13px !important;
        font-weight: 850 !important;
        cursor: pointer !important;
      }
      #xiv-root[data-theme="dark"] .fl-page-bookmark-settings-btn { background: rgba(255,255,255,.08) !important; }
      #xiv-root .fl-page-bookmark-btn[data-saved="true"] { color: #ffb648 !important; border-color: rgba(255,190,80,.56) !important; background: rgba(255,190,80,.22) !important; }
      #xiv-root .fl-page-bookmark-btn[data-saved="true"] svg { fill: currentColor !important; }
      #xiv-root .fl-page-bookmark-panel {
        position: fixed !important;
        right: max(12px, env(safe-area-inset-right, 0px) + 8px) !important;
        top: max(62px, env(safe-area-inset-top, 0px) + 58px) !important;
        z-index: 2147483647 !important;
        width: min(420px, calc(100vw - 18px)) !important;
        max-height: min(78vh, 650px) !important;
        display: none !important;
        flex-direction: column !important;
        overflow: hidden !important;
        border-radius: 14px !important;
        background: rgba(248,249,251,.97) !important;
        color: #111 !important;
        border: 1px solid rgba(0,0,0,.1) !important;
        box-shadow: 0 24px 72px rgba(0,0,0,.3) !important;
        backdrop-filter: blur(18px) !important;
        font-family: system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif !important;
      }
      #xiv-root[data-theme="dark"] .fl-page-bookmark-panel { background: rgba(18,19,23,.97) !important; color: #f5f5f5 !important; border-color: rgba(255,255,255,.12) !important; }
      #xiv-root .fl-page-bookmark-panel[data-open="true"] { display: flex !important; }
      #xiv-root .fl-page-bookmark-head { display: flex !important; align-items: center !important; justify-content: space-between !important; gap: 10px !important; padding: 11px 12px !important; border-bottom: 1px solid rgba(0,0,0,.08) !important; }
      #xiv-root .fl-page-bookmark-head strong { font-size: 17px !important; font-weight: 950 !important; }
      #xiv-root .fl-page-bookmark-close { width: 32px !important; height: 32px !important; border: 0 !important; border-radius: 999px !important; background: rgba(0,0,0,.08) !important; color: inherit !important; cursor: pointer !important; font-size: 18px !important; }
      #xiv-root .fl-page-bookmark-list { overflow: auto !important; padding: 6px 8px 10px !important; }
      #xiv-root .fl-page-bookmark-empty { padding: 22px !important; text-align: center !important; font-weight: 850 !important; opacity: .65 !important; }
      #xiv-root .fl-page-bookmark-item { display: grid !important; grid-template-columns: 46px minmax(0, 1fr) auto !important; align-items: center !important; gap: 9px !important; padding: 8px !important; margin: 5px 0 !important; border-radius: 12px !important; background: rgba(0,0,0,.045) !important; }
      #xiv-root[data-theme="dark"] .fl-page-bookmark-item { background: rgba(255,255,255,.08) !important; }
      #xiv-root .fl-page-bookmark-cover { width: 46px !important; height: 46px !important; border-radius: 10px !important; object-fit: cover !important; background: rgba(0,0,0,.1) !important; }
      #xiv-root .fl-page-bookmark-title { font-size: 13px !important; line-height: 1.25 !important; font-weight: 900 !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important; }
      #xiv-root .fl-page-bookmark-url { margin-top: 2px !important; font-size: 11px !important; color: #61708a !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important; direction: ltr !important; }
      #xiv-root .fl-page-bookmark-actions { display: flex !important; gap: 4px !important; }
      #xiv-root .fl-page-bookmark-actions button { height: 30px !important; padding: 0 10px !important; border: 0 !important; border-radius: 999px !important; background: rgba(255,255,255,.86) !important; color: inherit !important; cursor: pointer !important; font-size: 13px !important; font-weight: 900 !important; }
      #xiv-root .fl-page-bookmark-actions [data-action="remove"] { color: #c2410c !important; }
      @media (max-width: 560px) { #xiv-root .fl-page-bookmark-panel { left: 6px !important; right: 6px !important; width: auto !important; } }
    `;
    document.documentElement.appendChild(style);
  }

  function removeLegacyControls() {
    document.querySelectorAll("#xiv-root #xiv-page-bookmarks-controls").forEach((node) => node.remove());
  }

  function ensurePanel() {
    const app = root();
    if (!app) return null;
    removeLegacyControls();
    let panel = app.querySelector(".fl-page-bookmark-panel");
    if (panel) return panel;
    panel = document.createElement("section");
    panel.className = "fl-page-bookmark-panel";
    panel.innerHTML = '<div class="fl-page-bookmark-head"><strong>收藏页面</strong><button type="button" class="fl-page-bookmark-close" title="关闭">×</button></div><div class="fl-page-bookmark-list"></div>';
    app.appendChild(panel);
    panel.querySelector(".fl-page-bookmark-close")?.addEventListener("click", () => { panel.dataset.open = "false"; });
    return panel;
  }

  function renderPanel() {
    const panel = ensurePanel();
    if (!panel) return;
    const list = panel.querySelector(".fl-page-bookmark-list");
    const items = readItems();
    if (!items.length) {
      list.innerHTML = '<div class="fl-page-bookmark-empty">还没有收藏页面</div>';
      return;
    }
    list.innerHTML = items.map((item, index) => `
      <article class="fl-page-bookmark-item" data-index="${index}">
        ${item.cover ? `<img class="fl-page-bookmark-cover" loading="lazy" decoding="async" src="${escapeHtml(item.cover)}" alt="">` : '<div class="fl-page-bookmark-cover"></div>'}
        <div class="fl-page-bookmark-info" title="${escapeHtml(item.url)}">
          <div class="fl-page-bookmark-title">${escapeHtml(item.title || item.url)}</div>
          <div class="fl-page-bookmark-url">${escapeHtml(item.url)}${item.mediaCount ? ` · ${item.mediaCount} 项` : ""}</div>
        </div>
        <div class="fl-page-bookmark-actions">
          <button type="button" data-action="open">打开</button>
          <button type="button" data-action="remove">删除</button>
        </div>
      </article>
    `).join("");
  }

  function syncButton() {
    const button = root()?.querySelector('[data-fl-page-bookmark="save"]');
    if (!button) return;
    const url = currentUrl();
    const saved = readItems().some((item) => normalizeUrl(item.url) === url);
    if (button.dataset.saved !== String(saved)) button.dataset.saved = String(saved);
    if (button.dataset.url !== url) button.dataset.url = url;
    const title = saved ? "取消收藏本页" : "收藏本页";
    if (button.title !== title) button.title = title;
  }

  function toggleCurrentPage() {
    syncButton();
    const url = currentUrl();
    const items = readItems();
    const existing = items.findIndex((item) => normalizeUrl(item.url) === url);
    if (existing >= 0) {
      items.splice(existing, 1);
      writeItems(items);
      status("已取消收藏本页");
    } else {
      const now = new Date().toISOString();
      writeItems([{
        url,
        title: currentTitle(url),
        host: hostOf(url),
        cover: coverOfCurrentPage(),
        mediaCount: document.querySelectorAll("#xiv-root .xiv-tile").length || 0,
        createdAt: now,
        updatedAt: now
      }, ...items]);
      status("已收藏本页");
    }
    renderPanel();
    syncButton();
  }

  async function openItem(index) {
    const item = readItems()[index];
    if (!item?.url) return;
    const panel = root()?.querySelector(".fl-page-bookmark-panel");
    if (panel) panel.dataset.open = "false";
    try {
      const ok = await window.__flowLensControl?.loadSavedPage?.(item.url);
      if (ok) {
        status("已打开收藏页面");
        return;
      }
    } catch {}
    location.href = item.url;
  }

  function removeItem(index) {
    const items = readItems();
    items.splice(index, 1);
    writeItems(items);
    renderPanel();
    syncButton();
    status("已删除收藏");
  }

  function makeButton(kind, icon, title) {
    const button = document.createElement("button");
    button.className = "fl-page-bookmark-settings-btn fl-page-bookmark-btn";
    button.type = "button";
    button.dataset.flPageBookmark = kind;
    button.title = title;
    button.innerHTML = `${icon}<span>${title}</span>`;
    return button;
  }

  function installButtons() {
    injectStyle();
    removeLegacyControls();
    ensurePanel();
    root()?.querySelectorAll('#xiv-topbar .fl-page-bookmark-btn').forEach((button) => button.remove());
    const panel = settingsPanel();
    if (!panel) return;
    let section = panel.querySelector(".fl-page-bookmark-settings");
    if (!section) {
      section = document.createElement("section");
      section.className = "fl-page-bookmark-settings";
      section.innerHTML = '<div class="fl-page-bookmark-settings-title">页面收藏</div>';
      panel.appendChild(section);
      const save = makeButton("save", SAVE_ICON, "收藏本页");
      section.appendChild(save);
      save.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleCurrentPage();
      });
      const list = makeButton("list", LIST_ICON, "收藏列表");
      section.appendChild(list);
      list.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const panel = ensurePanel();
        if (!panel) return;
        panel.dataset.open = panel.dataset.open === "true" ? "false" : "true";
        renderPanel();
      });
    }
    syncButton();
  }

  document.addEventListener("click", (event) => {
    const row = event.target?.closest?.("#xiv-root .fl-page-bookmark-item");
    if (!row) return;
    const index = Number(row.dataset.index || -1);
    if (event.target.closest("[data-action='remove']")) {
      event.preventDefault();
      event.stopPropagation();
      removeItem(index);
      return;
    }
    if (event.target.closest("[data-action='open'], .fl-page-bookmark-info")) {
      event.preventDefault();
      event.stopPropagation();
      openItem(index);
    }
  }, true);

  window.addEventListener("flowlens:page-url-changed", () => {
    window.setTimeout(() => {
      syncButton();
      renderPanel();
    }, 30);
  });
  window.addEventListener("popstate", () => window.setTimeout(syncButton, 30));
  window.addEventListener("storage", (event) => {
    if (!event.key || event.key === KEY) syncButton();
  });
  if (typeof chrome !== "undefined") {
    chrome.storage?.onChanged?.addListener?.((changes, areaName) => {
      if (areaName !== "local" || !changes[KEY]) return;
      extensionItems = Array.isArray(changes[KEY].newValue) ? changes[KEY].newValue.slice(0, MAX_ITEMS) : [];
      syncButton();
      renderPanel();
    });
  }

  let timer = 0;
  function scheduleInstall() {
    clearTimeout(timer);
    timer = window.setTimeout(installButtons, 80);
  }

  new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node => node.nodeType === 1 && (node.id === "xiv-root" || node.matches?.('.fl-page-bookmark-settings, .xiv-panel[data-panel="settings"]') || node.querySelector?.('.xiv-panel[data-panel="settings"]'))))) scheduleInstall();
  }).observe(document.documentElement, { childList: true, subtree: true });
  loadExtensionItems();
  installButtons();
})();

// FlowLens module: src/ui/interface.js
(() => {
  // Visual layer only. Media lifetime, gesture recognition and navigation stay
  // in the core; this module installs no observers, timers or input handlers.
  if (document.getElementById('flowlens-interface-style')) return;
  const style = document.createElement('style');
  style.id = 'flowlens-interface-style';
  style.textContent = `
    #xiv-root {
      --fl-accent: #0a84ff;
      --fl-surface: #202124;
      --fl-border: rgba(255,255,255,.14);
      --fl-text: #f5f5f7;
      --fl-duration: 160ms;
      --fl-ease: cubic-bezier(.22,.68,0,1);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
      -webkit-tap-highlight-color: transparent;
      color-scheme: dark;
    }
    #xiv-root[data-theme="light"] {
      --fl-accent: #007aff; --fl-surface: #fff;
      --fl-border: rgba(0,0,0,.1); --fl-text: #1d1d1f;
      color-scheme: light; background: #f2f2f7;
    }
    #xiv-root[data-active] .xiv-btn, #xiv-root[data-active] .xiv-select {
      border-color: var(--fl-border); font-weight: 600;
      background: var(--fl-surface); color: var(--fl-text);
      backdrop-filter: none; -webkit-backdrop-filter: none;
      touch-action: manipulation;
      transition: transform var(--fl-duration) var(--fl-ease), opacity var(--fl-duration) ease;
    }
    #xiv-root[data-active] .xiv-btn:not(:disabled):active { transform: scale(.94); opacity: .72; }
    #xiv-root[data-active] .xiv-btn:focus-visible, #xiv-root[data-active] .xiv-select:focus-visible,
    #xiv-root[data-active] .xiv-tile:focus-visible { outline: 3px solid var(--fl-accent); outline-offset: 3px; }
    #xiv-root[data-active] .xiv-btn:disabled { opacity: .35; }
    #xiv-root #xiv-lightbox :is(.xiv-lightbox-zoom, .xiv-lightbox-fav, .xiv-lightbox-close, .xiv-lightbox-slideshow, .xiv-lightbox-arrow) {
      box-sizing: border-box !important;
      width: 48px !important; height: 48px !important;
      min-width: 48px !important; min-height: 48px !important;
      padding: 0 !important; border-radius: 999px !important;
      border: 1px solid var(--fl-border) !important;
      background: var(--fl-surface) !important; color: var(--fl-text) !important;
      box-shadow: none !important; backdrop-filter: none !important;
      display: flex !important; align-items: center !important; justify-content: center !important;
      opacity: 1 !important; font-size: 0 !important; line-height: 0 !important;
      text-indent: 0 !important; touch-action: manipulation;
    }
    #xiv-root #xiv-lightbox .xiv-lightbox-arrow { margin-top: -24px !important; }
    #xiv-root #xiv-lightbox :is(.xiv-lightbox-zoom, .xiv-lightbox-fav, .xiv-lightbox-close, .xiv-lightbox-slideshow, .xiv-lightbox-arrow) svg {
      display: block !important; width: 28px !important; height: 28px !important;
      min-width: 28px !important; min-height: 28px !important;
      margin: 0 !important; padding: 0 !important; flex: 0 0 28px !important;
      transform: none !important; stroke-width: 2 !important;
    }
    #xiv-root #xiv-lightbox .xiv-lightbox-arrow::before,
    #xiv-root #xiv-lightbox .xiv-lightbox-arrow::after { content: none !important; display: none !important; }
    #xiv-root #xiv-lightbox .xiv-lightbox-fav[data-favorited="true"] { color: #e11d48 !important; }
    #xiv-root #xiv-lightbox .xiv-lightbox-zoom[data-active="true"] { color: var(--fl-accent) !important; }
    #xiv-root #xiv-lightbox button:focus-visible { outline: 3px solid var(--fl-accent); outline-offset: 3px; }
    #xiv-root > #xiv-lightbox[data-xiv-video-transition="true"] { overflow: hidden; }
    #xiv-lightbox > .xiv-video-switch-cover {
      position: absolute; inset: 0; z-index: 2; pointer-events: none; overflow: hidden;
      background: #050505;
    }
    #xiv-root[data-theme="light"] #xiv-lightbox > .xiv-video-switch-cover { background: #f5f5f2; }
    .xiv-video-switch-cover > canvas { display: block; width: 100%; height: 100%; }
    #xiv-lightbox > .xiv-video-loading {
      position: absolute; inset: 0; z-index: 1; touch-action: none;
    }
    /* Let pointer events handle one-finger swipes, including during decode. */
    #xiv-lightbox[data-zoom="fit"]:has(> img) { touch-action: pinch-zoom; }
    #xiv-lightbox > .xiv-image-status {
      z-index: 3; border: 0; cursor: pointer;
    }
    #xiv-lightbox > .xiv-image-status:disabled { pointer-events: none; }
    #xiv-lightbox > .xiv-image-status[hidden],
    #xiv-lightbox[data-zoom="actual"] > .xiv-image-status { display: none !important; }
    #xiv-lightbox > .xiv-image-status,
    .xiv-video-loading > [role="status"] {
      position: absolute; bottom: 14%; left: 50%; transform: translateX(-50%);
      padding: 8px 16px; border-radius: 999px; background: rgba(0,0,0,.74); color: #fff;
      font: 600 14px/1.4 system-ui, sans-serif; white-space: nowrap;
    }
    /* Image zoom leaves the canvas clear. The image itself still toggles fit. */
    #xiv-root:has(> #xiv-lightbox[data-active="true"][data-zoom="actual"] > img) > #xiv-topbar,
    #xiv-root > #xiv-lightbox[data-active="true"][data-zoom="actual"]:has(> img)
      :is(.xiv-lightbox-zoom, .xiv-lightbox-slideshow, .xiv-lightbox-fav, .xiv-lightbox-close, .xiv-lightbox-arrow) {
      display: none !important;
    }
    #xiv-root > #xiv-lightbox[data-active="true"][data-zoom="actual"]:has(> img) {
      background: #050505;
      scrollbar-width: none;
    }
    #xiv-root[data-theme="light"] > #xiv-lightbox[data-active="true"][data-zoom="actual"]:has(> img) {
      background: #f5f5f2;
    }
    #xiv-root > #xiv-lightbox[data-active="true"][data-zoom="actual"]:has(> img)::-webkit-scrollbar {
      display: none;
    }
    #xiv-root[data-active] .xiv-panel {
      background: var(--fl-surface); color: var(--fl-text);
      border: 1px solid var(--fl-border); border-radius: 20px;
      box-shadow: 0 12px 40px rgba(0,0,0,.22);
      backdrop-filter: none; -webkit-backdrop-filter: none;
      overscroll-behavior: contain;
    }
    #xiv-root[data-active] .xiv-panel[data-open="true"] { animation: fl-panel-enter 180ms var(--fl-ease); }
    #xiv-root[data-active] .xiv-panel input, #xiv-root[data-active] .xiv-panel select { accent-color: var(--fl-accent); }
    #xiv-root[data-active] .xiv-tile { border-radius: 12px; box-shadow: none; }
    #xiv-root[data-active] .xiv-video-mark { backdrop-filter: none; background: rgba(20,20,22,.8); box-shadow: none; }
    #xiv-root[data-active] .xiv-tile img, #xiv-root[data-active] .xiv-tile video { transform: none; backface-visibility: visible; }
    @keyframes fl-panel-enter { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
    @media (hover: hover) and (pointer: fine) {
      #xiv-root[data-active] .xiv-btn:not(:disabled):hover { opacity: .8; }
    }
    @media (pointer: coarse), (max-width: 820px) {
      #xiv-root #xiv-lightbox :is(.xiv-lightbox-zoom, .xiv-lightbox-fav, .xiv-lightbox-close, .xiv-lightbox-slideshow, .xiv-lightbox-arrow) {
        width: 48px !important; height: 48px !important; min-width: 48px !important; min-height: 48px !important;
      }
      #xiv-root #xiv-lightbox .xiv-lightbox-arrow { margin-top: -24px !important; }
      #xiv-root[data-active] .xiv-btn { min-width: 44px; min-height: 44px; }
      #xiv-root[data-active="true"] #xiv-topbar .xiv-btn {
        min-width: 44px !important; width: 44px !important; height: 44px !important;
        flex: 0 0 44px !important;
      }
      #xiv-root[data-active="true"] #xiv-topbar .xiv-actions {
        min-width: 0 !important; flex: 0 1 auto !important;
        overflow-x: auto !important; overflow-y: hidden !important;
        justify-content: flex-start !important; touch-action: pan-x;
      }
      #xiv-root[data-active] .xiv-select { min-height: 44px; font-size: 16px; }
      #xiv-root[data-active] .xiv-panel input:not([type="range"]):not([type="checkbox"]),
      #xiv-root[data-active] .xiv-panel select { font-size: 16px; min-height: 44px; }
    }
    @media (prefers-reduced-motion: reduce) {
      #xiv-root[data-active] .xiv-btn, #xiv-root[data-active] .xiv-select { transition: none !important; }
      #xiv-root[data-active] .xiv-panel { animation: none !important; }
      #xiv-root[data-active] .xiv-btn:active { transform: none !important; }
    }
    @media (prefers-contrast: more) { #xiv-root { --fl-border: currentColor; } }
  `;
  document.documentElement.appendChild(style);
})();

// FlowLens module: src/mobile/mobile-center.js
(() => {
  if (window.__flowLensMobileCenterPatch) return;
  window.__flowLensMobileCenterPatch = true;

  let centerFrame = 0;
  let forceCenter = false;

  const css = `
    #xiv-lightbox[data-active="true"] {
      overflow-anchor: none !important;
    }
    #xiv-lightbox[data-active="true"] > img {
      transform: none !important;
      will-change: auto !important;
      backface-visibility: visible !important;
      -webkit-backface-visibility: visible !important;
    }
    #xiv-lightbox[data-zoom="actual"] {
      scroll-behavior: auto !important;
      overscroll-behavior: contain !important;
    }
    #xiv-lightbox[data-zoom="actual"] > img {
      width: var(--xiv-actual-width, auto) !important;
      height: var(--xiv-actual-height, auto) !important;
      max-width: none !important;
      max-height: none !important;
      flex: 0 0 auto !important;
    }
  `;

  function injectStyle() {
    if (document.getElementById("xiv-mobile-center-style")) return;
    const style = document.createElement("style");
    style.id = "xiv-mobile-center-style";
    style.textContent = css;
    document.documentElement.appendChild(style);
  }

  function lightbox() {
    const node = document.getElementById("xiv-lightbox");
    return node && node.dataset.active === "true" ? node : null;
  }

  function currentImage() {
    return lightbox()?.querySelector?.("img") || null;
  }

  function imageKey(img) {
    return img?.dataset?.sourceUrl || img?.src || img?.currentSrc || "";
  }

  function isActualMode() {
    const lb = lightbox();
    return !!lb && lb.dataset.zoom === "actual";
  }

  function centerNow(force = false) {
    const lb = lightbox();
    const img = currentImage();
    if (!lb || !img || lb.dataset.zoom !== "actual" || lb.dataset.pinchZoom === "true") return;
    if (lb.dataset.dragging === "true" || lb.dataset.flDragging === "true") return;
    const openToken = lb.dataset.openToken;
    const source = imageKey(img);
    const isCurrent = () => lightbox() === lb && currentImage() === img
      && lb.dataset.openToken === openToken && imageKey(img) === source && isActualMode();

    if (!img.complete || !img.naturalWidth || !img.naturalHeight) {
      img.addEventListener("load", () => {
        if (isCurrent()) scheduleCenter(true);
      }, { once: true });
    }

    const centerToken = () => [source, openToken, lb.clientWidth, lb.clientHeight, img.naturalWidth, img.naturalHeight,
      img.style.getPropertyValue("--xiv-actual-width"), img.style.getPropertyValue("--xiv-actual-height")].join("|");
    const token = centerToken();
    if (!force && lb.dataset.flActualCentered === token) return;
    lb.dataset.flActualCentered = token;

    // The core owns zoom dimensions, including its 1.5x fallback and wheel zoom.
    // Recomputing natural size / DPR here can shrink a just-enlarged image.
    const run = () => {
      if (!isCurrent() || centerToken() !== token || lb.dataset.dragging === "true" || lb.dataset.flDragging === "true") return;
      const left = Math.max(0, Math.round((lb.scrollWidth - lb.clientWidth) / 2));
      const top = Math.max(0, Math.round((lb.scrollHeight - lb.clientHeight) / 2));
      if (Math.abs(lb.scrollLeft - left) >= 1 || Math.abs(lb.scrollTop - top) >= 1) lb.scrollTo({ left, top, behavior: "auto" });
    };

    run();
  }

  function scheduleCenter(force = false) {
    forceCenter = forceCenter || force;
    if (centerFrame) return;
    centerFrame = requestAnimationFrame(() => {
      centerFrame = 0;
      const force = forceCenter;
      forceCenter = false;
      centerNow(force);
    });
  }

  injectStyle();

  window.addEventListener("resize", () => scheduleCenter(true), { passive: true });
  window.addEventListener("orientationchange", () => scheduleCenter(true), { passive: true });

  new MutationObserver((mutations) => {
    let shouldCenter = false;
    for (const mutation of mutations) {
      if (mutation.target?.id === "xiv-lightbox") shouldCenter = true;
      if (mutation.target?.tagName === "IMG" && mutation.target.closest?.("#xiv-lightbox")) shouldCenter = true;
      if ([...mutation.addedNodes].some((node) => node?.nodeType === 1 && (node.matches?.("#xiv-lightbox img") || node.querySelector?.("#xiv-lightbox img")))) shouldCenter = true;
    }
    if (!isActualMode()) {
      cancelAnimationFrame(centerFrame);
      centerFrame = 0;
      forceCenter = false;
      const lb = document.getElementById("xiv-lightbox");
      if (lb) delete lb.dataset.flActualCentered;
      return;
    }
    if (shouldCenter) centerNow();
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-zoom", "data-active", "data-open-token", "src", "class"]
  });
})();


(() => {
  window.__FLOWLENS_VERSION__ = "2.1.5";
})();
