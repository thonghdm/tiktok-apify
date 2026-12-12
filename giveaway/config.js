/**
 * Giveaway Studio configuration & shared storage keys.
 *
 * You may fill in DEFAULT_SUPABASE_URL and DEFAULT_SUPABASE_ANON_KEY here
 * (anon key is safe for browser use when RLS is enabled via supabase/schema.sql),
 * or configure them directly in the Giveaway Studio UI ("Cài đặt Supabase"),
 * which persists values in localStorage.
 */
(function (global) {
  "use strict";

  const STORAGE_KEYS = {
    SUPABASE_URL: "giveaway_studio_supabase_url",
    SUPABASE_ANON_KEY: "giveaway_studio_supabase_anon_key",
    LOCAL_BLACKLIST: "giveaway_studio_local_blacklist",
    LOCAL_DRAWS: "giveaway_studio_local_draws",
    APIFY_TOKEN: "tiktok_tracker_apify_token",
    APIFY_KEY_POOL: "tiktok_tracker_key_pool",
    FB_GRAPH_TOKEN: "giveaway_studio_fb_graph_token",
  };

  const DEFAULT_SUPABASE_URL = "https://qmorpwfkyfszisaaxlpv.supabase.co";
  const DEFAULT_SUPABASE_ANON_KEY = "sb_publishable_3gmeX5MlOhN4lZyoo194CQ_iDsQziSC";

  const COMMENT_ACTORS = {
    tiktok: "clockworks/tiktok-comments-scraper",
    facebook: "apify/facebook-comments-scraper",
  };

  function readStorage(key) {
    try {
      return typeof localStorage !== "undefined" ? localStorage.getItem(key) || "" : "";
    } catch {
      return "";
    }
  }

  function writeStorage(key, value) {
    try {
      if (typeof localStorage === "undefined") return;
      if (value === null || value === undefined || value === "") {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, String(value));
      }
    } catch {
      // Ignore storage quota / private mode errors
    }
  }

  function getSupabaseConfig() {
    const url = readStorage(STORAGE_KEYS.SUPABASE_URL).trim() || DEFAULT_SUPABASE_URL.trim();
    const anonKey =
      readStorage(STORAGE_KEYS.SUPABASE_ANON_KEY).trim() || DEFAULT_SUPABASE_ANON_KEY.trim();
    return {
      url: url.replace(/\/+$/, ""),
      anonKey,
      isConfigured: Boolean(url && anonKey),
    };
  }

  function readTrackerPool() {
    try {
      const saved = JSON.parse(readStorage(STORAGE_KEYS.APIFY_KEY_POOL) || "[]");
      return Array.isArray(saved) ? saved.filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  let memoryApifyKeys = [];
  let memoryFacebookToken = "";

  function clearLegacyLocalKeys() {
    writeStorage(STORAGE_KEYS.APIFY_TOKEN, "");
    writeStorage(STORAGE_KEYS.APIFY_KEY_POOL, "");
    writeStorage(STORAGE_KEYS.FB_GRAPH_TOKEN, "");
  }

  function getTrackerApifyKeys() {
    if (memoryApifyKeys.length > 0) {
      return memoryApifyKeys.map(entry => ({ ...entry }));
    }
    const keys = new Map();
    const manual = readStorage(STORAGE_KEYS.APIFY_TOKEN).trim();
    for (const item of [...readTrackerPool(), { token: manual, label: "Token nhập tay" }]) {
      const entry = typeof item === "string" ? { token: item } : item;
      const token = typeof entry.token === "string" ? entry.token.trim() : "";
      if (token && String(entry.provider || "apify").trim().toLowerCase() === "apify" && !keys.has(token)) {
        keys.set(token, { ...entry, token, provider: "apify" });
      }
    }
    return [...keys.values()];
  }

  function saveSupabaseConfig(url, anonKey) {
    const cleanUrl = String(url || "").trim().replace(/\/+$/, "");
    const cleanKey = String(anonKey || "").trim();
    writeStorage(STORAGE_KEYS.SUPABASE_URL, cleanUrl);
    writeStorage(STORAGE_KEYS.SUPABASE_ANON_KEY, cleanKey);
    return getSupabaseConfig();
  }

  function getFacebookToken() {
    return memoryFacebookToken;
  }

  function saveFacebookToken(token) {
    memoryFacebookToken = String(token || "").trim();
    writeStorage(STORAGE_KEYS.FB_GRAPH_TOKEN, "");
    return memoryFacebookToken;
  }

  function normalizeStudioSecrets(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const apifyRaw = Array.isArray(src.apify_keys) ? src.apify_keys : [];
    const seen = new Set();
    const apify_keys = [];
    for (let i = 0; i < apifyRaw.length; i++) {
      const item = apifyRaw[i];
      const token = String(typeof item === "string" ? item : item?.token || "").trim();
      if (!token || seen.has(token)) continue;
      seen.add(token);
      const label = String(typeof item === "object" && item?.label ? item.label : `Apify Key ${apify_keys.length + 1}`).trim();
      apify_keys.push({ label, token, provider: "apify" });
    }
    const facebook_graph_token = String(src.facebook_graph_token || "").trim();
    return { apify_keys, facebook_graph_token };
  }

  function applyStudioSecrets(raw) {
    const clean = normalizeStudioSecrets(raw);
    memoryApifyKeys = clean.apify_keys.map(k => ({ ...k }));
    memoryFacebookToken = clean.facebook_graph_token;
    // Never persist API keys to browser localStorage; wipe any legacy local copies
    clearLegacyLocalKeys();
    return clean;
  }

  function clearStudioSecrets() {
    memoryApifyKeys = [];
    memoryFacebookToken = "";
    clearLegacyLocalKeys();
  }

  function exportStudioSecrets() {
    return {
      apify_keys: getTrackerApifyKeys().map((entry, idx) => ({
        label: String(entry.label || `Apify Key ${idx + 1}`).trim(),
        token: entry.token,
      })),
      facebook_graph_token: getFacebookToken(),
    };
  }

  const config = {
    STORAGE_KEYS,
    DEFAULT_SUPABASE_URL,
    DEFAULT_SUPABASE_ANON_KEY,
    COMMENT_ACTORS,
    getSupabaseConfig,
    getTrackerApifyKeys,
    getFacebookToken,
    saveFacebookToken,
    normalizeStudioSecrets,
    applyStudioSecrets,
    clearStudioSecrets,
    clearLegacyLocalKeys,
    exportStudioSecrets,
    saveSupabaseConfig,
    readStorage,
    writeStorage,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = config;
  }
  if (global) {
    global.GiveawayConfig = config;
  }
})(typeof window !== "undefined" ? window : globalThis);
