/**
 * Vercel Serverless Function — Gumlet direct-upload ticket issuer.
 *
 * The Gumlet PAT lives ONLY in Vercel environment variables (GUMLET_PAT)
 * and is attached to the Gumlet API request here, server-side. The browser
 * only ever receives a short-lived pre-signed upload URL that points
 * straight at Gumlet's storage — the token is never sent to the client.
 *
 * Flow (see admin.html handleVideoUpload):
 *   1. Browser  -> POST /api/gumlet  { action: 'create-upload' }
 *   2. This fn  -> POST api.gumlet.com/v1/video/assets/upload  (Bearer GUMLET_PAT)
 *   3. Browser  -> PUT  <upload_url>  (file goes directly to Gumlet, any size)
 *   4. Browser  -> Firebase RTDB      (metadata record)
 *
 * Workspace ID: Gumlet requires `workspace_id` on the upload-ticket call and
 * answers 400 "workspace_id is a required parameters." when it is missing.
 * Rather than forcing a manual env var, this function resolves it in order:
 *   1. `workspace_id` explicitly sent by the caller (rarely needed),
 *   2. GUMLET_WORKSPACE_ID env var (explicit override),
 *   3. discovered from the PAT itself via GET /video/workspaces, then cached
 *      for a few minutes per warm function instance.
 */

const GUMLET_API_BASE = 'https://api.gumlet.com/v1';

// Cached so warm invocations don't list workspaces on every upload.
const WORKSPACE_CACHE_TTL_MS = 10 * 60 * 1000;
let workspaceCache = { id: null, name: null, at: 0 };

/**
 * Gumlet errors come in several shapes: a plain string, { message }, or
 * { error: { message } }. Always reduce them to a readable string so the
 * admin page never renders "[object Object]".
 */
function pickMessage(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object') {
    if (typeof value.message === 'string' && value.message.trim()) return value.message.trim();
    if (typeof value.error === 'string' && value.error.trim()) return value.error.trim();
    if (value.error && typeof value.error === 'object') return pickMessage(value.error);
    if (typeof value.detail === 'string' && value.detail.trim()) return value.detail.trim();
  }
  return '';
}

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

/**
 * Resolve the Gumlet video workspace (a.k.a. collection_id / source_id).
 * Returns { id, name, source } on success, or { error, status, workspaces }
 * when it cannot be determined unambiguously.
 */
async function resolveWorkspaceId(token, explicitId) {
  const fromCaller = cleanString(explicitId);
  if (fromCaller) return { id: fromCaller, name: null, source: 'request' };

  const fromEnv = cleanString(process.env.GUMLET_WORKSPACE_ID);
  if (fromEnv) return { id: fromEnv, name: null, source: 'env' };

  if (workspaceCache.id && Date.now() - workspaceCache.at < WORKSPACE_CACHE_TTL_MS) {
    return { id: workspaceCache.id, name: workspaceCache.name, source: 'cache' };
  }

  const upstream = await fetch(`${GUMLET_API_BASE}/video/workspaces?page_size=200`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });

  const data = await upstream.json().catch(() => ({}));

  if (!upstream.ok) {
    return {
      error:
        'تعذر جلب قائمة الـ Workspace من Gumlet تلقائياً' +
        (pickMessage(data) ? ` (${pickMessage(data)})` : '') +
        ' — تأكد أن التوكن GUMLET_PAT يملك صلاحية Video Admin، أو اضبط GUMLET_WORKSPACE_ID يدوياً على Vercel',
      status: upstream.status === 401 || upstream.status === 403 ? 500 : 502,
    };
  }

  const rawList = Array.isArray(data.all_sources) ? data.all_sources : [];
  const seen = new Set();
  const workspaces = [];
  for (const item of rawList) {
    if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    workspaces.push({
      id: item.id,
      name: typeof item.name === 'string' ? item.name : '',
      type: typeof item.type === 'string' ? item.type : '',
    });
  }

  if (workspaces.length === 0) {
    return {
      error:
        'لم يُعثر على أي Workspace مرتبط بتوكن Gumlet — أنشئ Workspace من لوحة Gumlet أو اضبط GUMLET_WORKSPACE_ID على Vercel',
      status: 500,
    };
  }

  // Optional disambiguation for accounts that own several workspaces:
  // GUMLET_WORKSPACE_NAME may hold the workspace name OR its id.
  const wanted = cleanString(process.env.GUMLET_WORKSPACE_NAME).toLowerCase();
  let chosen = null;
  if (wanted) {
    chosen = workspaces.find((w) => w.id.toLowerCase() === wanted) ||
      workspaces.find((w) => w.name.toLowerCase() === wanted) || null;
    if (!chosen) {
      return {
        error:
          `لا يوجد Workspace بالاسم "${cleanString(process.env.GUMLET_WORKSPACE_NAME)}" — ` +
          'المتاح: ' + workspaces.map((w) => w.name || w.id).join(' / '),
        status: 500,
      };
    }
  } else if (workspaces.length === 1) {
    chosen = workspaces[0];
  } else {
    // More than one workspace and no preferred name: never guess, because a
    // silent wrong choice hides uploads in a workspace the admin never sees.
    return {
      error:
        'الحساب مرتبط بأكثر من Workspace، حدّد أياً منها بضبط متغير GUMLET_WORKSPACE_ID على Vercel. ' +
        'المتاح: ' + workspaces.map((w) => `${w.name || '(بدون اسم)'} [${w.id}]`).join(' / '),
      status: 409,
      workspaces,
    };
  }

  workspaceCache = { id: chosen.id, name: chosen.name || null, at: Date.now() };
  return { id: chosen.id, name: chosen.name || null, source: 'discovered' };
}

