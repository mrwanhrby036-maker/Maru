/**
 * Vercel Serverless Function — lecture cover upload via imgbb.
 *
 * The imgbb API key lives ONLY in Vercel environment variables (IMGBB_API_KEY).
 * The browser never sees it: the file is posted to this function, which
 * forwards it to imgbb's `upload` endpoint with the key attached server-side,
 * and answers with the hosted cover URL only.
 *
 * Flow (see admin.html uploadCoverImage):
 *   1. Browser -> POST /api/cover  (multipart/form-data, field "file")
 *   2. This fn -> POST https://api.imgbb.com/1/upload?key=IMGBB_API_KEY
 *   3. Browser <- { url, thumb_url, display_url, delete_url, id }
 *   4. Browser saves `url` (or `thumb_url`) on the video record as `coverUrl`.
 *
 * Why a proxy instead of calling imgbb from the browser:
 *   - the key would be readable by anyone who opens the page,
 *   - imgbb is called from one trusted origin (no CORS surprises),
 *   - uploads can be validated (type / size) before they leave the platform.
 */

const IMGBB_UPLOAD_URL = 'https://api.imgbb.com/1/upload';

// imgbb accepts up to 32 MB per image, but a Vercel serverless function only
// receives 4.5 MB of request body, so covers are capped at 4 MB (plenty for a
// 1280x720 JPEG and fast to load on mobile data).
const MAX_BYTES = 4 * 1024 * 1024;

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/**
 * imgbb errors arrive as { error: { message } } or { status_txt }.
 * Reduce them to a readable string so the admin page never renders
 * "[object Object]".
 */
function pickMessage(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object') {
    if (typeof value.message === 'string' && value.message.trim()) return value.message.trim();
    if (typeof value.error === 'string' && value.error.trim()) return value.error.trim();
    if (value.error && typeof value.error === 'object') return pickMessage(value.error);
    if (typeof value.status_txt === 'string' && value.status_txt.trim()) return value.status_txt.trim();
  }
  return '';
}

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

/**
 * Vercel parses `multipart/form-data` into req.body when the body is small,
 * but the default body parser is disabled for multipart in some runtimes.
 * Accept both shapes: a Buffer/string of the raw body, or a parsed object.
 */
async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'binary');
  if (req.body) return null; // already parsed by the platform -> unusable here
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/**
 * Minimal multipart/form-data reader: finds the first part whose
 * Content-Disposition names `field`, and returns its bytes + content type.
 * Covers exactly what an <input type="file"> form posts — no dependencies.
 */
function extractFilePart(buffer, boundary, field) {
  if (!buffer || !boundary) return null;
  const delimiter = Buffer.from(`--${boundary}`);
  let cursor = buffer.indexOf(delimiter);
  while (cursor !== -1) {
    const partStart = cursor + delimiter.length;
    const next = buffer.indexOf(delimiter, partStart);
    if (next === -1) break;
    const part = buffer.subarray(partStart, next);

    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headers = part.subarray(0, headerEnd).toString('utf8');
      const nameMatch = /name="([^"]*)"/i.exec(headers);
      if (nameMatch && nameMatch[1] === field) {
        const typeMatch = /content-type:\s*([^\r\n]+)/i.exec(headers);
        const filenameMatch = /filename="([^"]*)"/i.exec(headers);
        // Strip the trailing CRLF that precedes the next boundary.
        let data = part.subarray(headerEnd + 4);
        if (data.length >= 2 && data[data.length - 2] === 13 && data[data.length - 1] === 10) {
          data = data.subarray(0, data.length - 2);
        }
        return {
          data,
          mime: typeMatch ? typeMatch[1].trim().toLowerCase() : '',
          filename: filenameMatch ? filenameMatch[1] : '',
        };
      }
    }
    cursor = next;
  }
  return null;
}

/** Turn an uploaded file into the base64 string imgbb expects. */
function toBase64(buffer) {
  return Buffer.from(buffer).toString('base64');
}

