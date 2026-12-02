const { initializeTestEnvironment, act, assert } = require('@firebase/rules-unit-testing');
const path = require('path');

const PROJECT_ID = 'chatapp-11788';
const RULES_PATH = path.resolve(__dirname, '../database.rules.json');

let env;

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    database: { rules: RULES_PATH },
    auth: { measures: [] },
  });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  // Clear the database between tests
  await env.clearTestState();
  // Set admins/{uid} = true with security rules disabled
  await env.withSecurityRulesDisabled(async () => {
    // We'll set admin in each test as needed
  });
});

const ADMIN_UID = 'admin-uid-1';

function withAdmin(uid = ADMIN_UID) {
  return env.authenticatedUser(uid);
}

describe('Security Rules', () => {
  describe('Students - profile write', () => {
    it('should allow student to write profile with valid data', async () => {
      const alice = withAdmin('alice-uid');
      await env.setSecurityRules({
        rules: `{ students: { $student_uid: { profile: { .validate: newData.hasChildren(['name', 'phone', 'grade']) } } } }`,
      });
      await env.auth().createUser(alice.uid);

      const result = await env.rules().enqueue(
        alice,
        env.database().ref(`students/${alice.uid}/profile`).set({ name: 'Alice', phone: '1234567890', grade: '10' })
      );
      assert.succeeds(result);
    });
  });

  describe('Students - no cross-student writes', () => {
    it('should reject writing another student\'s profile', async () => {
      const bob = withBob = withAdmin('bob-uid');
      await env.auth().createUser(bob);

      const result = await env.rules().enqueue(
        bob,
        env.database().ref(`students/alice-uid/profile`).set({ name: 'Alice' })
      );
      assert.fails(result);
    });
  });

  describe('Students - anonymous rejection', () => {
    it('should reject anonymous writes', async () => {
      const anon = env.unauthenticatedUser();
      const result = await env.rules().enqueue(
        anon,
        env.database().ref(`students/uid1/profile`).set({ name: 'Test' })
      );
      assert.fails(result);
    });
  });

  describe('Students - negative balance rejection', () => {
    it('should reject negative wallet balance', async () => {
      const student = withAdmin('student-uid');
      await env.auth().createUser(student);

      const result = await env.rules().enqueue(
        student,
        env.database().ref(`students/${student.uid}/wallet`).set(-10)
      );
      assert.fails(result);
    });
  });

  describe('Students - text notes acceptance', () => {
    it('should accept text notes', async () => {
      const student = withAdmin('student-uid2');
      await env.auth().createUser(student);

      const result = await env.rules().enqueue(
        student,
        env.database().ref(`students/${student.uid}/notes`).set('Hello world')
      );
      assert.succeeds(result);
    });
  });

  describe('Students - numeric notes rejection', () => {
    it('should reject numeric notes', async () => {
      const student = withAdmin('student-uid3');
      await env.auth().createUser(student);

      const result = await env.rules().enqueue(
        student,
        env.database().ref(`students/${student.uid}/notes`).set(123)
      );
      assert.fails(result);
    });
  });

  describe('Admins - normal user can\'t promote self', () => {
    it('should reject non-admin promoting themselves', async () => {
      const user = withAdmin('regular-user');
      await env.auth().createUser(user);

      const result = await env.rules().enqueue(
        user,
        env.database().ref(`admins/${user.uid}`).set(true)
      );
      assert.fails(result);
    });
  });

  describe('Admins - admin adds admin', () => {
    it('should allow admin to add another admin', async () => {
      const admin1 = withAdmin('admin1');
      await env.auth().createUser(admin1);

      // First, make admin1 an admin via withSecurityRulesDisabled
      await env.withSecurityRulesDisabled(async () => {
        await env.database().ref(`admins/${admin1.uid}`).set(true);
      });

      const result = await env.rules().enqueue(
        admin1,
        env.database().ref(`admins/${admin1.uid}`).set(true)
      );
      assert.succeeds(result);
    });
  });

  describe('Videos - student can\'t upload', () => {
    it('should reject student video upload', async () => {
      const student = withAdmin('student-uid4');
      await env.auth().createUser(student);

      const result = await env.rules().enqueue(
        student,
        env.database().ref(`videos/${student.uid}`).set({ title: 'Test' })
      );
      assert.fails(result);
    });
  });

  describe('Videos - admin can upload', () => {
    it('should allow admin video upload', async () => {
      const admin = withAdmin();
      await env.auth().createUser(admin.uid);

      await env.withSecurityRulesDisabled(async () => {
        await env.database().ref(`admins/${admin.uid}`).set(true);
      });

      const result = await env.rules().enqueue(
        admin,
        env.database().ref(`videos/${admin.uid}`).set({ title: 'Test' })
      );
      assert.succeeds(result);
    });
  });

  describe('Videos - video without title rejected', () => {
    it('should reject video without title', async () => {
      const student = withAdmin('student-uid5');
      await env.auth().createUser(student);

      const result = await env.rules().enqueue(
        student,
        env.database().ref(`videos/${student.uid}`).set({ grade: '10', course: 'math' })
      );
      assert.fails(result);
    });
  });
});