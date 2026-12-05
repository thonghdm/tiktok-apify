(function (global) {
  "use strict";
  const Engine = global.GiveawayEngine || (typeof require === "function" && require("./giveaway-engine.js"));
  const Apify = global.TikTokApify || (typeof require === "function" && require("../apify-client.js"));
  const ACTORS = { tiktok: "clockworks/tiktok-comments-scraper", facebook: "apify/facebook-comments-scraper" };
  const FAST_ACTORS = { tiktok: "meka.im/tiktok-comments-scraper", facebook: "apify/facebook-comments-scraper" };
  function detectPostPlatform(value) {
    try {
      const u = new URL(value);
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
      const host = u.hostname.toLowerCase();
      if ((host === "tiktok.com" || host.endsWith(".tiktok.com")) && (/\/@[^/]+\/(video|photo)\/\d+/.test(u.pathname) || /^(vm|vt)\.tiktok\.com$/.test(host))) return "tiktok";
      if ((host === "facebook.com" || host.endsWith(".facebook.com")) && (/\/(posts|reel|reels|videos|share|permalink)\//.test(u.pathname) || /\/(story|permalink|photo)\.php$/.test(u.pathname) || (u.pathname === "/watch/" && u.searchParams.has("v")))) return "facebook";
    } catch (_) { /* Invalid URL */ }
    return null;
  }
  function cleanFacebookUrl(value) {
    try {
      const u = new URL(value);
      const host = u.hostname.toLowerCase();
      if (host !== "facebook.com" && !host.endsWith(".facebook.com")) return value;
      if (host === "m.facebook.com" || host === "mbasic.facebook.com" || host === "web.facebook.com" || host === "facebook.com") {
        u.hostname = "www.facebook.com";
      }
      const keepParams = new Set(["story_fbid", "id", "v", "fbid", "set"]);
      for (const key of [...u.searchParams.keys()]) {
        if (!keepParams.has(key)) u.searchParams.delete(key);
      }
      return u.href;
    } catch (_) {
      return value;
    }
  }
  function buildCommentsRunInput(platform, urls, options = {}) {
    const requested = Number(options.maxCommentsPerPost);
    const limit = Number.isSafeInteger(requested) && requested > 0 ? requested : null;
    const actorId = String(options.actorId || "").trim().toLowerCase();
    if (platform === "tiktok") {
      if (actorId.includes("meka.im/")) {
        const mekaLimit = Math.min(limit ?? 10_000, 10_000);
        return {
          postURLs: urls,
          commentsPerPost: mekaLimit,
          topLevelCommentsPerPost: mekaLimit,
          maxRepliesPerComment: options.includeReplies ? mekaLimit : 0,
        };
      }
      if (actorId.includes("xtdata/")) {
        const input = {
          urls,
          maxItems: limit ?? 10_000,
          shouldScrapeReplies: !!options.includeReplies,
        };
        if (options.includeReplies) input.maxRepliesPerComment = limit ?? 50;
        return input;
      }
      if (actorId.includes("apidojo/") || actorId.includes("automly/")) {
        const input = {
          videoUrls: urls,
          maxCommentsPerVideo: limit ?? 10_000,
          includeReplies: !!options.includeReplies,
        };
        if (options.includeReplies) input.maxRepliesPerComment = limit ?? 20;
        return input;
      }
      // Clockworks defaults to 100 if omitted and has no documented unlimited value.
      const tiktokLimit = limit ?? 1_000_000;
      return { postURLs: urls, commentsPerPost: tiktokLimit, maxRepliesPerComment: options.includeReplies ? tiktokLimit : 0 };
    }
    if (platform === "facebook") {
      const input = { startUrls: urls.map(url => ({ url: cleanFacebookUrl(url) })), includeNestedComments: !!options.includeReplies, viewOption: "RANKED_UNFILTERED" };
      if (limit !== null) input.resultsLimit = limit;
      return input;
    }
    throw new Error("Nền tảng không được hỗ trợ.");
  }
  function date(value) {
    if (value === undefined || value === null || value === "") return null;
    const d = new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  function buildCommentUrl(item, platform, postUrl) {
    const explicit = String(item.comment_url || item.commentUrl || item.shareUrl || "").trim();
    if (/^https?:\/\//i.test(explicit)) return explicit;
    if (!postUrl || !/^https?:\/\//i.test(postUrl)) return "";
    const rawId = String(item.cid || item.commentId || item.id || "").trim();
    if (!rawId) return postUrl;
    try {
      const u = new URL(postUrl);
      if (platform === "facebook" && !u.searchParams.has("comment_id")) {
        u.searchParams.set("comment_id", rawId);
        return u.href;
      }
      if (platform === "tiktok" && /^\d+$/.test(rawId) && !u.searchParams.has("comment_id")) {
        u.searchParams.set("comment_id", rawId);
        return u.href;
      }
    } catch (_) { /* Fallback to postUrl */ }
    return postUrl;
  }
  function normalize(item, platform, fallbackPostUrl = "") {
    const user = item.user || item.author || {};
    const username = String(item.username || item.uniqueId || item.unique_id || user.uniqueId || user.unique_id || user.username || "").replace(/^@+/, "").toLowerCase();
    const display_name = String(item.display_name || item.displayName || item.profileName || item.nickname || user.nickname || user.name || username);
    const profile_url = String(item.profile_url || item.profileUrl || item.userProfileUrl || user.profileUrl || (platform === "tiktok" && username ? `https://www.tiktok.com/@${username}` : platform === "facebook" && item.profileId ? `https://www.facebook.com/${item.profileId}` : ""));
    const rawUser = { ...item, uid: item.uid || item.user_id || user.uid || user.id, authorId: item.authorId || user.id, username, display_name, profile_url };
    const user_key = item.user_key || Engine.buildUserKey(platform, rawUser);
    const comment_text = String(item.comment_text ?? item.text ?? item.commentText ?? "");
    const post_url = String(item.post_url || item.videoWebUrl || item.facebookUrl || item.postUrl || item.inputUrl || fallbackPostUrl);
    const commented_at = date(item.commented_at ?? item.createTimeISO ?? item.createTime ?? item.create_time ?? item.createdAt ?? item.date);
    const id = String(item.cid || item.commentId || item.id || JSON.stringify([platform, post_url, user_key, comment_text, commented_at]));
    const comment_url = buildCommentUrl(item, platform, post_url);
    const userAvatarThumb = typeof user.avatar_thumb === "string" ? user.avatar_thumb : user.avatar_thumb?.url_list?.[0];
    return { id, platform, post_url, user_key, username, display_name, profile_url,
      avatar_url: String(item.avatar_url || item.avatarThumbnail || item.profilePicture || user.avatarThumb || user.avatarUrl || user.avatar || userAvatarThumb || ""),
      comment_text, comment_url, commented_at,
      likes_count: Math.max(0, Number(item.likes_count ?? item.diggCount ?? item.digg_count ?? item.likesCount ?? item.likeCount ?? item.likes) || 0),
      mentions_count: Engine.countMentions(comment_text, item.mentions_count ?? item.mentions),
      is_reply: item.is_reply === true || item.isReply === true || Number(item.threadingDepth) > 0 || (!!item.replyId && String(item.replyId) !== "0") || (!!item.reply_id && String(item.reply_id) !== "0") || (!!item.reply_to_reply_id && String(item.reply_to_reply_id) !== "0") || !!item.parentCommentId,
      raw_source: item.raw_source === "file" ? "file" : "apify" };
  }
  const normalizeTikTokComment = (item, url) => normalize(item, "tiktok", url);
  const normalizeFacebookComment = (item, url) => normalize(item, "facebook", url);
  async function fetchPostComments(options) {
    const { postUrls, tokenPool, signal, onProgress = () => {}, actorOverrides = {} } = options;
    const fetchFn = options.fetchFn || global.fetch.bind(global);
    const pause = options.sleepFn || ((ms) => new Promise((resolve, reject) => {
      const stop = () => { clearTimeout(timer); reject(new DOMException("Đã dừng", "AbortError")); };
      const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
      if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
    }));
    const comments = [], runs = new Map(), sources = [], seen = new Set();
    async function request(path, token, init = {}, retry = true) {
      for (let attempt = 0; ; attempt++) {
        try {
          signal?.throwIfAborted();
          const response = await fetchFn(`https://api.apify.com/v2${path}`, { ...init, signal, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
          const body = await response.json();
          if (!response.ok) throw Object.assign(new Error(body.error?.message || `Apify HTTP ${response.status}`), { status: response.status, code: body.error?.type });
          return body;
        } catch (error) {
          if (!retry || attempt >= 2 || !Apify.isRetryableError(error)) throw error;
          await pause(1000 * (attempt + 1));
        }
      }
    }
    const uniqueUrls = [...new Set(postUrls)];
    for (const url of uniqueUrls) {
      if (!detectPostPlatform(url)) throw new Error(`Link bài viết không hợp lệ: ${url}`);
    }
    const datasetPageSize = 5000;
    const waitSeconds = options.waitForFinish ?? 5;
    const requestedMemory = Number(options.memoryMbytes) || 0;
    const batches = options.batchByPlatform
      ? (() => {
          const byPlatform = new Map();
          for (const url of uniqueUrls) {
            const p = detectPostPlatform(url);
            if (!byPlatform.has(p)) byPlatform.set(p, []);
            byPlatform.get(p).push(url);
          }
          return [...byPlatform.entries()].map(([platform, urls]) => ({ platform, urls }));
        })()
      : uniqueUrls.map(url => ({ platform: detectPostPlatform(url), urls: [url] }));
    const concurrency = Math.max(1, Math.min(Number(options.concurrency) || 1, batches.length));

    function pickMemory(key) {
      if (!requestedMemory) return 0;
      const capMb = Number.isFinite(key.maxMemoryGb) && key.maxMemoryGb > 0
        ? Math.floor(key.maxMemoryGb * 1024)
        : requestedMemory;
      const target = Math.min(requestedMemory, capMb);
      if (target < 512) return 0;
      // Apify requires memory to be a power of 2 in MB (512, 1024, 2048, 4096...)
      return Math.pow(2, Math.floor(Math.log2(target)));
    }
    function isMemoryParamError(error) {
      const code = String(error?.code || "").toLowerCase();
      const msg = String(error?.message || "").toLowerCase();
      return (error?.status === 400 || error?.status === 402) && (code.includes("memory") || msg.includes("memory limit"));
    }
    function canonicalUrl(u) {
      return String(u || "").trim().replace(/\/+$/, "").toLowerCase();
    }

    async function processBatch(batch) {
      const { platform, urls } = batch;
      const explicitOverride = String(actorOverrides[platform] || "").trim();
      let currentActorId = explicitOverride || (options.preferFastActor && FAST_ACTORS[platform]) || ACTORS[platform];
      let fallbackActorId = !explicitOverride && currentActorId !== ACTORS[platform] ? ACTORS[platform] : "";
      const fallbackUrl = urls.length === 1 ? urls[0] : "";
      let finished = false;
      let allowMemoryParam = requestedMemory > 0;
      while (!finished) {
        const key = tokenPool.getActive();
        if (!key) throw new Error("Không còn Apify key đủ hạn mức.");
        const actorPath = encodeURIComponent(currentActorId.replace("/", "~"));
        // Lightweight HTTP-only TikTok actors boot faster on default RAM; reserve high-RAM boost for browser/heavy actors.
        const actorLower = currentActorId.toLowerCase();
        const useHighRam = allowMemoryParam && !actorLower.includes("meka.im/") && !actorLower.includes("xtdata/");
        let run;
        try {
          const startedAt = Date.now();
          const mem = useHighRam ? pickMemory(key) : 0;
          const startParams = new URLSearchParams();
          if (waitSeconds > 0) startParams.set("waitForFinish", String(waitSeconds));
          if (mem > 0) startParams.set("memory", String(mem));
          const startQs = startParams.toString() ? `?${startParams.toString()}` : "";
          onProgress({
            message: urls.length > 1
              ? `Đang khởi chạy ${currentActorId} (gộp ${urls.length} bài${mem ? ` · ${mem / 1024}GB RAM` : ""})…`
              : `Đang khởi chạy ${currentActorId}${mem ? ` (${mem / 1024}GB RAM)` : ""}: ${urls[0]}`,
            completed: sources.length,
          });
          // POST creation is deliberately not retried on transport failure: it may already have started a paid run.
          const start = await request(`/acts/${actorPath}/runs${startQs}`, key.token, { method: "POST", body: JSON.stringify(buildCommentsRunInput(platform, urls, { ...options, actorId: currentActorId })) }, false);
          run = start.data;
          runs.set(run.id, run);
          while (["READY", "RUNNING", "TIMING-OUT", "ABORTING"].includes(run.status)) {
            const pollStart = Date.now();
            const waitParam = waitSeconds > 0 ? `?waitForFinish=${waitSeconds}` : "";
            run = (await request(`/actor-runs/${encodeURIComponent(run.id)}${waitParam}`, key.token)).data;
            runs.set(run.id, run);
            if (["READY", "RUNNING", "TIMING-OUT", "ABORTING"].includes(run.status)) {
              const sec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
              const detail = run.statusMessage ? ` · ${String(run.statusMessage).trim()}` : "";
              onProgress({ message: `Apify đang quét ${platform} (${run.status} · ${sec}s)${detail}`, completed: sources.length });
              // Only pause if the server responded immediately without long-polling
              if (Date.now() - pollStart < 400) {
                await pause(options.pollIntervalMs ?? 800);
              }
            }
          }
          if (run.status !== "SUCCEEDED") throw Object.assign(new Error(run.statusMessage || `Actor ${run.status}`), { noRetry: true });
          let batchCount = 0;
          const urlCounts = new Map(urls.map(u => [u, 0]));
          const canonicalMap = new Map();
          for (const u of urls) {
            canonicalMap.set(canonicalUrl(u), u);
            if (platform === "facebook") canonicalMap.set(canonicalUrl(cleanFacebookUrl(u)), u);
          }
          for (let offset = 0; ; offset += datasetPageSize) {
            const items = await request(`/datasets/${encodeURIComponent(run.defaultDatasetId)}/items?clean=true&offset=${offset}&limit=${datasetPageSize}`, key.token);
            for (const item of items) {
              if (item.error || item.errorCode) {
                const rawErr = String(item.error || item.errorCode);
                if (platform === "facebook" && rawErr.toLowerCase().includes("not_available")) {
                  throw new Error("Facebook trả về not_available: bài viết có thể đang dùng link rút gọn (/share/...), bị giới hạn quốc gia/độ tuổi, nằm trong nhóm kín hoặc bắt đăng nhập. Hãy thử mở link ở tab Ẩn danh để lấy link gốc (/posts/... hoặc /reel/...) và kiểm tra quyền Công khai.");
                }
                throw new Error(`Không lấy được bình luận: ${rawErr}`);
              }
              const comment = normalize(item, platform, fallbackUrl);
              const identity = `${platform}:${comment.id}`;
              if (!seen.has(identity)) {
                seen.add(identity);
                comments.push(comment);
                batchCount++;
                const matched = canonicalMap.get(canonicalUrl(comment.post_url)) || (urls.length === 1 ? urls[0] : null);
                if (matched && urlCounts.has(matched)) urlCounts.set(matched, urlCounts.get(matched) + 1);
              }
            }
            if (items.length < datasetPageSize) break;
          }
          for (const u of urls) {
            sources.push({ platform, url: u, comment_count: urlCounts.get(u) || 0 });
          }
          finished = true;
          onProgress({ message: `Đã lấy ${batchCount} bình luận (${platform})`, completed: sources.length, comments: comments.slice(), sources: sources.slice(), runs: [...runs.values()] });
        } catch (error) {
          if (run && ["READY", "RUNNING"].includes(run.status)) {
            try { await fetchFn(`https://api.apify.com/v2/actor-runs/${encodeURIComponent(run.id)}/abort`, { method: "POST", headers: { Authorization: `Bearer ${key.token}` } }); } catch (_) { /* Best effort */ }
          }
          if (error?.name === "AbortError") throw error;
          // If custom memory exceeded account/actor RAM limit before run creation, fall back cleanly to Actor default RAM.
          if (!run && useHighRam && isMemoryParamError(error)) {
            allowMemoryParam = false;
            onProgress({ message: `Tự hạ về RAM mặc định của Actor ${platform}…` });
            continue;
          }
          // Never replay a created run on another account: retain its ID for recovery.
          if (!run && Apify.isTokenExhaustedError(error)) { tokenPool.markExhausted(key.token, "Hết hạn mức / key không hợp lệ"); onProgress({ message: "Đang chuyển sang key tiếp theo…" }); continue; }
          // If fast actor failed (unavailable, rental/limit restriction, or run failure), fall back automatically to default stable Actor.
          if (fallbackActorId) {
            onProgress({ message: `${currentActorId} không khả dụng (${error.message}). Tự chuyển sang ${fallbackActorId}…` });
            currentActorId = fallbackActorId;
            fallbackActorId = "";
            continue;
          }
          throw error;
        }
      }
    }

    try {
      let cursor = 0;
      const worker = async () => {
        while (cursor < batches.length) {
          const nextBatch = batches[cursor++];
          await processBatch(nextBatch);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    } catch (error) { error.partial = { comments, sources, runs: [...runs.values()] }; throw error; }
    return { comments, sources, runs: [...runs.values()] };
  }
  const api = { detectPostPlatform, buildCommentsRunInput, normalizeTikTokComment, normalizeFacebookComment, normalizeComment: normalize, fetchPostComments };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.GiveawayComments = api;
})(typeof window !== "undefined" ? window : globalThis);
