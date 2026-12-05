(async function () {
  "use strict";
  const $ = id => document.getElementById(id), UI = window.GiveawayUI;
  function formatSourceHost(url) {
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/^www\./i, "");
      if (host.includes("facebook.com") || host.includes("fb.com")) return { label: "Facebook", short: `${host}${u.pathname}` };
      if (host.includes("tiktok.com")) return { label: "TikTok", short: `${host}${u.pathname}` };
      return { label: host, short: `${host}${u.pathname}` };
    } catch (_) {
      return { label: "Liên kết", short: String(url || "") };
    }
  }
  try {
    const code = new URLSearchParams(location.search).get("code");
    if (!code) throw new Error("Thiếu mã quay thưởng. Hãy mở link chứng nhận được chia sẻ bởi ban tổ chức.");
    const draw = await window.GiveawaySupabase.createFromConfig().fetchPublicDrawByCode(code);
    if (!draw) throw new Error("Không tìm thấy kết quả. Mã không tồn tại, là quay nháp hoặc đợt quay đang riêng tư.");
    $("certificate-title").textContent = draw.title;
    const createdAt = new Date(draw.created_at).toLocaleString("vi-VN");
    $("certificate-status").innerHTML = `<span class="cert-verified-pill">✓ Đã xác thực</span><code class="cert-code-pill">${UI.escape(draw.draw_code)}</code><span class="cert-time">${UI.escape(createdAt)}</span>`;
    const ruleItems = UI.rulesSummary(draw.rules_snapshot).split(" · ").filter(Boolean);
    const rulesHtml = ruleItems.length
      ? `<div class="cert-rules">${ruleItems.map(item => `<span class="cert-rule-chip">${UI.escape(item)}</span>`).join("")}</div>`
      : "";
    const winners = Array.isArray(draw.winners) ? draw.winners : [];
    const winnersHtml = winners.length
      ? `<div class="winner-grid ${winners.length === 1 ? "winner-grid-single" : ""}">${winners.map(w => UI.winnerCard(w)).join("")}</div>`
      : '<p class="muted">Chưa có danh sách người trúng thưởng.</p>';
    const sources = (draw.source_posts || []).filter(p => UI.safeUrl(p?.url));
    const sourcesHtml = sources.length
      ? `<section class="cert-section"><h2 class="cert-section-title">Nguồn bài viết</h2><div class="cert-sources">${sources.map(p => {
          const safe = UI.safeUrl(p.url);
          const info = formatSourceHost(safe);
          return `<a class="cert-source-item" href="${UI.escape(safe)}" target="_blank" rel="noopener noreferrer"><span class="cert-source-badge">${UI.escape(info.label)}</span><span class="cert-source-url">${UI.escape(safe)}</span><span class="cert-source-cta">Mở bài viết ↗</span></a>`;
        }).join("")}</div></section>`
      : "";
    $("certificate-content").innerHTML = `<div class="stats cert-stats"><div class="stat"><strong>${Number(draw.total_comments)}</strong><span>Tổng bình luận</span></div><div class="stat"><strong>${Number(draw.eligible_entries)}</strong><span>Phiếu hợp lệ</span></div><div class="stat"><strong>${Number(draw.blacklisted_excluded)}</strong><span>Loại do Blacklist</span></div></div>${rulesHtml}<section class="cert-section"><h2 class="cert-section-title">Danh sách trúng thưởng</h2>${winnersHtml}</section>${sourcesHtml}`;
    $("certificate-downloads").hidden = false;
    document.querySelectorAll("[data-format]").forEach(button => button.addEventListener("click", async () => {
      const prev = button.textContent;
      button.disabled = true;
      button.textContent = "Đang tạo ảnh…";
      try {
        await window.GiveawayCertificate.download(draw, winners, button.dataset.format);
      } catch (error) {
        $("certificate-status").textContent = error.message;
      } finally {
        button.disabled = false;
        button.textContent = prev;
      }
    }));
  } catch (error) { $("certificate-status").textContent = error.message; }
})();
