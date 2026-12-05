(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const STORAGE_TOKEN_KEY = "tiktok_tracker_apify_token";
  const STORAGE_KEY_POOL = "tiktok_tracker_key_pool";
  const STORAGE_CHANNELS_KEY = "tiktok_tracker_channels_draft";
  const STORAGE_PLATFORM_KEY = "tiktok_tracker_platform";
  const STORAGE_LAST_REPORT_KEY = "tiktok_tracker_last_report";
  const POSTS_PAGE_SIZE = 200;

  let isRunning = false;
  let abortController = null;
  let activePlatform = "tiktok";
  let activeTab = "channels";
  let currentReport = null;
  let postsVisibleLimit = POSTS_PAGE_SIZE;
  let keyPool = [];
  let keyImportVersion = 0;
  let keyVerificationPromise = null;
  let keyVerificationPool = null;
  let pendingKeyImports = 0;
  let isPreparingAudit = false;
  let manualTokenValidation = null;
  let supabaseService = null;
  let supabaseSession = null;
  const sessionReports = [];

  const fmt = (n) =>
    n === null || n === undefined || n === ""
      ? "—"
      : Number(n).toLocaleString("en-US");

  const PLATFORM_UI = {
    tiktok: {
      label: "Danh sách kênh TikTok",
      placeholder:
        "Nhập mỗi dòng 1 kênh (hỗ trợ @username, username, hoặc link TikTok)\nVí dụ:\n@kenh_tiktok_1\nkenh_tiktok_2\nhttps://www.tiktok.com/@kenh_tiktok_3",
      note: "",
      unit: "kênh",
    },
    facebook_posts: {
      label: "Danh sách Fanpage / Profile Facebook",
      placeholder:
        "Nhập mỗi dòng 1 link Fanpage hoặc username (chỉ hỗ trợ trang công khai)\nVí dụ:\nhttps://www.facebook.com/huiyitea.t001\nhuiyitea.t002\nhttps://www.facebook.com/profile.php?id=1000123456789",
      note: "Chỉ hỗ trợ Fanpage/Profile công khai · Bài ảnh/chữ không có Views & Saves công khai.",
      unit: "page",
    },
    facebook_reels: {
      label: "Danh sách Fanpage / Profile Facebook Reels",
      placeholder:
        "Nhập mỗi dòng 1 link Fanpage hoặc username (tool tự trỏ sang /reels/)\nVí dụ:\nhttps://www.facebook.com/huiyitea.t001\nhttps://www.facebook.com/huiyitea.t001/reels/\nhuiyitea.t002",
      note: "Tự trỏ sang /reels/ · Nên chỉnh 'Số bài tối đa / kênh' vừa đủ (vd 10–20 cho 7 ngày) để tiết kiệm credit Apify.",
      unit: "page",
    },
  };

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtChannel(ch, platform) {
    return window.TikTokApify.formatChannelDisplay(ch, platform || "tiktok");
  }

  function channelsDraftKey(platform) {
    return platform === "tiktok"
      ? STORAGE_CHANNELS_KEY
      : `${STORAGE_CHANNELS_KEY}_${platform}`;
  }

  function toIsoDate(d) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  function isoToDmy(isoStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoStr || "").trim());
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoStr || "");
  }

  function parseDmyToIso(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    let dd, mm, yyyy;
    const dmy = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(s);
    const iso = /^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})$/.exec(s);
    if (dmy) {
      dd = parseInt(dmy[1], 10);
      mm = parseInt(dmy[2], 10);
      yyyy = parseInt(dmy[3], 10);
    } else if (iso) {
      yyyy = parseInt(iso[1], 10);
      mm = parseInt(iso[2], 10);
      dd = parseInt(iso[3], 10);
    } else {
      return "";
    }
    if (yyyy < 2000 || yyyy > 2100 || mm < 1 || mm > 12 || dd < 1 || dd > 31) {
      return "";
    }
    const test = new Date(yyyy, mm - 1, dd);
    if (
      test.getFullYear() !== yyyy ||
      test.getMonth() !== mm - 1 ||
      test.getDate() !== dd
    ) {
      return "";
    }
    return `${yyyy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
  }

  function setDateInput(textId, pickerId, isoStr) {
    const textEl = $(textId);
    const pickerEl = $(pickerId);
    if (textEl) {
      textEl.value = isoToDmy(isoStr);
      textEl.classList.remove("input-invalid");
    }
    if (pickerEl) {
      pickerEl.value = isoStr || "";
    }
  }

  function setupDateField(textId, pickerId) {
    const textEl = $(textId);
    const pickerEl = $(pickerId);
    if (!textEl || !pickerEl) return;

    const clearPresetActive = () => {
      document
        .querySelectorAll("#datePresets .chip")
        .forEach((c) => c.classList.remove("active"));
    };

    textEl.addEventListener("input", (e) => {
      clearPresetActive();
      if (
        e.inputType === "deleteContentBackward" ||
        e.inputType === "deleteContentForward"
      ) {
        textEl.classList.remove("input-invalid");
        return;
      }
      const val = textEl.value;
      if (/^\d{3,}$/.test(val) || /^\d{2}\/\d{3,}$/.test(val)) {
        const digits = val.replace(/\D/g, "").slice(0, 8);
        let formatted = digits;
        if (digits.length >= 5) {
          formatted = `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
        } else if (digits.length >= 3) {
          formatted = `${digits.slice(0, 2)}/${digits.slice(2)}`;
        }
        textEl.value = formatted;
      }
      const iso = parseDmyToIso(textEl.value);
      if (iso) {
        pickerEl.value = iso;
        textEl.classList.remove("input-invalid");
      }
    });

    textEl.addEventListener("blur", () => {
      const iso = parseDmyToIso(textEl.value);
      if (iso) {
        textEl.value = isoToDmy(iso);
        pickerEl.value = iso;
        textEl.classList.remove("input-invalid");
      } else if (textEl.value.trim()) {
        textEl.classList.add("input-invalid");
      }
    });

    pickerEl.addEventListener("change", () => {
      if (pickerEl.value) {
        textEl.value = isoToDmy(pickerEl.value);
        textEl.classList.remove("input-invalid");
        clearPresetActive();
      }
    });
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
    setDateInput("startDate", "startDatePicker", toIsoDate(start));
    setDateInput("endDate", "endDatePicker", toIsoDate(today));
  }

  function maskToken(tk) {
    const s = String(tk || "").trim();
    if (s.length <= 12) return s ? `${s.slice(0, 3)}…${s.slice(-3)}` : "";
    return `${s.slice(0, 8)}…${s.slice(-4)}`;
  }

  function makeKeyId() {
    return `k_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function getApifyTokensForRun() {
    const manual = $("tokenInput").value.trim();
    const list = [];
    const seen = new Set();

    const addEntry = (entry) => {
      const tk = String(entry.token || "").trim();
      if (!tk || seen.has(tk)) return;
      seen.add(tk);
      list.push({
        id: entry.id || makeKeyId(),
        provider: "apify",
        token: tk,
        label: entry.label || `Apify #${list.length + 1}`,
        exhausted: entry.status === "exhausted",
      });
    };

    const apifyPool = keyPool.filter((k) => k.provider === "apify");
    apifyPool
      .filter(
        (k) =>
          k.status === "ok" &&
          Number.isFinite(k.remainingUsd) &&
          k.remainingUsd > 0.005,
      )
      .forEach(addEntry);
    if (
      manual &&
      !apifyPool.some((k) => k.token === manual) &&
      manualTokenValidation?.token === manual &&
      manualTokenValidation.status === "ok"
    ) {
      addEntry({
        id: "manual",
        token: manual,
        label: "Token nhập tay",
        status: "ok",
      });
    }
    return list;
  }

  function saveKeyPoolIfAllowed() {
    // Keys are never persisted to browser localStorage; always remove any legacy saved entries.
    try {
      localStorage.removeItem(STORAGE_KEY_POOL);
    } catch (_) {}
  }

  function loadSavedKeyPool() {
    // Never load keys from localStorage; wipe any legacy saved credentials on startup.
    try {
      localStorage.removeItem(STORAGE_TOKEN_KEY);
      localStorage.removeItem(STORAGE_KEY_POOL);
    } catch (_) {}
    return [];
  }

  function renderKeyPool() {
    const panel = $("keyPoolPanel");
    const summaryEl = $("keyPoolSummary");
    const listEl = $("keyPoolRows");
    if (!panel || !summaryEl || !listEl) return;

    if (keyPool.length === 0) {
      listEl.innerHTML = "";
      if ($("keyPoolDialog")?.open) $("keyPoolDialog").close();
      if (supabaseSession) {
        summaryEl.textContent = "🔑 Kho Key Supabase · 0 key";
        $("keyPoolStatusSummary").textContent = "Chưa có key nào được lưu trên Supabase (mở Quay thưởng → 🔑 Kho Key để thêm & bấm Lưu).";
        $("keyPoolDialogSummary").textContent = "0 key";
        $("viewAllKeysBtn")?.classList.add("hidden");
        panel.classList.remove("hidden");
      } else {
        panel.classList.add("hidden");
      }
      updateTokenBadge();
      return;
    }
    $("viewAllKeysBtn")?.classList.remove("hidden");

    const apifyCount = keyPool.filter((k) => k.provider === "apify").length;
    const scrappaCount = keyPool.filter((k) => k.provider === "scrappa").length;
    const parts = [];
    if (apifyCount > 0) parts.push(`${apifyCount} Apify`);
    if (scrappaCount > 0) parts.push(`${scrappaCount} Scrappa`);
    const otherCount = keyPool.length - apifyCount - scrappaCount;
    if (otherCount > 0) parts.push(`${otherCount} khác`);

    summaryEl.textContent = supabaseSession
      ? `🔑 Kho Key Supabase · ${keyPool.length} key (${parts.join(" · ")})`
      : `Danh sách API key · ${keyPool.length} key (${parts.join(" · ")})`;
    const statusLabels = [
      ["ok", "khả dụng"],
      ["error", "lỗi"],
      ["exhausted", "hết hạn mức"],
      ["checking", "đang kiểm tra"],
      ["ready", "chưa kiểm tra"],
      ["unknown", "chưa rõ số dư"],
    ];
    const statusSummary = statusLabels
      .map(([status, label]) => {
        const count = keyPool.filter(
          (k) => k.provider === "apify" && k.status === status,
        ).length;
        return count ? `${count} ${label}` : "";
      })
      .filter(Boolean);
    if (scrappaCount)
      statusSummary.push(`${scrappaCount} Scrappa chờ tích hợp`);
    $("keyPoolStatusSummary").textContent = statusSummary.join(" · ");
    $("keyPoolDialogSummary").textContent =
      `${keyPool.length} key · ${parts.join(" · ")}`;

    listEl.innerHTML = keyPool
      .map((k) => {
        const provClass = k.provider === "scrappa" ? "scrappa" : "apify";
        const chipStatusClass =
          k.status === "exhausted"
            ? "status-exhausted"
            : k.status === "error"
              ? "status-error"
              : k.status === "ok"
                ? "status-ok"
                : "";
        const statusCls =
          k.status === "ok"
            ? "ok"
            : k.status === "exhausted" || k.status === "error"
              ? "err"
              : k.status === "checking"
                ? "warn"
                : "";
        return `<li class="key-chip ${chipStatusClass}" data-key-id="${escapeHtml(k.id)}">
          <span class="key-provider-tag ${provClass}">${escapeHtml(k.provider)}</span>
          <span class="key-label" title="${escapeHtml(k.label)}">${escapeHtml(k.label)}</span>
          <span class="key-masked">${escapeHtml(maskToken(k.token))}</span>
          <span class="key-status ${statusCls}" title="${escapeHtml(k.statusText || "Sẵn sàng")}">${escapeHtml(k.statusText || "Sẵn sàng")}</span>
        </li>`;
      })
      .join("");

    panel.classList.remove("hidden");
    updateTokenBadge();
  }

  function updateTokenBadge() {
    const manualToken = $("tokenInput").value.trim();
    const apifyTokens = getApifyTokensForRun();
    const scrappaCount = keyPool.filter((k) => k.provider === "scrappa").length;
    const badge = $("tokenBadge");
    if (
      apifyTokens.length > 1 ||
      (apifyTokens.length >= 1 && scrappaCount > 0)
    ) {
      badge.className = "badge badge-ok";
      const extra = scrappaCount > 0 ? ` + ${scrappaCount} Scrappa` : "";
      badge.textContent = `✓ Đã nạp ${apifyTokens.length} Apify${extra}`;
    } else if (apifyTokens.length === 1 || manualToken) {
      badge.className = "badge badge-ok";
      badge.textContent = "✓ Đã nhập APIFY_TOKEN";
    } else {
      badge.className = "badge badge-warn";
      badge.textContent = "Chưa nhập APIFY_TOKEN";
      const usageEl = $("usageBadge");
      if (usageEl) usageEl.classList.add("hidden");
    }
  }

  function formatUsd(val) {
    if (val === null || val === undefined || !Number.isFinite(Number(val)))
      return "—";
    const n = Number(val);
    if (n > 0 && n < 0.01) return `$${n.toFixed(4)}`;
    return `$${n.toFixed(2)}`;
  }

  function updateKeyActionState() {
    const busy =
      isRunning ||
      isPreparingAudit ||
      pendingKeyImports > 0 ||
      Boolean(keyVerificationPromise);
    $("startBtn").disabled = busy;
    const retry = $("retryFailedBtn");
    if (retry) retry.disabled = busy;
  }

  async function getVerifiedApifyTokensForRun() {
    if (pendingKeyImports > 0)
      throw new Error("Đang đọc file key. Vui lòng chờ hoàn tất.");
    const poolAtStart = keyPool;
    const version = keyImportVersion;
    const manual = $("tokenInput").value.trim();
    isPreparingAudit = true;
    updateKeyActionState();
    try {
      if (keyPool.some((item) => item.provider === "apify"))
        await verifyAllKeysInPool();
      if (
        manual &&
        !keyPool.some(
          (item) => item.provider === "apify" && item.token === manual,
        )
      ) {
        manualTokenValidation = { token: manual, status: "checking" };
        try {
          const [, limits] = await Promise.all([
            window.TikTokApify.verifyApifyToken(manual),
            window.TikTokApify.fetchApifyLimits(manual),
          ]);
          manualTokenValidation.status = Number.isFinite(limits.remainingUsd)
            ? limits.remainingUsd > 0.005
              ? "ok"
              : "exhausted"
            : "unknown";
        } catch (_) {
          manualTokenValidation.status = "error";
        }
      }
      if (
        keyPool !== poolAtStart ||
        version !== keyImportVersion ||
        manual !== $("tokenInput").value.trim()
      ) {
        throw new Error("Danh sách key vừa thay đổi. Vui lòng bắt đầu lại.");
      }
      const tokens = getApifyTokensForRun();
      if (!tokens.length)
        throw new Error(
          "Không có Apify key đã xác minh còn hạn mức. Hãy kiểm tra key và số dư trước khi chạy.",
        );
      return tokens;
    } finally {
      isPreparingAudit = false;
      updateKeyActionState();
    }
  }

  function recordRunUsage(report, run) {
    if (!run?.id) return;
    if (!Array.isArray(report.actor_runs)) report.actor_runs = [];
    const index = report.actor_runs.findIndex((item) => item.id === run.id);
    if (index >= 0) report.actor_runs[index] = run;
    else report.actor_runs.push(run);
  }

  function logAuditCost(report, previousRunIds) {
    const runs = (report.actor_runs || []).filter(
      (run) => !previousRunIds.has(run.id),
    );
    if (!runs.length) return;
    const pending = runs.filter(
      (run) =>
        !["SUCCEEDED", "FAILED", "TIMED-OUT", "ABORTED"].includes(run.status) ||
        !Number.isFinite(run.cost_usd) ||
        run.cost_usd <= 0,
    );
    const known = runs.reduce(
      (sum, run) =>
        sum +
        (Number.isFinite(run.cost_usd) && run.cost_usd > 0 ? run.cost_usd : 0),
      0,
    );
    const cost =
      known > 0
        ? `đã ghi nhận ~${formatUsd(known)}`
        : "đang chờ Apify cập nhật";
    const pendingNote = pending.length
      ? ` · ${pending.length} run chưa chốt chi phí`
      : "";
    addLog(
      report,
      `💰 Chi phí Actor lượt này: ${cost}${pendingNote}. Tạm tính theo từng run của tất cả key, chưa gồm phí lưu trữ.`,
      "info",
    );
  }

  function summarizeKeyPoolUsage(items) {
    let usedUsd = 0;
    let maxUsd = 0;
    let remainingUsd = 0;
    let availableMaxUsd = 0;
    let availableKeys = 0;
    let unknownKeys = 0;
    let knownKeys = 0;
    const seen = new Set();
    for (const item of items) {
      if (item.provider !== "apify" || seen.has(item.token)) continue;
      seen.add(item.token);
      if (
        !Number.isFinite(item.usedUsd) ||
        !Number.isFinite(item.maxUsd) ||
        item.status === "error"
      ) {
        unknownKeys += 1;
        continue;
      }
      knownKeys += 1;
      usedUsd += item.usedUsd;
      maxUsd += item.maxUsd;
      // Each key has an independent quota. An overage must not reduce another key's balance.
      const balance = Math.max(0, item.maxUsd - item.usedUsd);
      if (item.status === "ok" && balance > 0.005) {
        remainingUsd += balance;
        availableMaxUsd += item.maxUsd;
        availableKeys += 1;
      }
    }
    return {
      isPool: true,
      usedUsd: knownKeys ? usedUsd : null,
      maxUsd: knownKeys ? maxUsd : null,
      remainingUsd,
      availableMaxUsd,
      availableKeys,
      unknownKeys,
      resetDateDmy: "",
      maxMemoryGb: null,
    };
  }

  function renderUsageBadge(limitsInfo) {
    const el = $("usageBadge");
    if (!el) return;
    if (
      !limitsInfo ||
      (!limitsInfo.isPool &&
        limitsInfo.usedUsd === null &&
        limitsInfo.maxUsd === null)
    ) {
      el.classList.add("hidden");
      return;
    }

    const { usedUsd, maxUsd, remainingUsd, resetDateDmy, maxMemoryGb } =
      limitsInfo;
    if (limitsInfo.isPool) {
      let levelClass = "badge-ok";
      if (limitsInfo.availableKeys === 0)
        levelClass = limitsInfo.unknownKeys ? "badge-warn" : "badge-err";
      else if (remainingUsd / limitsInfo.availableMaxUsd <= 0.1)
        levelClass = "badge-err";
      else if (
        remainingUsd / limitsInfo.availableMaxUsd <= 0.3 ||
        limitsInfo.unknownKeys
      )
        levelClass = "badge-warn";
      el.className = `badge ${levelClass} badge-clickable`;
      const prefix = limitsInfo.unknownKeys
        ? "Đã xác nhận còn"
        : "Còn khả dụng";
      el.textContent = `💰 ${prefix} ${formatUsd(remainingUsd)} · ${limitsInfo.availableKeys} key`;
      const tips = [];
      if (usedUsd !== null && maxUsd !== null)
        tips.push(
          `Đã dùng tất cả: ${formatUsd(usedUsd)} / ${formatUsd(maxUsd)}`,
        );
      tips.push(
        "Số dư khả dụng cộng riêng từng key, không bù trừ khoản vượt hạn mức",
      );
      if (limitsInfo.unknownKeys)
        tips.push(`${limitsInfo.unknownKeys} key chưa xác định số dư`);
      tips.push("Bấm để làm mới");
      el.title = tips.join(" · ");
      el.classList.remove("hidden");
      return;
    }
    let levelClass = "badge-ok";
    if (usedUsd !== null && maxUsd !== null && maxUsd > 0) {
      const ratio = usedUsd / maxUsd;
      if (ratio >= 0.9) levelClass = "badge-err";
      else if (ratio >= 0.7) levelClass = "badge-warn";
    }

    el.className = `badge ${levelClass} badge-clickable`;
    if (usedUsd !== null && maxUsd !== null) {
      el.textContent = `💰 ${formatUsd(usedUsd)} / ${formatUsd(maxUsd)}`;
    } else if (usedUsd !== null) {
      el.textContent = `💰 Đã dùng ${formatUsd(usedUsd)}`;
    }

    const tips = [];
    if (remainingUsd !== null) tips.push(`Còn lại ${formatUsd(remainingUsd)}`);
    if (resetDateDmy) tips.push(`Reset ${resetDateDmy}`);
    if (maxMemoryGb !== null)
      tips.push(`RAM đồng thời tối đa ${maxMemoryGb} GB`);
    tips.push("Bấm để làm mới");
    el.title = tips.join(" · ");
    el.classList.remove("hidden");
  }

  async function refreshApifyUsage(token) {
    const poolAtStart = keyPool;
    const tk = String(token || $("tokenInput").value || "").trim();
    if (
      !tk ||
      !window.TikTokApify ||
      typeof window.TikTokApify.fetchApifyLimits !== "function"
    ) {
      return null;
    }
    try {
      const info = await window.TikTokApify.fetchApifyLimits(tk);
      if (keyPool !== poolAtStart) return info;
      const apifyItems = keyPool.filter((item) => item.provider === "apify");
      if (apifyItems.length > 0) {
        await Promise.all(
          apifyItems.map(async (item) => {
            try {
              const limits =
                item.token === tk
                  ? info
                  : await window.TikTokApify.fetchApifyLimits(item.token);
              item.usedUsd = limits.usedUsd;
              item.maxUsd = limits.maxUsd;
              item.remainingUsd = limits.remainingUsd;
              if (limits.remainingUsd !== null && limits.maxUsd !== null) {
                item.status = limits.remainingUsd <= 0.005 ? "exhausted" : "ok";
                item.statusText =
                  item.status === "exhausted"
                    ? `Hết hạn mức (${formatUsd(limits.usedUsd)}/${formatUsd(limits.maxUsd)})`
                    : `✓ ${formatUsd(limits.usedUsd)}/${formatUsd(limits.maxUsd)}`;
              } else {
                item.status = "unknown";
                item.statusText = "Chưa xác định được số dư";
              }
            } catch (_) {
              item.usedUsd = null;
              item.maxUsd = null;
              item.remainingUsd = null;
              item.status = "unknown";
              item.statusText = "Chưa cập nhật được số dư";
            }
          }),
        );
        if (keyPool !== poolAtStart) return info;
        renderKeyPool();
        renderUsageBadge(summarizeKeyPoolUsage(apifyItems));
      } else {
        renderUsageBadge(info);
      }
      return info;
    } catch (_) {
      return null;
    }
  }

  function saveTokenIfAllowed() {
    // Keys stay in memory for the current session only (never persisted to localStorage).
    try {
      localStorage.removeItem(STORAGE_TOKEN_KEY);
    } catch (_) {}
    saveKeyPoolIfAllowed();
    updateTokenBadge();
  }

  function updateChannelCount() {
    const text = $("channelsInput").value;
    const handles = window.TikTokApify.parseChannels(text, activePlatform);
    const ui = PLATFORM_UI[activePlatform] || PLATFORM_UI.tiktok;
    $("channelCountBadge").textContent = `${handles.length} ${ui.unit} hợp lệ`;
    try {
      localStorage.setItem(channelsDraftKey(activePlatform), text);
    } catch (_) {}
  }

  function applyPlatformUI(
    platform,
    { loadDraft = true, resetActor = true } = {},
  ) {
    const cfg = window.TikTokApify.getPlatformConfig(platform);
    const ui = PLATFORM_UI[cfg.id] || PLATFORM_UI.tiktok;
    activePlatform = cfg.id;

    document
      .querySelectorAll("#platformSwitch .platform-pill")
      .forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.platform === activePlatform);
      });

    $("channelsInputLabel").textContent = ui.label;
    $("channelsInput").placeholder = ui.placeholder;
    $("platformNote").textContent = ui.note;

    if (resetActor) {
      $("actorIdInput").value = cfg.defaultActorId;
    }
    if (loadDraft) {
      $("channelsInput").value =
        localStorage.getItem(channelsDraftKey(activePlatform)) || "";
    }
    try {
      localStorage.setItem(STORAGE_PLATFORM_KEY, activePlatform);
    } catch (_) {}

    updateChannelCount();
  }

  function persistReportSnapshot(report) {
    if (!report) return;
    try {
      const copy = Object.assign({}, report, {
        logs: (report.logs || []).slice(-120),
      });
      localStorage.setItem(STORAGE_LAST_REPORT_KEY, JSON.stringify(copy));
    } catch (_) {}
  }

  function loadSavedReport() {
    try {
      const raw = localStorage.getItem(STORAGE_LAST_REPORT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.channel_summaries)) return null;
      if (!parsed.platform) parsed.platform = "tiktok";
      if (parsed.status === "running") {
        parsed.status = "cancelled";
        parsed.active_channels = [];
        parsed.logs = Array.isArray(parsed.logs) ? parsed.logs : [];
        addLog(
          parsed,
          "Phiên trước bị gián đoạn (tải lại/đóng tab) — đã khôi phục kết quả các kênh đã xong.",
          "warn",
        );
      }
      return parsed;
    } catch (_) {
      return null;
    }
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

  function updateRetryFailedButton(report) {
    const btn = $("retryFailedBtn");
    if (!btn) return;
    const failedCount =
      report && Array.isArray(report.channel_summaries)
        ? report.channel_summaries.filter((c) => c.status === "Error").length
        : 0;

    if (!isRunning && failedCount > 0) {
      btn.textContent = `🔄 Chạy lại kênh lỗi (${failedCount})`;
      btn.classList.remove("hidden");
      btn.disabled = false;
    } else {
      btn.classList.add("hidden");
      btn.disabled = true;
    }
  }

  function setRunningUI(running, buttonLabel) {
    isRunning = running;
    $("startBtn").disabled = running;
    $("startBtn").textContent = running
      ? buttonLabel || "⏳ Đang kiểm tra..."
      : "🚀 Bắt đầu kiểm tra";
    $("cancelBtn").classList.toggle("hidden", !running);
    document
      .querySelectorAll("#platformSwitch .platform-pill")
      .forEach((btn) => {
        btn.disabled = running;
      });
    updateRetryFailedButton(currentReport);
    updateKeyActionState();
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
    const platform = report.platform || "tiktok";
    const pCfg = window.TikTokApify.getPlatformConfig(platform);
    const unit = window.TikTokApify.isFacebookPlatform(platform)
      ? "page"
      : "kênh";
    const pct =
      report.total_channels > 0
        ? Math.min(
            100,
            Math.round(
              (report.completed_channels / report.total_channels) * 100,
            ),
          )
        : 0;

    const statusTitle =
      {
        running: `Đang kiểm tra ${report.completed_channels} / ${report.total_channels} ${unit}...`,
        completed: `Hoàn tất kiểm tra ${report.completed_channels} / ${report.total_channels} ${unit}`,
        cancelled: `Đã dừng (${report.completed_channels} / ${report.total_channels} ${unit} đã hoàn tất)`,
        failed: `Kiểm tra gặp lỗi: ${report.error || ""}`,
      }[report.status] || report.status;

    $("progressTitle").textContent = statusTitle;
    $("progressMeta").textContent =
      `${pCfg.label} · ${isoToDmy(report.start_date)} → ${isoToDmy(report.end_date)}`;
    $("progressPercent").textContent = `${pct}%`;
    $("progressBar").style.width = `${pct}%`;

    const activeEl = $("activeChannelsRow");
    if (report.active_channels && report.active_channels.length > 0) {
      activeEl.innerHTML = report.active_channels
        .map(
          (c) =>
            `<span class="badge badge-info">⏳ ${escapeHtml(fmtChannel(c, platform))}</span>`,
        )
        .join("");
    } else {
      activeEl.innerHTML = "";
    }

    const logBox = $("logBox");
    logBox.innerHTML = (report.logs || [])
      .map(
        (l) =>
          `<div class="log-line ${escapeHtml(l.level)}">[${escapeHtml(l.time)}] ${escapeHtml(l.message)}</div>`,
      )
      .join("");
    logBox.scrollTop = logBox.scrollHeight;
  }

  function renderKpiCards(totals, platform) {
    const isFb = window.TikTokApify.isFacebookPlatform(platform);
    const isFbPosts = platform === "facebook_posts";
    const t = totals || {};

    $("kpiChannels").textContent =
      `${t.succeeded_channels || 0} / ${t.total_channels || 0}`;
    $("kpiChannelsSub").textContent =
      `Trống: ${t.empty_channels || 0} · Lỗi: ${t.failed_channels || 0}`;

    $("kpiPosts").textContent = fmt(t.total_posts || 0);
    if (
      t.eng_rate !== null &&
      t.eng_rate !== undefined &&
      (!isFbPosts || t.total_views > 0)
    ) {
      $("kpiPostsSub").textContent = `Eng Rate TB: ${t.eng_rate}%`;
    } else {
      $("kpiPostsSub").textContent =
        `TB ${fmt(t.avg_interactions_per_post || 0)} tương tác / bài`;
    }

    if (isFbPosts) {
      $("kpiViewsLabel").textContent = "Tổng Tương Tác";
      $("kpiViews").textContent = fmt(t.total_interactions || 0);
      $("kpiViewsSub").textContent =
        `TB ${fmt(t.avg_interactions_per_post || 0)} TT / bài · Views video: ${fmt(t.total_views || 0)}`;
    } else {
      $("kpiViewsLabel").textContent = "Tổng Views";
      $("kpiViews").textContent = fmt(t.total_views || 0);
      $("kpiViewsSub").textContent =
        `TB ${fmt(t.avg_views_per_post || 0)} views / bài`;
    }

    $("kpiComments").textContent = fmt(t.total_comments || 0);
    $("kpiCommentsSub").textContent = `Likes: ${fmt(t.total_likes || 0)}`;

    if (isFb) {
      $("kpiShareSaveLabel").textContent = "Tổng Shares";
      $("kpiShareSave").textContent = fmt(t.total_shares || 0);
      $("kpiShareSaveSub").textContent = "Facebook không công khai Saves";
    } else {
      $("kpiShareSaveLabel").textContent = "Tổng Shares + Saves";
      $("kpiShareSave").textContent = fmt(t.total_share_save || 0);
      $("kpiShareSaveSub").textContent =
        `Shares: ${fmt(t.total_shares || 0)} · Saves: ${fmt(t.total_saves || 0)}`;
    }
  }

  function renderResults(report) {
    const hasData =
      report.channel_summaries && report.channel_summaries.length > 0;
    if (!hasData && report.status === "running") {
      $("resultsSection").classList.add("hidden");
      updateRetryFailedButton(report);
      return;
    }

    const platform = report.platform || "tiktok";
    const pCfg = window.TikTokApify.getPlatformConfig(platform);
    const isFb = window.TikTokApify.isFacebookPlatform(platform);

    $("resultsSection").classList.remove("hidden");
    $("exportExcelBtn").disabled = !hasData;
    updateRetryFailedButton(report);

    $("reportPlatformBadge").textContent = pCfg.label;
    $("channelsColName").textContent = isFb
      ? "Fanpage / Profile"
      : "Kênh TikTok";
    $("postsColName").textContent = isFb ? "Page / Profile" : "Kênh";

    $("reportMetaText").textContent =
      `Khoảng ngày đăng: ${isoToDmy(report.start_date)} → ${isoToDmy(report.end_date)}  |  Thời điểm lấy số liệu: ${report.checked_at}`;

    renderKpiCards(report.totals || {}, platform);

    $("tabChannelsCount").textContent = (report.channel_summaries || []).length;
    $("tabPostsCount").textContent = (report.posts || []).length;

    const chFilter = $("postChannelFilter");
    const prevVal = chFilter.value;
    const chNames = (report.channel_summaries || []).map((c) => c.channel);
    chFilter.innerHTML =
      `<option value="">Tất cả ${isFb ? "page" : "kênh"} (${chNames.length})</option>` +
      chNames
        .map(
          (c) =>
            `<option value="${escapeHtml(c)}">${escapeHtml(fmtChannel(c, platform))}</option>`,
        )
        .join("");
    if (chNames.includes(prevVal)) chFilter.value = prevVal;

    renderActiveTable();
  }

  function updateSortOptions(platform) {
    const sel = $("sortSelect");
    const isFbPosts =
      (platform || currentReport?.platform || activePlatform) ===
      "facebook_posts";
    if (activeTab === "channels") {
      sel.innerHTML = `
        <option value="total_views">Sắp xếp: Tổng Views ↓</option>
        <option value="total_interactions">Sắp xếp: Tổng tương tác ↓</option>
        <option value="posts_count">Sắp xếp: Số bài ↓</option>
        <option value="total_likes">Sắp xếp: Likes ↓</option>
        <option value="total_comments">Sắp xếp: Comments ↓</option>
        <option value="total_shares">Sắp xếp: Shares ↓</option>
        <option value="avg_views">Sắp xếp: TB Views / bài ↓</option>
        <option value="eng_rate">Sắp xếp: Eng Rate ↓</option>
        <option value="followers">Sắp xếp: Followers ↓</option>
      `;
      if (isFbPosts) sel.value = "total_interactions";
    } else {
      sel.innerHTML = `
        <option value="views">Sắp xếp: Views ↓</option>
        <option value="total_interactions">Sắp xếp: Tổng tương tác ↓</option>
        <option value="likes">Sắp xếp: Likes ↓</option>
        <option value="comments">Sắp xếp: Comments ↓</option>
        <option value="shares">Sắp xếp: Shares ↓</option>
        <option value="saves">Sắp xếp: Saves ↓</option>
        <option value="eng_rate">Sắp xếp: Eng Rate ↓</option>
        <option value="date">Sắp xếp: Ngày đăng mới nhất ↓</option>
      `;
      if (isFbPosts) sel.value = "total_interactions";
    }
  }

  function getInteractions(obj, isChannel) {
    if (
      obj.total_interactions !== undefined &&
      obj.total_interactions !== null
    ) {
      return obj.total_interactions;
    }
    if (isChannel) {
      return (
        (obj.total_likes || 0) +
        (obj.total_comments || 0) +
        (obj.total_shares || 0) +
        (obj.total_saves || 0)
      );
    }
    return (
      (obj.likes || 0) +
      (obj.comments || 0) +
      (obj.shares || 0) +
      (obj.saves || 0)
    );
  }

  function resetTableFilters() {
    if ($("postChannelFilter")) $("postChannelFilter").value = "";
    if ($("searchInput")) $("searchInput").value = "";
    postsVisibleLimit = POSTS_PAGE_SIZE;
  }

  function updateFilterSummary(isFiltered, chSelected, q, totals, platform) {
    const bar = $("filterSummaryBar");
    const textEl = $("filterSummaryText");
    if (!bar || !textEl) return;

    if (!isFiltered) {
      bar.classList.add("hidden");
      return;
    }

    const isFb = window.TikTokApify.isFacebookPlatform(platform);
    const isFbPosts = platform === "facebook_posts";
    const parts = [];
    if (chSelected) parts.push(fmtChannel(chSelected, platform));
    if (q) parts.push(`từ khóa "${q}"`);

    const metrics = [`${fmt(totals.total_posts)} bài`];
    if (!isFbPosts || totals.total_views > 0) {
      metrics.push(`Views: ${fmt(totals.total_views)}`);
    }
    metrics.push(`Likes: ${fmt(totals.total_likes)}`);
    metrics.push(`Comments: ${fmt(totals.total_comments)}`);
    metrics.push(`Shares: ${fmt(totals.total_shares)}`);
    if (!isFb) metrics.push(`Saves: ${fmt(totals.total_saves)}`);
    metrics.push(`Tổng TT: ${fmt(totals.total_interactions)}`);

    textEl.textContent = `🔍 Đang lọc (${parts.join(" · ")}): ${metrics.join("  |  ")}`;
    bar.classList.remove("hidden");
  }

  function renderActiveTable() {
    if (!currentReport) return;
    const platform = currentReport.platform || "tiktok";
    const isFb = window.TikTokApify.isFacebookPlatform(platform);
    const isFbPosts = platform === "facebook_posts";
    const chSelected = $("postChannelFilter").value;
    const q = ($("searchInput").value || "").trim().toLowerCase();
    const sortBy = $("sortSelect").value;
    const isFiltered = Boolean(chSelected || q);

    if (activeTab === "channels") {
      let rows = [...(currentReport.channel_summaries || [])];
      if (chSelected) {
        rows = rows.filter((c) => c.channel === chSelected);
      }
      if (q) {
        rows = rows.filter(
          (c) =>
            c.channel.toLowerCase().includes(q) ||
            (c.error || "").toLowerCase().includes(q),
        );
      }
      rows.sort((a, b) => {
        const va =
          sortBy === "total_interactions"
            ? getInteractions(a, true)
            : Number(a[sortBy]) || 0;
        const vb =
          sortBy === "total_interactions"
            ? getInteractions(b, true)
            : Number(b[sortBy]) || 0;
        return vb - va;
      });

      const matchedSet = new Set(rows.map((c) => c.channel));
      const matchedPosts = (currentReport.posts || []).filter((p) =>
        matchedSet.has(p.channel),
      );
      const viewTotals = isFiltered
        ? window.TikTokApify.computeTotals(rows, matchedPosts, platform)
        : currentReport.totals ||
          window.TikTokApify.computeTotals(rows, matchedPosts, platform);
      renderKpiCards(viewTotals, platform);
      updateFilterSummary(isFiltered, chSelected, q, viewTotals, platform);

      const tbody = $("channelsTbody");
      const tfoot = $("channelsTfoot");
      if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="14" class="empty-row">Không có kênh nào khớp bộ lọc.</td></tr>`;
        if (tfoot) tfoot.innerHTML = "";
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
          const interactions = getInteractions(c, true);
          const showDashViews =
            isFbPosts && c.has_views === false && !c.total_views;
          const engDisplay =
            c.eng_rate === null || c.eng_rate === undefined
              ? "—"
              : `${Number(c.eng_rate).toFixed(2)}%`;
          const topMetricText =
            isFbPosts && !c.top_post_views
              ? `${fmt(c.top_post_interactions || 0)} TT`
              : fmt(c.top_post_views);
          const topLink = c.top_post_url
            ? `<a class="link-btn" href="${escapeHtml(c.top_post_url)}" target="_blank" rel="noopener">${topMetricText} ↗</a>`
            : "—";
          const limitWarn = c.hit_post_limit
            ? `<span class="limit-warn-tag" title="Đã chạm giới hạn tối đa ${c.max_posts_limit || c.posts_count} bài và có thể còn bài cũ hơn từ ${isoToDmy(currentReport.start_date)} — hãy tăng 'Số bài tối đa / kênh' nếu muốn lấy đủ">⚠️ Chạm trần</span>`
            : "";
          return `
            <tr>
              <td>${idx + 1}</td>
              <td><strong>${escapeHtml(fmtChannel(c.channel, platform))}</strong></td>
              <td>${badge}</td>
              <td class="num">${fmt(c.followers)}</td>
              <td class="num">${fmt(c.posts_count)}${limitWarn}</td>
              <td class="num"><strong>${showDashViews ? "—" : fmt(c.total_views)}</strong></td>
              <td class="num">${fmt(c.total_likes)}</td>
              <td class="num">${fmt(c.total_comments)}</td>
              <td class="num">${fmt(c.total_shares)}</td>
              <td class="num">${isFb ? "—" : fmt(c.total_saves)}</td>
              <td class="num"><strong>${fmt(interactions)}</strong></td>
              <td class="num">${showDashViews ? "—" : fmt(c.avg_views)}</td>
              <td class="num">${engDisplay}</td>
              <td>${topLink}</td>
            </tr>
          `;
        })
        .join("");

      if (tfoot) {
        const hasAnyFollowers = rows.some(
          (c) => c.followers !== null && c.followers !== undefined,
        );
        const sumFollowers = rows.reduce(
          (s, c) => s + (Number(c.followers) || 0),
          0,
        );
        const sumPosts = rows.reduce((s, c) => s + (c.posts_count || 0), 0);
        const sumViews = rows.reduce((s, c) => s + (c.total_views || 0), 0);
        const sumLikes = rows.reduce((s, c) => s + (c.total_likes || 0), 0);
        const sumComments = rows.reduce(
          (s, c) => s + (c.total_comments || 0),
          0,
        );
        const sumShares = rows.reduce((s, c) => s + (c.total_shares || 0), 0);
        const sumSaves = rows.reduce((s, c) => s + (c.total_saves || 0), 0);
        const sumInteractions = rows.reduce(
          (s, c) => s + getInteractions(c, true),
          0,
        );
        const avgViewsTot = sumPosts > 0 ? Math.round(sumViews / sumPosts) : 0;
        const showDashSumViews = isFbPosts && sumViews === 0;
        const engTot =
          sumViews > 0
            ? `${(Math.round((sumInteractions / sumViews) * 10000) / 100).toFixed(2)}%`
            : isFb
              ? "—"
              : "0.00%";
        tfoot.innerHTML = `
          <tr>
            <td></td>
            <td>TỔNG (${rows.length} ${isFb ? "page" : "kênh"})</td>
            <td></td>
            <td class="num">${hasAnyFollowers ? fmt(sumFollowers) : "—"}</td>
            <td class="num">${fmt(sumPosts)}</td>
            <td class="num">${showDashSumViews ? "—" : fmt(sumViews)}</td>
            <td class="num">${fmt(sumLikes)}</td>
            <td class="num">${fmt(sumComments)}</td>
            <td class="num">${fmt(sumShares)}</td>
            <td class="num">${isFb ? "—" : fmt(sumSaves)}</td>
            <td class="num">${fmt(sumInteractions)}</td>
            <td class="num">${showDashSumViews ? "—" : fmt(avgViewsTot)}</td>
            <td class="num">${engTot}</td>
            <td></td>
          </tr>
        `;
      }
    } else {
      let rows = [...(currentReport.posts || [])];
      if (chSelected) {
        rows = rows.filter((p) => p.channel === chSelected);
      }
      if (q) {
        rows = rows.filter(
          (p) =>
            p.channel.toLowerCase().includes(q) ||
            (p.title || "").toLowerCase().includes(q) ||
            (p.hashtags || "").toLowerCase().includes(q),
        );
      }
      if (sortBy === "date") {
        rows.sort((a, b) =>
          String(b.date || "").localeCompare(String(a.date || "")),
        );
      } else {
        rows.sort((a, b) => {
          const va =
            sortBy === "total_interactions"
              ? getInteractions(a, false)
              : Number(a[sortBy]) || 0;
          const vb =
            sortBy === "total_interactions"
              ? getInteractions(b, false)
              : Number(b[sortBy]) || 0;
          return vb - va;
        });
      }

      const matchedPostChannels = new Set(rows.map((p) => p.channel));
      const matchedSummaries = chSelected
        ? (currentReport.channel_summaries || []).filter(
            (c) => c.channel === chSelected,
          )
        : (currentReport.channel_summaries || []).filter((c) =>
            matchedPostChannels.has(c.channel),
          );
      const viewTotals = isFiltered
        ? window.TikTokApify.computeTotals(matchedSummaries, rows, platform)
        : currentReport.totals ||
          window.TikTokApify.computeTotals(matchedSummaries, rows, platform);
      renderKpiCards(viewTotals, platform);
      updateFilterSummary(isFiltered, chSelected, q, viewTotals, platform);

      const tbody = $("postsTbody");
      const tfoot = $("postsTfoot");
      const loadMoreRow = $("postsLoadMoreRow");
      const loadMoreBtn = $("postsLoadMoreBtn");

      if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="12" class="empty-row">Không có bài đăng nào khớp bộ lọc.</td></tr>`;
        if (tfoot) tfoot.innerHTML = "";
        if (loadMoreRow) loadMoreRow.classList.add("hidden");
        return;
      }

      const visibleRows = rows.slice(0, postsVisibleLimit);
      tbody.innerHTML = visibleRows
        .map((p, idx) => {
          const cap = p.title || "(không có caption)";
          const link = p.url
            ? `<a class="link-btn" href="${escapeHtml(p.url)}" target="_blank" rel="noopener">Mở ↗</a>`
            : "—";
          const interactions = getInteractions(p, false);
          const showDashViews = isFbPosts && p.has_views === false && !p.views;
          const engDisplay =
            p.eng_rate === null || p.eng_rate === undefined
              ? "—"
              : `${Number(p.eng_rate).toFixed(2)}%`;
          return `
            <tr>
              <td>${idx + 1}</td>
              <td><strong>${escapeHtml(fmtChannel(p.channel, platform))}</strong></td>
              <td style="white-space:nowrap">${escapeHtml(isoToDmy(p.date))}</td>
              <td class="caption-cell" title="${escapeHtml(cap)}">${escapeHtml(cap)}</td>
              <td class="num"><strong>${showDashViews ? "—" : fmt(p.views)}</strong></td>
              <td class="num">${fmt(p.likes)}</td>
              <td class="num">${fmt(p.comments)}</td>
              <td class="num">${fmt(p.shares)}</td>
              <td class="num">${isFb ? "—" : fmt(p.saves)}</td>
              <td class="num"><strong>${fmt(interactions)}</strong></td>
              <td class="num">${engDisplay}</td>
              <td>${link}</td>
            </tr>
          `;
        })
        .join("");

      if (tfoot) {
        const showDashSumViews = isFbPosts && viewTotals.total_views === 0;
        const engTot =
          viewTotals.eng_rate === null || viewTotals.eng_rate === undefined
            ? "—"
            : `${Number(viewTotals.eng_rate).toFixed(2)}%`;
        tfoot.innerHTML = `
          <tr>
            <td></td>
            <td colspan="3">TỔNG (${fmt(rows.length)} bài${isFiltered ? " đang lọc" : ""})</td>
            <td class="num">${showDashSumViews ? "—" : fmt(viewTotals.total_views)}</td>
            <td class="num">${fmt(viewTotals.total_likes)}</td>
            <td class="num">${fmt(viewTotals.total_comments)}</td>
            <td class="num">${fmt(viewTotals.total_shares)}</td>
            <td class="num">${isFb ? "—" : fmt(viewTotals.total_saves)}</td>
            <td class="num">${fmt(viewTotals.total_interactions)}</td>
            <td class="num">${engTot}</td>
            <td></td>
          </tr>
        `;
      }

      if (loadMoreRow && loadMoreBtn) {
        const remaining = rows.length - visibleRows.length;
        if (remaining > 0) {
          const nextStep = Math.min(POSTS_PAGE_SIZE, remaining);
          loadMoreBtn.textContent = `Hiển thị thêm ${nextStep} bài (đang hiện ${visibleRows.length}/${rows.length} — Excel vẫn xuất đủ ${rows.length} bài)`;
          loadMoreRow.classList.remove("hidden");
        } else {
          loadMoreRow.classList.add("hidden");
        }
      }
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
        .map((r, i) => {
          const pCfg = window.TikTokApify.getPlatformConfig(
            r.platform || "tiktok",
          );
          const unit = window.TikTokApify.isFacebookPlatform(r.platform)
            ? "page"
            : "kênh";
          return (
            `<option value="${i}" ${r === currentReport ? "selected" : ""}>` +
            `[${pCfg.shortLabel}] ${(r.started_at || "").slice(11, 16)} · ${r.total_channels} ${unit} (${isoToDmy(r.start_date)} → ${isoToDmy(r.end_date)}) [${r.status}]` +
            `</option>`
          );
        })
        .join("");
  }

  function logChannelDone(report, summary) {
    const platform = report.platform || "tiktok";
    const name = fmtChannel(summary.channel, platform);
    const limitNote = summary.hit_post_limit
      ? ` ⚠️ Chạm trần ${summary.max_posts_limit || summary.posts_count} bài (có thể còn bài cũ hơn)`
      : "";
    if (summary.status === "OK") {
      if (platform === "facebook_posts") {
        addLog(
          report,
          `${name}: ${summary.posts_count} bài | ${fmt(getInteractions(summary, true))} tương tác (${fmt(summary.total_likes)} likes, ${fmt(summary.total_comments)} cmt, ${fmt(summary.total_shares)} shares)${limitNote}`,
          summary.hit_post_limit ? "warn" : "success",
        );
      } else {
        addLog(
          report,
          `${name}: ${summary.posts_count} bài | ${fmt(summary.total_views)} views | ${fmt(summary.total_comments)} comments | ${fmt(summary.total_share_save)} shares+saves${limitNote}`,
          summary.hit_post_limit ? "warn" : "success",
        );
      }
    } else if (summary.status === "No posts") {
      addLog(
        report,
        `${name}: Không có bài đăng trong khoảng thời gian này.`,
        "warn",
      );
    } else {
      addLog(report, `${name}: Lỗi — ${summary.error}`, "error");
    }
  }

  function logRetryEvent(report, ev) {
    const platform = report.platform || "tiktok";
    const label = (ev.channels || [])
      .map((c) => fmtChannel(c, platform))
      .join(", ");
    const secs = Math.max(1, Math.round((ev.delayMs || 0) / 1000));
    if (ev.kind === "poll") {
      addLog(
        report,
        `⚠️ Lỗi kết nối khi chờ Apify (${label}) — thử kết nối lại (${ev.attempt}/${ev.maxAttempts}) sau ${secs}s...`,
        "warn",
      );
    } else {
      addLog(
        report,
        `⚠️ [${label}] gặp lỗi tạm thời (${ev.reason}) — tự động thử lại lần ${ev.attempt}/${ev.maxAttempts} sau ${secs}s...`,
        "warn",
      );
    }
  }

  function handleTokenSwitchEvent(report, ev) {
    const platform = report.platform || "tiktok";
    const channelsLabel = (ev.channels || [])
      .map((c) => fmtChannel(c, platform))
      .join(", ");
    const fromLabel = ev.fromEntry ? ev.fromEntry.label : "Key hiện tại";

    if (ev.fromEntry && ev.fromEntry.token) {
      const poolItem = keyPool.find((k) => k.token === ev.fromEntry.token);
      if (poolItem) {
        poolItem.status = "exhausted";
        poolItem.statusText = "Hết hạn mức";
        renderKeyPool();
      }
    }

    if (ev.toEntry) {
      addLog(
        report,
        `🔁 [${fromLabel}] hết hạn mức/lỗi (${ev.reason}) → tự chuyển sang [${ev.toEntry.label}] chạy tiếp: ${channelsLabel}`,
        "warn",
      );
    } else {
      addLog(
        report,
        `⛔ [${fromLabel}] hết hạn mức/lỗi (${ev.reason}) và không còn Apify key dự phòng cho: ${channelsLabel}`,
        "error",
      );
    }
  }

  async function startAudit() {
    if (isRunning || isPreparingAudit) return;
    showError("");

    let apifyTokens;
    try {
      apifyTokens = await getVerifiedApifyTokensForRun();
    } catch (err) {
      showError(err.message);
      return;
    }
    const token = apifyTokens[0].token;
    saveTokenIfAllowed();

    const platform = activePlatform;
    const pCfg = window.TikTokApify.getPlatformConfig(platform);
    const unit = window.TikTokApify.isFacebookPlatform(platform)
      ? "page"
      : "kênh";

    const channels = window.TikTokApify.parseChannels(
      $("channelsInput").value,
      platform,
    );
    if (channels.length === 0) {
      showError(`Vui lòng nhập ít nhất 1 ${pCfg.entityLabel} hợp lệ.`);
      return;
    }
    if (channels.length > 100) {
      showError(`Tối đa 100 ${unit} mỗi lần kiểm tra.`);
      return;
    }

    const startDate = parseDmyToIso($("startDate").value);
    const endDate = parseDmyToIso($("endDate").value);
    if (!startDate || !endDate || startDate > endDate) {
      $("startDate").classList.toggle("input-invalid", !startDate);
      $("endDate").classList.toggle("input-invalid", !endDate);
      showError(
        "Vui lòng nhập ngày hợp lệ theo định dạng dd/mm/yyyy ('Từ ngày' <= 'Đến ngày').",
      );
      return;
    }
    setDateInput("startDate", "startDatePicker", startDate);
    setDateInput("endDate", "endDatePicker", endDate);

    const maxPosts = Math.max(
      1,
      Math.min(200, parseInt($("maxPosts").value, 10) || 50),
    );
    const batchSize = Math.max(
      1,
      Math.min(10, parseInt($("batchSize").value, 10) || 5),
    );
    const concurrency = Math.max(
      1,
      Math.min(5, parseInt($("concurrency").value, 10) || 2),
    );
    const memoryMbytes = parseInt($("memorySelect").value, 10) || 0;
    const actorId = $("actorIdInput").value.trim() || pCfg.defaultActorId;

    const report = {
      platform,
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
      totals: window.TikTokApify.computeTotals([], [], platform),
      error: "",
      config: {
        platform,
        max_posts: maxPosts,
        batch_size: batchSize,
        concurrency,
        memory_mbytes: memoryMbytes,
        actor_id: actorId,
      },
    };

    const totalRuns = Math.ceil(channels.length / batchSize);
    const memNote = memoryMbytes > 0 ? `, RAM ${memoryMbytes}MB` : "";
    const keyNote =
      apifyTokens.length > 1
        ? `, ${apifyTokens.length} Apify key (tự chuyển nếu hết hạn mức)`
        : "";
    addLog(
      report,
      `[${pCfg.label}] Bắt đầu kiểm tra ${channels.length} ${unit} (${isoToDmy(startDate)} → ${isoToDmy(endDate)}, tối đa ${maxPosts} bài/${unit}, gom ${batchSize} ${unit}/run ≈ ${totalRuns} run, ${concurrency} luồng${memNote}${keyNote}).`,
      "info",
    );

    resetTableFilters();
    currentReport = report;
    sessionReports.unshift(report);
    updateSortOptions(platform);
    refreshHistoryDropdown();
    setRunningUI(true);
    renderProgress(report);
    renderResults(report);

    abortController = new AbortController();
    const previousRunIds = new Set();

    try {
      const finalResult = await window.TikTokApify.runChannelAudit({
        token,
        tokens: apifyTokens,
        platform,
        actorId,
        channels,
        startDate,
        endDate,
        maxPostsPerChannel: maxPosts,
        concurrency,
        batchSize,
        memoryMbytes,
        maxRetries: 2,
        signal: abortController.signal,
        onProgress: (ev) => {
          if (ev.type === "run_usage") {
            recordRunUsage(report, ev.run);
            return;
          } else if (ev.type === "batch_start") {
            if (ev.channels.length > 1) {
              addLog(
                report,
                `Đang chạy batch ${ev.channels.length} ${unit}: ${ev.channels.map((c) => fmtChannel(c, platform)).join(", ")}...`,
                "info",
              );
            }
          } else if (ev.type === "channel_start") {
            if (!report.active_channels.includes(ev.channel)) {
              report.active_channels.push(ev.channel);
            }
            if (batchSize === 1) {
              addLog(
                report,
                `Đang cào ${unit} ${fmtChannel(ev.channel, platform)}...`,
                "info",
              );
            }
          } else if (ev.type === "retry") {
            logRetryEvent(report, ev);
          } else if (ev.type === "token_switch") {
            handleTokenSwitchEvent(report, ev);
          } else if (ev.type === "unmatched_items") {
            addLog(
              report,
              `⚠️ Có ${ev.count} bài từ Apify không khớp được tên ${unit} trong batch (có thể trang đã đổi slug) — thử chạy tách Gom kênh = 1 cho các ${unit} bị trống.`,
              "warn",
            );
          } else if (ev.type === "channel_done") {
            report.active_channels = report.active_channels.filter(
              (c) => c !== ev.channel,
            );
            report.completed_channels = ev.completed;
            report.channel_summaries.push(ev.summary);
            report.posts.push(...ev.posts);
            report.checked_at = window.TikTokApify.nowLocalTimestamp();
            logChannelDone(report, ev.summary);
            if (ev.isBatchLast !== false) {
              report.totals = window.TikTokApify.computeTotals(
                report.channel_summaries,
                report.posts,
                platform,
              );
              persistReportSnapshot(report);
              renderProgress(report);
              renderResults(report);
            }
            return;
          } else if (ev.type === "channel_aborted") {
            report.active_channels = report.active_channels.filter(
              (c) => c !== ev.channel,
            );
            addLog(
              report,
              `Đã hủy ${fmtChannel(ev.channel, platform)}.`,
              "warn",
            );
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
          `Đã dừng theo yêu cầu. Đã lưu kết quả của ${report.completed_channels}/${report.total_channels} ${unit}.`,
          "warn",
        );
      } else {
        report.status = "completed";
        const t = report.totals;
        const errHint =
          t.failed_channels > 0
            ? ` (có ${t.failed_channels} ${unit} lỗi — bấm "Chạy lại kênh lỗi" để thử lại riêng từng ${unit})`
            : "";
        const metricSummary =
          platform === "facebook_posts"
            ? `${fmt(t.total_interactions)} tổng tương tác`
            : `${fmt(t.total_views)} tổng views`;
        addLog(
          report,
          `Hoàn tất! ${t.total_channels} ${unit}, ${t.total_posts} bài, ${metricSummary}.${errHint}`,
          t.failed_channels > 0 ? "warn" : "success",
        );
      }
    } catch (err) {
      report.status = "failed";
      report.error = err?.message || String(err);
      report.active_channels = [];
      report.checked_at = window.TikTokApify.nowLocalTimestamp();
      addLog(report, `Lỗi: ${report.error}`, "error");
    } finally {
      await refreshApifyUsage(token);
      logAuditCost(report, previousRunIds);
      persistReportSnapshot(report);
      setRunningUI(false);
      abortController = null;
      renderProgress(report);
      renderResults(report);
      refreshHistoryDropdown();
    }
  }

  async function retryFailedChannels() {
    if (isRunning || isPreparingAudit || !currentReport) return;
    showError("");

    let apifyTokens;
    try {
      apifyTokens = await getVerifiedApifyTokensForRun();
    } catch (err) {
      showError(err.message);
      return;
    }
    const token = apifyTokens[0].token;

    const report = currentReport;
    const platform = report.platform || "tiktok";
    const pCfg = window.TikTokApify.getPlatformConfig(platform);
    const unit = window.TikTokApify.isFacebookPlatform(platform)
      ? "page"
      : "kênh";

    const failedChannels = (report.channel_summaries || [])
      .filter((c) => c.status === "Error")
      .map((c) => c.channel);

    if (failedChannels.length === 0) return;

    const cfg = report.config || {};
    const maxPosts =
      cfg.max_posts ||
      Math.max(1, Math.min(200, parseInt($("maxPosts").value, 10) || 50));
    const concurrency = Math.max(
      1,
      Math.min(5, parseInt($("concurrency").value, 10) || cfg.concurrency || 2),
    );
    const memoryMbytes =
      parseInt($("memorySelect").value, 10) || cfg.memory_mbytes || 0;
    const actorId = cfg.actor_id || pCfg.defaultActorId;

    report.status = "running";
    report.active_channels = [];
    const baseSucceededCount =
      report.channel_summaries.length - failedChannels.length;
    report.completed_channels = baseSucceededCount;

    addLog(
      report,
      `🔄 Chạy lại ${failedChannels.length} ${unit} lỗi ở chế độ tách riêng (1 ${unit}/run, ${concurrency} luồng): ${failedChannels.map((c) => fmtChannel(c, platform)).join(", ")}`,
      "info",
    );

    setRunningUI(true, "🔄 Đang chạy lại kênh lỗi...");
    renderProgress(report);
    renderResults(report);

    abortController = new AbortController();
    const previousRunIds = new Set(
      (report.actor_runs || []).map((run) => run.id),
    );

    try {
      await window.TikTokApify.runChannelAudit({
        token,
        tokens: apifyTokens,
        platform,
        actorId,
        channels: failedChannels,
        startDate: report.start_date,
        endDate: report.end_date,
        maxPostsPerChannel: maxPosts,
        concurrency,
        batchSize: 1,
        memoryMbytes,
        maxRetries: 2,
        signal: abortController.signal,
        onProgress: (ev) => {
          if (ev.type === "run_usage") {
            recordRunUsage(report, ev.run);
            return;
          } else if (ev.type === "channel_start") {
            if (!report.active_channels.includes(ev.channel)) {
              report.active_channels.push(ev.channel);
            }
            addLog(
              report,
              `Đang chạy lại ${unit} ${fmtChannel(ev.channel, platform)}...`,
              "info",
            );
          } else if (ev.type === "retry") {
            logRetryEvent(report, ev);
          } else if (ev.type === "token_switch") {
            handleTokenSwitchEvent(report, ev);
          } else if (ev.type === "channel_done") {
            report.active_channels = report.active_channels.filter(
              (c) => c !== ev.channel,
            );
            report.completed_channels = baseSucceededCount + ev.completed;

            const chLower = ev.channel.toLowerCase();
            const existingIdx = report.channel_summaries.findIndex(
              (c) => c.channel.toLowerCase() === chLower,
            );
            if (existingIdx >= 0) {
              report.channel_summaries[existingIdx] = ev.summary;
            } else {
              report.channel_summaries.push(ev.summary);
            }

            report.posts = report.posts.filter(
              (p) => p.channel.toLowerCase() !== chLower,
            );
            report.posts.push(...ev.posts);
            const useIntPrimary = platform === "facebook_posts";
            report.channel_summaries.sort((a, b) =>
              useIntPrimary
                ? getInteractions(b, true) - getInteractions(a, true) ||
                  b.posts_count - a.posts_count
                : b.total_views - a.total_views ||
                  b.posts_count - a.posts_count,
            );
            report.posts.sort((a, b) =>
              useIntPrimary
                ? getInteractions(b, false) - getInteractions(a, false) ||
                  b.date.localeCompare(a.date)
                : b.views - a.views || b.date.localeCompare(a.date),
            );
            report.checked_at = window.TikTokApify.nowLocalTimestamp();
            report.totals = window.TikTokApify.computeTotals(
              report.channel_summaries,
              report.posts,
              platform,
            );

            logChannelDone(report, ev.summary);
            persistReportSnapshot(report);
          } else if (ev.type === "channel_aborted") {
            report.active_channels = report.active_channels.filter(
              (c) => c !== ev.channel,
            );
            addLog(
              report,
              `Đã hủy chạy lại ${fmtChannel(ev.channel, platform)}.`,
              "warn",
            );
          }
          renderProgress(report);
          renderResults(report);
        },
      });

      report.active_channels = [];
      report.completed_channels = report.channel_summaries.length;
      if (abortController.signal.aborted) {
        report.status = "cancelled";
        addLog(report, "Đã dừng chạy lại kênh lỗi theo yêu cầu.", "warn");
      } else {
        report.status = "completed";
        const t = report.totals;
        addLog(
          report,
          `Hoàn tất chạy lại! Tổng hiện có ${t.succeeded_channels}/${t.total_channels} ${unit} OK, ${t.failed_channels} lỗi.`,
          t.failed_channels > 0 ? "warn" : "success",
        );
      }
    } catch (err) {
      report.status = "failed";
      report.error = err?.message || String(err);
      report.active_channels = [];
      addLog(report, `Lỗi khi chạy lại: ${report.error}`, "error");
    } finally {
      await refreshApifyUsage(token);
      logAuditCost(report, previousRunIds);
      persistReportSnapshot(report);
      setRunningUI(false);
      abortController = null;
      renderProgress(report);
      renderResults(report);
      refreshHistoryDropdown();
    }
  }

  async function verifyAllKeysInPool() {
    if (keyVerificationPromise && keyVerificationPool === keyPool)
      return keyVerificationPromise;
    const promise = performKeyVerification();
    keyVerificationPool = keyPool;
    keyVerificationPromise = promise;
    updateKeyActionState();
    try {
      return await promise;
    } finally {
      if (keyVerificationPromise === promise) {
        keyVerificationPromise = null;
        keyVerificationPool = null;
      }
      updateKeyActionState();
    }
  }

  async function performKeyVerification() {
    const poolAtStart = keyPool;
    const msg = $("tokenVerifyMsg");
    const apifyItems = keyPool.filter((k) => k.provider === "apify");
    if (apifyItems.length === 0) {
      msg.className = "hint-inline err";
      msg.textContent = "Chưa có Apify key nào trong danh sách để kiểm tra.";
      return;
    }

    const btn = $("verifyAllKeysBtn");
    if (btn) btn.disabled = true;
    msg.className = "hint-inline";
    msg.textContent = `Đang kiểm tra ${apifyItems.length} Apify key...`;

    apifyItems.forEach((k) => {
      k.status = "checking";
      k.statusText = "Đang kiểm tra...";
    });
    renderKeyPool();

    await Promise.all(
      apifyItems.map(async (item) => {
        try {
          const [me, limits] = await Promise.all([
            window.TikTokApify.verifyApifyToken(item.token),
            window.TikTokApify.fetchApifyLimits(item.token).catch(() => null),
          ]);
          item.usedUsd = limits ? limits.usedUsd : null;
          item.maxUsd = limits ? limits.maxUsd : null;
          item.remainingUsd = limits ? limits.remainingUsd : null;

          if (
            !limits ||
            !Number.isFinite(limits.remainingUsd) ||
            !Number.isFinite(limits.maxUsd)
          ) {
            item.status = "unknown";
            item.statusText = "Token hợp lệ · chưa xác định được số dư";
          } else if (limits.remainingUsd <= 0.005) {
            item.status = "exhausted";
            item.statusText = `Hết hạn mức (${formatUsd(limits.usedUsd)}/${formatUsd(limits.maxUsd)})`;
          } else {
            item.status = "ok";
            const usageStr =
              limits && limits.usedUsd !== null && limits.maxUsd !== null
                ? `${formatUsd(limits.usedUsd)}/${formatUsd(limits.maxUsd)}`
                : me.username || "OK";
            item.statusText = `✓ ${usageStr}`;
          }
        } catch (err) {
          item.status = "error";
          item.statusText = `✗ Lỗi (${err.status || "invalid"})`;
        }
      }),
    );

    if (keyPool !== poolAtStart) return;
    renderKeyPool();
    const summary = summarizeKeyPoolUsage(apifyItems);
    renderUsageBadge(summary);
    msg.className =
      summary.availableKeys > 0
        ? "hint-inline ok"
        : summary.unknownKeys
          ? "hint-inline"
          : "hint-inline err";
    const balanceNote = ` · ${summary.unknownKeys ? "Đã xác nhận còn" : "Còn khả dụng"}: ${formatUsd(summary.remainingUsd)}`;
    const totalNote =
      summary.usedUsd !== null
        ? ` · Đã dùng tất cả: ${formatUsd(summary.usedUsd)} / ${formatUsd(summary.maxUsd)}`
        : "";
    const unknownNote = summary.unknownKeys
      ? ` · ${summary.unknownKeys} key chưa xác định số dư`
      : "";
    msg.textContent = `Đã kiểm tra ${apifyItems.length} Apify key: ${summary.availableKeys} khả dụng${balanceNote}${totalNote}${unknownNote}`;
    if (btn) btn.disabled = false;
  }

  async function handleImportKeysFile(file) {
    const msg = $("tokenVerifyMsg");
    if (!file) return;
    const importVersion = ++keyImportVersion;
    if (
      !window.TikTokExcel ||
      typeof window.TikTokExcel.parseKeysFromFile !== "function"
    ) {
      msg.className = "hint-inline err";
      msg.textContent = "Chức năng đọc file Excel chưa sẵn sàng.";
      return;
    }

    pendingKeyImports += 1;
    updateKeyActionState();
    try {
      msg.className = "hint-inline";
      msg.textContent = `Đang đọc file ${file.name}...`;
      const imported = await window.TikTokExcel.parseKeysFromFile(file);
      if (importVersion !== keyImportVersion) return;
      if (!imported || imported.length === 0) {
        msg.className = "hint-inline err";
        msg.textContent =
          "Không tìm thấy key hợp lệ trong file (hãy thay các dòng mẫu xxx bằng key thật).";
        return;
      }

      const existingSet = new Set();
      const importedPool = [];
      for (const item of imported) {
        const dedup = `${item.provider}::${item.token}`;
        if (existingSet.has(dedup)) continue;
        existingSet.add(dedup);
        importedPool.push({
          id: makeKeyId(),
          provider: item.provider,
          token: item.token,
          label: item.label,
          status: "ready",
          statusText:
            item.provider === "scrappa" ? "Đã lưu (chờ tích hợp)" : "Sẵn sàng",
          usedUsd: null,
          maxUsd: null,
          remainingUsd: null,
        });
      }

      keyPool = importedPool;
      manualTokenValidation = null;
      $("tokenInput").value =
        keyPool.find((k) => k.provider === "apify")?.token || "";
      const usageBadge = $("usageBadge");
      usageBadge.classList.add("hidden");
      usageBadge.textContent = "";
      usageBadge.title = "";
      $("verifyAllKeysBtn").disabled = false;

      saveTokenIfAllowed();
      renderKeyPool();
      msg.className = "hint-inline ok";
      msg.textContent = `✓ Đã thay danh sách cũ bằng ${keyPool.length} key từ "${file.name}".`;

      if (keyPool.some((k) => k.provider === "apify")) {
        await verifyAllKeysInPool();
      }
    } catch (err) {
      if (importVersion !== keyImportVersion) return;
      msg.className = "hint-inline err";
      msg.textContent = `✗ Không đọc được file key: ${err.message || err}`;
    } finally {
      pendingKeyImports -= 1;
      updateKeyActionState();
    }
  }

  async function handleVerifyToken() {
    const poolAtStart = keyPool;
    const token = $("tokenInput").value.trim();
    const msg = $("tokenVerifyMsg");
    if (!token && keyPool.some((k) => k.provider === "apify")) {
      return verifyAllKeysInPool();
    }
    if (!token) {
      msg.className = "hint-inline err";
      msg.textContent =
        "Vui lòng nhập APIFY_TOKEN hoặc nạp file Excel key trước.";
      return;
    }
    $("verifyTokenBtn").disabled = true;
    msg.className = "hint-inline";
    msg.textContent = "Đang kiểm tra token với Apify...";
    try {
      const [me, limitsInfo] = await Promise.all([
        window.TikTokApify.verifyApifyToken(token),
        refreshApifyUsage(token),
      ]);
      if (keyPool !== poolAtStart) return;
      saveTokenIfAllowed();
      msg.className = "hint-inline ok";
      const budgetNote =
        limitsInfo && limitsInfo.usedUsd !== null && limitsInfo.maxUsd !== null
          ? ` · Đã dùng ${formatUsd(limitsInfo.usedUsd)} / ${formatUsd(limitsInfo.maxUsd)} tháng này`
          : "";
      msg.textContent = `✓ Token hợp lệ — tài khoản: ${me.username || me.email || "OK"}${budgetNote}`;
    } catch (err) {
      if (keyPool !== poolAtStart) return;
      msg.className = "hint-inline err";
      msg.textContent = `✗ Token không hợp lệ hoặc lỗi mạng: ${err.message}`;
    } finally {
      $("verifyTokenBtn").disabled = false;
    }
  }

  function getSupabaseClient() {
    if (!supabaseService && window.GiveawaySupabase && window.GiveawayConfig?.getSupabaseConfig?.().isConfigured) {
      supabaseService = window.GiveawaySupabase.createFromConfig();
    }
    return supabaseService;
  }

  function renderTrackerAuthUI() {
    const loginBtn = $("trackerAuthBtn");
    const accountBadge = $("trackerAccountBadge");
    const logoutBtn = $("trackerLogoutBtn");
    if (!loginBtn || !accountBadge || !logoutBtn) return;
    const email = supabaseSession?.user?.email || "";
    const signedIn = Boolean(supabaseSession);
    loginBtn.classList.toggle("hidden", signedIn);
    accountBadge.classList.toggle("hidden", !signedIn);
    logoutBtn.classList.toggle("hidden", !signedIn);
    accountBadge.textContent = email ? `👤 ${email}` : "";
    $("manualTokenWrap")?.classList.toggle("hidden", signedIn);
    $("syncVaultKeysBtn")?.classList.toggle("hidden", !signedIn);
    renderKeyPool();
  }

  function clearSessionKeys(message = "") {
    keyImportVersion += 1;
    keyPool = [];
    manualTokenValidation = null;
    $("tokenInput").value = "";
    const usageBadge = $("usageBadge");
    if (usageBadge) {
      usageBadge.classList.add("hidden");
      usageBadge.textContent = "";
      usageBadge.title = "";
    }
    saveTokenIfAllowed();
    renderKeyPool();
    updateTokenBadge();
    if (message) {
      const msg = $("tokenVerifyMsg");
      if (msg) {
        msg.className = "hint-inline";
        msg.textContent = message;
      }
    }
  }

  async function syncSecretsFromSupabase(silent = false) {
    const svc = getSupabaseClient();
    if (!svc) return;
    const msg = $("tokenVerifyMsg");
    try {
      const auth = await svc.getSession();
      supabaseSession = auth?.session || null;
      renderTrackerAuthUI();
      if (!supabaseSession) return;
      const res = await svc.fetchStudioSecrets();
      const rawKeys = Array.isArray(res?.config?.apify_keys) ? res.config.apify_keys : [];
      const seen = new Set();
      const loaded = [];
      for (const item of rawKeys) {
        const token = String(typeof item === "string" ? item : item?.token || "").trim();
        if (!token || seen.has(token)) continue;
        seen.add(token);
        loaded.push({
          id: makeKeyId(),
          provider: "apify",
          token,
          label: String(typeof item === "object" && item?.label ? item.label : `Apify #${loaded.length + 1}`).trim(),
          status: "ready",
          statusText: "Sẵn sàng",
          usedUsd: null,
          maxUsd: null,
          remainingUsd: null,
        });
      }
      if (!loaded.length) {
        clearSessionKeys(
          "Đã đăng nhập Supabase, nhưng Kho Key chưa có Apify key nào. Mở Quay thưởng → 🔑 Kho Key để thêm và bấm Lưu lên Supabase."
        );
        return;
      }
      keyImportVersion += 1;
      keyPool = loaded;
      manualTokenValidation = null;
      $("tokenInput").value = loaded[0].token;
      saveTokenIfAllowed();
      renderKeyPool();
      updateTokenBadge();
      if (msg) {
        msg.className = "hint-inline ok";
        msg.textContent = `✓ Đã nạp ${loaded.length} Apify key từ Kho Key Supabase (chỉ giữ trong phiên, không lưu vào máy).`;
      }
      await verifyAllKeysInPool();
    } catch (err) {
      if (!silent && msg) {
        msg.className = "hint-inline err";
        msg.textContent = `✗ Không đồng bộ được Kho Key Supabase: ${err.message || err}`;
      }
    }
  }

  function initTrackerAuth() {
    const loginBtn = $("trackerAuthBtn");
    const logoutBtn = $("trackerLogoutBtn");
    const dialog = $("trackerAuthDialog");
    const closeBtn = $("closeTrackerAuthBtn");
    const form = $("trackerAuthForm");
    const errEl = $("trackerAuthMsg");
    if (!loginBtn || !dialog || !form) return;

    renderTrackerAuthUI();
    loginBtn.addEventListener("click", () => {
      if (errEl) errEl.textContent = "";
      dialog.showModal();
      $("trackerAuthEmail")?.focus();
    });
    closeBtn?.addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (e) => {
      const rect = dialog.getBoundingClientRect();
      if (e.target === dialog && (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)) {
        dialog.close();
      }
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const svc = getSupabaseClient();
      if (!svc) {
        if (errEl) errEl.textContent = "Chưa cấu hình Supabase.";
        return;
      }
      const submitBtn = $("trackerAuthSubmitBtn");
      const email = $("trackerAuthEmail").value.trim();
      const password = $("trackerAuthPassword").value;
      if (submitBtn) submitBtn.disabled = true;
      if (errEl) errEl.textContent = "";
      try {
        await svc.signInWithPassword(email, password);
        $("trackerAuthPassword").value = "";
        dialog.close();
        await syncSecretsFromSupabase(false);
      } catch (err) {
        if (errEl) errEl.textContent = err.message || "Đăng nhập thất bại.";
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    logoutBtn?.addEventListener("click", async () => {
      const svc = getSupabaseClient();
      try {
        if (svc) await svc.signOut();
      } catch (_) {}
      supabaseSession = null;
      renderTrackerAuthUI();
      clearSessionKeys("Đã đăng xuất và xóa toàn bộ key khỏi phiên hiện tại.");
    });

    $("syncVaultKeysBtn")?.addEventListener("click", async () => {
      const btn = $("syncVaultKeysBtn");
      if (btn) btn.disabled = true;
      try {
        await syncSecretsFromSupabase(false);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    syncSecretsFromSupabase(true);
  }

  function init() {
    applyDatePreset("28");

    const savedPlatform = localStorage.getItem(STORAGE_PLATFORM_KEY);
    applyPlatformUI(savedPlatform || "tiktok", {
      loadDraft: true,
      resetActor: true,
    });
    updateSortOptions(activePlatform);

    keyPool = loadSavedKeyPool();
    renderKeyPool();
    updateTokenBadge();

    const savedReport = loadSavedReport();
    if (savedReport && savedReport.channel_summaries.length > 0) {
      sessionReports.push(savedReport);
      currentReport = savedReport;
      updateSortOptions(savedReport.platform || "tiktok");
      refreshHistoryDropdown();
      renderProgress(currentReport);
      renderResults(currentReport);
    }

    window.addEventListener("beforeunload", (e) => {
      if (isRunning) {
        e.preventDefault();
        e.returnValue = "";
      }
    });

    $("platformSwitch").addEventListener("click", (e) => {
      if (isRunning) return;
      const btn = e.target.closest(".platform-pill");
      if (!btn || !btn.dataset.platform) return;
      if (btn.dataset.platform === activePlatform) return;
      applyPlatformUI(btn.dataset.platform, {
        loadDraft: true,
        resetActor: true,
      });
    });

    $("tokenInput").addEventListener("input", saveTokenIfAllowed);
    initTrackerAuth();

    $("toggleTokenBtn").addEventListener("click", () => {
      const inp = $("tokenInput");
      inp.type = inp.type === "password" ? "text" : "password";
    });

    $("verifyTokenBtn").addEventListener("click", handleVerifyToken);

    const keyPoolDialog = $("keyPoolDialog");
    $("viewAllKeysBtn").addEventListener("click", () =>
      keyPoolDialog.showModal(),
    );
    $("closeKeyPoolBtn").addEventListener("click", () => keyPoolDialog.close());
    keyPoolDialog.addEventListener("click", (e) => {
      const rect = keyPoolDialog.getBoundingClientRect();
      if (
        e.target === keyPoolDialog &&
        (e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom)
      ) {
        keyPoolDialog.close();
      }
    });

    const keyImportDialog = $("keyImportDialog");
    $("openKeyImportBtn").addEventListener("click", () => {
      $("keyImportMessage").textContent = "";
      keyImportDialog.showModal();
    });
    $("closeKeyImportBtn").addEventListener("click", () =>
      keyImportDialog.close(),
    );
    keyImportDialog.addEventListener("click", (e) => {
      const rect = keyImportDialog.getBoundingClientRect();
      if (
        e.target === keyImportDialog &&
        (e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom)
      ) {
        keyImportDialog.close();
      }
    });
    $("chooseKeyFileBtn").addEventListener("click", () =>
      $("tokenFileInput").click(),
    );

    $("tokenFileInput").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      keyImportDialog.close();
      await handleImportKeysFile(file);
      e.target.value = "";
    });

    $("downloadKeyTemplateBtn").addEventListener("click", async () => {
      try {
        await window.TikTokExcel.downloadKeyTemplateExcel();
      } catch (err) {
        const msg = $("keyImportMessage");
        msg.textContent = err.message || String(err);
      }
    });

    $("verifyAllKeysBtn").addEventListener("click", verifyAllKeysInPool);

    $("clearKeyPoolBtn").addEventListener("click", () => {
      clearSessionKeys("Đã xóa danh sách key khỏi phiên hiện tại.");
    });

    $("usageBadge").addEventListener("click", async () => {
      const el = $("usageBadge");
      const prev = el.textContent;
      el.textContent = "⏳ Đang cập nhật...";
      if (keyPool.filter((k) => k.provider === "apify").length > 1) {
        await verifyAllKeysInPool();
        return;
      }
      const apifyList = getApifyTokensForRun();
      const info = await refreshApifyUsage(apifyList[0]?.token || "");
      if (!info) el.textContent = prev;
    });

    $("clearTokenBtn").addEventListener("click", () => {
      clearSessionKeys("Đã xóa token và danh sách key khỏi phiên hiện tại.");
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
        const handles = window.TikTokApify.parseChannels(
          combined,
          activePlatform,
        );
        $("channelsInput").value = handles
          .map((h) => fmtChannel(h, activePlatform))
          .join("\n");
        updateChannelCount();
        e.target.value = "";
      };
      reader.readAsText(file);
    });

    $("datePresets").addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      document
        .querySelectorAll("#datePresets .chip")
        .forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      applyDatePreset(btn.dataset.days);
    });

    setupDateField("startDate", "startDatePicker");
    setupDateField("endDate", "endDatePicker");

    document.querySelectorAll(".date-picker-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const picker = $(btn.dataset.picker);
        if (!picker) return;
        if (typeof picker.showPicker === "function") {
          try {
            picker.showPicker();
            return;
          } catch (_) {}
        }
        picker.focus();
        picker.click();
      });
    });

    $("startBtn").addEventListener("click", startAudit);
    $("retryFailedBtn").addEventListener("click", retryFailedChannels);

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
        postsVisibleLimit = POSTS_PAGE_SIZE;
        document
          .querySelectorAll(".tab")
          .forEach((t) => t.classList.remove("active"));
        btn.classList.add("active");
        $("channelsTab").classList.toggle("hidden", activeTab !== "channels");
        $("postsTab").classList.toggle("hidden", activeTab !== "posts");
        updateSortOptions(currentReport?.platform || activePlatform);
        renderActiveTable();
      });
    });

    $("clearFilterBtn").addEventListener("click", () => {
      resetTableFilters();
      renderActiveTable();
    });

    $("searchInput").addEventListener("input", () => {
      postsVisibleLimit = POSTS_PAGE_SIZE;
      renderActiveTable();
    });
    $("sortSelect").addEventListener("change", () => {
      postsVisibleLimit = POSTS_PAGE_SIZE;
      renderActiveTable();
    });
    $("postChannelFilter").addEventListener("change", () => {
      postsVisibleLimit = POSTS_PAGE_SIZE;
      renderActiveTable();
    });

    $("postsLoadMoreBtn").addEventListener("click", () => {
      postsVisibleLimit += POSTS_PAGE_SIZE;
      renderActiveTable();
    });

    $("historySelect").addEventListener("change", (e) => {
      const idx = parseInt(e.target.value, 10);
      if (Number.isNaN(idx) || !sessionReports[idx]) return;
      resetTableFilters();
      currentReport = sessionReports[idx];
      updateSortOptions(currentReport.platform || "tiktok");
      renderProgress(currentReport);
      renderResults(currentReport);
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
