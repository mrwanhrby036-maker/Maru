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

    it('should let admin write a protected video URL and reject URLs in public metadata', async () => {
      const admin = withAdmin();
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
      });

      await assertSucceeds(admin.database().ref('videoContent/video-key').set({
        videoUrl: 'https://play.gumlet.io/embed/test', host: 'gumlet'
      }));
      await assertFails(admin.database().ref('videoCatalog/video-key').set({
        title: 'Physics lesson', course: 'Physics', grade: '12', videoUrl: 'https://play.gumlet.io/embed/test'
      }));
    });

    it('should allow an admin to delete a video by its database key', async () => {
      const admin = withAdmin();
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
        await owner.database().ref('videos/video-key-1').set({ title: 'Test video' });
      });

      await assertSucceeds(admin.database().ref('videos/video-key-1').remove());
    });

    it('should reject a regular student deleting a video', async () => {
      const student = withAdmin('student-video-delete');
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('videos/video-key-2').set({ title: 'Test video' });
      });

      await assertFails(student.database().ref('videos/video-key-2').remove());
    });

    it('should accept legacy string-true admin records for admin writes', async () => {
      const legacyAdmin = withAdmin('legacy-admin');
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('admins/legacy-admin').set('true');
      });

      await assertSucceeds(legacyAdmin.database().ref('videos/video-key-3').set({ title: 'Legacy admin video' }));
    });
  });

  describe('Authenticated platform reads', () => {
    it('should allow signed-in students to read courses but keep private video records admin-only', async () => {
      const student = withAdmin('reader-student');
      await assertSucceeds(student.database().ref('courses').once('value'));
      await assertFails(student.database().ref('videos').once('value'));
    });

    it('should allow the public to read the safe video catalog, but not playback URLs', async () => {
      const guest = env.unauthenticatedContext();
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('videoCatalog/video-1').set({ title: 'Public card', course: 'Physics', grade: '12' });
        await owner.database().ref('videos/video-1').set({ title: 'Public card', courseId: 'physics-1', access: 'للمشتركين فقط' });
        await owner.database().ref('videoContent/video-1').set({ videoUrl: 'https://play.gumlet.io/embed/demo' });
      });

      await assertSucceeds(guest.database().ref('videoCatalog').once('value'));
      await assertFails(guest.database().ref('videoContent/video-1').once('value'));
    });

    it('should allow a logged-in but unsubscribed student to see cards, not playback URLs', async () => {
      const student = withAdmin('unsubscribed-student');
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('videoCatalog/video-2').set({ title: 'Public card', course: 'Physics', grade: '12' });
        await owner.database().ref('videos/video-2').set({ title: 'Public card', courseId: 'physics-1', access: 'للمشتركين فقط' });
        await owner.database().ref('videoContent/video-2').set({ videoUrl: 'https://play.gumlet.io/embed/demo' });
      });

      await assertSucceeds(student.database().ref('videoCatalog/video-2').once('value'));
      await assertFails(student.database().ref('videos/video-2').once('value'));
      await assertFails(student.database().ref('videoContent/video-2').once('value'));
    });

    it('should allow video playback only for students enrolled in its course', async () => {
      const student = withAdmin('enrolled-student');
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('videos/video-3').set({ title: 'Physics lecture', courseId: 'physics-1', access: 'للمشتركين فقط' });
        await owner.database().ref('videoContent/video-3').set({ videoUrl: 'https://play.gumlet.io/embed/demo' });
        await owner.database().ref('students/enrolled-student/enrolledCourses/physics-1').set(true);
      });

      await assertSucceeds(student.database().ref('videoContent/video-3').once('value'));
    });

    it('should allow signed-in users to play explicitly free preview videos', async () => {
      const student = withAdmin('preview-student');
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('videos/free-video').set({ title: 'Free sample', access: 'محاضرة مجانية تجريبية' });
        await owner.database().ref('videoContent/free-video').set({ videoUrl: 'https://play.gumlet.io/embed/free' });
      });

      await assertSucceeds(student.database().ref('videoContent/free-video').once('value'));
    });

    it('should reject public unauthenticated reads of courses and private metadata', async () => {
      const guest = env.unauthenticatedContext();
      await assertFails(guest.database().ref('courses').once('value'));
      await assertFails(guest.database().ref('videos').once('value'));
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