module.exports = async function handler(req, res) {
  // Same-origin guard: only the platform's own pages may request tickets.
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

  // cleanString, not a truthiness check: a whitespace-only value is just as
  // unusable as an unset one, and "not configured" must cover both.
  const token = cleanString(process.env.GUMLET_PAT);
  if (!token) {
    // The variable exists on Vercel with an empty value, so "not configured"
    // was misleading. Name the real causes (unset OR empty) and the fix, and
    // tag it so the admin page can tell a local-dev miss from a prod one.
    return res.status(500).json({
      code: 'GUMLET_PAT_MISSING',
      error:
        'GUMLET_PAT مش متظبط في متغيرات بيئة Vercel (أو موجود بقيمة فاضية) — ' +
        'حدّث المتغير في Project Settings ← Environment Variables ثم اعمل Redeploy. ' +
        'لو بتجرب محليًا: شغّل `npm run dev` مع GUMLET_PAT في البيئة أو في ملف .env',
    });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const action = String(body.action || 'create-upload');

  // Read-only helper: lets the admin check which workspace is resolved
  // without creating an asset (used for diagnostics after configuration).
  if (action === 'workspace') {
    try {
      const workspace = await resolveWorkspaceId(token, body.workspace_id);
      if (workspace.error) {
        return res.status(workspace.status || 500).json({
          error: workspace.error,
          workspaces: workspace.workspaces || null,
        });
      }
      return res.status(200).json({
        workspace_id: workspace.id,
        workspace_name: workspace.name,
        source: workspace.source,
      });
    } catch (err) {
      return res.status(502).json({ error: 'Could not reach the Gumlet API' });
    }
  }

  if (action !== 'create-upload') {
    return res.status(400).json({ error: 'Unknown action' });
  }

  try {
    // Gumlet rejects the ticket request without a workspace_id, so resolve
    // one (explicit -> env -> auto-discovered from the PAT) before calling.
    const workspace = await resolveWorkspaceId(token, body.workspace_id);
    if (workspace.error) {
      return res.status(workspace.status || 500).json({
        error: workspace.error,
        workspaces: workspace.workspaces || null,
      });
    }

    // Create a direct-upload asset: Gumlet answers with a pre-signed
    // upload_url (valid ~1 hour) plus the asset_id for later status checks.
    const payload = {
      workspace_id: String(workspace.id),
      format: body.format === 'MP4' ? 'MP4' : 'ABR',
    };
    if (body.title) {
      payload.title = String(body.title).slice(0, 300);
    }

    const upstream = await fetch(`${GUMLET_API_BASE}/video/assets/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await upstream.json().catch(() => ({}));

    if (!upstream.ok) {
      // Relay Gumlet's own message as a readable string (never an object).
      const msg =
        pickMessage(data.message) ||
        pickMessage(data.error) ||
        pickMessage(data) ||
        `Gumlet rejected the upload request (HTTP ${upstream.status})`;
      const hint = /workspace|collection/i.test(msg)
        ? ' — تعذر تحديد الـ Workspace تلقائياً، اضبط GUMLET_WORKSPACE_ID على Vercel بقيمة الـ Workspace ID'
        : '';
      return res.status(upstream.status).json({
        error: msg + hint,
        gumlet: data,
      });
    }

    const output = data.output && typeof data.output === 'object' ? data.output : {};
    return res.status(200).json({
      asset_id: data.asset_id || null,
      upload_url: data.upload_url || null,
      playback_url: output.playback_url || data.playback_url || null,
      status_url: data.status_url || null,
      workspace_id: payload.workspace_id,
    });
  } catch (err) {
    return res.status(502).json({ error: 'Could not reach the Gumlet API' });
  }
};
