#!/usr/bin/env node
/**
 * Local dev server: serves the static pages and mounts the Vercel functions in
 * api/ at their production paths (e.g. /api/cover -> api/cover.js).
 *
 * Vercel does this for you in production; `python3 -m http.server` does not,
 * which makes the upload buttons look broken locally. This keeps the local
 * preview honest:
 *
 *   node scripts/dev-server.js            # http://localhost:8080
 *   PORT=3000 node scripts/dev-server.js
 *
 * Secrets are read from the environment (or a local .env file), exactly like
 * Vercel's environment variables:
 *
 *   IMGBB_API_KEY=... GUMLET_PAT=... node scripts/dev-server.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 8080);
const MAX_BODY = 4.5 * 1024 * 1024; // Vercel's serverless body limit

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.css': 'text/css; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

/** Load a simple KEY=VALUE .env file when present (never overwrites real env). */
function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    if (process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

/** Collect the raw request body (the api functions parse it themselves). */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Minimal res.status().json() shim, matching the Vercel helper the api uses. */
function decorate(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    const body = JSON.stringify(obj);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', Buffer.byteLength(body));
    res.end(body);
    return res;
  };
  res.send = (body) => {
    res.end(body);
    return res;
  };
  return res;
}

function sendJson(res, code, obj) {
  decorate(res).status(code).json(obj);
}

const server = http.createServer(async (req, res) => {
  decorate(res);
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  // ---- api/* -> the Vercel function of the same name -------------------
  const apiMatch = /^\/api\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
  if (apiMatch) {
    const fnPath = path.join(ROOT, 'api', `${apiMatch[1]}.js`);
    if (!fs.existsSync(fnPath)) {
      sendJson(res, 404, { error: `No API function named ${apiMatch[1]}` });
      return;
    }
    try {
      const raw = await readBody(req);
      const contentType = String(req.headers['content-type'] || '');
      // NOTE: don't spread an IncomingMessage — its headers/method live on the
      // prototype, so `{...req}` drops them. Attach fields to req itself.
      const parsedReq = req;
      parsedReq.query = Object.fromEntries(url.searchParams);
      if (contentType.includes('application/json')) {
        try {
          parsedReq.body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        } catch (_) {
          parsedReq.body = {};
        }
      } else {
        // multipart stays raw so /api/cover can stream-parse it; a tiny
        // readable stand-in also keeps `req` usable as an async iterator.
        parsedReq.body = raw;
        parsedReq[Symbol.asyncIterator] = async function* iterate() {
          if (raw.length) yield raw;
        };
      }
      delete require.cache[fnPath];
      const handler = require(fnPath);
      await handler(parsedReq, res);
    } catch (err) {
      console.error(`[api/${apiMatch[1]}]`, err);
      if (!res.writableEnded) {
        sendJson(res, 500, { error: 'Function crashed — see the dev server log' });
      }
    }
    return;
  }

  // ---- static files -----------------------------------------------------
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const filePath = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('404 Not Found');
    return;
  }
  res.setHeader('Content-Type', MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream');
  fs.createReadStream(filePath).pipe(res);
});

loadDotEnv();
server.listen(PORT, '0.0.0.0', () => {
  const missing = ['IMGBB_API_KEY', 'GUMLET_PAT', 'FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_DATABASE_URL']
      .filter((k) => !process.env[k]);
  console.log(`Serving ${ROOT}`);
  console.log(`  http://localhost:${PORT}/index.html    (student)`);
  console.log(`  http://localhost:${PORT}/admin.html    (admin)`);
  console.log(`  http://localhost:${PORT}/api/cover     (imgbb covers)`);
  console.log(`  http://localhost:${PORT}/api/center-code-login (center-code auth)`);

  // Be explicit, because this is the #1 confusing symptom: the local server
  // cannot read Vercel's environment variables, so the admin's "test the
  // connection" button answers "not configured" while production is fine.
  if (missing.length) {
    console.log('');
    console.log(`⚠  ${missing.join(', ')}: مش موجود في بيئة هذا السيرفر.`);
    console.log('   متغيرات Vercel مش بتتنقل تلقائيًا للمعاينة المحلية — لو الأزرار بترجع');
    console.log('   "not configured (HTTP 500)" وانت على localhost، دي السبب مش إعدادات Vercel.');
    console.log('   الحل: شغّل السيرفر بالمفاتيح:');
    console.log(`     ${missing.map((k) => `${k}=...`).join(' ')} npm run dev`);
    console.log('   أو حطهم في ملف .env في جذر المشروع (مش بيتعمله commit).');
  } else {
    console.log('');
    console.log('✓ IMGBB_API_KEY و GUMLET_PAT موجودين — الرفع هيشتغل محليًا.');
  }
});
