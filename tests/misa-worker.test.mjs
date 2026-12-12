import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createApp } from '../misa-retail/server.mjs';
import worker from '../cloudflare/misa-proxy.mjs';
import { hqRequest, exportFiles, monthRanges, parseRetryReport } from '../misa-retail/export.mjs';

const base = 'https://misa-proxy.thongdzpro100.workers.dev/api/trpc/';
const origin = 'https://thonghdm.github.io';
const signal = new AbortController().signal;
const stores = 'ops.acctFranchiseStores';
const plan = 'ops.acctC03Plan';
const excel = 'ops.acctC03Excel';
const input = { stores: ['TEST'], from: '2026-01-01', to: '2026-01-31' };
const call = (name = stores) => hqRequest(name, name === stores ? undefined : input, 'mock.token', signal);

test('the versioned Pages module also loads on the local server', async t => {
  const server = createApp();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const html = await (await fetch(url)).text();
  const [, path] = html.match(/from '(\.\/export\.mjs\?v=[a-z0-9]+)'/);
  const script = await fetch(new URL(path, url));
  assert.equal(script.status, 200);
  assert.ok((await script.text()).includes(base));
});

test('Pages sends only the original three tRPC requests to the Worker', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([url, options]);
    return Response.json({ result: { data: { json: 42 } } });
  });
  for (const name of [stores, plan, excel]) assert.equal(await call(name), 42);
  assert.deepEqual(requests.map(([url]) => url), [stores, plan, excel].map(name => base + name));
  for (const [index, [, options]] of requests.entries()) {
    assert.equal(options.method, index ? 'POST' : 'GET');
    assert.equal(options.headers.Authorization, 'Bearer mock.token');
    assert.equal(options.headers['Content-Type'], index ? 'application/json' : undefined);
    assert.equal(options.body, index ? JSON.stringify({ json: input }) : undefined);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
  }
});

test('HTTP errors remain distinct from network and invalid JSON, without fallback', async t => {
  let status;
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    if (!status) throw new TypeError('Failed to fetch');
    return new Response('private response', { status });
  });
  const cases = [[401,/Token/], [403,/quyền/], [404,/endpoint/i], [415,/Content-Type/],
    [429,/giới hạn/], [500,/hệ thống/i], [502,/gateway/], [524,/524/], [200,/định dạng/], [0,/CORS/]];
  for (const [code, pattern] of cases) {
    status = code;
    await assert.rejects(call(), pattern);
  }
  assert.equal(mock.mock.callCount(), cases.length);
});

test('Worker restricts paths, origins and methods before contacting HQ', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw new Error(); });
  const send = (path, method, headers = {}) => worker.fetch(new Request(base + path, {
    method, headers: { origin, ...headers },
  }));
  for (const name of [stores, plan, excel]) {
    const method = name === stores ? 'GET' : 'POST';
    const response = await send(name, 'OPTIONS', { 'Access-Control-Request-Method': method });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(response.headers.get('Access-Control-Allow-Methods'), method);
    assert.match(response.headers.get('Access-Control-Allow-Headers'), /Authorization, Content-Type/);
  }
  assert.equal((await send(stores, 'GET', { origin: 'https://example.org' })).status, 403);
  assert.equal((await send(stores, 'GET')).status, 401);
  assert.equal((await send(plan, 'GET')).status, 405);
  assert.equal((await send(plan, 'POST', { Authorization: 'Bearer mock' })).status, 415);
  assert.equal((await send(stores + '?batch=1', 'GET')).status, 404);
  assert.equal((await send('ops.other', 'GET')).status, 404);
  assert.equal(mock.mock.callCount(), 0);
  assert.equal((await send(stores, 'GET', { Authorization: 'Bearer mock' })).status, 502);
});

test('Worker forwards bearer, POST bytes, large response and error status without cookies', async t => {
  const large = 'A'.repeat(8 * 1024 * 1024);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([url, options]);
    return new Response(options.method === 'GET' ? 'error' : large, {
      status: options.method === 'GET' ? 524 : 200,
      headers: { 'Retry-After': '1', 'Set-Cookie': 'private=1' },
    });
  });
  for (const name of [stores, plan, excel]) {
    const method = name === stores ? 'GET' : 'POST';
    const body = method === 'POST' ? JSON.stringify({ json: input }) : undefined;
    const result = await worker.fetch(new Request(base + name, { method, body,
      headers: { origin, Authorization: 'Bearer mock', Cookie: 'private=1', 'Content-Type': 'application/json' },
    }));
    const [url, options] = requests.at(-1);
    assert.equal(url, 'https://hq.huiyitea.vn/api/trpc/' + name);
    assert.equal(options.method, method);
    assert.equal(options.headers.get('Authorization'), 'Bearer mock');
    assert.equal(options.headers.has('Cookie'), false);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.cache, 'no-store');
    if (body) assert.equal(await new Response(options.body).text(), body);
    assert.equal(result.status, body ? 200 : 524);
    assert.equal(result.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(result.headers.get('Cache-Control'), 'no-store');
    assert.equal(result.headers.get('Retry-After'), '1');
    assert.equal(result.headers.has('Set-Cookie'), false);
    assert.equal(await result.text(), body ? large : 'error');
  }
});

test('expired authorization preserves earlier Excel and lists only remaining parts for retry', async () => {
  const state = { files: 0, done: 0, failed: 0, retryLines: [] };
  const ranges = monthRanges('2026-01', '2026-02');
  const directory = [{ code: 'TEST', ownership: 'direct', active: true }];
  const api = async (name, part) => {
    if (name === plan) return { parts: [{ from: part.from, to: '2026-01-10' },
      { from: '2026-01-11', to: '2026-01-20' }, { from: '2026-01-21', to: part.to }] };
    if (part.from !== input.from) throw Object.assign(new Error('Token hết hạn'), { status: 401 });
    return { base64: 'UEsDBA==' };
  };
  const files = [];
  for await (const file of exportFiles({ state, directory, ranges }, api, signal)) files.push(file);
  assert.equal(state.phase, 'partial');
  assert.equal(files.length, 2);
  assert.equal(files[0].name, 'TEST/2026-01/TEST_2026-01_01_2026-01-01_2026-01-10.xlsx');
  const retries = parseRetryReport(new TextDecoder().decode(files[1].data));
  assert.deepEqual(retries.map(part => part.from), ['2026-01-11', '2026-01-21', '2026-02-01']);
  assert.deepEqual(parseRetryReport(state.retryLines.join('\n')), retries);
});
