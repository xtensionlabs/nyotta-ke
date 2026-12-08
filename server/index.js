/* Standalone server: serves the website AND the API with no framework and no dependencies.
   Use this on any Node host (HostAfrica Node app, a VPS, etc.). On Netlify it is not used;
   Netlify runs the functions in /netlify/functions instead. Both call the same core handlers.

   Run:  node server/index.js        (PORT defaults to 3000)
   Config comes from real environment variables, or from a local .env file if present. */

import http from 'node:http';
import { promises as fs, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApply, handleStatus, handleCallback, handleAdminList } from './core/handlers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'public');

/* Minimal .env loader (does not override variables already set by the host) */
const envFile = path.join(root, '.env');
if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
        if (!m || line.trim().startsWith('#')) continue;
        const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
        if (process.env[m[1]] === undefined) process.env[m[1]] = value;
    }
}

const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2'
};

const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY'
};

function send(res, status, body, headers = {}) {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
}

const sendJson = (res, status, body) =>
    send(res, status, JSON.stringify(body), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });

function readBody(req, limit = 20000) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', c => {
            size += c.length;
            if (size > limit) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); return; }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function clientIp(req) {
    // Behind a proxy (most hosts) the real address is the first entry of X-Forwarded-For
    const fwd = req.headers['x-forwarded-for'];
    return (fwd ? String(fwd).split(',')[0].trim() : req.socket.remoteAddress) || '';
}

const ROUTES = {
    'POST /api/apply': handleApply,
    'GET /api/status': handleStatus,
    'GET /api/admin/applications': handleAdminList,
    'POST /api/stk-callback': handleCallback,
    // Same path Netlify uses, so the Safaricom callback URL does not have to change if you move host
    'POST /.netlify/functions/stk-callback': handleCallback
};

async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' });
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(publicDir, rel));
    // Only ever serve files inside /public (blocks ../ tricks, .env, server code, data)
    if (!file.startsWith(publicDir + path.sep)) return send(res, 404, 'Not found');
    const type = TYPES[path.extname(file).toLowerCase()];
    if (!type) return send(res, 404, 'Not found');
    try {
        const data = await fs.readFile(file);
        send(res, 200, req.method === 'HEAD' ? '' : data, { 'Content-Type': type, 'Cache-Control': 'public, max-age=300' });
    } catch {
        send(res, 404, 'Not found');
    }
}

const server = http.createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://localhost');
        const handler = ROUTES[`${req.method} ${url.pathname}`];

        if (!handler) {
            if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return sendJson(res, 404, { error: 'Not found.' });
            return serveStatic(req, res, url.pathname);
        }

        let body = null;
        if (req.method === 'POST') {
            const text = await readBody(req);
            try { body = text ? JSON.parse(text) : null; } catch { return sendJson(res, 400, { error: 'Invalid JSON.' }); }
        }

        const result = await handler({
            body,
            query: Object.fromEntries(url.searchParams),
            headers: req.headers,
            ip: clientIp(req)
        });
        sendJson(res, result.status, result.body);
    } catch (err) {
        if (err && err.code === 413) return sendJson(res, 413, { error: 'Request too large.' });
        console.error('[server] Unhandled error:', err && err.message);
        sendJson(res, 500, { error: 'Something went wrong.' });
    }
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`Hela Loan running on port ${port}`));
