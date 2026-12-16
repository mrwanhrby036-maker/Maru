/**
 * Unit tests for the cover-image UI in admin.html.
 *
 * Covers belong to the course (a lesson has no image of its own), so the only
 * cover picker left in admin.html is the course one. These tests slice the
 * course-cover functions out of admin.html and run them against a tiny DOM
 * stub, so they always exercise the real shipping code.
 *
 * Covers:
 *   - client-side type/size validation before anything hits the network,
 *   - the upload call shape (multipart field "file" -> /api/cover) and the
 *     "only the hosted URL is kept" contract,
 *   - a failed upload never leaves a bogus URL for the publish step to save,
 *   - the paste-a-link fallback refuses non-https URLs,
 *   - cleanup after publishing,
 *   - the one-click imgbb self-test.
 *
 * Run: npx mocha tests/admin-cover-ui.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ADMIN_PATH = path.join(__dirname, '..', 'admin.html');

function adminSource() {
  return fs.readFileSync(ADMIN_PATH, 'utf8');
}

/**
 * Slice `function name(...) { ... }` (or `async function ...`) with brace
 * matching. The `async` keyword is kept so awaits stay inside an async body.
 */
function sliceFunction(src, name) {
  const asyncAt = src.indexOf(`async function ${name}(`);
  const plainAt = src.indexOf(`function ${name}(`);
  const useAsync = asyncAt >= 0 && (plainAt < 0 || asyncAt <= plainAt);
  const start = useAsync ? asyncAt : plainAt;
  assert.ok(start >= 0, `missing function ${name} in admin.html`);
  const braceStart = src.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

function buildSandbox() {
  const src = adminSource();

  const codeFns = [
    'escapeHtml',
    'apiFetchSignal',
    'setCourseCoverStatus',
    'setCourseCoverPreview',
    'clearCourseCover',
    'onCourseCoverSelected',
    'applyCourseCoverUrl',
    'uploadCourseCover',
    'checkCoverUpload',
  ].map((name) => sliceFunction(src, name));

  const stubs = `
    const toasts = [];
    function showToast(msg) { toasts.push(msg); }

    function mkEl(id) {
      return {
        id, innerHTML: '', value: '', src: '', textContent: '',
        style: {},
        classes: new Set(),
        classList: {
          add(c) { els[id].classes.add(c); },
          remove(c) { els[id].classes.delete(c); },
          contains(c) { return els[id].classes.has(c); },
        },
        files: [],
        removeAttribute(attr) { if (attr === 'src') els[id].src = ''; },
        querySelector() { return null; },
      };
    }
    const els = {};
    const document = {
      getElementById(id) { return (els[id] = els[id] || mkEl(id)); },
    };
    const URL = {
      createObjectURL: () => 'blob:preview',
      revokeObjectURL: () => {},
    };

    let pendingCourseCoverFile = null;
    let uploadedCourseCoverUrl = '';

    const input = document.getElementById('courseCoverFileInput');
    const urlInput = document.getElementById('courseCoverUrlInput');
    const btn = document.getElementById('courseCoverUploadBtn');
    btn.originalText = 'رفع';
    btn.innerHTML = 'رفع';
  `;

  const api = `
    module.exports = {
      els, toasts, document,
      getPending: () => pendingCourseCoverFile,
      getUploaded: () => uploadedCourseCoverUrl,
      reset() {
        pendingCourseCoverFile = null;
        uploadedCourseCoverUrl = '';
        toasts.length = 0;
        for (const k of Object.keys(els)) { els[k].innerHTML = ''; els[k].classes.clear(); els[k].value = ''; }
        btn.innerHTML = 'رفع';
      },
      input, urlInput, btn,
      setCourseCoverStatus, setCourseCoverPreview, clearCourseCover,
      onCourseCoverSelected, applyCourseCoverUrl, uploadCourseCover, checkCoverUpload,
    };
  `;

  const Module = require('module');
  const m = new Module('admin-cover-sandbox');
  m.filename = 'admin-cover-sandbox.js';
  m._compile([stubs, ...codeFns, api].join('\n'), 'admin-cover-sandbox.js');
  return m.exports;
}

/**
 * A File-like value. Node's FormData only accepts Blob/File parts, so build a
 * real Blob and attach the name the way a browser File carries it.
 */
function fileOf({ name = 'cover.jpg', type = 'image/jpeg', size = 1024 } = {}) {
  const blob = new Blob([Buffer.alloc(Math.min(size, 1024))], { type });
  Object.defineProperty(blob, 'name', { value: name });
  if (size > 1024) Object.defineProperty(blob, 'size', { value: size });
  return blob;
}

describe('admin.html course cover UI', () => {
  let sb;
  const realFetch = global.fetch;

  beforeEach(() => {
    sb = buildSandbox();
  });

  afterEach(() => {
    global.fetch = realFetch;
  });

  // The failure path logs on purpose; keep the test output readable.
  let realError;
  before(() => { realError = console.error; console.error = () => {}; });
  after(() => { console.error = realError; });

  it('rejects a non-image file without touching the network', async () => {
    sb.reset();
    let called = false;
    global.fetch = async () => { called = true; return { ok: true, json: async () => ({}) }; };

    sb.input.files = [fileOf({ name: 'lecture.mp4', type: 'video/mp4' })];
    sb.onCourseCoverSelected(sb.input);

    assert.strictEqual(sb.getPending(), null);
    assert.match(sb.toasts.join(' '), /ليس صورة/);
    assert.strictEqual(called, false);
    assert.strictEqual(sb.input.value, '', 'the file input is cleared so the same file can be re-picked');
  });

  it('rejects a cover larger than 4MB client-side', () => {
    sb.reset();
    sb.input.files = [fileOf({ size: 4 * 1024 * 1024 + 1 })];
    sb.onCourseCoverSelected(sb.input);

    assert.strictEqual(sb.getPending(), null);
    assert.match(sb.toasts.join(' '), /4 ميجابايت/);
  });

  it('keeps the picked file and shows a local preview', () => {
    sb.reset();
    sb.input.files = [fileOf()];
    sb.onCourseCoverSelected(sb.input);

    assert.ok(sb.getPending());
    assert.strictEqual(sb.els.courseCoverPreview.src, 'blob:preview');
    assert.ok(sb.els.courseCoverPicker.classList.contains('has-cover'));
    assert.strictEqual(sb.els.courseCoverRemoveBtn.style.display, 'flex');
    assert.strictEqual(sb.getUploaded(), '', 'nothing is "uploaded" until the upload succeeds');
  });

  it('posts the file to /api/cover and keeps only the hosted URL', async () => {
    sb.reset();
    let seenUrl = '';
    let seenBody = null;
    global.fetch = async (url, opts) => {
      seenUrl = String(url);
      seenBody = opts.body;
      return {
        ok: true,
        status: 200,
        json: async () => ({ url: 'https://i.ibb.co/abc/cover.jpg', thumb_url: 'https://i.ibb.co/abc/cover-t.jpg' }),
      };
    };

    sb.input.files = [fileOf()];
    sb.onCourseCoverSelected(sb.input);
    await sb.uploadCourseCover(sb.btn);

    assert.strictEqual(seenUrl, '/api/cover');
    assert.ok(seenBody instanceof FormData);
    assert.ok(seenBody.get('file'), 'the multipart field must be named "file"');
    assert.strictEqual(sb.getUploaded(), 'https://i.ibb.co/abc/cover.jpg');
    assert.strictEqual(sb.getPending(), null, 'the local file is dropped once it is hosted');
    assert.strictEqual(sb.els.courseCoverPreview.src, 'https://i.ibb.co/abc/cover.jpg');
    assert.strictEqual(sb.btn.disabled, false, 'the button is re-enabled in finally');
  });

  it('surfaces the server error and leaves no cover URL behind', async () => {
    sb.reset();
    global.fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: 'IMGBB_API_KEY is not configured in Vercel environment variables' }),
    });

    sb.input.files = [fileOf()];
    sb.onCourseCoverSelected(sb.input);
    await sb.uploadCourseCover(sb.btn);

    assert.strictEqual(sb.getUploaded(), '');
    assert.match(sb.els.courseCoverStatus.innerHTML, /IMGBB_API_KEY/);
    assert.strictEqual(sb.btn.disabled, false);
  });

  it('points at imgbb.com (paste-the-link fallback) when no key is configured', async () => {
    sb.reset();
    global.fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ code: 'IMGBB_API_KEY_MISSING', error: 'IMGBB_API_KEY مش متظبط' }),
    });

    sb.input.files = [fileOf()];
    sb.onCourseCoverSelected(sb.input);
    await sb.uploadCourseCover(sb.btn);

    assert.strictEqual(sb.getUploaded(), '');
    assert.match(sb.els.courseCoverStatus.innerHTML, /imgbb\.com/);
    assert.match(sb.els.courseCoverStatus.innerHTML, /رابط صورة مباشر/);
    assert.strictEqual(sb.btn.disabled, false, 'the button is restored before returning early');
  });

  it('self-test posts a tiny PNG and reports the hosted URL', async () => {
    sb.reset();
    let sentType = '';
    global.fetch = async (url, opts) => {
      assert.strictEqual(String(url), '/api/cover');
      sentType = opts.body.get('file').type;
      return { ok: true, status: 200, json: async () => ({ url: 'https://i.ibb.co/abc/test.png' }) };
    };

    await sb.checkCoverUpload(sb.btn);

    assert.strictEqual(sentType, 'image/png');
    assert.match(sb.els.coverTestResult.innerHTML, /i\.ibb\.co\/abc\/test\.png/);
    assert.match(sb.els.coverTestResult.innerHTML, /شغال/);
    assert.strictEqual(sb.btn.disabled, false);
  });

  it('self-test reports a missing key with the redeploy hint', async () => {
    sb.reset();
    global.fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ code: 'IMGBB_API_KEY_MISSING', error: 'IMGBB_API_KEY مش متظبط' }),
    });

    await sb.checkCoverUpload(sb.btn);

    assert.match(sb.els.coverTestResult.innerHTML, /Redeploy/);
    assert.match(sb.els.coverTestResult.innerHTML, /فشل الاختبار/);
  });

  it('does not call imgbb twice for an already uploaded cover', async () => {
    sb.reset();
    let calls = 0;
    global.fetch = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => ({ url: 'https://i.ibb.co/abc/cover.jpg' }) };
    };

    sb.input.files = [fileOf()];
    sb.onCourseCoverSelected(sb.input);
    await sb.uploadCourseCover(sb.btn);
    await sb.uploadCourseCover(sb.btn);

    assert.strictEqual(calls, 1);
  });

  it('accepts a pasted https image link as the cover', () => {
    sb.reset();
    sb.urlInput.value = 'https://i.ibb.co/abc/cover.jpg';
    sb.applyCourseCoverUrl();

    assert.strictEqual(sb.getUploaded(), 'https://i.ibb.co/abc/cover.jpg');
    assert.strictEqual(sb.els.courseCoverPreview.src, 'https://i.ibb.co/abc/cover.jpg');
  });

  it('refuses a pasted non-https link', () => {
    sb.reset();
    for (const bad of ['http://insecure/x.jpg', 'javascript:alert(1)', 'ftp://x/y.png', 'i.ibb.co/abc.jpg']) {
      sb.urlInput.value = bad;
      sb.applyCourseCoverUrl();
      assert.strictEqual(sb.getUploaded(), '', `${bad} must not become a cover`);
    }
    assert.match(sb.toasts.join(' '), /https/);
  });

  it('clears file, link, preview and state together', () => {
    sb.reset();
    sb.input.files = [fileOf()];
    sb.onCourseCoverSelected(sb.input);
    sb.urlInput.value = 'https://i.ibb.co/abc/cover.jpg';
    sb.applyCourseCoverUrl();

    sb.clearCourseCover();

    assert.strictEqual(sb.getPending(), null);
    assert.strictEqual(sb.getUploaded(), '');
    assert.strictEqual(sb.urlInput.value, '');
    assert.ok(!sb.els.courseCoverPicker.classList.contains('has-cover'));
    assert.strictEqual(sb.els.courseCoverRemoveBtn.style.display, 'none');
  });
});
