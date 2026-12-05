const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const Engine = require("../giveaway/giveaway-engine.js");
const Config = require("../giveaway/config.js");
const Comments = require("../giveaway/comments-client.js");
const Export = require("../giveaway/giveaway-export.js");
const UI = require("../giveaway/ui.js");

const appSource = fs.readFileSync(
  path.join(__dirname, "..", "giveaway", "giveaway-app.js"),
  "utf8"
);

function createFakeElement(tagName = "div", id = "") {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    id,
    value: "",
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    required: false,
    textContent: "",
    innerHTML: "",
    href: "",
    src: "",
    scrollTop: 0,
    scrollHeight: 0,
    clientWidth: 1280,
    clientHeight: 720,
    offsetWidth: 400,
    dataset: {},
    style: {},
    children,
    files: [],
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
      contains: (c) => classes.has(c),
    },
    setAttribute(name, val) {
      attrs.set(name, String(val));
      if (name === "id") el.id = String(val);
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute(name) {
      attrs.delete(name);
      if (name === "id") el.id = "";
      if (name === "src") el.src = "";
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    async dispatch(type, eventOverrides = {}) {
      const list = listeners.get(type) || [];
      const event = {
        type,
        target: el,
        currentTarget: el,
        preventDefault() {},
        ...eventOverrides,
      };
      for (const fn of list.slice()) {
        await fn(event);
      }
    },
    click() {
      return el.dispatch("click");
    },
    focus() {},
    reportValidity() {
      return true;
    },
    showModal() {
      el.open = true;
    },
    close() {
      el.open = false;
      el.dispatch("close");
    },
    parent: null,
    append(...nodes) {
      for (const node of nodes) {
        if (node && node.parent && node.parent.children) {
          const idx = node.parent.children.indexOf(node);
          if (idx !== -1) node.parent.children.splice(idx, 1);
        }
        if (node && typeof node === "object") node.parent = el;
        children.push(node);
      }
    },
    replaceChildren(...nodes) {
      children.length = 0;
      children.push(...nodes);
    },
    insertAdjacentHTML(_pos, html) {
      el.innerHTML += html;
    },
    contains(other) {
      return other === el || children.includes(other);
    },
    closest() {
      return null;
    },
    querySelector(sel) {
      if (el._sub && el._sub[sel]) return el._sub[sel];
      return createFakeElement("div");
    },
    querySelectorAll() {
      return [];
    },
    cloneNode() {
      const clone = createFakeElement(el.tagName);
      clone._sub = {
        ".stage-ticket-rank": createFakeElement("div"),
        ".stage-ticket-name": createFakeElement("h3"),
        ".stage-ticket-source": createFakeElement("p"),
        ".stage-ticket-comment": createFakeElement("blockquote"),
        ".stage-ticket-initials": createFakeElement("span"),
        ".stage-ticket-image": createFakeElement("img"),
        ".stage-ticket-actions": createFakeElement("div"),
        img: createFakeElement("img"),
      };
      return clone;
    },
    getContext() {
      return {
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        beginPath() {},
        arc() {},
        stroke() {},
        moveTo() {},
        lineTo() {},
        translate() {},
        rotate() {},
        fillRect() {},
        closePath() {},
        fill() {},
      };
    },
  };
  return el;
}

