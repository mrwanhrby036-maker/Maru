const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }, testInfo) => {
  // Set emulator flag and navigate to index
  await page.addInitScript('window.__USE_EMULATOR__ = true');
  await page.goto('http://localhost:8080/index.html');
  await page.waitForLoadState('networkidle');
});

test('رحلة الطالب الكاملة - Full student journey', async ({ page }) => {
  // Navigate to register
  await page.click('text=Register');
  await page.waitForSelector('[data-field="name"]');

  // Fill all registration fields
  await page.fill('[data-field="name"]', 'سارة محمود');
  await page.fill('[data-field="phone"]', '0501234567');
  await page.fill('[data-field="grade"]', '10');

  // Phone maps to pseudo-email: phoneDigits@aburadi-students.local
  await page.fill('[data-field="email"]', '0501234567@aburadi-students.local');

  // Fill password
  await page.fill('[data-field="password"]', 'password123');
  await page.fill('[data-field="confirmPassword"]', 'password123');

  // Create account
  await page.click('button:has-text("Create Account")');
  await page.waitForSelector('[data-testid="studentDisplayName"]');

  // Verify name displayed
  const displayName = await page.textContent('[data-testid="studentDisplayName"]');
  expect(displayName).toContain('سارة محمود');

  // Open charge modal and charge 150
  await page.click('text=Charge');
  await page.waitForSelector('[data-testid="chargeAmount"]');
  await page.fill('[data-testid="chargeAmount"]', '150');
  await page.click('button:has-text("Charge")');
  await page.waitForSelector('[data-testid="dashboardBalance"]');

  // Verify dashboard balance = 150
  const balance = await page.textContent('[data-testid="dashboardBalance"]');
  expect(balance).toBe('150');

  // Open notes modal
  await page.click('text=Notes');
  await page.waitForSelector('[data-testid="noteText"]');
  await page.fill('[data-testid="noteText"]', 'Test note from student');

  // Save note
  await page.click('button:has-text("Save")');

  // Logout
  await page.click('text=Logout');

  // Re-login with same creds
  await page.click('text=Login');
  await page.fill('[data-field="email"]', '0501234567@aburadi-students.local');
  await page.fill('[data-field="password"]', 'password123');
  await page.click('button:has-text("Login")');
  await page.waitForSelector('[data-testid="dashboardBalance"]');

  // Verify balance persists = 150
  const balance2 = await page.textContent('[data-testid="dashboardBalance"]');
  expect(balance2).toBe('150');

  // Verify note persists
  const note = await page.textContent('[data-testid="noteDisplay"]');
  expect(note).toContain('Test note from student');
});

test('wrong password login rejects', async ({ page }) => {
  await page.click('text=Login');
  await page.fill('[data-field="email"]', '0501234567@aburadi-students.local');
  await page.fill('[data-field="password"]', 'wrongpassword');
  await page.click('button:has-text("Login")');

  // Dashboard should not be active
  const dashboard = await page.locator('[data-testid="dashboard"]');
  await expect(dashboard).toHaveAttribute('class', /inactive/);
});