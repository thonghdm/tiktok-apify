const test = require("node:test");
const assert = require("node:assert/strict");
const { createService } = require("../giveaway/supabase-client.js");

test("admin operations require auth while public certificate uses only its RPC", async () => {
  const calls = [];
  const service = createService({ auth: { getSession: async () => ({ data: { session: null } }) }, rpc: async (name, args) => { calls.push([name,args]); return { data: null }; } });
  await assert.rejects(service.fetchBlacklist(), /đăng nhập/);
  await assert.rejects(service.saveDrawOutcome({}, []), /đăng nhập/);
  await assert.rejects(service.addToBlacklist([]), /đăng nhập/);
  await assert.rejects(service.fetchStudioSecrets(), /đăng nhập/);
  await assert.rejects(service.saveStudioSecrets({}), /đăng nhập/);
  assert.equal(await service.fetchPublicDrawByCode(" draw-abc "), null);
  assert.deepEqual(calls, [["get_public_draw", { p_draw_code: "DRAW-ABC" }]]);
});

test("blacklist pagination reads past Supabase's 1000-row default", async () => {
  const ranges = [];
  const query = { select() { return this; }, order() { return this; }, async range(start, end) { ranges.push([start,end]); return { data: Array.from({ length: start === 0 ? 1000 : 2 }, (_, i) => ({ id: start + i })) }; } };
  const service = createService({ auth: { getSession: async () => ({ data: { session: { user: { id: "staff" } } } }) }, from: () => query });
  assert.equal((await service.fetchBlacklist()).length, 1002);
  assert.deepEqual(ranges, [[0,999],[1000,1999]]);
});

test("save sends the original pool and reroll targets only one winner", async () => {
  const calls = [];
  const service = createService({ auth: { getSession: async () => ({ data: { session: {} } }) }, rpc: async (name,args) => { calls.push([name,args]); return { data: "ok" }; } });
  const pool = [{ platform: "tiktok", user_key: "uid:42" }];
  await service.saveDrawOutcome({ id: "draw" }, [{ id: "winner" }], pool);
  await service.updateWinnerStatus("winner", "confirmed", "checked", null);
  await service.rerollWinner("draw", "winner", "not eligible");
  assert.deepEqual(calls.map(c => c[0]), ["save_giveaway_draw", "verify_giveaway_winner", "reroll_giveaway_winner"]);
  assert.deepEqual(calls[0][1].p_draw.eligible_pool, pool);
  assert.equal(calls[2][1].p_winner_id, "winner");
});

test("studio_secrets save/fetch round-trips JSON config and keeps keys in memory only (never localStorage)", async (t) => {
  const Config = require("../giveaway/config.js");
  let storedRow = null;
  const service = createService({
    auth: { getSession: async () => ({ data: { session: { user: { id: "staff-1" } } } }) },
    from(table) {
      assert.equal(table, "studio_secrets");
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: storedRow }; },
        upsert(payload) {
          storedRow = payload;
          return {
            select() {
              return { async single() { return { data: storedRow }; } };
            },
          };
        },
      };
    },
  });

  // Empty vault initially
  assert.deepEqual(await service.fetchStudioSecrets(), { config: {}, updated_at: null });

  // Save JSON vault
  const saved = await service.saveStudioSecrets({
    apify_keys: [{ label: "Key chính", token: "apify_api_secret_1" }],
    facebook_graph_token: "EAA_FB_SECRET_TOKEN",
  });
  assert.equal(saved.updated_by, "staff-1");
  const fetched = await service.fetchStudioSecrets();
  assert.equal(fetched.config.apify_keys[0].token, "apify_api_secret_1");
  assert.equal(fetched.config.facebook_graph_token, "EAA_FB_SECRET_TOKEN");

  // Apply keeps keys strictly in memory and wipes legacy localStorage keys
  const store = new Map([
    [Config.STORAGE_KEYS.APIFY_TOKEN, "legacy_local_token"],
    [Config.STORAGE_KEYS.APIFY_KEY_POOL, JSON.stringify([{ provider: "apify", token: "legacy_local_token" }])],
    [Config.STORAGE_KEYS.FB_GRAPH_TOKEN, "legacy_fb_token"],
  ]);
  const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
    },
  });
  t.after(() => {
    Config.clearStudioSecrets();
    desc ? Object.defineProperty(globalThis, "localStorage", desc) : delete globalThis.localStorage;
  });

  Config.applyStudioSecrets(fetched.config);
  assert.deepEqual(Config.getTrackerApifyKeys().map(k => k.token), ["apify_api_secret_1"]);
  assert.equal(Config.getFacebookToken(), "EAA_FB_SECRET_TOKEN");
  assert.equal(store.has(Config.STORAGE_KEYS.APIFY_TOKEN), false, "Apify token must not remain in localStorage");
  assert.equal(store.has(Config.STORAGE_KEYS.APIFY_KEY_POOL), false, "Key pool must not remain in localStorage");
  assert.equal(store.has(Config.STORAGE_KEYS.FB_GRAPH_TOKEN), false, "FB token must not remain in localStorage");
  assert.deepEqual(Config.exportStudioSecrets(), {
    apify_keys: [{ label: "Key chính", token: "apify_api_secret_1" }],
    facebook_graph_token: "EAA_FB_SECRET_TOKEN",
  });

  // Clearing secrets removes them from memory cleanly on logout
  Config.clearStudioSecrets();
  assert.deepEqual(Config.getTrackerApifyKeys(), []);
  assert.equal(Config.getFacebookToken(), "");
});
