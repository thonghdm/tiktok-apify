(function (global) {
  "use strict";
  const escape = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  function safeUrl(value) { try { const url = new URL(value); return /^https?:$/.test(url.protocol) ? url.href : ""; } catch (_) { return ""; } }
  const link = (url, label) => safeUrl(url) ? `<a href="${escape(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${escape(label)} ↗</a>` : "";
  const statuses = { pending: "Chờ xác nhận", confirmed: "Đã xác nhận", disqualified: "Đã loại", promoted: "Được đôn lên" };
  const platforms = { tiktok: "TikTok", facebook: "Facebook", manual: "Danh sách" };
  function platformLabel(platform) { return platforms[platform] || String(platform || ""); }
  function displayHandle(entry = {}) {
    if (entry?.platform === "facebook") return "";
    const raw = String(entry?.username || "").trim().replace(/^@+/, "");
    return raw ? `@${raw}` : "";
  }
  function initialsOf(name) {
    const text = String(name || "").trim();
    return text ? text.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase() : "✦";
  }
  function winnerCard(w, actions = "") {
    const name = w.display_name || w.username || w.user_key;
    const handle = displayHandle(w);
    const plat = platformLabel(w.platform);
    const meta = handle ? `${handle}${plat ? ` · ${plat}` : ""}` : plat;
    const avatar = safeUrl(w.avatar_url);
    const imgTag = avatar ? `<img src="${escape(avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : "";
    const commentTarget = w.platform === "tiktok" ? (w.post_url || w.comment_url) : (w.comment_url || w.post_url);
    const commentLabel = w.platform === "tiktok"
      ? "Xem video"
      : (w.comment_url && w.comment_url !== w.post_url ? "Xem bình luận" : "Bài viết gốc");
    const statusText = statuses[w.status] || w.status || "";
    const rankLabel = `${w.role === "winner" ? "🏆 VỊ TRÍ" : "DỰ PHÒNG"} #${Number(w.rank_order)}`;
    const linksHtml = [link(commentTarget, commentLabel), link(w.profile_url, "Mở Profile")].filter(Boolean).join("");
    return `<article class="winner-card ${w.status === "disqualified" ? "disqualified" : ""}">`
      + `<div class="winner-card-head">`
      + `<div class="winner-card-avatar"><span>${escape(initialsOf(name))}</span>${imgTag}</div>`
      + `<div class="winner-card-info">`
      + `<div class="winner-card-badges"><span class="winner-card-rank">${escape(rankLabel)}</span>${statusText ? `<span class="winner-card-status" data-status="${escape(w.status || "")}">${escape(statusText)}</span>` : ""}</div>`
      + `<h3>${escape(name)}</h3>`
      + (meta ? `<p class="winner-card-meta muted">${escape(meta)}</p>` : "")
      + `</div></div>`
      + (w.comment_text ? `<blockquote>${escape(w.comment_text)}</blockquote>` : "")
      + (linksHtml ? `<div class="winner-card-links">${linksHtml}</div>` : "")
      + (w.status_note ? `<p class="winner-card-note muted">${escape(w.status_note)}</p>` : "")
      + `${actions}</article>`;
  }
  function rulesSummary(r = {}) {
    const blLabels = {
      all_active: "Chặn người đã trúng",
      within_days: `Chặn trong ${Number(r.blacklist_days) || 30} ngày`,
      same_campaign: "Chặn cùng chiến dịch",
      off: "Không dùng Blacklist",
    };
    const kwMode = r.keyword_match_mode === "all" ? "đủ tất cả" : "ít nhất 1 từ";
    const parts = [
      r.dedupe_by_user !== false ? "Mỗi người 1 phiếu" : "Nhiều phiếu mỗi người",
      r.include_replies ? "Bao gồm phản hồi" : "Chỉ bình luận gốc",
      (r.required_keywords || []).length ? `Từ khóa: ${r.required_keywords.join(", ")} (${kwMode})` : "",
      r.min_tags > 0 ? `Tối thiểu ${r.min_tags} tag` : "",
      `Blacklist: ${blLabels[r.blacklist_mode || "off"] || r.blacklist_mode}`,
      r.date_from ? `Từ ${r.date_from}` : "",
      r.date_to ? `Đến ${r.date_to}` : "",
    ].filter(Boolean);
    return parts.join(" · ");
  }
  global.GiveawayUI = { escape, safeUrl, link, platformLabel, displayHandle, initialsOf, winnerCard, rulesSummary };
  if (typeof module !== "undefined" && module.exports) module.exports = global.GiveawayUI;
})(typeof window !== "undefined" ? window : globalThis);
