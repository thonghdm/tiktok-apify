const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'apify-client.js'), 'utf8');
function client(fetch = () => { throw Error('Unexpected request'); }) {
  const context = { fetch, URLSearchParams, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.TikTokApify;
}
test('Exhausted, invalid and unverified keys never become active', () => {
  const pool = client().createApifyTokenPool(null, [
    { token: 'exhausted', exhausted: true }, { token: 'invalid', status: 'error' },
    { token: 'unknown', status: 'unknown' }, { token: 'checking', status: 'checking' },
    { token: 'empty_balance', remainingUsd: 0 }, { token: 'good', status: 'ok', remainingUsd: 5 },
  ]);
  assert.equal(pool.getActive().token, 'good');
  assert.equal(pool.remainingCount(), 1);
});
test('An explicitly empty or blocked pool cannot fall back to the manual key', () => {
  assert.equal(client().createApifyTokenPool('manual', []).getActive(), null);
  assert.equal(client().createApifyTokenPool('bad', [{ token: 'bad', exhausted: true }]).getActive(), null);
});
test('TC02: A/B data survives C quota failure, no replay or duplicates, costs include both keys', async () => {
  const calls = [], progress = [], datasets = new Map();
  const api = client(async (url, options) => {
    const request = new URL(url);
    const token = options.headers.Authorization.slice(7);
    const reply = (status, data) => ({ ok: status < 400, status, json: async () => data });
    if (options.method === 'POST') {
      const input = JSON.parse(options.body);
      const channel = new URL(input.startUrls[0].url).pathname.slice(1);
      calls.push(`${channel}:${token}`);
      if (token === 'key1' && channel === 'c') return reply(403, { error: { type: 'monthly-usage-hard-limit-exceeded', message: 'Monthly usage hard limit exceeded' } });
      const id = `${channel}_${token}`;
      datasets.set(id, [1, 2].map(n => ({ facebookUrl: input.startUrls[0].url, pageName: channel,
        url: `https://www.facebook.com/${channel}/posts/${n}`, time: '2026-12-01T10:00:00Z', likes: n * 10, comments: n, shares: n + 1 })));
      return reply(201, { data: { id, status: 'SUCCEEDED', defaultDatasetId: id, usageTotalUsd: 0.01 } });
    }
    const id = request.pathname.split('/')[3];
    return reply(200, datasets.get(id) || []);
  });
  const report = await api.runChannelAudit({ platform: 'facebook_posts', tokens: ['key1', 'key2'], channels: ['a', 'b', 'c', 'd', 'e'],
    startDate: '2026-01-01', endDate: '2026-12-04', maxPostsPerChannel: 2, batchSize: 1, concurrency: 1, maxRetries: 0,
    onProgress: event => { if (event.type === 'channel_done') progress.push(event.completed); },
  });
  assert.deepEqual(calls, ['a:key1', 'b:key1', 'c:key1', 'c:key2', 'd:key2', 'e:key2']);
  assert.deepEqual(progress, [1, 2, 3, 4, 5]);
  assert.equal(report.posts.length, 10);
  assert.equal(new Set(report.posts.map(post => post.url)).size, 10);
  assert.equal(report.totals.succeeded_channels, 5);
  for (const channel of ['a', 'b']) {
    const posts = report.posts.filter(post => post.channel === channel).sort((a, b) => a.likes - b.likes);
    assert.deepEqual(Array.from(posts, post => post.likes), [10, 20]);
    assert.equal(report.channel_summaries.find(item => item.channel === channel).source_key, 'Apify #1');
  }
  assert.equal(report.actor_runs.length, 5);
  assert.equal(report.actor_runs.filter(run => run.source_key === 'Apify #1').length, 2);
  assert.ok(Math.abs(report.actor_runs.reduce((sum, run) => sum + run.cost_usd, 0) - 0.05) < 1e-9);
});
test('Untouched key-template placeholders are rejected on import', async () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'excel-export.js'), 'utf8'), { window });
  const csv = 'provider,token,ghi_chu\napify,apify_api_xxxxxxxxxxxxx,sample\napify,apify_api_yyyyyyyyyyyyy,sample\nscrappa,scrappa_xxxxxxxxxxxxx,sample\napify,apify_api_A1b2C3d4E5f6,synthetic';
  const result = await window.TikTokExcel.parseKeysFromFile({ name: 'keys.csv', text: async () => csv });
  assert.equal(result.length, 1);
  assert.equal(result[0].label, 'synthetic');
});
