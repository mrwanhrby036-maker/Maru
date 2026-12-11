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
 */

const GUMLET_API_BASE = 'https://api.gumlet.com/v1';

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

  const token = process.env.GUMLET_PAT;
  if (!token) {
    return res.status(500).json({
      error: 'GUMLET_PAT is not configured in Vercel environment variables',
    });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const action = String(body.action || 'create-upload');

  if (action !== 'create-upload') {
    return res.status(400).json({ error: 'Unknown action' });
  }

  // Create a direct-upload asset: Gumlet answers with a pre-signed
  // upload_url (valid ~1 hour) plus the asset_id for later status checks.
  const payload = { format: body.format === 'MP4' ? 'MP4' : 'ABR' };
  const workspaceId = body.workspace_id || process.env.GUMLET_WORKSPACE_ID;
  if (workspaceId) {
    payload.workspace_id = String(workspaceId);
  }
  if (body.title) {
    payload.title = String(body.title).slice(0, 300);
  }

  try {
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
      // Relay Gumlet's own message so the admin sees the real reason.
      return res.status(upstream.status).json({
        error: data.message || data.error || 'Gumlet rejected the upload request',
        gumlet: data,
      });
    }

    const output = data.output && typeof data.output === 'object' ? data.output : {};
    return res.status(200).json({
      asset_id: data.asset_id || null,
      upload_url: data.upload_url || null,
      playback_url: output.playback_url || data.playback_url || null,
      status_url: data.status_url || null,
    });
  } catch (err) {
    return res.status(502).json({ error: 'Could not reach the Gumlet API' });
  }
};
