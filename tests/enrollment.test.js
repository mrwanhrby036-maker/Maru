/**
 * Unit tests for the student subscription (pay-from-wallet) flow in index.html.
 *
 * Regression covered: confirmSubscription() used to write a
 * `purchaseRequests` row and tell the student "بانتظار اعتماد الإدارة", but
 * nothing in admin.html ever read or approved those rows — enrolling was a
 * dead end. Production now uses a trusted server transaction, while emulator
 * tests use the same atomic whole-student transaction against the test DB.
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
  const html = fs.readFileSync(INDEX_PATH, 'utf8').replace(/\r\n/g, '\n');
  const m = html.match(/<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(m, 'index.html must contain a module script');
  return m[1];
}

/** Slice a top-level function using its consistent indentation. */
function sliceFunction(src, name) {
  const lines = src.split('\n');
  const start = lines.findIndex((line) => new RegExp(`^\\s*(?:async\\s+)?function\\s+${name}\\s*\\(`).test(line));
  assert.ok(start >= 0, `missing function ${name}`);
  const indent = lines[start].match(/^\s*/)[0];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i] === `${indent}}`) return lines.slice(start, i + 1).join('\n');
  }
  throw new Error(`could not find the end of ${name}`);
}

function buildHarness() {
  const src = moduleSource();
  const confirmSubscription = sliceFunction(src, 'confirmSubscription');

  return `
    const toasts = [];
    const dbWrites = [];
    let updateCalls = 0;

    const window = { __USE_EMULATOR__: true };
    let currentUser = { uid: 'student-1' };
    let walletBalance = 500;
    let enrolledCourses = [];
    let selectedCourse = { id: 'course-a', title: 'الفيزياء', price: 150 };
    let studentRecord = { profile: { active: true }, wallet: 500, enrolledCourses: {} };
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
    function startLecturesSync() {}
    function updateBalanceUI() {}
    function setButtonLoading() { loadingCalls++; }
    function resetButtonLoading() { resetButtonCalls++; }
    function ref(_db, p) { return p; }
    function snapshot(value) {
      return { child(path) { return { val: () => path.split('/').reduce((node, key) => node && node[key], value) }; } };
    }
    async function runTransaction(path, updateFn) {
      updateCalls++;
      const next = updateFn(studentRecord);
      if (next === undefined) return { committed: false, snapshot: snapshot(studentRecord) };
      studentRecord = next;
      dbWrites.push({ path, value: next });
      return { committed: true, snapshot: snapshot(studentRecord) };
    }
    const db = {};

    ${confirmSubscription}

    module.exports = {
      toasts,
      dbWrites,
      confirmSubscription,
      elements,
      state() {
        return { walletBalance, enrolledCourses, selectedCourse, studentRecord, updateCalls, resetButtonCalls, loadingCalls };
      },
      setWallet(v) { walletBalance = v; studentRecord.wallet = v; },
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

  it('enrolls the student and debits the wallet in one atomic transaction', async () => {
    await h.confirmSubscription();
    const s = h.state();

    assert.strictEqual(s.updateCalls, 1, 'must use a single transaction');
    assert.strictEqual(h.dbWrites.length, 1);
    assert.strictEqual(h.dbWrites[0].path, 'students/student-1');
    assert.strictEqual(s.studentRecord.wallet, 350, '500 - 150 = 350');
    const enrollment = s.studentRecord.enrolledCourses['course-a'];
    assert.ok(enrollment, 'enrollment must be committed with the wallet debit');
    assert.strictEqual(enrollment.courseId, 'course-a');
    assert.ok(enrollment.paidAt);
    assert.strictEqual(enrollment.price, 150);

    assert.strictEqual(s.walletBalance, 350);
    assert.deepStrictEqual(s.enrolledCourses, ['course-a']);
    assert.ok(h.toasts.some((t) => /تم الاشتراك/.test(t)), h.toasts.join(' | '));
  });

  it('writes nothing and warns when the wallet is short', async () => {
    h.setWallet(100);
    await h.confirmSubscription();

    assert.strictEqual(h.dbWrites.length, 0, 'a student who cannot pay must not be charged or enrolled');
    assert.ok(h.toasts.some((t) => /رصيد/.test(t)), h.toasts.join(' | '));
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
