(function (global) {
  "use strict";
  const escape = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  function safeUrl(value) { try { const url = new URL(value); return /^https?:$/.test(url.protocol) ? url.href : ""; } catch (_) { return ""; } }
  const link = (url, label) => safeUrl(url) ? `<a href="${escape(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${escape(label)} ↗</a>` : "";
  const statuses = { pending: "Chờ xác nhận", confirmed: "Đã xác nhận", disqualified: "Đã loại", promoted: "Được đôn lên" };
  function winnerCard(w, actions = "") {
    const commentTarget = w.comment_url || w.post_url;
    const commentLabel = w.comment_url && w.comment_url !== w.post_url ? "Xem bình luận" : "Bài viết gốc";
    return `<article class="winner-card ${w.status === "disqualified" ? "disqualified" : ""}"><div class="eyebrow">${w.role === "winner" ? "VỊ TRÍ" : "DỰ PHÒNG"} #${Number(w.rank_order)}</div><h3>${escape(w.display_name || w.username || w.user_key)}</h3><p class="muted">${escape(w.username ? `@${w.username}` : w.platform)} · ${escape(statuses[w.status] || w.status)}</p><blockquote>${escape(w.comment_text)}</blockquote><p>${link(commentTarget, commentLabel)} ${link(w.profile_url, "Mở Profile")}</p><p class="muted">${escape(w.status_note)}</p>${actions}</article>`;
  }
  function rulesSummary(r = {}) { return `${r.dedupe_by_user !== false ? "Mỗi người 1 phiếu" : "Nhiều phiếu mỗi người"} · ${r.include_replies ? "Có reply" : "Bình luận gốc"} · Từ khóa: ${(r.required_keywords || []).join(", ") || "không yêu cầu"} (${r.keyword_match_mode || "any"})${r.min_tags > 0 ? ` · Tối thiểu ${r.min_tags} tag` : ""} · Blacklist: ${r.blacklist_mode || "off"}${r.date_from ? ` · Từ ${r.date_from}` : ""}${r.date_to ? ` · Đến ${r.date_to}` : ""}`; }
  global.GiveawayUI = { escape, safeUrl, link, winnerCard, rulesSummary };
  if (typeof module !== "undefined" && module.exports) module.exports = global.GiveawayUI;
})(typeof window !== "undefined" ? window : globalThis);
