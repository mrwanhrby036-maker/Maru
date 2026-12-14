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
      const { uid, password } = requestBody(req.body);
      if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
        return json(res, 400, { error: 'معرّف الطالب غير صالح' });
      }
      if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
        return json(res, 400, { error: 'يجب أن تتكون كلمة المرور من 8 إلى 128 حرفًا' });
      }
      await firebase.auth.updateUser(uid, { password });
      return json(res, 200, { success: true });
    } catch (error) {
      console.error('Student password reset failed:', error && (error.stack || error));
      const status = error && error.code === 'auth/user-not-found' ? 404 : 500;
      return json(res, status, { error: status === 404 ? 'حساب الطالب غير موجود في Authentication' : 'تعذر تغيير كلمة المرور' });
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
