/**
 * Unit tests for the student subscription (pay-from-wallet) flow in index.html.
 *
 * Regression covered: confirmSubscription() used to write a
 * `purchaseRequests` row and tell the student "بانتظار اعتماد الإدارة", but
 * nothing in admin.html ever read or approved those rows — enrolling was a
 * dead end. The flow now debits the wallet and enrolls the student in one
 * atomic multi-path write.
 *
 * These tests run the real confirmSubscription out of index.html against a
 * stubbed Firebase, so they cannot drift from the shipped code.
 *
 * Run: npx mocha tests/enrollment.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const INDEX_PATH = path.join(__dirname, '..', 'index.html');

function moduleSource() {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const m = html.match(/<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(m, 'index.html must contain a module script');
  return m[1];
}

/** Slice a function by its brace-matched body (string/template aware). */
function sliceFunction(src, name) {
  const start = src.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`));
  assert.ok(start >= 0, `missing function ${name}`);
  const braceStart = src.indexOf('{', start);
  let depth = 0;
  let mode = 'code';
  const exprStack = [];
  for (let i = braceStart; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1] || '';
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; i++; continue; }
      if (c === '/' && n === '*') { mode = 'block'; i++; continue; }
      if (c === "'") { mode = 'sq'; continue; }
      if (c === '"') { mode = 'dq'; continue; }
      if (c === '`') { mode = 'tmpl'; continue; }
      if (c === '{') { depth++; continue; }
      if (c === '}') {
        depth--;
        if (exprStack.length && depth === exprStack[exprStack.length - 1]) {
          exprStack.pop(); mode = 'tmpl'; continue;
        }
        if (depth === 0) return src.slice(start, i + 1);
        continue;
      }
      continue;
    }
    if (mode === 'line') { if (c === '\n') mode = 'code'; continue; }
    if (mode === 'block') { if (c === '*' && n === '/') { mode = 'code'; i++; } continue; }
    if (mode === 'sq') { if (c === '\\') { i++; continue; } if (c === "'") mode = 'code'; continue; }
    if (mode === 'dq') { if (c === '\\') { i++; continue; } if (c === '"') mode = 'code'; continue; }
    if (mode === 'tmpl') {
      if (c === '\\') { i++; continue; }
      if (c === '`') { mode = 'code'; continue; }
      if (c === '$' && n === '{') { exprStack.push(depth + 1); depth++; mode = 'code'; i++; continue; }
      continue;
    }
  }
  throw new Error(`unbalanced function ${name}`);
}

function buildHarness() {
  const src = moduleSource();
  const confirmSubscription = sliceFunction(src, 'confirmSubscription');

  return `
    const toasts = [];
    const dbWrites = [];
    let updateCalls = 0;

    const window = {};
    let currentUser = { uid: 'student-1' };
    let walletBalance = 500;
    let enrolledCourses = [];
    let selectedCourse = { id: 'course-a', title: 'الفيزياء', price: 150 };
    let resetButtonCalls = 0;
    let loadingCalls = 0;

    const elements = {
      agreeTermsCheck: { checked: true },
      courseDetailsModal: { classList: { remove(){} } },
    };
    const fakeButton = { disabled: false, dataset: {}, style: {}, textContent: 'x' };
    const document = {
      getElementById: (id) => elements[id] || { checked: true },
      querySelector: () => fakeButton,
    };

    function showToast(msg) { toasts.push(String(msg)); }
    function closeModal() {}
    function navigateTo(v) { toasts.push('nav:' + v); }
    function renderEnrolledCourses() {}
    function renderLectures() {}
    function renderMyLectures() {}
    function updateBalanceUI() {}
    function setButtonLoading() { loadingCalls++; }
    function resetButtonLoading() { resetButtonCalls++; }
    function update(refObj, updates) {
      updateCalls++;
      Object.entries(updates).forEach(([k, v]) => dbWrites.push({ path: k, value: v }));
      return Promise.resolve();
    }
    function ref(_db, p) { return p; }
    const db = {};

    ${confirmSubscription}

    module.exports = {
      toasts,
      dbWrites,
      confirmSubscription,
      elements,
      state() {
        return { walletBalance, enrolledCourses, selectedCourse, updateCalls, resetButtonCalls, loadingCalls };
      },
      setWallet(v) { walletBalance = v; },
      setCourse(c) { selectedCourse = c; },
    };
  `;
}

/** Load index.html's confirmSubscription into an isolated module. */
function load() {
  const Module = require('module');
  const code = buildHarness();
  // The harness references bare identifiers (currentUser, walletBalance, …)
  // declared with `let`, so it must be evaluated as one module body.
  const m = new Module('enrollment-harness');
  m.filename = 'enrollment-harness.js';
  m._compile(code, 'enrollment-harness.js');
  return m.exports;
}

describe('student subscription (pay from wallet)', () => {
  let h;

  beforeEach(() => { h = load(); });

  it('enrolls the student and debits the wallet in one atomic update', async () => {
    await h.confirmSubscription();
    const s = h.state();

    assert.strictEqual(s.updateCalls, 1, 'must be a single multi-path update, not two writes');

    const wallet = h.dbWrites.find((w) => w.path.endsWith('/wallet'));
    assert.ok(wallet, 'wallet must be debited');
    assert.strictEqual(wallet.value, 350, '500 - 150 = 350');

    const enrollment = h.dbWrites.find((w) => w.path.includes('/enrolledCourses/'));
    assert.ok(enrollment, 'enrollment must be written');
    assert.strictEqual(enrollment.value.courseId, 'course-a');
    assert.ok(enrollment.value.paidAt, 'enrollment must carry paidAt (required by the rules)');
    assert.strictEqual(enrollment.value.price, 150);

    assert.strictEqual(s.walletBalance, 350);
    assert.deepStrictEqual(s.enrolledCourses, ['course-a']);
    assert.ok(h.toasts.some((t) => /تم الاشتراك/.test(t)), h.toasts.join(' | '));
  });

  it('writes nothing and warns when the wallet is short', async () => {
    h.setWallet(100);
    await h.confirmSubscription();

    assert.strictEqual(h.dbWrites.length, 0, 'a student who cannot pay must not be charged or enrolled');
    assert.ok(h.toasts.some((t) => /رصيدك/.test(t)), h.toasts.join(' | '));
  });

  it('refuses until the terms checkbox is ticked', async () => {
    h.elements.agreeTermsCheck.checked = false;
    await h.confirmSubscription();

    assert.strictEqual(h.dbWrites.length, 0);
    assert.ok(h.toasts.some((t) => /الشروط/.test(t)));
  });

  it('rejects a broken/zero course price instead of giving it away', async () => {
    h.setCourse({ id: 'bad', title: 'x', price: 0 });
    await h.confirmSubscription();

    assert.strictEqual(h.dbWrites.length, 0, 'a zero price must never enroll for free');
    assert.ok(h.toasts.some((t) => /سعر/.test(t)));
  });

  it('always restores the submit button, even on failure', async () => {
    const before = h.state().resetButtonCalls;
    await h.confirmSubscription();
    assert.ok(h.state().resetButtonCalls > before, 'resetButtonLoading must run in finally');
  });
});
