/* 极简 HTTP 框架（无第三方依赖）：路由 / JSON / multipart / 静态文件 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const qs = require('querystring');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8'
};

function parseMultipart(buf, boundary) {
  const sep = Buffer.from('--' + boundary);
  const out = { fields: {}, files: [] };
  let p = buf.indexOf(sep);
  if (p < 0) return out;
  p += sep.length;
  while (p < buf.length) {
    if (buf.slice(p, p + 2).toString() === '--') break;
    if (buf.slice(p, p + 2).toString() === '\r\n') p += 2;
    const he = buf.indexOf('\r\n\r\n', p);
    if (he < 0) break;
    const head = buf.slice(p, he).toString('utf8');
    const bodyStart = he + 4;
    const next = buf.indexOf(sep, bodyStart);
    if (next < 0) break;
    let body = buf.slice(bodyStart, next - 2);   // 去掉结尾 CRLF
    const name = (/name="([^"]+)"/.exec(head) || [])[1] || '';
    const fn = (/filename="([^"]*)"/.exec(head) || [])[1];
    if (fn !== undefined) out.files.push({ field: name, filename: fn, data: body });
    else out.fields[name] = body.toString('utf8');
    p = next + sep.length;
  }
  return out;
}

class App {
  constructor() { this.routes = []; this.staticDir = null; this.middleware = []; }
  add(method, pattern, handler) {
    const keys = [];
    const rx = '^' + pattern.replace(/:([A-Za-z0-9_]+)/g, (m, k) => { keys.push(k); return '([^/]+)'; }) + '/?$';
    this.routes.push({ method, rx: new RegExp(rx), keys, handler });
  }
  get(p, h) { this.add('GET', p, h); }
  post(p, h) { this.add('POST', p, h); }
  put(p, h) { this.add('PUT', p, h); }
  delete(p, h) { this.add('DELETE', p, h); }
  use(fn) { this.middleware.push(fn); }
  static(dir) { this.staticDir = dir; }

  async handle(req, res) {
    const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    req.path = decodeURIComponent(u.pathname);
    req.query = Object.fromEntries(u.searchParams.entries());
    req.body = {};

    if (req.method !== 'GET') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks);
      const ct = req.headers['content-type'] || '';
      try {
        if (ct.includes('application/json')) req.body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        else if (ct.includes('multipart/form-data')) {
          const b = (/boundary=(?:"([^"]+)"|([^;]+))/.exec(ct) || [])[1] || (/boundary=(?:"([^"]+)"|([^;]+))/.exec(ct) || [])[2];
          const mp = parseMultipart(raw, b);
          req.body = mp.fields; req.files = mp.files;
        } else if (ct.includes('x-www-form-urlencoded')) req.body = qs.parse(raw.toString('utf8'));
        else req.body = {};
      } catch (e) { req.body = {}; }
    }

    res.json = obj => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    res.send = (txt, type) => { res.writeHead(200, { 'Content-Type': type || MIME['.html'] }); res.end(txt); };

    for (const m of this.middleware) {
      const r = m(req, res);
      if (r === false) return;
      if (r && r.then) await r;
    }

    for (const r of this.routes) {
      const m = r.rx.exec(req.path);
      if (!m || (r.method !== 'ALL' && r.method !== req.method)) continue;
      r.keys.forEach((k, i) => req.params = Object.assign(req.params || {}, { [k]: decodeURIComponent(m[i + 1]) }));
      req.params = req.params || {};
      await r.handler(req, res);
      return;
    }

    if (this.staticDir) {
      let p = path.join(this.staticDir, req.path);
      if (!p.startsWith(path.resolve(this.staticDir))) p = path.join(this.staticDir, 'index.html');
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream' });
        return fs.createReadStream(p).pipe(res);
      }
      const idx = path.join(this.staticDir, 'index.html');
      if (fs.existsSync(idx)) { res.writeHead(200, { 'Content-Type': MIME['.html'] }); return fs.createReadStream(idx).pipe(res); }
    }
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
  }

  listen(port, host, cb) {
    const srv = http.createServer((req, res) => {
      this.handle(req, res).catch(e => {
        if (res.headersSent) return res.end();
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }));
      });
    });
    return srv.listen(port, host, cb);
  }
}

module.exports = { App, MIME, parseMultipart };
