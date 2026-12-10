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

  // ---- Lectures: the shapes the admin actually writes -------------------
  describe('Videos - real upload payload (gumlet link + course id)', () => {
    it('should accept the payload produced by the admin upload form', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
      });
      const admin = withAdmin();

      const result = admin.database().ref('videos/-Nlecture1').set({
        title: 'المحاضرة الأولى - الباب الأول',
        grade: 'الصف الثالث الثانوي',
        courseId: '-Ncourse1',
        course: 'الباقة المخفضة الثانية',
        duration: '55 دقيقة',
        access: 'subscribers',
        host: 'gumlet',
        gumletUrl: 'https://play.gumlet.io/embed/6b1716bbda5c7ebac0e148f6',
        gumletAssetId: '6b1716bbda5c7ebac0e148f6',
        sourceUrl: 'https://gumlet.tv/watch/6b1716bbda5c7ebac0e148f6',
        publishedAt: 1700000000000,
        createdBy: ADMIN_UID
      });
      await assertSucceeds(result);
    });

    it('should let a signed-in student read the lecture list', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('videos/-Nlecture1').set({
          title: 'محاضرة تجريبية',
          courseId: '-Ncourse1',
          gumletUrl: 'https://play.gumlet.io/embed/6b1716bbda5c7ebac0e148f6'
        });
      });
      const student = withAdmin('student-uid6');
      await assertSucceeds(student.database().ref('videos').once('value'));
    });
  });

  // ---- publicLectures: guest-visible cards, never the playable url -------
  describe('publicLectures - guest cards', () => {
    it('should let an unauthenticated visitor read the public cards', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('publicLectures/-Nlecture1').set({
          title: 'محاضرة تجريبية',
          courseId: '-Ncourse1',
          course: 'الباقة المخفضة الثانية',
          grade: 'الصف الثالث الثانوي',
          duration: '55 دقيقة',
          access: 'subscribers',
          publishedAt: 1700000000000
        });
      });
      const anon = env.unauthenticatedContext();
      await assertSucceeds(anon.database().ref('publicLectures').once('value'));
    });

    it('should not expose gumletUrl of a subscriber lecture to a guest', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('videos/-Nlecture1').set({
          title: 'محاضرة للمشتركين',
          courseId: '-Ncourse1',
          access: 'subscribers',
          gumletUrl: 'https://play.gumlet.io/embed/6b1716bbda5c7ebac0e148f6'
        });
        await owner.database().ref('publicLectures/-Nlecture1').set({
          title: 'محاضرة للمشتركين',
          courseId: '-Ncourse1',
          access: 'subscribers'
        });
      });
      const anon = env.unauthenticatedContext();
      await assertFails(anon.database().ref('videos/-Nlecture1/gumletUrl').once('value'));
    });

    it('should not let a student publish public lecture cards', async () => {
      const student = withAdmin('student-uid7');
      const result = student.database().ref('publicLectures/-Nfake').set({
        title: 'محاضرة مزيفة',
        courseId: '-Ncourse1'
      });
      await assertFails(result);
    });
  });

  // ---- Courses: public catalogue, admin-only writes ---------------------
  describe('Courses - catalogue', () => {
    it('should let an unauthenticated visitor read courses', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('courses/-Ncourse1').set({ title: 'كورس', price: 175 });
      });
      const anon = env.unauthenticatedContext();
      await assertSucceeds(anon.database().ref('courses').once('value'));
    });

    it('should reject a student creating a course', async () => {
      const student = withAdmin('student-uid8');
      const result = student.database().ref('courses/-NcourseX').set({ title: 'كورس مزيف', price: 1 });
      await assertFails(result);
    });
  });

  // ---- Enrolment: what actually unlocks a lecture -----------------------
  describe('Enrolment - enrolledCourses shapes', () => {
    it('should allow an admin to enrol a student with enrolledCourses/{id}: true', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
        await owner.database().ref('students/student-uid9/profile').set({
          name: 'طالب', phone: '01000000000', grade: '3sec', active: true
        });
      });
      const admin = withAdmin();
      const result = admin.database().ref('students/student-uid9/enrolledCourses/-Ncourse1').set(true);
      await assertSucceeds(result);
    });

    it('should still accept the legacy { courseId } enrolment object', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
        await owner.database().ref('students/student-uid10/profile').set({
          name: 'طالب', phone: '01000000000', grade: '3sec', active: true
        });
      });
      const admin = withAdmin();
      const result = admin.database().ref('students/student-uid10/enrolledCourses/-Ncourse1')
        .set({ courseId: '-Ncourse1' });
      await assertSucceeds(result);
    });

    it('should reject a non-string enrolment value', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
        await owner.database().ref('students/student-uid11/profile').set({
          name: 'طالب', phone: '01000000000', grade: '3sec', active: true
        });
      });
      const admin = withAdmin();
      const result = admin.database().ref('students/student-uid11/enrolledCourses/-Ncourse1').set(42);
      await assertFails(result);
    });
  });
});
