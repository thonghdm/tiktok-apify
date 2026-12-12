function delay(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

const HQ = 'https://misa-proxy.thongdzpro100.workers.dev/api/trpc/';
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
    credentials: 'omit',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      ...(input ? { 'Content-Type': 'application/json' } : {}),
    },
    body: input ? JSON.stringify({ json: input }) : undefined,
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
  }).catch(error => {
    if (signal.aborted || !(error instanceof TypeError)) throw error;
    const network = failure(0, 'Không kết nối được với Worker. Kiểm tra mạng và cấu hình CORS của Worker.');
    network.retryable = error.message === 'fetch failed';
    throw network;
  });
  if (!response.ok) {
    const status = response.status;
    const payload = await response.json().catch(() => null);
    const message = {
      400: payload?.error?.json?.data?.code === 'BAD_REQUEST'
        ? 'Phần này vượt giới hạn xuất hoặc dữ liệu đầu vào không hợp lệ.'
        : 'HQ từ chối dữ liệu đầu vào.',
      401: 'Token HQ không hợp lệ hoặc đã hết hạn.',
      403: 'Tài khoản HQ không có quyền xuất bán lẻ hoặc Worker từ chối truy cập.',
      404: 'Endpoint không tồn tại hoặc chưa được Worker cho phép.',
      415: 'Kiểm tra Content-Type và định dạng yêu cầu tRPC.',
      429: 'Worker hoặc HQ đang giới hạn số lần gọi.',
      500: 'Hệ thống gặp lỗi khi xử lý yêu cầu.',
      502: 'Worker hoặc gateway không kết nối được với HQ.',
      503: 'HQ hoặc iPOS đang tạm thời không phản hồi.',
      524: 'HQ phản hồi quá thời gian chờ.',
    }[status] ?? 'Yêu cầu không thành công.';
    const error = failure(status, 'HTTP ' + status + '. ' + message);
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) {
      error.retryAfter = /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : Math.max(0, Date.parse(retryAfter) - Date.now());
    }
    throw error;
  }
  const payload = await response.json().catch(error => {
    if (error instanceof SyntaxError) throw failure(502, 'Worker trả dữ liệu sai định dạng JSON.');
    throw error;
  });
  if (!Object.hasOwn(payload?.result?.data ?? {}, 'json')) {
    throw failure(502, 'HQ trả dữ liệu sai định dạng.');
  }
  return payload.result.data.json;
}

