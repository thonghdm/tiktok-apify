const test = require("node:test");
const assert = require("node:assert/strict");
const FbGraph = require("../giveaway/facebook-graph.js");

const jsonRes = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test("fetchManagedPages supports both System User Token (me/accounts) and direct Page Access Token (/me)", async () => {
  const seenUrls = [];
  const pages = await FbGraph.fetchManagedPages("sys-token-123", {
    fetchFn: async (url, init) => {
      seenUrls.push(url);
      assert.equal(init.headers.Authorization, "Bearer sys-token-123");
      assert.ok(!url.includes("sys-token-123"), "Token must stay in Authorization header, never in URL");
      return jsonRes({
        data: [
          { id: "111", name: "Huiyitea Official", access_token: "page-tok-1", username: "huiyitea", link: "https://www.facebook.com/huiyitea" },
        ],
      });
    },
  });
  assert.equal(pages.length, 1);
  assert.equal(pages[0].id, "111");
  assert.equal(pages[0].access_token, "page-tok-1");
  assert.ok(seenUrls[0].includes("/me/accounts"));

  // Direct Page Access Token: /me/accounts errors -> falls back to /me with category
  const directPages = await FbGraph.fetchManagedPages("direct-page-tok", {
    fetchFn: async (url) => {
      if (url.includes("/me/accounts")) return jsonRes({ error: { code: 100, message: "nonexisting field accounts on Page" } }, 400);
      return jsonRes({ id: "222", name: "Huiyitea VN", category: "Tea Room", username: "huiyiteavn" });
    },
  });
  assert.equal(directPages.length, 1);
  assert.equal(directPages[0].id, "222");
  assert.equal(directPages[0].access_token, "direct-page-tok");
});

test("fetchPostComments paginates with cursors.after, respects filter=toplevel vs stream, and tracks missing authors", async () => {
  const requests = [];
  const page = { id: "111", name: "Huiyitea", access_token: "page-secret-token" };
  const result = await FbGraph.fetchPostComments({
    page,
    postId: "111_999",
    postUrl: "https://www.facebook.com/huiyitea/posts/999",
    includeReplies: true,
    fetchFn: async (url, init) => {
      requests.push(url);
      assert.equal(init.headers.Authorization, "Bearer page-secret-token");
      assert.ok(!url.includes("page-secret-token"), "Page token must never appear in query string");
      if (!url.includes("after=")) {
        return jsonRes({
          data: [
            {
              id: "c1",
              message: "Tham gia #huiyi @banbe",
              created_time: "2026-12-05T10:00:00+0000",
              from: { id: "10001", name: "Ngọc Anh", picture: { data: { url: "https://platform-lookaside.fbsbx.com/pic/10001.jpg" } } },
              permalink_url: "https://www.facebook.com/huiyitea/posts/999?comment_id=c1",
              like_count: 5,
            },
            {
              id: "c2",
              message: "Reply comment",
              created_time: "2026-12-05T10:05:00+0000",
              from: { id: "10002", name: "Minh Khang" },
              parent: { id: "c1" },
            },
          ],
          paging: { cursors: { after: "cursor-page-2" }, next: "https://graph.facebook.com/next" },
        });
      }
      return jsonRes({
        data: [
          {
            id: "c3",
            message: "Hidden author comment",
            created_time: "2026-12-05T10:10:00+0000",
          },
        ],
        paging: {},
      });
    },
  });

  assert.equal(requests.length, 2);
  assert.ok(requests[0].includes("filter=stream"));
  assert.ok(requests[1].includes("after=cursor-page-2"));
  assert.equal(result.comments.length, 3);
  assert.equal(result.missingAuthorCount, 1);

  assert.equal(result.comments[0].user_key, "fbid:10001");
  assert.equal(result.comments[0].username, "", "PSID must not be shown as @username");
  assert.equal(result.comments[0].display_name, "Ngọc Anh");
  assert.equal(result.comments[0].avatar_url, "https://platform-lookaside.fbsbx.com/pic/10001.jpg");
  assert.equal(result.comments[0].profile_url, "", "PSID must not be turned into a broken facebook.com/<PSID> URL");
  assert.equal(result.comments[0].is_reply, false);
  assert.equal(result.comments[0].comment_url, "https://www.facebook.com/huiyitea/posts/999?comment_id=c1");
  assert.equal(result.comments[0].likes_count, 5);
  assert.equal(result.comments[0].raw_source, "facebook_graph");

  assert.equal(result.comments[1].user_key, "fbid:10002");
  assert.equal(result.comments[1].is_reply, true);

  assert.match(result.comments[2].user_key, /^fb_anon:/);
  assert.equal(result.comments[2].display_name, "Người dùng Facebook (ẩn tên)");
});

