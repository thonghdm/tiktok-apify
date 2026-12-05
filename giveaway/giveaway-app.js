(function () {
  "use strict";
  const $ = id => document.getElementById(id), E = window.GiveawayEngine, C = window.GiveawayConfig;
  const UI = window.GiveawayUI, X = window.GiveawayExport, Comments = window.GiveawayComments, FbGraph = window.GiveawayFacebookGraph;
  const DRAFT_KEY = "giveaway_studio_pending_result";
  let comments = [], sources = [], blacklist = [], blacklistReady = false, history = [], current = null;
  let fbPages = [], fbPostsByPage = new Map();
  let preview = E.filterComments([], [], {}), service = null, session = null, aborter = null, drawing = false;
  let stagePresentation = null, spotlightWinnerId = null;
  let loadedSource = null, draftPending = false;
  let resolveAction = null, updatingWinner = false;
  let recordEnabled = true, mediaRecorder = null, mediaStream = null;
  let recordedChunks = [], recordedVideoBlob = null, recordedVideoExt = "webm";
  let recordTimer = null, recordStartedAt = 0, recordStopPromise = null;
  let stageExpanded = false, pickingMedia = false;
  function ask(title, withReason = false) {
    $("action-title").textContent = title; $("action-label").hidden = !withReason;
    $("action-note").required = withReason; $("action-note").value = withReason ? "Không đạt điều kiện kiểm tra" : "";
    $("action-dialog").showModal();
    return new Promise(resolve => { resolveAction = resolve; });
  }
  $("action-form").addEventListener("submit", e => { e.preventDefault(); const value = $("action-label").hidden ? true : $("action-note").value; $("action-dialog").close(); resolveAction?.(value); resolveAction = null; });
  const cancelAction = () => { $("action-dialog").close(); resolveAction?.(null); resolveAction = null; };
  $("action-cancel").addEventListener("click", cancelAction);
  $("action-dialog").addEventListener("cancel", e => { e.preventDefault(); cancelAction(); });
  function notice(message, type = "") {
    const status = $("notice");
    (document.querySelector("dialog[open]") || document.querySelector("main")).append(status);
    status.textContent = message;
    status.className = `notice ${type}`;
    status.hidden = !message;
  }
  function db() { if (!service) service = window.GiveawaySupabase.createFromConfig(); return service; }
  function readJson(key, fallback) { try { return JSON.parse(C.readStorage(key)) ?? fallback; } catch (_) { return fallback; } }
  function persist() {
    if (!current) { localStorage.removeItem(DRAFT_KEY); return; }
    const candidates = [current];
    if (current.preview) {
      candidates.push({ ...current, preview: { eligible: current.preview.eligible || [], rejected: [], stats: current.preview.stats } });
      candidates.push({ draw: current.draw, winners: current.winners, saved: current.saved });
    }
    for (let i = 0; i < candidates.length; i++) {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(candidates[i]));
        if (i > 0) notice("Kết quả đã được lưu rút gọn trên trình duyệt do số lượng bình luận lớn. Nên xuất Excel hoặc lưu Supabase ngay.", "");
        return;
      } catch (_) { /* Try smaller snapshot */ }
    }
    notice("Bộ nhớ trình duyệt không đủ. Hãy xuất Excel ngay để giữ kết quả.", "error");
  }
  function bind(id, action, event = "click") {
    $(id).addEventListener(event, async e => {
      if (event === "submit") e.preventDefault();
      const button = event === "submit" ? e.target.querySelector("button.primary") : e.currentTarget;
      if (button.dataset.busy) return;
      button.dataset.busy = "true"; if (button.tagName === "BUTTON") button.disabled = true;
      try { await action(e); } catch (error) { notice(error.name === "AbortError" ? "Đã dừng lấy bình luận; dữ liệu đã hoàn tất vẫn được giữ." : error.message, "error"); }
      finally {
        delete button.dataset.busy;
        if (id === "start-draw") renderStage();
        else if (button.tagName === "BUTTON") button.disabled = false;
      }
    });
  }
  function clearDialogNotice(dialog) {
    const status = $("notice");
    if (dialog && dialog.contains(status)) {
      document.querySelector("main").append(status);
      status.textContent = "";
      status.hidden = true;
    }
  }
  function canEnterStep(number) {
    if (number === 1) return true;
    if (aborter) return false;
    if (number === 2) return hasCurrentComments();
    if (number === 3) return (hasCurrentComments() && preview.stats.unique_eligible_users > 0) || Boolean(current);
    return false;
  }
  function step(number) {
    number = Number(number);
    if (drawing || !canEnterStep(number)) return;
    for (let i = 1; i <= 3; i++) $("step-" + i).hidden = i !== number;
    document.querySelectorAll(".steps [data-step]").forEach(button => {
      const active = Number(button.dataset.step) === number;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
    });
    if (number === 2) updatePreview();
    if (number === 3) { updatePreview(); renderStage(); }
  }
  function updateStepAvailability() {
    const can2 = canEnterStep(2);
    const can3 = canEnterStep(3);
    document.querySelectorAll('[data-step="2"]').forEach(button => { button.disabled = !can2; });
    document.querySelectorAll('[data-step="3"]').forEach(button => { button.disabled = !can3; });
  }
  function openResultDialog() {
    renderResults();
    const dialog = $("result-dialog");
    if (!dialog.open) dialog.showModal();
  }
  function tab(name) {
    if (drawing) return;
    if ((name === "blacklist" || name === "history") && !session) name = "studio";
    ["studio", "blacklist", "history"].forEach(t => $("tab-" + t).hidden = t !== name);
    document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
    if (name === "history" && session) syncHistory().catch(error => notice(error.message, "error"));
  }
  const split = value => value.split(/[\n,]+/).map(v => v.trim()).filter(Boolean);
  function sourceOptions() {
    return {
      postUrls: [...new Set(split($("post-urls").value))].sort(),
      maxCommentsPerPost: $("fetch-all-comments").checked ? null : $("max-comments").value,
      includeReplies: $("fetch-replies").checked,
      actorOverrides: { tiktok: $("actor-tiktok").value.trim(), facebook: $("actor-facebook").value.trim() },
    };
  }
  function sourceSignature(options, apify) {
    return JSON.stringify(apify ? options : options.postUrls);
  }
  function sourceChanged() {
    return Boolean(loadedSource && loadedSource.signature !== sourceSignature(sourceOptions(), loadedSource.apify));
  }
  function hasCurrentComments() {
    return comments.length > 0 && !sourceChanged();
  }
  const asIso = id => $(id).value ? new Date($(id).value).toISOString() : null;
  function rules() {
    return { winner_count: Number($("winner-count").value), dedupe_by_user: $("dedupe").checked,
      dedupe_strategy: $("dedupe-strategy").value, include_replies: $("include-replies").checked,
      required_keywords: split($("keywords").value), keyword_match_mode: $("keyword-match-all").checked ? "all" : "any", ignore_accents: $("ignore-accents").checked,
      date_from: asIso("date-from"), date_to: asIso("date-to"),
      exclude_hosts: split($("hosts").value), manual_excluded_keys: split($("excluded").value), blacklist_mode: $("blacklist-mode").value,
      blacklist_days: Number($("blacklist-days").value), campaign_name: $("campaign").value.trim() };
  }
  function stat(value, label) { return `<div class="stat"><strong>${Number(value).toLocaleString("vi-VN")}</strong><span>${UI.escape(label)}</span></div>`; }
  function updateSources() {
    const available = hasCurrentComments();
    $("source-changed").hidden = !sourceChanged();
    $("source-stats").hidden = !available;
    $("source-next").hidden = !available;
    $("source-stats").innerHTML = stat(sources.length, "Bài viết") + stat(comments.length, "Bình luận thô") + stat(new Set(comments.map(c => `${c.platform}:${c.user_key}`)).size, "Tài khoản duy nhất");
    updatePreview();
    updateStepAvailability();
    if (!$("step-3").hidden && !drawing) renderStage();
  }
  const BLACKLIST_MODE_HELP = {
    all_active: "Loại tất cả tài khoản đang nằm trong danh sách Blacklist (chặn vĩnh viễn và chặn còn hạn).",
    within_days: "Chỉ loại người đã trúng thưởng trong số ngày gần nhất bạn nhập bên dưới.",
    same_campaign: "Chỉ loại người đã trúng ở các đợt quay có cùng tên chiến dịch bên dưới.",
    off: "Không lọc Blacklist — người từng trúng trước đó vẫn có thể tham gia quay.",
  };
  function updateBlacklistModeUI() {
    const mode = $("blacklist-mode").value;
    $("blacklist-mode-help").textContent = BLACKLIST_MODE_HELP[mode] || "";
    $("blacklist-days-wrap").hidden = mode !== "within_days";
    $("campaign-wrap").hidden = mode !== "same_campaign";
    $("sync-blacklist").hidden = mode === "off";
  }
  function updatePreview() {
    const config = rules();
    updateBlacklistModeUI();
    $("keyword-match").hidden = config.required_keywords.length < 2;
    const changed = sourceChanged();
    preview = E.filterComments(changed ? [] : comments, blacklist, config);
    $("preview-stats").innerHTML = stat(preview.stats.eligible_entries, `Phiếu · ${preview.stats.unique_eligible_users} người`) + stat(preview.stats.blacklisted_excluded, "Người bị chặn") + stat(preview.stats.rejected_count, "Bình luận bị loại");
    const shortage = preview.stats.unique_eligible_users < config.winner_count;
    const needsBlacklist = !$("dry-run").checked && !blacklistReady && config.blacklist_mode !== "off";
    $("shortage").hidden = !changed && !needsBlacklist && !shortage;
    $("shortage").textContent = changed ? "Quay lại bước Bài viết để tải bình luận cho nguồn mới." : needsBlacklist ? "Đăng nhập để kiểm tra Blacklist trước khi quay thật." : "Số người đủ điều kiện ít hơn số vị trí.";
    const search = E.normalizeText($("preview-search").value), list = preview.eligible.filter(c => E.normalizeText(`${c.display_name} ${c.username} ${c.comment_text}`).includes(search));
    $("eligible-table").innerHTML = list.slice(0, 200).map(c => {
      const cmtLink = UI.link(c.comment_url || c.post_url, "Xem cmt");
      return `<tr><td>${UI.escape(c.display_name || c.username)}<br><span class="muted">${UI.escape(c.platform)} · ${UI.escape(c.username)}</span></td><td>${UI.escape(c.comment_text)}${cmtLink ? `<br><span class="table-cmt-link">${cmtLink}</span>` : ""}</td><td><button data-exclude="${UI.escape(c.user_key)}">Loại</button></td></tr>`;
    }).join("") || '<tr><td colspan="3">Chưa có bình luận hợp lệ.</td></tr>';
    $("rejected-list").innerHTML = preview.rejected.slice(0, 200).map(r => `<p><b>${UI.escape(r.comment.display_name || r.comment.username)}</b> · ${UI.escape(r.reason_label)}</p>`).join("");
    if (list.length > 200) $("rejected-list").insertAdjacentHTML("beforeend", '<p>Preview hiển thị tối đa 200 dòng; toàn bộ phiếu vẫn được dùng khi quay và xuất Excel.</p>');
    updateStepAvailability();
  }
  function renderApifyStatus() {
    const keys = C.getTrackerApifyKeys();
    $("apify-status").textContent = `Apify · ${keys.length} key`;
    $("apify-status").dataset.state = keys.length ? "ready" : "empty";
    const rows = keys.map(({ token }, index) => `Key ${index + 1} · ${token.length > 8 ? `••••${token.slice(-4)}` : "••••"}`);
    if (!rows.length) rows.push("Đăng nhập để tải Apify Key từ Kho Key Supabase.");
    $("apify-key-list").replaceChildren(...rows.map(text => {
      const item = document.createElement("li");
      item.textContent = text;
      return item;
    }));
  }
  function renderSupabaseStatus() {
    const badge = $("supabase-status");
    const configured = C.getSupabaseConfig().isConfigured;
    badge.dataset.state = session ? "ready" : configured ? "configured" : "empty";
    badge.textContent = session ? "Supabase · Đã đăng nhập" : configured ? "Supabase · Chưa đăng nhập" : "Supabase · Chưa cấu hình";
    const email = session?.user?.email || "";
    $("account-email").textContent = email;
    $("account-email").hidden = !email;
    $("account-initial").textContent = email ? email[0].toUpperCase() : "GS";
    $("auth-open").hidden = Boolean(session);
    $("secrets-open").hidden = !session;
    $("logout").hidden = !session;
    const hasAccount = Boolean(session);
    document.querySelector('[data-tab="blacklist"]').hidden = !hasAccount;
    document.querySelector('[data-tab="history"]').hidden = !hasAccount;
    if (!hasAccount && (!$("tab-blacklist").hidden || !$("tab-history").hidden)) {
      tab("studio");
    }
  }
  async function refreshAuth() {
    session = (await db().getSession())?.session;
    renderSupabaseStatus();
    if (!session) { blacklist = []; blacklistReady = false; history = []; renderBlacklist(); renderHistory(); updatePreview(); }
  }
  async function syncBlacklist() {
    // Fail closed: a failed refresh must never leave a previously approved cache usable.
    blacklistReady = false;
    blacklist = await db().fetchBlacklist(); blacklistReady = true; renderBlacklist(); updatePreview();
    notice(`Đã đồng bộ ${blacklist.length} bản ghi Blacklist.`, "success");
  }
  async function syncHistory() {
    if (!session) return;
    history = await db().fetchDrawHistory();
    renderHistory();
  }
  async function syncStudioSecrets(silent = false) {
    if (!session || typeof db().fetchStudioSecrets !== "function") return null;
    try {
      const res = await db().fetchStudioSecrets();
      const applied = C.applyStudioSecrets(res?.config || {});
      keyVerifyCache.clear();
      renderApifyStatus();
      if (applied.facebook_graph_token && FbGraph) {
        connectFbGraph(applied.facebook_graph_token, true).catch(() => renderFbGraphState());
      } else {
        fbPages = [];
        fbPostsByPage.clear();
        renderFbGraphState();
      }
      if (!silent) notice("Đã đồng bộ Kho Key từ Supabase.", "success");
      return applied;
    } catch (error) {
      if (!silent) throw error;
      return null;
    }
  }
  function renderBlacklist() {
    const now = Date.now(), status = b => !b.is_active ? "unbanned" : b.expires_at && new Date(b.expires_at).getTime() <= now ? "expired" : "active";
    $("blacklist-count").textContent = blacklist.filter(b => status(b) === "active").length;
    const search = E.normalizeText($("blacklist-search").value);
    $("blacklist-table").innerHTML = blacklist.filter(b => status(b) === $("blacklist-status").value && (!$("blacklist-platform").value || b.platform === $("blacklist-platform").value) && E.normalizeText(`${b.username} ${b.display_name} ${b.user_key} ${b.campaign_name}`).includes(search)).map(b => `<tr><td>${UI.escape(b.display_name || b.username || b.user_key)}<br>${UI.escape(b.user_key)}</td><td>${UI.escape(b.platform)}</td><td>${UI.escape(b.campaign_name)}</td><td>${UI.escape(new Date(b.created_at).toLocaleDateString("vi-VN"))}<br>${b.expires_at ? UI.escape(new Date(b.expires_at).toLocaleDateString("vi-VN")) : "Vĩnh viễn"}</td><td>${UI.escape(b.reason)}</td><td>${b.is_active ? `<button data-unban="${UI.escape(b.id)}">Gỡ chặn</button><button data-extend="${UI.escape(b.id)}">Gia hạn 30 ngày</button>` : "Đã gỡ"}</td></tr>`).join("") || '<tr><td colspan="6">Không có dữ liệu. Đăng nhập và đồng bộ để xem Blacklist.</td></tr>';
  }
  function renderHistory() {
    const search = E.normalizeText($("history-search").value);
    $("history-list").innerHTML = history.filter(d => ($("history-dry").checked || !d.is_dry_run) && E.normalizeText(`${d.title} ${d.campaign_name} ${d.draw_code}`).includes(search)).sort((a,b) => b.created_at.localeCompare(a.created_at)).map(d => `<article class="winner-card"><p class="eyebrow">${UI.escape(d.draw_code)}${d.is_dry_run ? " · QUAY NHÁP" : ""}</p><h3>${UI.escape(d.title)}</h3><p class="muted">${UI.escape(d.campaign_name)} · ${UI.escape(new Date(d.created_at).toLocaleString("vi-VN"))}</p><button data-history="${UI.escape(d.id)}">Xem kết quả</button></article>`).join("") || '<p class="muted">Chưa có đợt quay. Bấm Tải lịch sử để đồng bộ.</p>';
  }
  function activeWinners(rows = []) {
    return sortedWinners(rows).filter(w => w.role === "winner" && w.status !== "disqualified");
  }
  function remainingPool(eligible = [], winners = []) {
    const picked = new Set(winners.map(w => `${w.platform || "manual"}::${w.user_key}`));
    return eligible.filter(entry => !picked.has(`${entry.platform || "manual"}::${entry.user_key}`));
  }
  function nextMissingRank(active, target) {
    const used = new Set(active.map(w => w.rank_order));
    for (let r = 1; r <= target; r++) {
      if (!used.has(r)) return r;
    }
    return active.length + 1;
  }
  function renderStage() {
    const startingNew = !current || draftPending || sourceChanged();
    const active = startingNew ? [] : activeWinners(current.winners);
    const target = startingNew
      ? Math.max(1, Number($("winner-count").value) || 1)
      : Math.max(1, Number(current.draw.rules_snapshot?.winner_count) || active.length || 1);
    const eligible = startingNew ? preview.eligible : (current.preview?.eligible || []);
    const remaining = startingNew ? eligible : remainingPool(eligible, current.winners);
    const hasRemaining = remaining.length > 0;
    const canDrawMore = !startingNew && active.length < target && hasRemaining;
    const spotlight = active.find(w => w.id === spotlightWinnerId) || active[active.length - 1] || null;
    if (spotlight) spotlightWinnerId = spotlight.id;
    const nextRank = startingNew ? 1 : nextMissingRank(active, target);

    const startButton = $("start-draw");
    startButton.textContent = startingNew
      ? (target > 1 ? "Quay vị trí #1" : "Bắt đầu quay")
      : `Quay vị trí #${nextRank}`;
    startButton.disabled = startingNew
      ? (!hasCurrentComments() || !!aborter || !!startButton.dataset.busy)
      : (!canDrawMore || drawing || !!startButton.dataset.busy);
    document.querySelector(".stage-controls").hidden = !startingNew && !canDrawMore;

    const rerollBtn = $("reroll-spotlight");
    const canRerollSpotlight = !startingNew && Boolean(spotlight) && spotlight.status !== "confirmed" && (current.saved || hasRemaining);
    rerollBtn.hidden = !canRerollSpotlight;
    rerollBtn.disabled = drawing || updatingWinner || !canRerollSpotlight;
    if (spotlight) rerollBtn.textContent = `↻ Quay lại vị trí #${spotlight.rank_order}`;

    const goBtn = $("go-to-results");
    goBtn.hidden = !current || (!startingNew && active.length === 0);
    goBtn.textContent = startingNew && current
      ? "Xem kết quả trước"
      : active.length < target
        ? `Hoàn tất & lưu (${active.length}/${target})`
        : "Hoàn tất & lưu kết quả";

    $("stage-shuffle").hidden = !spotlight;
    $("stage-clock").hidden = true;
    $("stage-name").hidden = Boolean(spotlight);
    $("stage-ticket").removeAttribute("aria-hidden");
    if (startingNew || $("stage").dataset.phase !== "winner") $("stage").dataset.phase = startingNew ? "ready" : "complete";
    $("stage-status").textContent = startingNew
      ? `Chuẩn bị quay · 0 / ${target} vị trí`
      : active.length >= target
        ? `Đã đủ ${active.length} / ${target} vị trí`
        : hasRemaining
          ? `Đã quay ${active.length} / ${target} vị trí`
          : `Hết người hợp lệ (${active.length} / ${target} vị trí)`;
    $("stage-title").textContent = startingNew ? $("title").value.trim() || "Quay thưởng" : current.draw.title;
    $("stage-name").textContent = startingNew ? "✦" : "Chưa có người trúng";
    $("stage-subtitle").textContent = startingNew
      ? (hasCurrentComments() ? `${preview.stats.unique_eligible_users} người đủ điều kiện · Quay từng người (${target} vị trí)` : "Hãy tải bình luận ở bước Bài viết.")
      : canDrawMore
        ? `Nếu vị trí #${spotlight.rank_order} chưa đạt, bấm Quay lại · Hoặc bấm Quay vị trí #${nextRank} để tiếp tục`
        : active.length >= target
          ? "Đã quay đủ số vị trí. Có thể quay lại vị trí chưa đạt hoặc bấm Hoàn tất & lưu kết quả."
          : "Không còn bình luận hợp lệ khác để quay thêm.";

    const ticket = $("stage-ticket");
    if (spotlight) renderStageTicket(ticket, spotlight, true, { showProfile: true, allowReroll: false });
    const others = spotlight ? active.filter(w => w.id !== spotlight.id) : [];
    $("stage-results").replaceChildren(...others.map(winner => {
      const card = ticket.cloneNode(true);
      card.removeAttribute("id");
      card.querySelector("img").removeAttribute("src");
      renderStageTicket(card, winner, true, {
        showProfile: true,
        allowReroll: winner.status !== "confirmed" && (current.saved || hasRemaining),
      });
      return card;
    }));
  }
  function certificateUrl(code) {
    const url = new URL("./certificate.html", location.href);
    url.searchParams.set("code", code);
    return url.href;
  }
  const RESULT_CHECK_SVG = '<svg viewBox="0 0 52 52" width="38" height="38" fill="none"><path class="result-check-path" d="M14 27.2l8.2 8.2L38.5 18" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const RESULT_WARN_SVG = '<svg viewBox="0 0 52 52" width="36" height="36" fill="none"><path d="M26 15v14M26 36h.01" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/></svg>';
  function renderResults() {
    updateStepAvailability();
    renderStage();
    const checkEl = $("result-check");
    const headingEl = $("result-heading");
    const shareBox = $("result-share-box");
    const saveBtn = $("save-draw");
    if (!current) {
      checkEl.innerHTML = RESULT_CHECK_SVG;
      checkEl.dataset.state = "dry";
      headingEl.textContent = "Chưa có kết quả";
      headingEl.dataset.state = "dry";
      $("winner-results").textContent = "";
      $("draw-meta").textContent = "Hãy quay thưởng ở bước trước để xem kết quả.";
      shareBox.hidden = true;
      saveBtn.hidden = true;
      return;
    }
    const { draw } = current;
    const winners = activeWinners(current.winners);
    const isDry = Boolean(draw.is_dry_run);
    const isSaved = Boolean(current.saved);
    const allConfirmed = winners.length > 0 && winners.every(w => w.status === "confirmed");

    if (isDry) {
      checkEl.innerHTML = RESULT_CHECK_SVG;
      checkEl.dataset.state = "dry";
      headingEl.textContent = "Hoàn tất quay thử!";
      headingEl.dataset.state = "dry";
      $("draw-meta").textContent = `${draw.title} · Quay thử (không lưu Blacklist)`;
      saveBtn.hidden = true;
    } else if (isSaved && allConfirmed) {
      checkEl.innerHTML = RESULT_CHECK_SVG;
      checkEl.dataset.state = "saved";
      headingEl.textContent = "Đã lưu kết quả!";
      headingEl.dataset.state = "saved";
      $("draw-meta").textContent = `${draw.title} · Đã thêm ${winners.length} người vào Blacklist vĩnh viễn`;
      saveBtn.hidden = true;
    } else {
      checkEl.innerHTML = RESULT_WARN_SVG;
      checkEl.dataset.state = "pending";
      headingEl.textContent = "Chưa lưu lên Supabase";
      headingEl.dataset.state = "pending";
      $("draw-meta").textContent = `${draw.title} · Bấm Lưu lên Supabase để hoàn tất & thêm Blacklist`;
      saveBtn.hidden = false;
    }

    const canShare = isSaved && !isDry && Boolean(draw.is_public);
    shareBox.hidden = !canShare;
    if (canShare) {
      const link = certificateUrl(draw.draw_code);
      $("result-code").textContent = draw.draw_code;
      $("result-link").textContent = link.replace(/^https?:\/\//, "");
      $("result-link").href = link;
    }

    const dlVideoBtn = $("download-video");
    if (dlVideoBtn) {
      const hasVideo = Boolean(recordedVideoBlob && recordedVideoBlob.size > 0);
      dlVideoBtn.hidden = !hasVideo;
      if (hasVideo) {
        const mb = (recordedVideoBlob.size / (1024 * 1024)).toFixed(1);
        dlVideoBtn.textContent = `↓ Video bằng chứng (${mb} MB)`;
      }
    }

    $("winner-results").innerHTML = winners.map(w => {
      const name = w.display_name || w.username || w.user_key;
      const initials = name ? name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase() : "✦";
      const avatar = UI.safeUrl(w.avatar_url);
      const profile = UI.safeUrl(w.profile_url);
      const cmtUrl = UI.safeUrl(w.comment_url || w.post_url);
      const handle = w.username ? `@${w.username}` : w.platform;
      const imgTag = avatar ? `<img src="${UI.escape(avatar)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : "";
      const links = [
        cmtUrl ? `<a class="result-item-link" href="${UI.escape(cmtUrl)}" target="_blank" rel="noopener noreferrer">Bình luận ↗</a>` : "",
        profile ? `<a class="result-item-link result-item-link-muted" href="${UI.escape(profile)}" target="_blank" rel="noopener noreferrer">Profile ↗</a>` : "",
      ].filter(Boolean).join("");
      return `<div class="result-item"><div class="result-avatar-wrap"><div class="result-avatar"><span>${UI.escape(initials)}</span>${imgTag}</div><span class="result-rank">#${Number(w.rank_order)}</span></div><div class="result-item-body"><div class="result-item-top"><strong>${UI.escape(name)}</strong><span>${UI.escape(handle)}</span></div>${w.comment_text ? `<div class="result-item-comment">${UI.escape(w.comment_text)}</div>` : ""}</div>${links ? `<div class="result-item-links">${links}</div>` : ""}</div>`;
    }).join("") || '<div class="result-item"><span class="muted">Chưa có vị trí nào.</span></div>';
  }
  const sortedWinners = rows => rows.slice().sort((a,b) => (a.role === "winner" ? 0 : 1) - (b.role === "winner" ? 0 : 1) || a.rank_order - b.rank_order);
  async function reloadCurrent() {
    const detail = await db().fetchDrawDetail(current.draw.id);
    current = { ...current, draw: detail.draw, winners: detail.winners, saved: true }; persist(); renderResults();
  }
  async function saveCurrent() {
    if (!current) throw new Error("Hãy quay thưởng trước khi lưu.");
    if (current.draw.is_dry_run) {
      for (const w of activeWinners(current.winners)) w.status = "confirmed";
      persist();
      renderResults();
      return;
    }
    if (!current.saved) {
      await db().saveDrawOutcome(current.draw, current.winners, current.preview?.eligible);
      current.saved = true; persist();
    }
    const detail = await db().fetchDrawDetail(current.draw.id);
    const pending = activeWinners(detail.winners).filter(w => w.status !== "confirmed");
    for (const w of pending) {
      await db().updateWinnerStatus(w.id, "confirmed", "Tự động lưu Blacklist vĩnh viễn", null);
    }
    await Promise.all([reloadCurrent(), syncBlacklist(), syncHistory()]);
    notice("Đã lưu kết quả lên Supabase & thêm vào Blacklist vĩnh viễn.", "success");
  }
  const keyVerifyCache = new Map();
  async function verifiedPool() {
    const pool = window.TikTokApify.createApifyTokenPool("", C.getTrackerApifyKeys());
    const now = Date.now();
    await Promise.all(pool.entries.map(async entry => {
      const cached = keyVerifyCache.get(entry.token);
      if (cached && now - cached.at < 180000) {
        entry.unverified = cached.unverified;
        entry.exhausted = cached.exhausted;
        entry.invalid = cached.invalid;
        entry.maxMemoryGb = cached.maxMemoryGb;
        return;
      }
      try {
        aborter.signal.throwIfAborted();
        // /users/me/limits authenticates the token AND returns remaining balance + max RAM in 1 call
        const balance = await window.TikTokApify.fetchApifyLimits(entry.token);
        entry.unverified = balance.remainingUsd === null;
        entry.exhausted = balance.remainingUsd !== null && balance.remainingUsd <= .005;
        entry.invalid = false;
        entry.maxMemoryGb = balance.maxMemoryGb ?? null;
        keyVerifyCache.set(entry.token, { at: Date.now(), unverified: entry.unverified, exhausted: entry.exhausted, invalid: false, maxMemoryGb: entry.maxMemoryGb });
        if (entry.unverified) notice("Một key chưa xác định được số dư và sẽ không được sử dụng.", "error");
      } catch (error) {
        if (error.name === "AbortError") throw error;
        entry.invalid = true;
        keyVerifyCache.set(entry.token, { at: Date.now(), unverified: false, exhausted: false, invalid: true, maxMemoryGb: null });
      }
    }));
    if (!pool.getActive()) throw new Error("Không có Apify key hợp lệ và đủ hạn mức. Hãy kiểm tra key và bật lưu token trên trang Tracker Tương Tác.");
    return pool;
  }
  const COMMENTS_CACHE_KEY = "giveaway_studio_cached_comments_v1";
  function cacheCommentsSession(result, options, apify) {
    if (typeof sessionStorage === "undefined" || !result?.comments?.length) return;
    try {
      const payload = JSON.stringify({
        at: Date.now(),
        apify,
        postUrlsText: $("post-urls").value,
        options,
        comments: result.comments,
        sources: result.sources,
      });
      if (payload.length < 3_500_000) sessionStorage.setItem(COMMENTS_CACHE_KEY, payload);
    } catch (_) { /* Ignore quota limits */ }
  }
  function acceptComments(result, options, apify = false) {
    comments = result.comments;
    sources = result.sources;
    loadedSource = { signature: sourceSignature(options, apify), apify };
    draftPending = true;
    if (apify) cacheCommentsSession(result, options, true);
    updateSources();
  }
  function log(event) {
    if (event.message) $("fetch-log").textContent += `${event.message}\n`;
    if (event.completed !== undefined) $("fetch-progress").value = event.completed;
    if (event.runs) {
      const known = event.runs.filter(run => typeof run.usageTotalUsd === "number");
      $("fetch-log").textContent += `Chi phí đã ghi nhận: $${known.reduce((sum,r) => sum + r.usageTotalUsd, 0).toFixed(4)}${known.length < event.runs.length ? " (còn run chưa có chi phí)" : ""}\n`;
    }
    $("fetch-log").scrollTop = $("fetch-log").scrollHeight;
  }
  document.querySelectorAll("[data-step]").forEach(button => button.addEventListener("click", () => {
    if (drawing) return;
    notice("");
    step(button.dataset.step);
  }));
  bind("go-to-results", async () => {
    if (drawing || !current) return;
    notice("");
    if (isRecording()) {
      await stopScreenRecording();
    }
    await exitStageFullscreen();
    openResultDialog();
    if (!$("save-draw").dataset.busy) {
      if (current.draw.is_dry_run) {
        await saveCurrent();
      } else if (session && (!current.saved || activeWinners(current.winners).some(w => w.status !== "confirmed"))) {
        try { await saveCurrent(); }
        catch (error) { notice(`Kết quả đã giữ trên trình duyệt. ${error.message} Bấm Lưu lên Supabase.`, "error"); }
      }
    }
  });
  document.querySelectorAll("[data-tab]").forEach(button => button.addEventListener("click", () => tab(button.dataset.tab)));
  document.querySelectorAll("[data-close]").forEach(button => button.addEventListener("click", () => {
    const dialog = button.closest("dialog");
    if (dialog) { clearDialogNotice(dialog); dialog.close(); }
  }));
  ["auth-dialog", "blacklist-dialog", "result-dialog", "secrets-dialog", "action-dialog"].forEach(id => {
    $(id)?.addEventListener("close", () => clearDialogNotice($(id)));
  });
  bind("auth-open", () => {
    $("header-account").open = false;
    const configured = C.getSupabaseConfig().isConfigured;
    $("auth-form").hidden = !configured;
    $("auth-needs-setup").hidden = configured;
    $("auth-dialog").showModal();
  });
  bind("auth-form", async () => { await db().signInWithPassword($("email").value, $("password").value); $("password").value = ""; $("auth-dialog").close(); await refreshAuth(); await Promise.all([syncBlacklist(), syncHistory(), syncStudioSecrets(true)]); }, "submit");
  bind("logout", async () => {
    await db().signOut();
    C.clearStudioSecrets?.();
    fbPages = [];
    fbPostsByPage.clear();
    keyVerifyCache.clear();
    await refreshAuth();
    renderApifyStatus();
    renderFbGraphState();
    $("header-account").open = false;
    notice("Đã đăng xuất và xóa key khỏi phiên hiện tại.");
  });
  let secretsDraft = { apify_keys: [], facebook_graph_token: "" };
  function renderSecretsTable() {
    const rows = secretsDraft.apify_keys || [];
    $("secrets-apify-count").textContent = `${rows.length} key`;
    $("secrets-apify-table").innerHTML = rows.length
      ? rows.map((item, idx) => `<tr>
          <td class="row-idx">${idx + 1}</td>
          <td><input type="text" data-secret-label="${idx}" value="${UI.escape(item.label || "")}" placeholder="Ví dụ: Key ${idx + 1}"></td>
          <td><div class="token-cell"><input type="password" data-secret-token="${idx}" value="${UI.escape(item.token || "")}" placeholder="apify_api_..." autocomplete="off"><button type="button" data-secret-eye="${idx}" title="Hiện hoặc ẩn Token">👁</button></div></td>
          <td><button type="button" data-secret-del="${idx}" title="Xóa dòng này">✕</button></td>
        </tr>`).join("")
      : '<tr><td colspan="4" class="muted">Chưa có Apify Key nào. Bấm "+ Thêm Apify Key" hoặc "↻ Lấy key trên máy".</td></tr>';
    $("secrets-fb-token").value = secretsDraft.facebook_graph_token || "";
    $("secrets-fb-token").type = "password";
  }
  function loadSecretsIntoDialog(raw) {
    const clean = C.normalizeStudioSecrets(raw);
    secretsDraft = {
      apify_keys: clean.apify_keys.map(k => ({ label: k.label, token: k.token })),
      facebook_graph_token: clean.facebook_graph_token || "",
    };
    renderSecretsTable();
  }
  function collectSecretsFromDialog() {
    const clean = C.normalizeStudioSecrets({
      apify_keys: secretsDraft.apify_keys,
      facebook_graph_token: $("secrets-fb-token").value,
    });
    return {
      apify_keys: clean.apify_keys.map(k => ({ label: k.label, token: k.token })),
      facebook_graph_token: clean.facebook_graph_token,
    };
  }
  $("secrets-apify-table").addEventListener("input", e => {
    const labelIdx = e.target?.dataset?.secretLabel;
    const tokenIdx = e.target?.dataset?.secretToken;
    if (labelIdx !== undefined && secretsDraft.apify_keys[Number(labelIdx)]) {
      secretsDraft.apify_keys[Number(labelIdx)].label = e.target.value;
    } else if (tokenIdx !== undefined && secretsDraft.apify_keys[Number(tokenIdx)]) {
      secretsDraft.apify_keys[Number(tokenIdx)].token = e.target.value;
    }
  });
  $("secrets-apify-table").addEventListener("click", e => {
    const eye = e.target.closest("[data-secret-eye]");
    if (eye) {
      const input = $("secrets-apify-table").querySelector(`[data-secret-token="${eye.dataset.secretEye}"]`);
      if (input) input.type = input.type === "password" ? "text" : "password";
      return;
    }
    const del = e.target.closest("[data-secret-del]");
    if (del) {
      secretsDraft.apify_keys.splice(Number(del.dataset.secretDel), 1);
      renderSecretsTable();
    }
  });
  $("secrets-fb-toggle").addEventListener("click", () => {
    const input = $("secrets-fb-token");
    input.type = input.type === "password" ? "text" : "password";
  });
  bind("secrets-add-apify", () => {
    secretsDraft.apify_keys.push({ label: `Apify Key ${secretsDraft.apify_keys.length + 1}`, token: "" });
    secretsDraft.facebook_graph_token = $("secrets-fb-token").value;
    renderSecretsTable();
    const lastInput = $("secrets-apify-table").querySelector(`[data-secret-token="${secretsDraft.apify_keys.length - 1}"]`);
    if (lastInput) lastInput.focus();
  });
  bind("secrets-open", async () => {
    $("header-account").open = false;
    if (!session) throw new Error("Hãy đăng nhập trước khi mở Kho Key.");
    let data = C.exportStudioSecrets();
    try {
      const remote = await db().fetchStudioSecrets();
      if (remote?.config && ((Array.isArray(remote.config.apify_keys) && remote.config.apify_keys.length) || remote.config.facebook_graph_token)) {
        data = remote.config;
      }
    } catch (error) {
      notice(`Chưa tải được bảng studio_secrets (${error.message}). Hãy chạy lại supabase/schema.sql trong Supabase SQL Editor.`, "error");
    }
    loadSecretsIntoDialog(data);
    $("secrets-dialog").showModal();
  });
  bind("secrets-load-local", () => {
    loadSecretsIntoDialog(C.exportStudioSecrets());
    notice("Đã nạp các key hiện có trên trình duyệt vào bảng.");
  });
  $("secrets-import-btn").addEventListener("click", () => $("secrets-file").click());
  bind("secrets-file", async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      loadSecretsIntoDialog(parsed);
      notice("Đã đọc file JSON vào bảng. Bấm Lưu lên Supabase & áp dụng để đồng bộ.", "success");
    } catch (error) {
      throw new Error(`File JSON không hợp lệ: ${error.message}`);
    } finally { e.target.value = ""; }
  }, "change");
  bind("secrets-export", () => {
    const payload = collectSecretsFromDialog();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    X.download(blob, "huiyi-studio-keys.json");
    notice("Đã xuất file huiyi-studio-keys.json (không đưa file này lên GitHub!).", "success");
  });
  bind("secrets-form", async () => {
    if (!session) throw new Error("Hãy đăng nhập trước khi lưu Kho Key.");
    const toSave = collectSecretsFromDialog();
    await db().saveStudioSecrets(toSave);
    C.applyStudioSecrets(toSave);
    keyVerifyCache.clear();
    renderApifyStatus();
    if (toSave.facebook_graph_token && FbGraph) {
      await connectFbGraph(toSave.facebook_graph_token, true).catch(() => renderFbGraphState());
    } else {
      C.saveFacebookToken("");
      fbPages = [];
      fbPostsByPage.clear();
      renderFbGraphState();
    }
    clearDialogNotice($("secrets-dialog"));
    $("secrets-dialog").close();
    notice(`Đã lưu lên Supabase & áp dụng (${toSave.apify_keys.length} Apify key${toSave.facebook_graph_token ? " + Facebook Graph Token" : ""}).`, "success");
  }, "submit");

  document.addEventListener("click", event => {
    for (const menu of document.querySelectorAll(".topbar details[open]")) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
  document.querySelector(".topbar").addEventListener("keydown", event => {
    const menu = event.target.closest("details[open]");
    if (event.key === "Escape" && menu) {
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });
  const fetchAllComments = $("fetch-all-comments");
  const commentLimit = $("max-comments");
  function updateCommentLimit() {
    commentLimit.disabled = fetchAllComments.checked;
    $("comment-limit").hidden = fetchAllComments.checked;
  }
  $("comment-mode").addEventListener("change", updateCommentLimit);
  window.addEventListener("pageshow", updateCommentLimit);
  updateCommentLimit();
  function renderFbGraphState() {
    const connected = fbPages.length > 0;
    $("fb-graph-box").hidden = !connected;
    const badge = $("fb-graph-badge");
    badge.hidden = !connected;
    badge.textContent = connected ? `Đã kết nối · ${fbPages.length} Fanpage` : "";
    $("fb-picker").hidden = !connected;
    if (connected) {
      const prevPageId = $("fb-page-select").value;
      $("fb-page-select").innerHTML = fbPages.map(p => `<option value="${UI.escape(p.id)}">${UI.escape(p.name)}</option>`).join("");
      if (fbPages.some(p => p.id === prevPageId)) $("fb-page-select").value = prevPageId;
      const posts = fbPostsByPage.get($("fb-page-select").value) || [];
      $("fb-post-select").innerHTML = posts.length
        ? posts.map(post => `<option value="${UI.escape(post.id)}">${UI.escape(post.label)}</option>`).join("")
        : '<option value="">Chưa có bài viết nào trên Fanpage này</option>';
      $("fb-fetch-post").disabled = !posts.length;
    } else {
      $("fb-page-select").innerHTML = "";
      $("fb-post-select").innerHTML = "";
    }
  }
  async function loadFbPostsForSelectedPage(force = false) {
    if (!FbGraph || !fbPages.length) return;
    const pageId = $("fb-page-select").value || fbPages[0].id;
    const page = fbPages.find(p => p.id === pageId) || fbPages[0];
    if (!page) return;
    if (!force && fbPostsByPage.has(page.id)) {
      renderFbGraphState();
      return;
    }
    const posts = await FbGraph.fetchPagePosts(page, { limit: 25 });
    fbPostsByPage.set(page.id, posts);
    renderFbGraphState();
  }
  async function connectFbGraph(rawToken, silent = false) {
    if (!FbGraph) throw new Error("Thiếu module Facebook Graph API.");
    const token = String(rawToken || "").trim();
    if (!token) throw new Error("Hãy nhập Facebook Graph Token trong 🔑 Kho Key.");
    const pages = await FbGraph.fetchManagedPages(token);
    C.saveFacebookToken(token);
    fbPages = pages;
    fbPostsByPage.clear();
    renderFbGraphState();
    await loadFbPostsForSelectedPage(true);
    if (!silent) {
      $("fb-graph-box").open = true;
      notice(`Đã kết nối ${pages.length} Fanpage qua Facebook Graph API.`, "success");
    }
  }
  $("fb-page-select").addEventListener("change", () => {
    loadFbPostsForSelectedPage(false).catch(error => notice(error.message, "error"));
  });
  bind("fb-refresh-posts", async () => {
    await loadFbPostsForSelectedPage(true);
    notice("Đã làm mới danh sách bài viết Fanpage.", "success");
  });
  bind("fb-fetch-post", async () => {
    if (drawing || aborter || $("comments-file").dataset.busy) throw new Error("Hãy đợi thao tác hiện tại hoàn tất.");
    if (!FbGraph || !fbPages.length) throw new Error("Hãy kết nối Facebook Token trước.");
    if (!commentLimit.reportValidity()) return;
    const page = fbPages.find(p => p.id === $("fb-page-select").value) || fbPages[0];
    const posts = fbPostsByPage.get(page.id) || [];
    const post = posts.find(p => p.id === $("fb-post-select").value);
    if (!post) throw new Error("Hãy chọn một bài viết trên Fanpage.");
    $("post-urls").value = post.permalink_url;
    const options = sourceOptions();
    const fetchStartedAt = Date.now();
    aborter = new AbortController();
    $("stop-fetch").hidden = false;
    $("fetch-progress").hidden = false;
    $("fetch-progress").max = 1;
    $("fetch-progress").value = 0;
    $("fetch-log").textContent = `Đang kết nối Facebook Graph API (${page.name})…\n`;
    $("choose-comments-file").disabled = true;
    $("demo-comments").disabled = true;
    updateStepAvailability();
    try {
      const result = await FbGraph.fetchPostComments({
        page,
        postId: post.id,
        postUrl: post.permalink_url,
        maxCommentsPerPost: options.maxCommentsPerPost,
        includeReplies: options.includeReplies,
        signal: aborter.signal,
        onProgress: log,
      });
      acceptComments(result, options, true);
      const sec = Math.max(1, Math.round((Date.now() - fetchStartedAt) / 1000));
      if (!comments.length) {
        notice("Bài viết chưa có bình luận nào.", "error");
      } else if (result.missingAuthorCount > 0) {
        notice(`Đã tải ${comments.length} bình luận trong ${sec}s, nhưng Meta đang ẩn tên ở ${result.missingAuthorCount} bình luận (kiểm tra quyền pages_read_user_content / Live Mode).`, "error");
      } else {
        notice(`Đã tải ${comments.length} bình luận qua Facebook Graph API trong ${sec}s.`, "success");
      }
      if (hasCurrentComments()) step(2);
    } finally {
      aborter = null;
      $("stop-fetch").hidden = true;
      $("choose-comments-file").disabled = false;
      $("demo-comments").disabled = false;
      updateStepAvailability();
      if (!$("step-3").hidden) renderStage();
    }
  });
  bind("fetch-comments", async () => {
    if (drawing || $("comments-file").dataset.busy) throw new Error("Hãy đợi thao tác hiện tại hoàn tất.");
    const options = sourceOptions();
    const urls = options.postUrls;
    if (!urls.length || urls.some(url => !Comments.detectPostPlatform(url))) throw new Error("Hãy nhập link bài viết TikTok / Facebook hợp lệ.");
    if (!commentLimit.reportValidity()) return;
    const fastMode = $("fetch-fast").checked;
    const fetchBtn = $("fetch-comments");
    const fetchBtnLabel = fetchBtn.textContent;
    const fetchStartedAt = Date.now();
    const fetchTimer = setInterval(() => {
      const sec = Math.max(1, Math.round((Date.now() - fetchStartedAt) / 1000));
      fetchBtn.textContent = `Đang tải… ${sec}s`;
    }, 1000);
    aborter = new AbortController(); $("stop-fetch").hidden = false; $("fetch-progress").hidden = false; $("fetch-progress").max = new Set(urls).size; $("fetch-progress").value = 0; $("fetch-log").textContent = "Đang kiểm tra nguồn và hạn mức…\n";
    $("choose-comments-file").disabled = true; $("demo-comments").disabled = true;
    updateStepAvailability();
    try {
      const mergedComments = [];
      const mergedSources = [];
      const seenIds = new Set();
      let missingFbAuthors = 0;
      const apifyUrls = [];
      const fbToken = C.getFacebookToken();
      const hasFbUrls = urls.some(u => Comments.detectPostPlatform(u) === "facebook");
      if (hasFbUrls && fbToken && FbGraph) {
        if (!fbPages.length) {
          try {
            fbPages = await FbGraph.fetchManagedPages(fbToken, { signal: aborter.signal });
            renderFbGraphState();
          } catch (error) {
            if (error.name === "AbortError") throw error;
            log({ message: `Facebook Graph Token lỗi (${error.message}), chuyển sang Apify…` });
          }
        }
      }
      for (const url of urls) {
        if (Comments.detectPostPlatform(url) === "facebook" && fbPages.length && FbGraph) {
          log({ message: `Đang tìm bài viết trên Fanpage qua Facebook Graph API: ${url}` });
          const resolved = await FbGraph.resolvePostForUrl(url, fbPages, { signal: aborter.signal });
          if (resolved) {
            const fbRes = await FbGraph.fetchPostComments({
              page: resolved.page,
              postId: resolved.post.id,
              postUrl: resolved.post.permalink_url || url,
              maxCommentsPerPost: options.maxCommentsPerPost,
              includeReplies: options.includeReplies,
              signal: aborter.signal,
              onProgress: log,
            });
            missingFbAuthors += fbRes.missingAuthorCount || 0;
            for (const c of fbRes.comments) {
              const key = `${c.platform}:${c.id}`;
              if (!seenIds.has(key)) { seenIds.add(key); mergedComments.push(c); }
            }
            mergedSources.push(...fbRes.sources.map(s => ({ ...s, url })));
            $("fetch-progress").value = mergedSources.length;
            continue;
          }
          log({ message: "Bài viết không nằm trong 50 bài gần nhất của Fanpage đã kết nối, chuyển sang Apify…" });
        }
        apifyUrls.push(url);
      }
      if (apifyUrls.length) {
        const tokenPool = await verifiedPool();
        const result = await Comments.fetchPostComments({
          ...options,
          postUrls: apifyUrls,
          tokenPool,
          includeReplies: options.includeReplies,
          preferFastActor: fastMode,
          batchByPlatform: fastMode,
          memoryMbytes: fastMode ? 4096 : 0,
          waitForFinish: 5,
          concurrency: fastMode ? 2 : 3,
          signal: aborter.signal,
          onProgress: log,
        });
        for (const c of result.comments) {
          const key = `${c.platform}:${c.id}`;
          if (!seenIds.has(key)) { seenIds.add(key); mergedComments.push(c); }
        }
        mergedSources.push(...result.sources);
      }
      acceptComments({ comments: mergedComments, sources: mergedSources }, options, true);
      const sec = Math.max(1, Math.round((Date.now() - fetchStartedAt) / 1000));
      if (!comments.length) {
        notice("Bài viết chưa trả về bình luận.", "error");
      } else if (missingFbAuthors > 0) {
        notice(`Đã tải ${comments.length} bình luận trong ${sec}s, nhưng Facebook đang ẩn tên ở ${missingFbAuthors} bình luận.`, "error");
      } else {
        notice(`Đã tải ${comments.length} bình luận trong ${sec}s.`, "success");
      }
      if (hasCurrentComments()) step(2);
    } catch (error) {
      if (error.partial) {
        const completedUrls = error.partial.sources.map(post => post.url).sort();
        if (completedUrls.length) acceptComments(error.partial, { ...options, postUrls: completedUrls }, true);
        log({ message: `Run đã tạo: ${error.partial.runs.map(r => r.id).join(", ") || "chưa có"}. Có thể kiểm tra trong Apify Console.` });
      }
      throw error;
    } finally {
      clearInterval(fetchTimer);
      fetchBtn.textContent = fetchBtnLabel;
      aborter = null;
      $("stop-fetch").hidden = true;
      $("choose-comments-file").disabled = false;
      $("demo-comments").disabled = false;
      updateStepAvailability();
      if (!$("step-3").hidden) renderStage();
    }
  });
  bind("stop-fetch", () => aborter?.abort());
  $("choose-comments-file").addEventListener("click", () => $("comments-file").click());
  bind("comments-file", async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      if (drawing || aborter) throw new Error("Hãy đợi thao tác hiện tại hoàn tất.");
      const options = sourceOptions();
      const imported = (await X.readFile(file)).map(X.normalizeImportedComment);
      const importSources = [...new Set(imported.map(c => c.post_url).filter(Boolean))].map(url => ({ url, platform: Comments.detectPostPlatform(url) || "manual", comment_count: imported.filter(c => c.post_url === url).length }));
      acceptComments({ comments: imported, sources: importSources }, options);
      notice(`Đã nhập ${imported.length} bình luận từ file.`, "success");
      if (hasCurrentComments()) step(2);
    } finally { e.target.value = ""; }
  }, "change");
  bind("demo-comments", () => {
    if (drawing || aborter || $("comments-file").dataset.busy) throw new Error("Hãy đợi thao tác hiện tại hoàn tất.");
    $("dry-run").checked = true; $("blacklist-mode").value = "off"; $("title").value ||= "HUIYI · Quà cuối tuần";
    const now = Date.now();
    const hoursAgo = h => new Date(now - h * 3600000).toISOString();
    const examples = [
      // TikTok hợp lệ (có #huiyi, tag bạn bè, đa dạng thời gian)
      { platform: "tiktok", uid: "tt_1001", username: "ngocanh.tea", display_name: "Ngọc Anh", text: "Rủ bạn tham gia cùng mình! @minhkhang @hamy #huiyi #quacuoituan", h: 1 },
      { platform: "tiktok", uid: "tt_1002", username: "minhkhang99", display_name: "Minh Khang", text: "Mong lần này gặp may 🍀 @baotran #huiyi", h: 2 },
      { platform: "tiktok", uid: "tt_1003", username: "hamy.daily", display_name: "Hà My", text: "Mình thích quà cuối tuần này! @ngocanh @tuankiet #huiyi #quacuoituan", h: 3 },
      { platform: "tiktok", uid: "tt_1004", username: "baotran_vn", display_name: "Bảo Trân", text: "Chúc chương trình thành công rực rỡ! #huiyi", h: 4 },
      { platform: "tiktok", uid: "tt_1005", username: "tuankiet.dev", display_name: "Tuấn Kiệt", text: "Mình đăng ký tham gia nhé @phuonglinh #huiyi", h: 5 },
      { platform: "tiktok", uid: "tt_1006", username: "phuonglinh.hb", display_name: "Phương Linh", text: "Hẹn mọi người lúc công bố kết quả. #huiyi #quacuoituan", h: 6 },
      { platform: "tiktok", uid: "tt_1007", username: "thanhvy_2k", display_name: "Thanh Vy", text: "Bộ quà nhìn xinh quá trời luôn! #huiyi", h: 8 },
      { platform: "tiktok", uid: "tt_1008", username: "giahuy.official", display_name: "Gia Huy", text: "Hy vọng có tên mình trong danh sách. #huiyi", h: 10 },
      // Facebook hợp lệ
      { platform: "facebook", uid: "100020001", username: "khanhlinh.nguyen", display_name: "Khánh Linh Nguyễn", text: "Đã theo dõi page lâu rồi, chúc mừng #huiyi nhé!", h: 12 },
      { platform: "facebook", uid: "100020002", username: "ducanh.tran", display_name: "Đức Anh Trần", text: "Tham gia minigame nhận quà cuối tuần #huiyi #quacuoituan", h: 14 },
      { platform: "facebook", uid: "100020003", username: "thao.vy.le", display_name: "Thảo Vy Lê", text: "Trà sữa HUIYI ngon xuất sắc #huiyi", h: 16 },
      { platform: "facebook", uid: "100020004", username: "hoangnam.pham", display_name: "Hoàng Nam Phạm", text: "Tag nhẹ @quynhnhu @anhkhoa vào chơi chung #huiyi", h: 20 },
      { platform: "facebook", uid: "100020005", username: "quynhnhu.vo", display_name: "Quỳnh Như Võ", text: "Quà xinh quá cho em xin 1 slot ạ #huiyi", h: 24 },
      { platform: "facebook", uid: "100020006", username: "anhkhoa.bui", display_name: "Anh Khoa Bùi", text: "Lần trước hụt rồi lần này phục thù #huiyi #quacuoituan", h: 28 },
      { platform: "tiktok", uid: "tt_1009", username: "maiphuong.sg", display_name: "Mai Phương", text: "Chúc mừng HUIYI ra mắt chương trình mới #huiyi", h: 32 },
      { platform: "facebook", uid: "100020007", username: "trung.kien.do", display_name: "Trung Kiên Đỗ", text: "Chơi là trúng #huiyi!", h: 36 },
      // Bình luận không có hashtag #huiyi (test lọc từ khóa)
      { platform: "tiktok", uid: "tt_1010", username: "hoai.thuong", display_name: "Hoài Thương", text: "Nhìn hấp dẫn quá, cho mình tham gia với!", h: 15 },
      { platform: "facebook", uid: "100020008", username: "quoc.bao", display_name: "Quốc Bảo", text: "Tuyệt vời quá shop ơi!", h: 18 },
      // Bình luận trùng cùng tài khoản (test lọc trùng sớm nhất / mới nhất)
      { platform: "tiktok", uid: "tt_1001", username: "ngocanh.tea", display_name: "Ngọc Anh", text: "Comment lần 2 tăng tương tác #huiyi", h: 0.5 },
      { platform: "facebook", uid: "100020001", username: "khanhlinh.nguyen", display_name: "Khánh Linh Nguyễn", text: "Bình luận thêm cho chắc #huiyi", h: 7 },
      { platform: "tiktok", uid: "tt_1003", username: "hamy.daily", display_name: "Hà My", text: "Up thêm 1 comment nữa #huiyi", h: 1.5 },
      // Reply (tự động bị loại vì chỉ lấy bình luận gốc)
      { platform: "tiktok", uid: "tt_1011", username: "reply.user1", display_name: "Minh Tú (Reply)", text: "Chơi chung đi bạn ơi #huiyi", h: 2, is_reply: true },
      { platform: "facebook", uid: "100020009", username: "reply.user2", display_name: "Lan Anh (Reply)", text: "OK tham gia liền #huiyi", h: 9, is_reply: true },
      // Bình luận của chủ kênh (test loại chủ kênh @huiyi_official)
      { platform: "tiktok", uid: "tt_host", username: "huiyi_official", display_name: "HUIYI Official", text: "Cảm ơn cả nhà đã tham gia minigame #huiyi!", h: 0.2 },
    ];
    const sample = examples.map((item, index) => X.normalizeImportedComment({
      platform: item.platform,
      id: `demo-${index + 1}`,
      uid: item.uid,
      username: item.username,
      display_name: item.display_name,
      profile_url: item.platform === "tiktok"
        ? `https://www.tiktok.com/@${item.username}`
        : `https://www.facebook.com/${item.username}`,
      post_url: item.platform === "tiktok"
        ? "https://www.tiktok.com/@huiyi_official/video/7400000000000000001"
        : "https://www.facebook.com/huiyitea/posts/100000000000001",
      comment_text: item.text,
      commented_at: hoursAgo(item.h),
      is_reply: Boolean(item.is_reply),
    }));
    const demoSources = [
      { platform: "tiktok", url: "https://www.tiktok.com/@huiyi_official/video/7400000000000000001", comment_count: sample.filter(c => c.platform === "tiktok").length },
      { platform: "facebook", url: "https://www.facebook.com/huiyitea/posts/100000000000001", comment_count: sample.filter(c => c.platform === "facebook").length },
    ];
    acceptComments({ comments: sample, sources: demoSources }, sourceOptions());
    step(2); notice(`Đã nạp ${sample.length} bình luận mẫu (TikTok + Facebook, kèm trùng/reply/chủ kênh) để test đầy đủ.`);
  });
  $("post-urls").addEventListener("input", () => {
    $("platform-preview").innerHTML = split($("post-urls").value).map(url => {
      const p = Comments.detectPostPlatform(url);
      if (p === "facebook" && /\/share\//i.test(url)) {
        return `<span class="pill">facebook · Nên mở lấy link gốc thay vì /share/</span>`;
      }
      return `<span class="pill">${UI.escape(p || "Link chưa hợp lệ")}</span>`;
    }).join("");
    updateSources();
  });
  $("fetch-replies").addEventListener("change", () => {
    $("include-replies").checked = $("fetch-replies").checked;
    updateSources();
  });
  $("step-1").querySelector(".options").addEventListener("input", updateSources);
  function editRules() { draftPending = true; updatePreview(); }
  $("rules-form").addEventListener("input", editRules);
  $("rules-form").addEventListener("change", e => {
    editRules();
    if (e?.target?.id === "blacklist-mode") {
      if (e.target.value === "within_days") $("blacklist-days").focus();
      else if (e.target.value === "same_campaign") $("campaign").focus();
    }
  });
  function debounce(fn, ms = 140) {
    let timer = null;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
  }
  $("preview-search").addEventListener("input", debounce(updatePreview, 120));
  $("eligible-table").addEventListener("click", e => {
    const button = e.target.closest("[data-exclude]");
    if (button) {
      const existing = $("excluded").value.trim();
      $("excluded").value = existing ? `${existing}\n${button.dataset.exclude}` : button.dataset.exclude;
      editRules();
    }
  });
  bind("sync-blacklist", syncBlacklist); bind("blacklist-refresh", syncBlacklist);
  function setStageExpanded(active) {
    stageExpanded = Boolean(active);
    $("stage").classList.toggle("is-expanded", stageExpanded);
    document.body.style.overflow = stageExpanded ? "hidden" : "";
    const button = $("fullscreen");
    button.textContent = stageExpanded ? "⛶ Thoát toàn màn hình" : "⛶ Toàn màn hình";
    button.setAttribute("aria-pressed", String(stageExpanded));
  }
  async function exitStageFullscreen() {
    setStageExpanded(false);
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); } catch (_) {}
    }
  }
  bind("fullscreen", async () => {
    if (stageExpanded || document.fullscreenElement) {
      await exitStageFullscreen();
    } else {
      setStageExpanded(true);
      try { await $("stage").requestFullscreen(); } catch (_) {}
    }
  });
  document.addEventListener("fullscreenchange", () => {
    const isNativeFs = document.fullscreenElement === $("stage");
    if (isNativeFs) {
      setStageExpanded(true);
    } else if (!pickingMedia && !isRecording()) {
      // Keep full-viewport stage when Chrome exits native fullscreen for screen-share picker
      setStageExpanded(false);
    }
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && stageExpanded && !document.fullscreenElement && !document.querySelector("dialog[open]")) {
      setStageExpanded(false);
    }
  });
  function winnerRow(entry, rank, note = "") {
    const { platform, user_key, username, display_name, profile_url, avatar_url, comment_text, comment_url, post_url } = entry;
    return { id: crypto.randomUUID(), platform, user_key, username, display_name, profile_url, avatar_url,
      comment_text, comment_url, post_url, role: "winner", rank_order: rank, status: "pending", status_note: note };
  }
  function participantName(entry) {
    return entry.display_name || entry.username || entry.user_key;
  }
  function renderStageTicket(ticket, entry = {}, winner = false, options = {}) {
    const name = participantName(entry) || "Đang chọn người trúng";
    const initials = ticket.querySelector(".stage-ticket-initials");
    const image = ticket.querySelector(".stage-ticket-image");
    const actionsEl = ticket.querySelector(".stage-ticket-actions");
    const avatar = UI.safeUrl(entry.avatar_url);
    const platform = { tiktok: "TikTok", facebook: "Facebook", manual: "Danh sách" }[entry.platform] || "";
    ticket.querySelector(".stage-ticket-rank").textContent = winner ? `🏆 Vị trí #${entry.rank_order}` : "";
    ticket.querySelector(".stage-ticket-name").textContent = name;
    ticket.querySelector(".stage-ticket-source").textContent = entry.username ? `@${entry.username}` : platform;
    ticket.querySelector(".stage-ticket-comment").textContent = entry.comment_text || "";
    if (actionsEl) {
      const parts = [];
      if (winner && options.showProfile) {
        const cmtLink = UI.link(entry.comment_url || entry.post_url, "Xem bình luận");
        if (cmtLink) parts.push(cmtLink);
        const profileLink = UI.link(entry.profile_url, "Mở Profile");
        if (profileLink) parts.push(profileLink);
      }
      if (winner && options.allowReroll && entry.id) {
        parts.push(`<button type="button" data-stage-reroll="${UI.escape(entry.id)}">↻ Quay lại</button>`);
      }
      actionsEl.innerHTML = parts.join("");
    }
    initials.textContent = participantName(entry)
      ? name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase()
      : "✦";
    if (!avatar) {
      image.hidden = true;
      image.removeAttribute("src");
      return;
    }
    if (avatar === image.getAttribute("src")) return;
    image.hidden = true;
    image.onload = () => { image.hidden = false; };
    image.onerror = () => { image.hidden = true; };
    image.src = avatar;
  }
  function stagePause(ms, signal) {
    if (signal.aborted) return Promise.resolve();
    return new Promise(resolve => {
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      }
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
    });
  }
  let soundEnabled = true, audioCtx = null;
  function getAudio() {
    if (!soundEnabled) return null;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === "suspended") audioCtx.resume();
      return audioCtx;
    } catch (_) { return null; }
  }
  function playTick(ratio = 0) {
    const ctx = getAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(480 + ratio * 440, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.045);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(now); osc.stop(now + 0.05);
  }
  function playFireworkPop() {
    const ctx = getAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    const len = Math.floor(ctx.sampleRate * 0.18);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.4);
    const src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
    src.buffer = buf;
    filter.type = "bandpass"; filter.frequency.setValueAtTime(950 + Math.random() * 600, now); filter.Q.value = 0.8;
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    src.connect(filter); filter.connect(gain); gain.connect(ctx.destination);
    src.start(now);
  }
  function playWinnerFanfare() {
    const ctx = getAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    // Warm bass hit + shimmering major-9th celebration arpeggio
    const bass = ctx.createOscillator(), bGain = ctx.createGain();
    bass.type = "sine";
    bass.frequency.setValueAtTime(140, now);
    bass.frequency.exponentialRampToValueAtTime(52, now + 0.35);
    bGain.gain.setValueAtTime(0.22, now);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    bass.connect(bGain); bGain.connect(ctx.destination);
    bass.start(now); bass.stop(now + 0.4);

    const notes = [523.25, 659.25, 783.99, 1046.5, 1174.66, 1318.51];
    notes.forEach((freq, i) => {
      const t = now + i * 0.065;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = i >= 3 ? "sine" : "triangle";
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.11, t + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.72);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(t); osc.stop(t + 0.75);
    });
  }
  $("sound-toggle")?.addEventListener("click", () => {
    soundEnabled = !soundEnabled;
    const btn = $("sound-toggle");
    btn.textContent = soundEnabled ? "🔊 Âm thanh" : "🔇 Tắt tiếng";
    btn.setAttribute("aria-pressed", String(soundEnabled));
  });

  // Screen Recording (Evidence Video) — enabled by default, toggleable
  function isRecording() {
    return Boolean(mediaRecorder && mediaRecorder.state === "recording");
  }
  function formatRecordDuration(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");
    return `${mm}:${ss}`;
  }
  function updateRecordButton() {
    const btn = $("record-toggle");
    if (!btn) return;
    if (isRecording()) {
      btn.dataset.recording = "true";
      btn.setAttribute("aria-pressed", "true");
      btn.textContent = `⏺ Đang ghi ${formatRecordDuration(Date.now() - recordStartedAt)}`;
      btn.title = "Bấm để dừng quay màn hình ngay";
    } else {
      delete btn.dataset.recording;
      btn.setAttribute("aria-pressed", String(recordEnabled));
      btn.textContent = recordEnabled ? "⏺ Quay màn hình" : "○ Tắt quay màn hình";
      btn.title = recordEnabled
        ? "Đang bật: tự động quay màn hình khi bắt đầu quay thưởng (bấm để tắt)"
        : "Đang tắt quay màn hình (bấm để bật)";
    }
  }
  function clearRecordedVideo() {
    recordedVideoBlob = null;
    recordedChunks = [];
  }
  function pickRecordingMime() {
    if (typeof MediaRecorder === "undefined") return "";
    const candidates = [
      "video/mp4;codecs=avc1,mp4a.40.2",
      "video/mp4",
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ];
    return candidates.find(type => MediaRecorder.isTypeSupported(type)) || "";
  }
  function cleanupStream() {
    if (recordTimer) { clearInterval(recordTimer); recordTimer = null; }
    if (mediaStream) {
      mediaStream.getTracks().forEach(track => { try { track.stop(); } catch (_) {} });
      mediaStream = null;
    }
  }
  async function startScreenRecording() {
    if (!recordEnabled || isRecording()) return false;
    if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === "undefined") {
      notice("Trình duyệt không hỗ trợ quay màn hình tự động; tiếp tục quay thưởng bình thường.", "");
      return false;
    }
    clearRecordedVideo();
    let stream = null;
    pickingMedia = true;
    try {
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: "browser", frameRate: { ideal: 30 } },
          audio: true,
          preferCurrentTab: true,
        });
      } catch (err) {
        if (err && (err.name === "NotAllowedError" || err.name === "AbortError")) {
          notice("Đã bỏ qua quay màn hình — tiếp tục quay thưởng bình thường.", "");
          return false;
        }
        // Fallback without tab audio on browsers that reject audio capture
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        } catch (_) {
          notice("Không thể mở quay màn hình — tiếp tục quay thưởng bình thường.", "");
          return false;
        }
      }
    } finally {
      setTimeout(() => { pickingMedia = false; }, 300);
    }

    const mimeType = pickRecordingMime();
    recordedChunks = [];
    mediaStream = stream;
    try {
      mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch (_) {
      mediaRecorder = new MediaRecorder(stream);
    }
    const actualMime = mediaRecorder.mimeType || mimeType || "video/webm";
    recordedVideoExt = actualMime.includes("mp4") ? "mp4" : "webm";

    mediaRecorder.ondataavailable = event => {
      if (event.data && event.data.size > 0) recordedChunks.push(event.data);
    };
    recordStopPromise = new Promise(resolve => {
      mediaRecorder.onstop = () => {
        if (recordedChunks.length) {
          recordedVideoBlob = new Blob(recordedChunks, { type: actualMime });
        }
        cleanupStream();
        mediaRecorder = null;
        updateRecordButton();
        renderResults();
        resolve(recordedVideoBlob);
      };
    });

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        if (isRecording()) mediaRecorder.stop();
      };
    }

    recordStartedAt = Date.now();
    mediaRecorder.start(500);
    recordTimer = setInterval(updateRecordButton, 500);
    updateRecordButton();
    return true;
  }
  async function stopScreenRecording() {
    if (!mediaRecorder) return recordedVideoBlob;
    const pending = recordStopPromise;
    try {
      if (mediaRecorder.state !== "inactive") mediaRecorder.stop();
    } catch (_) {
      cleanupStream();
      mediaRecorder = null;
      updateRecordButton();
      return recordedVideoBlob;
    }
    return pending ? await pending : recordedVideoBlob;
  }
  $("record-toggle")?.addEventListener("click", async () => {
    if (isRecording()) {
      await stopScreenRecording();
      notice("Đã dừng quay màn hình. Bạn có thể tải video bằng chứng sau khi hoàn tất.", "success");
      return;
    }
    recordEnabled = !recordEnabled;
    updateRecordButton();
  });
  updateRecordButton();

  let fxFrameId = null, fxTimers = [];
  function stopFireworks() {
    if (fxFrameId) { cancelAnimationFrame(fxFrameId); fxFrameId = null; }
    fxTimers.forEach(t => clearTimeout(t));
    fxTimers = [];
    const canvas = $("stage-fx");
    if (canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }
  function launchFireworks() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const stage = $("stage"), canvas = $("stage-fx");
    if (!stage || !canvas) return;
    stopFireworks();

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let width = stage.clientWidth, height = stage.clientHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const glowPalette = ["#ffffff", "#f4f4f5", "#fecdd3", "#fff5f5", "#ff3b5c", "#ffffff"];
    const confettiPalette = ["#ffffff", "#f4f4f5", "#e4e4e7", "#ef4444", "#c8102e", "#ffffff"];
    const rockets = [], sparks = [], ribbons = [], rings = [];

    function explode(cx, cy, count = 68, scale = 1.15) {
      playFireworkPop();
      rings.push({ x: cx, y: cy, r: 8, maxR: 120 * scale, alpha: 0.85, color: "#ffffff" });
      rings.push({ x: cx, y: cy, r: 4, maxR: 75 * scale, alpha: 0.8, color: "#fecdd3" });
      const primary = glowPalette[Math.floor(Math.random() * 4)];
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.22;
        const speed = (2.2 + Math.random() * 6.8) * scale;
        const isGlitter = Math.random() < 0.35;
        sparks.push({
          x: cx, y: cy, px: cx, py: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.7,
          gravity: isGlitter ? 0.055 : 0.095,
          drag: isGlitter ? 0.945 : 0.968,
          size: isGlitter ? 2.8 : 2.0 + Math.random() * 2.2,
          color: Math.random() < 0.55 ? primary : glowPalette[Math.floor(Math.random() * glowPalette.length)],
          alpha: 1,
          decay: 0.011 + Math.random() * 0.01,
          twinkle: isGlitter,
        });
      }
    }

    function shootRocket(targetX, targetY, scale = 1.1) {
      const startX = targetX + (Math.random() - 0.5) * 140;
      const startY = height + 12;
      const frames = 22 + Math.floor(Math.random() * 10);
      rockets.push({
        x: startX, y: startY, px: startX, py: startY,
        vx: (targetX - startX) / frames,
        vy: (targetY - startY) / frames,
        life: frames,
        scale,
        color: "#ffffff",
      });
    }

    function fireCannons(count = 64) {
      for (const side of [0, 1]) {
        const ox = side === 0 ? 18 : width - 18;
        const oy = height - 24;
        for (let i = 0; i < count; i++) {
          const baseAngle = side === 0 ? -Math.PI * 0.34 : -Math.PI * 0.66;
          const angle = baseAngle + (Math.random() - 0.5) * 0.68;
          const speed = 7 + Math.random() * 11;
          ribbons.push({
            x: ox, y: oy,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            w: 8 + Math.random() * 6,
            h: 4 + Math.random() * 5,
            rot: Math.random() * Math.PI * 2,
            vRot: (Math.random() - 0.5) * 0.28,
            tilt: Math.random() * Math.PI * 2,
            vTilt: 0.14 + Math.random() * 0.14,
            color: confettiPalette[Math.floor(Math.random() * confettiPalette.length)],
            alpha: 1,
            decay: 0.0045 + Math.random() * 0.004,
            star: Math.random() < 0.18,
          });
        }
      }
    }

    // Immediate Opening Blast: Dual Confetti Cannons + Center Burst
    fireCannons(58);
    explode(width * 0.5, height * 0.28, 76, 1.25);

    // 7 Staggered Launching Gala Rockets
    const schedule = [
      [140, 0.2, 0.24, 1.1],
      [260, 0.8, 0.24, 1.1],
      [520, 0.34, 0.18, 1.18],
      [760, 0.68, 0.2, 1.18],
      [1080, 0.5, 0.16, 1.3],
      [1420, 0.22, 0.32, 1.05],
      [1680, 0.78, 0.3, 1.05],
    ];
    for (const [delay, rx, ry, sc] of schedule) {
      fxTimers.push(setTimeout(() => shootRocket(width * rx, height * ry, sc), delay));
    }
    fxTimers.push(setTimeout(() => fireCannons(36), 950));
    fxTimers.push(setTimeout(() => { fxTimers = []; }, 1900));

    function frame() {
      ctx.clearRect(0, 0, width, height);

      // Additive glowing layer for rockets, rings, sparks (zero per-particle save/restore)
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";

      for (let i = rockets.length - 1; i >= 0; i--) {
        const rk = rockets[i];
        rk.px = rk.x; rk.py = rk.y;
        rk.x += rk.vx; rk.y += rk.vy;
        rk.life--;
        ctx.globalAlpha = 1;
        ctx.strokeStyle = rk.color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(rk.px, rk.py);
        ctx.lineTo(rk.x, rk.y);
        ctx.stroke();
        sparks.push({
          x: rk.x, y: rk.y, px: rk.x, py: rk.y,
          vx: (Math.random() - 0.5) * 0.9, vy: 0.8 + Math.random() * 0.8,
          gravity: 0.04, drag: 0.94, size: 2, color: "#ffffff", alpha: 0.85, decay: 0.05, twinkle: false,
        });
        if (rk.life <= 0) {
          explode(rk.x, rk.y, 64, rk.scale);
          rockets.splice(i, 1);
        }
      }

      ctx.lineWidth = 3;
      for (let i = rings.length - 1; i >= 0; i--) {
        const ring = rings[i];
        ring.r += (ring.maxR - ring.r) * 0.16;
        ring.alpha -= 0.032;
        if (ring.alpha <= 0) { rings.splice(i, 1); continue; }
        ctx.globalAlpha = Math.max(0, ring.alpha);
        ctx.strokeStyle = ring.color;
        ctx.beginPath();
        ctx.arc(ring.x, ring.y, ring.r, 0, Math.PI * 2);
        ctx.stroke();
      }

      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.px = p.x; p.py = p.y;
        p.vx *= p.drag; p.vy = p.vy * p.drag + p.gravity;
        p.x += p.vx; p.y += p.vy;
        p.alpha -= p.decay;
        if (p.alpha <= 0) { sparks.splice(i, 1); continue; }
        const flick = p.twinkle ? (0.45 + Math.random() * 0.55) : 1;
        ctx.globalAlpha = Math.max(0, p.alpha * flick);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size;
        ctx.beginPath();
        ctx.moveTo(p.px, p.py);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      ctx.restore();

      // Crisp metallic confetti ribbons & stars
      for (let i = ribbons.length - 1; i >= 0; i--) {
        const r = ribbons[i];
        r.vx *= 0.978;
        r.vy = r.vy * 0.978 + 0.13;
        r.x += r.vx + Math.sin(r.tilt) * 0.8;
        r.y += r.vy;
        r.rot += r.vRot;
        r.tilt += r.vTilt;
        r.alpha -= r.decay;
        if (r.alpha <= 0 || r.y > height + 30) { ribbons.splice(i, 1); continue; }
        ctx.save();
        ctx.globalAlpha = Math.max(0, r.alpha);
        ctx.translate(r.x, r.y);
        ctx.rotate(r.rot);
        ctx.fillStyle = r.color;
        if (r.star) {
          const s = r.w * 0.65;
          ctx.beginPath();
          for (let k = 0; k < 4; k++) {
            const a = (k * Math.PI) / 2;
            ctx.lineTo(Math.cos(a) * s, Math.sin(a) * s);
            ctx.lineTo(Math.cos(a + Math.PI / 4) * s * 0.35, Math.sin(a + Math.PI / 4) * s * 0.35);
          }
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.fillRect(-r.w / 2, -r.h / 2, r.w, r.h * Math.abs(Math.cos(r.tilt)) + 1.5);
        }
        ctx.restore();
      }

      if (rockets.length || sparks.length || ribbons.length || rings.length || fxTimers.length) {
        fxFrameId = requestAnimationFrame(frame);
      } else {
        fxFrameId = null;
      }
    }
    fxFrameId = requestAnimationFrame(frame);
  }
  async function presentDraw(draw, eligible, countdown, statusLabel = "Đang quay thưởng") {
    stopFireworks();
    const presentation = new AbortController();
    stagePresentation = presentation;
    const { signal } = presentation;
    const stage = $("stage"), counter = $("stage-count");
    const progress = $("stage-progress");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    $("stage-title").textContent = draw.title;
    $("stage-results").replaceChildren();
    $("skip-reveal").hidden = false;
    $("reroll-spotlight").hidden = true;
    $("go-to-results").hidden = true;
    document.querySelector(".stage-controls").hidden = true;
    try {
      stage.dataset.phase = "drawing";
      $("stage-status").textContent = statusLabel;
      $("stage-subtitle").textContent = `${eligible.length} phiếu đang tham gia lượt này`;
      $("stage-shuffle").hidden = false;
      $("stage-clock").hidden = false;
      $("stage-name").hidden = true;
      const ticket = $("stage-ticket");
      ticket.setAttribute("aria-hidden", "true");
      renderStageTicket(ticket);
      const duration = countdown * 1000;
      const started = performance.now();
      let previous = -1;
      while (!signal.aborted) {
        const elapsed = performance.now() - started;
        const ratio = Math.min(1, elapsed / duration);
        const remaining = Math.max(0, duration - elapsed);
        counter.textContent = Math.ceil(remaining / 1000);
        progress.value = remaining / duration;
        if (!remaining) break;
        if (!reducedMotion && eligible.length) {
          const index = E.randomIntBelow(eligible.length - Number(previous >= 0 && eligible.length > 1));
          const next = eligible.length > 1 && previous >= 0 && index >= previous ? index + 1 : index;
          renderStageTicket(ticket, eligible[next]);
          ticket.classList.remove("ticket-tick");
          void ticket.offsetWidth;
          ticket.classList.add("ticket-tick");
          playTick(ratio);
          previous = next;
        }
        // High-speed start (75ms) -> dramatic last-second slowdown (290ms)
        const tickMs = reducedMotion ? 1000 : Math.round(75 + Math.pow(ratio, 2.2) * 215);
        await stagePause(Math.min(tickMs, remaining), signal);
      }
      ticket.classList.remove("ticket-tick");
      stage.dataset.phase = signal.aborted ? "complete" : "winner";
      if (!signal.aborted) {
        playWinnerFanfare();
        launchFireworks();
      }
    } finally {
      $("skip-reveal").hidden = true;
      stagePresentation = null;
    }
  }
  $("skip-reveal").addEventListener("click", () => stagePresentation?.abort());
  async function rerollOnStage(winnerId) {
    if (!current || drawing || aborter || updatingWinner || $("save-draw").dataset.busy) return;
    const winner = current.winners.find(w => w.id === winnerId && w.role === "winner" && w.status !== "disqualified");
    if (!winner) return;
    if (winner.status === "confirmed") {
      notice(`Vị trí #${winner.rank_order} đã được xác nhận, không thể quay lại.`, "error");
      return;
    }
    const countdown = Number($("countdown").value);
    const eligibleAll = current.preview?.eligible || [];
    const pool = remainingPool(eligibleAll, current.winners);
    if (!current.saved && !pool.length) {
      notice("Đã hết bình luận hợp lệ để quay lại vị trí này.", "error");
      return;
    }
    drawing = true;
    try {
      const note = "Quay lại trên sân khấu";
      let replacement = null;
      if (current.saved) {
        const replacementId = await db().rerollWinner(current.draw.id, winner.id, note);
        await reloadCurrent();
        await syncBlacklist();
        replacement = current.winners.find(w => w.id === replacementId) || null;
        if (!replacement) {
          notice(`Đã loại vị trí #${winner.rank_order} nhưng không còn bình luận hợp lệ để thay thế.`, "error");
          return;
        }
        spotlightWinnerId = replacement.id;
        await presentDraw(current.draw, pool.length ? pool : [replacement], countdown, `Đang quay lại vị trí #${winner.rank_order}`);
      } else {
        const picked = E.pickReplacement(eligibleAll, current.winners);
        if (!picked) {
          notice("Đã hết bình luận hợp lệ để quay lại vị trí này.", "error");
          return;
        }
        winner.status = "disqualified";
        winner.status_note = note;
        replacement = winnerRow(picked, winner.rank_order, "Được chọn khi quay lại trên sân khấu");
        current.winners.push(replacement);
        spotlightWinnerId = replacement.id;
        persist();
        await presentDraw(current.draw, pool, countdown, `Đang quay lại vị trí #${winner.rank_order}`);
      }
      notice(`Đã quay lại vị trí #${winner.rank_order}: ${participantName(replacement)}.`, "success");
    } finally {
      drawing = false;
      renderResults();
    }
  }
  bind("reroll-spotlight", async () => {
    if (!current) return;
    const active = activeWinners(current.winners);
    const spotlight = active.find(w => w.id === spotlightWinnerId) || active[active.length - 1];
    if (spotlight) await rerollOnStage(spotlight.id);
  });
  $("stage-results").addEventListener("click", async e => {
    const button = e.target.closest("[data-stage-reroll]");
    if (!button || button.disabled || drawing) return;
    try { await rerollOnStage(button.dataset.stageReroll); }
    catch (error) { notice(error.message, "error"); }
  });
  bind("start-draw", async () => {
    if (drawing || aborter || updatingWinner || $("comments-file").dataset.busy || $("save-draw").dataset.busy) {
      throw new Error("Hãy đợi thao tác hiện tại hoàn tất.");
    }
    const startingNew = !current || draftPending || sourceChanged();
    const countdown = Number($("countdown").value);

    // Tiếp tục quay giải kế tiếp (#2, #3...) trong cùng đợt hiện tại
    if (!startingNew) {
      const active = activeWinners(current.winners);
      const target = Math.max(1, Number(current.draw.rules_snapshot?.winner_count) || 1);
      if (active.length >= target) return;
      const eligibleAll = current.preview?.eligible || [];
      const pool = remainingPool(eligibleAll, current.winners);
      if (!pool.length) {
        notice("Đã hết bình luận hợp lệ để quay thêm.", "error");
        return;
      }
      const nextRank = nextMissingRank(active, target);
      drawing = true;
      try {
        const picked = E.pickReplacement(eligibleAll, current.winners);
        if (!picked) {
          notice("Đã hết bình luận hợp lệ để quay thêm.", "error");
          return;
        }
        const row = winnerRow(picked, nextRank);
        current.winners.push(row);
        spotlightWinnerId = row.id;
        persist();
        await presentDraw(current.draw, pool, countdown, `Đang quay vị trí #${nextRank}`);
        const doneCount = activeWinners(current.winners).length;
        notice(
          doneCount >= target
            ? `Đã quay đủ ${doneCount}/${target} vị trí. Có thể quay lại vị trí chưa đạt hoặc bấm Hoàn tất & lưu kết quả.`
            : `Đã quay vị trí #${nextRank}: ${participantName(row)}. Bấm Quay vị trí #${nextMissingRank(activeWinners(current.winners), target)} hoặc Quay lại nếu chưa đạt.`,
          "success"
        );
      } finally {
        drawing = false;
        renderResults();
      }
      return;
    }

    // Bắt đầu đợt quay mới — quay giải #1 trước
    if (!hasCurrentComments()) throw new Error("Hãy tải bình luận ở bước Bài viết trước khi quay.");
    const cfg = rules(), dry = $("dry-run").checked;
    const title = $("title").value.trim();
    if (!title) {
      step(2);
      $("title").focus();
      throw new Error("Hãy nhập tên chương trình.");
    }
    if (!Number.isInteger(cfg.winner_count) || cfg.winner_count < 1 || cfg.winner_count > 50) throw new Error("Số người nhận giải phải từ 1 đến 50.");
    if (cfg.date_from && cfg.date_to && cfg.date_from > cfg.date_to) throw new Error("Thời gian bắt đầu phải trước thời gian kết thúc.");
    if (cfg.blacklist_mode === "within_days" && (!Number.isFinite(cfg.blacklist_days) || cfg.blacklist_days < 1)) throw new Error("Hãy nhập số ngày hợp lệ (tối thiểu 1 ngày) để lọc Blacklist.");
    if (cfg.blacklist_mode === "same_campaign" && !cfg.campaign_name) throw new Error("Hãy nhập tên chiến dịch để lọc Blacklist cùng chiến dịch.");
    if (!dry && !session) throw new Error("Đăng nhập trước khi quay thật.");
    const publish = !dry && $("is-public").checked;
    // Start screen recording immediately inside the click gesture before any async DB calls
    let startedRecordingHere = false;
    if (recordEnabled && !isRecording()) {
      startedRecordingHere = await startScreenRecording();
    }
    let drawLaunched = false;
    drawing = true;
    try {
      if (!dry) {
        await refreshAuth();
        if (!session) throw new Error("Đăng nhập trước khi quay thật.");
        if (cfg.blacklist_mode !== "off") await syncBlacklist();
      }
      const filtered = E.filterComments(comments, blacklist, cfg);
      if (!filtered.eligible.length) throw new Error("Không có bình luận hợp lệ để quay.");
      if (current && !current.saved && !current.draw.is_dry_run) {
        await exitStageFullscreen();
        if (!await ask("Kết quả trước chưa lưu. Bạn có muốn thay bằng đợt quay mới?")) return;
      }
      const picked = E.pickReplacement(filtered.eligible, []);
      if (!picked) throw new Error("Không có bình luận hợp lệ để quay.");
      const firstRow = winnerRow(picked, 1);
      current = {
        draw: {
          id: crypto.randomUUID(), draw_code: E.generateDrawCode(), title, campaign_name: cfg.campaign_name,
          source_posts: sources.slice(), rules_snapshot: cfg, ...filtered.stats,
          is_public: publish, is_dry_run: dry, created_at: new Date().toISOString(),
        },
        winners: [firstRow],
        preview: filtered,
        saved: false,
      };
      spotlightWinnerId = firstRow.id;
      draftPending = false;
      drawLaunched = true;
      // Persist before starting animation: a refresh must not silently draw again.
      persist();
      await presentDraw(current.draw, filtered.eligible, countdown, cfg.winner_count > 1 ? "Đang quay vị trí #1" : "Đang quay thưởng");
      renderResults();
      notice(
        cfg.winner_count > 1
          ? `Đã quay vị trí #1: ${participantName(firstRow)}. Nếu chưa đạt bấm Quay lại, hoặc bấm Quay vị trí #2.`
          : `Đã quay xong: ${participantName(firstRow)}. Nếu chưa đạt bấm Quay lại, hoặc bấm Hoàn tất & lưu kết quả.`,
        "success"
      );
    } finally {
      if (startedRecordingHere && !drawLaunched) {
        await stopScreenRecording();
        clearRecordedVideo();
      }
      drawing = false;
      renderResults();
    }
  });
  bind("save-draw", saveCurrent);
  bind("copy-code", async () => {
    if (!current?.draw?.draw_code) throw new Error("Chưa có mã kết quả.");
    await navigator.clipboard.writeText(current.draw.draw_code);
    notice("Đã sao chép mã kết quả.", "success");
  });
  bind("copy-certificate", async () => {
    if (!current?.saved || current.draw.is_dry_run || !current.draw.is_public) throw new Error("Cần lưu đợt quay thật trước khi chia sẻ chứng nhận.");
    await navigator.clipboard.writeText(certificateUrl(current.draw.draw_code));
    notice("Đã sao chép link chứng nhận.", "success");
  });
  bind("download-video", () => {
    if (!recordedVideoBlob || !recordedVideoBlob.size) throw new Error("Chưa có video quay màn hình cho đợt quay này.");
    const code = current?.draw?.draw_code || "giveaway";
    X.download(recordedVideoBlob, `${code}-bang-chung.${recordedVideoExt}`);
    notice("Đã bắt đầu tải video bằng chứng.", "success");
  });
  document.querySelectorAll("[data-image]").forEach(button => button.addEventListener("click", async () => { try { if (!current) throw new Error("Chưa có kết quả quay."); await window.GiveawayCertificate.download(current.draw, current.winners, button.dataset.image); } catch (error) { notice(error.message, "error"); } }));
  bind("export-draw", async () => { if (!current) throw new Error("Chưa có kết quả quay."); await X.exportDraw(current.draw, current.winners, current.preview); if (!current.preview) notice("Đã xuất kết quả. Bình luận nguồn của đợt lịch sử chỉ có trong báo cáo xuất tại thời điểm quay."); });
  bind("new-draw", async () => { if (drawing || aborter || updatingWinner) return; if (current && !current.saved && !current.draw.is_dry_run && !await ask("Kết quả chưa lưu Supabase. Bạn đã tải báo cáo và muốn tạo đợt mới?")) return; if (isRecording()) await stopScreenRecording(); clearRecordedVideo(); current = null; spotlightWinnerId = null; localStorage.removeItem(DRAFT_KEY); if ($("result-dialog").open) { clearDialogNotice($("result-dialog")); $("result-dialog").close(); } renderResults(); step(1); notice("Đã tạo đợt mới. Có thể dùng lại bình luận và luật hiện tại."); });
  ["blacklist-search", "blacklist-platform", "blacklist-status"].forEach(id => $(id).addEventListener("input", renderBlacklist));
  bind("blacklist-add", () => $("blacklist-dialog").showModal());
  bind("blacklist-form", async () => { const row = { platform: $("manual-platform").value, username: $("manual-username").value.trim().replace(/^@/, "").toLowerCase(), display_name: $("manual-name").value.trim(), profile_url: $("manual-profile").value.trim(), campaign_name: $("manual-campaign").value.trim(), reason: $("manual-reason").value, expires_at: asIso("manual-expiry") }; row.user_key = $("manual-key").value.trim() || E.buildUserKey(row.platform, row); if (!row.user_key) throw new Error("Cần user_key hoặc username / profile để định danh."); await db().addToBlacklist([row]); $("blacklist-dialog").close(); await syncBlacklist(); }, "submit");
  $("blacklist-table").addEventListener("click", async e => { const button = e.target.closest("[data-unban], [data-extend]"); if (!button || button.disabled) return; button.disabled = true; try { if (button.dataset.unban) await db().unbanBlacklistEntry(button.dataset.unban); else { const row = blacklist.find(b => b.id === button.dataset.extend); if (!row.expires_at) { notice("Tài khoản này đã bị chặn vĩnh viễn, không cần gia hạn."); return; } await db().updateBlacklistExpiry(row.id, new Date(Math.max(Date.now(), row.expires_at ? new Date(row.expires_at).getTime() : Date.now()) + 30 * 86400000).toISOString()); } await syncBlacklist(); } catch (error) { notice(error.message, "error"); } finally { button.disabled = false; } });
  bind("blacklist-export", () => X.exportSheets({ Blacklist: blacklist }, "giveaway-blacklist.xlsx"));
  bind("blacklist-file", async e => { const file = e.target.files[0]; if (!file) return; try { const rows = (await X.readFile(file)).filter(row => row.is_active !== false && !/^(false|0)$/i.test(String(row.is_active))).map(row => { const c = X.normalizeImportedComment(row); return { platform: c.platform, user_key: c.user_key, username: c.username, display_name: c.display_name, profile_url: c.profile_url, campaign_name: String(row.campaign_name || ""), reason: String(row.reason || "Nhập Blacklist từ file"), expires_at: row.expires_at || null }; }); if (rows.some(r => !r.user_key)) throw new Error("File có dòng thiếu định danh. Cần platform và user_key / username."); await db().addToBlacklist(rows); await syncBlacklist(); } finally { e.target.value = ""; } }, "change");
  bind("history-refresh", syncHistory);
  ["history-search", "history-dry"].forEach(id => $(id).addEventListener("input", renderHistory));
  $("history-list").addEventListener("click", async e => { const button = e.target.closest("[data-history]"); if (!button || drawing || updatingWinner) return; try { if (current && !current.saved && !current.draw.is_dry_run && !await ask("Thay kết quả chưa lưu bằng đợt quay trong lịch sử?")) return; const detail = await db().fetchDrawDetail(button.dataset.history); current = { draw: detail.draw, winners: detail.winners, saved: true }; persist(); openResultDialog(); } catch (error) { notice(error.message, "error"); } });
  const restored = readJson(DRAFT_KEY, null);
  if (restored?.draw?.id && Array.isArray(restored.winners)) {
    current = restored; renderResults(); step(3); notice("Đã khôi phục kết quả gần nhất trên trình duyệt. Bấm Hoàn tất & lưu kết quả để xem hoặc lưu lại.");
  } else if (typeof sessionStorage !== "undefined") {
    try {
      const cached = JSON.parse(sessionStorage.getItem(COMMENTS_CACHE_KEY) || "null");
      if (cached && Array.isArray(cached.comments) && cached.comments.length && Date.now() - cached.at < 30 * 60000) {
        if (cached.postUrlsText) $("post-urls").value = cached.postUrlsText;
        comments = cached.comments;
        sources = Array.isArray(cached.sources) ? cached.sources : [];
        loadedSource = { signature: sourceSignature(sourceOptions(), cached.apify), apify: Boolean(cached.apify) };
      }
    } catch (_) { /* Ignore corrupted cache */ }
  }
  C.clearLegacyLocalKeys?.();
  renderBlacklist(); renderHistory(); updateSources();
  renderApifyStatus(); renderSupabaseStatus(); renderFbGraphState();
  const savedFbToken = C.getFacebookToken();
  if (savedFbToken && FbGraph) {
    connectFbGraph(savedFbToken, true).catch(() => renderFbGraphState());
  }
  window.addEventListener("pageshow", renderApifyStatus);
  window.addEventListener("storage", event => {
    if (!event.key || [C.STORAGE_KEYS.APIFY_TOKEN, C.STORAGE_KEYS.APIFY_KEY_POOL].includes(event.key)) renderApifyStatus();
  });
  if (C.getSupabaseConfig().isConfigured) refreshAuth().then(() => session && Promise.all([syncBlacklist(), syncHistory(), syncStudioSecrets(true)])).catch(error => notice(error.message, "error"));
})();
