const { json, sameOrigin, createFirebaseContext, requireAdmin } = require('../lib/firebase-admin-auth');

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
      if (!await requireAdmin(req, res, firebase)) return;
      const { uid } = requestBody(req.body);
      if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
        return json(res, 400, { error: 'معرّف الطالب غير صالح' });
      }

      try {
        await firebase.auth.deleteUser(uid);
      } catch (error) {
        if (!error || error.code !== 'auth/user-not-found') throw error;
      }
      const updates = {
        [`students/${uid}`]: null,
        [`presence/${uid}`]: null,
        [`supportChats/${uid}`]: null,
        [`pendingWalletCharges/${uid}`]: null,
        [`supportMessages/${uid}`]: null,
      };
      // Only the codes that belong to THIS student: a filtered query on
      // centerCodes instead of downloading every code ever generated.
      const centerCodes = await firebase.database
        .ref('centerCodes')
        .orderByChild('studentUid')
        .equalTo(uid)
        .get();
      for (const [code, record] of Object.entries(centerCodes.val() || {})) {
        if (record && record.studentUid === uid) updates[`centerCodes/${code}`] = null;
      }
      await firebase.database.ref().update(updates);
      return json(res, 200, { success: true });
    } catch (error) {
      console.error('Student deletion failed:', error && (error.stack || error));
      return json(res, 500, { error: 'تعذر حذف الحساب بالكامل، أعد المحاولة أو تواصل مع الدعم' });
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
