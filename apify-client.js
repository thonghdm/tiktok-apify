/**
 * Pure browser Apify REST API v2 client & multi-platform interaction auditor
 * (TikTok, Facebook Posts, Facebook Reels).
 * Runs 100% client-side on GitHub Pages — talks directly to https://api.apify.com.
 *
 * Supports:
 * - Multi-platform adapters: tiktok, facebook_posts, facebook_reels
 * - Batching multiple channels/pages into one Apify run (saves cold-start cost & RAM)
 * - Automatic retry with exponential backoff on transient network / 429 / 5xx / RAM-limit errors
 * - Resilient long-polling that tolerates brief network drops without losing active runs
 * - Best-effort abort on cancel or unrecoverable failure to avoid leaking Apify credits
 * - Local-timezone date filtering with 1-day UTC buffer
 */
(function (global) {
  "use strict";

  const APIFY_BASE = "https://api.apify.com/v2";
  const TIKTOK_HANDLE_RE = /^[A-Za-z0-9._]{1,64}$/;
  const FB_SLUG_RE = /^[A-Za-z0-9._-]{1,100}$/;
  const FB_RESERVED_PATHS = new Set([
    "watch",
    "reel",
    "reels",
    "photo",
    "photos",
    "video",
    "videos",
    "posts",
    "story.php",
    "permalink.php",
    "share",
    "sharer",
    "login",
    "groups",
    "events",
    "marketplace",
    "hashtag",
    "search",
  ]);

  const PLATFORMS = {
    tiktok: {
      id: "tiktok",
      label: "TikTok",
      shortLabel: "TikTok",
      defaultActorId: "clockworks/tiktok-scraper",
      filePrefix: "tiktok",
      displayPrefix: "@",
      supportsSaves: true,
      primaryMetric: "views",
      entityLabel: "kênh TikTok",
    },
    facebook_posts: {
      id: "facebook_posts",
      label: "Facebook Posts",
      shortLabel: "FB Posts",
      defaultActorId: "apify/facebook-posts-scraper",
      filePrefix: "facebook_posts",
      displayPrefix: "",
      supportsSaves: false,
      primaryMetric: "interactions",
      entityLabel: "Fanpage / Profile Facebook",
    },
    facebook_reels: {
      id: "facebook_reels",
      label: "Facebook Reels",
      shortLabel: "FB Reels",
      defaultActorId: "apify/facebook-reels-scraper",
      filePrefix: "facebook_reels",
      displayPrefix: "",
      supportsSaves: false,
      primaryMetric: "views",
      entityLabel: "Fanpage / Profile Facebook Reels",
    },
  };

  function getPlatformConfig(platform) {
    return PLATFORMS[platform] || PLATFORMS.tiktok;
  }

  function isFacebookPlatform(platform) {
    return platform === "facebook_posts" || platform === "facebook_reels";
  }

  function formatChannelDisplay(channel, platform) {
    const cfg = getPlatformConfig(platform);
    const ch = String(channel || "");
    if (!ch) return "";
    return cfg.displayPrefix ? `${cfg.displayPrefix}${ch}` : ch;
  }

  function nowLocalTimestamp() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function toLocalDateStr(d) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function formatDmy(isoStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoStr || "").trim());
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoStr || "");
  }

  function shiftDateDays(dateStr, deltaDays) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim());
    if (!m) return dateStr;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }

  function safeInt(val, fallback = 0) {
    if (val === null || val === undefined || val === "" || typeof val === "boolean") {
      return fallback;
    }
    if (typeof val === "number" && Number.isFinite(val)) {
      return Math.trunc(val);
    }
    const cleaned = String(val).replace(/[\s,\u00a0]+/g, "");
    const n = Number(cleaned);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  }

  function getField(item, key, fallback = null) {
    if (!item || typeof item !== "object") return fallback;
    if (Object.prototype.hasOwnProperty.call(item, key) && item[key] !== undefined) {
      return item[key];
    }
    let cur = item;
    for (const part of key.split(".")) {
      if (cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, part)) {
        cur = cur[part];
      } else {
        return fallback;
      }
    }
    return cur === undefined ? fallback : cur;
  }

  function getFirstDefined(item, keys, fallback = null) {
    for (const key of keys) {
      const val = getField(item, key, undefined);
      if (val !== undefined && val !== null && val !== "") {
        return val;
      }
    }
    return fallback;
  }

  function parseChannelHandle(raw) {
    let s = String(raw || "").trim().replace(/^["']|["']$/g, "");
    if (!s) return "";
    if (s.toLowerCase().includes("tiktok.com")) {
      const m = s.match(/tiktok\.com\/@([A-Za-z0-9._]+)/i);
      if (m) {
        s = m[1];
      } else {
        const m2 = s.match(/tiktok\.com\/([A-Za-z0-9._]+)/i);
        s = m2 ? m2[1] : "";
      }
    }
    s = s.replace(/^@+/, "").split(/[/?#]/)[0].trim();
    return s && TIKTOK_HANDLE_RE.test(s) ? s : "";
  }

  function parseFacebookTarget(raw) {
    let s = String(raw || "").trim().replace(/^["']|["']$/g, "");
    if (!s) return "";

    const lower = s.toLowerCase();
    if (lower.includes("facebook.com") || lower.includes("fb.com") || lower.includes("fb.me")) {
      const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
      try {
        const u = new URL(withProto);
        const pathParts = u.pathname.split("/").filter(Boolean);
        if (pathParts.length === 0) return "";

        const firstLower = pathParts[0].toLowerCase();
        // profile.php?id=1000...
        if (firstLower === "profile.php") {
          const id = u.searchParams.get("id");
          return id && /^\d+$/.test(id) ? `profile.php?id=${id}` : "";
        }
        // /people/Page-Name/1000123456789/
        if (firstLower === "people" && pathParts.length >= 3 && /^\d+$/.test(pathParts[2])) {
          return `profile.php?id=${pathParts[2]}`;
        }
        // /p/Page-Name-1000123456789/
        if (firstLower === "p" && pathParts[1]) {
          return `p/${pathParts[1]}`;
        }
        // /pages/category/Page-Name/123456789
        if (firstLower === "pages" && pathParts.length >= 2) {
          const numericId = [...pathParts].reverse().find((seg) => /^\d{6,}$/.test(seg));
          if (numericId) return `profile.php?id=${numericId}`;
        }
        if (FB_RESERVED_PATHS.has(firstLower)) return "";
        const slug = pathParts[0].replace(/^@+/, "").trim();
        return slug && FB_SLUG_RE.test(slug) ? slug : "";
      } catch (_) {
        return "";
      }
    }

    // Bare profile.php?id=...
    const profMatch = /^profile\.php\?id=(\d+)/i.exec(s);
    if (profMatch) {
      return `profile.php?id=${profMatch[1]}`;
    }

    // Bare p/...
    const pMatch = /^p\/([A-Za-z0-9._-]+)\/?$/i.exec(s);
    if (pMatch) {
      return `p/${pMatch[1]}`;
    }

    // Bare username / slug (e.g. huiyitea.t001)
    s = s.replace(/^@+/, "").split(/[/?#]/)[0].trim();
    if (!s || FB_RESERVED_PATHS.has(s.toLowerCase())) return "";
    return FB_SLUG_RE.test(s) ? s : "";
  }

  function facebookTargetToUrl(target, isReels = false) {
    const t = String(target || "").trim();
    if (!t) return "";
    if (/^profile\.php\?id=\d+$/i.test(t)) {
      return isReels ? `https://www.facebook.com/${t}&sk=reels_tab` : `https://www.facebook.com/${t}`;
    }
    return isReels ? `https://www.facebook.com/${t}/reels/` : `https://www.facebook.com/${t}`;
  }

  function parseTarget(raw, platform = "tiktok") {
    return isFacebookPlatform(platform) ? parseFacebookTarget(raw) : parseChannelHandle(raw);
  }

  function parseChannels(rawText, platform = "tiktok") {
    const tokens = String(rawText || "").split(/[\r\n,;]+/);
    const seen = new Set();
    const handles = [];
    for (const tok of tokens) {
      const h = parseTarget(tok, platform);
      if (h && !seen.has(h.toLowerCase())) {
        seen.add(h.toLowerCase());
        handles.push(h);
      }
    }
    return handles;
  }

  function parseDateValueToLocal(val) {
    if (val === null || val === undefined || val === "") return "";
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      const ms = val < 1e12 ? val * 1000 : val;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? "" : toLocalDateStr(d);
    }
    const str = String(val).trim();
    if (!str) return "";
    if (/^\d{9,13}$/.test(str)) {
      const num = Number(str);
      const ms = num < 1e12 ? num * 1000 : num;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? "" : toLocalDateStr(d);
    }
    const d = new Date(str);
    if (!Number.isNaN(d.getTime())) {
      return toLocalDateStr(d);
    }
    const isoPrefix = str.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(isoPrefix) ? isoPrefix : "";
  }

  function extractPostLocalDate(item, platform = "tiktok") {
    if (isFacebookPlatform(platform)) {
      const fbKeys = ["time", "timestamp", "createdTime", "date", "creation_time", "createTimeISO", "createTime"];
      for (const k of fbKeys) {
        const parsed = parseDateValueToLocal(getField(item, k, null));
        if (parsed) return parsed;
      }
      return "";
    }
    const iso = parseDateValueToLocal(getField(item, "createTimeISO", ""));
    if (iso) return iso;
    return parseDateValueToLocal(getField(item, "createTime", null));
  }

  function extractHashtags(item, captionText = "") {
    const tags = getField(item, "hashtags", null);
    const out = [];
    const seen = new Set();
    if (Array.isArray(tags)) {
      for (const t of tags) {
        const raw = typeof t === "object" && t ? t.name || t.tag : t;
        const clean = String(raw || "").replace(/^#+/, "").trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          out.push(clean);
        }
      }
    }
    if (out.length === 0 && captionText) {
      const matches = String(captionText).match(/#([\p{L}\p{N}_]+)/gu) || [];
      for (const m of matches) {
        const clean = m.slice(1);
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          out.push(clean);
        }
      }
    }
    return out;
  }

  function extractFollowers(items, platform = "tiktok") {
    const keys = isFacebookPlatform(platform)
      ? ["followersCount", "pageFollowers", "authorMeta.fans", "user.followersCount", "pageInfo.followers"]
      : ["authorMeta.fans"];
    for (const it of items) {
      const val = getFirstDefined(it, keys, null);
      if (val !== null && val !== "") {
        const n = safeInt(val, -1);
        if (n >= 0) return n;
      }
    }
    return null;
  }

  function dedupKey(post) {
    const url = (post.url || "").trim().replace(/\/+$/, "");
    if (url) return url;
    const title = String(post.title || "").replace(/\s+/g, " ").trim().slice(0, 40).toLowerCase();
    return `${post.date || ""}::${title}`;
  }

  function resolveItemChannel(item, batchChannels, channelMap, platform = "tiktok") {
    if (batchChannels.length === 1) {
      return batchChannels[0];
    }

    if (isFacebookPlatform(platform)) {
      const urlCandidates = [
        getField(item, "facebookUrl", ""),
        getField(item, "inputUrl", ""),
        getField(item, "pageUrl", ""),
        getField(item, "profileUrl", ""),
        getField(item, "user.profileUrl", ""),
        getField(item, "topLevelUrl", ""),
        getField(item, "url", ""),
      ];
      for (const raw of urlCandidates) {
        if (!raw) continue;
        const target = parseFacebookTarget(raw);
        if (target) {
          const matched = channelMap.get(target.toLowerCase());
          if (matched) return matched;
        }
      }

      // Match numeric page/user ID against profile.php?id=<id>
      const idCandidates = [
        getField(item, "pageId", ""),
        getField(item, "user.id", ""),
        getField(item, "ownerId", ""),
      ];
      for (const rawId of idCandidates) {
        const idStr = String(rawId || "").trim();
        if (idStr && /^\d+$/.test(idStr)) {
          const matched = channelMap.get(`profile.php?id=${idStr}`);
          if (matched) return matched;
        }
      }

      // Fallback match by pageName / owner / channelName
      const nameCandidates = [
        getField(item, "pageName", ""),
        getField(item, "user.name", ""),
        getField(item, "owner", ""),
        getField(item, "channelName", ""),
      ];
      for (const rawName of nameCandidates) {
        const nameLower = String(rawName || "").trim().toLowerCase();
        if (!nameLower) continue;
        if (channelMap.has(nameLower)) return channelMap.get(nameLower);
        const compact = nameLower.replace(/[\s._-]+/g, "");
        for (const [k, orig] of channelMap.entries()) {
          if (k.replace(/[\s._-]+/g, "") === compact) return orig;
        }
      }
      return "";
    }

    const candidates = [
      getField(item, "authorMeta.name", ""),
      getField(item, "webVideoUrl", ""),
      getField(item, "input", ""),
      getField(item, "profileUrl", ""),
      getField(item, "submittedVideoUrl", ""),
      getField(item, "author", ""),
    ];
    for (const raw of candidates) {
      if (!raw) continue;
      const handle = parseChannelHandle(raw);
      if (handle) {
        const matched = channelMap.get(handle.toLowerCase());
        if (matched) return matched;
      }
    }
    return "";
  }

  function makeAbortError() {
    const err = new Error("Aborted");
    err.name = "AbortError";
    return err;
  }

  function sleepWithSignal(ms, signal) {
    if (signal && signal.aborted) {
      return Promise.reject(makeAbortError());
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(makeAbortError());
      };
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  function isTokenExhaustedError(err) {
    if (!err || err.name === "AbortError") return false;
    const status = err.status || 0;
    const code = String(err.code || "").toLowerCase();
    const msg = String(err.message || "").toLowerCase();

    if (status === 401 || status === 403) return true;
    if (status === 402) {
      // Transient memory/concurrency limits are retryable on the SAME token, not quota exhaustion
      const isTransientMem =
        code.includes("memory-limit") ||
        code.includes("actor-memory") ||
        msg.includes("memory limit") ||
        msg.includes("concurrent");
      return !isTransientMem;
    }
    if (
      code.includes("usage-limit") ||
      code.includes("monthly-usage") ||
      code.includes("insufficient") ||
      msg.includes("monthly usage hard limit") ||
      msg.includes("exceeded") && msg.includes("limit") && msg.includes("usage")
    ) {
      return true;
    }
    return false;
  }

  function isRetryableError(err) {
    if (!err || err.name === "AbortError" || err.noRetry) return false;
    if (isTokenExhaustedError(err)) return false;
    const status = err.status || 0;
    const code = String(err.code || "").toLowerCase();
    const msg = String(err.message || "").toLowerCase();

    if (!status) return true;
    if (status === 429 || (status >= 500 && status < 600)) return true;
    if (
      status === 402 &&
      (code.includes("memory-limit") ||
        code.includes("actor-memory") ||
        msg.includes("memory limit") ||
        msg.includes("concurrent"))
    ) {
      return true;
    }
    return false;
  }

  function createApifyTokenPool(token, tokens) {
    const rawList = [];
    if (Array.isArray(tokens) && tokens.length > 0) {
      for (const entry of tokens) {
        if (typeof entry === "string") {
          const tk = entry.trim();
          if (tk) rawList.push({ token: tk, provider: "apify", label: "" });
        } else if (entry && typeof entry === "object") {
          const tk = String(entry.token || "").trim();
          const prov = String(entry.provider || "apify").trim().toLowerCase();
          if (tk && (prov === "apify" || !prov)) {
            rawList.push({
              id: entry.id || "",
              token: tk,
              provider: "apify",
              label: String(entry.label || "").trim(),
              exhausted: entry.exhausted === true || entry.status === "exhausted" ||
                (Number.isFinite(entry.remainingUsd) && entry.remainingUsd <= 0.005),
              invalid: entry.invalid === true || entry.status === "error",
              unverified: ["ready", "checking", "unknown"].includes(entry.status),
            });
          }
        }
      }
    }
    if (!Array.isArray(tokens) && rawList.length === 0 && token) {
      const tk = String(token).trim();
      if (tk) rawList.push({ token: tk, provider: "apify", label: "" });
    }

    const seen = new Set();
    const entries = [];
    for (const item of rawList) {
      if (seen.has(item.token)) continue;
      seen.add(item.token);
      entries.push({
        id: item.id || `apify_${entries.length + 1}`,
        index: entries.length + 1,
        token: item.token,
        provider: "apify",
        label: item.label || `Apify #${entries.length + 1}`,
        exhausted: item.exhausted === true,
        invalid: item.invalid === true,
        unverified: item.unverified === true,
        exhaustedReason: "",
      });
    }

    return {
      entries,
      getActive() {
        return entries.find((e) => !e.exhausted && !e.invalid && !e.unverified) || null;
      },
      markExhausted(tk, reason) {
        const entry = entries.find((e) => e.token === tk);
        if (entry && !entry.exhausted) {
          entry.exhausted = true;
          entry.exhaustedReason = reason || "Hết hạn mức / không hợp lệ";
        }
        return this.getActive();
      },
      remainingCount() {
        return entries.filter((e) => !e.exhausted && !e.invalid && !e.unverified).length;
      },
    };
  }

  async function apifyFetch(path, token, options = {}) {
    const headers = Object.assign(
      { Authorization: `Bearer ${token}` },
      options.headers || {}
    );
    const resp = await fetch(`${APIFY_BASE}${path}`, {
      method: options.method || "GET",
      headers,
      body: options.body,
      signal: options.signal,
    });
    if (!resp.ok) {
      let detail = `${resp.status} ${resp.statusText}`;
      let code = "";
      try {
        const errJson = await resp.json();
        if (errJson?.error?.message) detail = errJson.error.message;
        if (errJson?.error?.type) code = errJson.error.type;
      } catch (_) {}
      const err = new Error(detail);
      err.status = resp.status;
      err.code = code;
      throw err;
    }
    return resp.json();
  }

  async function verifyApifyToken(token) {
    const res = await apifyFetch("/users/me", token);
    return res.data || res;
  }

  async function fetchApifyLimits(token) {
    const res = await apifyFetch("/users/me/limits", token);
    const d = res.data || res || {};
    const limits = d.limits || {};
    const current = d.current || {};
    const cycle = d.monthlyUsageCycle || {};

    const usedRaw = current.monthlyUsageUsd;
    const maxRaw = limits.maxMonthlyUsageUsd;
    const memRaw = limits.maxActorMemoryGbytes;

    const usedUsd =
      usedRaw !== null && usedRaw !== undefined && usedRaw !== "" && Number.isFinite(Number(usedRaw))
        ? Number(usedRaw)
        : null;
    const maxUsd =
      maxRaw !== null && maxRaw !== undefined && maxRaw !== "" && Number.isFinite(Number(maxRaw))
        ? Number(maxRaw)
        : null;
    const maxMemoryGb =
      memRaw !== null && memRaw !== undefined && memRaw !== "" && Number.isFinite(Number(memRaw))
        ? Number(memRaw)
        : null;
    const resetIso = parseDateValueToLocal(cycle.endAt || "");

    return {
      usedUsd,
      maxUsd,
      remainingUsd: usedUsd !== null && maxUsd !== null ? Math.max(0, maxUsd - usedUsd) : null,
      resetDateIso: resetIso,
      resetDateDmy: resetIso ? formatDmy(resetIso) : "",
      maxMemoryGb,
    };
  }

  async function abortRunBestEffort(runId, token) {
    if (!runId) return;
    try {
      await fetch(`${APIFY_BASE}/actor-runs/${encodeURIComponent(runId)}/abort`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (_) {}
  }

  async function fetchAllDatasetItems(datasetId, token, signal) {
    const all = [];
    let offset = 0;
    const limit = 1000;
    while (true) {
      let batch = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          batch = await apifyFetch(
            `/datasets/${encodeURIComponent(datasetId)}/items?clean=true&offset=${offset}&limit=${limit}`,
            token,
            { signal }
          );
          lastErr = null;
          break;
        } catch (err) {
          if (err && err.name === "AbortError") throw err;
          lastErr = err;
          if (!isRetryableError(err) || attempt === 2) throw err;
          await sleepWithSignal(2000 * (attempt + 1), signal);
        }
      }
      if (lastErr) throw lastErr;
      if (!Array.isArray(batch) || batch.length === 0) break;
      all.push(...batch);
      if (batch.length < limit) break;
      offset += batch.length;
    }
    return all;
  }

  function makeErrorSummary(channel, errorMsg, checkedAt, platform = "tiktok") {
    return {
      platform,
      channel,
      status: "Error",
      error: errorMsg,
      followers: null,
      posts_count: 0,
      total_views: 0,
      has_views: false,
      total_likes: 0,
      total_comments: 0,
      total_shares: 0,
      total_saves: 0,
      total_share_save: 0,
      total_interactions: 0,
      avg_views: 0,
      avg_interactions: 0,
      eng_rate: null,
      top_post_views: 0,
      top_post_interactions: 0,
      top_post_title: "",
      top_post_url: "",
      hit_post_limit: false,
      max_posts_limit: 0,
      checked_at: checkedAt,
    };
  }

  function extractPostFields(item, platform) {
    if (isFacebookPlatform(platform)) {
      const rawViews = getFirstDefined(
        item,
        ["viewsCount", "videoViewCount", "videoPlayCount", "playCount", "plays", "viewCount", "media.0.videoViewCount"],
        null
      );
      const hasViews = rawViews !== null && rawViews !== undefined && rawViews !== "";
      const views = hasViews ? safeInt(rawViews, 0) : 0;
      const likes = safeInt(
        getFirstDefined(
          item,
          ["likes", "reactionsCount", "likesCount", "topReactionsCount", "reactionCount", "likeCount"],
          0
        ),
        0
      );
      const comments = safeInt(
        getFirstDefined(item, ["comments", "commentsCount", "commentCount"], 0),
        0
      );
      const shares = safeInt(
        getFirstDefined(item, ["shares", "sharesCount", "shareCount"], 0),
        0
      );
      const saves = 0;
      const rawTitle = String(
        getFirstDefined(item, ["text", "caption", "message", "postText", "description"], "") || ""
      )
        .replace(/\r?\n/g, " ")
        .trim();
      const url = String(
        getFirstDefined(item, ["url", "topLevelUrl", "reelUrl", "postUrl", "link"], "") || ""
      );
      const duration = safeInt(
        getFirstDefined(item, ["videoDuration", "duration", "length", "videoMeta.duration"], 0),
        0
      );
      const sound = String(
        getFirstDefined(item, ["musicName", "audioName", "musicMeta.musicName"], "") || ""
      );
      return { views, hasViews, likes, comments, shares, saves, rawTitle, url, duration, sound };
    }

    const views = safeInt(getField(item, "playCount", 0));
    const likes = safeInt(getField(item, "diggCount", 0));
    const comments = safeInt(getField(item, "commentCount", 0));
    const shares = safeInt(getField(item, "shareCount", 0));
    const saves = safeInt(getField(item, "collectCount", 0));
    const rawTitle = String(getField(item, "text", "") || "")
      .replace(/\r?\n/g, " ")
      .trim();
    const url = String(getField(item, "webVideoUrl", "") || "");
    const duration = safeInt(getField(item, "videoMeta.duration", 0));
    const sound = String(getField(item, "musicMeta.musicName", "") || "");
    return { views, hasViews: true, likes, comments, shares, saves, rawTitle, url, duration, sound };
  }

  function buildChannelResult(
    channel,
    rawItems,
    startDate,
    endDate,
    checkedAt,
    platform = "tiktok",
    maxPosts = 0
  ) {
    const followers = extractFollowers(rawItems, platform);
    const posts = [];
    const seen = new Set();
    const itemErrors = [];
    let validItemCount = 0;
    let oldestItemDate = "";

    for (const item of rawItems) {
      const errText = getField(item, "error", "") || getField(item, "errorDescription", "");
      const hasUrl = Boolean(
        getFirstDefined(item, ["webVideoUrl", "url", "topLevelUrl", "reelUrl", "postUrl"], "")
      );
      const pDate = extractPostLocalDate(item, platform);
      if (errText && !hasUrl && !pDate) {
        itemErrors.push(String(errText));
        continue;
      }

      if (pDate) {
        validItemCount += 1;
        if (!oldestItemDate || pDate < oldestItemDate) {
          oldestItemDate = pDate;
        }
      }

      if (!pDate || pDate < startDate || pDate > endDate) continue;

      const f = extractPostFields(item, platform);
      const candidate = { date: pDate, title: f.rawTitle, url: f.url };
      const key = dedupKey(candidate);
      if (seen.has(key)) continue;
      seen.add(key);

      const shareSave = f.shares + f.saves;
      const totalInteractions = f.likes + f.comments + f.shares + f.saves;
      const engRate =
        f.views > 0
          ? Math.round((totalInteractions / f.views) * 10000) / 100
          : isFacebookPlatform(platform)
          ? null
          : 0;

      const tags = extractHashtags(item, f.rawTitle)
        .slice(0, 10)
        .map((t) => `#${t}`)
        .join(", ");

      posts.push({
        platform,
        channel,
        date: pDate,
        checked_at: checkedAt,
        title: f.rawTitle,
        views: f.views,
        has_views: f.hasViews,
        likes: f.likes,
        comments: f.comments,
        shares: f.shares,
        saves: f.saves,
        share_save: shareSave,
        total_interactions: totalInteractions,
        eng_rate: engRate,
        duration: f.duration,
        sound: f.sound,
        hashtags: tags,
        url: f.url,
      });
    }

    if (posts.length === 0 && itemErrors.length > 0) {
      return {
        summary: makeErrorSummary(channel, itemErrors[0], checkedAt, platform),
        posts: [],
      };
    }

    const useInteractionsPrimary = platform === "facebook_posts";
    posts.sort((a, b) =>
      useInteractionsPrimary
        ? b.total_interactions - a.total_interactions || b.views - a.views || b.date.localeCompare(a.date)
        : b.views - a.views || b.total_interactions - a.total_interactions || b.date.localeCompare(a.date)
    );

    const totalViews = posts.reduce((s, p) => s + p.views, 0);
    const hasViews = posts.some((p) => p.has_views && p.views > 0) || !isFacebookPlatform(platform);
    const totalLikes = posts.reduce((s, p) => s + p.likes, 0);
    const totalComments = posts.reduce((s, p) => s + p.comments, 0);
    const totalShares = posts.reduce((s, p) => s + p.shares, 0);
    const totalSaves = posts.reduce((s, p) => s + p.saves, 0);
    const totalShareSave = totalShares + totalSaves;
    const totalInteractions = totalLikes + totalComments + totalShares + totalSaves;
    const avgViews = posts.length > 0 ? Math.round(totalViews / posts.length) : 0;
    const avgInteractions = posts.length > 0 ? Math.round(totalInteractions / posts.length) : 0;

    let engRate = 0;
    if (totalViews > 0) {
      engRate = Math.round((totalInteractions / totalViews) * 10000) / 100;
    } else if (isFacebookPlatform(platform)) {
      engRate =
        followers && followers > 0 && posts.length > 0
          ? Math.round((totalInteractions / (followers * posts.length)) * 10000) / 100
          : null;
    }

    const topPost = posts[0] || null;
    const status = posts.length > 0 ? "OK" : "No posts";
    const hitPostLimit = Boolean(
      maxPosts > 0 && validItemCount >= maxPosts && oldestItemDate && oldestItemDate >= startDate
    );

    return {
      summary: {
        platform,
        channel,
        status,
        error: posts.length > 0 ? "" : `Không có bài đăng từ ${formatDmy(startDate)} đến ${formatDmy(endDate)}`,
        followers,
        posts_count: posts.length,
        total_views: totalViews,
        has_views: hasViews,
        total_likes: totalLikes,
        total_comments: totalComments,
        total_shares: totalShares,
        total_saves: totalSaves,
        total_share_save: totalShareSave,
        total_interactions: totalInteractions,
        avg_views: avgViews,
        avg_interactions: avgInteractions,
        eng_rate: engRate,
        top_post_views: topPost ? topPost.views : 0,
        top_post_interactions: topPost ? topPost.total_interactions : 0,
        top_post_title: topPost ? topPost.title.slice(0, 80) : "",
        top_post_url: topPost ? topPost.url : "",
        hit_post_limit: hitPostLimit,
        max_posts_limit: maxPosts || 0,
        checked_at: checkedAt,
      },
      posts,
    };
  }

  function buildRunInput({ platform, batchChannels, startDate, maxPosts }) {
    const oldestDateUtcBuffer = shiftDateDays(startDate, -1);

    if (platform === "facebook_posts") {
      return {
        startUrls: batchChannels.map((ch) => ({ url: facebookTargetToUrl(ch, false) })),
        resultsLimit: maxPosts,
        onlyPostsNewerThan: oldestDateUtcBuffer,
      };
    }

    if (platform === "facebook_reels") {
      return {
        startUrls: batchChannels.map((ch) => ({ url: facebookTargetToUrl(ch, true) })),
        resultsLimit: maxPosts,
      };
    }

    return {
      profiles: batchChannels,
      resultsPerPage: maxPosts,
      profileSorting: "latest",
      profileScrapeSections: ["videos"],
      excludePinnedPosts: false,
      oldestPostDateUnified: oldestDateUtcBuffer,
    };
  }

  async function runSingleApifyBatchAttempt({
    token,
    platform,
    actorSlug,
    batchChannels,
    startDate,
    maxPosts,
    timeoutSecs,
    memoryMbytes,
    signal,
    onPollRetry,
    onRunUpdate,
  }) {
    const runInput = buildRunInput({ platform, batchChannels, startDate, maxPosts });

    const params = new URLSearchParams({ timeout: String(timeoutSecs) });
    if (memoryMbytes && memoryMbytes >= 128) {
      params.set("memory", String(memoryMbytes));
    }

    let runId = null;
    let runFinished = false;
    let lastRun = null;

    try {
      const startRes = await apifyFetch(
        `/acts/${encodeURIComponent(actorSlug)}/runs?${params.toString()}`,
        token,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(runInput),
          signal,
        }
      );

      let run = startRes.data || startRes;
      runId = run.id;
      lastRun = run;
      if (onRunUpdate) onRunUpdate(run);
      const deadline = Date.now() + timeoutSecs * 1000 + 20000;
      let pollConsecutiveErrors = 0;

      while (run.status === "READY" || run.status === "RUNNING") {
        if (signal && signal.aborted) {
          throw makeAbortError();
        }
        if (Date.now() > deadline) {
          const timeoutErr = new Error(`Quá thời gian chờ Apify (${timeoutSecs}s timeout)`);
          timeoutErr.noRetry = true;
          throw timeoutErr;
        }

        try {
          const pollRes = await apifyFetch(
            `/actor-runs/${encodeURIComponent(runId)}?waitForFinish=10`,
            token,
            { signal }
          );
          run = pollRes.data || pollRes;
          lastRun = run;
          if (onRunUpdate) onRunUpdate(run);
          pollConsecutiveErrors = 0;
        } catch (pollErr) {
          if (pollErr && pollErr.name === "AbortError") throw pollErr;
          if (!isRetryableError(pollErr) || pollConsecutiveErrors >= 5) {
            throw pollErr;
          }
          pollConsecutiveErrors += 1;
          const waitMs = Math.min(10000, pollConsecutiveErrors * 2000);
          if (onPollRetry) {
            onPollRetry(pollConsecutiveErrors, waitMs, pollErr.message || String(pollErr));
          }
          await sleepWithSignal(waitMs, signal);
        }
      }

      runFinished = true;

      if (run.status !== "SUCCEEDED") {
        const err = new Error(`Apify run kết thúc với trạng thái: ${run.status}`);
        // Never auto-retry TIMED-OUT / FAILED / ABORTED runs (avoids 3x quota burn)
        err.noRetry = true;
        throw err;
      }

      return await fetchAllDatasetItems(run.defaultDatasetId, token, signal);
    } catch (err) {
      if (runId && !runFinished) {
        await abortRunBestEffort(runId, token);
        if (onRunUpdate && lastRun) onRunUpdate({ ...lastRun, status: "UNKNOWN" });
      }
      throw err;
    }
  }

  async function scrapeChannelBatch({
    token,
    tokenPool,
    platform = "tiktok",
    actorId,
    channels: batchChannels,
    startDate,
    endDate,
    maxPosts = 50,
    timeoutSecs,
    memoryMbytes = 0,
    maxRetries = 2,
    signal,
    onRetry,
    onTokenSwitch,
    onRunUpdate,
    onUnmatched,
  }) {
    const cfg = getPlatformConfig(platform);
    const actorSlug = String(actorId || cfg.defaultActorId).trim().replace("/", "~");
    // Facebook scraping is slightly slower than TikTok, give generous timeout per page
    const perChannelSecs = isFacebookPlatform(platform) ? 60 : 45;
    const effectiveTimeout = timeoutSecs || Math.min(600, 150 + batchChannels.length * perChannelSecs);
    const totalAttempts = Math.max(1, 1 + Math.max(0, maxRetries));
    const pool = tokenPool || createApifyTokenPool(token, null);
    const maxTokenSwitches = Math.max(1, pool.entries.length);

    let rawItems = null;
    let lastError = null;
    let usedEntry = null;

    for (let tokenTurn = 0; tokenTurn < maxTokenSwitches; tokenTurn++) {
      const activeEntry = pool.getActive();
      if (!activeEntry) {
        if (!lastError) {
          lastError = new Error("Tất cả Apify token trong danh sách đã hết hạn mức hoặc không hợp lệ.");
        }
        break;
      }

      usedEntry = activeEntry;
      let switchedToken = false;

      for (let attempt = 1; attempt <= totalAttempts; attempt++) {
        if (signal && signal.aborted) {
          throw makeAbortError();
        }
        try {
          rawItems = await runSingleApifyBatchAttempt({
            token: activeEntry.token,
            platform,
            actorSlug,
            batchChannels,
            startDate,
            maxPosts,
            timeoutSecs: effectiveTimeout,
            memoryMbytes,
            signal,
            onRunUpdate: (run) => {
              if (onRunUpdate) onRunUpdate(run, activeEntry);
            },
            onPollRetry: (pollTry, waitMs, reason) => {
              if (onRetry) {
                onRetry({
                  kind: "poll",
                  channels: batchChannels,
                  attempt: pollTry,
                  maxAttempts: 5,
                  delayMs: waitMs,
                  reason,
                });
              }
            },
          });
          lastError = null;
          break;
        } catch (err) {
          if (err && err.name === "AbortError") {
            throw err;
          }
          lastError = err;

          if (isTokenExhaustedError(err)) {
            const reason = err?.message || String(err);
            const nextEntry = pool.markExhausted(activeEntry.token, reason);
            if (onTokenSwitch) {
              onTokenSwitch({
                fromEntry: activeEntry,
                toEntry: nextEntry,
                reason,
                channels: batchChannels,
              });
            }
            if (nextEntry) {
              switchedToken = true;
            }
            break;
          }

          if (attempt < totalAttempts && isRetryableError(err)) {
            const isMem =
              err.status === 402 ||
              String(err.code || "").toLowerCase().includes("memory");
            const baseDelay = isMem ? 8000 : 4000;
            const delayMs = baseDelay * attempt + Math.floor(Math.random() * 1500);
            if (onRetry) {
              onRetry({
                kind: "run",
                channels: batchChannels,
                attempt: attempt + 1,
                maxAttempts: totalAttempts,
                delayMs,
                reason: err?.message || String(err),
              });
            }
            await sleepWithSignal(delayMs, signal);
            continue;
          }
          break;
        }
      }

      if (!lastError || !switchedToken) {
        break;
      }
    }

    const checkedAt = nowLocalTimestamp();

    if (lastError) {
      const msg = lastError?.message || String(lastError);
      return batchChannels.map((ch) => ({
        summary: makeErrorSummary(ch, msg, checkedAt, platform),
        posts: [],
      }));
    }

    const channelMap = new Map();
    const grouped = new Map();
    for (const ch of batchChannels) {
      channelMap.set(ch.toLowerCase(), ch);
      grouped.set(ch, []);
    }

    let unmatchedCount = 0;
    for (const item of rawItems || []) {
      const ch = resolveItemChannel(item, batchChannels, channelMap, platform);
      if (ch && grouped.has(ch)) {
        grouped.get(ch).push(item);
      } else {
        unmatchedCount += 1;
      }
    }

    if (unmatchedCount > 0 && onUnmatched) {
      onUnmatched({
        count: unmatchedCount,
        channels: batchChannels,
        platform,
      });
    }

    return batchChannels.map((ch) => {
      const res = buildChannelResult(
        ch,
        grouped.get(ch) || [],
        startDate,
        endDate,
        checkedAt,
        platform,
        maxPosts
      );
      if (usedEntry) {
        res.summary.source_key = usedEntry.label;
      }
      return res;
    });
  }

  function computeTotals(channelSummaries, posts, platform = "tiktok") {
    const totalViews = posts.reduce((s, p) => s + (p.views || 0), 0);
    const totalLikes = posts.reduce((s, p) => s + (p.likes || 0), 0);
    const totalComments = posts.reduce((s, p) => s + (p.comments || 0), 0);
    const totalShares = posts.reduce((s, p) => s + (p.shares || 0), 0);
    const totalSaves = posts.reduce((s, p) => s + (p.saves || 0), 0);
    const totalShareSave = totalShares + totalSaves;
    const totalInteractions = totalLikes + totalComments + totalShares + totalSaves;
    const hasViews = totalViews > 0 || !isFacebookPlatform(platform);

    const engRate =
      totalViews > 0
        ? Math.round((totalInteractions / totalViews) * 10000) / 100
        : isFacebookPlatform(platform)
        ? null
        : 0;

    return {
      total_channels: channelSummaries.length,
      succeeded_channels: channelSummaries.filter((c) => c.status === "OK").length,
      empty_channels: channelSummaries.filter((c) => c.status === "No posts").length,
      failed_channels: channelSummaries.filter((c) => c.status === "Error").length,
      total_posts: posts.length,
      total_views: totalViews,
      has_views: hasViews,
      total_likes: totalLikes,
      total_comments: totalComments,
      total_shares: totalShares,
      total_saves: totalSaves,
      total_share_save: totalShareSave,
      total_interactions: totalInteractions,
      avg_views_per_post: posts.length > 0 ? Math.round(totalViews / posts.length) : 0,
      avg_interactions_per_post: posts.length > 0 ? Math.round(totalInteractions / posts.length) : 0,
      eng_rate: engRate,
    };
  }

  function chunkArray(arr, size) {
    const out = [];
    for (let i = 0; i < arr.length; i += size) {
      out.push(arr.slice(i, i + size));
    }
    return out;
  }

  async function runChannelAudit({
    token,
    tokens,
    platform = "tiktok",
    actorId,
    channels,
    startDate,
    endDate,
    maxPostsPerChannel = 50,
    concurrency = 2,
    batchSize = 5,
    memoryMbytes = 0,
    maxRetries = 2,
    onProgress,
    signal,
  }) {
    const startedAt = nowLocalTimestamp();
    const tokenPool = createApifyTokenPool(token, tokens);
    const safeBatchSize = Math.max(1, Math.min(10, parseInt(batchSize, 10) || 1));
    const batches = chunkArray(channels, safeBatchSize);
    const queue = [...batches];
    const workersCount = Math.max(1, Math.min(concurrency, 5, batches.length || 1));
    const channelSummaries = [];
    const allPosts = [];
    const actorRuns = new Map();
    let completed = 0;

    async function worker() {
      while (queue.length > 0) {
        if (signal && signal.aborted) return;
        const batchChannels = queue.shift();
        if (!batchChannels || batchChannels.length === 0) return;

        if (onProgress) {
          onProgress({ type: "batch_start", channels: batchChannels, platform });
          for (const ch of batchChannels) {
            onProgress({ type: "channel_start", channel: ch, platform });
          }
        }

        try {
          const results = await scrapeChannelBatch({
            token,
            tokenPool,
            platform,
            actorId,
            channels: batchChannels,
            startDate,
            endDate,
            maxPosts: maxPostsPerChannel,
            memoryMbytes,
            maxRetries,
            signal,
            onRunUpdate: (run, entry) => {
              if (!run.id) return;
              const info = {
                id: run.id,
                source_key: entry.label,
                status: run.status,
                cost_usd: Number.isFinite(run.usageTotalUsd) ? run.usageTotalUsd : null,
              };
              actorRuns.set(run.id, info);
              if (onProgress) onProgress({ type: "run_usage", run: info, platform });
            },
            onRetry: (info) => {
              if (onProgress) {
                onProgress(Object.assign({ type: "retry", platform }, info));
              }
            },
            onTokenSwitch: (info) => {
              if (onProgress) {
                onProgress(Object.assign({ type: "token_switch", platform }, info));
              }
            },
            onUnmatched: (info) => {
              if (onProgress) {
                onProgress(Object.assign({ type: "unmatched_items" }, info));
              }
            },
          });

          for (let i = 0; i < results.length; i++) {
            const { summary, posts } = results[i];
            completed += 1;
            channelSummaries.push(summary);
            allPosts.push(...posts);
            if (onProgress) {
              onProgress({
                type: "channel_done",
                platform,
                channel: summary.channel,
                completed,
                total: channels.length,
                summary,
                posts,
                isBatchLast: i === results.length - 1,
              });
            }
          }
        } catch (err) {
          if (err && err.name === "AbortError") {
            if (onProgress) {
              for (const ch of batchChannels) {
                onProgress({ type: "channel_aborted", channel: ch, platform });
              }
            }
            return;
          }
          throw err;
        }
      }
    }

    await Promise.all(Array.from({ length: workersCount }, () => worker()));

    const useInteractionsPrimary = platform === "facebook_posts";
    channelSummaries.sort((a, b) =>
      useInteractionsPrimary
        ? (b.total_interactions || 0) - (a.total_interactions || 0) || b.posts_count - a.posts_count
        : b.total_views - a.total_views || b.posts_count - a.posts_count
    );
    allPosts.sort((a, b) =>
      useInteractionsPrimary
        ? (b.total_interactions || 0) - (a.total_interactions || 0) || b.date.localeCompare(a.date)
        : b.views - a.views || b.date.localeCompare(a.date)
    );

    return {
      platform,
      start_date: startDate,
      end_date: endDate,
      started_at: startedAt,
      checked_at: nowLocalTimestamp(),
      total_channels: channels.length,
      completed_channels: completed,
      channel_summaries: channelSummaries,
      posts: allPosts,
      actor_runs: Array.from(actorRuns.values()),
      totals: computeTotals(channelSummaries, allPosts, platform),
    };
  }

  const api = {
    PLATFORMS,
    getPlatformConfig,
    isFacebookPlatform,
    formatChannelDisplay,
    nowLocalTimestamp,
    toLocalDateStr,
    formatDmy,
    shiftDateDays,
    extractPostLocalDate,
    parseChannelHandle,
    parseFacebookTarget,
    facebookTargetToUrl,
    parseTarget,
    parseChannels,
    buildRunInput,
    resolveItemChannel,
    isTokenExhaustedError,
    isRetryableError,
    createApifyTokenPool,
    buildChannelResult,
    verifyApifyToken,
    fetchApifyLimits,
    computeTotals,
    runChannelAudit,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.TikTokApify = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
