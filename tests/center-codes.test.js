const assert = require('assert');
const fs = require('fs');
const path = require('path');

const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
const studentHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const rulesSource = fs.readFileSync(path.join(__dirname, '..', 'database.rules.json'), 'utf8');
const rules = JSON.parse(rulesSource.replace(/^\s*\/\/.*$/gm, '')).rules;

describe('center code login integration', () => {
  it('provides admin code creation, generation, listing, editing, and deletion', () => {
    assert.match(adminHtml, /data-tab="center-codes"/);
    assert.match(adminHtml, /id="tab-center-codes"/);
    assert.match(adminHtml, /id="centerCodeForm"[^>]*onsubmit="saveCenterCode\(event\)"/);
    assert.match(adminHtml, /function generateCenterCode\(\)/);
    assert.match(adminHtml, /function editCenterCode\(code\)/);
    assert.match(adminHtml, /async function deleteCenterCode\(code\)/);
    assert.match(adminHtml, /id="centerCodesTableBody"/);
    assert.match(adminHtml, /studentUid:\s*randomCenterStudentUid\(\)/);
  });

  it('uses a stable Firebase UID when an admin changes the center code', () => {
    assert.match(adminHtml, /const updated = \{\s*\.\.\.existing,[\s\S]*?studentName,/);
    assert.match(adminHtml, /firebase\.database\(\)\.ref\(`centerCodes\/\$\{code\}`\)\.transaction/);
    assert.match(adminHtml, /await firebase\.database\(\)\.ref\(`centerCodes\/\$\{oldCode\}`\)\.remove\(\)/);
  });

  it('allows admins to block and restore any student account from the students list', () => {
    assert.match(adminHtml, /function toggleStudentBlock\(uid, shouldBlock\)/);
    assert.match(adminHtml, /profile\/blocked`\)\.set\(Boolean\(shouldBlock\)\)/);
    assert.match(adminHtml, /toggleStudentBlock\('\$\{safeUid\}', \$\{!isBlocked\}\)/);
    assert.match(adminHtml, /isBlocked \? 'إلغاء الحظر' : 'حظر'/);
  });

  it('keeps center-code records admin-only in Realtime Database', () => {
    const centerCodes = rules.centerCodes;
    assert.match(centerCodes['.read'], /admins/);
    assert.match(centerCodes['.write'], /admins/);
    assert.match(centerCodes.$code['.validate'], /centerCode/);
    assert.match(centerCodes.$code['.validate'], /studentUid/);
    assert.match(centerCodes.$code['.validate'], /isUsed/);
  });

  it('routes code-based student login through the server endpoint', () => {
    assert.match(studentHtml, /id="centerCodeLoginPanel"/);
    assert.match(studentHtml, /fetch\('\/api\/center-code-login'/);
    assert.doesNotMatch(studentHtml, /get\(ref\(db,\s*`centerCodes\/\$\{code\}`\)/);
  });
});
