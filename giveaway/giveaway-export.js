(function (global) {
  "use strict";
  const Comments = global.GiveawayComments || (typeof require === "function" && require("./comments-client.js"));
  function parseCsv(text) {
    const rows = []; let row = [], cell = "", quoted = false;
    text = String(text).replace(/^\uFEFF/, "");
    const delimiter = text.split(/\r?\n/)[0].includes(";") && !text.split(/\r?\n/)[0].includes(",") ? ";" : ",";
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
      } else if (ch === delimiter && !quoted) { row.push(cell); cell = ""; }
      else if ((ch === "\n" || ch === "\r") && !quoted) {
        row.push(cell); if (row.some(Boolean)) rows.push(row); row = []; cell = "";
        if (ch === "\r" && text[i + 1] === "\n") i++;
      } else cell += ch;
    }
    if (quoted) throw new Error("CSV lỗi: thiếu dấu đóng ngoặc kép.");
    row.push(cell); if (row.some(Boolean)) rows.push(row);
    return rows;
  }
  function records(rows) {
    if (!rows.length) return [];
    const headers = rows[0].map(v => String(v || "").trim());
    return rows.slice(1).filter(row => row.some(v => v !== "" && v != null)).map(row => Object.fromEntries(headers.map((key, i) => [key, row[i] ?? ""])));
  }
  async function readFile(file) {
    if (/\.csv$/i.test(file.name)) return records(parseCsv(await file.text()));
    if (!/\.xlsx$/i.test(file.name)) throw new Error("Chỉ hỗ trợ file .csv hoặc .xlsx.");
    if (!global.ExcelJS) throw new Error("Không tải được ExcelJS. Hãy kiểm tra mạng.");
    const workbook = new global.ExcelJS.Workbook(); await workbook.xlsx.load(await file.arrayBuffer());
    const rows = []; workbook.worksheets[0]?.eachRow(row => rows.push(row.values.slice(1).map(v => v instanceof Date ? v.toISOString() : v?.text ?? v?.result ?? v)));
    return records(rows);
  }
  function normalizeImportedComment(row) {
    const platform = ["tiktok", "facebook", "manual"].includes(String(row.platform).toLowerCase()) ? String(row.platform).toLowerCase() : "manual";
    return Comments.normalizeComment({ ...row, raw_source: "file", is_reply: row.is_reply === true || /^(true|1|yes)$/i.test(String(row.is_reply)), mentions_count: row.mentions_count }, platform, row.post_url);
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob), link = document.createElement("a");
    link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function exportSheets(sheets, name) {
    if (!global.ExcelJS) throw new Error("Không tải được ExcelJS. Hãy kiểm tra mạng.");
    const workbook = new global.ExcelJS.Workbook();
    for (const [title, data] of Object.entries(sheets)) {
      const sheet = workbook.addWorksheet(title), keys = [...new Set(data.flatMap(row => Object.keys(row)))];
      sheet.columns = (keys.length ? keys : ["Ghi chú"]).map(key => ({ header: key, key, width: /comment|reason|note/.test(key) ? 50 : 25 }));
      // Values remain strings, including user supplied text starting with '='.
      data.forEach(row => sheet.addRow(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v !== null && typeof v === "object" ? JSON.stringify(v) : v]))));
      sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFC8102E" } };
      sheet.views = [{ state: "frozen", ySplit: 1 }]; sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, data.length + 1), column: sheet.columns.length } };
    }
    download(new Blob([await workbook.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), name);
  }
  function exportDraw(draw, winners, preview) {
    const safePreview = preview || { eligible: [], rejected: [] };
    return exportSheets({ "Ket Qua Quay": winners.map(w => ({ draw_code: draw.draw_code, title: draw.title, created_at: draw.created_at, ...w })),
      "Binh Luan Hop Le": safePreview.eligible || [], "Bi Loai & Blacklist": (safePreview.rejected || []).map(r => ({ ...r.comment, reason_code: r.reason_code, reason: r.reason_label })) }, `${draw.draw_code}.xlsx`);
  }
  const api = { parseCsv, records, readFile, normalizeImportedComment, download, exportSheets, exportDraw };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.GiveawayExport = api;
})(typeof window !== "undefined" ? window : globalThis);