function createStudioHarness(options = {}) {
  const storage = new Map();
  const maxStorageBytes = options.maxStorageBytes ?? Infinity;
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => {
      const str = String(v);
      if (str.length > maxStorageBytes) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      storage.set(k, str);
    },
    removeItem: (k) => storage.delete(k),
  };

  const elements = new Map();
  const getEl = (id, tag = "div") => {
    if (!elements.has(id)) elements.set(id, createFakeElement(tag, id));
    return elements.get(id);
  };

  // Pre-seed essential elements with realistic initial values
  getEl("winner-count", "input").value = "3";
  getEl("dedupe", "input").checked = true;
  getEl("dedupe-strategy", "select").value = "first";
  getEl("ignore-accents", "input").checked = true;
  getEl("blacklist-mode", "select").value = "all_active";
  getEl("blacklist-days", "input").value = "30";
  getEl("is-public", "input").checked = true;
  getEl("dry-run", "input").checked = false;
  getEl("countdown", "select").value = "0";
  getEl("fetch-all-comments", "input").checked = true;
  getEl("max-comments", "input").value = "500";
  getEl("blacklist-status", "select").value = "active";
  getEl("blacklist-platform", "select").value = "";
  getEl("manual-platform", "select").value = "tiktok";
  getEl("manual-reason", "input").value = "Đã trúng thưởng";
  getEl("title", "input").value = "HUIYI · Test Gala";

  // Buttons that bind() disables/enables
  for (const btnId of [
    "start-draw", "reroll-spotlight", "go-to-results", "save-draw", "download-video",
    "copy-code", "copy-certificate", "export-draw", "new-draw", "demo-comments",
    "fetch-comments", "stop-fetch", "choose-comments-file", "sync-blacklist",
    "blacklist-refresh", "blacklist-add", "blacklist-export", "history-refresh",
    "settings-open", "auth-open", "auth-setup", "logout", "fullscreen", "sound-toggle",
    "record-toggle", "skip-reveal", "action-cancel",
  ]) {
    getEl(btnId, "button");
  }

  for (const dlgId of ["settings-dialog", "auth-dialog", "blacklist-dialog", "result-dialog", "action-dialog"]) {
    getEl(dlgId, "dialog");
  }
  for (const formId of ["settings-form", "auth-form", "blacklist-form", "action-form"]) {
    const f = getEl(formId, "form");
    const submitBtn = createFakeElement("button");
    f.querySelector = () => submitBtn;
  }

  // Stage ticket sub-elements
  const stageTicket = getEl("stage-ticket", "article");
  stageTicket._sub = {
    ".stage-ticket-rank": createFakeElement("div"),
    ".stage-ticket-name": createFakeElement("h3"),
    ".stage-ticket-source": createFakeElement("p"),
    ".stage-ticket-comment": createFakeElement("blockquote"),
    ".stage-ticket-initials": createFakeElement("span"),
    ".stage-ticket-image": createFakeElement("img"),
    ".stage-ticket-actions": createFakeElement("div"),
    img: createFakeElement("img"),
  };

  // Step buttons & nav tabs
  const stepBarBtns = [1, 2, 3].map((n) => {
    const b = createFakeElement("button");
    b.dataset.step = String(n);
    b.disabled = n > 1;
    b.closest = (sel) => (sel === ".steps" ? true : null);
    return b;
  });
  const sectionStep2Btn = createFakeElement("button");
  sectionStep2Btn.dataset.step = "2";
  const sectionStep3Btn = createFakeElement("button");
  sectionStep3Btn.dataset.step = "3";

  const tabStudioBtn = createFakeElement("button");
  tabStudioBtn.dataset.tab = "studio";
  const tabBlacklistBtn = createFakeElement("button");
  tabBlacklistBtn.dataset.tab = "blacklist";
  tabBlacklistBtn.hidden = true;
  const tabHistoryBtn = createFakeElement("button");
  tabHistoryBtn.dataset.tab = "history";
  tabHistoryBtn.hidden = true;

  getEl("step-1").hidden = false;
  getEl("step-1").querySelector = () => getEl("step-1-options");
  getEl("step-2").hidden = true;
  getEl("step-3").hidden = true;
  getEl("tab-studio").hidden = false;
  getEl("tab-blacklist").hidden = true;
  getEl("tab-history").hidden = true;

  const mainEl = createFakeElement("main");
  const topbarEl = createFakeElement("header");
  const stageControlsEl = createFakeElement("div");

  // Fullscreen & document events
  const docListeners = new Map();
  let fullscreenEl = null;
  getEl("stage").requestFullscreen = async () => {
    fullscreenEl = getEl("stage");
    await document.dispatch("fullscreenchange");
  };

  const document = {
    body: { style: {} },
    get fullscreenElement() {
      return fullscreenEl;
    },
    async exitFullscreen() {
      fullscreenEl = null;
      await document.dispatch("fullscreenchange");
    },
    getElementById: (id) => getEl(id),
    createElement: (tag) => createFakeElement(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    async dispatch(type, evt = {}) {
      for (const fn of (docListeners.get(type) || []).slice()) {
        await fn(evt);
      }
    },
    querySelector(sel) {
      if (sel === "main") return mainEl;
      if (sel === ".topbar") return topbarEl;
      if (sel === ".stage-controls") return stageControlsEl;
      if (sel === '[data-tab="blacklist"]') return tabBlacklistBtn;
      if (sel === '[data-tab="history"]') return tabHistoryBtn;
      if (sel === "dialog[open]") {
        for (const id of ["result-dialog", "settings-dialog", "auth-dialog", "blacklist-dialog", "action-dialog"]) {
          if (getEl(id).open) return getEl(id);
        }
        return null;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === ".steps [data-step]") return stepBarBtns;
      if (sel === "[data-step]") return [...stepBarBtns, sectionStep2Btn, sectionStep3Btn];
      if (sel === '[data-step="2"]') return [stepBarBtns[1], sectionStep2Btn];
      if (sel === '[data-step="3"]') return [stepBarBtns[2], sectionStep3Btn];
      if (sel === "[data-tab]") return [tabStudioBtn, tabBlacklistBtn, tabHistoryBtn];
      if (sel === "[data-close]" || sel === "[data-image]" || sel === ".topbar details[open]") return [];
      return [];
    },
  };

  // Mock Supabase backend in-memory
  const dbState = {
    session: options.initialSession ?? null,
    draws: new Map(),
    winners: new Map(),
    blacklist: (options.initialBlacklist || []).slice(),
    calls: [],
    failNextSave: false,
  };

  const mockSupabaseService = {
    async signInWithPassword(email, password) {
      dbState.calls.push(["signInWithPassword", email]);
      if (password !== "secret") throw new Error("Sai mật khẩu");
      dbState.session = { user: { id: "staff-1", email } };
      return { session: dbState.session };
    },
    async signOut() {
      dbState.calls.push(["signOut"]);
      dbState.session = null;
    },
    async getSession() {
      return { session: dbState.session };
    },
    async fetchBlacklist() {
      dbState.calls.push(["fetchBlacklist"]);
      if (!dbState.session) throw new Error("Vui lòng đăng nhập");
      return dbState.blacklist.slice();
    },
    async addToBlacklist(entries) {
      dbState.calls.push(["addToBlacklist", entries]);
      for (const e of entries) {
        dbState.blacklist.push({
          id: crypto.randomUUID(),
          is_active: true,
          created_at: new Date().toISOString(),
          ...e,
        });
      }
    },
    async unbanBlacklistEntry(id) {
      dbState.calls.push(["unbanBlacklistEntry", id]);
      const row = dbState.blacklist.find((b) => b.id === id);
      if (row) {
        row.is_active = false;
        row.unbanned_at = new Date().toISOString();
      }
    },
    async updateBlacklistExpiry(id, expiresAt) {
      dbState.calls.push(["updateBlacklistExpiry", id, expiresAt]);
      const row = dbState.blacklist.find((b) => b.id === id);
      if (row) row.expires_at = expiresAt;
    },
    async saveDrawOutcome(draw, winners, eligible = []) {
      dbState.calls.push(["saveDrawOutcome", draw.draw_code, winners.length, eligible.length]);
      if (dbState.failNextSave) {
        dbState.failNextSave = false;
        throw new Error("Mất kết nối Supabase");
      }
      dbState.draws.set(draw.id, { ...draw, eligible_pool: eligible });
      // Mirror save_giveaway_draw SQL behavior: preserve 'disqualified' on real draws, reset others to 'pending'
      dbState.winners.set(
        draw.id,
        winners.map((w) => ({
          ...w,
          status: draw.is_dry_run ? (w.status || "pending") : w.status === "disqualified" ? "disqualified" : "pending",
          status_note: draw.is_dry_run || w.status === "disqualified" ? (w.status_note || "") : "",
        }))
      );
      return draw.id;
    },
    async fetchDrawDetail(drawId) {
      return {
        draw: { ...dbState.draws.get(drawId) },
        winners: (dbState.winners.get(drawId) || []).map((w) => ({ ...w })),
      };
    },
    async updateWinnerStatus(winnerId, status, note, expiresAt) {
      dbState.calls.push(["updateWinnerStatus", winnerId, status, expiresAt]);
      for (const [drawId, list] of dbState.winners.entries()) {
        const w = list.find((item) => item.id === winnerId);
        if (w) {
          w.status = status;
          w.status_note = note;
          const draw = dbState.draws.get(drawId);
          if (draw && !draw.is_dry_run && status === "confirmed") {
            dbState.blacklist.push({
              id: crypto.randomUUID(),
              platform: w.platform,
              user_key: w.user_key,
              username: w.username,
              display_name: w.display_name,
              profile_url: w.profile_url,
              campaign_name: draw.campaign_name,
              source_draw_id: draw.id,
              reason: `Đã trúng thưởng ${draw.draw_code}`,
              is_active: true,
              expires_at: expiresAt,
              created_at: new Date().toISOString(),
            });
          }
        }
      }
    },
    async rerollWinner(drawId, winnerId, note) {
      dbState.calls.push(["rerollWinner", drawId, winnerId]);
      const draw = dbState.draws.get(drawId);
      const list = dbState.winners.get(drawId);
      const old = list.find((w) => w.id === winnerId);
      old.status = "disqualified";
      old.status_note = note;
      const replacement = Engine.pickReplacement(draw.eligible_pool || [], list);
      if (!replacement) return null;
      const row = {
        id: crypto.randomUUID(),
        ...replacement,
        role: "winner",
        rank_order: old.rank_order,
        status: "pending",
        status_note: "Được chọn khi quay lại suất này",
      };
      list.push(row);
      return row.id;
    },
    async fetchDrawHistory() {
      return [...dbState.draws.values()];
    },
  };

  // Mock Screen Recording (MediaRecorder + getDisplayMedia)
  const recorderState = {
    getDisplayMediaCalls: 0,
    rejectDisplayMedia: false,
    stopped: false,
    trackStopped: false,
    downloads: [],
  };

  class FakeMediaRecorder {
    constructor(stream, opts = {}) {
      this.stream = stream;
      this.mimeType = opts.mimeType || "video/mp4";
      this.state = "inactive";
      this.ondataavailable = null;
      this.onstop = null;
    }
    static isTypeSupported(type) {
      return type === "video/mp4" || type === "video/webm";
    }
    start() {
      this.state = "recording";
      if (this.ondataavailable) {
        this.ondataavailable({ data: new Blob(["fake-video-bytes-".repeat(1000)], { type: this.mimeType }) });
      }
    }
    stop() {
      if (this.state === "inactive") return;
      this.state = "inactive";
      recorderState.stopped = true;
      if (this.onstop) this.onstop();
    }
  }

  const fakeConfig = {
    ...Config,
    readStorage: (k) => localStorage.getItem(k) || "",
    writeStorage: (k, v) => (v ? localStorage.setItem(k, v) : localStorage.removeItem(k)),
    getSupabaseConfig: () => ({
      url: localStorage.getItem(Config.STORAGE_KEYS.SUPABASE_URL) || options.supabaseUrl || "",
      anonKey: localStorage.getItem(Config.STORAGE_KEYS.SUPABASE_ANON_KEY) || options.supabaseKey || "",
      isConfigured: Boolean(
        (localStorage.getItem(Config.STORAGE_KEYS.SUPABASE_URL) || options.supabaseUrl) &&
        (localStorage.getItem(Config.STORAGE_KEYS.SUPABASE_ANON_KEY) || options.supabaseKey)
      ),
    }),
    saveSupabaseConfig: (url, key) => {
      localStorage.setItem(Config.STORAGE_KEYS.SUPABASE_URL, String(url || "").trim());
      localStorage.setItem(Config.STORAGE_KEYS.SUPABASE_ANON_KEY, String(key || "").trim());
    },
    getTrackerApifyKeys: () => [],
  };
  if (options.initialDraft) {
    storage.set("giveaway_studio_pending_result", JSON.stringify(options.initialDraft));
  }

  const fakeExport = {
    ...Export,
    download(blob, filename) {
      recorderState.downloads.push({ size: blob.size, type: blob.type, filename });
    },
  };

  const clipboardWrites = [];
  const win = {
    GiveawayEngine: Engine,
    GiveawayConfig: fakeConfig,
    GiveawayComments: Comments,
    GiveawayExport: fakeExport,
    GiveawayUI: UI,
    GiveawaySupabase: {
      createFromConfig: () => {
        if (!fakeConfig.getSupabaseConfig().isConfigured) throw new Error("Chưa cấu hình Supabase");
        return mockSupabaseService;
      },
    },
    GiveawayCertificate: { download: async () => {} },
    matchMedia: () => ({ matches: true }),
    addEventListener() {},
    devicePixelRatio: 1,
  };

  const sandbox = {
    window: win,
    document,
    localStorage,
    location: { href: "https://example.github.io/tiktok-apify-automation/giveaway.html" },
    URL,
    Blob,
    Set,
    Map,
    Date,
    Math,
    JSON,
    Number,
    String,
    Array,
    Boolean,
    Error,
    Promise,
    Uint32Array,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    crypto: crypto.webcrypto,
    performance: { now: () => Date.now() },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    MediaRecorder: FakeMediaRecorder,
    navigator: {
      clipboard: { writeText: async (text) => clipboardWrites.push(text) },
      mediaDevices: {
        async getDisplayMedia() {
          recorderState.getDisplayMediaCalls++;
          // Simulate Chrome exiting OS native fullscreen when picker opens
          if (fullscreenEl) {
            fullscreenEl = null;
            await document.dispatch("fullscreenchange");
          }
          if (recorderState.rejectDisplayMedia) {
            const err = new Error("User cancelled");
            err.name = "NotAllowedError";
            throw err;
          }
          const track = {
            onended: null,
            stop() {
              recorderState.trackStopped = true;
            },
          };
          return {
            getTracks: () => [track],
            getVideoTracks: () => [track],
          };
        },
      },
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(appSource, sandbox);

  return {
    $,
    getEl,
    document,
    storage,
    dbState,
    recorderState,
    clipboardWrites,
    stepBarBtns,
    tabs: { studio: tabStudioBtn, blacklist: tabBlacklistBtn, history: tabHistoryBtn },
    flush: () => new Promise((r) => setTimeout(r, 20)),
  };

  function $(id) {
    return getEl(id);
  }
}

test("Step bar starts locked on Step 1, unlocks on demo data, and re-locks Step 3 when filter yields 0 entries", async () => {
  const h = createStudioHarness();
  assert.equal(h.stepBarBtns[1].disabled, true, "Step 2 should start disabled");
  assert.equal(h.stepBarBtns[2].disabled, true, "Step 3 should start disabled");

  // Attempting to jump directly to Step 3 stays on Step 1
  await h.stepBarBtns[2].click();
  assert.equal(h.$("step-1").hidden, false);
  assert.equal(h.$("step-3").hidden, true);

  // Load 24 rich demo comments -> automatically moves to Step 2 and unlocks Step 2 & 3
  await h.$("demo-comments").click();
  assert.equal(h.$("step-2").hidden, false);
  assert.equal(h.stepBarBtns[1].disabled, false);
  assert.equal(h.stepBarBtns[2].disabled, false);

  // Impossible keyword -> 0 eligible -> Step 3 automatically locks again
  h.$("keywords").value = "#khongtontai_xyz999";
  await h.$("rules-form").dispatch("input");
  assert.equal(h.stepBarBtns[2].disabled, true);
  assert.equal(h.stepBarBtns[1].disabled, false);

  // Restore valid keyword -> Step 3 unlocks
  h.$("keywords").value = "#huiyi";
  await h.$("rules-form").dispatch("input");
  assert.equal(h.stepBarBtns[2].disabled, false);
});

test("Auth-gated navigation hides Blacklist & History until signed in and hides them again on logout", async () => {
  const h = createStudioHarness({ supabaseUrl: "https://demo.supabase.co", supabaseKey: "anon-key" });
  await h.flush();

  assert.equal(h.tabs.blacklist.hidden, true);
  assert.equal(h.tabs.history.hidden, true);

  // Clicking hidden tab still forces studio view
  await h.tabs.blacklist.click();
  assert.equal(h.$("tab-studio").hidden, false);
  assert.equal(h.$("tab-blacklist").hidden, true);

  // Sign in -> tabs become visible
  h.$("email").value = "staff@huiyi.vn";
  h.$("password").value = "secret";
  await h.$("auth-form").dispatch("submit");
  assert.equal(h.tabs.blacklist.hidden, false);
  assert.equal(h.tabs.history.hidden, false);

  // Switch to blacklist tab, then sign out -> auto-returns to studio & hides tabs
  await h.tabs.blacklist.click();
  assert.equal(h.$("tab-blacklist").hidden, false);
  await h.$("logout").click();
  assert.equal(h.tabs.blacklist.hidden, true);
  assert.equal(h.tabs.history.hidden, true);
  assert.equal(h.$("tab-studio").hidden, false);
});

test("One-by-one draw for 3 positions + on-stage spotlight reroll + side-rail reroll never repeats disqualified users", async () => {
  const h = createStudioHarness();
  await h.$("demo-comments").click();
  h.$("winner-count").value = "3";
  h.$("record-toggle").click(); // Turn off recording for this unit test
  await h.stepBarBtns[2].click();

  // Draw Position #1
  assert.equal(h.$("start-draw").textContent, "Quay vị trí #1");
  await h.$("start-draw").click();
  assert.match(h.$("stage-status").textContent, /Đã quay 1 \/ 3 vị trí/);
  assert.equal(h.$("start-draw").textContent, "Quay vị trí #2");
  const pos1FirstName = h.$("stage-ticket")._sub[".stage-ticket-name"].textContent;

  // Draw Position #2
  await h.$("start-draw").click();
  assert.match(h.$("stage-status").textContent, /Đã quay 2 \/ 3 vị trí/);
  assert.equal(h.$("start-draw").textContent, "Quay vị trí #3");

  // Draw Position #3
  await h.$("start-draw").click();
  assert.match(h.$("stage-status").textContent, /Đã đủ 3 \/ 3 vị trí/);
  const pos3BeforeReroll = h.$("stage-ticket")._sub[".stage-ticket-name"].textContent;

  // Reroll Position #3 from spotlight button
  assert.equal(h.$("reroll-spotlight").textContent, "↻ Quay lại vị trí #3");
  await h.$("reroll-spotlight").click();
  const pos3AfterReroll = h.$("stage-ticket")._sub[".stage-ticket-name"].textContent;
  assert.notEqual(pos3AfterReroll, pos3BeforeReroll, "Rerolled winner must be different");

  // Verify saved draft has 1 disqualified + 3 distinct active winners (ranks 1, 2, 3)
  const draft = JSON.parse(h.storage.get("giveaway_studio_pending_result"));
  const active = draft.winners.filter((w) => w.status !== "disqualified");
  const disq = draft.winners.filter((w) => w.status === "disqualified");
  assert.equal(active.length, 3);
  assert.equal(disq.length, 1);
  assert.deepEqual(
    active.map((w) => w.rank_order).sort((a, b) => a - b),
    [1, 2, 3]
  );
  // Every active + disqualified user in this draw must be unique
  const allIds = draft.winners.map((w) => `${w.platform}::${w.user_key}`);
  assert.equal(new Set(allIds).size, 4);
  assert.ok(pos1FirstName.length > 0);
});

test("Real draw auto-saves to Supabase + adds all winners to permanent blacklist + excludes them on next draw", async () => {
  const h = createStudioHarness({
    supabaseUrl: "https://demo.supabase.co",
    supabaseKey: "anon-key",
    initialSession: { user: { id: "staff-1", email: "staff@huiyi.vn" } },
  });
  await h.flush();

  await h.$("demo-comments").click();
  h.$("dry-run").checked = false;
  h.$("blacklist-mode").value = "all_active";
  h.$("winner-count").value = "2";
  await h.$("rules-form").dispatch("input");
  await h.$("record-toggle").click(); // disable recording
  await h.stepBarBtns[2].click();

  // Draw #1 and #2
  await h.$("start-draw").click();
  await h.$("start-draw").click();
  // Not saved to Supabase yet while still on stage
  assert.equal(h.dbState.draws.size, 0);

  // Click Hoàn tất & lưu kết quả -> opens result dialog, saves draw, confirms permanently into blacklist
  await h.$("go-to-results").click();
  assert.equal(h.$("result-dialog").open, true);
  assert.equal(h.$("result-heading").textContent, "Đã lưu kết quả!");
  assert.equal(h.$("result-share-box").hidden, false);
  assert.match(h.$("result-code").textContent, /^DRAW-\d{8}-[A-Z2-9]{4}$/);
  assert.equal(h.dbState.draws.size, 1);
  assert.equal(h.dbState.blacklist.length, 2);
  // All blacklist entries must be permanent (expires_at === null)
  for (const bl of h.dbState.blacklist) {
    assert.equal(bl.expires_at, null);
    assert.equal(bl.is_active, true);
  }

  // Copy code & certificate link work
  await h.$("copy-code").click();
  await h.$("copy-certificate").click();
  assert.equal(h.clipboardWrites.length, 2);
  assert.match(h.clipboardWrites[1], /^https:\/\/example\.github\.io\/tiktok-apify-automation\/certificate\.html\?code=DRAW-/);

  // Start Draw #2 on same pool -> the 2 blacklisted winners must be excluded automatically!
  const firstWinners = new Set(h.dbState.blacklist.map((b) => `${b.platform}::${b.user_key}`));
  await h.$("new-draw").click();
  await h.stepBarBtns[2].click();
  await h.$("start-draw").click();
  await h.$("start-draw").click();

  const draft2 = JSON.parse(h.storage.get("giveaway_studio_pending_result"));
  for (const w of draft2.winners) {
    assert.equal(firstWinners.has(`${w.platform}::${w.user_key}`), false, "Blacklisted winner must never win again");
  }
});

test("Screen recording stays full-viewport when Chrome exits OS fullscreen, stops on finish, and enables video download", async () => {
  const h = createStudioHarness();
  await h.$("demo-comments").click();
  h.$("winner-count").value = "1";
  await h.stepBarBtns[2].click();

  // Recording toggle is ON by default
  assert.equal(h.$("record-toggle").getAttribute("aria-pressed"), "true");

  // Enter Fullscreen -> sets .is-expanded
  await h.$("fullscreen").click();
  assert.equal(h.$("stage").classList.contains("is-expanded"), true);

  // Start draw -> triggers getDisplayMedia (which simulates Chrome exiting OS fullscreen)
  await h.$("start-draw").click();
  assert.equal(h.recorderState.getDisplayMediaCalls, 1);
  // Stage MUST remain expanded (.is-expanded) despite Chrome exiting OS fullscreen!
  assert.equal(h.$("stage").classList.contains("is-expanded"), true);
  assert.equal(h.$("record-toggle").dataset.recording, "true");

  // Click Hoàn tất & lưu kết quả -> stops recording, exits fullscreen, shows download button
  await h.$("go-to-results").click();
  assert.equal(h.recorderState.stopped, true);
  assert.equal(h.recorderState.trackStopped, true);
  assert.equal(h.$("stage").classList.contains("is-expanded"), false);
  assert.equal(h.$("download-video").hidden, false);
  assert.match(h.$("download-video").textContent, /Video bằng chứng/);

  // Download evidence video
  await h.$("download-video").click();
  assert.equal(h.recorderState.downloads.length, 1);
  assert.match(h.recorderState.downloads[0].filename, /^DRAW-\d{8}-[A-Z2-9]{4}-bang-chung\.mp4$/);
});

test("Cancelling screen share prompt does not break draw and keeps download button hidden", async () => {
  const h = createStudioHarness();
  h.recorderState.rejectDisplayMedia = true;
  await h.$("demo-comments").click();
  h.$("winner-count").value = "1";
  await h.stepBarBtns[2].click();

  await h.$("start-draw").click();
  await h.$("go-to-results").click();
  assert.equal(h.$("result-dialog").open, true);
  assert.equal(h.$("download-video").hidden, true);
});

test("localStorage quota overflow falls back to compact snapshot without losing draw results", async () => {
  // Set tight quota so full preview (24 comments) overflows, forcing compact fallback
  const h = createStudioHarness({ maxStorageBytes: 2200 });
  await h.$("demo-comments").click();
  h.$("winner-count").value = "1";
  await h.$("record-toggle").click();
  await h.stepBarBtns[2].click();

  await h.$("start-draw").click();
  const saved = JSON.parse(h.storage.get("giveaway_studio_pending_result"));
  assert.ok(saved.draw?.draw_code, "Draw metadata must survive quota fallback");
  assert.equal(saved.winners.length, 1);
  assert.equal(saved.preview, undefined, "Heavy preview should be stripped on quota fallback");
});

test("Supabase client blocks sb_secret_ and service_role JWT keys and result list escapes XSS", async () => {
  const Supa = require("../giveaway/supabase-client.js");

  // Reject sb_secret_
  assert.throws(() => Supa.assertPublicKey("sb_secret_123456"), /Không được dùng secret key/);

  // Reject service_role JWT
  const payload = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
  assert.throws(() => Supa.assertPublicKey(`eyJhbGciOiJIUzI1NiJ9.${payload}.sig`), /service_role/);

  // Allow anon / publishable keys
  const anonPayload = Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url");
  assert.doesNotThrow(() => Supa.assertPublicKey(`eyJhbGciOiJIUzI1NiJ9.${anonPayload}.sig`));
  assert.doesNotThrow(() => Supa.assertPublicKey("sb_publishable_demo_key"));

  // XSS escaping in result list & unsafe javascript: URL blocking
  const xssRow = Export.normalizeImportedComment({
    platform: "tiktok",
    uid: "xss_1",
    username: "evil<script>",
    display_name: '<img src=x onerror="alert(1)">',
    profile_url: "javascript:alert(1)",
    avatar_url: "javascript:alert(2)",
    comment_text: "<b>Hello</b> <script>evil()</script>",
  });
  const html = UI.winnerCard({ ...xssRow, role: "winner", rank_order: 1, status: "confirmed" });
  assert.ok(!html.includes("<script>"), "Raw <script> must be escaped");
  assert.ok(!html.includes("javascript:"), "javascript: URLs must be stripped");
});

test("Stress test: 1,500 mixed comments filter, blacklist match by tracking URL, and 10-winner draw without duplicates", () => {
  const comments = [];
  for (let i = 0; i < 1500; i++) {
    const plat = i % 2 === 0 ? "tiktok" : "facebook";
    const userIdx = i % 600; // 600 unique users with multiple duplicate comments
    comments.push({
      id: `stress_${i}`,
      platform: plat,
      post_url: plat === "tiktok" ? "https://www.tiktok.com/@brand/video/999" : "https://www.facebook.com/brand/posts/999",
      user_key: Engine.buildUserKey(plat, {
        uid: plat === "tiktok" ? `uid_${userIdx}` : "",
        profileUrl: plat === "facebook" ? `https://m.facebook.com/user.${userIdx}?fbclid=track_${i}` : "",
        username: `user_${userIdx}`,
      }),
      username: `user_${userIdx}`,
      display_name: `Người chơi ${userIdx}`,
      profile_url: plat === "facebook" ? `https://m.facebook.com/user.${userIdx}?fbclid=track_${i}` : `https://www.tiktok.com/@user_${userIdx}`,
      comment_text: i % 5 === 0 ? "Bình luận không có từ khóa" : `Chúc mừng quà cuối tuần #HUIYI @ban1`,
      commented_at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
      is_reply: i % 11 === 0,
    });
  }

  // Blacklist 50 users (mix of TikTok uid & Facebook clean URL)
  const blacklist = [];
  for (let u = 0; u < 50; u++) {
    const plat = u % 2 === 0 ? "tiktok" : "facebook";
    blacklist.push({
      platform: plat,
      user_key: plat === "tiktok" ? `uid:uid_${u}` : `slug:user.${u}`,
      profile_url: plat === "facebook" ? `https://www.facebook.com/user.${u}` : "",
      is_active: true,
      expires_at: null,
      created_at: "2026-11-20T00:00:00Z",
    });
  }

  const filtered = Engine.filterComments(comments, blacklist, {
    dedupe_by_user: true,
    dedupe_strategy: "first",
    include_replies: false,
    required_keywords: ["chuc mung", "#huiyi"],
    keyword_match_mode: "all",
    ignore_accents: true,
    blacklist_mode: "all_active",
  });

  // Zero blacklisted users in eligible pool
  const blKeys = new Set(blacklist.map((b) => `${b.platform}::${b.user_key}`));
  for (const entry of filtered.eligible) {
    assert.equal(blKeys.has(`${entry.platform}::${entry.user_key}`), false);
    assert.equal(entry.is_reply, false);
  }
  assert.equal(filtered.stats.blacklisted_excluded, 50);

  // Simulate drawing 10 positions one by one + 5 rerolls
  const picked = [];
  for (let r = 1; r <= 10; r++) {
    const next = Engine.pickReplacement(filtered.eligible, picked);
    assert.ok(next, `Position #${r} should be drawn`);
    picked.push({ ...next, rank_order: r, status: "pending" });
  }
  for (let k = 0; k < 5; k++) {
    picked[k].status = "disqualified";
    const rep = Engine.pickReplacement(filtered.eligible, picked);
    assert.ok(rep);
    picked.push({ ...rep, rank_order: picked[k].rank_order, status: "pending" });
  }
  const uniquePicked = new Set(picked.map((p) => `${p.platform}::${p.user_key}`));
  assert.equal(uniquePicked.size, 15, "All 15 drawn/rerolled users must be strictly distinct");
});

test("Real draw with on-stage reroll NEVER confirms or blacklists the disqualified user", async () => {
  const h = createStudioHarness({
    supabaseUrl: "https://demo.supabase.co",
    supabaseKey: "anon-key",
    initialSession: { user: { id: "staff-1", email: "staff@huiyi.vn" } },
  });
  await h.flush();

  await h.$("demo-comments").click();
  h.$("dry-run").checked = false;
  h.$("winner-count").value = "2";
  await h.$("rules-form").dispatch("input");
  await h.$("record-toggle").click();
  await h.stepBarBtns[2].click();

  // Draw Position #1 -> Reroll Position #1 -> Draw Position #2
  await h.$("start-draw").click();
  await h.$("reroll-spotlight").click();
  await h.$("start-draw").click();

  const beforeSave = JSON.parse(h.storage.get("giveaway_studio_pending_result"));
  const disqualifiedUser = beforeSave.winners.find((w) => w.status === "disqualified");
  assert.ok(disqualifiedUser, "Should have 1 disqualified winner from stage reroll");

  // Save & finish
  await h.$("go-to-results").click();
  assert.equal(h.dbState.blacklist.length, 2, "Only the 2 final active winners should be blacklisted");
  assert.equal(
    h.dbState.blacklist.some((b) => b.user_key === disqualifiedUser.user_key),
    false,
    "Disqualified user from reroll must NEVER be added to blacklist"
  );
});

test("Supabase save failure preserves draft and retry button completes save + permanent blacklist", async () => {
  const h = createStudioHarness({
    supabaseUrl: "https://demo.supabase.co",
    supabaseKey: "anon-key",
    initialSession: { user: { id: "staff-1", email: "staff@huiyi.vn" } },
  });
  await h.flush();

  await h.$("demo-comments").click();
  h.$("dry-run").checked = false;
  h.$("winner-count").value = "1";
  await h.$("rules-form").dispatch("input");
  await h.$("record-toggle").click();
  await h.stepBarBtns[2].click();

  await h.$("start-draw").click();
  h.dbState.failNextSave = true;

  // First finish attempt fails -> dialog opens in pending state with Save retry button
  await h.$("go-to-results").click();
  assert.equal(h.$("result-dialog").open, true);
  assert.equal(h.$("result-heading").textContent, "Chưa lưu lên Supabase");
  assert.equal(h.$("save-draw").hidden, false);
  assert.equal(h.dbState.blacklist.length, 0);

  // Retry via #save-draw -> succeeds & blacklists permanently
  await h.$("save-draw").click();
  assert.equal(h.$("result-heading").textContent, "Đã lưu kết quả!");
  assert.equal(h.$("save-draw").hidden, true);
  assert.equal(h.dbState.blacklist.length, 1);
  assert.equal(h.dbState.blacklist[0].expires_at, null);
});

test("Pool exhaustion on stage (requesting 5 positions with only 2 eligible users) stops cleanly at 2/5", async () => {
  const h = createStudioHarness();
  await h.$("demo-comments").click();
  // Filter to a keyword matching only 2 users ("quà xinh" or narrow keyword) — use manual exclusions to leave exactly 2
  const allDemoUsers = [
    "uid:tt_1003", "uid:tt_1004", "uid:tt_1005", "uid:tt_1006", "uid:tt_1007", "uid:tt_1008",
    "fbid:100020001", "fbid:100020002", "fbid:100020003", "fbid:100020004", "fbid:100020005",
    "fbid:100020006", "uid:tt_1009", "fbid:100020007", "uid:tt_1010", "fbid:100020008", "uid:tt_host",
  ];
  h.$("excluded").value = allDemoUsers.join("\n");
  h.$("winner-count").value = "5";
  await h.$("rules-form").dispatch("input");
  await h.$("record-toggle").click();
  await h.stepBarBtns[2].click();

  await h.$("start-draw").click();
  assert.match(h.$("stage-status").textContent, /Đã quay 1 \/ 5 vị trí/);
  await h.$("start-draw").click();
  assert.match(h.$("stage-status").textContent, /Hết người hợp lệ \(2 \/ 5 vị trí\)/);
  assert.equal(h.$("reroll-spotlight").hidden, true, "Reroll must hide when pool is exhausted");
  assert.equal(h.$("start-draw").disabled, true, "Cannot draw #3 when pool is empty");
});

test("Side-rail reroll replaces Position #1 while keeping Position #2 intact", async () => {
  const h = createStudioHarness();
  await h.$("demo-comments").click();
  h.$("winner-count").value = "2";
  await h.$("record-toggle").click();
  await h.stepBarBtns[2].click();

  await h.$("start-draw").click();
  await h.$("start-draw").click();
  const draftBefore = JSON.parse(h.storage.get("giveaway_studio_pending_result"));
  const pos1 = draftBefore.winners.find((w) => w.rank_order === 1);
  const pos2 = draftBefore.winners.find((w) => w.rank_order === 2);

  // Trigger side-rail reroll click on Position #1
  await h.$("stage-results").dispatch("click", {
    target: {
      closest: (sel) => (sel === "[data-stage-reroll]" ? { dataset: { stageReroll: pos1.id }, disabled: false } : null),
    },
  });

  const draftAfter = JSON.parse(h.storage.get("giveaway_studio_pending_result"));
  const newPos1 = draftAfter.winners.find((w) => w.rank_order === 1 && w.status !== "disqualified");
  const samePos2 = draftAfter.winners.find((w) => w.rank_order === 2 && w.status !== "disqualified");
  assert.ok(newPos1);
  assert.notEqual(newPos1.user_key, pos1.user_key, "Position #1 must be replaced");
  assert.equal(samePos2.user_key, pos2.user_key, "Position #2 must remain untouched");
});

test("Regression Bug #1: Unauthenticated real draw does NOT start or leak screen recording", async () => {
  const h = createStudioHarness({ supabaseUrl: "https://demo.supabase.co", supabaseKey: "anon-key" });
  await h.$("demo-comments").click();
  h.$("dry-run").checked = false;
  await h.$("rules-form").dispatch("input");
  await h.stepBarBtns[2].click();

  // Record toggle is ON by default, user is NOT signed in
  await h.$("start-draw").click();
  assert.equal(h.recorderState.getDisplayMediaCalls, 0, "Should not prompt screen share before auth check");
  assert.match(h.$("notice").textContent, /Đăng nhập trước khi quay thật/);
});

test("Regression Bug #2 & #3: Dry-run new-draw skips unsaved warning and closing dialog clears trapped notice", async () => {
  const h = createStudioHarness();
  await h.$("demo-comments").click();
  h.$("winner-count").value = "1";
  await h.stepBarBtns[2].click();

  await h.$("start-draw").click();
  await h.$("go-to-results").click();
  await h.$("download-video").click();
  assert.equal(h.$("result-dialog").contains(h.$("notice")), true);

  // Closing result dialog must move #notice back out and clear it
  h.$("result-dialog").close();
  assert.equal(h.$("result-dialog").contains(h.$("notice")), false);
  assert.equal(h.$("notice").hidden, true);

  // Re-open and click Đợt quay mới -> must NOT open action-dialog prompt on dry-run
  await h.$("go-to-results").click();
  await h.$("new-draw").click();
  assert.equal(h.$("action-dialog").open, false, "Dry-run must not ask 'Kết quả chưa lưu Supabase'");
  assert.equal(h.$("result-dialog").open, false);
  assert.equal(h.$("step-1").hidden, false);
});

test("Regression Bug #4: Restored draft on F5 opens Step 3 while keeping Step 2 locked until comments are reloaded", () => {
  const h = createStudioHarness({
    initialDraft: {
      draw: { id: "d1", draw_code: "DRAW-20261205-ABCD", title: "Restored", is_dry_run: true, is_public: false, rules_snapshot: { winner_count: 1 }, created_at: new Date().toISOString() },
      winners: [{ id: "w1", role: "winner", rank_order: 1, platform: "tiktok", user_key: "uid:1", username: "a", display_name: "A", comment_text: "Hi", status: "pending" }],
      saved: false,
    },
  });
  assert.equal(h.$("step-3").hidden, false, "Restored draft should land on Step 3");
  assert.equal(h.stepBarBtns[1].disabled, true, "Step 2 must stay locked when comments are empty after F5");
  assert.equal(h.stepBarBtns[2].disabled, false, "Step 3 stays accessible for restored draw");
});

test("UI Filter Coverage: Keywords (single, any vs all, accent-sensitive), Date Range (valid & invalid), Hosts, Manual Exclude, Dedupe", async () => {
  const h = createStudioHarness();
  await h.$("demo-comments").click();

  // 1. Keyword match fieldset hidden for <2 keywords, shown for >=2 keywords
  h.$("keywords").value = "#huiyi";
  await h.$("rules-form").dispatch("input");
  assert.equal(h.$("keyword-match").hidden, true);
  // Demo has 16 valid + 1 host = 17 unique with #huiyi (2 replies, 3 dupes, 2 without #huiyi excluded)
  assert.match(h.$("preview-stats").innerHTML, /17 người/);

  // 1b. Toggle include-replies ON includes the 2 reply comments (17 -> 19), OFF restores 17
  h.$("include-replies").checked = true;
  await h.$("rules-form").dispatch("input");
  assert.match(h.$("preview-stats").innerHTML, /19 người/);
  h.$("include-replies").checked = false;
  await h.$("rules-form").dispatch("input");
  assert.match(h.$("preview-stats").innerHTML, /17 người/);

  // 2. Host exclusion (@huiyi_official) drops count from 17 -> 16
  h.$("hosts").value = "@huiyi_official";
  await h.$("rules-form").dispatch("input");
  assert.match(h.$("preview-stats").innerHTML, /16 người/);

  // 3. Multi-keyword ALL mode (#huiyi, #quacuoituan) -> 5 matching users
  h.$("keywords").value = "#huiyi, #quacuoituan";
  h.$("keyword-match-all").checked = true;
  await h.$("rules-form").dispatch("input");
  assert.equal(h.$("keyword-match").hidden, false);
  assert.match(h.$("preview-stats").innerHTML, /5 người/);

  // 4. Multi-keyword ANY mode (#quacuoituan, chúc mừng) + Vietnamese accents toggle
  h.$("keywords").value = "chuc mung, #quacuoituan";
  h.$("keyword-match-all").checked = false;
  h.$("ignore-accents").checked = true;
  await h.$("rules-form").dispatch("input");
  const accentIgnoredHtml = h.$("preview-stats").innerHTML;
  h.$("ignore-accents").checked = false;
  await h.$("rules-form").dispatch("input");
  const accentStrictHtml = h.$("preview-stats").innerHTML;
  assert.notEqual(accentIgnoredHtml, accentStrictHtml, "Accent toggle must change Vietnamese keyword matching");

  // 5. Reset keywords & test Date Range (last 6.5 hours -> keeps only recent demo comments)
  h.$("keywords").value = "#huiyi";
  h.$("ignore-accents").checked = true;
  const now = Date.now();
  h.$("date-from").value = new Date(now - 6.5 * 3600000).toISOString();
  h.$("date-to").value = new Date(now).toISOString();
  await h.$("rules-form").dispatch("input");
  assert.match(h.$("preview-stats").innerHTML, /6 người/);

  // 6. Invalid Date Range (from > to) blocks draw with clear Vietnamese error
  h.$("date-from").value = new Date(now).toISOString();
  h.$("date-to").value = new Date(now - 3600000).toISOString();
  await h.$("rules-form").dispatch("input");
  // Restore valid range to enter Step 3, then test invalid range validation on start-draw
  h.$("date-from").value = "";
  h.$("date-to").value = "";
  await h.$("rules-form").dispatch("input");
  await h.stepBarBtns[2].click();
  h.$("date-from").value = "2026-12-10T10:00";
  h.$("date-to").value = "2026-12-01T10:00";
  await h.$("start-draw").click();
  assert.match(h.$("notice").textContent, /Thời gian bắt đầu phải trước thời gian kết thúc/);

  // 7. Manual exclude via clicking "Loại" in preview table
  h.$("date-from").value = "";
  h.$("date-to").value = "";
  await h.$("rules-form").dispatch("input");
  await h.$("eligible-table").dispatch("click", {
    target: { closest: (sel) => (sel === "[data-exclude]" ? { dataset: { exclude: "uid:tt_1001" } } : null) },
  });
  assert.match(h.$("excluded").value, /uid:tt_1001/);
  assert.match(h.$("preview-stats").innerHTML, /15 người/);
});

test("UI Blacklist Coverage: all 4 modes (all_active, within_days, same_campaign, off) + manual add, extend & unban", async () => {
  const now = Date.now();
  const h = createStudioHarness({
    supabaseUrl: "https://demo.supabase.co",
    supabaseKey: "anon-key",
    initialSession: { user: { id: "staff-1", email: "staff@huiyi.vn" } },
    initialBlacklist: [
      {
        id: "bl-recent",
        platform: "tiktok",
        user_key: "uid:tt_1001",
        username: "ngocanh.tea",
        display_name: "Ngọc Anh",
        campaign_name: "Tet 2026",
        reason: "Trúng đợt 1",
        is_active: true,
        expires_at: new Date(now + 10 * 86400000).toISOString(),
        created_at: new Date(now - 5 * 86400000).toISOString(),
      },
      {
        id: "bl-old",
        platform: "facebook",
        user_key: "fbid:100020001",
        username: "khanhlinh.nguyen",
        display_name: "Khánh Linh Nguyễn",
        campaign_name: "Summer 2026",
        reason: "Trúng mùa hè",
        is_active: true,
        expires_at: null,
        created_at: new Date(now - 60 * 86400000).toISOString(),
      },
    ],
  });
  await h.flush();

  await h.$("demo-comments").click();
  // demo-comments sets blacklist-mode = "off" -> hides days, campaign, and sync button
  assert.equal(h.$("blacklist-days-wrap").hidden, true);
  assert.equal(h.$("campaign-wrap").hidden, true);
  assert.equal(h.$("sync-blacklist").hidden, true);
  assert.match(h.$("blacklist-mode-help").textContent, /Không lọc Blacklist/);

  h.$("blacklist-mode").value = "all_active";
  await h.$("rules-form").dispatch("input");
  assert.equal(h.$("blacklist-days-wrap").hidden, true);
  assert.equal(h.$("campaign-wrap").hidden, true);
  assert.equal(h.$("sync-blacklist").hidden, false);
  assert.match(h.$("blacklist-mode-help").textContent, /Loại tất cả/);
  assert.match(h.$("preview-stats").innerHTML, /<strong>2<\/strong><span>Người bị chặn<\/span>/);

  // within_days = 30 -> reveals days input only, blocks only bl-recent (5 days old), allows bl-old (60 days old)
  h.$("blacklist-mode").value = "within_days";
  h.$("blacklist-days").value = "30";
  await h.$("rules-form").dispatch("input");
  assert.equal(h.$("blacklist-days-wrap").hidden, false);
  assert.equal(h.$("campaign-wrap").hidden, true);
  assert.equal(h.$("sync-blacklist").hidden, false);
  assert.match(h.$("blacklist-mode-help").textContent, /số ngày gần nhất/);
  assert.match(h.$("preview-stats").innerHTML, /<strong>1<\/strong><span>Người bị chặn<\/span>/);

  // same_campaign = "Tet 2026" -> reveals campaign input only, blocks only bl-recent
  h.$("blacklist-mode").value = "same_campaign";
  h.$("campaign").value = "Tet 2026";
  await h.$("rules-form").dispatch("input");
  assert.equal(h.$("blacklist-days-wrap").hidden, true);
  assert.equal(h.$("campaign-wrap").hidden, false);
  assert.equal(h.$("sync-blacklist").hidden, false);
  assert.match(h.$("blacklist-mode-help").textContent, /cùng tên chiến dịch/);
  assert.match(h.$("preview-stats").innerHTML, /<strong>1<\/strong><span>Người bị chặn<\/span>/);

  // same_campaign with empty campaign blocks start-draw
  await h.stepBarBtns[2].click();
  h.$("campaign").value = "";
  await h.$("start-draw").click();
  assert.match(h.$("notice").textContent, /Hãy nhập tên chiến dịch/);

  // Manual add to Blacklist via form
  h.$("manual-platform").value = "tiktok";
  h.$("manual-username").value = "@minhkhang99";
  h.$("manual-key").value = "uid:tt_1002";
  h.$("manual-name").value = "Minh Khang";
  h.$("manual-campaign").value = "Tet 2026";
  await h.$("blacklist-form").dispatch("submit");
  assert.equal(String(h.$("blacklist-count").textContent), "3");

  // Extend 30 days on bl-recent & unban bl-old via blacklist table actions
  await h.$("blacklist-table").dispatch("click", {
    target: { closest: (sel) => (sel === "[data-unban], [data-extend]" ? { dataset: { extend: "bl-recent" }, disabled: false } : null) },
  });
  assert.ok(h.dbState.calls.some((c) => c[0] === "updateBlacklistExpiry" && c[1] === "bl-recent"));

  await h.$("blacklist-table").dispatch("click", {
    target: { closest: (sel) => (sel === "[data-unban], [data-extend]" ? { dataset: { unban: "bl-old" }, disabled: false } : null) },
  });
  assert.equal(String(h.$("blacklist-count").textContent), "2");
});
