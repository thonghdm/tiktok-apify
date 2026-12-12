const pages = 'https://thonghdm.github.io';
const routes = new Map([
  ['/api/trpc/ops.acctFranchiseStores', 'GET'],
  ['/api/trpc/ops.acctC03Plan', 'POST'],
  ['/api/trpc/ops.acctC03Excel', 'POST'],
]);

export default {
  async fetch(request) {
    const { pathname, search } = new URL(request.url);
    const origin = request.headers.get('Origin');
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
    const error = status => Response.json({ error: { status } }, { status, headers });
    if (origin && origin !== pages) return error(403);
    if (origin === pages) {
      headers.set('Access-Control-Allow-Origin', pages);
      headers.set('Access-Control-Expose-Headers', 'Retry-After');
    }
    if (pathname === '/healthz' && request.method === 'GET') {
      return Response.json({ ok: true, service: 'misa-proxy' }, { headers });
    }
    // None of these three procedures uses query parameters or tRPC batching.
    const method = routes.get(pathname);
    if (!method || search) return error(404);
    if (request.method === 'OPTIONS') {
      if (!origin || request.headers.get('Access-Control-Request-Method') !== method) return error(405);
      headers.set('Access-Control-Allow-Methods', method);
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept');
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== method) return error(405);
    const authorization = request.headers.get('Authorization');
    if (!/^Bearer \S+$/i.test(authorization ?? '')) return error(401);
    const upstream = new Headers({ Authorization: authorization, Accept: 'application/json' });
    if (method === 'POST') {
      const type = request.headers.get('Content-Type');
      if (type?.split(';')[0].trim().toLowerCase() !== 'application/json') return error(415);
      upstream.set('Content-Type', type);
    }
    try {
      const response = await fetch('https://hq.huiyitea.vn' + pathname, {
        method, headers: upstream, body: request.body, redirect: 'manual', cache: 'no-store',
      });
      for (const name of ['Content-Type', 'Retry-After']) {
        const value = response.headers.get(name);
        if (value) headers.set(name, value);
      }
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return error(502);
    }
  },
};
