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

function listApps(adminSdk) {
  if (Array.isArray(adminSdk.apps)) return adminSdk.apps;
  return require('firebase-admin/app').getApps();
}

function buildCredential(adminSdk, serviceAccount) {
  if (adminSdk.credential && typeof adminSdk.credential.cert === 'function') {
    return adminSdk.credential.cert(serviceAccount);
  }
  return require('firebase-admin/app').cert(serviceAccount);
}

// Environment variables often lose the PEM line breaks when pasted into the
// Vercel dashboard (they become spaces or literal "\n"). Rebuild the PEM from
// its Base64 body so the key parses regardless of how the lines were mangled.
// Mirrors api/center-code-login.js's normalizePrivateKey — before this, a
// mangled key made center-code login work while the other four endpoints
// (subscribe-course, delete-student, reset-student-password,
// activate-pending-students) all died with HTTP 500.
function normalizePrivateKey(value) {
  const key = String(value || '')
    .replace(/\\r\\n|\\n/g, '\n')
    .replace(/\r\n?/g, '\n')
    .trim();
  const match = key.match(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/);
  if (!match) return key;
  const body = match[2].replace(/\s+/g, '');
  if (!body) return key;
  const lines = body.match(/.{1,64}/g) || [body];
  return `-----BEGIN ${match[1]}-----\n${lines.join('\n')}\n-----END ${match[1]}-----`;
}

function createFirebaseContext(adminSdk, env) {
  const raw = typeof env.FIREBASE_SERVICE_ACCOUNT === 'string'
    ? env.FIREBASE_SERVICE_ACCOUNT.trim()
    : '';
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not configured');
  const serviceAccount = JSON.parse(raw);
  if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT is incomplete');
  }
  serviceAccount.private_key = normalizePrivateKey(serviceAccount.private_key);
  const databaseURL = typeof env.FIREBASE_DATABASE_URL === 'string'
    ? env.FIREBASE_DATABASE_URL.trim()
    : '';
  if (!databaseURL) throw new Error('FIREBASE_DATABASE_URL is not configured');

  const appName = `admin-api-${serviceAccount.project_id}`;
  const app = listApps(adminSdk).find((candidate) => candidate.name === appName) ||
    adminSdk.initializeApp({
      credential: buildCredential(adminSdk, serviceAccount),
      databaseURL,
    }, appName);
  const database = typeof adminSdk.database === 'function'
    ? adminSdk.database(app)
    : require('firebase-admin/database').getDatabase(app);
  const auth = typeof adminSdk.auth === 'function'
    ? adminSdk.auth(app)
    : require('firebase-admin/auth').getAuth(app);
  return { database, auth };
}

async function requireAdmin(req, res, context) {
  const authorization = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match) {
    json(res, 401, { error: 'يجب تسجيل الدخول كأدمن' });
    return null;
  }
  try {
    const decoded = await context.auth.verifyIdToken(match[1]);
    const snapshot = await context.database.ref(`admins/${decoded.uid}`).get();
    const value = snapshot.val();
    if (value !== true && value !== 'true') {
      json(res, 403, { error: 'لا تملك صلاحية تنفيذ هذه العملية' });
      return null;
    }
    return decoded.uid;
  } catch (error) {
    if (error && (error.code === 'auth/argument-error' || error.code === 'auth/id-token-expired' || error.code === 'auth/invalid-id-token')) {
      json(res, 401, { error: 'انتهت صلاحية الجلسة، سجّل الدخول مجددًا' });
      return null;
    }
    throw error;
  }
}

module.exports = { json, sameOrigin, createFirebaseContext, requireAdmin, normalizePrivateKey };
