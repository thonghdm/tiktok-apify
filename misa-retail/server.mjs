import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { hqRequest, monthRanges, monthPattern, parseRetryReport, exportFiles, requestWithRetry, friendly, failure, makeZip } from './export.mjs';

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
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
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
      if (req.method === 'GET' && req.url.split('?')[0] === '/export.mjs') {
        const source = await readFile(new URL('export.mjs', import.meta.url));
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        return res.end(source);
      }
      if (req.method === 'GET' && req.url === '/') {
        const html = await readFile(new URL('index.html', import.meta.url));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html.toString('utf8').replace('<html lang="vi">', '<html lang="vi" data-server>'));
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