module.exports = async function handler(req, res) {
  // Same-origin guard: only the platform's own pages may upload covers.
  const origin = req.headers.origin;
  if (origin) {
    let originHost = null;
    try {
      originHost = new URL(origin).host;
    } catch (_) {
      originHost = null;
    }
    if (!originHost || originHost !== req.headers.host) {
      return res.status(403).json({ error: 'Cross-origin requests are not allowed' });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = cleanString(process.env.IMGBB_API_KEY);
  if (!apiKey) {
    return res.status(500).json({
      code: 'IMGBB_API_KEY_MISSING',
      error:
        'IMGBB_API_KEY مش متظبط في متغيرات بيئة Vercel (أو موجود بقيمة فاضية) — ' +
        'أضف/حدّث مفتاح imgbb من Project Settings ← Environment Variables ثم اعمل Redeploy. ' +
        'لو بتجرب محليًا: شغّل `npm run dev` مع IMGBB_API_KEY في البيئة أو في ملف .env',
    });
  }

  try {
    const contentType = String(req.headers['content-type'] || '');

    let imageBuffer = null;
    let mime = '';
    let filename = '';

    if (contentType.includes('application/json')) {
      // Alternate shape for small covers: { image: "<base64 or data URL>", name }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const raw = cleanString(body.image);
      if (!raw) {
        return res.status(400).json({ error: 'No image received' });
      }
      const dataUrlMatch = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(raw);
      imageBuffer = Buffer.from(dataUrlMatch ? dataUrlMatch[2] : raw, 'base64');
      mime = dataUrlMatch ? dataUrlMatch[1].toLowerCase() : '';
      filename = cleanString(body.name);
    } else if (contentType.includes('multipart/form-data')) {
      const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
      const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2]).trim() : '';
      const rawBody = await readRawBody(req);
      const part = extractFilePart(rawBody, boundary, 'file');
      if (!part) {
        return res.status(400).json({ error: 'No image received (multipart field "file")' });
      }
      imageBuffer = part.data;
      mime = part.mime;
      filename = part.filename;
    } else {
      return res.status(415).json({
        error: 'Send the cover as multipart/form-data (field "file") or JSON { image: base64 }',
      });
    }

    if (!imageBuffer || imageBuffer.length === 0) {
      return res.status(400).json({ error: 'The uploaded image is empty' });
    }
    if (imageBuffer.length > MAX_BYTES) {
      return res.status(413).json({ error: 'حجم صورة الغلاف أكبر من 4 ميجابايت — اختر صورة أصغر' });
    }
    // Some browsers send "image/*" or an empty type for drag-dropped files;
    // only reject when a concrete, non-image type is declared.
    if (mime && mime !== 'image/*' && !mime.startsWith('image/')) {
      return res.status(415).json({ error: 'الملف المرفوع ليس صورة' });
    }
    if (mime && !ALLOWED_MIME.includes(mime) && mime !== 'image/*') {
      return res.status(415).json({ error: 'صيغة الصورة غير مدعومة — استخدم JPG أو PNG أو WEBP أو GIF' });
    }

    // imgbb wants form-urlencoded params; `image` may be base64 or a URL.
    const form = new URLSearchParams();
    form.set('image', toBase64(imageBuffer));
    const title = cleanString(filename).replace(/\.[^.]+$/, '').slice(0, 64) || 'lecture-cover';
    form.set('name', title);

    // Abort a hung imgbb call after 20s so the function answers with a readable
    // 502 instead of sitting until Vercel kills it with a 504.
    const upstream = await fetch(`${IMGBB_UPLOAD_URL}?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(20 * 1000)
        : undefined,
    });

    const data = await upstream.json().catch(() => ({}));

    if (!upstream.ok || !data || data.success === false) {
      const msg =
        pickMessage(data) ||
        pickMessage(data.error) ||
        `imgbb rejected the upload (HTTP ${upstream.status})`;
      // An invalid key is the one error the admin can actually act on, and the
      // project ships with a placeholder value, so spell out the fix.
      const hint = /invalid.*(api )?key|key.*invalid/i.test(msg)
        ? ' — قيمة IMGBB_API_KEY على Vercel غلط أو لسه placeholder: افتح imgbb.com ← API، انسخ المفتاح، ' +
          'وحدّث المتغير IMGBB_API_KEY في Project Settings ← Environment Variables ثم أعد النشر (Redeploy)'
        : '';
      return res.status(upstream.status && upstream.status >= 400 ? upstream.status : 502).json({
        error: msg + hint,
        imgbb: data,
      });
    }

    const image = data.data && typeof data.data === 'object' ? data.data : {};
    return res.status(200).json({
      url: image.url || image.display_url || null,
      display_url: image.display_url || image.url || null,
      thumb_url: image.thumb && image.thumb.url ? image.thumb.url : null,
      medium_url: image.medium && image.medium.url ? image.medium.url : null,
      delete_url: image.delete_url || null,
      id: image.id || null,
      width: image.width || null,
      height: image.height || null,
      size: image.size || null,
    });
  } catch (err) {
    return res.status(502).json({
      error: 'Could not reach the imgbb API — تحقق من الاتصال بالإنترنت أو من صلاحية IMGBB_API_KEY',
    });
  }
};
