// HTTP helpers: JSON, bounded bodies, contained static files with a strict CSP.
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
};

export const httpError = (status, message) => Object.assign(new Error(message), { status });

export function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(data), ...headers });
  res.end(data);
}

export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(httpError(413, 'body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function readJson(req, limit = 1024 * 1024) {
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) throw httpError(415, 'expected_json');
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try { return JSON.parse(body.toString('utf8')); } catch { throw httpError(400, 'invalid_json'); }
}

const CSP = "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; worker-src 'self'; manifest-src 'self'; object-src 'self'; frame-src 'self'";

export function serveStatic(res, root, urlPath) {
  const base = path.resolve(root);
  let rel;
  try { rel = decodeURIComponent(urlPath).replace(/^\/+/, '') || 'index.html'; } catch { return sendJson(res, 400, { error: 'bad_path' }); }
  const full = path.resolve(base, rel);
  if (full !== base && !full.startsWith(base + path.sep)) return sendJson(res, 404, { error: 'not_found' });
  let stat;
  try { stat = statSync(full); } catch { stat = null; }
  // Unknown paths without an extension are app routes: serve the shell.
  if (!stat?.isFile()) {
    if (path.extname(rel)) return sendJson(res, 404, { error: 'not_found' });
    return serveStatic(res, root, '/index.html');
  }
  const ext = path.extname(full).toLowerCase();
  const headers = { 'content-type': MIME[ext] ?? 'application/octet-stream', 'content-length': stat.size, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' };
  if (ext === '.html') Object.assign(headers, { 'content-security-policy': CSP, 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
  if (path.basename(full) === 'sw.js') headers['service-worker-allowed'] = '/';
  res.writeHead(200, headers);
  createReadStream(full).pipe(res);
}

// Accented and Arabic names need the filename* form; the plain one is the fallback without accents.
export function disposition(kind, filename) {
  const plain = String(filename).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${kind}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
}

export function sendFile(res, file, { filename, contentType, inline = true }) {
  let stat;
  try { stat = statSync(file); } catch { return sendJson(res, 404, { error: 'not_found' }); }
  res.writeHead(200, {
    'content-type': contentType, 'content-length': stat.size, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
    'content-disposition': disposition(inline ? 'inline' : 'attachment', filename ?? 'file'),
  });
  createReadStream(file).pipe(res);
}
