const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const entry = (token, provider = 'apify') => ({ token, provider, label: token });
function setup() {
  const elements = new Map();
  const storage = new Map([
    ['token', 'old_key'], ['pool', JSON.stringify([entry('old_key')])],
  ]);
  let id = 0;
  const context = {
    keyPool: [{ ...entry('old_key'), status: 'exhausted', usedUsd: 7, maxUsd: 5, remainingUsd: 0 }],
    keyImportVersion: 0,
    STORAGE_TOKEN_KEY: 'token', STORAGE_KEY_POOL: 'pool',
    makeKeyId: () => `id_${++id}`,
    $: name => {
      if (!elements.has(name)) elements.set(name, { value: name === 'tokenInput' ? 'old_key' : '', checked: true, textContent: 'old data', title: 'old balance', classList: { add() {}, remove() {} } });
      return elements.get(name);
    },
    localStorage: { setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    renderKeyPool() {}, updateTokenBadge() {},
    window: {
      TikTokExcel: { parseKeysFromFile: async file => file.read ? file.read : file.keys },
      TikTokApify: {
        verifyApifyToken: async () => ({ username: 'synthetic' }),
        fetchApifyLimits: async () => ({ usedUsd: 0, maxUsd: 5, remainingUsd: 5, maxMemoryGb: 16 }),
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(
    source.slice(source.indexOf('  function saveKeyPoolIfAllowed('), source.indexOf('  function loadSavedKeyPool(')) +
    source.slice(source.indexOf('  function formatUsd('), source.indexOf('  function updateChannelCount(')) +
    source.slice(source.indexOf('  async function verifyAllKeysInPool('), source.indexOf('  async function handleVerifyToken(')), context);
  return { context, elements, storage };
}
test('New upload replaces all old keys, manual token and saved credentials', async () => {
  const { context, elements, storage } = setup();
  await context.handleImportKeysFile({ name: 'new.xlsx', keys: [entry('new_key'), entry('new_key'), entry('new_scrappa', 'scrappa')] });
  assert.deepEqual(Array.from(context.keyPool, item => item.token), ['new_key', 'new_scrappa']);
  assert.equal(elements.get('tokenInput').value, 'new_key');
  assert.equal(storage.get('token'), 'new_key');
  assert.deepEqual(JSON.parse(storage.get('pool')).map(item => item.token), ['new_key', 'new_scrappa']);
  assert.match(elements.get('usageBadge').textContent, /Còn khả dụng \$5\.00/);
  assert.ok(!elements.get('usageBadge').title.includes('7.00'));
});
test('Scrappa-only upload removes old Apify token and balance', async () => {
  const { context, elements, storage } = setup();
  await context.handleImportKeysFile({ name: 'scrappa.xlsx', keys: [entry('scrappa_only', 'scrappa')] });
  assert.equal(elements.get('tokenInput').value, '');
  assert.equal(storage.has('token'), false);
  assert.equal(elements.get('usageBadge').textContent, '');
  assert.equal(elements.get('usageBadge').title, '');
  assert.deepEqual(JSON.parse(storage.get('pool')).map(item => item.token), ['scrappa_only']);
});
test('Re-uploading the same file rebuilds clean key state instead of appending', async () => {
  const { context } = setup();
  const file = { name: 'keys.xlsx', keys: [entry('same_key')] };
  await context.handleImportKeysFile(file);
  const firstId = context.keyPool[0].id;
  context.keyPool[0].status = 'exhausted';
  await context.handleImportKeysFile(file);
  assert.equal(context.keyPool.length, 1);
  assert.notEqual(context.keyPool[0].id, firstId);
  assert.equal(context.keyPool[0].status, 'ok');
});
test('Slow verification from an older upload cannot restore old data', async () => {
  const { context, elements } = setup();
  let release;
  context.window.TikTokApify.verifyApifyToken = token => token === 'slow_key'
    ? new Promise(resolve => { release = resolve; }) : Promise.resolve({ username: 'new' });
  const oldImport = context.handleImportKeysFile({ name: 'slow.xlsx', keys: [entry('slow_key')] });
  await new Promise(resolve => setImmediate(resolve));
  await context.handleImportKeysFile({ name: 'latest.xlsx', keys: [entry('latest_key')] });
  const message = elements.get('tokenVerifyMsg').textContent;
  release({ username: 'old' });
  await oldImport;
  assert.equal(context.keyPool[0].token, 'latest_key');
  assert.equal(elements.get('tokenInput').value, 'latest_key');
  assert.equal(elements.get('tokenVerifyMsg').textContent, message);
  assert.equal(elements.get('verifyAllKeysBtn').disabled, false);
});
test('The newest upload wins even when an earlier file finishes parsing later', async () => {
  const { context } = setup();
  let release;
  const read = new Promise(resolve => { release = resolve; });
  const oldImport = context.handleImportKeysFile({ name: 'slow.xlsx', read });
  await context.handleImportKeysFile({ name: 'latest.xlsx', keys: [entry('latest_key')] });
  release([entry('late_old_key')]);
  await oldImport;
  assert.deepEqual(Array.from(context.keyPool, item => item.token), ['latest_key']);
});
