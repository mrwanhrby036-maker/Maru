const axios = require('axios');

const AUTH_EMULATOR_URL = 'http://localhost:9099/identitytoolkit.googleapis.com/v1/accounts:signUp';
const ADMIN_URL = 'http://localhost:9000/admins';

async function createUser(email, password) {
  await axios.post(AUTH_EMULATOR_URL, {
    email,
    password,
    returnSecureToken: true,
  });
}

async function makeAdmin(uid, idToken) {
  // The admins node stores a plain boolean per uid: admins/{uid} === true.
  await axios.put(`${ADMIN_URL}/${uid}.json`, true, {
    params: { auth: idToken },
    headers: { 'Content-Type': 'application/json' },
  });
}

async function seedAdmin(email = 'admin@aburadi.local', password = 'admin123') {
  const resp = await axios.post(AUTH_EMULATOR_URL, {
    email,
    password,
    returnSecureToken: true,
  });
  const idToken = resp.data.idToken;
  // Get the uid from the response
  const userId = resp.data.localId;
  await makeAdmin(userId, idToken);
}

module.exports = { createUser, makeAdmin, seedAdmin };