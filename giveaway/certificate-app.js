(async function () {
  "use strict";
  const $ = id => document.getElementById(id), UI = window.GiveawayUI;
  try {
    const code = new URLSearchParams(location.search).get("code");
    if (!code) throw new Error("Thiếu mã quay thưởng. Hãy mở link chứng nhận được chia sẻ bởi ban tổ chức.");
    const draw = await window.GiveawaySupabase.createFromConfig().fetchPublicDrawByCode(code);
    if (!draw) throw new Error("Không tìm thấy kết quả. Mã không tồn tại, là quay nháp hoặc đợt quay đang riêng tư.");
    $("certificate-title").textContent = draw.title;
    $("certificate-status").textContent = `Kết quả quay thưởng đã được ghi nhận · ${draw.draw_code} · ${new Date(draw.created_at).toLocaleString("vi-VN")}`;
    $("certificate-content").innerHTML = `<div class="stats"><div class="stat"><strong>${Number(draw.total_comments)}</strong><span>Tổng bình luận</span></div><div class="stat"><strong>${Number(draw.eligible_entries)}</strong><span>Phiếu hợp lệ</span></div><div class="stat"><strong>${Number(draw.blacklisted_excluded)}</strong><span>Loại do Blacklist</span></div></div><p class="muted">${UI.escape(UI.rulesSummary(draw.rules_snapshot))}</p><div class="winner-grid">${draw.winners.map(w => UI.winnerCard(w)).join("")}</div><h2>Nguồn bài viết</h2>${(draw.source_posts || []).map(p => `<p>${UI.link(p.url, p.url)}</p>`).join("")}`;
    $("certificate-downloads").hidden = false;
    document.querySelectorAll("[data-format]").forEach(button => button.addEventListener("click", async () => {
      try { await window.GiveawayCertificate.download(draw, draw.winners, button.dataset.format); } catch (error) { $("certificate-status").textContent = error.message; }
    }));
  } catch (error) { $("certificate-status").textContent = error.message; }
})();
