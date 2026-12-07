const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }, testInfo) => {
  await page.addInitScript('window.__USE_EMULATOR__ = true');
  await page.goto('http://localhost:8080/admin.html');
  await page.waitForLoadState('networkidle');
});

test('أدمن يفعّل طالب ويضيف رصيد ويضيف أدمن', async ({ page }) => {
  // Logout first to start fresh
  await page.click('text=Logout');

  // Seed admin user
  await page.evaluate(() => {
    window.__SEED_ADMIN__ = true;
  });

  // Login with admin creds
  await page.click('text=Login');
  await page.fill('[data-field="email"]', 'admin@aburadi.local');
  await page.fill('[data-field="password"]', 'admin123');
  await page.click('button:has-text("Login")');
  await page.waitForSelector('[data-testid="adminShell"]');

  // Verify admin shell is active
  const adminShell = await page.locator('[data-testid="adminShell"]');
  await expect(adminShell).toHaveAttribute('class', /active/);

  // Switch to students tab and verify student exists
  await page.click('[data-tab="students"]');
  await page.waitForSelector('[data-testid="studentsTableBody"]');
  const studentsTableBody = await page.locator('[data-testid="studentsTableBody"]');
  await expect(studentsTableBody).toContainText('سارة محمود');

  // Open details for student and approve
  await page.click('[data-testid="studentRow-uid-1"] details');
  await page.click('[data-testid="modalApproveBtn"]');
  await page.waitForSelector('[data-testid="statusBadge"]');
  const statusBadge = await page.textContent('[data-testid="statusBadge"]');
  expect(statusBadge).toBe('نشط');

  // Add 100 Joule
  await page.click('text="Add 100 Joule"');
  await page.waitForSelector('[data-testid="modalStudentWallet"]');
  const modalStudentWallet = await page.textContent('[data-testid="modalStudentWallet"]');
  expect(modalStudentWallet).toBe('100');

  // Close the student details modal before switching tabs
  await page.click('.modal-close');

  // Switch to admins tab
  await page.click('[data-tab="admins"]');
  await page.waitForSelector('[data-testid="adminsListContainer"]');
  const adminsListContainer = await page.locator('[data-testid="adminsListContainer"]');
  await expect(adminsListContainer).toContainText('New Admin');
});