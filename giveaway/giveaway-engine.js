/**
 * Pure giveaway filtering, blacklist matching, CSPRNG winner selection,
 * and substitute promotion engine.
 *
 * Works both in browser (window.GiveawayEngine) and Node.js (module.exports)
 * with zero build step and zero external dependencies.
 */
(function (global) {
  "use strict";

  const DRAW_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  const REJECTION_REASONS = {
    EMPTY_USER: "Không xác định được tài khoản",
    IS_REPLY: "Bình luận trả lời (reply)",
    HOST_COMMENT: "Bình luận của chủ kênh/page",
    MANUAL_EXCLUDED: "Loại thủ công",
    BLACKLISTED: "Nằm trong Blacklist đã trúng thưởng",
    OUT_OF_TIME_RANGE: "Ngoài khung thời gian hợp lệ",
    MISSING_KEYWORD: "Thiếu từ khóa / hashtag bắt buộc",
    MIN_TAGS: "Chưa đủ số lượng @tag bạn bè",
    DUPLICATE_USER: "Trùng tài khoản (chỉ tính 1 phiếu)",
  };

  function stripVietnameseAccents(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D");
  }

  function normalizeText(str, ignoreAccents = true) {
    const base = String(str || "").trim().replace(/\s+/g, " ");
    const lowered = ignoreAccents ? stripVietnameseAccents(base) : base;
    return lowered.toLowerCase();
  }

  function normalizeProfileUrl(url) {
    const raw = String(url || "").trim();
    if (!raw) return "";
    try {
      const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
      const pathname = parsed.pathname.replace(/\/+$/, "").toLowerCase();
      if ((host === "facebook.com" || host.endsWith(".facebook.com")) && pathname === "/profile.php") {
        const id = parsed.searchParams.get("id");
        if (id && /^\d+$/.test(id.trim())) {
          return `https://facebook.com/profile.php?id=${id.trim()}`;
        }
      }
      return `https://${host}${pathname}`;
    } catch {
      return raw.toLowerCase().replace(/\/+$/, "");
    }
  }

  function extractFacebookKeyFromUrl(url) {
    const normalized = normalizeProfileUrl(url);
    if (!normalized) return "";
    try {
      const parsed = new URL(normalized);
      if (parsed.hostname !== "facebook.com" && !parsed.hostname.endsWith(".facebook.com")) return "";
      if (parsed.pathname === "/profile.php") {
        const id = parsed.searchParams.get("id");
        if (id && /^\d+$/.test(id.trim())) return `fbid:${id.trim()}`;
      }
      const segments = parsed.pathname.split("/").filter(Boolean);
      if (segments.length === 1 && !["watch", "reel", "reels", "posts", "groups", "people"].includes(segments[0])) {
        return `slug:${segments[0].toLowerCase()}`;
      }
      if (segments[0] === "people" && segments[2] && /^\d+$/.test(segments[2])) {
        return `fbid:${segments[2]}`;
      }
    } catch {
      // Ignore malformed URL
    }
    return "";
  }

  function buildUserKey(platform, rawUser = {}) {
    const plat = String(platform || "manual").toLowerCase();
    const uid = String(rawUser.uid || rawUser.authorId || rawUser.profileId || "").trim();
    const username = String(rawUser.username || rawUser.uniqueId || "")
      .trim()
      .replace(/^@+/, "")
      .toLowerCase();
    const displayName = normalizeText(rawUser.display_name || rawUser.displayName || rawUser.name || "", true);
    const profileUrl = String(rawUser.profile_url || rawUser.profileUrl || "").trim();

    if (plat === "tiktok") {
      if (uid) return `uid:${uid}`;
      if (username) return `handle:${username}`;
      if (profileUrl) {
        const m = /tiktok\.com\/@([A-Za-z0-9._]+)/i.exec(profileUrl);
        if (m) return `handle:${m[1].toLowerCase()}`;
      }
      if (displayName) return `name:${displayName}`;
      return "";
    }

    if (plat === "facebook") {
      if (uid) return `fbid:${uid}`;
      const fromUrl = extractFacebookKeyFromUrl(profileUrl);
      if (fromUrl) return fromUrl;
      if (username) return `slug:${username}`;
      if (displayName) return `name:${displayName}`;
      return "";
    }

    if (uid) return `id:${uid}`;
    if (username) return `handle:${username}`;
    if (profileUrl) return `url:${normalizeProfileUrl(profileUrl)}`;
    if (displayName) return `name:${displayName}`;
    return "";
  }

  function countMentions(text, rawMentions) {
    const explicitCount = Array.isArray(rawMentions)
      ? rawMentions.filter(Boolean).length
      : Number.isFinite(Number(rawMentions))
        ? Math.max(0, Math.trunc(Number(rawMentions)))
        : 0;
    const str = String(text || "");
    const matches = str.match(/(^|[\s,(])@[\p{L}\p{N}._-]{1,64}/gu);
    const textCount = matches ? matches.length : 0;
    return Math.max(explicitCount, textCount);
  }

  function parseDateMs(value) {
    if (value === null || value === undefined || value === "") return null;
    if (value instanceof Date) {
      const ms = value.getTime();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return value < 1e12 ? value * 1000 : value;
    }
    const ms = Date.parse(String(value));
    return Number.isFinite(ms) ? ms : null;
  }

  function normalizeExcludeSet(list) {
    const set = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const clean = String(item || "").trim().toLowerCase();
      if (!clean) continue;
      set.add(clean);
      if (clean.startsWith("@")) {
        set.add(clean.slice(1));
        set.add(`handle:${clean.slice(1)}`);
      }
      if (clean.includes("http://") || clean.includes("https://") || clean.includes("facebook.com") || clean.includes("tiktok.com")) {
        set.add(normalizeProfileUrl(clean));
        const fbKey = extractFacebookKeyFromUrl(clean);
        if (fbKey) set.add(fbKey);
      }
    }
    return set;
  }

  function matchesExcludeSet(comment, excludeSet) {
    if (!excludeSet || excludeSet.size === 0) return false;
    const candidates = [
      comment.user_key,
      comment.username,
      comment.username ? `@${comment.username}` : "",
      comment.username ? `handle:${comment.username}` : "",
      comment.username ? `slug:${comment.username}` : "",
      normalizeProfileUrl(comment.profile_url),
    ];
    return candidates.some((c) => c && excludeSet.has(String(c).trim().toLowerCase()));
  }

  function isRecordActiveForRule(record, rules, nowMs) {
    if (!record || record.is_active === false) return false;

    const expiresMs = parseDateMs(record.expires_at);
    if (expiresMs !== null && expiresMs <= nowMs) return false;

    const mode = rules.blacklist_mode || "all_active";
    if (mode === "off") return false;

    if (mode === "within_days") {
      const days = Math.max(1, Number(rules.blacklist_days) || 30);
      const createdMs = parseDateMs(record.created_at);
      if (createdMs !== null && nowMs - createdMs > days * 86400000) {
        return false;
      }
    } else if (mode === "same_campaign") {
      const targetCampaign = normalizeText(rules.campaign_name || "", true);
      const recordCampaign = normalizeText(record.campaign_name || "", true);
      if (!targetCampaign || targetCampaign !== recordCampaign) {
        return false;
      }
    }

    return true;
  }

  function buildBlacklistIndex(blacklistRecords, rules, nowMs) {
    if (!Array.isArray(blacklistRecords) || blacklistRecords.length === 0 || (rules.blacklist_mode || "all_active") === "off") {
      return null;
    }
    const byKey = new Map();
    const byUsername = new Map();
    const byProfile = new Map();
    const addEntry = (map, key, rec) => {
      if (!key) return;
      let bucket = map.get(key);
      if (!bucket) { bucket = []; map.set(key, bucket); }
      bucket.push(rec);
    };
    for (const rec of blacklistRecords) {
      if (!isRecordActiveForRule(rec, rules, nowMs)) continue;
      const rPlatform = String(rec.platform || "manual").toLowerCase();
      const entry = { rec, platform: rPlatform };
      const rKey = String(rec.user_key || "").trim().toLowerCase();
      const rUser = String(rec.username || "").trim().replace(/^@+/, "").toLowerCase();
      const rUrl = normalizeProfileUrl(rec.profile_url);
      addEntry(byKey, rKey, entry);
      addEntry(byUsername, rUser, entry);
      addEntry(byProfile, rUrl, entry);
    }
    if (byKey.size === 0 && byUsername.size === 0 && byProfile.size === 0) return null;
    return { byKey, byUsername, byProfile };
  }

  function lookupBlacklistIndex(comment, index) {
    if (!index) return null;
    const cPlatform = String(comment.platform || "manual").toLowerCase();
    const matchBucket = (bucket) => {
      if (!bucket) return null;
      for (const item of bucket) {
        if (item.platform === "manual" || cPlatform === "manual" || item.platform === cPlatform) {
          return item.rec;
        }
      }
      return null;
    };
    const cKey = String(comment.user_key || "").trim().toLowerCase();
    if (cKey) {
      const m = matchBucket(index.byKey.get(cKey));
      if (m) return m;
    }
    const cUser = String(comment.username || "").trim().replace(/^@+/, "").toLowerCase();
    if (cUser) {
      const m = matchBucket(index.byUsername.get(cUser));
      if (m) return m;
    }
    const cUrl = normalizeProfileUrl(comment.profile_url);
    if (cUrl) {
      const m = matchBucket(index.byProfile.get(cUrl));
      if (m) return m;
    }
    return null;
  }

  function isUserBlacklisted(comment, blacklistRecords, rules = {}, nowDate = new Date()) {
    if (!comment || !Array.isArray(blacklistRecords) || blacklistRecords.length === 0) {
      return null;
    }
    const nowMs = parseDateMs(nowDate) ?? Date.now();
    const index = buildBlacklistIndex(blacklistRecords, rules, nowMs);
    return lookupBlacklistIndex(comment, index);
  }

  function matchesPreparedKeywords(commentText, cleanKeywords, matchMode, ignoreAccents) {
    if (cleanKeywords.length === 0) return true;
    const haystack = normalizeText(commentText, ignoreAccents);
    if (matchMode === "all") {
      return cleanKeywords.every((kw) => haystack.includes(kw));
    }
    return cleanKeywords.some((kw) => haystack.includes(kw));
  }

  function filterComments(comments, blacklistRecords = [], rules = {}, nowDate = new Date()) {
    const list = Array.isArray(comments) ? comments : [];
    const cfg = {
      dedupe_by_user: rules.dedupe_by_user !== false,
      dedupe_strategy: rules.dedupe_strategy === "latest" ? "latest" : "first",
      include_replies: Boolean(rules.include_replies),
      required_keywords: Array.isArray(rules.required_keywords) ? rules.required_keywords : [],
      keyword_match_mode: rules.keyword_match_mode === "all" ? "all" : "any",
      ignore_accents: rules.ignore_accents !== false,
      min_tags: Math.max(0, Number(rules.min_tags) || 0),
      date_from: rules.date_from || null,
      date_to: rules.date_to || null,
      exclude_hosts: rules.exclude_hosts || [],
      manual_excluded_keys: rules.manual_excluded_keys || [],
      blacklist_mode: rules.blacklist_mode || "all_active",
      blacklist_days: Number(rules.blacklist_days) || 30,
      campaign_name: rules.campaign_name || "",
    };

    const hostSet = normalizeExcludeSet(cfg.exclude_hosts);
    const manualSet = normalizeExcludeSet(cfg.manual_excluded_keys);
    const dateFromMs = parseDateMs(cfg.date_from);
    const dateToMs = parseDateMs(cfg.date_to);
    const nowMs = parseDateMs(nowDate) ?? Date.now();
    const blacklistIndex = buildBlacklistIndex(blacklistRecords, cfg, nowMs);
    const cleanKeywords = cfg.required_keywords
      .map((k) => normalizeText(k, cfg.ignore_accents))
      .filter(Boolean);

    const passedBeforeDedupe = [];
    const rejected = [];
    const reasonCounts = {};

    const addRejected = (comment, code, detail = "") => {
      reasonCounts[code] = (reasonCounts[code] || 0) + 1;
      rejected.push({
        comment,
        reason_code: code,
        reason_label: detail || REJECTION_REASONS[code] || code,
      });
    };

    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const comment = {
        ...raw,
        user_key: raw.user_key || buildUserKey(raw.platform, raw),
        mentions_count: cfg.min_tags > 0 ? countMentions(raw.comment_text, raw.mentions_count) : (Number(raw.mentions_count) || 0),
      };

      if (!comment.user_key) {
        addRejected(comment, "EMPTY_USER");
        continue;
      }

      if (!cfg.include_replies && comment.is_reply) {
        addRejected(comment, "IS_REPLY");
        continue;
      }

      if (hostSet.size > 0 && matchesExcludeSet(comment, hostSet)) {
        addRejected(comment, "HOST_COMMENT");
        continue;
      }

      if (manualSet.size > 0 && matchesExcludeSet(comment, manualSet)) {
        addRejected(comment, "MANUAL_EXCLUDED");
        continue;
      }

      const blMatch = lookupBlacklistIndex(comment, blacklistIndex);
      if (blMatch) {
        const detail = blMatch.reason
          ? `Blacklist: ${blMatch.reason}`
          : REJECTION_REASONS.BLACKLISTED;
        addRejected(comment, "BLACKLISTED", detail);
        continue;
      }

      if (dateFromMs !== null || dateToMs !== null) {
        const ts = parseDateMs(comment.commented_at);
        if (ts === null || (dateFromMs !== null && ts < dateFromMs) || (dateToMs !== null && ts > dateToMs)) {
          addRejected(comment, "OUT_OF_TIME_RANGE");
          continue;
        }
      }

      if (cleanKeywords.length > 0 && !matchesPreparedKeywords(comment.comment_text, cleanKeywords, cfg.keyword_match_mode, cfg.ignore_accents)) {
        addRejected(comment, "MISSING_KEYWORD");
        continue;
      }

      if (cfg.min_tags > 0 && comment.mentions_count < cfg.min_tags) {
        addRejected(comment, "MIN_TAGS", `Cần tối thiểu ${cfg.min_tags} @tag (hiện có ${comment.mentions_count})`);
        continue;
      }

      passedBeforeDedupe.push(comment);
    }

    let eligible = [];
    if (!cfg.dedupe_by_user) {
      eligible = passedBeforeDedupe;
    } else {
      const byUser = new Map();
      for (const comment of passedBeforeDedupe) {
        const identity = `${comment.platform || "manual"}::${comment.user_key}`;
        if (!byUser.has(identity)) {
          byUser.set(identity, comment);
        } else if (cfg.dedupe_strategy === "latest") {
          const prev = byUser.get(identity);
          const prevTs = parseDateMs(prev.commented_at);
          const curTs = parseDateMs(comment.commented_at);
          if (curTs === null || prevTs === null || curTs >= prevTs) {
            addRejected(prev, "DUPLICATE_USER");
            byUser.set(identity, comment);
          } else {
            addRejected(comment, "DUPLICATE_USER");
          }
        } else {
          const prev = byUser.get(identity);
          const prevTs = parseDateMs(prev.commented_at);
          const curTs = parseDateMs(comment.commented_at);
          if (curTs !== null && prevTs !== null && curTs < prevTs) {
            addRejected(prev, "DUPLICATE_USER");
            byUser.set(identity, comment);
          } else {
            addRejected(comment, "DUPLICATE_USER");
          }
        }
      }
      eligible = Array.from(byUser.values());
    }

    const uniqueEligibleUsers = new Set(eligible.map((c) => `${c.platform || "manual"}::${c.user_key}`)).size;
    const uniqueBlacklistedUsers = new Set(
      rejected
        .filter((r) => r.reason_code === "BLACKLISTED")
        .map((r) => `${r.comment.platform || "manual"}::${r.comment.user_key}`)
    ).size;

    return {
      eligible,
      rejected,
      stats: {
        total_comments: list.length,
        eligible_entries: eligible.length,
        unique_eligible_users: uniqueEligibleUsers,
        rejected_count: rejected.length,
        blacklisted_excluded: uniqueBlacklistedUsers,
        blacklisted_comments: reasonCounts.BLACKLISTED || 0,
        reason_counts: reasonCounts,
      },
    };
  }

  function defaultCryptoUint32() {
    const cryptoObj =
      typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function"
        ? crypto
        : typeof require === "function"
          ? require("crypto").webcrypto
          : null;
    if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
      throw new Error("Trình duyệt không hỗ trợ crypto.getRandomValues để quay ngẫu nhiên an toàn.");
    }
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return buf[0];
  }

  function randomIntBelow(maxExclusive, rngUint32 = defaultCryptoUint32) {
    if (maxExclusive <= 1) return 0;
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    let value;
    do {
      value = rngUint32() >>> 0;
    } while (value >= limit);
    return value % maxExclusive;
  }

  function generateDrawCode(date = new Date(), rngUint32 = defaultCryptoUint32) {
    const d = date instanceof Date ? date : new Date(date);
    const pad = (n) => String(n).padStart(2, "0");
    const ymd = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
    let suffix = "";
    for (let i = 0; i < 4; i++) {
      suffix += DRAW_CODE_ALPHABET[randomIntBelow(DRAW_CODE_ALPHABET.length, rngUint32)];
    }
    return `DRAW-${ymd}-${suffix}`;
  }

  function pickRandomWinners(eligible, winnerCount = 1, substituteCount = 0, rngUint32 = defaultCryptoUint32) {
    const pool = Array.isArray(eligible) ? eligible.slice() : [];
    const wantWinners = Math.max(0, Math.trunc(Number(winnerCount) || 0));
    const wantSubs = Math.max(0, Math.trunc(Number(substituteCount) || 0));

    // Fisher-Yates unbiased shuffle
    for (let i = pool.length - 1; i > 0; i--) {
      const j = randomIntBelow(i + 1, rngUint32);
      const tmp = pool[i];
      pool[i] = pool[j];
      pool[j] = tmp;
    }

    const pickedIdentities = new Set();
    const winners = [];
    const substitutes = [];

    for (const entry of pool) {
      if (winners.length >= wantWinners && substitutes.length >= wantSubs) break;
      const identity = `${entry.platform || "manual"}::${entry.user_key}`;
      if (pickedIdentities.has(identity)) continue;
      pickedIdentities.add(identity);

      if (winners.length < wantWinners) {
        winners.push({
          role: "winner",
          rank_order: winners.length + 1,
          status: "pending",
          status_note: "",
          blacklisted: false,
          comment: entry,
        });
      } else if (substitutes.length < wantSubs) {
        substitutes.push({
          role: "substitute",
          rank_order: substitutes.length + 1,
          status: "pending",
          status_note: "",
          blacklisted: false,
          comment: entry,
        });
      }
    }

    return {
      winners,
      substitutes,
      requested_winners: wantWinners,
      requested_substitutes: wantSubs,
      shortage: winners.length < wantWinners || substitutes.length < wantSubs,
      algorithm: "CSPRNG Fisher-Yates (crypto.getRandomValues)",
    };
  }

  function disqualifyAndPromote(outcome, winnerIndex, reason = "Không đạt điều kiện kiểm tra") {
    if (!outcome || !Array.isArray(outcome.winners) || !Array.isArray(outcome.substitutes)) {
      throw new Error("Dữ liệu kết quả quay không hợp lệ.");
    }
    if (winnerIndex < 0 || winnerIndex >= outcome.winners.length) {
      throw new Error("Vị trí người trúng không hợp lệ.");
    }

    const winners = outcome.winners.map((w) => ({ ...w }));
    const substitutes = outcome.substitutes.map((s) => ({ ...s }));
    const disqualified = winners[winnerIndex];

    if (disqualified.status === "disqualified") {
      return {
        outcome: { ...outcome, winners, substitutes },
        disqualified,
        promoted: null,
        alreadyDisqualified: true,
      };
    }

    disqualified.status = "disqualified";
    disqualified.status_note = String(reason || "Không đạt điều kiện").trim();
    disqualified.blacklisted = false;

    const nextPending = substitutes.filter(s => s.status === "pending").sort((a, b) => a.rank_order - b.rank_order)[0];
    const nextSubIdx = nextPending ? substitutes.indexOf(nextPending) : -1;
    let promoted = null;

    if (nextSubIdx !== -1) {
      const sub = substitutes[nextSubIdx];
      sub.status = "promoted";
      sub.status_note = `Đôn thay thế cho Giải #${disqualified.rank_order}`;

      promoted = {
        ...sub,
        role: "winner",
        rank_order: disqualified.rank_order,
        status: "promoted",
        status_note: `Đôn từ Dự phòng #${sub.rank_order} thay thế ${disqualified.comment.display_name || disqualified.comment.username}`,
        promoted_from_substitute_rank: sub.rank_order,
        replaced_winner_user_key: disqualified.comment.user_key,
      };
      winners.splice(winnerIndex + 1, 0, promoted);
    }

    return {
      outcome: { ...outcome, winners, substitutes },
      disqualified,
      promoted,
      alreadyDisqualified: false,
    };
  }

  function pickReplacement(eligible, previousPicks, rngUint32 = defaultCryptoUint32) {
    const identity = entry => `${entry.platform || "manual"}::${entry.user_key}`;
    const picked = new Set(previousPicks.map(identity));
    const remaining = eligible.filter(entry => !picked.has(identity(entry)));
    return pickRandomWinners(remaining, 1, 0, rngUint32).winners[0]?.comment || null;
  }

  const api = {
    REJECTION_REASONS,
    stripVietnameseAccents,
    normalizeText,
    normalizeProfileUrl,
    buildUserKey,
    countMentions,
    isUserBlacklisted,
    filterComments,
    randomIntBelow,
    generateDrawCode,
    pickRandomWinners,
    pickReplacement,
    disqualifyAndPromote,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.GiveawayEngine = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
