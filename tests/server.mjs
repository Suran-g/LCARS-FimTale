/**
 * Minimal static file server for the browser tests.
 *
 * The site has no application build step, so the tests exercise the repository
 * exactly as a static host would. This server only listens on loopback, refuses
 * dotfiles and node_modules, and never generates directory listings.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 4173;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8'
};

function isForbidden(relativePath) {
  return relativePath.split('/').some((segment) => segment.startsWith('.') || segment === 'node_modules');
}

// GitHub Pages project sites are served under /<repository>/. The browser
// tests use that base so absolute 404 recovery links can be exercised exactly
// as they behave in production.
const PROJECT_BASE = '/LCARS-FimTale';

function resolveRequestPath(requestUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(requestUrl, 'http://localhost').pathname);
  } catch {
    return null;
  }

  const isProjectBase = pathname === PROJECT_BASE || pathname.startsWith(PROJECT_BASE + '/');
  const withoutBase = isProjectBase ? pathname.slice(PROJECT_BASE.length) : pathname;
  const relative = withoutBase.replace(/^\/+/, '');
  if (relative && isForbidden(relative)) {
    return null;
  }

  let filePath = path.resolve(ROOT, relative);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    return null;
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }

  return { filePath, isProjectBase };
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  const resolved = resolveRequestPath(req.url || '/');
  const filePath = resolved && resolved.filePath;
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    // Mirror GitHub Pages' project-site 404 behaviour: serve 404.html for a
    // missing nested path so its absolute base-path links are testable.
    if (resolved && resolved.isProjectBase) {
      const notFound = path.join(ROOT, '404.html');
      const body = fs.readFileSync(notFound);
      res.writeHead(404, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': body.length,
        'X-Content-Type-Options': 'nosniff'
      });
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(body);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const stat = fs.statSync(filePath);
  const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`Static test server: http://${HOST}:${PORT} (root: ${ROOT})`);
});
