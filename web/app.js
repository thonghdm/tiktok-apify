const $ = (id) => document.getElementById(id);

let currentJobId = null;
let currentSnapshot = null;
let pollTimer = null;
let activeTab = "channels";

const fmt = (n) => (n === null || n === undefined || n === "" ? "—" : Number(n).toLocaleString("en-US"));

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseHandlesPreview(text) {
  const parts = (text || "").split(/[\r\n,;]+/);
  const seen = new Set();
  const out = [];
  for (let raw of parts) {
    let s = raw.trim().replace(/^["']|["']$/g, "");
    if (!s) continue;
    if (s.toLowerCase().includes("tiktok.com")) {
      const m = s.match(/tiktok\.com\/@([A-Za-z0-9._]+)/i);
      s = m ? m[1] : "";
    }
    s = s.replace(/^@+/, "").split(/[/?#]/)[0].trim();
    if (s && /^[A-Za-z0-9._]{1,64}$/.test(s) && !seen.has(s.toLowerCase())) {
      seen.add(s.toLowerCase());
      out.push(s);
    }
  }
  return out;
}

function updateChannelCount() {
  const list = parseHandlesPreview($("channelsInput").value);
  $("channelCountBadge").textContent = `${list.length} kênh hợp lệ`;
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

function setRunningUI(isRunning) {
  $("startBtn").disabled = isRunning;
  $("startBtn").textContent = isRunning ? "⏳ Đang kiểm tra..." : "🚀 Bắt đầu kiểm tra";
  $("cancelBtn").classList.toggle("hidden", !isRunning);
}

async function initConfig() {
  try {
    const res = await fetch("/api/config");
    const cfg = await res.json();
    $("startDate").value = cfg.default_start_date;
    $("endDate").value = cfg.default_end_date;
    if (cfg.has_env_token) {
      $("tokenBadge").className = "badge badge-ok";
      $("tokenBadge").textContent = "✓ APIFY_TOKEN (.env)";
    } else {
      $("tokenBadge").className = "badge badge-warn";
      $("tokenBadge").textContent = "⚠ Chưa có APIFY_TOKEN trong .env";
      $("tokenOverrideBox").open = true;
    }
  } catch (err) {
    $("tokenBadge").className = "badge badge-err";
    $("tokenBadge").textContent = "Không kết nối được server";
  }
  await refreshHistory();
}

async function refreshHistory() {
  try {
    const res = await fetch("/api/jobs");
    const data = await res.json();
    const sel = $("historySelect");
    if (!data.jobs || data.jobs.length === 0) {
      sel.classList.add("hidden");
      return;
    }
    sel.classList.remove("hidden");
    sel.innerHTML = `<option value="">Lịch sử phiên (${data.jobs.length})</option>` +
      data.jobs
        .map(
          (j) =>
            `<option value="${j.job_id}" ${j.job_id === currentJobId ? "selected" : ""}>` +
            `${j.started_at.slice(11, 16)} · ${j.total_channels} kênh (${j.start_date} → ${j.end_date}) [${j.status}]` +
            `</option>`
        )
        .join("");
  } catch (_) {}
}

async function startAudit() {
  showError("");
  const channelsText = $("channelsInput").value;
  const handles = parseHandlesPreview(channelsText);
  if (handles.length === 0) {
    showError("Vui lòng nhập ít nhất 1 kênh TikTok hợp lệ.");
    return;
  }
  const startDate = $("startDate").value;
  const endDate = $("endDate").value;
  if (!startDate || !endDate || startDate > endDate) {
    showError("Vui lòng chọn khoảng ngày hợp lệ ('Từ ngày' <= 'Đến ngày').");
    return;
  }

  const payload = {
    channels_text: channelsText,
    start_date: startDate,
    end_date: endDate,
    max_posts_per_channel: Math.max(1, Math.min(200, parseInt($("maxPosts").value, 10) || 50)),
    concurrency: Math.max(1, Math.min(5, parseInt($("concurrency").value, 10) || 3)),
    apify_token: $("tokenOverride").value.trim() || null,
  };

  setRunningUI(true);
  try {
    const res = await fetch("/api/audit/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Không thể bắt đầu kiểm tra.");
    }
    currentJobId = data.job_id;
    $("progressCard").classList.remove("hidden");
    await pollJob();
    startPolling();
    refreshHistory();
  } catch (err) {
    showError(err.message);
    setRunningUI(false);
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(pollJob, 1500);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function pollJob() {
  if (!currentJobId) return;
  try {
    const res = await fetch(`/api/audit/${currentJobId}`);
    if (!res.ok) return;
    const snap = await res.json();
    currentSnapshot = snap;
    renderProgress(snap);
    renderResults(snap);

    if (snap.status !== "running") {
      stopPolling();
      setRunningUI(false);
      refreshHistory();
    }
  } catch (_) {}
}

function renderProgress(snap) {
  $("progressCard").classList.remove("hidden");
  const pct = snap.total_channels > 0
    ? Math.round((snap.completed_channels / snap.total_channels) * 100)
    : 0;

  const statusTitle = {
    running: `Đang kiểm tra ${snap.completed_channels} / ${snap.total_channels} kênh...`,
    completed: `Hoàn tất kiểm tra ${snap.completed_channels} / ${snap.total_channels} kênh`,
    cancelled: `Đã dừng (${snap.completed_channels} / ${snap.total_channels} kênh đã hoàn tất)`,
    failed: `Kiểm tra gặp lỗi: ${snap.error}`,
  }[snap.status] || snap.status;

  $("progressTitle").textContent = statusTitle;
  $("progressMeta").textContent = `${snap.start_date} → ${snap.end_date}`;
  $("progressPercent").textContent = `${pct}%`;
  $("progressBar").style.width = `${pct}%`;

  const activeEl = $("activeChannelsRow");
  if (snap.active_channels && snap.active_channels.length > 0) {
    activeEl.innerHTML = snap.active_channels
      .map((c) => `<span class="badge badge-info">⏳ @${escapeHtml(c)}</span>`)
      .join("");
  } else {
    activeEl.innerHTML = "";
  }

  const logBox = $("logBox");
  logBox.innerHTML = (snap.logs || [])
    .map(
      (l) =>
        `<div class="log-line ${escapeHtml(l.level)}">[${escapeHtml(l.time)}] ${escapeHtml(l.message)}</div>`
    )
    .join("");
  logBox.scrollTop = logBox.scrollHeight;
}

function renderResults(snap) {
  if (!snap.channel_summaries || snap.channel_summaries.length === 0) {
    if (snap.status === "running") {
      $("resultsSection").classList.add("hidden");
      return;
    }
  }
  $("resultsSection").classList.remove("hidden");
  $("exportExcelBtn").disabled = !snap.channel_summaries || snap.channel_summaries.length === 0;

  const t = snap.totals || {};
  $("reportMetaText").textContent =
    `Khoảng ngày đăng: ${snap.start_date} → ${snap.end_date}  |  Thời điểm lấy số liệu: ${snap.checked_at}`;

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

  $("tabChannelsCount").textContent = (snap.channel_summaries || []).length;
  $("tabPostsCount").textContent = (snap.posts || []).length;

  // Populate post channel filter while keeping current selection
  const chFilter = $("postChannelFilter");
  const prevVal = chFilter.value;
  const chNames = (snap.channel_summaries || []).map((c) => c.channel);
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
  if (!currentSnapshot) return;
  const q = ($("searchInput").value || "").trim().toLowerCase();
  const sortBy = $("sortSelect").value;

  if (activeTab === "channels") {
    let rows = [...(currentSnapshot.channel_summaries || [])];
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
    let rows = [...(currentSnapshot.posts || [])];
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

// Event Listeners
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
    const handles = parseHandlesPreview(combined);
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

$("cancelBtn").addEventListener("click", async () => {
  if (!currentJobId) return;
  $("cancelBtn").disabled = true;
  try {
    await fetch(`/api/audit/${currentJobId}/cancel`, { method: "POST" });
  } finally {
    $("cancelBtn").disabled = false;
  }
});

$("exportExcelBtn").addEventListener("click", () => {
  if (!currentJobId) return;
  window.location.href = `/api/audit/${currentJobId}/export.xlsx`;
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

$("historySelect").addEventListener("change", async (e) => {
  const jid = e.target.value;
  if (!jid) return;
  currentJobId = jid;
  await pollJob();
  if (currentSnapshot?.status === "running") {
    setRunningUI(true);
    startPolling();
  } else {
    stopPolling();
    setRunningUI(false);
  }
});

updateSortOptions();
initConfig();
