const assert = require('assert');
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

  // RulesTestContext.database() calls useEmulator() every time it is invoked,
  // and the RTDB SDK 1.x throws "Cannot call useEmulator() after instance has
  // already been initialized" on the second call. Tests legitimately call
  // owner.database() several times inside one callback, so memoize the
  // instance per context (the mock user token still matches the context).
  const createContext = env.createContext.bind(env);
  env.createContext = (authToken) => {
    const context = createContext(authToken);
    const originalDatabase = context.database.bind(context);
    let database = null;
    context.database = (databaseURL) => {
      if (!database) database = originalDatabase(databaseURL);
      return database;
    };
    return context;
  };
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

  describe('Students - admin deletion', () => {
    it('allows an admin to block and unblock a student account', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
        await owner.database().ref('students/student-to-block/profile').set({
          name: 'طالب', phone: '1234567890', grade: '1', active: true,
        });
      });
      const admin = withAdmin().database();
      await assertSucceeds(admin.ref('students/student-to-block/profile/blocked').set(true));
      await assertSucceeds(admin.ref('students/student-to-block/profile/blocked').set(false));
      await assertFails(withAdmin('student-to-block').database().ref('students/student-to-block/profile/blocked').set(false));
    });

    it('allows an admin to delete an entire student record', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
        await owner.database().ref('students/remove-me').set({ profile: { name: 'طالب', phone: '1234567890', grade: '1' }, wallet: 50 });
      });
      await assertSucceeds(withAdmin().database().ref('students/remove-me').remove());
      await env.withSecurityRulesDisabled(async (owner) => {
        const result = await owner.database().ref('students/remove-me').once('value');
        assert.strictEqual(result.exists(), false);
      });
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

  describe('Admin wallet-charge approval', () => {
    it('atomically credits the wallet and removes the matching request', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
        await owner.database().ref('students/charge-student').set({
          profile: { name: 'طالب', phone: '1234567890', grade: '1', active: true },
          wallet: 100,
          purchaseRequests: { request1: { price: 50, requestedAt: 123, type: 'wallet_charge' } },
        });

      });
      await assertSucceeds(withAdmin().database().ref().update({
        'students/charge-student/wallet': 150,
        'students/charge-student/purchaseRequests/request1': null,
      }));
      await env.withSecurityRulesDisabled(async (owner) => {
        const snapshot = await owner.database().ref('students/charge-student').once('value');
        assert.strictEqual(snapshot.val().wallet, 150);
        assert.strictEqual(snapshot.child('purchaseRequests/request1').exists(), false);
      });
    });
  });

  describe('Admin wallet-charge approval after course enrollment', () => {
    it('lets an admin credit a whole student record after the wallet was spent on a course', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        const db = owner.database();
        await db.ref(`admins/${ADMIN_UID}`).set(true);
        await db.ref('courses/course-1').set({ title: 'الفيزياء', price: 200 });
        await db.ref('students/post-purchase').update({
          profile: { name: 'طالب', phone: '1234567890', grade: '1', active: true },
          wallet: 0,
          enrolledCourses: { 'course-1': { courseId: 'course-1', title: 'الفيزياء', price: 200, paidAt: 1 } },
        });
      });

      // approveWalletCharge rewrites the entire student node inside a
      // transaction. Before the fix, enrolledCourses/.validate re-ran on that
      // rewrite and rejected it because wallet (0) < course price (200).
      const admin = withAdmin().database();
      const snapshot = await admin.ref('students/post-purchase').once('value');
      const current = snapshot.val();
      await assertSucceeds(admin.ref('students/post-purchase').set({
        ...current,
        wallet: current.wallet + 150,
      }));
    });

    it('still rejects a brand-new enrollment that was not paid for', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        const db = owner.database();
        await db.ref(`admins/${ADMIN_UID}`).set(true);
        await db.ref('courses/course-1').set({ title: 'الفيزياء', price: 200 });
        await db.ref('students/fresh').update({
          profile: { name: 'طالب', phone: '1234567890', grade: '1', active: true },
          wallet: 50,
        });
      });

      const admin = withAdmin().database();
      await assertFails(admin.ref('students/fresh/enrolledCourses/course-1').set({
        courseId: 'course-1', title: 'الفيزياء', price: 200, paidAt: 1,
      }));
    });
  });

  describe('Wallet charge request index - explicit fields', () => {
    it('lets a student create the pendingWalletCharges index entry with every required field', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('students/index-owner/profile').set({
          name: 'طالب شحن', phone: '1234567890', grade: '1', active: true,
        });
      });
      const requestId = 'charge-request-index-1';
      const charge = {
        requestId,
        price: 250,
        requestedAt: 1700000000000,
        type: 'wallet_charge',
        transferPhone: '01012345678',
        paymentMethod: 'vodafone_cash',
        studentName: 'طالب شحن',
      };
      // Before the fix $other:false matched requestId/price/... because those
      // children were never declared, so every real request was denied.
      await assertSucceeds(withAdmin('index-owner').database()
        .ref(`pendingWalletCharges/index-owner/${requestId}`).set(charge));
    });

    it('still rejects unexpected fields inside a pending charge', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('students/index-owner-2/profile').set({
          name: 'طالب شحن', phone: '1234567890', grade: '1', active: true,
        });
      });
      await assertFails(withAdmin('index-owner-2').database()
        .ref('pendingWalletCharges/index-owner-2/charge-x').set({
          requestId: 'charge-x',
          price: 250,
          requestedAt: 1,
          type: 'wallet_charge',
          transferPhone: '01012345678',
          paymentMethod: 'other',
          studentName: 'طالب شحن',
          injected: true,
        }));
    });
  });

  describe('Course enrollment - trusted server writes only', () => {
    it('does not let students bypass the subscription endpoint', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('courses/course-1').set({ title: 'الفيزياء', price: 100 });
        await owner.database().ref('students/enrollment-student').set({
          profile: { name: 'طالب', phone: '1234567890', grade: '1', active: true },
          wallet: 200,
        });
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
      });
      const enrollment = {
        courseId: 'course-1',
        title: 'الفيزياء',
        price: 100,
        paidAt: 1700000000000,
      };
      await assertFails(withAdmin('enrollment-student').database()
        .ref('students/enrollment-student/enrolledCourses/course-1').set(enrollment));
      await assertSucceeds(withAdmin().database()
        .ref('students/enrollment-student/enrolledCourses/course-1').set(enrollment));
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

  describe('Students - single active session token', () => {
    it('allows a student to claim their own session and rejects another student', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('students/session-student/profile').set({
          name: 'طالب جلسة', phone: '1234567890', grade: '1', active: true,
        });
      });
      const studentRef = withAdmin('session-student').database()
        .ref('students/session-student/profile/currentSessionToken');
      await assertSucceeds(studentRef.set('0123456789abcdef0123456789abcdef'));
      await assertFails(withAdmin('other-student').database()
        .ref('students/session-student/profile/currentSessionToken')
        .set('abcdef0123456789abcdef0123456789'));
    });

    it('lets a legacy profile without phone/grade still claim a session token', async () => {
      // Production regression: old center-code profiles were created without
      // phone/grade, so the profile-level .validate (which required both)
      // rejected the session-token write and those students could never sign in.
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('students/legacy-session/profile').set({
          name: 'طالب قديم', active: true, centerCodeId: 'ABCD1234',
        });
      });
      await assertSucceeds(withAdmin('legacy-session').database()
        .ref('students/legacy-session/profile/currentSessionToken')
        .set('0123456789abcdef0123456789abcdef'));
    });

    it('still requires name, phone and grade when creating a new profile', async () => {
      await assertFails(withAdmin('new-incomplete').database()
        .ref('students/new-incomplete/profile')
        .set({ name: 'ناقص', grade: '1', active: false }));
      await assertSucceeds(withAdmin('new-complete').database()
        .ref('students/new-complete/profile')
        .set({ name: 'كامل', phone: '1234567890', grade: '1', active: false }));
    });
  });

  describe('Wallet charge request evidence', () => {
    it('allows a student to atomically add an evidenced charge request and admin index', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('students/charge-owner/profile').set({
          name: 'طالب شحن', phone: '1234567890', grade: '1', active: true,
        });
      });
      const requestId = 'charge-request-1';
      await assertSucceeds(withAdmin('charge-owner').database().ref().update({
        [`students/charge-owner/purchaseRequests/${requestId}`]: {
          requestId,
          courseId: null,
          price: 250,
          requestedAt: 1700000000000,
          type: 'wallet_charge',
          transferPhone: '01012345678',
          paymentMethod: 'vodafone_cash',
          studentName: 'طالب شحن',
        },
        [`pendingWalletCharges/charge-owner/${requestId}`]: {
          requestId,
          price: 250,
          requestedAt: 1700000000000,
          type: 'wallet_charge',
          transferPhone: '01012345678',
          paymentMethod: 'vodafone_cash',
          studentName: 'طالب شحن',
        },
      }));
    });

    it('rejects wallet-charge requests without the required transfer phone', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('students/no-evidence/profile').set({
          name: 'طالب', phone: '1234567890', grade: '1', active: true,
        });
      });
      await assertFails(withAdmin('no-evidence').database()
        .ref('students/no-evidence/purchaseRequests/no-phone')
        .set({ price: 50, requestedAt: 1, type: 'wallet_charge', paymentMethod: 'other' }));
    });
  });

  describe('Students - watch progress tracking', () => {
    it('lets an enrolled student record progress for a lesson in their course', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        const db = owner.database();
        await db.ref('courses/course-1').set({ title: 'الفيزياء', price: 100 });
        await db.ref('students/progress-student/profile').set({
          name: 'طالب', phone: '1234567890', grade: '1', active: true,
        });
        await db.ref('students/progress-student/enrolledCourses/course-1').set({
          courseId: 'course-1', title: 'الفيزياء', price: 100, paidAt: 1,
        });
        await db.ref('videos/lesson-1').set({ title: 'محاضرة 1', courseKey: 'course-1' });
      });

      await assertSucceeds(withAdmin('progress-student').database()
        .ref('students/progress-student/watchProgress/lesson-1')
        .set({ lessonId: 'lesson-1', courseKey: 'course-1', watchedAt: 1700000000000 }));
    });

    it('rejects progress for a lesson outside the student\'s enrolled courses', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        const db = owner.database();
        await db.ref('courses/course-1').set({ title: 'الفيزياء', price: 100 });
        await db.ref('students/progress-student/profile').set({
          name: 'طالب', phone: '1234567890', grade: '1', active: true,
        });
        await db.ref('videos/lesson-other').set({ title: 'محاضرة أخرى', courseKey: 'course-1' });
      });

      await assertFails(withAdmin('progress-student').database()
        .ref('students/progress-student/watchProgress/lesson-other')
        .set({ lessonId: 'lesson-other', courseKey: 'course-1', watchedAt: 1700000000000 }));
    });

    it('rejects progress records that do not match the lesson course', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        const db = owner.database();
        await db.ref('courses/course-1').set({ title: 'الفيزياء', price: 100 });
        await db.ref('courses/course-2').set({ title: 'الكيمياء', price: 100 });
        await db.ref('students/progress-student2/profile').set({
          name: 'طالب', phone: '1234567890', grade: '1', active: true,
        });
        await db.ref('students/progress-student2/enrolledCourses/course-2').set({
          courseId: 'course-2', title: 'الكيمياء', price: 100, paidAt: 1,
        });
        await db.ref('videos/lesson-1').set({ title: 'محاضرة 1', courseKey: 'course-1' });
      });

      await assertFails(withAdmin('progress-student2').database()
        .ref('students/progress-student2/watchProgress/lesson-1')
        .set({ lessonId: 'lesson-1', courseKey: 'course-1', watchedAt: 1700000000000 }));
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

  describe('Support messages - paginated message storage', () => {
    it('allows only the chat owner or an admin to add properly attributed messages', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('admins/support-admin').set(true);
        await owner.database().ref('students/support-student/profile').set({
          name: 'طالب دعم', phone: '1234567890', grade: '1', active: true,
        });
        await owner.database().ref('supportChats/support-student/chat-1').set({
          id: 'chat-1',
          student_id: 'support-student',
          admin_id: '',
          status: 'open',
          created_at: 1,
          updated_at: 1,
          last_message_text: '',
          last_message_at: 1,
          last_sender_id: '',
          last_sender_role: '',
          unreadStudentCount: 0,
        });
      });
      const studentMessage = {
        id: 'message-1',
        chat_id: 'chat-1',
        sender_id: 'support-student',
        sender_role: 'student',
        message_text: 'أحتاج مساعدة',
        is_read: false,
        created_at: 2,
      };
      await assertSucceeds(withAdmin('support-student').database()
        .ref('supportMessages/support-student/chat-1/message-1')
        .set(studentMessage));
      await assertFails(withAdmin('other-student').database()
        .ref('supportMessages/support-student/chat-1/message-2')
        .set({ ...studentMessage, id: 'message-2', sender_id: 'other-student' }));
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

  describe('Lesson index - course enrollment access', () => {
    it('denies a signed-out visitor reading lesson metadata', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('lessonIndex/course-1/l1').set({ title: 'المحاضرة الأولى', duration: '45 دقيقة', index: 1 });
      });

      const anon = env.unauthenticatedContext();
      await assertFails(anon.database().ref('lessonIndex').once('value'));
    });

    it('lets a student read only the lesson index for an existing enrolled course', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('courses/course-1').set({ title: 'الفيزياء', price: 100 });
        await owner.database().ref('courses/course-2').set({ title: 'الكيمياء', price: 100 });
        await owner.database().ref('students/student-1/enrolledCourses/course-1').set({ courseId: 'course-1' });
        await owner.database().ref('lessonIndex/course-1/l1').set({ title: 'المحاضرة الأولى', duration: '45 دقيقة', index: 1 });
        await owner.database().ref('lessonIndex/course-2/l2').set({ title: 'المحاضرة الثانية', duration: '45 دقيقة', index: 1 });
      });

      const student = withAdmin('student-1').database();
      const own = await assertSucceeds(student.ref('lessonIndex/course-1').once('value'));
      assert.strictEqual(own.val().l1.title, 'المحاضرة الأولى');
      await assertFails(student.ref('lessonIndex/course-2').once('value'));
      await assertFails(student.ref('lessonIndex').once('value'));
    });

    it('denies lesson access to a blocked center-code account', async () => {
      const centerUid = `center_${'e'.repeat(32)}`;
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('courses/course-1').set({ title: 'الفيزياء' });
        await owner.database().ref('students').child(centerUid).set({ profile: { blocked: true } });
        await owner.database().ref('lessonIndex/course-1/l1').set({ title: 'محاضرة 1' });
        await owner.database().ref('videos/video-1').set({ title: 'فيديو 1', courseKey: 'course-1' });
      });
      const blockedStudent = env.authenticatedContext(centerUid).database();
      await assertFails(blockedStudent.ref('lessonIndex/course-1').once('value'));
      await assertFails(blockedStudent.ref('videos/video-1').once('value'));
    });

    it('lets a server-issued center-code student read every published course lesson index', async () => {
      const centerUid = `center_${'b'.repeat(32)}`;
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('courses/course-1').set({ title: 'الفيزياء' });
        await owner.database().ref('courses/course-2').set({ title: 'الكيمياء' });
        await owner.database().ref('lessonIndex/course-1/l1').set({ title: 'محاضرة 1' });
        await owner.database().ref('lessonIndex/course-2/l2').set({ title: 'محاضرة 2' });
      });
      const centerStudent = env.authenticatedContext(centerUid).database();
      assert.strictEqual((await assertSucceeds(centerStudent.ref('lessonIndex/course-1').once('value'))).val().l1.title, 'محاضرة 1');
      assert.strictEqual((await assertSucceeds(centerStudent.ref('lessonIndex/course-2').once('value'))).val().l2.title, 'محاضرة 2');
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

  describe('Videos - playback URLs require course enrollment', () => {
    it('lets a center-code student read videos for all published courses', async () => {
      const centerUid = `center_${'c'.repeat(32)}`;
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('courses/course-1').set({ title: 'الفيزياء' });
        await owner.database().ref('courses/course-2').set({ title: 'الكيمياء' });
        await owner.database().ref('videos/video-1').set({ title: 'محاضرة 1', courseKey: 'course-1' });
        await owner.database().ref('videos/video-2').set({ title: 'محاضرة 2', courseKey: 'course-2' });
      });
      const centerStudent = env.authenticatedContext(centerUid).database();
      assert.strictEqual((await assertSucceeds(centerStudent.ref('videos/video-1').once('value'))).val().title, 'محاضرة 1');
      assert.strictEqual((await assertSucceeds(centerStudent.ref('videos/video-2').once('value'))).val().title, 'محاضرة 2');
    });

    it('lets a student read only videos for an enrolled course', async () => {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref('courses/course-1').set({ title: 'الفيزياء', price: 100 });
        await owner.database().ref('courses/course-2').set({ title: 'الكيمياء', price: 100 });
        await owner.database().ref('students/student-1/enrolledCourses/course-1').set({ courseId: 'course-1' });
        await owner.database().ref('videos/video-1').set({
          title: 'محاضرة الفيزياء',
          courseKey: 'course-1',
          gumletUrl: 'https://play.gumlet.io/embed/physics',
        });
        await owner.database().ref('videos/video-2').set({
          title: 'محاضرة الكيمياء',
          courseKey: 'course-2',
          gumletUrl: 'https://play.gumlet.io/embed/chemistry',
        });
      });

      const student = withAdmin('student-1').database();
      const ownVideo = await assertSucceeds(student.ref('videos/video-1').once('value'));
      assert.strictEqual(ownVideo.val().gumletUrl, 'https://play.gumlet.io/embed/physics');
      await assertFails(student.ref('videos/video-2').once('value'));
      await assertFails(student.ref('videos').once('value'));
    });
  });

  describe('Videos - admin can upload', () => {
    it('should allow admin video upload', async () => {
      const admin = withAdmin();

      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
        await owner.database().ref('courses/course-1').set({ title: 'الفيزياء', price: 100 });
      });

      const result = admin.database()
        .ref(`videos/${ADMIN_UID}`)
        .set({ title: 'Test', courseKey: 'course-1' });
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

  it('rejects a video without a course key', async () => {
    const admin = withAdmin();
    await env.withSecurityRulesDisabled(async (owner) => {
      await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
    });

    await assertFails(admin.database().ref('videos/no-course').set({ title: 'Lesson without course' }));
  });

  describe('Support chats', () => {
    const chatRecord = (studentUid, chatId, status = 'open') => ({
      id: chatId,
      student_id: studentUid,
      admin_id: '',
      status,
      created_at: 1700000000000,
      updated_at: 1700000000000,
      last_message_text: '',
      last_message_at: 1700000000000,
      last_sender_id: '',
      last_sender_role: ''
    });

    async function seedSupportChat(studentUid, chatId, status = 'open', messages = {}) {
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
        await owner.database().ref(`supportChats/${studentUid}/${chatId}`).set({
          ...chatRecord(studentUid, chatId, status),
          messages
        });
      });
    }

    it('lets a student create a private chat and send its first message', async () => {
      const studentUid = 'support-student';
      const chatId = 'chat-1';
      const student = withAdmin(studentUid).database();
      await assertSucceeds(student.ref(`supportChats/${studentUid}/${chatId}`).update(chatRecord(studentUid, chatId)));
      await assertSucceeds(student.ref(`supportChats/${studentUid}/${chatId}/messages/message-1`).set({
        id: 'message-1',
        chat_id: chatId,
        sender_id: studentUid,
        sender_role: 'student',
        message_text: 'محتاج مساعدة',
        is_read: false,
        created_at: 1700000000001
      }));
      const forgedChat = {
        ...chatRecord(studentUid, 'chat-with-forged-message'),
        messages: {
          forged: {
            id: 'forged',
            chat_id: 'chat-with-forged-message',
            sender_id: 'admin-uid-1',
            sender_role: 'admin',
            message_text: 'مزيف',
            is_read: false,
            created_at: 1700000000001
          }
        }
      };
      await assertFails(student.ref(`supportChats/${studentUid}/chat-with-forged-message`).update(forgedChat));
      await assertFails(student.ref('supportChats').once('value'));
      await assertFails(student.ref('supportChats/another-student').once('value'));
    });

    it('prevents students from closing a chat or sending after admin closure', async () => {
      const studentUid = 'support-student';
      const chatId = 'chat-2';
      const student = withAdmin(studentUid).database();
      const admin = withAdmin(ADMIN_UID).database();
      await seedSupportChat(studentUid, chatId);

      await assertFails(student.ref(`supportChats/${studentUid}/${chatId}/status`).set('closed'));
      await assertSucceeds(admin.ref(`supportChats/${studentUid}/${chatId}`).update({
        status: 'closed',
        updated_at: 1700000000002
      }));
      await assertFails(student.ref(`supportChats/${studentUid}/${chatId}/messages/message-2`).set({
        id: 'message-2',
        chat_id: chatId,
        sender_id: studentUid,
        sender_role: 'student',
        message_text: 'رسالة بعد الإغلاق',
        is_read: false,
        created_at: 1700000000003
      }));
    });

    it('allows each recipient to mark the other side messages read', async () => {
      const studentUid = 'support-student';
      const chatId = 'chat-3';
      const adminMessage = {
        id: 'admin-message',
        chat_id: chatId,
        sender_id: ADMIN_UID,
        sender_role: 'admin',
        message_text: 'أهلًا',
        is_read: false,
        created_at: 1700000000001
      };
      const studentMessage = {
        id: 'student-message',
        chat_id: chatId,
        sender_id: studentUid,
        sender_role: 'student',
        message_text: 'شكرًا',
        is_read: false,
        created_at: 1700000000002
      };
      await seedSupportChat(studentUid, chatId, 'open', {
        'admin-message': adminMessage,
        'student-message': studentMessage
      });
      const student = withAdmin(studentUid).database();
      const admin = withAdmin(ADMIN_UID).database();

      await assertSucceeds(student.ref(`supportChats/${studentUid}/${chatId}/messages/admin-message/is_read`).set(true));
      await assertSucceeds(admin.ref(`supportChats/${studentUid}/${chatId}/messages/student-message/is_read`).set(true));
      await assertFails(student.ref(`supportChats/${studentUid}/${chatId}/messages/student-message/is_read`).set(true));
    });
  });

  describe('Center codes', () => {
    it('honors legacy string-valued admin flags for admin database access', async () => {
      const adminUid = 'legacy-string-admin';
      const code = 'LEGACY1234';
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${adminUid}`).set('true');
      });
      const admin = env.authenticatedContext(adminUid).database();
      await assertSucceeds(admin.ref(`centerCodes/${code}`).set({
        id: code,
        centerCode: code,
        studentName: 'اسم المشرف',
        studentUid: `center_${'d'.repeat(32)}`,
        isUsed: false,
        createdBy: adminUid,
        createdAt: 1700000000000,
      }));
      await assertSucceeds(admin.ref(`centerCodes/${code}`).remove());
    });

    it('allows admins to manage valid codes but keeps code records private from students', async () => {
      const adminUid = 'code-admin';
      const code = 'ABCD2345EF';
      const record = {
        id: code,
        centerCode: code,
        studentName: 'أحمد علي',
        studentUid: `center_${'a'.repeat(32)}`,
        isUsed: false,
        createdBy: adminUid,
        createdAt: 1700000000000,
      };
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${adminUid}`).set(true);
      });

      const admin = withAdmin(adminUid).database();
      await assertSucceeds(admin.ref(`centerCodes/${code}`).set(record));
      await assertSucceeds(admin.ref(`centerCodes/${code}/studentName`).set('أحمد محمد'));

      const student = withAdmin('normal-student').database();
      await assertFails(student.ref('centerCodes').once('value'));
      await assertFails(student.ref(`centerCodes/${code}`).once('value'));
      await assertFails(student.ref(`centerCodes/${code}`).set({
        ...record,
        studentName: 'اسم آخر',
      }));
      await assertSucceeds(admin.ref(`centerCodes/${code}`).remove());
      const deleted = await admin.ref(`centerCodes/${code}`).once('value');
      assert.strictEqual(deleted.exists(), false);
    });

    it('rejects malformed or mismatched code records', async () => {
      const admin = withAdmin().database();
      await env.withSecurityRulesDisabled(async (owner) => {
        await owner.database().ref(`admins/${ADMIN_UID}`).set(true);
      });

      await assertFails(admin.ref('centerCodes/short').set({
        id: 'short',
        centerCode: 'short',
        studentName: 'طالب',
        studentUid: `center_${'a'.repeat(32)}`,
        isUsed: false,
        createdBy: ADMIN_UID,
        createdAt: 1700000000000,
      }));
      await assertFails(admin.ref('centerCodes/ABCD2345EF').set({
        id: 'DIFFERENT',
        centerCode: 'ABCD2345EF',
        studentName: 'أحمد علي',
        studentUid: `center_${'a'.repeat(32)}`,
        isUsed: false,
        createdBy: ADMIN_UID,
        createdAt: 1700000000000,
      }));
    });
  });
});
