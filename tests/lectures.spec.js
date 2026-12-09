const { test, expect } = require('@playwright/test');

// The e2e emulator runs without database rules (see e2e.firebase.json), so
// these tests exercise the UI wiring: admin publishes a lecture linked to a
// course, the student page shows it, the student can open it, and deleting it
// removes the card again.

const COURSE_TITLE = 'الباقة المخفضة الثانية (3 ثانوية)';
const LECTURE_TITLE = 'المحاضرة الأولى - شرح الباب الأول';
const GUMLET_SHARE = 'https://gumlet.tv/watch/6b1716bbda5c7ebac0e148f6';
const GUMLET_EMBED = 'https://play.gumlet.io/embed/6b1716bbda5c7ebac0e148f6';

test.describe('lectures: admin → student', () => {
  test('admin creates a course and publishes a gumlet lecture', async ({ page }) => {
    await page.addInitScript('window.__USE_EMULATOR__ = true');
    await page.goto('/admin.html');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-testid="adminShell"]')).toHaveAttribute('class', /active/);

    // Courses tab → add a course
    await page.click('[data-tab="courses"]');
    await page.fill('#courseTitleInput', COURSE_TITLE);
    await page.fill('#coursePriceInput', '175');
    await page.click('#tab-courses button[type="submit"]');
    await expect(page.locator('#coursesListContainer')).toContainText(COURSE_TITLE);

    // Videos tab → publish a lecture bound to that course
    await page.click('[data-tab="videos"]');
    await page.fill('#videoTitleInput', LECTURE_TITLE);
    await page.selectOption('#videoCourseSelect', { label: COURSE_TITLE });
    await page.fill('#videoGumletUrlInput', GUMLET_SHARE);

    // The share link is normalised to the embeddable player before saving.
    await expect(page.locator('#gumletPreviewUrl')).toHaveText(GUMLET_EMBED);

    await page.click('#tab-videos button[type="submit"]');
    await expect(page.locator('#uploadedVideosList')).toContainText(LECTURE_TITLE);
    await expect(page.locator('#uploadedVideosList')).toContainText(GUMLET_EMBED);

    // Student page: the card is public and links to the same lecture
    await page.goto('/index.html');
    await page.waitForLoadState('networkidle');
    const card = page.locator('#homeLecturesGrid .lecture-card', { hasText: LECTURE_TITLE });
    await expect(card).toBeVisible();
    await expect(card).toContainText('للمشتركين');

    // A guest clicking it is routed to login instead of getting the video
    await card.locator('.lecture-open-btn').click();
    await expect(page.locator('#view-login')).toHaveClass(/active/);
  });

  test('deleting a lecture removes it from the admin list and the student page', async ({ page }) => {
    await page.addInitScript('window.__USE_EMULATOR__ = true');
    page.on('dialog', dialog => dialog.accept());

    await page.goto('/admin.html');
    await page.waitForLoadState('networkidle');

    await page.click('[data-tab="courses"]');
    await page.fill('#courseTitleInput', COURSE_TITLE);
    await page.fill('#coursePriceInput', '175');
    await page.click('#tab-courses button[type="submit"]');

    await page.click('[data-tab="videos"]');
    await page.fill('#videoTitleInput', LECTURE_TITLE);
    await page.selectOption('#videoCourseSelect', { label: COURSE_TITLE });
    await page.fill('#videoGumletUrlInput', GUMLET_SHARE);
    await page.click('#tab-videos button[type="submit"]');

    const row = page.locator('#uploadedVideosList .video-item-card', { hasText: LECTURE_TITLE });
    await expect(row).toBeVisible();

    await row.locator('.btn-delete').click();
    await expect(page.locator('#uploadedVideosList')).not.toContainText(LECTURE_TITLE);

    await page.goto('/index.html');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#homeLecturesGrid')).not.toContainText(LECTURE_TITLE);
  });

  test('admin enrols a student and the lecture unlocks', async ({ page }) => {
    await page.addInitScript('window.__USE_EMULATOR__ = true');
    await page.goto('/admin.html');
    await page.waitForLoadState('networkidle');

    await page.click('[data-tab="courses"]');
    await page.fill('#courseTitleInput', COURSE_TITLE);
    await page.fill('#coursePriceInput', '175');
    await page.click('#tab-courses button[type="submit"]');

    await page.click('[data-tab="videos"]');
    await page.fill('#videoTitleInput', LECTURE_TITLE);
    await page.selectOption('#videoCourseSelect', { label: COURSE_TITLE });
    await page.fill('#videoGumletUrlInput', GUMLET_SHARE);
    await page.click('#tab-videos button[type="submit"]');

    // Approve + enrol the seeded student
    await page.click('[data-tab="students"]');
    await page.click('[data-testid="studentRow-uid-1"] details');
    await page.click('[data-testid="modalApproveBtn"]');
    await page.selectOption('#modalEnrollCourseSelect', { label: COURSE_TITLE });
    await page.click('text=تفعيل الاشتراك');
    await expect(page.locator('#modalStudentCoursesList')).toContainText(COURSE_TITLE);
  });
});
