const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../giveaway/comments-client.js");
const A = require("../apify-client.js");
const X = require("../giveaway/giveaway-export.js");
const UI = require("../giveaway/ui.js");
const Config = require("../giveaway/config.js");
const url = "https://www.tiktok.com/@brand/video/12345";
const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test("Studio uses Tracker's shared pool and manual key without duplicating keys", t => {
  const apify = { provider: "apify", token: "apify_api_pool", label: "Tracker" };
  const scrappa = { provider: "scrappa", token: "other-provider", label: "Scrappa" };
  const { APIFY_KEY_POOL, APIFY_TOKEN } = Config.STORAGE_KEYS;
  const saved = new Map([[APIFY_KEY_POOL, JSON.stringify([apify, scrappa])], [APIFY_TOKEN, "apify_api_manual"]]);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key),
  } });
  t.after(() => descriptor ? Object.defineProperty(globalThis, "localStorage", descriptor) : delete globalThis.localStorage);
  assert.deepEqual(Config.getTrackerApifyKeys().map(entry => entry.token), [apify.token, "apify_api_manual"]);
  saved.set(APIFY_TOKEN, apify.token);
  assert.deepEqual(Config.getTrackerApifyKeys(), [apify]);
  assert.deepEqual(JSON.parse(saved.get(APIFY_KEY_POOL)), [apify, scrappa]);
});

test("post platform validation rejects lookalike hosts and profile URLs", () => {
  for (const value of [url, "https://www.tiktok.com/@a/photo/123", "https://vm.tiktok.com/abcd/"]) assert.equal(C.detectPostPlatform(value), "tiktok");
  for (const value of ["https://m.facebook.com/a/posts/123", "https://facebook.com/reel/123", "https://facebook.com/permalink.php?story_fbid=123&id=456", "https://facebook.com/watch/?v=123"]) assert.equal(C.detectPostPlatform(value), "facebook");
  for (const value of ["https://facebook.com.evil.test/a/posts/1", "https://nottiktok.com/@a/video/123", "javascript:alert(1)", "https://www.tiktok.com/@a", "bad"]) assert.equal(C.detectPostPlatform(value), null);
});

test("actor input matches TikTok and Facebook contracts", () => {
  assert.deepEqual(C.buildCommentsRunInput("tiktok", [url], { maxCommentsPerPost: 25 }), { postURLs: [url], commentsPerPost: 25, maxRepliesPerComment: 0 });
  assert.deepEqual(C.buildCommentsRunInput("tiktok", [url], { includeReplies: true }), { postURLs: [url], commentsPerPost: 1_000_000, maxRepliesPerComment: 1_000_000 });
  assert.deepEqual(C.buildCommentsRunInput("facebook", [url], { includeReplies: true }), { startUrls: [{ url }], includeNestedComments: true, viewOption: "RANKED_UNFILTERED" });
  assert.equal(C.buildCommentsRunInput("facebook", [url], { maxCommentsPerPost: 25 }).resultsLimit, 25);
  assert.equal(
    C.buildCommentsRunInput("facebook", ["https://m.facebook.com/story.php?story_fbid=123&id=456&mibextid=abc&rdid=xyz"]).startUrls[0].url,
    "https://www.facebook.com/story.php?story_fbid=123&id=456"
  );
});

