import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const HQ = 'https://hq.huiyitea.vn/api/trpc/';
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
const RETRYABLE = new Set([429, 502, 503, 504, 524]);
const monthPattern = /^[2-9]\d{3}-(0[1-9]|1[0-2])$/;
const storePattern = /^[A-Z0-9_-]{2,10}$/;

function monthRanges(first, last) {
  const ranges = [];
  const date = new Date(first + '-01T00:00:00Z');
  while (date.toISOString().slice(0, 7) <= last) {
    const from = date.toISOString().slice(0, 10);
    date.setUTCMonth(date.getUTCMonth() + 1);
    const to = new Date(date.valueOf() - 86_400_000).toISOString().slice(0, 10);
    ranges.push({ month: from.slice(0, 7), from, to });
  }
  return ranges;
}

function failure(status, message) {
  return Object.assign(new Error(message), { status });
}

async function hqRequest(method, input, token, signal) {
  const response = await fetch(HQ + method, {
    method: input ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      ...(input ? { 'Content-Type': 'application/json' } : {}),
    },
    body: input ? JSON.stringify({ json: input }) : undefined,
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
  });
  if (!response.ok) {
    const status = response.status;
    const payload = await response.json().catch(() => null);
    const message = {
      400: payload?.error?.json?.data?.code === 'BAD_REQUEST'
        ? 'Phần này vượt giới hạn xuất hoặc dữ liệu đầu vào không hợp lệ.'
        : 'HQ từ chối dữ liệu đầu vào.',
      401: 'Token HQ không hợp lệ hoặc đã hết hạn.',
      403: 'Tài khoản HQ không có quyền xuất bán lẻ.',
      429: 'HQ đang giới hạn số lần gọi.',
      503: 'HQ hoặc iPOS đang tạm thời không phản hồi.',
      524: 'HQ trả về HTTP 524 (quá thời gian chờ).',
    }[status] ?? 'HQ trả về HTTP ' + status + '.';
    const error = failure(status, message);
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) {
      error.retryAfter = /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : Math.max(0, Date.parse(retryAfter) - Date.now());
    }
    throw error;
  }
  const payload = await response.json();
  if (!payload.result?.data || !('json' in payload.result.data)) {
    throw failure(502, 'HQ trả dữ liệu sai định dạng.');
  }
  return payload.result.data.json;
}

async function requestWithRetry(call, signal, state) {
  try {
    return await call();
  } catch (error) {
    if (signal.aborted || (!RETRYABLE.has(error.status) && error.message !== 'fetch failed')) throw error;
    const after524 = error.status === 524;
    const wait = Number.isFinite(error.retryAfter) ? error.retryAfter : (after524 ? 0 : 2500);
    if (wait > 30_000 && !after524) throw error;
    state.detail = after524 ? 'HQ trả về 524. Đang thử lại một lần…'
      : 'HQ phản hồi chậm. Đang chờ để thử lại…';
    try {
      if (wait > 0) await delay(wait, undefined, { signal });
      signal.throwIfAborted();
      return await call();
    } catch (retryError) {
      if (after524) retryError.after524 = true;
      throw retryError;
    } finally {
      state.detail = '';
    }
  }
}

function splitRange(part) {
  const start = Date.parse(part.from);
  const end = Date.parse(part.to);
  const days = Math.round((end - start) / 86_400_000) + 1;
  if (days <= 1) return null;
  const middle = start + Math.floor(days / 2) * 86_400_000;
  const dateString = time => new Date(time).toISOString().slice(0, 10);
  return [
    { from: part.from, to: dateString(middle - 86_400_000) },
    { from: dateString(middle), to: part.to },
  ];
}

function parseRetryReport(report) {
  const failed = new Map();
  const linePattern = /^([A-Z0-9_\-]{2,10}) \/ (\d{4}-\d{2}) • (.+)$/;
  const datePattern = /^(\d{4}-\d{2}-\d{2}) đến (\d{4}-\d{2}-\d{2}): (.+)$/;
  function validDay(date, month) {
    const time = Date.parse(date);
    return date.startsWith(month + '-') && Number.isFinite(time) &&
      new Date(time).toISOString().slice(0, 10) === date;
  }
  for (const line of report.split(/\r?\n/)) {
    const match = line.trim().match(linePattern);
    if (!match) continue;
    const [, code, month, detail] = match;
    if (!monthPattern.test(month) || !storePattern.test(code)) continue;
    const dates = detail.match(datePattern);
    // Older reports could log a planning failure without a date range.
    if (!dates && !/^(HQ |Không đọc được |Phần này )/.test(detail)) continue;
    const [from, to, reason] = dates
      ? dates.slice(1)
      : [month + '-01', monthRanges(month, month)[0].to, detail];
    if (/^thiếu dữ liệu thanh toán C03/i.test(reason)) continue;
    if (!validDay(from, month) || !validDay(to, month) || from > to) continue;
    const retrySplit = /\b(?:524|504)\b|quá thời gian/i.test(reason);
    failed.set([code, from, to].join('/'), { code, month, from, to, retrySplit });
  }
  return [...failed.values()].sort((a, b) => a.month.localeCompare(b.month) ||
    a.code.localeCompare(b.code) || a.from.localeCompare(b.from));
}

