const { json, sameOrigin, createFirebaseContext, requireAdmin } = require('../lib/firebase-admin-auth');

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
      if (!await requireAdmin(req, res, firebase)) return;
      // Read ONLY the pending profiles, not the whole students tree. The old
      // `ref('students').get()` pulled every wallet, note, watch-progress and
      // enrolment for every student on every click. equalTo(false) hits the
      // `.indexOn` we keep in database.rules.json for profile/active.
      const snapshot = await firebase.database
        .ref('students')
        .orderByChild('profile/active')
        .equalTo(false)
        .get();
      const students = snapshot.val() || {};
      const updates = {};
      for (const [uid, student] of Object.entries(students)) {
        const profile = student && student.profile;
        if (profile && profile.active === false && profile.blocked !== true) {
          updates[`students/${uid}/profile/active`] = true;
        }
      }
      if (Object.keys(updates).length) await firebase.database.ref().update(updates);
      return json(res, 200, { success: true, activated: Object.keys(updates).length });
    } catch (error) {
      console.error('Bulk student activation failed:', error && (error.stack || error));
      return json(res, 500, { error: 'تعذر تفعيل الحسابات المعلقة' });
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
