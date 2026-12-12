const test = require("node:test");
const assert = require("node:assert/strict");
const Engine = require("../giveaway/giveaway-engine.js");

function makeComment(overrides = {}) {
  const platform = overrides.platform || "tiktok";
  const base = {
    id: overrides.id || `c_${Math.random().toString(36).slice(2, 8)}`,
    platform,
    post_url: "https://www.tiktok.com/@brand/video/123456",
    username: "user1",
    display_name: "User One",
    profile_url: "https://www.tiktok.com/@user1",
    avatar_url: "",
    comment_text: "Chúc mừng #huiyi @ban1 @ban2",
    comment_url: "",
    commented_at: "2026-12-01T10:00:00.000Z",
    likes_count: 2,
    mentions_count: 0,
    is_reply: false,
    raw_source: "apify",
    ...overrides,
  };
  if (!base.user_key) {
    base.user_key = Engine.buildUserKey(platform, base);
  }
  return base;
}

test("buildUserKey prioritizes uid/fbid over handle/slug and normalizes URLs", () => {
  assert.equal(Engine.buildUserKey("tiktok", { uid: "998877", username: "@Alice" }), "uid:998877");
  assert.equal(Engine.buildUserKey("tiktok", { username: "@Alice_VN" }), "handle:alice_vn");
  assert.equal(
    Engine.buildUserKey("facebook", { profileUrl: "https://m.facebook.com/profile.php?id=100012345&fbclid=xyz" }),
    "fbid:100012345"
  );
  assert.equal(
    Engine.buildUserKey("facebook", { profileUrl: "https://www.facebook.com/HuiYi.Tea/" }),
    "slug:huiyi.tea"
  );
});

test("filterComments excludes active blacklist, ignores expired/unbanned, supports within_days & same_campaign", () => {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const comments = [
    makeComment({ id: "1", username: "blocked_perm", profile_url: "https://www.tiktok.com/@blocked_perm" }),
    makeComment({ id: "2", username: "expired_user", profile_url: "https://www.tiktok.com/@expired_user" }),
    makeComment({ id: "3", username: "unbanned_user", profile_url: "https://www.tiktok.com/@unbanned_user" }),
    makeComment({ id: "4", username: "old_winner", profile_url: "https://www.tiktok.com/@old_winner" }),
    makeComment({ id: "5", username: "clean_user", profile_url: "https://www.tiktok.com/@clean_user" }),
  ];

  const blacklist = [
    {
      platform: "tiktok",
      user_key: "handle:blocked_perm",
      username: "blocked_perm",
      campaign_name: "Tet 2026",
      is_active: true,
      expires_at: null,
      created_at: "2026-12-01T00:00:00.000Z",
      reason: "Trúng đợt 1",
    },
    {
      platform: "tiktok",
      user_key: "handle:expired_user",
      username: "expired_user",
      campaign_name: "Tet 2026",
      is_active: true,
      expires_at: "2026-12-04T00:00:00.000Z",
      created_at: "2026-11-01T00:00:00.000Z",
    },
    {
      platform: "tiktok",
      user_key: "handle:unbanned_user",
      username: "unbanned_user",
      campaign_name: "Tet 2026",
      is_active: false,
      expires_at: null,
      created_at: "2026-12-01T00:00:00.000Z",
    },
    {
      platform: "tiktok",
      user_key: "handle:old_winner",
      username: "old_winner",
      campaign_name: "Summer 2026",
      is_active: true,
      expires_at: null,
      created_at: "2026-10-01T00:00:00.000Z",
    },
  ];

  // all_active: blocks blocked_perm & old_winner
  const resAll = Engine.filterComments(comments, blacklist, { blacklist_mode: "all_active" }, now);
  assert.deepEqual(
    resAll.eligible.map((c) => c.username),
    ["expired_user", "unbanned_user", "clean_user"]
  );
  assert.equal(resAll.stats.blacklisted_excluded, 2);

  // within_days (30): blocks only blocked_perm (old_winner is > 60 days old)
  const resDays = Engine.filterComments(
    comments,
    blacklist,
    { blacklist_mode: "within_days", blacklist_days: 30 },
    now
  );
  assert.deepEqual(
    resDays.eligible.map((c) => c.username),
    ["expired_user", "unbanned_user", "old_winner", "clean_user"]
  );

  // same_campaign ("Tet 2026"): blocks only blocked_perm
  const resCampaign = Engine.filterComments(
    comments,
    blacklist,
    { blacklist_mode: "same_campaign", campaign_name: "tết 2026" },
    now
  );
  assert.deepEqual(
    resCampaign.eligible.map((c) => c.username),
    ["expired_user", "unbanned_user", "old_winner", "clean_user"]
  );
});

