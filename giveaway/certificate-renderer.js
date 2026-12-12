(function (global) {
  "use strict";
  const FONT = '"Be Vietnam Pro", system-ui, -apple-system, BlinkMacSystemFont, sans-serif';

  function roundRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function measureLines(ctx, text, maxWidth, maxLines) {
    const raw = String(text || "").replace(/\r\n/g, "\n").trim();
    if (!raw) return [];
    const out = [];
    const paragraphs = raw.split("\n");
    for (let p = 0; p < paragraphs.length; p++) {
      const words = paragraphs[p].split(/(\s+)/);
      let line = "";
      for (let i = 0; i < words.length; i++) {
        const piece = words[i];
        if (!piece) continue;
        if (ctx.measureText(line + piece).width <= maxWidth) {
          line += piece;
          continue;
        }
        if (line.trim()) {
          out.push(line.trimEnd());
          if (out.length === maxLines) {
            out[maxLines - 1] = truncateLine(ctx, out[maxLines - 1], maxWidth);
            return out;
          }
          line = piece.trimStart();
        } else {
          // Single long token wider than maxWidth: break by character
          let chunk = "";
          for (const ch of Array.from(piece)) {
            if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
              out.push(chunk);
              if (out.length === maxLines) {
                out[maxLines - 1] = truncateLine(ctx, out[maxLines - 1], maxWidth);
                return out;
              }
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          line = chunk;
        }
      }
      if (line.trim()) {
        out.push(line.trimEnd());
        if (out.length === maxLines) {
          if (p < paragraphs.length - 1) out[maxLines - 1] = truncateLine(ctx, out[maxLines - 1], maxWidth);
          return out;
        }
      }
    }
    return out;
  }

  function truncateLine(ctx, text, maxWidth) {
    let s = String(text || "").trimEnd();
    while (s.length > 1 && ctx.measureText(`${s}…`).width > maxWidth) s = s.slice(0, -1);
    return `${s}…`;
  }

  function wrapText(ctx, text, x, y, width, lineHeight, maxLines) {
    const lines = measureLines(ctx, text, width, maxLines);
    lines.forEach((line, idx) => ctx.fillText(line, x, y + idx * lineHeight));
    return y + lines.length * lineHeight;
  }

  function displayHandle(entry = {}) {
    if (global.GiveawayUI?.displayHandle) return global.GiveawayUI.displayHandle(entry);
    if (entry?.platform === "facebook") return "";
    const raw = String(entry?.username || "").trim().replace(/^@+/, "");
    return raw ? `@${raw}` : "";
  }

  function initialsOf(name) {
    if (global.GiveawayUI?.initialsOf) return global.GiveawayUI.initialsOf(name);
    const text = String(name || "").trim();
    return text ? text.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase() : "✦";
  }

  function loadCorsImage(url, timeoutMs = 2800) {
    const safe = global.GiveawayUI?.safeUrl ? global.GiveawayUI.safeUrl(url) : (/^https?:\/\//i.test(String(url || "")) ? String(url) : "");
    if (!safe || typeof Image === "undefined") return Promise.resolve(null);
    return new Promise(resolve => {
      const img = new Image();
      let settled = false;
      const done = val => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      img.crossOrigin = "anonymous";
      img.referrerPolicy = "no-referrer";
      img.onload = () => done(img.naturalWidth > 0 ? img : null);
      img.onerror = () => done(null);
      img.src = safe;
    });
  }

  function drawAvatar(ctx, cx, cy, r, img, initials) {
    ctx.save();
    // Outer soft crimson ring
    ctx.beginPath();
    ctx.arc(cx, cy, r + 5, 0, Math.PI * 2);
    ctx.fillStyle = "#fde8eb";
    ctx.fill();

    // Inner white crisp ring
    ctx.beginPath();
    ctx.arc(cx, cy, r + 2, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    // Clip circular avatar
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    if (img) {
      const scale = Math.max((r * 2) / img.naturalWidth, (r * 2) / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      ctx.drawImage(img, cx - dw / 2, cy - dh / 2, dw, dh);
    } else {
      const grad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
      grad.addColorStop(0, "#d91c3a");
      grad.addColorStop(1, "#8f0a20");
      ctx.fillStyle = grad;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      ctx.fillStyle = "#ffffff";
      ctx.font = `800 ${Math.round(r * 0.72)}px ${FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(initials, cx, cy + 2);
    }
    ctx.restore();
  }

  function drawPill(ctx, text, cx, cy, opts = {}) {
    const {
      font = `700 22px ${FONT}`,
      fill = "#c8102e",
      stroke = "",
      color = "#ffffff",
      padX = 24,
      height = 42,
    } = opts;
    ctx.save();
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + padX * 2;
    const x = cx - w / 2;
    const y = cy - height / 2;
    roundRect(ctx, x, y, w, height, height / 2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, cx, cy + 1);
    ctx.restore();
    return w;
  }

  async function render(draw, winners, format = "post") {
    await document.fonts?.ready;
    const isStory = format === "story";
    const W = 1080;
    const H = isStory ? 1920 : 1080;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    const active = (winners || [])
      .filter(w => w.role === "winner" && w.status !== "disqualified")
      .sort((a, b) => a.rank_order - b.rank_order);
    const maxCards = isStory ? 6 : 3;
    const shown = active.slice(0, maxCards);

    // Preload CORS-safe avatars in parallel (gracefully falls back to monogram if blocked)
    const avatarImages = await Promise.all(shown.map(w => loadCorsImage(w.avatar_url)));

    // 1. Clean soft background
    ctx.fillStyle = "#f5f5f7";
    ctx.fillRect(0, 0, W, H);

    // 2. Editorial True Red Hero Header
    const heroH = isStory ? 460 : 316;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, heroH);
    ctx.clip();

    const heroGrad = ctx.createLinearGradient(0, 0, W, heroH);
    heroGrad.addColorStop(0, "#d41333");
    heroGrad.addColorStop(0.55, "#b80e2a");
    heroGrad.addColorStop(1, "#7f081c");
    ctx.fillStyle = heroGrad;
    ctx.fillRect(0, 0, W, heroH);

    // Subtle radial light accents
    const glow1 = ctx.createRadialGradient(W * 0.88, heroH * 0.18, 20, W * 0.88, heroH * 0.18, 360);
    glow1.addColorStop(0, "rgba(255, 255, 255, 0.16)");
    glow1.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = glow1;
    ctx.fillRect(0, 0, W, heroH);

    const glow2 = ctx.createRadialGradient(W * 0.12, heroH * 0.9, 10, W * 0.12, heroH * 0.9, 300);
    glow2.addColorStop(0, "rgba(255, 255, 255, 0.10)");
    glow2.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = glow2;
    ctx.fillRect(0, 0, W, heroH);
    ctx.restore();

    // Header badge, Title & Draw Code
    const badgeLabel = draw.is_dry_run
      ? "✦  GIVEAWAY STUDIO · QUAY THỬ"
      : "✦  GIVEAWAY STUDIO · KẾT QUẢ CHÍNH THỨC";
    drawPill(ctx, badgeLabel, W / 2, isStory ? 96 : 64, {
      font: `700 20px ${FONT}`,
      fill: "rgba(255, 255, 255, 0.16)",
      stroke: "rgba(255, 255, 255, 0.28)",
      color: "#ffffff",
      padX: 24,
      height: 40,
    });

    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const titleText = String(draw.title || "Kết quả quay thưởng").trim();
    const titleSize = titleText.length > 26 ? (isStory ? 48 : 42) : (isStory ? 62 : 52);
    ctx.font = `800 ${titleSize}px ${FONT}`;
    const titleLines = measureLines(ctx, titleText, 900, 2);
    const titleLineH = Math.round(titleSize * 1.18);
    const titleCenterY = isStory ? 236 : 154;
    const firstLineY = titleCenterY - ((titleLines.length - 1) * titleLineH) / 2;
    titleLines.forEach((line, idx) => ctx.fillText(line, W / 2, firstLineY + idx * titleLineH));
    ctx.restore();

    drawPill(ctx, String(draw.draw_code || ""), W / 2, isStory ? 348 : 228, {
      font: `700 21px ${FONT}`,
      fill: "rgba(17, 17, 19, 0.24)",
      stroke: "rgba(255, 255, 255, 0.24)",
      color: "#ffffff",
      padX: 22,
      height: 38,
    });

    // 3. Floating Stats Strip
    const statsW = 920;
    const statsH = 112;
    const statsX = (W - statsW) / 2;
    const statsY = heroH - 56;
    ctx.save();
    ctx.shadowColor = "rgba(17, 17, 19, 0.10)";
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;
    roundRect(ctx, statsX, statsY, statsW, statsH, 22);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundRect(ctx, statsX, statsY, statsW, statsH, 22);
    ctx.strokeStyle = "#e4e4e7";
    ctx.lineWidth = 2;
    ctx.stroke();

    const statCols = [
      { value: String(Number(draw.total_comments) || 0), label: "Tổng bình luận", accent: "#111113" },
      { value: String(Number(draw.eligible_entries) || 0), label: "Phiếu hợp lệ", accent: "#111113" },
      { value: String(active.length), label: "Người trúng thưởng", accent: "#c8102e" },
    ];
    const colW = statsW / 3;
    statCols.forEach((col, i) => {
      const cx = statsX + colW * i + colW / 2;
      if (i > 0) {
        ctx.strokeStyle = "#ececef";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(statsX + colW * i, statsY + 24);
        ctx.lineTo(statsX + colW * i, statsY + statsH - 24);
        ctx.stroke();
      }
      ctx.fillStyle = col.accent;
      ctx.font = `800 36px ${FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(col.value, cx, statsY + 42);
      ctx.fillStyle = "#64646b";
      ctx.font = `600 18px ${FONT}`;
      ctx.fillText(col.label, cx, statsY + 82);
    });
    ctx.restore();

    // 4. Winners Section
    const bodyTop = statsY + statsH + (isStory ? 54 : 30);
    const footerY = H - (isStory ? 96 : 74);
    const bodyBottom = footerY - (isStory ? 44 : 26);

    if (shown.length === 1) {
      // Spotlight Card for single winner
      const w = shown[0];
      const name = w.display_name || w.username || w.user_key;
      const handle = displayHandle(w);
      const cardW = 920;
      const cardH = Math.min(bodyBottom - bodyTop, isStory ? 840 : 532);
      const cardX = (W - cardW) / 2;
      const cardY = bodyTop + Math.max(0, (bodyBottom - bodyTop - cardH) / 2);

      ctx.save();
      ctx.shadowColor = "rgba(17, 17, 19, 0.08)";
      ctx.shadowBlur = 32;
      ctx.shadowOffsetY = 12;
      roundRect(ctx, cardX, cardY, cardW, cardH, 28);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.restore();

      ctx.save();
      roundRect(ctx, cardX, cardY, cardW, cardH, 28);
      ctx.clip();
      ctx.fillStyle = "#c8102e";
      ctx.fillRect(cardX, cardY, cardW, 8);
      ctx.restore();

      ctx.save();
      roundRect(ctx, cardX, cardY, cardW, cardH, 28);
      ctx.strokeStyle = "#e4e4e7";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();

      const avatarR = isStory ? 92 : 68;
      const avatarY = cardY + (isStory ? 148 : 112);
      drawAvatar(ctx, W / 2, avatarY, avatarR, avatarImages[0], initialsOf(name));

      const rankY = avatarY + avatarR + (isStory ? 50 : 38);
      drawPill(ctx, `🏆  VỊ TRÍ #${Number(w.rank_order) || 1}`, W / 2, rankY, {
        font: `800 22px ${FONT}`,
        fill: "#c8102e",
        color: "#ffffff",
        padX: 26,
        height: 44,
      });

      ctx.save();
      ctx.fillStyle = "#111113";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const nameSize = name.length > 22 ? (isStory ? 42 : 36) : (isStory ? 50 : 44);
      ctx.font = `800 ${nameSize}px ${FONT}`;
      const nameLines = measureLines(ctx, name, 800, 1);
      const nameY = rankY + (isStory ? 68 : 54);
      ctx.fillText(nameLines[0] || name, W / 2, nameY);
      ctx.restore();

      let nextY = nameY + (isStory ? 44 : 36);
      if (handle) {
        drawPill(ctx, handle, W / 2, nextY + 6, {
          font: `600 22px ${FONT}`,
          fill: "#f4f4f5",
          color: "#52525b",
          padX: 20,
          height: 38,
        });
        nextY += isStory ? 52 : 44;
      } else {
        nextY += isStory ? 14 : 8;
      }

      if (w.comment_text) {
        const quoteX = cardX + 56;
        const quoteW = cardW - 112;
        const maxQuoteLines = isStory ? 4 : 3;
        ctx.save();
        ctx.font = `500 ${isStory ? 28 : 25}px ${FONT}`;
        const qLines = measureLines(ctx, w.comment_text, quoteW - 64, maxQuoteLines);
        const qLineH = isStory ? 40 : 35;
        const quoteH = Math.max(76, qLines.length * qLineH + 38);
        const quoteY = Math.min(nextY + 10, cardY + cardH - quoteH - 36);

        roundRect(ctx, quoteX, quoteY, quoteW, quoteH, 16);
        ctx.fillStyle = "#f7f7f9";
        ctx.fill();
        ctx.save();
        roundRect(ctx, quoteX, quoteY, quoteW, quoteH, 16);
        ctx.clip();
        ctx.fillStyle = "#c8102e";
        ctx.fillRect(quoteX, quoteY, 7, quoteH);
        ctx.restore();

        ctx.fillStyle = "#27272a";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        const qStart = quoteY + quoteH / 2 - ((qLines.length - 1) * qLineH) / 2;
        qLines.forEach((line, idx) => ctx.fillText(line, quoteX + 34, qStart + idx * qLineH));
        ctx.restore();
      }
    } else if (shown.length > 1) {
      // Multi-winner clean stacked cards
      const gap = isStory ? 22 : 16;
      const extraSpace = active.length > maxCards ? 52 : 0;
      const availH = bodyBottom - bodyTop - extraSpace;
      const cardH = Math.min(isStory ? 174 : 162, Math.floor((availH - gap * (shown.length - 1)) / shown.length));
      const totalH = cardH * shown.length + gap * (shown.length - 1) + extraSpace;
      let y = bodyTop + Math.max(0, (bodyBottom - bodyTop - totalH) / 2);
      const cardW = 920;
      const cardX = (W - cardW) / 2;

      shown.forEach((w, idx) => {
        const name = w.display_name || w.username || w.user_key;
        const handle = displayHandle(w);

        ctx.save();
        ctx.shadowColor = "rgba(17, 17, 19, 0.06)";
        ctx.shadowBlur = 20;
        ctx.shadowOffsetY = 6;
        roundRect(ctx, cardX, y, cardW, cardH, 22);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.restore();

        ctx.save();
        roundRect(ctx, cardX, y, cardW, cardH, 22);
        ctx.clip();
        ctx.fillStyle = "#c8102e";
        ctx.fillRect(cardX, y, 8, cardH);
        ctx.restore();

        ctx.save();
        roundRect(ctx, cardX, y, cardW, cardH, 22);
        ctx.strokeStyle = "#e4e4e7";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();

        // Avatar + mini rank badge
        const avatarR = Math.min(42, Math.floor(cardH * 0.27));
        const avatarCx = cardX + 28 + avatarR + 8;
        const avatarCy = y + cardH / 2;
        drawAvatar(ctx, avatarCx, avatarCy, avatarR, avatarImages[idx], initialsOf(name));

        // Rank badge circle on bottom-right of avatar
        const bx = avatarCx + avatarR * 0.72;
        const by = avatarCy + avatarR * 0.72;
        ctx.save();
        ctx.beginPath();
        ctx.arc(bx, by, 18, 0, Math.PI * 2);
        ctx.fillStyle = "#c8102e";
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.font = `800 16px ${FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(`#${Number(w.rank_order) || idx + 1}`, bx, by + 1);
        ctx.restore();

        // Text column
        const textX = avatarCx + avatarR + 28;
        const textW = cardX + cardW - textX - 28;
        ctx.save();
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";

        const topRowY = w.comment_text ? y + cardH * 0.33 : y + cardH * 0.5;
        ctx.fillStyle = "#111113";
        ctx.font = `800 30px ${FONT}`;
        const nameMaxW = handle ? textW - 220 : textW;
        const displayName = measureLines(ctx, name, nameMaxW, 1)[0] || name;
        ctx.fillText(displayName, textX, topRowY);

        if (handle) {
          const nameW = ctx.measureText(displayName).width;
          ctx.fillStyle = "#64646b";
          ctx.font = `600 22px ${FONT}`;
          const handleFit = measureLines(ctx, handle, Math.max(120, textW - nameW - 14), 1)[0] || handle;
          ctx.fillText(handleFit, textX + nameW + 14, topRowY + 1);
        }

        if (w.comment_text) {
          ctx.fillStyle = "#52525b";
          ctx.font = `500 22px ${FONT}`;
          const cLines = measureLines(ctx, w.comment_text, textW, 2);
          const cLineH = 29;
          const cStartY = y + cardH * 0.68 - ((cLines.length - 1) * cLineH) / 2;
          cLines.forEach((line, i) => ctx.fillText(line, textX, cStartY + i * cLineH));
        }
        ctx.restore();

        y += cardH + gap;
      });

      if (active.length > maxCards) {
        drawPill(ctx, `+ ${active.length - maxCards} vị trí khác · xem đầy đủ trên link chứng nhận`, W / 2, y + 18, {
          font: `700 21px ${FONT}`,
          fill: "#fef2f2",
          stroke: "#f5c2c7",
          color: "#c8102e",
          padX: 24,
          height: 40,
        });
      }
    }

    // 5. Verification Footer
    ctx.save();
    ctx.strokeStyle = "#e4e4e7";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(80, footerY - 26);
    ctx.lineTo(W - 80, footerY - 26);
    ctx.stroke();

    ctx.fillStyle = "#64646b";
    ctx.font = `600 21px ${FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("✓  Kết quả quay thưởng minh bạch · Giveaway Studio", 80, footerY + 8);

    ctx.textAlign = "right";
    ctx.fillText(new Date(draw.created_at).toLocaleString("vi-VN"), W - 80, footerY + 8);
    ctx.restore();

    return canvas;
  }

  function downloadBlob(blob, filename) {
    if (global.GiveawayExport?.download) {
      global.GiveawayExport.download(blob, filename);
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function download(draw, winners, format) {
    const canvas = await render(draw, winners, format);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Không xuất được ảnh chứng nhận.");
    downloadBlob(blob, `${draw.draw_code}-${format}.png`);
  }

  const api = { wrapText, render, download };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.GiveawayCertificate = api;
})(typeof window !== "undefined" ? window : globalThis);