function slowExport(error) {
  return error.status === 504 || error.name === 'TimeoutError';
}

async function* exportFiles(job, api, signal) {
  const { state, ranges, token, retries, directory } = job;
  const call = (name, input) => requestWithRetry(() => api(name, input, token, signal), signal, state);
  const report = [
    'Xuất bán lẻ MISA • Cửa hàng trực tiếp',
    'Khoảng tháng: ' + ranges[0].month + ' đến ' + ranges.at(-1).month,
    ...(retries ? ['Lượt xuất lại các phần lỗi'] : []),
    '',
  ];
  try {
    const stores = [...new Set(directory
      .filter(store => store.active === true && store.ownership === 'direct' && storePattern.test(store.code))
      .map(store => store.code))].sort();
    if (!stores.length) state.detail = 'HQ không trả về cửa hàng trực tiếp đang hoạt động.';
    const allowed = new Set(stores);
    const tasks = retries ?? stores.flatMap(code => ranges.map(range => ({ code, ...range })));
    state.total = tasks.length;
    for (const { code, month, from, to, retrySplit } of tasks) {
        signal.throwIfAborted();
        state.current = code + ' / ' + month;
        const prefix = code + ' / ' + month;
        let files = 0;
        let failed = false;
        const recordFailure = (range, error) => {
          failed = true;
          const line = prefix + ' • ' + range.from + ' đến ' + range.to + ': ' + friendly(error);
          report.push(line);
          state.retryLines.push(line);
        };
        try {
          if (!allowed.has(code)) throw failure(400, 'Cửa hàng hiện không thuộc nhóm trực tiếp đang hoạt động.');
          const plan = await call('ops.acctC03Plan', { stores: [code], from, to });
          const parts = plan.parts.flatMap(({ from, to }) => {
            const part = { from, to };
            return (retrySplit && splitRange(part)) || [part];
          });
          for (let index = 0; index < parts.length; index++) {
            const part = parts[index];
            if (index > 0) await delay(250, undefined, { signal });
            try {
              const result = await call('ops.acctC03Excel', { stores: [code], ...part });
              const data = Buffer.from(result.base64 ?? '', 'base64');
              if (data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) {
                throw failure(502, 'HQ không trả về file Excel hợp lệ.');
              }
              files++;
              state.files++;
              const number = String(files).padStart(2, '0');
              yield {
                name: code + '/' + month + '/' + code + '_' + month + '_' + number + '_' + part.from + '_' + part.to + '.xlsx',
                data,
              };
              if (result.payMissing?.length) {
                state.warnings++;
                report.push(prefix + ' • ' + part.from + ' đến ' + part.to + ': thiếu dữ liệu thanh toán C03. Xem sheet Kiem tra.');
              }
            } catch (error) {
              if (signal.aborted || [401, 403, 429].includes(error.status)) throw error;
              const canSplit = !error.after524 && (error.status === 400 || slowExport(error));
              const halves = canSplit ? splitRange(part) : null;
              if (halves) {
                parts.splice(index, 1, ...halves);
                index--;
                continue;
              }
              recordFailure(part, error);
            }
          }
          if (!parts.length) {
            state.empty++;
            report.push(prefix + ' • Không có dữ liệu.');
          } else if (!failed) {
            report.push(prefix + ' • Hoàn tất, ' + files + ' file.');
          }
        } catch (error) {
          if (signal.aborted || [401, 403, 429].includes(error.status)) throw error;
          recordFailure({ from, to }, error);
        }
        if (failed) state.failed++;
        state.done++;
    }
    state.phase = state.failed ? 'partial' : 'done';
  } catch (error) {
    if (signal.aborted) throw error;
    state.phase = state.files ? 'partial' : 'error';
    state.detail = friendly(error);
    report.push('Đã dừng tại ' + (state.current || 'bước lấy danh sách cửa hàng') + '. ' + state.detail);
  } finally {
    state.current = '';
  }
  yield { name: 'Ket-qua-xuat.txt', data: Buffer.from('\ufeff' + report.join('\r\n') + '\r\n') };
}

function friendly(error) {
  const message = error.status ? error.message
    : error.name === 'TimeoutError' ? 'HQ phản hồi quá thời gian.'
    : 'Không đọc được phản hồi từ HQ.';
  return error.after524 ? message + ' Đã thử lại một lần sau lỗi 524.' : message;
}