test("filterComments enforces keywords (accent-insensitive), min_tags, date range, replies, hosts, and dedupe", () => {
  const comments = [
    makeComment({ id: "c1", username: "alice", comment_text: "chuc mung sinh nhat @a @b", commented_at: "2026-12-01T09:00:00Z" }),
    makeComment({ id: "c2", username: "alice", comment_text: "Chúc mừng lần 2 @a @b", commented_at: "2026-12-01T11:00:00Z" }),
    makeComment({ id: "c3", username: "bob", comment_text: "Chúc mừng @onlyone", commented_at: "2026-12-01T10:00:00Z" }),
    makeComment({ id: "c4", username: "charlie", comment_text: "Không có từ khóa @a @b", commented_at: "2026-12-01T10:00:00Z" }),
    makeComment({ id: "c5", username: "dave", comment_text: "Chúc mừng @a @b", commented_at: "2026-12-03T10:00:00Z" }),
    makeComment({ id: "c6", username: "brand_host", comment_text: "Chúc mừng @a @b", commented_at: "2026-12-01T10:00:00Z" }),
    makeComment({ id: "c7", username: "eve", comment_text: "Chúc mừng @a @b", commented_at: "2026-12-01T10:00:00Z", is_reply: true }),
  ];

  const result = Engine.filterComments(comments, [], {
    dedupe_by_user: true,
    dedupe_strategy: "first",
    include_replies: false,
    required_keywords: ["Chúc Mừng"],
    keyword_match_mode: "all",
    ignore_accents: true,
    min_tags: 2,
    date_from: "2026-12-01T00:00:00Z",
    date_to: "2026-12-02T23:59:59Z",
    exclude_hosts: ["@brand_host"],
  });

  assert.equal(result.eligible.length, 1);
  assert.equal(result.eligible[0].id, "c1");
  assert.equal(result.stats.reason_counts.DUPLICATE_USER, 1);
  assert.equal(result.stats.reason_counts.MIN_TAGS, 1);
  assert.equal(result.stats.reason_counts.MISSING_KEYWORD, 1);
  assert.equal(result.stats.reason_counts.OUT_OF_TIME_RANGE, 1);
  assert.equal(result.stats.reason_counts.HOST_COMMENT, 1);
  assert.equal(result.stats.reason_counts.IS_REPLY, 1);
});

test("pickRandomWinners never duplicates the same user across winners & substitutes and handles shortage", () => {
  // Even when dedupe_by_user is false (multiple entries per user), a user can only win once
  const pool = [
    makeComment({ id: "1", username: "u1" }),
    makeComment({ id: "2", username: "u1" }),
    makeComment({ id: "3", username: "u2" }),
    makeComment({ id: "4", username: "u3" }),
  ];

  let seed = 1;
  const deterministicRng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed;
  };

  const outcome = Engine.pickRandomWinners(pool, 2, 2, deterministicRng);
  assert.equal(outcome.winners.length, 2);
  assert.equal(outcome.substitutes.length, 1);
  assert.equal(outcome.shortage, true);

  const allKeys = [
    ...outcome.winners.map((w) => w.comment.user_key),
    ...outcome.substitutes.map((s) => s.comment.user_key),
  ];
  assert.equal(new Set(allKeys).size, 3);
});

