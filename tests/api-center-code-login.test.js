const assert = require('assert');
const { createHandler, normalizeCode, normalizePrivateKey, isValidCodeRecord } = require('../api/center-code-login');

const STUDENT_UID = `center_${'a'.repeat(32)}`;
const CENTER_CODE = 'ABCD2345EF';
const TEST_PRIVATE_KEY = require('crypto')
  .generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' });

function createHarness(seed = {}) {
  const records = new Map(Object.entries(seed));
  const issuedTokens = [];
  const app = { name: 'center-code-test' };
  const adminSdk = {
    apps: [],
    credential: { cert: (serviceAccount) => ({ serviceAccount }) },
    initializeApp(options, name) {
      const created = { ...app, options, name };
      this.apps.push(created);
      return created;
    },
    database() {
      return {
        ref(path) {
          return {
            async get() {
              return snapshot(records.get(path) ?? null);
            },
            async update(values) {
              records.set(path, { ...(records.get(path) || {}), ...values });
            },
            async transaction(updateFn) {
              const current = records.get(path) ?? null;
              const next = updateFn(current);
              if (next === undefined) {
                return { committed: false, snapshot: snapshot(current) };
              }
              records.set(path, next);
              return { committed: true, snapshot: snapshot(next) };
            },
          };
        },
      };
    },
    auth() {
      return {
        async createCustomToken(uid, claims) {
          issuedTokens.push({ uid, claims });
          return `signed:${uid}`;
        },
      };
    },
  };
  const env = {
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
      project_id: 'center-code-test',
      client_email: 'server@example.test',
      private_key: TEST_PRIVATE_KEY,
    }),
    FIREBASE_DATABASE_URL: 'https://center-code-test-default-rtdb.example.test',
  };
  const handler = createHandler({ adminSdk, env });
  return { handler, records, issuedTokens };
}

function snapshot(value) {
  return {
    exists: () => value !== null,
    val: () => value,
  };
}

function response() {
  return {
    headers: {},
    statusCode: null,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

function validCodeRecord() {
  return {
    id: CENTER_CODE,
    centerCode: CENTER_CODE,
    studentName: 'أحمد علي',
    studentUid: STUDENT_UID,
    isUsed: false,
    createdBy: 'admin-1',
    createdAt: 1700000000000,
  };
}

describe('center code login endpoint', () => {
  it('normalizes codes and only accepts a bounded ASCII code format', () => {
    assert.strictEqual(normalizeCode('  abcd2345ef '), CENTER_CODE);
    assert.strictEqual(normalizeCode(null), '');
    assert.strictEqual(isValidCodeRecord(validCodeRecord(), CENTER_CODE), true);
    assert.strictEqual(
      isValidCodeRecord({ ...validCodeRecord(), studentName: 'أح' }, CENTER_CODE),
      false
    );
  });

  it('repairs PEM keys whose line breaks were lost in env vars', () => {
    const singleLine = TEST_PRIVATE_KEY.trim().replace(/\n/g, ' ');
    const literalEscapes = TEST_PRIVATE_KEY.trim().replace(/\n/g, '\\n');

    for (const mangled of [singleLine, literalEscapes]) {
      const repaired = normalizePrivateKey(mangled);
      assert.match(repaired, /^-----BEGIN PRIVATE KEY-----\n/);
      assert.doesNotThrow(() => require('crypto').createPrivateKey(repaired));
    }
  });

  it('accepts records created without the optional audit fields', () => {
    const record = validCodeRecord();
    delete record.isUsed;
    delete record.createdBy;

    assert.strictEqual(isValidCodeRecord(record, CENTER_CODE), true);
    assert.strictEqual(isValidCodeRecord({ ...record, createdAt: undefined }, CENTER_CODE), false);
    assert.strictEqual(isValidCodeRecord({ ...record, studentUid: 'center_short' }, CENTER_CODE), false);
  });

  it('issues a reusable custom token for a valid code and provisions its student profile', async () => {
    const harness = createHarness({ [`centerCodes/${CENTER_CODE}`]: validCodeRecord() });
    const res = response();
    await harness.handler(
      { method: 'POST', headers: { host: 'platform.example' }, body: { code: ` ${CENTER_CODE.toLowerCase()} ` } },
      res
    );

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.token, `signed:${STUDENT_UID}`);
    assert.deepStrictEqual(res.body.student, { uid: STUDENT_UID, name: 'أحمد علي' });
    assert.strictEqual(harness.issuedTokens.length, 1);
    assert.strictEqual(harness.records.get(`centerCodes/${CENTER_CODE}`).isUsed, true);
    assert.strictEqual(
      harness.records.get(`students/${STUDENT_UID}/profile`).name,
      'أحمد علي'
    );

    const secondResponse = response();
    await harness.handler(
      { method: 'POST', headers: { host: 'platform.example' }, body: { code: CENTER_CODE } },
      secondResponse
    );
    assert.strictEqual(secondResponse.statusCode, 200, 'a code remains usable after first use');
    assert.strictEqual(harness.issuedTokens.length, 2);
  });

  it('uses the same generic response for unknown codes', async () => {
    const harness = createHarness();
    const res = response();
    await harness.handler(
      { method: 'POST', headers: { host: 'platform.example' }, body: { code: CENTER_CODE } },
      res
    );
    assert.strictEqual(res.statusCode, 401);
    assert.deepStrictEqual(res.body, { error: 'كود السنتر غير صحيح أو غير متاح' });
    assert.strictEqual(harness.issuedTokens.length, 0);
  });

  it('refuses cross-origin requests and methods other than POST', async () => {
    const harness = createHarness();
    const crossOrigin = response();
    await harness.handler(
      { method: 'POST', headers: { host: 'platform.example', origin: 'https://other.example' }, body: { code: CENTER_CODE } },
      crossOrigin
    );
    assert.strictEqual(crossOrigin.statusCode, 403);

    const wrongMethod = response();
    await harness.handler({ method: 'GET', headers: { host: 'platform.example' }, body: {} }, wrongMethod);
    assert.strictEqual(wrongMethod.statusCode, 405);
  });

  it('does not issue a token for a disabled or blocked student account', async () => {
    const harness = createHarness({
      [`centerCodes/${CENTER_CODE}`]: validCodeRecord(),
      [`students/${STUDENT_UID}/profile`]: {
        name: 'أحمد علي',
        phone: 'غير مسجل - كود السنتر',
        grade: 'غير محدد',
        active: false,
      },
    });
    const res = response();
    await harness.handler(
      { method: 'POST', headers: { host: 'platform.example' }, body: { code: CENTER_CODE } },
      res
    );

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(harness.issuedTokens.length, 0);
  });

  it('rejects a blocked center-code account even when its code is valid', async () => {
    const harness = createHarness({
      [`centerCodes/${CENTER_CODE}`]: validCodeRecord(),
      [`students/${STUDENT_UID}/profile`]: {
        name: 'أحمد علي',
        phone: 'كود السنتر',
        grade: 'غير محدد',
        active: true,
        blocked: true,
      },
    });
    const res = response();
    await harness.handler(
      { method: 'POST', headers: { host: 'platform.example' }, body: { code: CENTER_CODE } },
      res
    );

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(harness.issuedTokens.length, 0);
    assert.strictEqual(harness.records.get(`students/${STUDENT_UID}/profile`).blocked, true);
  });
});
