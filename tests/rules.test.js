const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const fs = require('fs');
const path = require('path');

const PROJECT_ID = 'chatapp-11788';
const RULES_PATH = path.resolve(__dirname, '../database.rules.json');

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    // The rules must be the file CONTENT (a string), not the file path.
    database: { rules: fs.readFileSync(RULES_PATH, 'utf8') },
    auth: { measures: [] },
  });
});

after(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  // Clear the database between tests
  await env.clearDatabase();
});

const ADMIN_UID = 'admin-uid-1';

// Authenticated mock context for the given uid (rules only see auth.uid).
function withAdmin(uid = ADMIN_UID) {
  return env.authenticatedContext(uid);
}

describe('Security Rules', () => {
  describe('Students - profile write', () => {
    it('should allow student to write profile with valid data', async () => {
      const alice = withAdmin('alice-uid');

      const result = alice.database()
        .ref(`students/alice-uid/profile`)
        .set({ name: 'Alice', phone: '1234567890', grade: '10', active: false });
      await assertSucceeds(result);
    });
  });

  describe('Students - no cross-student writes', () => {
    it('should reject writing another student\'s profile', async () => {
      const bob = withAdmin('bob-uid');

      const result = bob.database()
        .ref(`students/alice-uid/profile`)
        .set({ name: 'Alice' });
      await assertFails(result);
    });
  });

  describe('Students - anonymous rejection', () => {
    it('should reject anonymous writes', async () => {
      const anon = env.unauthenticatedContext();
      const result = anon.database()
        .ref(`students/uid1/profile`)
        .set({ name: 'Test' });
      await assertFails(result);
    });
  });

  describe('Students - negative balance rejection', () => {
    it('should reject negative wallet balance', async () => {
      const student = withAdmin('student-uid');

      const result = student.database()
        .ref(`students/student-uid/wallet`)
        .set(-10);
      await assertFails(result);
    });
  });

  describe('Students - text notes acceptance', () => {
    it('should accept text notes', async () => {
      const student = withAdmin('student-uid2');

      const result = student.database()
        .ref(`students/student-uid2/notes`)
        .set('Hello world');
      await assertSucceeds(result);
    });
  });

  describe('Students - numeric notes rejection', () => {
    it('should reject numeric notes', async () => {
      const student = withAdmin('student-uid3');

      const result = student.database()
        .ref(`students/student-uid3/notes`)
        .set(123);
      await assertFails(result);
    });
  });

  describe('Admins - normal user can\'t promote self', () => {
    it('should reject non-admin promoting themselves', async () => {
      const user = withAdmin('regular-user');

      const result = user.database()
        .ref(`admins/regular-user`)
        .set(true);
      await assertFails(result);
    });
  });

  describe('Admins - admin adds admin', () => {
    it('should allow admin to add another admin', async () => {
      const admin1 = withAdmin('admin1');

      // First, make admin1 an admin via withSecurityRulesDisabled
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/admin1`).set(true);
      });

      const result = admin1.database()
        .ref(`admins/admin1`)
        .set(true);
      await assertSucceeds(result);
    });
  });

  describe('Courses - guests can browse (public catalogue)', () => {
    it('lets a signed-out visitor read the course list', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('courses/course-1').set({ title: 'الفيزياء', price: 100 });
      });

      const anon = env.unauthenticatedContext();
      await assertSucceeds(anon.database().ref('courses').once('value'));
    });

    it('still rejects a signed-out visitor writing a course', async () => {
      const anon = env.unauthenticatedContext();
      const result = anon.database().ref('courses/hacked').set({ title: 'مجاني', price: 1 });
      await assertFails(result);
    });

    it('still rejects a signed-out visitor writing a video', async () => {
      const anon = env.unauthenticatedContext();
      const result = anon.database().ref('videos/free').set({ title: 'Free lecture' });
      await assertFails(result);
    });
  });

  describe('Lesson index - public list of what a course contains', () => {
    it('lets a signed-out visitor read the lesson index', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('lessonIndex/course-1/l1').set({ title: 'المحاضرة الأولى', duration: '45 دقيقة', index: 1 });
      });

      const anon = env.unauthenticatedContext();
      const snap = await anon.database().ref('lessonIndex').once('value');
      assert.deepStrictEqual(snap.val()['course-1'].l1.title, 'المحاضرة الأولى');
    });

    it('allows an admin to atomically replace the full lesson index', async () => {
      const admin = withAdmin();
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
      });

      const result = admin.database().ref('lessonIndex').set({
        'course-1': {
          l1: { title: 'المحاضرة الأولى', duration: '45 دقيقة', access: 'اشتراك', index: 1 },
        },
      });
      await assertSucceeds(result);
    });

    it('never exposes a video URL through the lesson index', async () => {
      const admin = withAdmin();
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
      });

      // The public node is validated to title/duration/index only, so an admin
      // (or anything else) cannot park a playback URL there for guests.
      const result = admin.database()
        .ref('lessonIndex/course-1/l1')
        .set({ title: 'ok', gumletUrl: 'https://play.gumlet.io/embed/secret' });
      await assertFails(result);
    });

    it('allows the safe access label the course page renders', async () => {
      const admin = withAdmin();
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
      });

      await assertSucceeds(admin.database()
        .ref('lessonIndex/course-1/l1')
        .set({ title: 'عربي 2', duration: '6/2/26', access: 'محاضرة مجانية تجريبية', index: 1 }));
    });

    it('rejects a lesson without a title', async () => {
      const admin = withAdmin();
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
      });

      const result = admin.database().ref('lessonIndex/course-1/l1').set({ duration: '45' });
      await assertFails(result);
    });
  });

  describe('Videos - student can\'t upload', () => {
    it('should reject student video upload', async () => {
      const student = withAdmin('student-uid4');

      const result = student.database()
        .ref(`videos/student-uid4`)
        .set({ title: 'Test' });
      await assertFails(result);
    });
  });

  describe('Videos - admin can upload', () => {
    it('should allow admin video upload', async () => {
      const admin = withAdmin();

      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
      });

      const result = admin.database()
        .ref(`videos/${ADMIN_UID}`)
        .set({ title: 'Test' });
      await assertSucceeds(result);
    });
  });

  describe('Videos - video without title rejected', () => {
    it('should reject video without title', async () => {
      const student = withAdmin('student-uid5');

      const result = student.database()
        .ref(`videos/student-uid5`)
        .set({ grade: '10', course: 'math' });
      await assertFails(result);
    });
  });
});
