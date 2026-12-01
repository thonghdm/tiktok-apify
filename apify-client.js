/**
 * Pure browser Apify REST API v2 client & multi-channel TikTok interaction auditor.
 * Runs 100% client-side on GitHub Pages — talks directly to https://api.apify.com.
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
      try {
        const errJson = await resp.json();
        if (errJson?.error?.message) detail = errJson.error.message;
      } catch (_) {}
      throw new Error(detail);
    }
    return resp.json();
  }

  async function verifyApifyToken(token) {
    const res = await apifyFetch("/users/me", token);
    return res.data || res;
  }

  async function abortRunBestEffort(runId, token) {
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
      const batch = await apifyFetch(
        `/datasets/${encodeURIComponent(datasetId)}/items?clean=true&offset=${offset}&limit=${limit}`,
        token,
        { signal }
      );
      if (!Array.isArray(batch) || batch.length === 0) break;
      all.push(...batch);
      if (batch.length < limit) break;
      offset += batch.length;
    }
    return all;
  }

  async function scrapeSingleChannel({
    token,
    actorId,
    channel,
    startDate,
    endDate,
    maxPosts = 50,
    timeoutSecs = 180,
    signal,
  }) {
    const checkedAt = nowLocalTimestamp();
    const actorSlug = String(actorId || "clockworks/tiktok-scraper").trim().replace("/", "~");
    const runInput = {
      profiles: [channel],
      resultsPerPage: maxPosts,
      profileSorting: "latest",
      profileScrapeSections: ["videos"],
      excludePinnedPosts: false,
      oldestPostDateUnified: startDate,
    };

    let runId = null;
    let rawItems = [];

    try {
      const startRes = await apifyFetch(
        `/acts/${encodeURIComponent(actorSlug)}/runs?timeout=${timeoutSecs}`,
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
      const deadline = Date.now() + timeoutSecs * 1000 + 15000;

      while (run.status === "READY" || run.status === "RUNNING") {
        if (signal && signal.aborted) {
          await abortRunBestEffort(runId, token);
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        if (Date.now() > deadline) {
          await abortRunBestEffort(runId, token);
          throw new Error("Quá thời gian chờ Apify (timeout)");
        }
        const pollRes = await apifyFetch(
          `/actor-runs/${encodeURIComponent(runId)}?waitForFinish=10`,
          token,
          { signal }
        );
        run = pollRes.data || pollRes;
      }

      if (run.status !== "SUCCEEDED") {
        throw new Error(`Apify run kết thúc với trạng thái: ${run.status}`);
      }

      rawItems = await fetchAllDatasetItems(run.defaultDatasetId, token, signal);
    } catch (err) {
      if (err && err.name === "AbortError") {
        if (runId) await abortRunBestEffort(runId, token);
        throw err;
      }
      return {
        summary: {
          channel,
          status: "Error",
          error: err?.message || String(err),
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
        },
        posts: [],
      };
    }

    const followers = extractFollowers(rawItems);
    const posts = [];
    const seen = new Set();

    for (const item of rawItems) {
      const iso = String(getField(item, "createTimeISO", "") || "");
      const pDate = iso.slice(0, 10);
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
        error: posts.length > 0 ? "" : `Không có bài đăng từ ${startDate} đến ${endDate}`,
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

  async function runChannelAudit({
    token,
    actorId,
    channels,
    startDate,
    endDate,
    maxPostsPerChannel = 50,
    concurrency = 3,
    onProgress,
    signal,
  }) {
    const startedAt = nowLocalTimestamp();
    const queue = [...channels];
    const workersCount = Math.max(1, Math.min(concurrency, 5, channels.length || 1));
    const channelSummaries = [];
    const allPosts = [];
    let completed = 0;

    async function worker() {
      while (queue.length > 0) {
        if (signal && signal.aborted) return;
        const ch = queue.shift();
        if (!ch) return;

        if (onProgress) onProgress({ type: "channel_start", channel: ch });

        try {
          const { summary, posts } = await scrapeSingleChannel({
            token,
            actorId,
            channel: ch,
            startDate,
            endDate,
            maxPosts: maxPostsPerChannel,
            signal,
          });
          completed += 1;
          channelSummaries.push(summary);
          allPosts.push(...posts);
          if (onProgress) {
            onProgress({
              type: "channel_done",
              channel: ch,
              completed,
              total: channels.length,
              summary,
              posts,
            });
          }
        } catch (err) {
          if (err && err.name === "AbortError") {
            if (onProgress) onProgress({ type: "channel_aborted", channel: ch });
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

  global.TikTokApify = {
    nowLocalTimestamp,
    parseChannelHandle,
    parseChannels,
    verifyApifyToken,
    computeTotals,
    runChannelAudit,
  };
})(window);
