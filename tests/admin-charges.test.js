/**
 * Unit tests for the admin wallet-charge approval flow in admin.html.
 *
 * Regression covered: students wrote wallet top-up requests to
 * students/{uid}/purchaseRequests, and NOTHING in admin.html ever read them —
 * charging a wallet was a dead end, so students could never actually pay for
 * a course.
 *
 * Run: npx mocha tests/admin-charges.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ADMIN_PATH = path.join(__dirname, '..', 'admin.html');

function adminSource() {
  const html = fs.readFileSync(ADMIN_PATH, 'utf8').replace(/\r\n/g, '\n');
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length > 0, 'admin.html must have inline scripts');
  // The admin app logic lives in the FIRST inline block (the second one only
  // boots Firebase config + the auth-state restore).
  const withCharges = scripts.find((m) => m[1].includes('function collectPendingCharges('));
  assert.ok(withCharges, 'could not locate the admin app script block');
  return withCharges[1];
}

/**
 * Slice a function out of the admin script by its indentation.
 * The admin code is consistently indented with 8 spaces, so a function ends
 * at the first line that is exactly `        }`. Template literals containing
 * nested ${} expressions make brace-counting fragile, indentation does not.
 */
function sliceFunction(src, name) {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^\\s*(?:async\\s+)?function\\s+${name}\\s*\\(`).test(l));
  assert.ok(start >= 0, `missing function ${name}`);
  const indent = lines[start].match(/^\s*/)[0];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i] === `${indent}}`) {
      return lines.slice(start, i + 1).join('\n');
    }
  }
  throw new Error(`could not find the end of ${name}`);
}

function load(sandbox = {}) {
  const src = adminSource();
  const fns = ['collectPendingCharges', 'approveWalletCharge', 'rejectWalletCharge']
    .map((n) => sliceFunction(src, n))
    .join('\n\n');

  const code = `
    const toasts = [];
    const writes = [];
    const removes = [];
    let failNext = false;

    let studentsCache = ${JSON.stringify(sandbox.studentsCache || {})};
    let pendingWalletChargesCache = {};
    // Silence the expected console.error from the failure-path tests.
    const console = { error() {} };

    function showToast(m) { toasts.push(String(m)); }
    function escapeHtml(t) { return String(t); }

    const firebase = {
      database() {
        return {
          ref(p = '') {
            return {
              transaction(updateFn) {
                if (failNext) return Promise.reject(new Error('boom'));
                const match = /^students\\/([^/]+)$/.exec(p);
                const current = match ? studentsCache[match[1]] : undefined;
                // Real RTDB runs the update function FIRST against the local
                // cache, which is null on a cold panel (students are read with
                // once()). undefined there aborts locally; null is a "guess"
                // that makes the server re-run with the real record.
                const first = updateFn(null);
                if (first === undefined) {
                  const snapshot = { val: () => null, child: () => ({ val: () => null }) };
                  return Promise.resolve({ committed: false, snapshot });
                }
                const next = first === null ? updateFn(current) : first;
                const snapshot = {
                  val: () => (next === undefined ? current : next),
                  child(path) {
                    return { val: () => path.split('/').reduce((value, key) => value && value[key], next === undefined ? current : next) };
                  },
                };
                if (next === undefined) return Promise.resolve({ committed: false, snapshot });
                if (next === null) return Promise.resolve({ committed: true, snapshot });
                if (match) studentsCache[match[1]] = next;
                writes.push({ path: p, value: next, transaction: true });
                return Promise.resolve({ committed: true, snapshot });
              },
              async update(values) {
                if (failNext) throw new Error('boom');
                writes.push({ path: p, value: values });
                const match = /^students\\/([^/]+)\\/purchaseRequests\\/([^/]+)$/.exec(p);
                if (match) Object.assign(studentsCache[match[1]].purchaseRequests[match[2]], values);
              },
              set(v) {
                if (failNext) return Promise.reject(new Error('boom'));
                writes.push({ path: p, value: v });
                return Promise.resolve();
              },
              remove() {
                if (failNext) return Promise.reject(new Error('boom'));
                removes.push(p);
                return Promise.resolve();
              },
            };
          },
        };
      },
    };

    function confirm() { return ${sandbox.confirm === false ? 'false' : 'true'}; }

    ${fns}

    module.exports = {
      toasts, writes, removes,
      collectPendingCharges, approveWalletCharge, rejectWalletCharge,
      setFail(v) { failNext = v; },
      setCache(c) { studentsCache = c; },
      setPending(c) { pendingWalletChargesCache = c; },
    };
  `;

  const Module = require('module');
  const m = new Module('admin-charges');
  m.filename = 'admin-charges.js';
  m._compile(code, 'admin-charges.js');
  return m.exports;
}

const CACHE = {
  'uid-1': {
    profile: { name: 'سارة محمود' },
    wallet: 100,
    purchaseRequests: {
      'req-a': { price: 200, requestedAt: 1000, type: 'wallet_charge' },
      'req-b': { price: 50, requestedAt: 2000, type: 'wallet_charge' },
    },
  },
  'uid-2': {
    profile: { name: 'محمد' },
    wallet: 0,
    purchaseRequests: {
      // a legacy course-subscription request must NOT appear as a wallet charge
      'req-c': { price: 150, requestedAt: 3000, courseId: 'course-1' },
    },
  },
};

describe('admin wallet charges', () => {
  it('lists only wallet_charge requests, newest first', () => {
    const a = load({ studentsCache: CACHE });
    const items = a.collectPendingCharges();
    assert.strictEqual(items.length, 2, JSON.stringify(items));
    assert.deepStrictEqual(items.map((i) => i.reqId), ['req-b', 'req-a']);
    assert.strictEqual(items[0].name, 'سارة محمود');
    assert.strictEqual(items[0].amount, 50);
  });

  it('credits the wallet and removes its request in one student transaction', async () => {
    const a = load({ studentsCache: CACHE });
    await a.approveWalletCharge('uid-1', 'req-a');

    const transaction = a.writes.find((write) => write.transaction && write.path === 'students/uid-1');
    assert.ok(transaction);
    assert.strictEqual(transaction.value.wallet, 300);
    assert.strictEqual(transaction.value.purchaseRequests['req-a'], undefined);
    assert.deepStrictEqual(a.removes, ['pendingWalletCharges/uid-1/req-a']);
    assert.ok(a.toasts.some((t) => /تم شحن 200/.test(t)), a.toasts.join('|'));
  });

  it('keeps the request when the credit fails, so it can be retried', async () => {
    const a = load({ studentsCache: CACHE });
    a.setFail(true);
    await a.approveWalletCharge('uid-1', 'req-a');

    assert.deepStrictEqual(a.removes, [], 'must not delete a request whose credit failed');
    assert.ok(a.toasts.some((t) => /تعذر/.test(t)), a.toasts.join('|'));
  });

  it('never deletes a pending charge when the student record is missing', async () => {
    // Cold panel + deleted student record: the old code read an empty
    // transaction snapshot as "already credited" and removed the pending
    // request without adding any money.
    const a = load({ studentsCache: {} });
    a.setCache({});
    a.setPending({ 'ghost-uid': { 'req-z': { price: 300, requestedAt: 5000, type: 'wallet_charge' } } });
    await a.approveWalletCharge('ghost-uid', 'req-z');

    assert.deepStrictEqual(a.removes, [], 'a missing student record must never drop the request');
    assert.ok(!a.writes.some((w) => w.transaction), 'no wallet credit may be attempted');
    assert.ok(a.toasts.some((t) => /غير موجود/.test(t)), a.toasts.join('|'));
  });

  it('rejects an invalid or missing request instead of crediting NaN', async () => {
    const a = load({ studentsCache: CACHE });
    await a.approveWalletCharge('uid-1', 'does-not-exist');

    assert.deepStrictEqual(a.writes, [], 'must not write a NaN/undefined balance');
    assert.ok(a.toasts.some((t) => /غير صالح/.test(t)));
  });

  it('reject removes the request without touching the wallet', async () => {
    const a = load({ studentsCache: CACHE });
    await a.rejectWalletCharge('uid-1', 'req-a');

    assert.ok(!a.writes.some((write) => write.transaction && write.path.endsWith('/wallet')), 'rejecting must not move money');
    assert.ok(a.writes.some((write) => write.path === '' &&
      write.value['students/uid-1/purchaseRequests/req-a'] === null));
    assert.deepStrictEqual(a.removes, []);
  });

  it('does nothing when the admin dismisses the reject confirm', async () => {
    const a = load({ studentsCache: CACHE, confirm: false });
    await a.rejectWalletCharge('uid-1', 'req-a');
    assert.deepStrictEqual(a.removes, []);
  });
});