function zipEntry(name, data, offset) {
  const filename = Buffer.from(name);
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x800, 6);
  local.writeUInt16LE(0x21, 12); // 1980-01-01
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(filename.length, 26);

  const wide = offset >= MAX32;
  const extra = Buffer.alloc(wide ? 12 : 0);
  if (wide) {
    extra.writeUInt16LE(1);
    extra.writeUInt16LE(8, 2);
    extra.writeBigUInt64LE(BigInt(offset), 4);
  }
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(wide ? 45 : 20, 4);
  central.writeUInt16LE(wide ? 45 : 20, 6);
  central.writeUInt16LE(0x800, 8);
  central.writeUInt16LE(0x21, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(filename.length, 28);
  central.writeUInt16LE(extra.length, 30);
  central.writeUInt32LE(wide ? MAX32 : offset, 42);
  return { header: Buffer.concat([local, filename]), central: Buffer.concat([central, filename, extra]) };
}

async function* makeZip(files) {
  const directory = [];
  let offset = 0;
  let size = 0;
  for await (const { name, data } of files) {
    const { header, central } = zipEntry(name, data, offset);
    directory.push(central);
    offset += header.length + data.length;
    size += central.length;
    yield header;
    yield data;
  }
  yield* directory;
  const count = directory.length;
  if (count >= MAX16 || size >= MAX32 || offset >= MAX32) {
    const end64 = Buffer.alloc(56);
    end64.writeUInt32LE(0x06064b50);
    end64.writeBigUInt64LE(44n, 4);
    end64.writeUInt16LE(45, 12);
    end64.writeUInt16LE(45, 14);
    end64.writeBigUInt64LE(BigInt(count), 24);
    end64.writeBigUInt64LE(BigInt(count), 32);
    end64.writeBigUInt64LE(BigInt(size), 40);
    end64.writeBigUInt64LE(BigInt(offset), 48);
    yield end64;
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50);
    locator.writeBigUInt64LE(BigInt(offset + size), 8);
    locator.writeUInt32LE(1, 16);
    yield locator;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Math.min(count, MAX16), 8);
  end.writeUInt16LE(Math.min(count, MAX16), 10);
  end.writeUInt32LE(Math.min(size, MAX32), 12);
  end.writeUInt32LE(Math.min(offset, MAX32), 16);
  yield end;
}

