// Local server: the page, its data, and your saved flats. No dependencies.
import http from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.geojson': 'application/json', '.svg': 'image/svg+xml' };
const MOUNTS = [['/vendor/', 'node_modules/maplibre-gl/dist/'], ['/data/', 'data/'], ['/', 'public/']];

const fail = (status, message) => Object.assign(new Error(message), { status });
async function body(req) {
  let s = '';
  for await (const c of req) if ((s += c).length > 5e6) throw fail(413, 'Too much data');
  try { return JSON.parse(s); } catch { throw fail(400, 'Not valid JSON'); }
}

export function createServer({ flatsFile = path.join(ROOT, 'data/my-flats.json') } = {}) {
  const api = {
    async 'GET /api/flats'() {
      try { return JSON.parse(await readFile(flatsFile, 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    },
    async 'PUT /api/flats'(u, req) {
      const flats = await body(req);
      if (!Array.isArray(flats) || flats.some(f => !f?.id || !Number.isFinite(f.lat) || !Number.isFinite(f.lng))) throw fail(400, 'Each flat needs an id and a map position');
      await writeFile(flatsFile + '.tmp', JSON.stringify(flats, null, 1));
      await rename(flatsFile + '.tmp', flatsFile);
      return { saved: flats.length };
    },
  };

  return http.createServer(async (req, res) => {
    const send = (status, type, buf, extra = {}) => {
      const zip = buf.length > 2000 && /gzip/.test(req.headers['accept-encoding'] ?? '');
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ...(zip && { 'Content-Encoding': 'gzip' }), ...extra });
      res.end(zip ? gzipSync(buf, { level: 4 }) : buf);
    };
    try {
      // Only this computer's own pages may talk to the server.
      const host = req.headers.host ?? '';
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) throw fail(403, 'Local use only');
      if (req.headers.origin && req.headers.origin !== `http://${host}`) throw fail(403, 'Local use only');
      const u = new URL(req.url, 'http://localhost');
      if (u.pathname.startsWith('/api/')) {
        const h = api[`${req.method} ${u.pathname}`];
        if (!h) throw fail(404, 'Unknown request');
        return send(200, TYPES['.json'], Buffer.from(JSON.stringify(await h(u, req))));
      }
      if (req.method !== 'GET') throw fail(405, 'Method not allowed');
      const p = u.pathname === '/' ? '/index.html' : decodeURIComponent(u.pathname);
      const [prefix, dir] = MOUNTS.find(([m]) => p.startsWith(m));
      const base = path.join(ROOT, dir), file = path.join(base, p.slice(prefix.length));
      if (!file.startsWith(base) || !TYPES[path.extname(file)]) throw fail(404, 'Not found');
      const buf = await readFile(file).catch(() => { throw fail(404, 'Not found'); });
      send(200, TYPES[path.extname(file)], buf, prefix === '/vendor/' ? { 'Cache-Control': 'max-age=86400' } : {});
    } catch (e) {
      if (!e.status) console.error(e);
      send(e.status ?? 500, TYPES['.json'], Buffer.from(JSON.stringify({ error: e.status ? e.message : 'Something went wrong on the local server' })));
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = +process.env.PORT || 5180;
  createServer().listen(port, '127.0.0.1', () => console.log(`Open http://localhost:${port}`));
}
