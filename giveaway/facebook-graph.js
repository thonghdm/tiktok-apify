/**
 * Direct Meta Graph API client for fetching comments from managed Facebook Fanpages.
 * Runs 100% client-side using the user's own System User Token or Page Access Token
 * via Authorization: Bearer header (keeps token out of URLs and browser history).
 */
(function (global) {
  "use strict";

  const Engine = global.GiveawayEngine || (typeof require === "function" && require("./giveaway-engine.js"));
  const GRAPH_BASE = "https://graph.facebook.com/v21.0";

  function parseIsoDate(value) {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  function sanitizeGraphError(body, status) {
    const err = body && body.error ? body.error : null;
    const code = err?.code;
    const message = String(err?.message || `Facebook Graph HTTP ${status}`);
    if (code === 190 || status === 401) {
      return new Error("Facebook Token không hợp lệ hoặc đã hết hạn. Hãy tạo lại System User Token / Page Access Token.");
    }
    if (code === 10 || code === 200 || status === 403) {
      return new Error(`Facebook từ chối quyền truy cập (${message}). Hãy kiểm tra quyền pages_read_engagement và pages_read_user_content.`);
    }
    return new Error(`Facebook Graph API lỗi: ${message}`);
  }

  async function graphGet(path, token, options = {}) {
    const cleanToken = String(token || "").trim();
    if (!cleanToken) throw new Error("Chưa nhập Facebook Access Token.");
    const fetchFn = options.fetchFn || global.fetch.bind(global);
    const signal = options.signal;
    signal?.throwIfAborted();
    const url = path.startsWith("https://") ? path : `${GRAPH_BASE}${path.startsWith("/") ? path : `/${path}`}`;
    const response = await fetchFn(url, {
      method: "GET",
      signal,
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        Accept: "application/json",
      },
    });
    let body = {};
    try {
      body = await response.json();
    } catch (_) {
      body = {};
    }
    if (!response.ok || body.error) {
      throw sanitizeGraphError(body, response.status);
    }
    return body;
  }

  async function fetchManagedPages(token, options = {}) {
    const cleanToken = String(token || "").trim();
    if (!cleanToken) throw new Error("Hãy nhập Facebook System User Token hoặc Page Access Token.");
    try {
      const accounts = await graphGet("/me/accounts?fields=id,name,access_token,username,link&limit=100", cleanToken, options);
      if (Array.isArray(accounts.data) && accounts.data.length > 0) {
        return accounts.data
          .filter(p => p && p.id)
          .map(p => ({
            id: String(p.id),
            name: String(p.name || p.id),
            username: String(p.username || ""),
            link: String(p.link || `https://www.facebook.com/${p.id}`),
            access_token: String(p.access_token || cleanToken),
          }));
      }
    } catch (error) {
      // If token is already a Page Access Token, /me/accounts fails with #100 ("Tried accessing nonexisting field (accounts) on node type (Page)")
      if (error.name === "AbortError") throw error;
    }

    // Fallback: check if the token itself is directly a Page Access Token
    const me = await graphGet("/me?fields=id,name,username,link,category", cleanToken, options);
    if (me && me.id && me.category) {
      return [{
        id: String(me.id),
        name: String(me.name || me.id),
        username: String(me.username || ""),
        link: String(me.link || `https://www.facebook.com/${me.id}`),
        access_token: cleanToken,
      }];
    }
    throw new Error("Token này chưa được gán quyền quản trị Fanpage nào. Hãy gán Fanpage cho System User (hoặc chọn Trang khi tạo Page Access Token).");
  }

  function formatPostLabel(post) {
    const dateStr = post.created_time
      ? new Date(post.created_time).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" })
      : "";
    const rawText = String(post.message || post.story || "(Bài viết không có nội dung chữ)").replace(/\s+/g, " ").trim();
    const snippet = rawText.length > 72 ? `${rawText.slice(0, 72)}…` : rawText;
    return dateStr ? `[${dateStr}] ${snippet}` : snippet;
  }

  async function fetchPagePosts(page, options = {}) {
    if (!page || !page.id || !page.access_token) throw new Error("Thiếu thông tin Fanpage.");
    const limit = Math.max(1, Math.min(Number(options.limit) || 25, 100));
    const data = await graphGet(
      `/${encodeURIComponent(page.id)}/posts?fields=id,message,story,created_time,permalink_url&limit=${limit}`,
      page.access_token,
      options
    );
    return (Array.isArray(data.data) ? data.data : []).map(post => ({
      id: String(post.id),
      message: String(post.message || post.story || ""),
      created_time: parseIsoDate(post.created_time),
      permalink_url: String(post.permalink_url || `https://www.facebook.com/${post.id}`),
      label: formatPostLabel(post),
    }));
  }

  function extractFacebookIdentifiers(url) {
    const ids = new Set();
    try {
      const u = new URL(url);
      for (const key of ["story_fbid", "fbid", "v"]) {
        const val = u.searchParams.get(key);
        if (val) ids.add(val.trim());
      }
      const pathParts = u.pathname.split("/").filter(Boolean);
      for (let i = 0; i < pathParts.length; i++) {
        const seg = pathParts[i];
        if (/^(pfbid[A-Za-z0-9]+|\d{8,})$/.test(seg)) ids.add(seg);
        if (/^\d+_\d+$/.test(seg)) ids.add(seg);
      }
    } catch (_) { /* Ignore invalid URL */ }
    return [...ids];
  }

  function normalizePermalink(url) {
    try {
      const u = new URL(url);
      const keep = new Set(["story_fbid", "id", "v", "fbid"]);
      for (const k of [...u.searchParams.keys()]) {
        if (!keep.has(k)) u.searchParams.delete(k);
      }
      return `${u.pathname.replace(/\/+$/, "").toLowerCase()}${u.search.toLowerCase()}`;
    } catch (_) {
      return String(url || "").trim().toLowerCase();
    }
  }

  async function resolvePostForUrl(url, pages, options = {}) {
    const candidates = extractFacebookIdentifiers(url);
    const targetNorm = normalizePermalink(url);
    let urlPageId = "";
    try {
      urlPageId = String(new URL(url).searchParams.get("id") || "").trim();
    } catch (_) { /* Ignore invalid URL */ }

    // Prioritize the page matching ?id=... in the URL (if present)
    const orderedPages = urlPageId
      ? [...pages].sort((a, b) => (a.id === urlPageId ? -1 : b.id === urlPageId ? 1 : 0))
      : pages;

    // 1. Direct Graph API lookup for compound IDs, numeric IDs, and pfbid tokens ({page_id}_{pfbid})
    for (const page of orderedPages) {
      const lookupIds = [];
      for (const cand of candidates) {
        if (cand.includes("_")) {
          lookupIds.push(cand);
        } else if (/^(pfbid[A-Za-z0-9]+|\d{8,})$/.test(cand)) {
          lookupIds.push(`${page.id}_${cand}`);
          if (urlPageId && urlPageId !== page.id) lookupIds.push(`${urlPageId}_${cand}`);
          if (cand.startsWith("pfbid")) lookupIds.push(cand);
        }
      }
      for (const fullId of [...new Set(lookupIds)]) {
        try {
          const post = await graphGet(
            `/${encodeURIComponent(fullId)}?fields=id,permalink_url,message,story,created_time`,
            page.access_token,
            options
          );
          if (post && post.id) {
            return {
              page,
              post: {
                id: String(post.id),
                permalink_url: String(post.permalink_url || url),
                message: String(post.message || post.story || ""),
                created_time: parseIsoDate(post.created_time),
              },
            };
          }
        } catch (error) {
          if (error.name === "AbortError") throw error;
        }
      }
    }

    // 2. Fallback: match against recent posts of each managed page
    for (const page of orderedPages) {
      const posts = await fetchPagePosts(page, { ...options, limit: 50 });
      for (const post of posts) {
        const postIds = new Set([post.id, post.id.split("_")[1], ...extractFacebookIdentifiers(post.permalink_url)].filter(Boolean));
        if (candidates.some(c => postIds.has(c)) || normalizePermalink(post.permalink_url) === targetNorm) {
          return { page, post };
        }
      }
    }

    return null;
  }

  function normalizeGraphComment(item, fallbackPostUrl = "") {
    const from = item && item.from && typeof item.from === "object" ? item.from : {};
    const fromId = String(from.id || "").trim();
    const fromName = String(from.name || "").trim();
    const hasAuthor = Boolean(fromId || fromName);
    const commentId = String(item.id || "").trim();
    const commentText = String(item.message || "");
    const postUrl = String(fallbackPostUrl || "");
    // Note: Graph API from.id on Page comments is a Page-Scoped ID (PSID) — ideal for stable deduplication & Blacklist,
    // but https://www.facebook.com/<PSID> is not a valid public profile URL. Use explicit from.link only if returned.
    const profileUrl = String(from.link || "").trim();
    const commentUrl = String(item.permalink_url || "").trim() || (postUrl && commentId ? (() => {
      try {
        const u = new URL(postUrl);
        u.searchParams.set("comment_id", commentId);
        return u.href;
      } catch (_) {
        return postUrl;
      }
    })() : postUrl);
    const userKey = fromId
      ? `fbid:${fromId}`
      : hasAuthor
        ? Engine.buildUserKey("facebook", { display_name: fromName, username: fromName, profile_url: profileUrl })
        : `fb_anon:${commentId || JSON.stringify([commentText, item.created_time])}`;

    const avatarUrl = String(from.picture?.data?.url || (typeof from.picture === "string" ? from.picture : "")).trim();

    return {
      id: commentId || JSON.stringify(["facebook", postUrl, userKey, commentText, item.created_time]),
      platform: "facebook",
      post_url: postUrl,
      user_key: userKey,
      username: "",
      display_name: fromName || (fromId ? `FB #${fromId}` : "Người dùng Facebook (ẩn tên)"),
      profile_url: profileUrl,
      avatar_url: avatarUrl,
      comment_text: commentText,
      comment_url: commentUrl,
      commented_at: parseIsoDate(item.created_time),
      likes_count: Math.max(0, Number(item.like_count) || 0),
      mentions_count: Engine.countMentions(commentText, Array.isArray(item.message_tags) ? item.message_tags.length : undefined),
      is_reply: Boolean(item.parent && item.parent.id),
      raw_source: "facebook_graph",
      _missing_author: !hasAuthor,
    };
  }

  async function fetchPostComments(options) {
    const { page, postId, postUrl = "", includeReplies = false, onProgress = () => {} } = options;
    if (!page || !page.access_token || !postId) throw new Error("Thiếu thông tin bài viết hoặc Page Token.");
    const requested = Number(options.maxCommentsPerPost);
    const limit = Number.isSafeInteger(requested) && requested > 0 ? requested : null;
    const filter = includeReplies ? "stream" : "toplevel";
    let fields = "id,message,created_time,from{id,name,picture.type(large)},permalink_url,like_count,parent{id},message_tags";
    const fallbackFields = "id,message,created_time,from{id,name},permalink_url,like_count,parent{id},message_tags";

    const comments = [];
    const seen = new Set();
    let missingAuthorCount = 0;
    let after = "";
    let pageIndex = 0;

    onProgress({ message: `Đang tải bình luận từ Fanpage "${page.name}" qua Facebook Graph API…`, completed: 0 });

    while (true) {
      const batchLimit = limit ? Math.min(100, limit - comments.length) : 100;
      if (batchLimit <= 0) break;
      const params = new URLSearchParams({
        fields,
        filter,
        limit: String(batchLimit),
      });
      if (after) params.set("after", after);
      let data;
      try {
        data = await graphGet(`/${encodeURIComponent(postId)}/comments?${params.toString()}`, page.access_token, options);
      } catch (error) {
        if (error.name !== "AbortError" && fields !== fallbackFields && String(error.message || "").toLowerCase().includes("picture")) {
          fields = fallbackFields;
          continue;
        }
        throw error;
      }
      const rows = Array.isArray(data.data) ? data.data : [];
      pageIndex++;

      for (const raw of rows) {
        const normalized = normalizeGraphComment(raw, postUrl);
        const identity = `facebook:${normalized.id}`;
        if (!seen.has(identity)) {
          seen.add(identity);
          if (normalized._missing_author) missingAuthorCount++;
          delete normalized._missing_author;
          comments.push(normalized);
        }
        if (limit && comments.length >= limit) break;
      }

      onProgress({ message: `Facebook Graph API: đã nhận ${comments.length} bình luận (trang ${pageIndex})…`, completed: 0 });

      const nextCursor = data.paging?.cursors?.after;
      if (!rows.length || !nextCursor || !data.paging?.next || (limit && comments.length >= limit)) {
        break;
      }
      after = nextCursor;
    }

    const sources = [{ platform: "facebook", url: postUrl || `https://www.facebook.com/${postId}`, comment_count: comments.length }];
    onProgress({ message: `Hoàn tất Facebook Graph API: ${comments.length} bình luận.`, completed: 1, comments: comments.slice(), sources });
    return { comments, sources, missingAuthorCount };
  }

  const api = {
    GRAPH_BASE,
    fetchManagedPages,
    fetchPagePosts,
    resolvePostForUrl,
    normalizeGraphComment,
    fetchPostComments,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.GiveawayFacebookGraph = api;
})(typeof window !== "undefined" ? window : globalThis);
