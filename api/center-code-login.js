/**
 * Vercel Serverless Function — exchange a permanent center code for a Firebase
 * custom token. Firebase Admin credentials are read only from server env.
 */

const CODE_PATTERN = /^[A-Z0-9-]{8,32}$/;
const STUDENT_UID_PATTERN = /^center_[a-f0-9]{32}$/;

function normalizeCode(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function getRequestCode(body) {
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return '';
    }
  }
  return normalizeCode(body && body.code);
}

function json(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(body);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function serviceAccountFromEnv(env) {
  const raw = typeof env.FIREBASE_SERVICE_ACCOUNT === 'string'
    ? env.FIREBASE_SERVICE_ACCOUNT.trim()
    : '';
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not configured');
  const serviceAccount = JSON.parse(raw);
  if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT is incomplete');
  }
  serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
  return serviceAccount;
}

function isValidCodeRecord(record, code) {
  return Boolean(
    record &&
    record.id === code &&
    record.centerCode === code &&
    typeof record.studentName === 'string' &&
    record.studentName.trim().length >= 3 &&
    record.studentName.trim().length <= 100 &&
    typeof record.isUsed === 'boolean' &&
    typeof record.createdBy === 'string' &&
    typeof record.createdAt === 'number' &&
    STUDENT_UID_PATTERN.test(record.studentUid || '')
  );
}

function createHandler({ adminSdk, env = process.env }) {
  let firebaseApp;

  function getFirebaseApp() {
    if (firebaseApp) return firebaseApp;
    const serviceAccount = serviceAccountFromEnv(env);
    const databaseURL = typeof env.FIREBASE_DATABASE_URL === 'string'
      ? env.FIREBASE_DATABASE_URL.trim()
      : '';
    if (!databaseURL) throw new Error('FIREBASE_DATABASE_URL is not configured');

    const appName = `center-code-${serviceAccount.project_id}`;
    firebaseApp = adminSdk.apps.find((app) => app.name === appName) ||
      adminSdk.initializeApp({
        credential: adminSdk.credential.cert(serviceAccount),
        databaseURL,
      }, appName);
    return firebaseApp;
  }

  return async function handler(req, res) {
    if (!sameOrigin(req)) return json(res, 403, { error: 'Cross-origin requests are not allowed' });
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

    const code = getRequestCode(req.body);
    if (!CODE_PATTERN.test(code)) {
      return json(res, 400, { error: 'أدخل كود سنتر صحيحًا' });
    }

    try {
      const app = getFirebaseApp();
      const database = adminSdk.database(app);
      const codeRef = database.ref(`centerCodes/${code}`);
      const now = Date.now();
      const claim = await codeRef.transaction((current) => {
        if (!isValidCodeRecord(current, code)) return;
        return { ...current, isUsed: true, lastUsedAt: now };
      }, undefined, false);

      if (!claim.committed || !claim.snapshot.exists()) {
        return json(res, 401, { error: 'كود السنتر غير صحيح أو غير متاح' });
      }

      const record = claim.snapshot.val();
      const uid = record.studentUid;
      const profileRef = database.ref(`students/${uid}/profile`);
      const profileResult = await profileRef.transaction((current) => {
        if (current && current.active === false) return;
        return {
          ...(current || {}),
          name: record.studentName.trim(),
          phone: (current && current.phone) || 'كود السنتر -',
          grade: (current && current.grade) || 'غير محدد',
          active: true,
          centerCodeId: code,
        };
      }, undefined, false);

      if (!profileResult.committed) {
        return json(res, 403, { error: 'الحساب غير متاح، تواصل مع إدارة المنصة' });
      }

      const token = await adminSdk.auth(app).createCustomToken(uid, {
        centerCodeLogin: true,
      });
      return json(res, 200, {
        token,
        student: { uid, name: record.studentName.trim() },
      });
    } catch (error) {
      console.error('Center code sign-in failed:', error && error.message);
      return json(res, 500, { error: 'تعذر تسجيل الدخول الآن، حاول مرة أخرى لاحقًا' });
    }
  };
}

module.exports = async function handler(req, res) {
  let adminSdk;
  try {
    adminSdk = require('firebase-admin');
  } catch (error) {
    console.error('Firebase Admin SDK is unavailable:', error && error.message);
    return json(res, 500, { error: 'إعداد تسجيل الدخول بكود السنتر غير مكتمل على الخادم' });
  }
  return createHandler({ adminSdk })(req, res);
};

module.exports.createHandler = createHandler;
module.exports.normalizeCode = normalizeCode;
module.exports.isValidCodeRecord = isValidCodeRecord;
