/**
 * Unit tests for api/gumlet.js — the Gumlet upload-ticket function.
 *
 * These tests never touch the network: global.fetch is replaced with a stub
 * that mimics Gumlet's documented responses. They cover the regression that
 * produced "workspace_id is a required parameters." (HTTP 400) from the
 * admin upload form, plus the guard rails around it.
 *
 * Run: npx mocha tests/api-gumlet.test.js
 */

const assert = require('assert');

const HANDLER_PATH = require.resolve('../api/gumlet.js');

function makeRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
  };
}

function makeReq(body, overrides = {}) {
  return {
    method: 'POST',
    headers: { host: 'abu-radi.vercel.app' },
    body,
    ...overrides,
  };
}

/** Load a fresh copy of the handler so its module-level cache is reset. */
function freshHandler() {
  delete require.cache[HANDLER_PATH];
  return require(HANDLER_PATH);
}

const WORKSPACE_LIST = { all_sources: [{ id: 'AAA111', name: 'Main' }] };

function stubFetch({ list = WORKSPACE_LIST, upload, onUpload } = {}) {
  global.fetch = async (url, opts) => {
    if (String(url).includes('/video/workspaces')) {
      return { ok: true, status: 200, json: async () => list };
    }
    if (String(url).includes('/video/assets/upload')) {
      if (onUpload) onUpload(JSON.parse(opts.body));
      return upload || {
        ok: true,
        status: 200,
        json: async () => ({
          asset_id: 'asset-1',
          upload_url: 'https://upload.example/x',
          output: { playback_url: 'https://play.example/asset-1' },
        }),
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

describe('api/gumlet', () => {
  const savedEnv = { ...process.env };
  const realFetch = global.fetch;

  beforeEach(() => {
    process.env.GUMLET_PAT = 'test-token';
    delete process.env.GUMLET_WORKSPACE_ID;
    delete process.env.GUMLET_WORKSPACE_NAME;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    global.fetch = realFetch;
  });

  it('rejects cross-origin callers', async () => {
    const handler = freshHandler();
    const res = makeRes();
    await handler(makeReq({ action: 'workspace' }, {
      headers: { host: 'abu-radi.vercel.app', origin: 'https://evil.example' },
    }), res);
    assert.strictEqual(res.statusCode, 403);
  });

  it('rejects non-POST methods', async () => {
    const handler = freshHandler();
    const res = makeRes();
    await handler(makeReq({}, { method: 'GET' }), res);
    assert.strictEqual(res.statusCode, 405);
  });

  it('reports a missing GUMLET_PAT clearly', async () => {
    delete process.env.GUMLET_PAT;
    const handler = freshHandler();
    const res = makeRes();
    await handler(makeReq({ action: 'workspace' }), res);
    assert.strictEqual(res.statusCode, 500);
    assert.match(res.body.error, /GUMLET_PAT/);
  });

  // The variable exists on Vercel with an empty value, which the old message
  // reported as "not configured" and sent the admin hunting the wrong thing.
  it('treats an empty GUMLET_PAT as missing and tags the response', async () => {
    process.env.GUMLET_PAT = '   ';
    const handler = freshHandler();
    const res = makeRes();
    await handler(makeReq({ action: 'workspace' }), res);
    assert.strictEqual(res.statusCode, 500);
    assert.strictEqual(res.body.code, 'GUMLET_PAT_MISSING');
    assert.match(res.body.error, /Redeploy/);
    assert.match(res.body.error, /متغيرات بيئة Vercel/);
  });

  it('discovers the workspace from the token when no env var is set', async () => {
    const handler = freshHandler();
    let sent = null;
    stubFetch({ onUpload: (p) => { sent = p; } });

    const res = makeRes();
    await handler(makeReq({ action: 'create-upload', title: 'محاضرة 1' }), res);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(sent.workspace_id, 'AAA111'); // the 400-regression check
    assert.strictEqual(sent.format, 'ABR');
    assert.strictEqual(sent.title, 'محاضرة 1');
    assert.strictEqual(res.body.asset_id, 'asset-1');
    assert.strictEqual(res.body.upload_url, 'https://upload.example/x');
  });

  it('prefers GUMLET_WORKSPACE_ID over discovery', async () => {
    process.env.GUMLET_WORKSPACE_ID = 'ENV999';
    const handler = freshHandler();
    let sent = null;
    global.fetch = async (url, opts) => {
      assert.ok(!String(url).includes('/video/workspaces'), 'must not list workspaces');
      sent = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ asset_id: 'a', upload_url: 'u' }) };
    };

    const res = makeRes();
    await handler(makeReq({ action: 'create-upload' }), res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(sent.workspace_id, 'ENV999');
  });

  it('asks the admin to choose when the account owns several workspaces', async () => {
    const handler = freshHandler();
    stubFetch({ list: { all_sources: [{ id: 'W1', name: 'A' }, { id: 'W2', name: 'B' }] } });

    const res = makeRes();
    await handler(makeReq({ action: 'create-upload' }), res);
    assert.strictEqual(res.statusCode, 409);
    assert.match(res.body.error, /GUMLET_WORKSPACE_ID/);
    assert.match(res.body.error, /W1/);
    assert.match(res.body.error, /W2/);
  });

  it('honours GUMLET_WORKSPACE_NAME to pick among several workspaces', async () => {
    process.env.GUMLET_WORKSPACE_NAME = 'B';
    const handler = freshHandler();
    let sent = null;
    stubFetch({
      list: { all_sources: [{ id: 'W1', name: 'A' }, { id: 'W2', name: 'B' }] },
      onUpload: (p) => { sent = p; },
    });

    const res = makeRes();
    await handler(makeReq({ action: 'create-upload' }), res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(sent.workspace_id, 'W2');
  });

  it('explains when the token cannot list workspaces', async () => {
    const handler = freshHandler();
    global.fetch = async () => ({
      ok: false, status: 403, json: async () => ({ error: { message: 'Forbidden' } }),
    });

    const res = makeRes();
    await handler(makeReq({ action: 'create-upload' }), res);
    assert.strictEqual(res.statusCode, 500);
    assert.match(res.body.error, /Video Admin|GUMLET_WORKSPACE_ID/);
  });

  it('explains when the account has no workspaces', async () => {
    const handler = freshHandler();
    stubFetch({ list: { all_sources: [] } });

    const res = makeRes();
    await handler(makeReq({ action: 'create-upload' }), res);
    assert.strictEqual(res.statusCode, 500);
    assert.match(res.body.error, /Workspace/);
  });

  it('relays Gumlet error messages as readable strings', async () => {
    const handler = freshHandler();
    stubFetch({
      upload: {
        ok: false,
        status: 402,
        json: async () => ({ error: { code: 'plan_limit', message: 'Storage limit reached' } }),
      },
    });

    const res = makeRes();
    await handler(makeReq({ action: 'create-upload' }), res);
    assert.strictEqual(res.statusCode, 402);
    assert.strictEqual(res.body.error, 'Storage limit reached');
  });

  it('the workspace diagnostic action never creates an asset', async () => {
    const handler = freshHandler();
    global.fetch = async (url) => {
      assert.ok(String(url).includes('/video/workspaces'), 'must only list workspaces');
      return { ok: true, status: 200, json: async () => WORKSPACE_LIST };
    };

    const res = makeRes();
    await handler(makeReq({ action: 'workspace' }), res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.workspace_id, 'AAA111');
    assert.strictEqual(res.body.source, 'discovered');
  });
  it('asset-status returns the Gumlet processing status and playback url', async () => {
    const handler = freshHandler();
    let seen = null;
    global.fetch = async (url, opts) => {
      seen = { url: String(url), opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ready',
          output: { playback_url: 'https://play.gumlet.io/embed/asset-9' },
        }),
      };
    };

    const res = makeRes();
    await handler(makeReq({ action: 'asset-status', asset_id: 'asset-9' }), res);
    assert.strictEqual(res.statusCode, 200);
    assert.ok(seen.url.endsWith('/video/assets/asset-9'), seen.url);
    assert.strictEqual(seen.opts.headers.Authorization, 'Bearer test-token');
    assert.strictEqual(res.body.status, 'ready');
    assert.strictEqual(res.body.playback_url, 'https://play.gumlet.io/embed/asset-9');
  });

  it('asset-status surfaces Gumlet errored assets with their reason', async () => {
    const handler = freshHandler();
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'errored', error: { code: 'invalid_file', message: 'Corrupt input' } }),
    });

    const res = makeRes();
    await handler(makeReq({ action: 'asset-status', asset_id: 'asset-bad' }), res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.status, 'errored');
    assert.strictEqual(res.body.error_code, 'invalid_file');
    assert.match(res.body.error_message, /Corrupt/);
  });

  it('asset-status rejects a missing or malformed asset id without calling Gumlet', async () => {
    const handler = freshHandler();
    global.fetch = async () => { throw new Error('must not be called'); };

    const missing = makeRes();
    await handler(makeReq({ action: 'asset-status' }), missing);
    assert.strictEqual(missing.statusCode, 400);

    const bad = makeRes();
    await handler(makeReq({ action: 'asset-status', asset_id: '../etc/passwd' }), bad);
    assert.strictEqual(bad.statusCode, 400);
  });

  it('delete-asset removes the asset on Gumlet and treats a missing one as success', async () => {
    const handler = freshHandler();
    const calls = [];
    global.fetch = async (url, opts) => {
      calls.push({ url: String(url), method: opts.method });
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const res = makeRes();
    await handler(makeReq({ action: 'delete-asset', asset_id: 'asset-del' }), res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.deleted, true);
    assert.strictEqual(calls[0].method, 'DELETE');
    assert.ok(calls[0].url.endsWith('/video/assets/asset-del'));

    global.fetch = async () => ({ ok: false, status: 404, json: async () => ({ error: 'asset_not_found' }) });
    const again = makeRes();
    await handler(makeReq({ action: 'delete-asset', asset_id: 'asset-del' }), again);
    assert.strictEqual(again.statusCode, 200);
    assert.strictEqual(again.body.deleted, true);
  });

  it('still rejects genuinely unknown actions', async () => {
    const handler = freshHandler();
    const res = makeRes();
    await handler(makeReq({ action: 'please-delete-everything' }), res);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.error, 'Unknown action');
  });
});