test("resolvePostForUrl resolves numeric post IDs and pfbid permalinks on managed pages", async () => {
  const pages = [{ id: "111", name: "Huiyitea", access_token: "ptok" }];

  // 1. Numeric ID direct lookup
  const numericRes = await FbGraph.resolvePostForUrl("https://www.facebook.com/huiyitea/posts/987654321", pages, {
    fetchFn: async (url) => {
      if (url.includes("/111_987654321")) {
        return jsonRes({ id: "111_987654321", permalink_url: "https://www.facebook.com/huiyitea/posts/987654321", message: "Minigame" });
      }
      return jsonRes({ error: { code: 100, message: "not found" } }, 400);
    },
  });
  assert.ok(numericRes);
  assert.equal(numericRes.post.id, "111_987654321");

  // 2. Direct composite {page_id}_{pfbid} lookup (handles permalink.php?story_fbid=pfbid...&id=...)
  const permalinkPfbid = "https://www.facebook.com/permalink.php?story_fbid=pfbid02J1wSNK2nz6&id=111#";
  const directPfbidRes = await FbGraph.resolvePostForUrl(permalinkPfbid, pages, {
    fetchFn: async (url) => {
      if (url.includes("/111_pfbid02J1wSNK2nz6")) {
        return jsonRes({ id: "111_888999000", permalink_url: "https://www.facebook.com/111/posts/888999000", message: "Minigame" });
      }
      return jsonRes({ error: { code: 100, message: "not found" } }, 400);
    },
  });
  assert.ok(directPfbidRes);
  assert.equal(directPfbidRes.post.id, "111_888999000");

  // 3. Fallback pfbid permalink lookup via recent page posts when direct lookup isn't supported
  const pfbidUrl = "https://www.facebook.com/huiyitea/posts/pfbid02AbCdEfGhIjKlMnOpQrStUvWxYz";
  const pfbidRes = await FbGraph.resolvePostForUrl(pfbidUrl, pages, {
    fetchFn: async (url) => {
      if (url.includes("/111/posts")) {
        return jsonRes({
          data: [
            { id: "111_555666777", permalink_url: pfbidUrl, message: "Giveaway cuối tuần", created_time: "2026-12-05T08:00:00+0000" },
          ],
        });
      }
      return jsonRes({ error: { code: 100, message: "not found" } }, 400);
    },
  });
  assert.ok(pfbidRes);
  assert.equal(pfbidRes.post.id, "111_555666777");
});

test("fetchManagedPages returns clear Vietnamese errors on expired token (190)", async () => {
  await assert.rejects(
    FbGraph.fetchManagedPages("bad-tok", {
      fetchFn: async () => jsonRes({ error: { code: 190, message: "Invalid OAuth access token" } }, 401),
    }),
    /Token không hợp lệ hoặc đã hết hạn/
  );
});

test("GiveawayUI hides username for Facebook while keeping @username for TikTok and rendering avatars", () => {
  const UI = require("../giveaway/ui.js");
  assert.equal(UI.displayHandle({ platform: "facebook", username: "1570345786142626" }), "");
  assert.equal(UI.displayHandle({ platform: "facebook", username: "shop.kass" }), "");
  assert.equal(UI.displayHandle({ platform: "tiktok", username: "@huiyitea" }), "@huiyitea");

  const fbCard = UI.winnerCard({
    role: "winner",
    rank_order: 1,
    platform: "facebook",
    username: "1570345786142626",
    display_name: "SHOP KASS",
    avatar_url: "https://platform-lookaside.fbsbx.com/pic/1.jpg",
    comment_text: "hello",
    comment_url: "https://www.facebook.com/post/1?comment_id=2",
    status: "confirmed",
  });
  assert.ok(!fbCard.includes("1570345786142626"), "Facebook card must not show PSID/username");
  assert.ok(fbCard.includes("https://platform-lookaside.fbsbx.com/pic/1.jpg"), "Facebook card must render avatar");

  const ttCard = UI.winnerCard({
    role: "winner",
    rank_order: 1,
    platform: "tiktok",
    username: "linh_chi",
    display_name: "Linh Chi",
    avatar_url: "https://p16-sign.tiktokcdn.com/avt.jpg",
    profile_url: "https://www.tiktok.com/@linh_chi",
    comment_text: "tham gia",
    status: "confirmed",
  });
  assert.ok(ttCard.includes("@linh_chi"), "TikTok card must keep @username");
  assert.ok(ttCard.includes("https://www.tiktok.com/@linh_chi"), "TikTok card must keep profile link");
});