test("disqualifyAndPromote marks winner disqualified and promotes next pending substitute", () => {
  const pool = [
    makeComment({ id: "1", username: "u1", display_name: "One" }),
    makeComment({ id: "2", username: "u2", display_name: "Two" }),
    makeComment({ id: "3", username: "u3", display_name: "Three" }),
  ];

  const outcome = Engine.pickRandomWinners(pool, 1, 2, () => 0);
  const firstWinnerKey = outcome.winners[0].comment.user_key;
  const firstSubKey = outcome.substitutes[0].comment.user_key;

  const step1 = Engine.disqualifyAndPromote(outcome, 0, "Chưa follow kênh");
  assert.equal(step1.disqualified.comment.user_key, firstWinnerKey);
  assert.equal(step1.disqualified.status, "disqualified");
  assert.equal(step1.promoted.comment.user_key, firstSubKey);
  assert.equal(step1.promoted.role, "winner");
  assert.equal(step1.promoted.rank_order, 1);
  assert.equal(step1.outcome.substitutes[0].status, "promoted");
  assert.equal(step1.outcome.substitutes[1].status, "pending");
});

test("generateDrawCode follows DRAW-YYYYMMDD-XXXX format", () => {
  const code = Engine.generateDrawCode(new Date(2026, 11, 5), () => 0);
  assert.match(code, /^DRAW-20261205-[A-Z2-9]{4}$/);
});

test("dedupe latest chooses chronological order, keyword any/all and blacklist off work", () => {
  const comments = [makeComment({ id: "late", commented_at: "2026-12-02T00:00:00Z", comment_text: "chúc mừng #huiyi" }), makeComment({ id: "early", commented_at: "2026-12-01T00:00:00Z", comment_text: "chúc mừng" })];
  assert.equal(Engine.filterComments(comments, [], { dedupe_strategy: "latest" }).eligible[0].id, "late");
  assert.equal(Engine.filterComments(comments, [], { dedupe_by_user: false, required_keywords: ["#huiyi", "chúc mừng"], keyword_match_mode: "all" }).eligible.length, 1);
  assert.equal(Engine.filterComments(comments, [], { dedupe_by_user: false, required_keywords: ["#huiyi", "chúc mừng"], keyword_match_mode: "any" }).eligible.length, 2);
  assert.equal(Engine.isUserBlacklisted(comments[0], [{ platform: "tiktok", user_key: comments[0].user_key, is_active: true }], { blacklist_mode: "off" }), null);
});

test("promotion uses lowest pending rank and safely exhausts substitutes without mutation", () => {
  const comment = makeComment();
  const original = { winners: [{ comment, role: "winner", rank_order: 1, status: "pending" }], substitutes: [{ comment: makeComment({username:"two"}), role: "substitute", rank_order: 2, status: "pending" }, { comment: makeComment({username:"one"}), role: "substitute", rank_order: 1, status: "pending" }] };
  const first = Engine.disqualifyAndPromote(original, 0, "test");
  assert.equal(first.promoted.comment.username, "one"); assert.equal(original.winners[0].status, "pending");
  const second = Engine.disqualifyAndPromote(first.outcome, 1, "test");
  const third = Engine.disqualifyAndPromote(second.outcome, 2, "test");
  assert.equal(third.promoted, null);
  assert.equal(Engine.disqualifyAndPromote(third.outcome, 2).alreadyDisqualified, true);
});

test("rejection sampling discards biased tail before modulo", () => {
  const samples = [0xffffffff, 5];
  assert.equal(Engine.randomIntBelow(3, () => samples.shift()), 2);
  assert.equal(samples.length, 0);
  assert.equal(Engine.buildUserKey("facebook", { profileUrl: "https://evil.test/Alice" }), "");
});

test("reroll excludes every ticket of previous winners, including disqualified winners", () => {
  const removed = makeComment({ username: "removed", user_key: "handle:removed" });
  const confirmed = makeComment({ username: "confirmed", user_key: "handle:confirmed" });
  const remaining = makeComment({ username: "remaining", user_key: "handle:remaining" });
  const duplicate = { ...removed, id: "extra-ticket" };
  const picked = [{ ...removed, status: "disqualified" }, { ...confirmed, status: "confirmed" }];
  assert.equal(Engine.pickReplacement([removed, duplicate, confirmed, remaining], picked, () => 0), remaining);
  assert.equal(Engine.pickReplacement([removed, duplicate, confirmed], picked, () => 0), null);
});
