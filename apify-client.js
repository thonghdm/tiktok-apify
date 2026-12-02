/**
 * Pure browser Apify REST API v2 client & multi-channel TikTok interaction auditor.
 * Runs 100% client-side on GitHub Pages — talks directly to https://api.apify.com.
 *
 * Supports:
 * - Batching multiple channels into one Apify run (saves cold-start cost & RAM)
 * - Automatic retry with exponential backoff on transient network / 429 / 5xx / RAM-limit errors
 * - Resilient long-polling that tolerates brief network drops without losing active runs
 * - Best-effort abort on cancel or unrecoverable failure to avoid leaking Apify credits
 * - Local-timezone date filtering with 1-day UTC buffer for Apify's oldestPostDateUnified
 */
(function (global) {
  "use strict";

  const APIFY_BASE = "https://api.apify.com/v2";
  const HANDLE_RE = /^[A-Za-z0-9._]{1,64}$/;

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
    return s && HANDLE_RE.test(s) ? s : "";
  }

  function parseChannels(rawText) {
    const tokens = String(rawText || "").split(/[\r\n,;]+/);
    const seen = new Set();
    const handles = [];
    for (const tok of tokens) {
      const h = parseChannelHandle(tok);
      if (h && !seen.has(h.toLowerCase())) {
        seen.add(h.toLowerCase());
        handles.push(h);
      }
    }
    return handles;
  }

  function extractPostLocalDate(item) {
    const iso = getField(item, "createTimeISO", "");
    if (iso) {
      const d = new Date(String(iso));
      if (!Number.isNaN(d.getTime())) {
        return toLocalDateStr(d);
      }
      const s = String(iso).slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    }
    const ts = getField(item, "createTime", null);
    if (ts !== null && ts !== undefined && ts !== "") {
      const num = Number(ts);
      if (Number.isFinite(num) && num > 0) {
        const ms = num < 1e12 ? num * 1000 : num;
        const d = new Date(ms);
        if (!Number.isNaN(d.getTime())) {
          return toLocalDateStr(d);
        }
      }
    }
    return "";
  }

  function extractHashtags(item) {
    const tags = getField(item, "hashtags", []) || [];
    const out = [];
    for (const t of tags) {
      const name = typeof t === "object" && t ? t.name : t;
      if (name) out.push(String(name));
    }
    return out;
  }

  function extractFollowers(items) {
    for (const it of items) {
      const fans = getField(it, "authorMeta.fans", null);
      if (fans !== null && fans !== "") {
        const n = safeInt(fans, -1);
        if (n >= 0) return n;
      }
    }
    return null;
  }

  function dedupKey(post) {
    const url = (post.url || "").trim();
    if (url) return url;
    const title = String(post.title || "").replace(/\s+/g, " ").trim().slice(0, 40).toLowerCase();
    return `${post.date || ""}::${title}`;
  }

  function resolveItemChannel(item, batchChannels, channelMap) {
    if (batchChannels.length === 1) {
      return batchChannels[0];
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

  function isRetryableError(err) {
    if (!err || err.name === "AbortError") return false;
    const status = err.status || 0;
    const code = String(err.code || "").toLowerCase();
    const msg = String(err.message || "").toLowerCase();

    // Network failure (no HTTP status)
    if (!status) return true;
    // Rate limit or transient server error
    if (status === 429 || (status >= 500 && status < 600)) return true;
    // Concurrent memory limit on Apify (HTTP 402 with memory/concurrent limit code)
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

  function makeErrorSummary(channel, errorMsg, checkedAt) {
    return {
      channel,
      status: "Error",
      error: errorMsg,
      followers: null,
      posts_count: 0,
      total_views: 0,
      total_likes: 0,
      total_comments: 0,
      total_shares: 0,
      total_saves: 0,
      total_share_save: 0,
      avg_views: 0,
      eng_rate: 0,
      top_post_views: 0,
      top_post_title: "",
      top_post_url: "",
      checked_at: checkedAt,
    };
  }

  function buildChannelResult(channel, rawItems, startDate, endDate, checkedAt) {
    const followers = extractFollowers(rawItems);
    const posts = [];
    const seen = new Set();
    const itemErrors = [];

    for (const item of rawItems) {
      const errText = getField(item, "error", "") || getField(item, "errorDescription", "");
      if (errText && !getField(item, "webVideoUrl", "") && !getField(item, "createTimeISO", "")) {
        itemErrors.push(String(errText));
        continue;
      }

      const pDate = extractPostLocalDate(item);
      if (!pDate || pDate < startDate || pDate > endDate) continue;

      const rawTitle = String(getField(item, "text", "") || "")
        .replace(/\r?\n/g, " ")
        .trim();
      const url = String(getField(item, "webVideoUrl", "") || "");
      const candidate = { date: pDate, title: rawTitle, url };
      const key = dedupKey(candidate);
      if (seen.has(key)) continue;
      seen.add(key);

      const views = safeInt(getField(item, "playCount", 0));
      const likes = safeInt(getField(item, "diggCount", 0));
      const comments = safeInt(getField(item, "commentCount", 0));
      const shares = safeInt(getField(item, "shareCount", 0));
      const saves = safeInt(getField(item, "collectCount", 0));
      const shareSave = shares + saves;
      const engRate =
        views > 0 ? Math.round(((likes + comments + shares + saves) / views) * 10000) / 100 : 0;

      const tags = extractHashtags(item).slice(0, 10).map((t) => `#${t}`).join(", ");

      posts.push({
        channel,
        date: pDate,
        checked_at: checkedAt,
        title: rawTitle,
        views,
        likes,
        comments,
        shares,
        saves,
        share_save: shareSave,
        eng_rate: engRate,
        duration: safeInt(getField(item, "videoMeta.duration", 0)),
        sound: String(getField(item, "musicMeta.musicName", "") || ""),
        hashtags: tags,
        url,
      });
    }

    if (posts.length === 0 && itemErrors.length > 0) {
      return {
        summary: makeErrorSummary(channel, itemErrors[0], checkedAt),
        posts: [],
      };
    }

    posts.sort((a, b) => b.views - a.views || b.date.localeCompare(a.date));

    const totalViews = posts.reduce((s, p) => s + p.views, 0);
    const totalLikes = posts.reduce((s, p) => s + p.likes, 0);
    const totalComments = posts.reduce((s, p) => s + p.comments, 0);
    const totalShares = posts.reduce((s, p) => s + p.shares, 0);
    const totalSaves = posts.reduce((s, p) => s + p.saves, 0);
    const totalShareSave = totalShares + totalSaves;
    const avgViews = posts.length > 0 ? Math.round(totalViews / posts.length) : 0;
    const engRate =
      totalViews > 0
        ? Math.round(((totalLikes + totalComments + totalShares + totalSaves) / totalViews) * 10000) / 100
        : 0;

    const topPost = posts[0] || null;
    const status = posts.length > 0 ? "OK" : "No posts";

    return {
      summary: {
        channel,
        status,
        error: posts.length > 0 ? "" : `Không có bài đăng từ ${formatDmy(startDate)} đến ${formatDmy(endDate)}`,
        followers,
        posts_count: posts.length,
        total_views: totalViews,
        total_likes: totalLikes,
        total_comments: totalComments,
        total_shares: totalShares,
        total_saves: totalSaves,
        total_share_save: totalShareSave,
        avg_views: avgViews,
        eng_rate: engRate,
        top_post_views: topPost ? topPost.views : 0,
        top_post_title: topPost ? topPost.title.slice(0, 80) : "",
        top_post_url: topPost ? topPost.url : "",
        checked_at: checkedAt,
      },
      posts,
    };
  }

  async function runSingleApifyBatchAttempt({
    token,
    actorSlug,
    batchChannels,
    startDate,
    maxPosts,
    timeoutSecs,
    memoryMbytes,
    signal,
    onPollRetry,
  }) {
    // Subtract 1 day for UTC cutoff so early-morning local-timezone posts on startDate are not skipped
    const oldestDateUtcBuffer = shiftDateDays(startDate, -1);
    const runInput = {
      profiles: batchChannels,
      resultsPerPage: maxPosts,
      profileSorting: "latest",
      profileScrapeSections: ["videos"],
      excludePinnedPosts: false,
      oldestPostDateUnified: oldestDateUtcBuffer,
    };

    const params = new URLSearchParams({ timeout: String(timeoutSecs) });
    if (memoryMbytes && memoryMbytes >= 128) {
      params.set("memory", String(memoryMbytes));
    }

    let runId = null;
    let runFinished = false;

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
      const deadline = Date.now() + timeoutSecs * 1000 + 20000;
      let pollConsecutiveErrors = 0;

      while (run.status === "READY" || run.status === "RUNNING") {
        if (signal && signal.aborted) {
          throw makeAbortError();
        }
        if (Date.now() > deadline) {
          throw new Error(`Quá thời gian chờ Apify (${timeoutSecs}s timeout)`);
        }

        try {
          const pollRes = await apifyFetch(
            `/actor-runs/${encodeURIComponent(runId)}?waitForFinish=10`,
            token,
            { signal }
          );
          run = pollRes.data || pollRes;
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
        // Retryable if Apify aborted/failed transiently due to platform issue, not user abort
        if (run.status === "TIMED-OUT" || run.status === "FAILED") {
          err.status = 500;
        }
        throw err;
      }

      return await fetchAllDatasetItems(run.defaultDatasetId, token, signal);
    } catch (err) {
      if (runId && !runFinished) {
        await abortRunBestEffort(runId, token);
      }
      throw err;
    }
  }

  async function scrapeChannelBatch({
    token,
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
  }) {
    const actorSlug = String(actorId || "clockworks/tiktok-scraper").trim().replace("/", "~");
    const effectiveTimeout = timeoutSecs || Math.min(600, 150 + batchChannels.length * 45);
    const totalAttempts = Math.max(1, 1 + Math.max(0, maxRetries));

    let rawItems = null;
    let lastError = null;

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      if (signal && signal.aborted) {
        throw makeAbortError();
      }
      try {
        rawItems = await runSingleApifyBatchAttempt({
          token,
          actorSlug,
          batchChannels,
          startDate,
          maxPosts,
          timeoutSecs: effectiveTimeout,
          memoryMbytes,
          signal,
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

    const checkedAt = nowLocalTimestamp();

    if (lastError) {
      const msg = lastError?.message || String(lastError);
      return batchChannels.map((ch) => ({
        summary: makeErrorSummary(ch, msg, checkedAt),
        posts: [],
      }));
    }

    // Group raw items by requested channel handle
    const channelMap = new Map();
    const grouped = new Map();
    for (const ch of batchChannels) {
      channelMap.set(ch.toLowerCase(), ch);
      grouped.set(ch, []);
    }

    for (const item of rawItems || []) {
      const ch = resolveItemChannel(item, batchChannels, channelMap);
      if (ch && grouped.has(ch)) {
        grouped.get(ch).push(item);
      }
    }

    return batchChannels.map((ch) =>
      buildChannelResult(ch, grouped.get(ch) || [], startDate, endDate, checkedAt)
    );
  }

  function computeTotals(channelSummaries, posts) {
    const totalViews = posts.reduce((s, p) => s + p.views, 0);
    const totalLikes = posts.reduce((s, p) => s + p.likes, 0);
    const totalComments = posts.reduce((s, p) => s + p.comments, 0);
    const totalShares = posts.reduce((s, p) => s + p.shares, 0);
    const totalSaves = posts.reduce((s, p) => s + p.saves, 0);
    const totalShareSave = totalShares + totalSaves;

    return {
      total_channels: channelSummaries.length,
      succeeded_channels: channelSummaries.filter((c) => c.status === "OK").length,
      empty_channels: channelSummaries.filter((c) => c.status === "No posts").length,
      failed_channels: channelSummaries.filter((c) => c.status === "Error").length,
      total_posts: posts.length,
      total_views: totalViews,
      total_likes: totalLikes,
      total_comments: totalComments,
      total_shares: totalShares,
      total_saves: totalSaves,
      total_share_save: totalShareSave,
      avg_views_per_post: posts.length > 0 ? Math.round(totalViews / posts.length) : 0,
      eng_rate:
        totalViews > 0
          ? Math.round(((totalLikes + totalComments + totalShares + totalSaves) / totalViews) * 10000) / 100
          : 0,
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
    const safeBatchSize = Math.max(1, Math.min(10, parseInt(batchSize, 10) || 1));
    const batches = chunkArray(channels, safeBatchSize);
    const queue = [...batches];
    const workersCount = Math.max(1, Math.min(concurrency, 5, batches.length || 1));
    const channelSummaries = [];
    const allPosts = [];
    let completed = 0;

    async function worker() {
      while (queue.length > 0) {
        if (signal && signal.aborted) return;
        const batchChannels = queue.shift();
        if (!batchChannels || batchChannels.length === 0) return;

        if (onProgress) {
          onProgress({ type: "batch_start", channels: batchChannels });
          for (const ch of batchChannels) {
            onProgress({ type: "channel_start", channel: ch });
          }
        }

        try {
          const results = await scrapeChannelBatch({
            token,
            actorId,
            channels: batchChannels,
            startDate,
            endDate,
            maxPosts: maxPostsPerChannel,
            memoryMbytes,
            maxRetries,
            signal,
            onRetry: (info) => {
              if (onProgress) {
                onProgress(Object.assign({ type: "retry" }, info));
              }
            },
          });

          for (const { summary, posts } of results) {
            completed += 1;
            channelSummaries.push(summary);
            allPosts.push(...posts);
            if (onProgress) {
              onProgress({
                type: "channel_done",
                channel: summary.channel,
                completed,
                total: channels.length,
                summary,
                posts,
              });
            }
          }
        } catch (err) {
          if (err && err.name === "AbortError") {
            if (onProgress) {
              for (const ch of batchChannels) {
                onProgress({ type: "channel_aborted", channel: ch });
              }
            }
            return;
          }
          throw err;
        }
      }
    }

    await Promise.all(Array.from({ length: workersCount }, () => worker()));

    channelSummaries.sort((a, b) => b.total_views - a.total_views || b.posts_count - a.posts_count);
    allPosts.sort((a, b) => b.views - a.views || b.date.localeCompare(a.date));

    return {
      start_date: startDate,
      end_date: endDate,
      started_at: startedAt,
      checked_at: nowLocalTimestamp(),
      total_channels: channels.length,
      completed_channels: completed,
      channel_summaries: channelSummaries,
      posts: allPosts,
      totals: computeTotals(channelSummaries, allPosts),
    };
  }

  const api = {
    nowLocalTimestamp,
    toLocalDateStr,
    shiftDateDays,
    extractPostLocalDate,
    parseChannelHandle,
    parseChannels,
    resolveItemChannel,
    isRetryableError,
    buildChannelResult,
    verifyApifyToken,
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
