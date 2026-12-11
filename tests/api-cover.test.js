/**
 * Unit tests for api/cover.js — the imgbb cover-upload function.
 *
 * These tests never touch the network: global.fetch is replaced with a stub
 * that mimics imgbb's documented responses. They cover the contract the admin
 * page relies on (a hosted https URL back), the guard rails (key missing,
 * cross-origin, wrong type/method), and the multipart parser that lets the
 * browser post a real <input type="file"> without any dependencies.
 *
 * Run: npx mocha tests/api-cover.test.js
 */

const assert = require('assert');

const HANDLER_PATH = require.resolve('../api/cover.js');

function makeRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
  };
}

function makeReq({ method = 'POST', body = null, headers = {}, chunks = null } = {}) {
  const req = {
    method,
    headers: { host: 'abu-radi.vercel.app', ...headers },
    body,
  };
  if (chunks) {
    req[Symbol.asyncIterator] = async function* iterate() {
      for (const c of chunks) yield c;
    };
  }
  return req;
}

/** Load a fresh copy of the handler. */
function freshHandler() {
  delete require.cache[HANDLER_PATH];
  return require(HANDLER_PATH);
}

/** Build a multipart/form-data body with a single file part. */
function multipartBody({ field = 'file', filename = 'cover.jpg', type = 'image/jpeg', data = Buffer.from('fake-jpeg-bytes') } = {}) {
  const boundary = '----maruBoundary123';
  const head = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${field}"; filename="${filename}"\r\n` +
    `Content-Type: ${type}\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    bytes: Buffer.concat([head, data, tail]),
    data,
  };
}

const IMGBB_OK = {
  success: true,
  status: 200,
  data: {
    id: 'abc123',
    url: 'https://i.ibb.co/abc123/cover.jpg',
    display_url: 'https://i.ibb.co/abc123/cover.jpg',
    thumb: { url: 'https://i.ibb.co/abc123/cover-thumb.jpg' },
    medium: { url: 'https://i.ibb.co/abc123/cover-medium.jpg' },
    delete_url: 'https://ibb.co/abc123/del',
    width: '1280',
    height: '720',
    size: '12345',
  },
};

describe('api/cover', () => {
  const savedEnv = { ...process.env };
  const realFetch = global.fetch;

  beforeEach(() => {
    process.env.IMGBB_API_KEY = 'test-imgbb-key';
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    global.fetch = realFetch;
  });

  it('rejects cross-origin callers', async () => {
    const handler = freshHandler();
    const res = makeRes();
    await handler(makeReq({ headers: { origin: 'https://evil.example' } }), res);
    assert.strictEqual(res.statusCode, 403);
  });

  it('rejects methods other than POST', async () => {
    const handler = freshHandler();
    const res = makeRes();
    await handler(makeReq({ method: 'GET' }), res);
    assert.strictEqual(res.statusCode, 405);
  });

  it('explains the missing IMGBB_API_KEY instead of failing silently', async () => {
    delete process.env.IMGBB_API_KEY;
    const handler = freshHandler();
    const res = makeRes();
    await handler(makeReq({ headers: { 'content-type': 'application/json' }, body: { image: 'AAAA' } }), res);
    assert.strictEqual(res.statusCode, 500);
    assert.strictEqual(res.body.code, 'IMGBB_API_KEY_MISSING');
    assert.match(res.body.error, /IMGBB_API_KEY/);
    assert.match(res.body.error, /Redeploy/);
  });

  it('uploads a multipart file and returns the hosted https URL', async () => {
    const handler = freshHandler();
    const part = multipartBody();
    let sentBase64 = '';
    let calledUrl = '';
    let calledBody = '';
    global.fetch = async (url, opts) => {
      calledUrl = String(url);
      calledBody = String(opts.body);
      sentBase64 = new URLSearchParams(calledBody).get('image');
      return { ok: true, status: 200, json: async () => IMGBB_OK };
    };

    const res = makeRes();
    await handler(
      makeReq({
        headers: { 'content-type': part.contentType },
        chunks: [part.bytes.subarray(0, 10), part.bytes.subarray(10)],
      }),
      res
    );

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.url, 'https://i.ibb.co/abc123/cover.jpg');
    assert.strictEqual(res.body.thumb_url, 'https://i.ibb.co/abc123/cover-thumb.jpg');
    // The key travels in the query string, never in the browser-facing body.
    assert.match(calledUrl, /[?&]key=test-imgbb-key/);
    assert.ok(!calledBody.includes('test-imgbb-key'));
    // Exactly the file bytes, base64-encoded, with no boundary leakage.
    assert.strictEqual(Buffer.from(sentBase64, 'base64').toString(), part.data.toString());
  });

  it('accepts the JSON base64 shape (data URL) used for small covers', async () => {
    const handler = freshHandler();
    global.fetch = async () => ({ ok: true, status: 200, json: async () => IMGBB_OK });

    const res = makeRes();
    await handler(
      makeReq({
        headers: { 'content-type': 'application/json' },
        body: { image: `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`, name: 'cover' },
      }),
      res
    );

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.url, 'https://i.ibb.co/abc123/cover.jpg');
  });

  it('rejects a file that is not an image', async () => {
    const handler = freshHandler();
    let fetched = false;
    global.fetch = async () => { fetched = true; return { ok: true, status: 200, json: async () => IMGBB_OK }; };
    const part = multipartBody({ filename: 'lecture.mp4', type: 'video/mp4' });

    const res = makeRes();
    await handler(makeReq({ headers: { 'content-type': part.contentType }, chunks: [part.bytes] }), res);

    assert.strictEqual(res.statusCode, 415);
    assert.strictEqual(fetched, false, 'must never forward a non-image to imgbb');
  });

  it('rejects covers larger than 4MB before calling imgbb', async () => {
    const handler = freshHandler();
    let fetched = false;
    global.fetch = async () => { fetched = true; return { ok: true, status: 200, json: async () => IMGBB_OK }; };
    const part = multipartBody({ data: Buffer.alloc(4 * 1024 * 1024 + 1) });

    const res = makeRes();
    await handler(makeReq({ headers: { 'content-type': part.contentType }, chunks: [part.bytes] }), res);

    assert.strictEqual(res.statusCode, 413);
    assert.strictEqual(fetched, false);
  });

  it('reports a multipart body without the file field', async () => {
    const handler = freshHandler();
    const part = multipartBody({ field: 'something-else' });

    const res = makeRes();
    await handler(makeReq({ headers: { 'content-type': part.contentType }, chunks: [part.bytes] }), res);

    assert.strictEqual(res.statusCode, 400);
    assert.match(res.body.error, /file/);
  });

  it('relays imgbb error messages as readable strings', async () => {
    const handler = freshHandler();
    global.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({ success: false, error: { message: 'Invalid API v1 key.' } }),
    });

    const res = makeRes();
    await handler(
      makeReq({ headers: { 'content-type': 'application/json' }, body: { image: Buffer.from('x').toString('base64') } }),
      res
    );

    assert.strictEqual(res.statusCode, 400);
    assert.match(res.body.error, /^Invalid API v1 key\./);
    assert.match(res.body.error, /IMGBB_API_KEY/, 'the admin gets the exact fix, not just imgbb wording');
  });

  it('handles an unreachable imgbb without leaking a stack trace', async () => {
    const handler = freshHandler();
    global.fetch = async () => { throw new Error('ECONNRESET'); };

    const res = makeRes();
    await handler(
      makeReq({ headers: { 'content-type': 'application/json' }, body: { image: Buffer.from('x').toString('base64') } }),
      res
    );

    assert.strictEqual(res.statusCode, 502);
    assert.match(res.body.error, /imgbb/);
    assert.ok(!JSON.stringify(res.body).includes('ECONNRESET'));
  });
});
