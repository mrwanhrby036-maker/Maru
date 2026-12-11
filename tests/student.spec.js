const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }, testInfo) => {
  // Set emulator flag and navigate to index
  await page.addInitScript('window.__USE_EMULATOR__ = true');
  await page.goto('http://localhost:8080/index.html');
  await page.waitForLoadState('networkidle');
});

test('رحلة الطالب الكاملة - Full student journey', async ({ page }) => {
  // Open nav menu & navigate to register
  await page.click('[data-testid="navMenuToggle"]');
  await page.click('text=Register');
  await page.waitForSelector('[data-field="name"]');

  // Step 1: Personal Info
  await page.fill('[data-field="name"]', 'سارة محمود');
  await page.fill('#regGovernorate', 'القاهرة');
  await page.selectOption('#regGender', 'أنثى');
  await page.click('#regStep1 button:has-text("Next")');

  // Step 2: Academic Info
  await page.waitForSelector('[data-field="grade"]');
  await page.fill('[data-field="grade"]', '10');
  await page.selectOption('#regSystem', 'عام');
  await page.selectOption('#regTrack', 'علمي علوم');
  await page.selectOption('#regReligionSubject', 'إسلامي');
  await page.click('#regStep2 button:has-text("Next")');

  // Step 3: Account & Credentials
  await page.waitForSelector('[data-field="phone"]');
  await page.fill('[data-field="phone"]', '0501234567');
  await page.fill('#regEmail', '0501234567@aburadi-students.local');
  await page.fill('#regPassword', 'password123');
  await page.fill('#regPasswordConfirm', 'password123');

  // Create account
  await page.click('button:has-text("Create Account")');
  await page.waitForSelector('[data-testid="studentDisplayName"]');

  // Verify name displayed
  const displayName = await page.textContent('[data-testid="studentDisplayName"]');
  expect(displayName).toContain('سارة محمود');

  // A student with no subscription now lands on the courses page (so the next
  // action is obvious), not on account details. Open the dashboard explicitly.
  await page.click('[data-testid="navMenuToggle"]');
  await page.click('text=تفاصيل حسابي');
  await page.waitForSelector('[data-testid="dashboardBalance"]');

  // Open charge modal and charge 150
  await page.click('.wallet-pill');
  await page.waitForSelector('[data-testid="chargeAmount"]');
  await page.fill('[data-testid="chargeAmount"]', '150');
  await page.click('#chargeModal button:has-text("Charge")');
  await page.waitForSelector('[data-testid="dashboardBalance"]');

  // Verify dashboard balance = 150 (auto-waits for the async wallet write)
  await expect(page.locator('[data-testid="dashboardBalance"]')).toHaveText('150');

  // Open notes modal
  await page.click('.fab-notes');
  await page.waitForSelector('[data-testid="noteText"]');
  await page.fill('[data-testid="noteText"]', 'Test note from student');

  // Save note
  await page.click('#notesModal button:has-text("Save")');

  // Logout
  await page.click('text=Logout');

  // Re-login with same creds
  await page.click('[data-testid="navMenuToggle"]');
  await page.click('text=Login');
  await page.fill('[data-field="phone"]', '0501234567');
  await page.fill('[data-field="password"]', 'password123');
  await page.click('button:has-text("Login")');
  // Unsubscribed students land on the courses page after login.
  await page.waitForSelector('[data-testid="studentDisplayName"]');
  await page.click('[data-testid="navMenuToggle"]');
  await page.click('text=تفاصيل حسابي');
  await page.waitForSelector('[data-testid="dashboardBalance"]');

  // Verify balance persists = 150
  const balance2 = await page.textContent('[data-testid="dashboardBalance"]');
  expect(balance2).toBe('150');

  // Verify note persists
  const note = await page.textContent('[data-testid="noteDisplay"]');
  expect(note).toContain('Test note from student');
});

test('wrong password login rejects', async ({ page }) => {
  await page.click('[data-testid="navMenuToggle"]');
  await page.click('text=Login');
  await page.fill('[data-field="phone"]', '0501234567');
  await page.fill('[data-field="password"]', 'wrongpassword');
  await page.click('button:has-text("Login")');

  // Dashboard should not be active
  const dashboard = await page.locator('[data-testid="dashboard"]');
  await expect(dashboard).toHaveAttribute('class', /inactive/);
});