test("normalizers preserve stable IDs, timestamps and actual Actor author fields", () => {
  const t = C.normalizeTikTokComment({ cid: "741234567890", uid: "42", uniqueId: "ALICE", text: "Chúc mừng @bob", createTimeISO: "2026-12-01T00:00:00Z", diggCount: 3, avatarThumbnail: "https://example.org/a.png", videoWebUrl: url });
  assert.equal(t.user_key, "uid:42"); assert.equal(t.id, "741234567890"); assert.equal(t.username, "alice"); assert.equal(t.mentions_count, 1); assert.equal(t.commented_at, "2026-12-01T00:00:00.000Z"); assert.equal(t.is_reply, false);
  assert.equal(t.comment_url, `${url}?comment_id=741234567890`);
  const f = C.normalizeFacebookComment({ commentId: "998877", profileId: "1000123", profileName: "Lan", text: "Hello", threadingDepth: 1, date: "bad", likesCount: "2" }, "https://facebook.com/a/posts/1");
  assert.equal(f.user_key, "fbid:1000123"); assert.equal(f.display_name, "Lan"); assert.equal(f.is_reply, true); assert.equal(f.likes_count, 2); assert.equal(f.commented_at, null);
  assert.equal(f.comment_url, "https://facebook.com/a/posts/1?comment_id=998877");
  const fExplicit = C.normalizeFacebookComment({ commentId: "998877", commentUrl: "https://www.facebook.com/a/posts/1?comment_id=explicit123", profileId: "1000123", text: "Hi" }, "https://facebook.com/a/posts/1");
  assert.equal(fExplicit.comment_url, "https://www.facebook.com/a/posts/1?comment_id=explicit123");
});

test("quota rotation retains completed posts and deduplicates dataset results", async () => {
  const pool = A.createApifyTokenPool("", ["key-a", "key-b"]), calls = []; let starts = 0;
  const result = await C.fetchPostComments({ postUrls: [url, url.replace("12345", "67890")], tokenPool: pool, sleepFn: async () => {}, fetchFn: async (path, init) => {
    calls.push([path, init.headers.Authorization]);
    if (path.includes("/acts/")) {
      starts++;
      if (starts === 2) return response({ error: { message: "Monthly usage hard limit exceeded", type: "usage-limit-exceeded" } }, 402);
      return response({ data: { id: `run${starts}`, status: "SUCCEEDED", defaultDatasetId: `ds${starts}`, usageTotalUsd: .01 } });
    }
    return response([{ cid: path.includes("ds1") ? "1" : "2", uid: "42", text: "test" }, { cid: path.includes("ds1") ? "1" : "2", uid: "42", text: "test" }]);
  } });
  assert.equal(result.comments.length, 2); assert.equal(result.sources.length, 2); assert.equal(result.runs.length, 2);
  assert.equal(pool.entries[0].exhausted, true); assert.equal(calls.at(-1)[1], "Bearer key-b");
});

test("dataset retry reuses a created run instead of charging another start", async () => {
  let starts = 0, reads = 0;
  const result = await C.fetchPostComments({ postUrls: [url], tokenPool: A.createApifyTokenPool("k"), sleepFn: async () => {}, fetchFn: async path => {
    if (path.includes("/acts/")) { starts++; return response({ data: { id: "r", status: "SUCCEEDED", defaultDatasetId: "d" } }); }
    if (++reads === 1) return response({ error: { message: "Temporary failure" } }, 503);
    return response([{ cid: "c", uid: "42" }]);
  } });
  assert.equal(starts, 1); assert.equal(reads, 2); assert.equal(result.comments.length, 1);
});

test("ambiguous run creation failure is not retried and completed data survives", async () => {
  let starts = 0;
  await assert.rejects(C.fetchPostComments({ postUrls: [url, url.replace("12345", "67890")], tokenPool: A.createApifyTokenPool("k"), fetchFn: async path => {
    if (path.includes("/acts/")) { if (++starts === 2) throw new TypeError("Network lost"); return response({ data: { id: "r", status: "SUCCEEDED", defaultDatasetId: "d" } }); }
    return response([{ cid: "c", uid: "42" }]);
  } }), error => { assert.equal(error.partial.comments.length, 1); assert.equal(error.partial.runs.length, 1); return true; });
  assert.equal(starts, 2);
});

