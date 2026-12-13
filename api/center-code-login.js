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

// Environment variables often lose the PEM line breaks when pasted into the
// Vercel dashboard (they become spaces or literal "\n"). Rebuild the PEM from
// its Base64 body so the key parses regardless of how the lines were mangled.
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

function serviceAccountFromEnv(env) {
  const raw = typeof env.FIREBASE_SERVICE_ACCOUNT === 'string'
    ? env.FIREBASE_SERVICE_ACCOUNT.trim()
    : '';
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not configured');
  const serviceAccount = JSON.parse(raw);
  if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT is incomplete');
  }
  serviceAccount.private_key = normalizePrivateKey(serviceAccount.private_key);
  try {
    require('crypto').createPrivateKey(serviceAccount.private_key);
  } catch (error) {
    throw new Error(
      `FIREBASE_SERVICE_ACCOUNT.private_key is not a valid PEM key (${error.message}). ` +
      'Re-download the service account JSON from Firebase and paste it as one line: ' +
      'node -e "console.log(JSON.stringify(require(\'./serviceAccountKey.json\')))"'
    );
  }
  return serviceAccount;
}

// isUsed and createdBy are audit-only fields; records created directly in the
// Firebase console may omit them, so they are optional (but typed if present).
function codeRecordIssues(record, code) {
  if (!record || typeof record !== 'object') return ['record is missing or not an object'];
  const issues = [];
  if (record.id !== code) issues.push(`id=${JSON.stringify(record.id)} does not match "${code}"`);
  if (record.centerCode !== code) issues.push(`centerCode=${JSON.stringify(record.centerCode)} does not match "${code}"`);
  if (typeof record.studentName !== 'string') {
    issues.push(`studentName is ${typeof record.studentName}, expected string`);
  } else {
    const nameLength = record.studentName.trim().length;
    if (nameLength < 3 || nameLength > 100) issues.push(`studentName length is ${nameLength}, expected 3-100`);
  }
  if (record.isUsed !== undefined && typeof record.isUsed !== 'boolean') {
    issues.push(`isUsed is ${typeof record.isUsed}, expected boolean or absent`);
  }
  if (record.createdBy !== undefined && typeof record.createdBy !== 'string') {
    issues.push(`createdBy is ${typeof record.createdBy}, expected string or absent`);
  }
  if (record.createdAt === undefined || record.createdAt === null || record.createdAt === '') {
    issues.push('createdAt is missing');
  }
  if (!STUDENT_UID_PATTERN.test(typeof record.studentUid === 'string' ? record.studentUid : '')) {
    const uid = JSON.stringify(record.studentUid || null);
    issues.push(`studentUid=${uid} does not match ${STUDENT_UID_PATTERN}`);
  }
  return issues;
}

function isValidCodeRecord(record, code) {
  return codeRecordIssues(record, code).length === 0;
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

function getDatabase(adminSdk, app) {
  if (typeof adminSdk.database === 'function') return adminSdk.database(app);
  return require('firebase-admin/database').getDatabase(app);
}

function getAuth(adminSdk, app) {
  if (typeof adminSdk.auth === 'function') return adminSdk.auth(app);
  return require('firebase-admin/auth').getAuth(app);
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
    firebaseApp = listApps(adminSdk).find((app) => app.name === appName) ||
      adminSdk.initializeApp({
        credential: buildCredential(adminSdk, serviceAccount),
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
      const database = getDatabase(adminSdk, app);
      const codeRef = database.ref(`centerCodes/${code}`);
      const now = Date.now();
      let diagnosticsLogged = false;
      let rejection = null;
      const claim = await codeRef.transaction((current) => {
        if (!diagnosticsLogged) {
          diagnosticsLogged = true;
          console.log(
            `[center-code-login] Loaded centerCodes/${code}:`,
            JSON.stringify(current),
            `(createdAt type: ${typeof (current && current.createdAt)}, isUsed type: ${typeof (current && current.isUsed)}, createdBy type: ${typeof (current && current.createdBy)})`
          );
        }
        const issues = codeRecordIssues(current, code);
        if (issues.length) {
          rejection = {
            issues,
            keys: current && typeof current === 'object' ? Object.keys(current) : null,
          };
          console.log(`[center-code-login] Rejecting centerCodes/${code}:`, issues);
          return;
        }
        return { ...current, isUsed: true, lastUsedAt: now };
      }, undefined, false);

      if (!claim.committed || !claim.snapshot.exists()) {
        console.log(
          `[center-code-login] Transaction not committed for code "${code}" (committed=${claim.committed}, exists=${claim.snapshot.exists()})`
        );
        // Temporary diagnostics: which database is connected and whether the
        // code exists under a differently-cased key.
        let databaseHost = null;
        let lookup = null;
        try {
          databaseHost = new URL(env.FIREBASE_DATABASE_URL).host;
          const indexSnapshot = await database.ref('centerCodes').get();
          const entries = indexSnapshot.val() || {};
          const keys = Object.keys(entries);
          lookup = {
            count: keys.length,
            caseInsensitiveMatch: keys.find((key) => key.trim().toUpperCase() === code) || null,
          };
        } catch (lookupError) {
          lookup = { error: lookupError && lookupError.message };
        }
        return json(res, 401, {
          error: 'كود السنتر غير صحيح أو غير متاح',
          detail: { ...(rejection || {}), databaseHost, lookup },
        });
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

      const token = await getAuth(adminSdk, app).createCustomToken(uid, {
        centerCodeLogin: true,
      });
      return json(res, 200, {
        token,
        student: { uid, name: record.studentName.trim() },
      });
    } catch (error) {
      console.error('Center code sign-in failed:', error && (error.stack || error));
      const detail = error && (error.message || String(error));
      return json(res, 500, {
        error: 'تعذر تسجيل الدخول الآن، حاول مرة أخرى لاحقًا',
        detail,
      });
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
module.exports.normalizePrivateKey = normalizePrivateKey;
module.exports.isValidCodeRecord = isValidCodeRecord;
