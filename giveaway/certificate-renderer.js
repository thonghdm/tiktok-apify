(function (global) {
  "use strict";
  function wrapText(ctx, text, x, y, width, lineHeight, maxLines) {
    const words = Array.from(String(text || "")); let line = "", lines = 0;
    for (let i = 0; i < words.length; i++) {
      if (words[i] === "\n" || ctx.measureText(line + words[i]).width > width) {
        const last = lines === maxLines - 1;
        ctx.fillText(last ? `${line.slice(0, -1)}…` : line, x, y + lines * lineHeight);
        lines++; if (last) return y + lines * lineHeight;
        line = words[i] === "\n" ? "" : words[i];
      } else line += words[i];
    }
    if (line) { ctx.fillText(line, x, y + lines * lineHeight); lines++; }
    return y + lines * lineHeight;
  }
  async function render(draw, winners, format = "post") {
    await document.fonts?.ready;
    const canvas = document.createElement("canvas"); canvas.width = 1080; canvas.height = format === "story" ? 1920 : 1080;
    const ctx = canvas.getContext("2d"), height = canvas.height;
    // Crisp Pure White & Iconic True Red editorial layout
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 1080, height);
    const headerGrad = ctx.createLinearGradient(0, 0, 1080, 340);
    headerGrad.addColorStop(0, "#c8102e"); headerGrad.addColorStop(1, "#990a21");
    ctx.fillStyle = headerGrad; ctx.fillRect(0, 0, 1080, 310);
    ctx.strokeStyle = "#e4e4e7"; ctx.lineWidth = 4; ctx.strokeRect(28, 28, 1024, height - 56);
    ctx.fillStyle = "#ffffffcc"; ctx.font = "bold 24px system-ui"; ctx.fillText(draw.is_dry_run ? "GIVEAWAY STUDIO · QUAY THỬ" : "GIVEAWAY STUDIO · KẾT QUẢ CHÍNH THỨC", 78, 104);
    ctx.fillStyle = "#ffffff"; ctx.font = "bold 56px system-ui";
    wrapText(ctx, draw.title, 78, 186, 924, 68, 2);
    let y = 382;
    ctx.fillStyle = "#c8102e"; ctx.font = "bold 30px system-ui";
    ctx.fillText(draw.draw_code, 78, y); y += 44;
    ctx.fillStyle = "#64646b"; ctx.font = "25px system-ui";
    ctx.fillText(`${draw.total_comments} bình luận · ${draw.eligible_entries} phiếu hợp lệ`, 78, y); y += 54;
    ctx.strokeStyle = "#e4e4e7"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(78, y - 22); ctx.lineTo(1002, y - 22); ctx.stroke();
    const active = winners.filter(w => w.role === "winner" && w.status !== "disqualified").sort((a,b) => a.rank_order - b.rank_order);
    const limit = Math.max(1, Math.min(format === "story" ? 7 : 3, Math.floor((height - 170 - y) / 172)));
    for (const w of active.slice(0, limit)) {
      ctx.fillStyle = "#f6f6f7"; ctx.fillRect(78, y - 34, 924, 144);
      ctx.fillStyle = "#c8102e"; ctx.fillRect(78, y - 34, 8, 144);
      ctx.fillStyle = "#c8102e"; ctx.font = "bold 32px system-ui";
      y = wrapText(ctx, `Vị trí #${w.rank_order}  ·  ${w.display_name || w.username || w.user_key}`, 108, y + 6, 870, 42, 1);
      ctx.fillStyle = "#111113"; ctx.font = "25px system-ui";
      y = wrapText(ctx, w.comment_text || "", 108, y + 10, 870, 34, 2) + 54;
    }
    if (active.length > limit) { ctx.fillStyle = "#c8102e"; ctx.font = "bold 25px system-ui"; ctx.fillText(`+ ${active.length - limit} vị trí khác · xem đầy đủ trên link chứng nhận`, 78, y); }
    ctx.fillStyle = "#64646b"; ctx.font = "22px system-ui"; ctx.fillText(new Date(draw.created_at).toLocaleString("vi-VN"), 78, height - 76);
    return canvas;
  }
  async function download(draw, winners, format) {
    const canvas = await render(draw, winners, format);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Không xuất được ảnh chứng nhận.");
    global.GiveawayExport.download(blob, `${draw.draw_code}-${format}.png`);
  }
  const api = { wrapText, render, download };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.GiveawayCertificate = api;
})(typeof window !== "undefined" ? window : globalThis);