async function requestWithRetry(call, signal, state) {
  try {
    return await call();
  } catch (error) {
    if (signal.aborted || (!RETRYABLE.has(error.status) && !error.retryable && error.message !== 'fetch failed')) throw error;
    const after524 = error.status === 524;
    const wait = Number.isFinite(error.retryAfter) ? error.retryAfter : (after524 ? 0 : 2500);
    if (wait > 30_000 && !after524) throw error;
    state.detail = after524 ? 'HQ trả về 524. Đang thử lại một lần…'
      : 'HQ phản hồi chậm. Đang chờ để thử lại…';
    try {
      if (wait > 0) await delay(wait, signal);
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
  const { state, ranges, token, retries } = job;
  const call = (name, input) => requestWithRetry(() => api(name, input, token, signal), signal, state);
  const report = [
    'Xuất bán lẻ MISA • Cửa hàng trực tiếp',
    'Khoảng tháng: ' + ranges[0].month + ' đến ' + ranges.at(-1).month,
    ...(retries ? ['Lượt xuất lại các phần lỗi'] : []),
    '',
  ];
  try {
    const directory = job.directory ?? await call('ops.acctFranchiseStores');
    if (!Array.isArray(directory)) throw failure(502, 'HQ trả danh sách cửa hàng sai định dạng.');
    const stores = [...new Set(directory
      .filter(store => store.active === true && store.ownership === 'direct' && storePattern.test(store.code))
      .map(store => store.code))].sort();
    if (!stores.length) state.detail = 'HQ không trả về cửa hàng trực tiếp đang hoạt động.';
    const allowed = new Set(stores);
    const tasks = retries ?? stores.flatMap(code => ranges.map(range => ({ code, ...range })));
    state.total = tasks.length;
    for (const [taskIndex, { code, month, from, to, retrySplit }] of tasks.entries()) {
        signal.throwIfAborted();
        state.current = code + ' / ' + month;
        const prefix = code + ' / ' + month;
        let files = 0;
        let failed = false;
        const recordFailure = (range, error, label = prefix) => {
          failed = true;
          const line = label + ' • ' + range.from + ' đến ' + range.to + ': ' + friendly(error);
          report.push(line);
          state.retryLines.push(line);
        };
        let remaining;
        try {
          if (!allowed.has(code)) throw failure(400, 'Cửa hàng hiện không thuộc nhóm trực tiếp đang hoạt động.');
          const plan = await call('ops.acctC03Plan', { stores: [code], from, to });
          const parts = plan.parts.flatMap(({ from, to }) => {
            const part = { from, to };
            return (retrySplit && splitRange(part)) || [part];
          });
          for (let index = 0; index < parts.length; index++) {
            const part = parts[index];
            if (index > 0) await delay(250, signal);
            try {
              const result = await call('ops.acctC03Excel', { stores: [code], ...part });
              const data = decodeBase64(result.base64 ?? '');
              if (data.length < 4 || new DataView(data.buffer, data.byteOffset).getUint32(0, true) !== 0x04034b50) {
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
              if (signal.aborted) throw error;
              if ([401, 403, 429].includes(error.status)) {
                remaining = parts.slice(index);
                throw error;
              }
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
          if (signal.aborted) throw error;
          if ([401, 403, 429].includes(error.status)) {
            // Stop sending requests, but keep unfinished work in both retry reports.
            for (const part of remaining ?? [{ from, to }]) recordFailure(part, error);
            for (const task of tasks.slice(taskIndex + 1)) {
              recordFailure(task, error, task.code + ' / ' + task.month);
            }
            state.failed++;
            throw error;
          }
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
  yield { name: 'Ket-qua-xuat.txt', data: encoder.encode('\ufeff' + report.join('\r\n') + '\r\n') };
}

function friendly(error) {
  const message = error.status !== undefined ? error.message
    : error.name === 'TimeoutError' ? 'HQ phản hồi quá thời gian.'
    : 'Không đọc được phản hồi từ HQ.';
  return error.after524 ? message + ' Đã thử lại một lần sau lỗi 524.' : message;
}

const encoder = new TextEncoder();

function decodeBase64(value) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function joinBytes(...chunks) {
  const output = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return value;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function zipEntry(name, data, offset) {
  const filename = encoder.encode(name);
  const crc = crc32(data);
  const local = new Uint8Array(30);
  const localView = new DataView(local.buffer);
  localView.setUint32(0, 0x04034b50, true);
  localView.setUint16(4, 20, true);
  localView.setUint16(6, 0x800, true);
  localView.setUint16(12, 0x21, true); // 1980-01-01
  localView.setUint32(14, crc, true);
  localView.setUint32(18, data.length, true);
  localView.setUint32(22, data.length, true);
  localView.setUint16(26, filename.length, true);

  const wide = offset >= MAX32;
  const extra = new Uint8Array(wide ? 12 : 0);
  const extraView = new DataView(extra.buffer);
  if (wide) {
    extraView.setUint16(0, 1, true);
    extraView.setUint16(2, 8, true);
    extraView.setBigUint64(4, BigInt(offset), true);
  }
  const central = new Uint8Array(46);
  const centralView = new DataView(central.buffer);
  centralView.setUint32(0, 0x02014b50, true);
  centralView.setUint16(4, wide ? 45 : 20, true);
  centralView.setUint16(6, wide ? 45 : 20, true);
  centralView.setUint16(8, 0x800, true);
  centralView.setUint16(14, 0x21, true);
  centralView.setUint32(16, crc, true);
  centralView.setUint32(20, data.length, true);
  centralView.setUint32(24, data.length, true);
  centralView.setUint16(28, filename.length, true);
  centralView.setUint16(30, extra.length, true);
  centralView.setUint32(42, wide ? MAX32 : offset, true);
  return { header: joinBytes(local, filename), central: joinBytes(central, filename, extra) };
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
    const end64 = new Uint8Array(56);
    const end64View = new DataView(end64.buffer);
    end64View.setUint32(0, 0x06064b50, true);
    end64View.setBigUint64(4, 44n, true);
    end64View.setUint16(12, 45, true);
    end64View.setUint16(14, 45, true);
    end64View.setBigUint64(24, BigInt(count), true);
    end64View.setBigUint64(32, BigInt(count), true);
    end64View.setBigUint64(40, BigInt(size), true);
    end64View.setBigUint64(48, BigInt(offset), true);
    yield end64;
    const locator = new Uint8Array(20);
    const locatorView = new DataView(locator.buffer);
    locatorView.setUint32(0, 0x07064b50, true);
    locatorView.setBigUint64(8, BigInt(offset + size), true);
    locatorView.setUint32(16, 1, true);
    yield locator;
  }
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, Math.min(count, MAX16), true);
  endView.setUint16(10, Math.min(count, MAX16), true);
  endView.setUint32(12, Math.min(size, MAX32), true);
  endView.setUint32(16, Math.min(offset, MAX32), true);
  yield end;
}

export { hqRequest, monthRanges, monthPattern, parseRetryReport, exportFiles, requestWithRetry, friendly, failure, makeZip };