export function createApp(api = hqRequest, { publicOrigin, webOrigin } = {}) {
  const jobs = new Map();
  const activeTokens = new Set();
  const busy = () => activeTokens.size >= 4;
  return createServer(async (req, res) => {
    const origin = publicOrigin ?? 'http://127.0.0.1:' + req.socket.localPort;
    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    if (req.method === 'GET' && req.url === '/healthz' && !req.headers.origin) {
      return json(200, { service: 'misa-retail' });
    }
    if (req.headers.host !== new URL(origin).host) {
      return json(403, { error: 'Máy chủ không nhận diện địa chỉ này.' });
    }

    const caller = req.headers.origin;
    const fromApp = caller === origin || Boolean(webOrigin && caller === webOrigin);
    if (caller && !fromApp) return json(403, { error: 'Địa chỉ web không được phép gọi công cụ xuất.' });
    if (fromApp && caller !== origin) {
      res.setHeader('Access-Control-Allow-Origin', caller);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    }
    if (req.method === 'OPTIONS' && fromApp && req.url === '/jobs') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      return res.end();
    }

    try {
      if (req.method === 'GET' && req.url === '/healthz') return json(200, { service: 'misa-retail' });
      if (req.method === 'GET' && req.url === '/hosting.json') return json(200, { apiOrigin: origin });
      if (req.method === 'GET' && req.url === '/') {
        const html = await readFile(new URL('index.html', import.meta.url));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }
      if (req.method === 'POST' && req.url === '/jobs') {
        if (!fromApp || req.headers['content-type'] !== 'application/json') {
          return json(403, { error: 'Hãy tạo lượt xuất từ trang này.' });
        }
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 2 * 1024 * 1024) return json(413, { error: 'Báo cáo lỗi quá lớn.' });
          chunks.push(chunk);
        }
        const { token: raw, first, last, retryReport } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const token = typeof raw === 'string' ? raw.trim().replace(/^Bearer\s+/i, '') : '';
        const current = new Intl.DateTimeFormat('sv-SE', {
          timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit',
        }).format();
        if (token.length > 12_000 || !/^[A-Za-z0-9._~+/=-]+$/.test(token)) {
          return json(400, { error: 'Hãy nhập token phiên HQ hợp lệ.' });
        }
        let ranges;
        let retries;
        if (typeof retryReport === 'string') {
          retries = parseRetryReport(retryReport);
          if (!retries.length || retries.some(task => task.month > current)) {
            return json(400, { error: 'Báo cáo không có phần lỗi hợp lệ để tải lại.' });
          }
          ranges = retries;
        } else {
          if (typeof first !== 'string' || typeof last !== 'string' || !monthPattern.test(first) ||
              !monthPattern.test(last) || first > last || last > current) {
            return json(400, { error: 'Chọn khoảng tháng hợp lệ, đến tháng hiện tại.' });
          }
          ranges = monthRanges(first, last);
        }
        const state = { phase: 'ready', done: 0, total: 0, files: 0, failed: 0, empty: 0, warnings: 0, current: '', detail: '', retryLines: [], isRetry: Boolean(retries) };
        const tokenKey = createHash('sha256').update(token).digest('hex');
        if (activeTokens.has(tokenKey)) return json(409, { error: 'Token này đang có một lượt xuất.' });
        if (busy()) return json(503, { error: 'Các lượt xuất đang bận. Vui lòng thử lại sau.' });
        activeTokens.add(tokenKey);
        try {
          const auth = new AbortController();
          res.once('close', () => { if (!res.writableFinished) auth.abort(); });
          const directory = await requestWithRetry(
            () => api('ops.acctFranchiseStores', undefined, token, auth.signal), auth.signal, state,
          );
          if (!Array.isArray(directory)) throw failure(502, 'HQ trả danh sách cửa hàng sai định dạng.');
          const pending = { id: randomUUID(), token, tokenKey, ranges, retries, state, directory };
          jobs.set(pending.id, pending);
          pending.timer = setTimeout(() => {
            activeTokens.delete(tokenKey);
            jobs.delete(pending.id);
          }, 60_000).unref();
          return json(201, { id: pending.id });
        } catch (error) {
          activeTokens.delete(tokenKey);
          if (!res.destroyed) return json(error.status || 502, { error: friendly(error) });
          return;
        }
      }
      // The random job ID is a capability only issued after HQ authorizes the token.
      const route = req.url.match(/^\/(status|download)\/([a-f0-9-]{36})$/);
      const job = route ? jobs.get(route[2]) : undefined;
      if (job && req.method === 'GET' && route[1] === 'status') {
        if (req.headers['sec-fetch-site'] === 'cross-site' && !fromApp) return json(403, { error: 'Không thể đọc tiến độ từ trang này.' });
        return json(200, job.state);
      }
      if (job && req.method === 'GET' && route[1] === 'download' && job.state.phase === 'ready') {
        clearTimeout(job.timer);
        const active = job;
        active.state.phase = 'running';
        const abort = new AbortController();
        res.on('close', () => { if (!res.writableFinished) abort.abort(); });
        const prefix = active.retries ? 'MISA_Tai_lai_phan_loi_' : 'MISA_Ban_le_Truc_tiep_';
        const name = prefix + active.ranges[0].month + '_' + active.ranges.at(-1).month + '.zip';
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="' + name + '"',
        });
        res.flushHeaders();
        try {
          await pipeline(Readable.from(makeZip(exportFiles(active, api, abort.signal))), res);
        } catch {
          active.state.phase = 'error';
          active.state.detail = abort.signal.aborted ? 'Tải ZIP đã bị hủy.' : 'Không tạo được tệp ZIP.';
        } finally {
          active.token = '';
          active.directory = [];
          activeTokens.delete(active.tokenKey);
          setTimeout(() => jobs.delete(active.id), 10 * 60_000).unref();
        }
        return;
      }
      return json(404, { error: 'Không tìm thấy lượt xuất.' });
    } catch {
      if (!res.headersSent) return json(400, { error: 'Không xử lý được yêu cầu.' });
      res.destroy();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8766);
  const publicOrigin = process.env.MISA_PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL;
  const webOrigin = process.env.MISA_WEB_ORIGIN;
  if (publicOrigin && new URL(publicOrigin).origin !== publicOrigin) throw new Error('MISA_PUBLIC_ORIGIN phải là một origin HTTPS.');
  if (publicOrigin && !publicOrigin.startsWith('https://')) throw new Error('Hosting MISA yêu cầu HTTPS.');
  const host = publicOrigin ? '0.0.0.0' : '127.0.0.1';
  createApp(hqRequest, { publicOrigin, webOrigin }).on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? 'Cổng ' + port + ' đang được sử dụng.' : error.message);
    process.exitCode = 1;
  }).listen(port, host, () => {
    const url = publicOrigin ?? 'http://127.0.0.1:' + port;
    console.log('Mo trang tai ' + url);
    if (process.argv.includes('--open') && process.platform === 'win32') {
      execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true });
    }
  });
}