test("abort stops the active remote Actor run", async () => {
  const controller = new AbortController(); let aborted = false;
  await assert.rejects(C.fetchPostComments({ postUrls: [url], signal: controller.signal, tokenPool: A.createApifyTokenPool("k"), sleepFn: async () => { controller.abort(); controller.signal.throwIfAborted(); }, fetchFn: async path => {
    if (path.endsWith("/abort")) { aborted = true; return response({}); }
    return response({ data: { id: "r", status: "RUNNING" } });
  } }), { name: "AbortError" });
  assert.equal(aborted, true);
});

test("CSV handles BOM, quoted delimiters, newlines, escaped quotes and false reply flags", () => {
  const rows = X.records(X.parseCsv('\uFEFFplatform,username,comment_text,is_reply\r\ntiktok,alice,"Hello, ""world""\nnext line",false\r\n'));
  assert.equal(rows[0].comment_text, 'Hello, "world"\nnext line');
  assert.equal(X.normalizeImportedComment(rows[0]).is_reply, false);
  assert.throws(() => X.parseCsv('a,b\n"unclosed'), /CSV/);
  assert.equal(UI.safeUrl("javascript:alert(1)"), ""); assert.equal(UI.escape('<img onerror="x">'), "&lt;img onerror=&quot;x&quot;&gt;");
});

test("batchByPlatform groups same-platform URLs into 1 run and safely falls back on memory limit error", async () => {
  const tt1 = "https://www.tiktok.com/@brand/video/111";
  const tt2 = "https://www.tiktok.com/@brand/video/222";
  const fb1 = "https://www.facebook.com/brand/posts/333";
  const pool = A.createApifyTokenPool("", [{ token: "key-fast", maxMemoryGb: 8 }]);
  pool.entries[0].maxMemoryGb = 8;
  const startCalls = [];
  let memoryRejected = false;
  const result = await C.fetchPostComments({
    postUrls: [tt1, tt2, fb1],
    tokenPool: pool,
    batchByPlatform: true,
    memoryMbytes: 4096,
    concurrency: 2,
    sleepFn: async () => {},
    fetchFn: async (path, init) => {
      if (path.includes("/acts/")) {
        startCalls.push({ path, body: JSON.parse(init.body) });
        // Simulate actor memory limit rejection on first TikTok call -> must fall back without memory param
        if (path.includes("tiktok") && path.includes("memory=4096") && !memoryRejected) {
          memoryRejected = true;
          return response({ error: { message: "By launching this job you will exceed the memory limit", type: "actor-memory-limit-exceeded" } }, 402);
        }
        const ds = path.includes("tiktok") ? "ds-tt" : "ds-fb";
        return response({ data: { id: `run-${ds}`, status: "SUCCEEDED", defaultDatasetId: ds } });
      }
      if (path.includes("ds-tt")) {
        return response([
          { cid: "1", uid: "u1", text: "hi", videoWebUrl: tt1 },
          { cid: "2", uid: "u2", text: "yo", videoWebUrl: tt2 },
        ]);
      }
      return response([{ commentId: "3", profileId: "fb1", text: "hello", facebookUrl: fb1 }]);
    },
  });
  // 2 platforms -> 2 runs (+1 fallback retry for TikTok memory error = 3 POSTs total, not 3 separate single-URL runs)
  assert.equal(result.runs.length, 2);
  assert.equal(result.comments.length, 3);
  assert.equal(result.sources.length, 3);
  assert.equal(result.sources.find(s => s.url === tt1).comment_count, 1);
  assert.equal(result.sources.find(s => s.url === tt2).comment_count, 1);
  assert.equal(result.sources.find(s => s.url === fb1).comment_count, 1);
  assert.ok(startCalls.some(c => c.path.includes("facebook") && c.path.includes("memory=4096")));
  assert.ok(startCalls.some(c => c.path.includes("tiktok") && !c.path.includes("memory=")));
});

