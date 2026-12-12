(function (global) {
  "use strict";
  function createService(client) {
    async function result(query) {
      const { data, error } = await query;
      if (error) throw new Error(error.code === "23505" ? "Bản ghi đã tồn tại. Hãy đồng bộ lại dữ liệu." : `Supabase: ${error.message}`);
      return data;
    }
    async function requireAuth() {
      const session = await result(client.auth.getSession());
      if (!session?.session) throw new Error("Vui lòng đăng nhập tài khoản nhân sự trước khi lưu hoặc đọc dữ liệu quản trị.");
    }
    async function all(table, configure = q => q, columns = "*") {
      await requireAuth();
      const rows = [];
      for (let offset = 0; ; offset += 1000) {
        const page = await result(configure(client.from(table).select(columns)).order("id").range(offset, offset + 999));
        rows.push(...page); if (page.length < 1000) return rows;
      }
    }
    async function rpc(name, args) { await requireAuth(); return result(client.rpc(name, args)); }
    return {
      signInWithPassword: (email, password) => result(client.auth.signInWithPassword({ email, password })),
      signOut: () => result(client.auth.signOut()), getSession: () => result(client.auth.getSession()),
      onAuthStateChange: callback => client.auth.onAuthStateChange(callback),
      fetchBlacklist: () => all("winner_blacklist"),
      addToBlacklist: entries => rpc("add_giveaway_blacklist", { p_entries: entries }),
      async unbanBlacklistEntry(id) { await requireAuth(); return result(client.from("winner_blacklist").update({ is_active: false, unbanned_at: new Date().toISOString() }).eq("id", id)); },
      async updateBlacklistExpiry(id, expiresAt) { await requireAuth(); return result(client.from("winner_blacklist").update({ expires_at: expiresAt }).eq("id", id)); },
      saveDrawOutcome: (draw, winners, eligible = []) => rpc("save_giveaway_draw", { p_draw: { ...draw, eligible_pool: eligible }, p_winners: winners }),
      fetchDrawHistory: () => all("giveaway_draws", q => q, "id,draw_code,title,campaign_name,created_at,is_dry_run"),
      async fetchDrawDetail(id) {
        await requireAuth();
        const columns = "id,draw_code,title,campaign_name,source_posts,rules_snapshot,total_comments,eligible_entries,blacklisted_excluded,is_public,is_dry_run,created_at";
        return { draw: await result(client.from("giveaway_draws").select(columns).eq("id", id).single()), winners: await all("giveaway_winners", q => q.eq("draw_id", id)) };
      },
      updateWinnerStatus: (id, status, note = "", expiresAt = null) => rpc("verify_giveaway_winner", { p_winner_id: id, p_status: status, p_note: note, p_expires_at: expiresAt }),
      rerollWinner: (drawId, winnerId, note) => rpc("reroll_giveaway_winner", { p_draw_id: drawId, p_winner_id: winnerId, p_note: note }),
      async fetchStudioSecrets() {
        await requireAuth();
        const row = await result(client.from("studio_secrets").select("config,updated_at").eq("id", "default").maybeSingle());
        return row ? { config: row.config || {}, updated_at: row.updated_at || null } : { config: {}, updated_at: null };
      },
      async saveStudioSecrets(config) {
        const auth = await result(client.auth.getSession());
        if (!auth?.session) throw new Error("Vui lòng đăng nhập tài khoản nhân sự trước khi lưu hoặc đọc dữ liệu quản trị.");
        const payload = {
          id: "default",
          config: config && typeof config === "object" ? config : {},
          updated_by: auth.session.user?.id || null,
          updated_at: new Date().toISOString(),
        };
        return result(client.from("studio_secrets").upsert(payload, { onConflict: "id" }).select("config,updated_at").single());
      },
      fetchPublicDrawByCode: code => result(client.rpc("get_public_draw", { p_draw_code: String(code).trim().toUpperCase() })),
    };
  }
  function assertPublicKey(key) {
    const clean = String(key || "").trim();
    if (clean.startsWith("sb_secret_")) throw new Error("Không được dùng secret key trên frontend. Hãy dùng publishable / anon key.");
    if (clean.split(".").length === 3) {
      try {
        const b64 = clean.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        const json = typeof atob === "function" ? atob(b64) : Buffer.from(b64, "base64").toString("utf8");
        if (JSON.parse(json).role === "service_role") throw new Error("SERVICE_ROLE");
      } catch (error) {
        if (error.message === "SERVICE_ROLE") throw new Error("Không được dùng service_role key trên frontend.");
      }
    }
  }
  function createFromConfig() {
    const config = global.GiveawayConfig.getSupabaseConfig();
    if (!config.isConfigured) throw new Error("Chưa cấu hình Supabase trong giveaway/config.js.");
    assertPublicKey(config.anonKey);
    if (!global.supabase) throw new Error("Không tải được thư viện Supabase. Kiểm tra kết nối mạng.");
    return createService(global.supabase.createClient(config.url, config.anonKey));
  }
  const api = { createService, createFromConfig, assertPublicKey };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.GiveawaySupabase = api;
})(typeof window !== "undefined" ? window : globalThis);
