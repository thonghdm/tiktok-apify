/**
 * Browser-side Excel (.xlsx) generator using ExcelJS.
 * Produces a 2-sheet styled report (Tong Hop Kenh + Chi Tiet Posts) with formulas & hyperlinks
 * for TikTok, Facebook Posts, and Facebook Reels.
 */
(function (global) {
  "use strict";

  const THIN_BORDER = {
    top: { style: "thin", color: { argb: "FFCBD5E1" } },
    left: { style: "thin", color: { argb: "FFCBD5E1" } },
    bottom: { style: "thin", color: { argb: "FFCBD5E1" } },
    right: { style: "thin", color: { argb: "FFCBD5E1" } },
  };

  function safeText(val) {
    const s = val === null || val === undefined ? "" : String(val);
    if (s && (s[0] === "=" || s[0] === "+" || s[0] === "-")) {
      return "'" + s;
    }
    return s;
  }

  function formatDmy(isoStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoStr || "").trim());
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoStr || "");
  }

  function colLetter(n) {
    let s = "";
    let num = n;
    while (num > 0) {
      const rem = (num - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      num = Math.floor((num - 1) / 26);
    }
    return s;
  }

  function solidFill(hex) {
    return { type: "pattern", pattern: "solid", fgColor: { argb: "FF" + hex } };
  }

  function styleHeaderRow(ws, rowIdx, headers) {
    const row = ws.getRow(rowIdx);
    row.height = 26;
    headers.forEach((h, i) => {
      const cell = row.getCell(i + 1);
      cell.value = h;
      cell.fill = solidFill("0F3460");
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
      cell.alignment = { horizontal: "center", vertical: "center", wrapText: true };
      cell.border = THIN_BORDER;
    });
  }

  function resolvePlatformMeta(platform) {
    if (global.TikTokApify && typeof global.TikTokApify.getPlatformConfig === "function") {
      return global.TikTokApify.getPlatformConfig(platform);
    }
    if (platform === "facebook_posts") {
      return { id: "facebook_posts", label: "Facebook Posts", filePrefix: "facebook_posts", displayPrefix: "" };
    }
    if (platform === "facebook_reels") {
      return { id: "facebook_reels", label: "Facebook Reels", filePrefix: "facebook_reels", displayPrefix: "" };
    }
    return { id: "tiktok", label: "TikTok", filePrefix: "tiktok", displayPrefix: "@" };
  }

  async function downloadExcelReport(auditResult) {
    if (!global.ExcelJS) {
      throw new Error("Thư viện ExcelJS chưa tải xong. Vui lòng kiểm tra kết nối mạng và thử lại.");
    }

    const platform = auditResult.platform || "tiktok";
    const pCfg = resolvePlatformMeta(platform);
    const isFb = platform === "facebook_posts" || platform === "facebook_reels";
    const isFbPosts = platform === "facebook_posts";

    const wb = new global.ExcelJS.Workbook();
    wb.creator = "TikTok & Facebook Interaction Tracker";
    wb.created = new Date();

    const channels = auditResult.channel_summaries || [];
    const posts = auditResult.posts || [];
    const totals = auditResult.totals || {};
    const startDate = auditResult.start_date || "";
    const endDate = auditResult.end_date || "";
    const checkedAt = auditResult.checked_at || "";

    const fmtChannel = (ch) =>
      pCfg.displayPrefix ? `${pCfg.displayPrefix}${ch || ""}` : String(ch || "");

    // ── Sheet 1: Tổng hợp theo kênh ──────────────────────────────────────────
    const ws1 = wb.addWorksheet("Tong Hop Kenh", {
      views: [{ state: "frozen", ySplit: 5 }],
    });

    const s1Headers = [
      "STT",
      isFb ? "Fanpage / Profile" : "Kênh TikTok",
      "Trạng thái",
      "Followers",
      "Số bài",
      "Tổng Views",
      "Tổng Likes",
      "Tổng Comments",
      "Tổng Shares",
      "Tổng Saves",
      "Tổng tương tác",
      "TB Views / Bài",
      "Eng Rate (%)",
      isFbPosts ? "Top Post (TT)" : "Top Post Views",
      "Link Top Post",
      "Ghi chú",
    ];
    const nCols1 = s1Headers.length;

    // Banner
    ws1.mergeCells(1, 1, 1, nCols1);
    const bRow = ws1.getRow(1);
    bRow.height = 30;
    const bCell = ws1.getCell(1, 1);
    bCell.value = `BÁO CÁO KIỂM TRA TƯƠNG TÁC ${pCfg.label.toUpperCase()}`;
    bCell.fill = solidFill("1A1A2E");
    bCell.font = { name: "Calibri", size: 14, bold: true, color: { argb: "FFFFFFFF" } };
    bCell.alignment = { horizontal: "center", vertical: "center" };

    const metricHeadline = isFbPosts
      ? `${Number(totals.total_posts || posts.length).toLocaleString("en-US")} bài  |  ${Number(totals.total_interactions || 0).toLocaleString("en-US")} tương tác  |  ${Number(totals.total_views || 0).toLocaleString("en-US")} views`
      : `${Number(totals.total_posts || posts.length).toLocaleString("en-US")} bài  |  ${Number(totals.total_views || 0).toLocaleString("en-US")} views`;

    const metaRows = [
      [
        "Khoảng ngày đăng:",
        `${formatDmy(startDate)} → ${formatDmy(endDate)}  (${pCfg.label})`,
        "Thời điểm kiểm tra:",
        checkedAt,
      ],
      [
        isFb ? "Số Page kiểm tra:" : "Số kênh kiểm tra:",
        `${totals.total_channels || channels.length} (OK: ${totals.succeeded_channels || 0}, Trống: ${totals.empty_channels || 0}, Lỗi: ${totals.failed_channels || 0})`,
        isFbPosts ? "Tổng bài / Tương tác:" : "Tổng số bài / Views:",
        metricHeadline,
      ],
    ];

    metaRows.forEach((m, idx) => {
      const r = idx + 2;
      ws1.getRow(r).height = 20;
      ws1.mergeCells(r, 1, r, 2);
      ws1.mergeCells(r, 3, r, 6);
      ws1.mergeCells(r, 7, r, 8);
      ws1.mergeCells(r, 9, r, nCols1);

      const pairs = [
        [1, m[0], true],
        [3, m[1], false],
        [7, m[2], true],
        [9, m[3], false],
      ];
      for (const [col, text, isLabel] of pairs) {
        const c = ws1.getCell(r, col);
        c.value = text;
        c.font = {
          name: "Calibri",
          size: 10,
          bold: isLabel,
          color: { argb: isLabel ? "FF1E293B" : "FF0F172A" },
        };
        c.alignment = { horizontal: "left", vertical: "center" };
      }
      for (let col = 1; col <= nCols1; col++) {
        const c = ws1.getCell(r, col);
        c.fill = solidFill("EEF2F7");
        c.border = THIN_BORDER;
      }
    });

    const hdrRow1 = 5;
    styleHeaderRow(ws1, hdrRow1, s1Headers);

    const dataStart1 = hdrRow1 + 1;
    channels.forEach((ch, i) => {
      const idx = i + 1;
      const r = dataStart1 + i;
      const row = ws1.getRow(r);
      row.height = 21;

      const status = ch.status || "";
      const statusLabel =
        status === "OK" ? "OK" : status === "No posts" ? "Không có bài" : status === "Error" ? "Lỗi" : status;
      const topUrl = ch.top_post_url || "";
      const totalInteractions =
        ch.total_interactions !== undefined
          ? ch.total_interactions
          : (ch.total_likes || 0) + (ch.total_comments || 0) + (ch.total_shares || 0) + (ch.total_saves || 0);
      const topMetric = isFbPosts ? ch.top_post_interactions || 0 : ch.top_post_views || 0;

      const noteText =
        ch.error ||
        (ch.hit_post_limit
          ? `Chạm giới hạn ${ch.max_posts_limit || ch.posts_count} bài — có thể chưa lấy hết bài cũ hơn`
          : "");

      const vals = [
        idx,
        safeText(fmtChannel(ch.channel)),
        statusLabel,
        ch.followers !== null && ch.followers !== undefined ? ch.followers : "",
        ch.posts_count || 0,
        ch.total_views || 0,
        ch.total_likes || 0,
        ch.total_comments || 0,
        ch.total_shares || 0,
        ch.total_saves || 0,
        totalInteractions,
        ch.avg_views || 0,
        ch.eng_rate !== null && ch.eng_rate !== undefined ? ch.eng_rate : "",
        topMetric,
        topUrl ? { text: isFb ? "Mở bài viết" : "Mở video", hyperlink: topUrl } : "",
        safeText(noteText),
      ];

      const isEven = idx % 2 === 0;
      vals.forEach((val, ci0) => {
        const ci = ci0 + 1;
        const c = row.getCell(ci);
        c.value = val;
        c.font = { name: "Calibri", size: 10, color: { argb: "FF0F172A" } };
        c.border = THIN_BORDER;
        if (isEven) c.fill = solidFill("F8FAFC");

        if (ci === 1) {
          c.alignment = { horizontal: "center", vertical: "center" };
        } else if (ci === 3) {
          c.alignment = { horizontal: "center", vertical: "center" };
          c.fill = solidFill(status === "OK" ? "DCFCE7" : status === "No posts" ? "FEF3C7" : "FEE2E2");
        } else if ([4, 5, 6, 7, 8, 9, 10, 11, 12, 14].includes(ci)) {
          c.alignment = { horizontal: "right", vertical: "center" };
          if (typeof val === "number") c.numFmt = "#,##0";
        } else if (ci === 13) {
          c.alignment = { horizontal: "right", vertical: "center" };
          if (typeof val === "number") c.numFmt = "0.00";
        } else if (ci === 15 && topUrl) {
          c.font = { name: "Calibri", size: 10, color: { argb: "FF2563EB" }, underline: true };
          c.alignment = { horizontal: "center", vertical: "center" };
        } else {
          c.alignment = { horizontal: "left", vertical: "center" };
        }
      });
    });

    if (channels.length > 0) {
      const dataEnd1 = dataStart1 + channels.length - 1;
      const totR = dataEnd1 + 1;
      const tRow = ws1.getRow(totR);
      tRow.height = 24;

      tRow.getCell(1).value = "";
      tRow.getCell(2).value = "TỔNG CỘNG";
      tRow.getCell(3).value = `${channels.length} ${isFb ? "page" : "kênh"}`;

      for (const ci of [4, 5, 6, 7, 8, 9, 10, 11]) {
        const col = colLetter(ci);
        const c = tRow.getCell(ci);
        c.value = { formula: `SUM(${col}${dataStart1}:${col}${dataEnd1})` };
        c.numFmt = "#,##0";
        c.alignment = { horizontal: "right", vertical: "center" };
      }

      const cAvg = tRow.getCell(12);
      cAvg.value = { formula: `IF(E${totR}>0,ROUND(F${totR}/E${totR},0),0)` };
      cAvg.numFmt = "#,##0";
      cAvg.alignment = { horizontal: "right", vertical: "center" };

      const cEng = tRow.getCell(13);
      cEng.value = { formula: `IF(F${totR}>0,ROUND((G${totR}+H${totR}+I${totR}+J${totR})/F${totR}*100,2),0)` };
      cEng.numFmt = "0.00";
      cEng.alignment = { horizontal: "right", vertical: "center" };

      const cMax = tRow.getCell(14);
      cMax.value = { formula: `MAX(N${dataStart1}:N${dataEnd1})` };
      cMax.numFmt = "#,##0";
      cMax.alignment = { horizontal: "right", vertical: "center" };

      for (let ci = 1; ci <= nCols1; ci++) {
        const c = tRow.getCell(ci);
        c.fill = solidFill("E2E8F0");
        c.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF0F172A" } };
        c.border = THIN_BORDER;
      }

      ws1.autoFilter = `A${hdrRow1}:${colLetter(nCols1)}${dataEnd1}`;
    }

    const s1Widths = [6, 24, 15, 13, 10, 15, 13, 15, 13, 13, 16, 15, 13, 15, 15, 32];
    s1Widths.forEach((w, i) => {
      ws1.getColumn(i + 1).width = w;
    });

    // ── Sheet 2: Chi tiết từng Post ──────────────────────────────────────────
    const ws2 = wb.addWorksheet("Chi Tiet Posts", {
      views: [{ state: "frozen", ySplit: 1 }],
    });

    const s2Headers = [
      "STT",
      isFb ? "Fanpage / Profile" : "Kênh TikTok",
      "Ngày đăng",
      "Thời điểm kiểm tra",
      "Nội dung / Caption",
      "Views",
      "Likes",
      "Comments",
      "Shares",
      "Saves",
      "Tổng tương tác",
      "Eng Rate (%)",
      "Thời lượng (s)",
      "Nhạc / Sound",
      "Hashtags",
      isFb ? "Link Bài viết" : "Link Video",
    ];
    const nCols2 = s2Headers.length;
    styleHeaderRow(ws2, 1, s2Headers);

    posts.forEach((p, i) => {
      const idx = i + 1;
      const r = idx + 1;
      const row = ws2.getRow(r);
      row.height = 24;
      const url = p.url || "";
      const totalInteractions =
        p.total_interactions !== undefined
          ? p.total_interactions
          : (p.likes || 0) + (p.comments || 0) + (p.shares || 0) + (p.saves || 0);

      const vals = [
        idx,
        safeText(fmtChannel(p.channel)),
        formatDmy(p.date || ""),
        p.checked_at || checkedAt,
        safeText(p.title || ""),
        isFbPosts && p.has_views === false ? "" : p.views || 0,
        p.likes || 0,
        p.comments || 0,
        p.shares || 0,
        p.saves || 0,
        totalInteractions,
        p.eng_rate !== null && p.eng_rate !== undefined ? p.eng_rate : "",
        p.duration || 0,
        safeText(p.sound || ""),
        safeText(p.hashtags || ""),
        url ? { text: isFb ? "Mở Facebook" : "Mở TikTok", hyperlink: url } : "",
      ];

      const isEven = idx % 2 === 0;
      vals.forEach((val, ci0) => {
        const ci = ci0 + 1;
        const c = row.getCell(ci);
        c.value = val;
        c.font = { name: "Calibri", size: 10, color: { argb: "FF0F172A" } };
        c.border = THIN_BORDER;
        if (isEven) c.fill = solidFill("F8FAFC");

        if ([1, 3, 4].includes(ci)) {
          c.alignment = { horizontal: "center", vertical: "center" };
        } else if (ci === 5) {
          c.alignment = { horizontal: "left", vertical: "center", wrapText: true };
        } else if ([6, 7, 8, 9, 10, 11, 13].includes(ci)) {
          c.alignment = { horizontal: "right", vertical: "center" };
          if (typeof val === "number") c.numFmt = "#,##0";
        } else if (ci === 12) {
          c.alignment = { horizontal: "right", vertical: "center" };
          if (typeof val === "number") c.numFmt = "0.00";
        } else if (ci === 16 && url) {
          c.font = { name: "Calibri", size: 10, color: { argb: "FF2563EB" }, underline: true };
          c.alignment = { horizontal: "center", vertical: "center" };
        } else {
          c.alignment = { horizontal: "left", vertical: "center" };
        }
      });
    });

    if (posts.length > 0) {
      ws2.autoFilter = `A1:${colLetter(nCols2)}${posts.length + 1}`;
    }

    const s2Widths = [6, 22, 13, 20, 46, 14, 12, 13, 12, 12, 16, 13, 14, 24, 28, 15];
    s2Widths.forEach((w, i) => {
      ws2.getColumn(i + 1).width = w;
    });

    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
    const filename = `${pCfg.filePrefix}_report_${startDate}_to_${endDate}_${stamp}.xlsx`;

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function cellToText(val) {
    if (val === null || val === undefined) return "";
    if (typeof val === "object") {
      if (typeof val.text === "string") return val.text.trim();
      if (Array.isArray(val.richText)) {
        return val.richText.map((r) => r.text || "").join("").trim();
      }
      if (val.result !== undefined && val.result !== null) return String(val.result).trim();
    }
    return String(val).trim();
  }

  function normalizeProvider(rawProvider, rawToken) {
    const p = String(rawProvider || "")
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, "");
    if (p.includes("scrappa")) return "scrappa";
    if (p.includes("apify")) return "apify";
    const tk = String(rawToken || "").trim();
    if (/^apify_api_/i.test(tk)) return "apify";
    return p || "apify";
  }

  function isPlaceholderToken(tk) {
    const s = String(tk || "").trim();
    if (!s || s.length < 8) return true;
    if (/^(?:apify_api_|scrappa_)([xy])\1+$/i.test(s)) return true;
    if (/^(your_|example|demo|placeholder)/i.test(s)) return true;
    if (/x{6,}/i.test(s)) return true;
    return false;
  }

  function parseRowsToKeys(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const headerRow = rows[0].map((c) =>
      String(c || "")
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[\s-]+/g, "_")
    );

    let providerIdx = -1;
    let tokenIdx = -1;
    let labelIdx = -1;
    let hasHeader = false;

    headerRow.forEach((h, idx) => {
      if (["provider", "loai", "nguon", "platform", "service", "nha_cung_cap"].includes(h)) {
        providerIdx = idx;
        hasHeader = true;
      } else if (["token", "api_key", "apikey", "key", "apify_token", "secret"].includes(h)) {
        tokenIdx = idx;
        hasHeader = true;
      } else if (["ghi_chu", "ghichu", "label", "note", "ten", "name", "mo_ta"].includes(h)) {
        labelIdx = idx;
        hasHeader = true;
      }
    });

    const startRow = hasHeader ? 1 : 0;
    const out = [];
    const seen = new Set();

    for (let r = startRow; r < rows.length; r++) {
      const cols = rows[r].map((c) => String(c || "").trim());
      if (cols.every((c) => !c)) continue;
      if (cols[0] && cols[0].startsWith("#")) continue;

      let rawProvider = "";
      let rawToken = "";
      let rawLabel = "";

      if (hasHeader && tokenIdx >= 0) {
        rawProvider = providerIdx >= 0 ? cols[providerIdx] || "" : "";
        rawToken = cols[tokenIdx] || "";
        rawLabel = labelIdx >= 0 ? cols[labelIdx] || "" : "";
      } else if (cols.length >= 2 && /^(apify|scrappa)$/i.test(cols[0])) {
        rawProvider = cols[0];
        rawToken = cols[1];
        rawLabel = cols[2] || "";
      } else if (cols.length === 1 && cols[0].includes("=")) {
        const eq = cols[0].indexOf("=");
        const k = cols[0].slice(0, eq).trim();
        const v = cols[0].slice(eq + 1).trim().replace(/^["']|["']$/g, "");
        rawProvider = k;
        rawToken = v;
        rawLabel = k;
      } else {
        rawToken = cols[0] || "";
        rawLabel = cols[1] || "";
      }

      rawToken = rawToken.replace(/^["']|["']$/g, "").trim();
      if (isPlaceholderToken(rawToken)) continue;

      const provider = normalizeProvider(rawProvider, rawToken);
      const dedup = `${provider}::${rawToken}`;
      if (seen.has(dedup)) continue;
      seen.add(dedup);

      out.push({
        provider,
        token: rawToken,
        label: rawLabel || `${provider === "scrappa" ? "Scrappa" : "Apify"} #${out.length + 1}`,
      });
    }

    return out;
  }

  function parseCsvText(text) {
    const lines = String(text || "").split(/\r?\n/);
    const rows = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const cols = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i += 1;
          } else {
            inQuotes = !inQuotes;
          }
        } else if ((ch === "," || ch === ";" || ch === "\t") && !inQuotes) {
          cols.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
      cols.push(cur.trim());
      rows.push(cols);
    }
    return rows;
  }

  async function parseKeysFromFile(file) {
    if (!file) return [];
    const name = String(file.name || "").toLowerCase();

    if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
      if (!global.ExcelJS) {
        throw new Error("Thư viện ExcelJS chưa tải xong. Vui lòng thử lại.");
      }
      const buf = await file.arrayBuffer();
      const wb = new global.ExcelJS.Workbook();
      await wb.xlsx.load(buf);
      const ws = wb.worksheets[0];
      if (!ws) return [];

      const rows = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        const vals = [];
        const maxCol = Math.max(row.cellCount, 3);
        for (let c = 1; c <= maxCol; c++) {
          vals.push(cellToText(row.getCell(c).value));
        }
        rows.push(vals);
      });
      return parseRowsToKeys(rows);
    }

    const text = await file.text();
    const rows = parseCsvText(text);
    return parseRowsToKeys(rows);
  }

  async function downloadKeyTemplateExcel() {
    if (!global.ExcelJS) {
      throw new Error("Thư viện ExcelJS chưa tải xong. Vui lòng kiểm tra kết nối mạng và thử lại.");
    }

    const wb = new global.ExcelJS.Workbook();
    wb.creator = "TikTok & Facebook Interaction Tracker";
    wb.created = new Date();

    const ws = wb.addWorksheet("API_Keys");
    styleHeaderRow(ws, 1, ["provider", "token", "ghi_chu"]);

    const sampleRows = [
      ["apify", "apify_api_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "Apify chính (thay bằng key thật)"],
      ["apify", "apify_api_yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy", "Apify dự phòng (tự chạy tiếp khi key 1 hết)"],
      ["scrappa", "scrappa_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "Scrappa (dành cho TikTok, tùy chọn)"],
    ];

    sampleRows.forEach((vals, idx) => {
      const row = ws.getRow(idx + 2);
      row.height = 22;
      vals.forEach((v, ci) => {
        const cell = row.getCell(ci + 1);
        cell.value = v;
        cell.font = { name: "Calibri", size: 10, color: { argb: "FF334155" } };
        cell.border = THIN_BORDER;
        cell.alignment = { horizontal: ci === 0 ? "center" : "left", vertical: "center" };
      });
    });

    ws.getColumn(1).width = 14;
    ws.getColumn(2).width = 48;
    ws.getColumn(3).width = 42;

    // Keep the provider dropdown on new rows as users extend the template.
    ws.dataValidations.add("A2:A1048576", {
      type: "list",
      allowBlank: true,
      formulae: ['"apify,scrappa"'],
      showInputMessage: true,
      promptTitle: "Chọn provider",
      prompt: "Chọn apify hoặc scrappa từ danh sách thả xuống.",
      showErrorMessage: true,
      errorStyle: "stop",
      errorTitle: "Provider không hợp lệ",
      error: "Vui lòng chọn apify hoặc scrappa trong danh sách.",
    });

    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "api_keys_template.xlsx";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  global.TikTokExcel = {
    downloadExcelReport,
    downloadKeyTemplateExcel,
    parseKeysFromFile,
  };
})(window);
