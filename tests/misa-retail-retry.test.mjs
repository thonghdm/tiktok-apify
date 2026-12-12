import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../misa-retail/server.mjs';

test('copies the same request once after 524 and records an unsuccessful retry', async t => {
  const calls = [];
  const storeCodes = ['T002', 'T003', 'T006', 'T008'];
  const server = createApp(async (method, input) => {
    if (method === 'ops.acctFranchiseStores') {
      return storeCodes.map(code => ({ code, active: true, ownership: 'direct' }));
    }
    const { stores: [code], from, to } = input;
    if (method === 'ops.acctC03Plan') return { parts: [{ from, to }] };

    const previous = calls.filter(call => call.code === code).length;
    calls.push({ code, from, to });
    if (!previous && code !== 'T008') {
      throw Object.assign(new Error('HQ trả về HTTP 524.'), { status: 524 });
    }
    if (code === 'T003') {
      throw Object.assign(new Error('HQ trả về HTTP 524.'), { status: 524 });
    }
    if (code === 'T006') {
      throw Object.assign(new Error('HQ trả về HTTP 504.'), { status: 504 });
    }
    // Minimum signature checked by the exporter. The ZIP itself is produced by the server.
    return { base64: 'UEsDBA==' };
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const origin = 'http://127.0.0.1:' + server.address().port;
  const created = await fetch(origin + '/jobs', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'mock.token', first: '2026-04', last: '2026-04' }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const download = await fetch(origin + '/download/' + id);
  const zip = Buffer.from(await download.arrayBuffer());
  assert.equal(download.headers.get('content-type'), 'application/zip');
  assert.ok(zip.includes('T002/2026-04/'));
  assert.ok(zip.includes('T008/2026-04/'));
  assert.ok(!zip.includes('T003/2026-04/'));
  assert.ok(!zip.includes('T006/2026-04/'));

  const result = await fetch(origin + '/status/' + id);
  const state = await result.json();
  assert.equal(state.phase, 'partial');
  assert.equal(state.done, 4);
  assert.equal(state.files, 2);
  assert.equal(state.failed, 2);
  assert.match(state.retryLines[0], /T003 .*HTTP 524.*Đã thử lại một lần/);
  assert.match(state.retryLines[1], /T006 .*HTTP 504.*Đã thử lại một lần/);
  assert.deepEqual(calls, ['T002', 'T002', 'T003', 'T003', 'T006', 'T006', 'T008'].map(code => ({
    code, from: '2026-04-01', to: '2026-04-30',
  })));
});


test('hosted app allows the Pages origin and isolates authorized ZIP jobs', async t => {
  const pages = 'https://thonghdm.github.io';
  const server = createApp(async (method, input, token) => {
    if (token === 'bad.token') throw Object.assign(new Error('Token HQ không hợp lệ.'), { status: 401 });
    const code = token === 'second.token' ? 'T003' : 'T002';
    if (method === 'ops.acctFranchiseStores') return [{ code, active: true, ownership: 'direct' }];
    if (method === 'ops.acctC03Plan') return { parts: [input] };
    return { base64: 'UEsDBA==' };
  }, { webOrigin: pages });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const base = 'http://127.0.0.1:' + server.address().port;
  const config = await (await fetch(base + '/hosting.json')).json();
  assert.equal(config.apiOrigin, base);
  const preflight = origin => fetch(base + '/jobs', {
    method: 'OPTIONS',
    headers: { origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  });
  const allowed = await preflight(pages);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), pages);
  const denied = await preflight('https://example.com');
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  const health = await fetch(base + '/healthz', { headers: { origin: pages } });
  assert.equal(health.headers.get('access-control-allow-origin'), pages);
  assert.equal((await health.json()).service, 'misa-retail');

  const start = token => fetch(base + '/jobs', {
    method: 'POST',
    headers: { origin: pages, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, first: '2026-04', last: '2026-04' }),
  });
  assert.equal((await start('bad.token')).status, 401);
  const first = await start('first.token');
  const second = await start('second.token');
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal((await start('first.token')).status, 409);
  const identifiers = await Promise.all([first.json(), second.json()]);
  assert.notEqual(identifiers[0].id, identifiers[1].id);
  const firstId = identifiers[0].id;
  const statusFromWrongOrigin = await fetch(base + '/status/' + firstId, {
    headers: { origin: 'https://example.com' },
  });
  assert.equal(statusFromWrongOrigin.status, 403);
  const archives = await Promise.all(identifiers.map(async ({ id }) => {
    const download = await fetch(base + '/download/' + id, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' },
    });
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /^attachment;/);
    const zip = Buffer.from(await download.arrayBuffer());
    const status = await fetch(base + '/status/' + id, { headers: { origin: pages } });
    assert.equal(status.headers.get('access-control-allow-origin'), pages);
    assert.equal((await status.json()).phase, 'done');
    return zip;
  }));
  assert.ok(archives[0].includes('T002/2026-04/'));
  assert.ok(!archives[0].includes('T003/2026-04/'));
  assert.ok(archives[1].includes('T003/2026-04/'));
  assert.ok(!archives[1].includes('T002/2026-04/'));
});

test('browser exporter creates a ZIP with only active direct stores', async () => {
  const { exportFiles, makeZip, monthRanges } = await import('../misa-retail/export.mjs');
  const state = { done: 0, files: 0, failed: 0, retryLines: [] };
  const directory = [
    { code: 'T002', active: true, ownership: 'direct' },
    { code: 'T003', active: false, ownership: 'direct' },
    { code: 'T004', active: true, ownership: 'franchise' },
  ];
  const ranges = monthRanges('2026-04', '2026-05');
  const api = async (method, input) => {
    assert.deepEqual(input.stores, ['T002']);
    if (method === 'ops.acctC03Plan') return { parts: [input] };
    return { base64: 'UEsDBA==' };
  };
  const files = exportFiles({ state, directory, ranges }, api, new AbortController().signal);
  const chunks = [];
  for await (const chunk of makeZip(files)) chunks.push(chunk);
  const archive = new Blob(chunks);
  const content = await archive.text();
  assert.equal(state.files, 2);
  assert.ok(content.includes('T002/2026-04/'));
  assert.ok(content.includes('T002/2026-05/'));
  assert.ok(content.includes('Ket-qua-xuat.txt'));
});
