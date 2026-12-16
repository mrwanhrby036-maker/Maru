const assert = require('assert');
const { createHandler: createDeleteHandler } = require('../api/delete-student');
const { createHandler: createResetHandler } = require('../api/reset-student-password');
const { createHandler: createActivateHandler } = require('../api/activate-pending-students');
const { createHandler: createSubscribeHandler } = require('../api/subscribe-course');

function getAt(data, path) {
  return path.split('/').filter(Boolean).reduce((value, part) => value && value[part], data) ?? null;
}

function setAt(data, path, value) {
  const parts = path.split('/').filter(Boolean);
  const last = parts.pop();
  let node = data;
  for (const part of parts) {
    if (!node[part] || typeof node[part] !== 'object') node[part] = {};
    node = node[part];
  }
  if (value === null) delete node[last];
  else node[last] = value;
}

function snapshot(value) {
  return {
    val: () => value,
    child: (path) => snapshot(getAt(value || {}, path)),
  };
}

function createHarness(initialData = {}) {
  const data = structuredClone(initialData);
  const deletedUsers = [];
  const updatedUsers = [];
  const app = { name: 'test' };
  const adminSdk = {
    apps: [],
    credential: { cert: (serviceAccount) => serviceAccount },
    initializeApp(_options, name) {
      const created = { ...app, name };
      this.apps.push(created);
      return created;
    },
    database() {
      return {
        ref(path = '') {
          const query = { orderBy: null, equalToValue: undefined, hasEqualTo: false };
          const node = {
            orderByChild(field) {
              query.orderBy = field;
              return node;
            },
            equalTo(value) {
              query.equalToValue = value;
              query.hasEqualTo = true;
              return node;
            },
            async get() {
              const raw = getAt(data, path);
              if (!query.hasEqualTo) return snapshot(raw);
              // Simulate the RTDB query: only children whose `orderBy` field
              // equals the given value are returned.
              const filtered = {};
              for (const [key, child] of Object.entries(raw || {})) {
                if (getAt(child, query.orderBy) === query.equalToValue) filtered[key] = child;
              }
              return snapshot(filtered);
            },
            async update(updates) {
              Object.entries(updates).forEach(([key, value]) => setAt(data, key, value));
            },
            async transaction(updateFn) {
              // Mirror the real RTDB semantics: the update function is invoked
              // FIRST with the locally cached value, which is null on a cold
              // instance (no live listener). Returning undefined there aborts
              // locally without contacting the server; returning null counts as
              // a "null guess" that makes the server re-run with the real data.
              const current = getAt(data, path);
              const first = updateFn(null);
              if (first === undefined) return { committed: false, snapshot: snapshot(null) };
              if (first === null) {
                const next = updateFn(structuredClone(current));
                if (next === undefined) return { committed: false, snapshot: snapshot(current) };
                setAt(data, path, next);
                return { committed: true, snapshot: snapshot(next) };
              }
              setAt(data, path, first);
              return { committed: true, snapshot: snapshot(first) };
            },
          };
          return node;
        },
      };
    },
    auth() {
      return {
        async verifyIdToken(token) {
          if (token !== 'admin-token' && token !== 'student-token') throw new Error('invalid token');
          return { uid: token === 'admin-token' ? 'admin-1' : 'student-1' };
        },
        async deleteUser(uid) { deletedUsers.push(uid); },
        async updateUser(uid, values) { updatedUsers.push({ uid, ...values }); },
      };
    },
  };
  const env = {
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
      project_id: 'test-project',
      client_email: 'server@example.test',
      private_key: 'private-key',
    }),
    FIREBASE_DATABASE_URL: 'https://test-project.example.test',
  };
  return {
    data,
    deletedUsers,
    updatedUsers,
    handlers: {
      delete: createDeleteHandler({ adminSdk, env }),
      reset: createResetHandler({ adminSdk, env }),
      activate: createActivateHandler({ adminSdk, env }),
      subscribe: createSubscribeHandler({ adminSdk, env }),
    },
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

function request(body, token = 'admin-token') {
  return {
    method: 'POST',
    headers: { host: 'platform.test', authorization: `Bearer ${token}` },
    body,
  };
}

describe('admin and subscription serverless endpoints', () => {
  it('deletes the Auth identity and private database records for an authorized admin', async () => {
    const h = createHarness({
      admins: { 'admin-1': true },
      students: { 'student-1': { profile: { name: 'Student' }, wallet: 25 } },
      supportChats: { 'student-1': { chat1: {} } },
      presence: { 'student-1': { state: 'online' } },
      pendingWalletCharges: { 'student-1': { req1: {} } },
    });
    const res = response();
    await h.handlers.delete(request({ uid: 'student-1' }), res);
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(h.deletedUsers, ['student-1']);
    assert.strictEqual(getAt(h.data, 'students/student-1'), null);
    assert.strictEqual(getAt(h.data, 'supportChats/student-1'), null);
    assert.strictEqual(getAt(h.data, 'pendingWalletCharges/student-1'), null);
  });

  it('rejects non-admin requests before changing the target password', async () => {
    const h = createHarness({ admins: { 'student-1': false } });
    const res = response();
    await h.handlers.reset(request({ uid: 'other', password: 'longenough' }, 'student-token'), res);
    assert.strictEqual(res.statusCode, 403);
    assert.deepStrictEqual(h.updatedUsers, []);
  });

  it('validates password length and changes the Auth password through Admin SDK', async () => {
    const h = createHarness({ admins: { 'admin-1': true } });
    const invalid = response();
    await h.handlers.reset(request({ uid: 'student-1', password: 'short' }), invalid);
    assert.strictEqual(invalid.statusCode, 400);
    const valid = response();
    await h.handlers.reset(request({ uid: 'student-1', password: 'new-password-123' }), valid);
    assert.strictEqual(valid.statusCode, 200);
    assert.deepStrictEqual(h.updatedUsers, [{ uid: 'student-1', password: 'new-password-123' }]);
  });

  it('activates only inactive, non-blocked student profiles', async () => {
    const h = createHarness({
      admins: { 'admin-1': true },
      students: {
        one: { profile: { active: false } },
        two: { profile: { active: false, blocked: true } },
        three: { profile: { active: true } },
      },
    });
    const res = response();
    await h.handlers.activate(request({}), res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.activated, 1);
    assert.strictEqual(getAt(h.data, 'students/one/profile/active'), true);
    assert.strictEqual(getAt(h.data, 'students/two/profile/active'), false);
  });

  it('atomically debits the current wallet and enrolls a student', async () => {
    const h = createHarness({
      courses: { physics: { title: 'Physics', price: 75 } },
      students: { 'student-1': { profile: { active: true }, wallet: 100 } },
    });
    const res = response();
    await h.handlers.subscribe(request({ courseId: 'physics' }, 'student-token'), res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.balance, 25);
    assert.strictEqual(getAt(h.data, 'students/student-1/wallet'), 25);
    assert.strictEqual(getAt(h.data, 'students/student-1/enrolledCourses/physics/price'), 75);
  });

  it('does not debit an insufficient wallet or enroll twice', async () => {
    const h = createHarness({
      courses: { physics: { title: 'Physics', price: 75 } },
      students: { 'student-1': { profile: { active: true }, wallet: 50 } },
    });
    const insufficient = response();
    await h.handlers.subscribe(request({ courseId: 'physics' }, 'student-token'), insufficient);
    assert.strictEqual(insufficient.statusCode, 409);
    assert.strictEqual(getAt(h.data, 'students/student-1/wallet'), 50);

    h.data.students['student-1'].wallet = 100;
    const enrolled = response();
    await h.handlers.subscribe(request({ courseId: 'physics' }, 'student-token'), enrolled);
    assert.strictEqual(enrolled.statusCode, 200);
    const duplicate = response();
    await h.handlers.subscribe(request({ courseId: 'physics' }, 'student-token'), duplicate);
    assert.strictEqual(duplicate.statusCode, 403);
    assert.strictEqual(getAt(h.data, 'students/student-1/wallet'), 25);
  });
});
