const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
function setup(amounts) {
  const keys = amounts.map((used, index) => ({
    token: `synthetic_${index}`,
    provider: "apify",
    status: "ready",
    label: `Key ${index + 1}`,
  }));
  const elements = new Map();
  const context = {
    keyPool: keys,
    keyVerificationPromise: null,
    keyVerificationPool: null,
    pendingKeyImports: 0,
    isPreparingAudit: false,
    isRunning: false,
    manualTokenValidation: null,
    $: (id) => {
      if (!elements.has(id))
        elements.set(id, {
          value: "synthetic_3",
          classList: { add() {}, remove() {} },
        });
      return elements.get(id);
    },
    window: {
      TikTokApify: {
        verifyApifyToken: async () => ({ username: "synthetic" }),
        fetchApifyLimits: async (token) => {
          const used = amounts[Number(token.split("_")[1])];
          return {
            usedUsd: used,
            maxUsd: 5,
            remainingUsd: used === null ? null : Math.max(0, 5 - used),
            resetDateDmy: "",
            maxMemoryGb: 16,
          };
        },
      },
    },
    renderKeyPool() {},
  };
  vm.createContext(context);
  vm.runInContext(
    source.slice(
      source.indexOf("  function formatUsd("),
      source.indexOf("  function saveTokenIfAllowed("),
    ) +
      source.slice(
        source.indexOf("  async function verifyAllKeysInPool("),
        source.indexOf("  async function handleImportKeysFile("),
      ),
    context,
  );
  return { context, elements };
}
test("Over-quota accounts do not subtract from another account's usable balance", async () => {
  const { context, elements } = setup([5.04, 5, 7, 0]);
  await context.verifyAllKeysInPool();
  assert.match(elements.get("usageBadge").textContent, /5\.00/);
  assert.match(elements.get("usageBadge").textContent, /Còn khả dụng/);
  assert.match(elements.get("usageBadge").className, /badge-ok/);
  assert.match(
    elements.get("tokenVerifyMsg").textContent,
    /Còn khả dụng: \$5\.00/,
  );
  assert.match(
    elements.get("tokenVerifyMsg").textContent,
    /Đã dùng tất cả: \$17\.04 \/ \$20\.00/,
  );
});
test("Balances of two funded accounts are added independently", async () => {
  const { context, elements } = setup([1, 0.5]);
  await context.verifyAllKeysInPool();
  assert.match(
    elements.get("tokenVerifyMsg").textContent,
    /Còn khả dụng: \$8\.50/,
  );
});
test("Refreshing one key keeps the pool balance visible", async () => {
  const { context, elements } = setup([5.04, 5, 7, 0]);
  await context.verifyAllKeysInPool();
  const info = await context.refreshApifyUsage("synthetic_3");
  assert.equal(info.usedUsd, 0);
  assert.match(elements.get("usageBadge").textContent, /Còn khả dụng \$5\.00/);
  assert.match(elements.get("usageBadge").title, /17\.04/);
  assert.match(elements.get("usageBadge").title, /20\.00/);
});
test("All exhausted keys show no usable budget", async () => {
  const { context, elements } = setup([5.04, 7]);
  await context.verifyAllKeysInPool();
  assert.match(
    elements.get("tokenVerifyMsg").textContent,
    /Còn khả dụng: \$0\.00/,
  );
  assert.match(elements.get("usageBadge").className, /badge-err/);
});
test("Missing balance is shown as unknown rather than usable money", async () => {
  const { context, elements } = setup([null]);
  await context.verifyAllKeysInPool();
  assert.match(
    elements.get("tokenVerifyMsg").textContent,
    /1 key chưa xác định số dư/,
  );
  assert.match(elements.get("usageBadge").className, /badge-warn/);
  assert.match(
    elements.get("usageBadge").textContent,
    /Đã xác nhận còn \$0\.00/,
  );
});
test("Manual-token display remains scoped to that token when no pool is imported", async () => {
  const { context, elements } = setup([]);
  context.window.TikTokApify.fetchApifyLimits = async () => ({
    usedUsd: 1,
    maxUsd: 5,
    remainingUsd: 4,
    maxMemoryGb: 16,
  });
  await context.refreshApifyUsage("manual");
  assert.equal(elements.get("usageBadge").textContent, "💰 $1.00 / $5.00");
});