test("preferFastActor uses meka.im TikTok actor (plus xtdata adapter) and falls back to clockworks on failure", async () => {
  // 1. meka.im & xtdata input contracts + snake_case / userProfileUrl normalization
  assert.deepEqual(
    C.buildCommentsRunInput("tiktok", [url], { actorId: "meka.im/tiktok-comments-scraper", maxCommentsPerPost: 200, includeReplies: false }),
    { postURLs: [url], commentsPerPost: 200, topLevelCommentsPerPost: 200, maxRepliesPerComment: 0 }
  );
  assert.deepEqual(
    C.buildCommentsRunInput("tiktok", [url], { actorId: "meka.im/tiktok-comments-scraper", includeReplies: false }),
    { postURLs: [url], commentsPerPost: 10_000, topLevelCommentsPerPost: 10_000, maxRepliesPerComment: 0 }
  );
  assert.deepEqual(
    C.buildCommentsRunInput("tiktok", [url], { actorId: "xtdata/tiktok-comment-scraper", maxCommentsPerPost: 200, includeReplies: false }),
    { urls: [url], maxItems: 200, shouldScrapeReplies: false }
  );
  assert.deepEqual(
    C.buildCommentsRunInput("tiktok", [url], { actorId: "xtdata/tiktok-comment-scraper", maxCommentsPerPost: 200, includeReplies: true }),
    { urls: [url], maxItems: 200, shouldScrapeReplies: true, maxRepliesPerComment: 200 }
  );
  const mekaComment = C.normalizeTikTokComment({
    cid: "7123456789012345678",
    text: "Meka comment #huiyi",
    createTime: 1680000000,
    likesCount: 42,
    uniqueId: "johndoe_official",
    userProfileUrl: "https://www.tiktok.com/@johndoe_official",
    inputUrl: url,
  }, url);
  assert.equal(mekaComment.username, "johndoe_official");
  assert.equal(mekaComment.profile_url, "https://www.tiktok.com/@johndoe_official");
  assert.equal(mekaComment.comment_url, `${url}?comment_id=7123456789012345678`);

  const xtComment = C.normalizeTikTokComment({
    cid: "7483172861290431278",
    text: "Chúc mừng shop #huiyi",
    digg_count: 15,
    reply_id: "0",
    create_time: 1742311990,
    user: { uid: "9988", unique_id: "ngoc.anh", nickname: "Ngọc Anh", avatar_thumb: { url_list: ["https://img.example/a.jpg"] } },
  }, url);
  assert.equal(xtComment.user_key, "uid:9988");
  assert.equal(xtComment.username, "ngoc.anh");
  assert.equal(xtComment.display_name, "Ngọc Anh");
  assert.equal(xtComment.avatar_url, "https://img.example/a.jpg");
  assert.equal(xtComment.likes_count, 15);
  assert.equal(xtComment.is_reply, false);
  assert.equal(xtComment.comment_url, `${url}?comment_id=7483172861290431278`);

  // 2. preferFastActor tries meka.im first; if meka.im fails, seamlessly falls back to clockworks
  const calledActors = [];
  const res = await C.fetchPostComments({
    postUrls: [url],
    tokenPool: A.createApifyTokenPool("key-1"),
    preferFastActor: true,
    memoryMbytes: 4096,
    sleepFn: async () => {},
    fetchFn: async (path, init) => {
      if (path.includes("/acts/")) {
        calledActors.push(path);
        if (path.includes("meka.im")) {
          return response({ error: { message: "Actor unavailable", type: "actor-not-found" } }, 404);
        }
        return response({ data: { id: "run-fallback", status: "SUCCEEDED", defaultDatasetId: "ds-fb" } });
      }
      return response([{ cid: "555", uid: "u1", uniqueId: "fallback_user", text: "ok" }]);
    },
  });
  assert.equal(calledActors.length, 2);
  assert.ok(calledActors[0].includes("meka.im~tiktok-comments-scraper"));
  assert.ok(!calledActors[0].includes("memory="), "Lightweight meka.im actor should boot on default RAM");
  assert.ok(calledActors[1].includes("clockworks~tiktok-comments-scraper"));
  assert.equal(res.comments.length, 1);
  assert.equal(res.comments[0].username, "fallback_user");
});
