(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const STORAGE_TOKEN_KEY = "tiktok_tracker_apify_token";
  const STORAGE_CHANNELS_KEY = "tiktok_tracker_channels_draft";

  let isRunning = false;
  let abortController = null;
  let activeTab = "channels";
  let currentReport = null;
  const sessionReports = [];

  const fmt = (n) => (n === null || n === undefined || n === "" ? "—" : Number(n).toLocaleString("en-US"));

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toIsoDate(d) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  function applyDatePreset(preset) {
    const today = new Date();
    let start = new Date(today);
    if (preset === "this_month") {
      start = new Date(today.getFullYear(), today.getMonth(), 1);
    } else {
      const days = parseInt(preset, 10) || 28;
      start.setDate(today.getDate() - (days - 1));
    }
    $("startDate").value = toIsoDate(start);
    $("endDate").value = toIsoDate(today);
  }

  function updateTokenBadge() {
    const token = $("tokenInput").value.trim();
    const badge = $("tokenBadge");
    if (token) {
      badge.className = "badge badge-ok";
      badge.textContent = "✓ Đã nhập APIFY_TOKEN";
    } else {
      badge.className = "badge badge-warn";
      badge.textContent = "Chưa nhập APIFY_TOKEN";
    }
  }

  function saveTokenIfAllowed() {
    const token = $("tokenInput").value.trim();
    if ($("rememberTokenChk").checked && token) {
      localStorage.setItem(STORAGE_TOKEN_KEY, token);
    } else if (!$("rememberTokenChk").checked) {
      localStorage.removeItem(STORAGE_TOKEN_KEY);
    }
    updateTokenBadge();
  }

  function updateChannelCount() {
    const text = $("channelsInput").value;
    const handles = window.TikTokApify.parseChannels(text);
    $("channelCountBadge").textContent = `${handles.length} kênh hợp lệ`;
    try {
      localStorage.setItem(STORAGE_CHANNELS_KEY, text);
    } catch (_) {}
  }

  function showError(msg) {
    const el = $("formError");
    if (!msg) {
      el.classList.add("hidden");
      el.textContent = "";
      return;
    }
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  function setRunningUI(running) {
    isRunning = running;
    $("startBtn").disabled = running;
    $("startBtn").textContent = running ? "⏳ Đang kiểm tra..." : "🚀 Bắt đầu kiểm tra";
    $("cancelBtn").classList.toggle("hidden", !running);
  }

  function addLog(report, message, level = "info") {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const ts = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    report.logs.push({ time: ts, level, message });
    if (report.logs.length > 300) report.logs = report.logs.slice(-300);
  }

  function renderProgress(report) {
    $("progressCard").classList.remove("hidden");
    const pct =
      report.total_channels > 0
        ? Math.round((report.completed_channels / report.total_channels) * 100)
        : 0;

    const statusTitle = {
      running: `Đang kiểm tra ${report.completed_channels} / ${report.total_channels} kênh...`,
      completed: `Hoàn tất kiểm tra ${report.completed_channels} / ${report.total_channels} kênh`,
      cancelled: `Đã dừng (${report.completed_channels} / ${report.total_channels} kênh đã hoàn tất)`,
      failed: `Kiểm tra gặp lỗi: ${report.error || ""}`,
    }[report.status] || report.status;

    $("progressTitle").textContent = statusTitle;
    $("progressMeta").textContent = `${report.start_date} → ${report.end_date}`;
    $("progressPercent").textContent = `${pct}%`;
    $("progressBar").style.width = `${pct}%`;

    const activeEl = $("activeChannelsRow");
    if (report.active_channels && report.active_channels.length > 0) {
      activeEl.innerHTML = report.active_channels
        .map((c) => `<span class="badge badge-info">⏳ @${escapeHtml(c)}</span>`)
        .join("");
    } else {
      activeEl.innerHTML = "";
    }

    const logBox = $("logBox");
    logBox.innerHTML = (report.logs || [])
      .map(
        (l) =>
          `<div class="log-line ${escapeHtml(l.level)}">[${escapeHtml(l.time)}] ${escapeHtml(l.message)}</div>`
      )
      .join("");
    logBox.scrollTop = logBox.scrollHeight;
  }

  function renderResults(report) {
    const hasData = report.channel_summaries && report.channel_summaries.length > 0;
    if (!hasData && report.status === "running") {
      $("resultsSection").classList.add("hidden");
      return;
    }

    $("resultsSection").classList.remove("hidden");
    $("exportExcelBtn").disabled = !hasData;

    const t = report.totals || {};
    $("reportMetaText").textContent =
      `Khoảng ngày đăng: ${report.start_date} → ${report.end_date}  |  Thời điểm lấy số liệu: ${report.checked_at}`;

    $("kpiChannels").textContent = `${t.succeeded_channels || 0} / ${t.total_channels || 0}`;
    $("kpiChannelsSub").textContent = `Trống: ${t.empty_channels || 0} · Lỗi: ${t.failed_channels || 0}`;

    $("kpiPosts").textContent = fmt(t.total_posts || 0);
    $("kpiPostsSub").textContent = `Eng Rate TB: ${t.eng_rate || 0}%`;

    $("kpiViews").textContent = fmt(t.total_views || 0);
    $("kpiViewsSub").textContent = `TB ${fmt(t.avg_views_per_post || 0)} views / bài`;

    $("kpiComments").textContent = fmt(t.total_comments || 0);
    $("kpiCommentsSub").textContent = `Likes: ${fmt(t.total_likes || 0)}`;

    $("kpiShareSave").textContent = fmt(t.total_share_save || 0);
    $("kpiShareSaveSub").textContent = `Shares: ${fmt(t.total_shares || 0)} · Saves: ${fmt(t.total_saves || 0)}`;

    $("tabChannelsCount").textContent = (report.channel_summaries || []).length;
    $("tabPostsCount").textContent = (report.posts || []).length;

    const chFilter = $("postChannelFilter");
    const prevVal = chFilter.value;
    const chNames = (report.channel_summaries || []).map((c) => c.channel);
    chFilter.innerHTML =
      `<option value="">Tất cả kênh (${chNames.length})</option>` +
      chNames.map((c) => `<option value="${escapeHtml(c)}">@${escapeHtml(c)}</option>`).join("");
    if (chNames.includes(prevVal)) chFilter.value = prevVal;

    renderActiveTable();
  }

  function updateSortOptions() {
    const sel = $("sortSelect");
    if (activeTab === "channels") {
      sel.innerHTML = `
        <option value="total_views">Sắp xếp: Tổng Views ↓</option>
        <option value="posts_count">Sắp xếp: Số bài ↓</option>
        <option value="total_comments">Sắp xếp: Comments ↓</option>
        <option value="total_share_save">Sắp xếp: Shares + Saves ↓</option>
        <option value="avg_views">Sắp xếp: TB Views / bài ↓</option>
        <option value="eng_rate">Sắp xếp: Eng Rate ↓</option>
        <option value="followers">Sắp xếp: Followers ↓</option>
      `;
    } else {
      sel.innerHTML = `
        <option value="views">Sắp xếp: Views ↓</option>
        <option value="comments">Sắp xếp: Comments ↓</option>
        <option value="share_save">Sắp xếp: Shares + Saves ↓</option>
        <option value="shares">Sắp xếp: Shares ↓</option>
        <option value="saves">Sắp xếp: Saves ↓</option>
        <option value="likes">Sắp xếp: Likes ↓</option>
        <option value="eng_rate">Sắp xếp: Eng Rate ↓</option>
        <option value="date">Sắp xếp: Ngày đăng mới nhất ↓</option>
      `;
    }
  }

  function renderActiveTable() {
    if (!currentReport) return;
    const q = ($("searchInput").value || "").trim().toLowerCase();
    const sortBy = $("sortSelect").value;

    if (activeTab === "channels") {
      let rows = [...(currentReport.channel_summaries || [])];
      if (q) {
        rows = rows.filter(
          (c) =>
            c.channel.toLowerCase().includes(q) ||
            (c.error || "").toLowerCase().includes(q)
        );
      }
      rows.sort((a, b) => (Number(b[sortBy]) || 0) - (Number(a[sortBy]) || 0));

      const tbody = $("channelsTbody");
      if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="14" class="empty-row">Không có kênh nào khớp bộ lọc.</td></tr>`;
        return;
      }
      tbody.innerHTML = rows
        .map((c, idx) => {
          const badge =
            c.status === "OK"
              ? `<span class="badge badge-ok">OK</span>`
              : c.status === "No posts"
              ? `<span class="badge badge-warn" title="${escapeHtml(c.error)}">Không có bài</span>`
              : `<span class="badge badge-err" title="${escapeHtml(c.error)}">Lỗi</span>`;
          const topLink = c.top_post_url
            ? `<a class="link-btn" href="${escapeHtml(c.top_post_url)}" target="_blank" rel="noopener">${fmt(c.top_post_views)} ↗</a>`
            : "—";
          return `
            <tr>
              <td>${idx + 1}</td>
              <td><strong>@${escapeHtml(c.channel)}</strong></td>
              <td>${badge}</td>
              <td class="num">${fmt(c.followers)}</td>
              <td class="num">${fmt(c.posts_count)}</td>
              <td class="num"><strong>${fmt(c.total_views)}</strong></td>
              <td class="num">${fmt(c.total_likes)}</td>
              <td class="num">${fmt(c.total_comments)}</td>
              <td class="num">${fmt(c.total_shares)}</td>
              <td class="num">${fmt(c.total_saves)}</td>
              <td class="num"><strong>${fmt(c.total_share_save)}</strong></td>
              <td class="num">${fmt(c.avg_views)}</td>
              <td class="num">${Number(c.eng_rate || 0).toFixed(2)}%</td>
              <td>${topLink}</td>
            </tr>
          `;
        })
        .join("");
    } else {
      let rows = [...(currentReport.posts || [])];
      const chSelected = $("postChannelFilter").value;
      if (chSelected) {
        rows = rows.filter((p) => p.channel === chSelected);
      }
      if (q) {
        rows = rows.filter(
          (p) =>
            p.channel.toLowerCase().includes(q) ||
            (p.title || "").toLowerCase().includes(q) ||
            (p.hashtags || "").toLowerCase().includes(q)
        );
      }
      if (sortBy === "date") {
        rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      } else {
        rows.sort((a, b) => (Number(b[sortBy]) || 0) - (Number(a[sortBy]) || 0));
      }

      const tbody = $("postsTbody");
      if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="12" class="empty-row">Không có bài đăng nào khớp bộ lọc.</td></tr>`;
        return;
      }
      tbody.innerHTML = rows
        .map((p, idx) => {
          const cap = p.title || "(không có caption)";
          const link = p.url
            ? `<a class="link-btn" href="${escapeHtml(p.url)}" target="_blank" rel="noopener">Mở ↗</a>`
            : "—";
          return `
            <tr>
              <td>${idx + 1}</td>
              <td><strong>@${escapeHtml(p.channel)}</strong></td>
              <td style="white-space:nowrap">${escapeHtml(p.date)}</td>
              <td class="caption-cell" title="${escapeHtml(cap)}">${escapeHtml(cap)}</td>
              <td class="num"><strong>${fmt(p.views)}</strong></td>
              <td class="num">${fmt(p.likes)}</td>
              <td class="num">${fmt(p.comments)}</td>
              <td class="num">${fmt(p.shares)}</td>
              <td class="num">${fmt(p.saves)}</td>
              <td class="num"><strong>${fmt(p.share_save)}</strong></td>
              <td class="num">${Number(p.eng_rate || 0).toFixed(2)}%</td>
              <td>${link}</td>
            </tr>
          `;
        })
        .join("");
    }
  }

  function refreshHistoryDropdown() {
    const sel = $("historySelect");
    if (sessionReports.length === 0) {
      sel.classList.add("hidden");
      return;
    }
    sel.classList.remove("hidden");
    sel.innerHTML =
      `<option value="">Lịch sử phiên (${sessionReports.length})</option>` +
      sessionReports
        .map(
          (r, i) =>
            `<option value="${i}" ${r === currentReport ? "selected" : ""}>` +
            `${r.started_at.slice(11, 16)} · ${r.total_channels} kênh (${r.start_date} → ${r.end_date}) [${r.status}]` +
            `</option>`
        )
        .join("");
  }

  async function startAudit() {
    if (isRunning) return;
    showError("");

    const token = $("tokenInput").value.trim();
    if (!token) {
      showError("Vui lòng nhập APIFY_TOKEN trước khi kiểm tra.");
      $("tokenInput").focus();
      return;
    }
    saveTokenIfAllowed();

    const channels = window.TikTokApify.parseChannels($("channelsInput").value);
    if (channels.length === 0) {
      showError("Vui lòng nhập ít nhất 1 kênh TikTok hợp lệ.");
      return;
    }
    if (channels.length > 100) {
      showError("Tối đa 100 kênh mỗi lần kiểm tra.");
      return;
    }

    const startDate = $("startDate").value;
    const endDate = $("endDate").value;
    if (!startDate || !endDate || startDate > endDate) {
      showError("Vui lòng chọn khoảng ngày hợp lệ ('Từ ngày' <= 'Đến ngày').");
      return;
    }

    const maxPosts = Math.max(1, Math.min(200, parseInt($("maxPosts").value, 10) || 50));
    const concurrency = Math.max(1, Math.min(5, parseInt($("concurrency").value, 10) || 3));
    const actorId = $("actorIdInput").value.trim() || "clockworks/tiktok-scraper";

    const report = {
      status: "running",
      start_date: startDate,
      end_date: endDate,
      started_at: window.TikTokApify.nowLocalTimestamp(),
      checked_at: window.TikTokApify.nowLocalTimestamp(),
      total_channels: channels.length,
      completed_channels: 0,
      active_channels: [],
      logs: [],
      channel_summaries: [],
      posts: [],
      totals: window.TikTokApify.computeTotals([], []),
      error: "",
    };

    addLog(
      report,
      `Bắt đầu kiểm tra ${channels.length} kênh (${startDate} → ${endDate}, tối đa ${maxPosts} bài/kênh, ${concurrency} luồng).`,
      "info"
    );

    currentReport = report;
    sessionReports.unshift(report);
    refreshHistoryDropdown();
    setRunningUI(true);
    renderProgress(report);
    renderResults(report);

    abortController = new AbortController();

    try {
      const finalResult = await window.TikTokApify.runChannelAudit({
        token,
        actorId,
        channels,
        startDate,
        endDate,
        maxPostsPerChannel: maxPosts,
        concurrency,
        signal: abortController.signal,
        onProgress: (ev) => {
          if (ev.type === "channel_start") {
            if (!report.active_channels.includes(ev.channel)) {
              report.active_channels.push(ev.channel);
            }
            addLog(report, `Đang cào kênh @${ev.channel}...`, "info");
          } else if (ev.type === "channel_done") {
            report.active_channels = report.active_channels.filter((c) => c !== ev.channel);
            report.completed_channels = ev.completed;
            report.channel_summaries.push(ev.summary);
            report.posts.push(...ev.posts);
            report.checked_at = window.TikTokApify.nowLocalTimestamp();
            report.totals = window.TikTokApify.computeTotals(report.channel_summaries, report.posts);

            if (ev.summary.status === "OK") {
              addLog(
                report,
                `@${ev.channel}: ${ev.summary.posts_count} bài | ${fmt(ev.summary.total_views)} views | ${fmt(ev.summary.total_comments)} comments | ${fmt(ev.summary.total_share_save)} shares+saves`,
                "success"
              );
            } else if (ev.summary.status === "No posts") {
              addLog(report, `@${ev.channel}: Không có bài đăng trong khoảng thời gian này.`, "warn");
            } else {
              addLog(report, `@${ev.channel}: Lỗi — ${ev.summary.error}`, "error");
            }
          } else if (ev.type === "channel_aborted") {
            report.active_channels = report.active_channels.filter((c) => c !== ev.channel);
            addLog(report, `Đã hủy kênh @${ev.channel}.`, "warn");
          }
          renderProgress(report);
          renderResults(report);
        },
      });

      report.channel_summaries = finalResult.channel_summaries;
      report.posts = finalResult.posts;
      report.totals = finalResult.totals;
      report.checked_at = finalResult.checked_at;
      report.active_channels = [];

      if (abortController.signal.aborted) {
        report.status = "cancelled";
        addLog(
          report,
          `Đã dừng theo yêu cầu. Đã lưu kết quả của ${report.completed_channels}/${report.total_channels} kênh.`,
          "warn"
        );
      } else {
        report.status = "completed";
        const t = report.totals;
        addLog(
          report,
          `Hoàn tất! ${t.total_channels} kênh, ${t.total_posts} bài, ${fmt(t.total_views)} tổng views.`,
          "success"
        );
      }
    } catch (err) {
      report.status = "failed";
      report.error = err?.message || String(err);
      report.active_channels = [];
      report.checked_at = window.TikTokApify.nowLocalTimestamp();
      addLog(report, `Lỗi: ${report.error}`, "error");
    } finally {
      setRunningUI(false);
      abortController = null;
      renderProgress(report);
      renderResults(report);
      refreshHistoryDropdown();
    }
  }

  async function handleVerifyToken() {
    const token = $("tokenInput").value.trim();
    const msg = $("tokenVerifyMsg");
    if (!token) {
      msg.className = "hint-inline err";
      msg.textContent = "Vui lòng nhập APIFY_TOKEN trước.";
      return;
    }
    $("verifyTokenBtn").disabled = true;
    msg.className = "hint-inline";
    msg.textContent = "Đang kiểm tra token với Apify...";
    try {
      const me = await window.TikTokApify.verifyApifyToken(token);
      saveTokenIfAllowed();
      msg.className = "hint-inline ok";
      msg.textContent = `✓ Token hợp lệ — tài khoản: ${me.username || me.email || "OK"}`;
    } catch (err) {
      msg.className = "hint-inline err";
      msg.textContent = `✗ Token không hợp lệ hoặc lỗi mạng: ${err.message}`;
    } finally {
      $("verifyTokenBtn").disabled = false;
    }
  }

  function init() {
    applyDatePreset("28");
    updateSortOptions();

    const savedToken = localStorage.getItem(STORAGE_TOKEN_KEY);
    if (savedToken) {
      $("tokenInput").value = savedToken;
    }
    updateTokenBadge();

    const savedChannels = localStorage.getItem(STORAGE_CHANNELS_KEY);
    if (savedChannels) {
      $("channelsInput").value = savedChannels;
      updateChannelCount();
    }

    $("tokenInput").addEventListener("input", saveTokenIfAllowed);
    $("rememberTokenChk").addEventListener("change", saveTokenIfAllowed);

    $("toggleTokenBtn").addEventListener("click", () => {
      const inp = $("tokenInput");
      inp.type = inp.type === "password" ? "text" : "password";
    });

    $("verifyTokenBtn").addEventListener("click", handleVerifyToken);

    $("clearTokenBtn").addEventListener("click", () => {
      $("tokenInput").value = "";
      localStorage.removeItem(STORAGE_TOKEN_KEY);
      updateTokenBadge();
      const msg = $("tokenVerifyMsg");
      msg.className = "hint-inline";
      msg.textContent = "Đã xóa token khỏi trình duyệt.";
    });

    $("channelsInput").addEventListener("input", updateChannelCount);

    $("clearChannelsBtn").addEventListener("click", () => {
      $("channelsInput").value = "";
      updateChannelCount();
    });

    $("channelFileInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const existing = $("channelsInput").value.trim();
        const incoming = String(reader.result || "").trim();
        const combined = existing ? `${existing}\n${incoming}` : incoming;
        const handles = window.TikTokApify.parseChannels(combined);
        $("channelsInput").value = handles.map((h) => `@${h}`).join("\n");
        updateChannelCount();
        e.target.value = "";
      };
      reader.readAsText(file);
    });

    $("datePresets").addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      document.querySelectorAll("#datePresets .chip").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      applyDatePreset(btn.dataset.days);
    });

    ["startDate", "endDate"].forEach((id) => {
      $(id).addEventListener("change", () => {
        document.querySelectorAll("#datePresets .chip").forEach((c) => c.classList.remove("active"));
      });
    });

    $("startBtn").addEventListener("click", startAudit);

    $("cancelBtn").addEventListener("click", () => {
      if (abortController) {
        abortController.abort();
      }
    });

    $("exportExcelBtn").addEventListener("click", async () => {
      if (!currentReport) return;
      $("exportExcelBtn").disabled = true;
      try {
        await window.TikTokExcel.downloadExcelReport(currentReport);
      } catch (err) {
        showError(err.message);
      } finally {
        $("exportExcelBtn").disabled = false;
      }
    });

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.tab;
        document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
        btn.classList.add("active");
        $("channelsTab").classList.toggle("hidden", activeTab !== "channels");
        $("postsTab").classList.toggle("hidden", activeTab !== "posts");
        $("postChannelFilter").classList.toggle("hidden", activeTab !== "posts");
        updateSortOptions();
        renderActiveTable();
      });
    });

    $("searchInput").addEventListener("input", renderActiveTable);
    $("sortSelect").addEventListener("change", renderActiveTable);
    $("postChannelFilter").addEventListener("change", renderActiveTable);

    $("historySelect").addEventListener("change", (e) => {
      const idx = parseInt(e.target.value, 10);
      if (Number.isNaN(idx) || !sessionReports[idx]) return;
      currentReport = sessionReports[idx];
      renderProgress(currentReport);
      renderResults(currentReport);
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
