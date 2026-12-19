// Serves frontend/dist like Vercel does: security headers from vercel.json
// (CSP included — so tests run under the real policy), the /api rewrite to
// the API server, and vercel.json's host-based redirects/rewrites — so the
// three apps run on their own addresses exactly as in production:
//   www.dine-verse.com      → localhost:PORT
//   business.dine-verse.com → business.localhost:PORT
//   rider.dine-verse.com    → rider.localhost:PORT
// The CSP's connect-src gets the local test API origin added, nothing else.
// usage: node serve.js <port> <apiOrigin>
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const [,, port, apiOrigin] = process.argv;
const DIST = path.join(__dirname, '..', 'frontend', 'dist');
const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'frontend', 'vercel.json'), 'utf8'));
const headers = {};
for (const block of vercel.headers || []) {
  if (block.source !== '/(.*)' && block.source !== '/:path*') continue;
  for (const h of block.headers) headers[h.key] = h.value;
}
const wsOrigin = apiOrigin.replace(/^http/, 'ws');
if (headers['Content-Security-Policy']) {
  headers['Content-Security-Policy'] = headers['Content-Security-Policy']
    .replace('connect-src', `connect-src ${apiOrigin} ${wsOrigin}`);
}
delete headers['Strict-Transport-Security']; // http://localhost

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain', '.xml': 'application/xml' };

const api = new URL(apiOrigin);

// ── vercel.json routing ───────────────────────────────────────────────────
// Production host ↔ local host
const PROD_HOST = { localhost: 'www.dine-verse.com', business: 'business.dine-verse.com', rider: 'rider.dine-verse.com' };
const prodHost = (hostHeader = '') => PROD_HOST[hostHeader.split(':')[0].split('.')[0]] || 'www.dine-verse.com';
const localOrigin = (prodOrigin) => {
  const h = new URL(prodOrigin).hostname;
  const sub = h.startsWith('business.') ? 'business.' : h.startsWith('rider.') ? 'rider.' : '';
  return `http://${sub}localhost:${port}`;
};
// Vercel path patterns: "/x/:name*" (also matches "/x"), ":name", "(.*)"
function compile(source) {
  const names = [];
  let re = '';
  for (const part of source.split(/(?=\/)/)) {
    let m;
    if ((m = part.match(/^\/:(\w+)\*$/))) { names.push(m[1]); re += '(?:/(.*))?'; }
    else if ((m = part.match(/^\/:(\w+)$/))) { names.push(m[1]); re += '/([^/]+)'; }
    else if (part === '/(.*)') { names.push('1'); re += '/(.*)'; }
    else re += part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return { regex: new RegExp(`^${re || '/'}$`), names };
}
function match(rule, pathname, host) {
  if (rule.has && !rule.has.every((h) => h.type === 'host' && h.value === host)) return null;
  const { regex, names } = compile(rule.source);
  const m = pathname.match(regex);
  if (!m) return null;
  let dest = rule.destination;
  names.forEach((n, i) => {
    const v = m[i + 1] || '';
    dest = dest.replace(n === '1' ? '$1' : `:${n}*`, v).replace(n === '1' ? '$1' : `:${n}`, v);
  });
  return dest.replace(/\/+$/, '') || '/';
}
const redirectFor = (pathname, host) => {
  for (const r of vercel.redirects || []) {
    const dest = match(r, pathname, host);
    if (dest) return dest.startsWith('http') ? dest.replace(/^https:\/\/[^/]+/, (o) => localOrigin(o)) : dest;
  }
  return null;
};
const rewriteFor = (pathname, host) => {
  for (const r of vercel.rewrites || []) {
    if (r.source.startsWith('/api/')) continue;
    const dest = match(r, pathname, host);
    if (dest) return dest;
  }
  return '/customer.html';
};

http.createServer((req, res) => {
  // Like vercel.json's rewrite: /api/* → the API server (same origin for the browser)
  if (req.url.startsWith('/api/')) {
    const upstream = http.request(
      { host: api.hostname, port: api.port, path: req.url, method: req.method, headers: { ...req.headers, host: api.host } },
      (up) => { res.writeHead(up.statusCode, up.headers); up.pipe(res); }
    );
    upstream.on('error', () => { res.writeHead(502); res.end('upstream down'); });
    req.pipe(upstream);
    return;
  }
  // Vercel Analytics / Speed Insights only exist on Vercel's edge
  if (req.url.startsWith('/_vercel/')) {
    res.writeHead(200, { ...headers, 'Content-Type': 'text/javascript' });
    res.end('');
    return;
  }
  const url = new URL(req.url, 'http://x');
  const urlPath = decodeURIComponent(url.pathname);
  const host = prodHost(req.headers.host);
  // Redirects run before the filesystem (as on Vercel)
  const to = redirectFor(urlPath, host);
  if (to) {
    res.writeHead(307, { ...headers, Location: `${to}${url.search}` });
    res.end();
    return;
  }
  let file = path.join(DIST, urlPath);
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(DIST, rewriteFor(urlPath, host)); // the app for this address
  }
  // A missing file is a 404 for that request, never a crash of the whole server
  if (!fs.existsSync(file)) {
    res.writeHead(404, headers);
    res.end('not found');
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}).listen(Number(port), () => console.log(`static on ${port}`));
