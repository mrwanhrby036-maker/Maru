const { json, sameOrigin, createFirebaseContext } = require('../lib/firebase-admin-auth');

function requestBody(body) {
  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return {};
    }
  }
  return body && typeof body === 'object' ? body : {};
}

function createHandler({ adminSdk, env = process.env }) {
  let context;
  function getContext() {
    if (!context) context = createFirebaseContext(adminSdk, env);
    return context;
  }

  return async function handler(req, res) {
    if (!sameOrigin(req)) return json(res, 403, { error: 'Cross-origin requests are not allowed' });
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
    try {
      const firebase = getContext();
      const authorization = req.headers.authorization || '';
      const match = /^Bearer\s+(.+)$/i.exec(authorization);
      if (!match) return json(res, 401, { error: 'يجب تسجيل الدخول أولاً' });
      const identity = await firebase.auth.verifyIdToken(match[1]);
      const uid = identity.uid;
      const { courseId } = requestBody(req.body);
      if (typeof courseId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(courseId)) {
        return json(res, 400, { error: 'معرّف الكورس غير صالح' });
      }
      if (/^center_[a-f0-9]{32}$/.test(uid)) {
        return json(res, 403, { error: 'حساب كود السنتر لديه صلاحية الكورسات المتاحة بالفعل' });
      }
      const courseSnapshot = await firebase.database.ref(`courses/${courseId}`).get();
      const course = courseSnapshot.val();
      const price = Number(course && course.price);
      if (!course || course.archived === true || !Number.isFinite(price) || price <= 0) {
        return json(res, 404, { error: 'الكورس غير متاح للاشتراك حالياً' });
      }

      const studentRef = firebase.database.ref(`students/${uid}`);
      let failure = '';
      const result = await studentRef.transaction((student) => {
        // Realtime Database runs the update function FIRST with the locally
        // cached value, which is `null` on a cold serverless instance (no live
        // listener). Returning `undefined` here would abort the transaction
        // locally, before the server is ever contacted, so an active student
        // would get "الحساب غير مفعل أو محظور". Returning `null` keeps the
        // transaction alive: the server sees the hash mismatch, re-runs the
        // callback with the real student record, and only then do the checks
        // below decide whether to enroll or abort.
        if (student === null) return null;
        if (!student.profile || student.profile.active === false || student.profile.blocked === true) {
          failure = 'الحساب غير مفعل أو محظور';
          return;
        }
        if (student.enrolledCourses && student.enrolledCourses[courseId]) {
          failure = 'أنت مشترك بالفعل في هذا الكورس';
          return;
        }
        const balance = Number(student.wallet) || 0;
        if (balance < price) {
          failure = 'رصيد المحفظة غير كافٍ';
          return;
        }
        return {
          ...student,
          wallet: balance - price,
          enrolledCourses: {
            ...(student.enrolledCourses || {}),
            [courseId]: {
              courseId,
              title: String(course.title || ''),
              price,
              paidAt: Date.now(),
            },
          },
        };
      }, undefined, false);

      // A null-guess transaction on a genuinely missing node "commits" a no-op
      // (committed=true, snapshot=null). Treat that exactly like an inactive
      // account instead of reporting a fake success.
      const snapshotExists = result.committed && result.snapshot && result.snapshot.val() !== null;
      if (!result.committed || !snapshotExists) {
        const effectiveFailure = failure || (result.committed ? 'الحساب غير مفعل أو محظور' : '');
        const status = effectiveFailure === 'رصيد المحفظة غير كافٍ' ? 409 : 403;
        return json(res, status, { error: effectiveFailure || 'تعذر إتمام الاشتراك، أعد المحاولة' });
      }
      return json(res, 200, { success: true, balance: Number(result.snapshot.child('wallet').val()) || 0 });
    } catch (error) {
      console.error('Course subscription failed:', error && (error.stack || error));
      const status = error && (error.code === 'auth/id-token-expired' || error.code === 'auth/invalid-id-token') ? 401 : 500;
      return json(res, status, { error: status === 401 ? 'انتهت صلاحية الجلسة، سجّل الدخول مجدداً' : 'تعذر إتمام الاشتراك' });
    }
  };
}

module.exports = async function handler(req, res) {
  let adminSdk;
  try {
    adminSdk = require('firebase-admin');
  } catch (error) {
    console.error('Firebase Admin SDK is unavailable:', error && error.message);
    return json(res, 500, { error: 'إعداد Firebase Admin غير مكتمل على الخادم' });
  }
  return createHandler({ adminSdk })(req, res);
};

module.exports.createHandler = createHandler;
