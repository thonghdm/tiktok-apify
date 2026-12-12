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
