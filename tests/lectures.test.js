/**
 * Regression tests for course-scoped lesson access in index.html.
 *
 * Firebase rules tests cover server-side authorization; these checks ensure
 * the student page requests only enrolled-course data and gates playback.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const INDEX_PATH = path.join(__dirname, '..', 'index.html');
const source = fs.readFileSync(INDEX_PATH, 'utf8');
const script = source.match(/<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/)?.[1];

assert.ok(script, 'index.html must contain its Firebase module');

describe('enrolled course lesson access', () => {
  it('loads each enrolled course index and individual videos, never the videos parent', () => {
    assert.match(script, /ref\(db, `lessonIndex\/\$\{courseId\}`\)/);
    assert.match(script, /ref\(db, `videos\/\$\{key\}`\)/);
    assert.doesNotMatch(script, /onValue\(ref\(db,\s*['"]videos['"]/);
    assert.doesNotMatch(script, /ref\(db,\s*['"]lessonIndex['"]/);
  });

  it('shows lesson controls only for enrolled courses', () => {
    assert.match(script, /currentUser && enrolledCourses\.includes\(course\.id\)[\s\S]*?lecturesForCourse\(course\)/);
    assert.match(script, /\$\{isEnrolled\s*\? `[\s\S]*?course-lessons-btn[\s\S]*?course-enter-btn[\s\S]*?`\s*:\s*`<button class="btn-solid-blue course-subscribe-btn">/);
    assert.match(script, /if \(!currentUser \|\| !enrolledCourses\.includes\(id\)\)/);
  });

  it('blocks restricted accounts from normal and restored sessions', () => {
    assert.match(script, /profile\.blocked === true[\s\S]*?تم تقييد هذا الحساب/);
    assert.match(script, /profile\.blocked === true \|\| profile\.active === false[\s\S]*?signOut\(auth\)/);
  });

  it('does not clear signed-in UI on a stale signed-out auth callback', () => {
    assert.match(script, /onAuthStateChanged\(auth, async \(user\) => \{[\s\S]*?\} else \{[\s\S]*?if \(auth\.currentUser\) return;[\s\S]*?classList\.remove\('logged-in'\)/);
  });

  it('grants center-code accounts access to every published course', () => {
    assert.match(script, /function isCenterCodeStudent\([\s\S]*?\^center_\[a-f0-9\]\{32\}\$/);
    assert.match(script, /if \(isCenterCodeStudent\(\)\)[\s\S]*?enrolledCourses = coursesData\.map/);
    assert.match(script, /enrolledCourses = isCenterCodeStudent\(\)[\s\S]*?coursesData\.map/);
  });

  it('checks enrollment again before opening a video player', () => {
    assert.match(script, /function playLesson\(lesson, courseTitle, courseId\) \{[\s\S]*?!enrolledCourses\.includes\(courseId\)/);
    assert.doesNotMatch(script, /freeTrial/);
  });

  it('accepts only HTTPS playback URLs or a valid Gumlet asset id', () => {
    const start = script.indexOf('function lecturePlayerUrl(');
    const end = script.indexOf('function courseCoverUrl(', start);
    const Module = require('module');
    const m = new Module('lecture-player-url');
    m.filename = 'lecture-player-url.js';
    m._compile(`${script.slice(start, end)}\nmodule.exports = lecturePlayerUrl;`, m.filename);
    const playerUrl = m.exports;

    assert.strictEqual(playerUrl({ gumletUrl: 'https://play.gumlet.io/embed/abc123' }), 'https://play.gumlet.io/embed/abc123');
    assert.strictEqual(playerUrl({ gumletAssetId: 'abc123' }), 'https://play.gumlet.io/embed/abc123');
    assert.strictEqual(playerUrl({ gumletUrl: 'http://insecure/video' }), '');
    assert.strictEqual(playerUrl({ videoUrl: 'javascript:alert(1)' }), '');
  });

  it('stops the Gumlet stream when the player closes', () => {
    assert.match(script, /function closeLecturePlayer\(\) \{[\s\S]*?iframe\.src = 'about:blank'/);
  });

  it('routes students to current subscriptions or back to course discovery', () => {
    assert.match(script, /coursesData\.some\(\(course\) => course && course\.id === courseId\)/);
    assert.match(script, /navigateTo\('my-courses'\)/);
    assert.match(script, /navigateTo\('home'\)/);
    assert.match(script, /function routeAwayFromRemovedCourse\(\)[\s\S]*?activeView === 'view-course' && !activeCourseExists/);
  });

  it('removes the email fallback sign-in path', () => {
    assert.doesNotMatch(source, /emailBackupSection|toggleEmailBackupLogin|loginEmail/);
    assert.match(script, /const email = phoneToPseudoEmail\(digitsOnly\)/);
    assert.doesNotMatch(script, /phoneInput\.includes\('@'\)/);
  });

  it('normalizes Arabic and Persian digits in phone login while preserving leading zeros', () => {
    assert.match(source, /<input type="tel"[^>]*id="loginPhone"[^>]*inputmode="numeric"[^>]*pattern="\[0-9\]\*"[^>]*maxlength="15"/);
    const normalizerSource = script.match(/function normalizePhoneDigits\(value\) \{[\s\S]*?\n\}/)?.[0];
    assert.ok(normalizerSource, 'phone digit normalizer must exist');
    const normalizePhoneDigits = new Function(`${normalizerSource}; return normalizePhoneDigits;`)();
    assert.strictEqual(normalizePhoneDigits('٠١٠١٢٣٤٥٦٧٨'), '01012345678');
    assert.strictEqual(normalizePhoneDigits('۰۱۰۱۲۳۴۵۶۷۸'), '01012345678');
    assert.match(script, /loginPhoneField\.addEventListener\('input'[\s\S]*?normalizePhoneDigits\(loginPhoneField\.value\)/);
    assert.match(script, /const digitsOnly = normalizePhoneDigits\(phoneInput\)/);
    assert.match(script, /const digitsOnlyPhone = normalizePhoneDigits\(phoneInput\)/);
  });

  it('keeps the initial loader until both catalogue and auth state are ready', () => {
    assert.match(source, /id="platformLoader"/);
    assert.match(script, /if \(!authReady\) return/);
    assert.match(script, /if \(catalogueReady\) markDataReady\(\)/);
  });

  it('syncs student support chats live and locks the composer for closed chats', () => {
    assert.match(source, /id="studentSupportWidget"/);
    assert.match(script, /onValue\(ref\(db, `supportChats\/\$\{uid\}`\)/);
    assert.match(script, /function startStudentSupportChat\(\)/);
    assert.match(script, /function sendStudentSupportMessage\(event\)/);
    assert.match(script, /composeElement\.hidden = !isOpen/);
  });

  it('offers permanent center-code login through the server-issued Firebase token', () => {
    assert.match(source, /id="centerCodeLoginTab"/);
    assert.match(source, /الدخول بكود السنتر/);
    assert.match(source, /id="centerCodeLoginInput"[^>]*pattern="\[A-Za-z0-9\\-\]\{8,32\}"/);
    assert.match(script, /fetch\('\/api\/center-code-login'/);
    assert.match(script, /signInWithCustomToken\(auth, result\.token\)/);
    assert.match(script, /result\.student\?\.name \|\| profile\.name/);
  });
});

describe('course page presentation', () => {
  it('keeps lessons as text-only accordion rows inside the enrolled course page', () => {
    const start = script.indexOf('function renderCoursePage()');
    const end = script.indexOf('window.renderCoursePage = renderCoursePage;', start);
    const page = script.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.match(page, /lesson-item/);
    assert.match(page, /lesson-action/);
    assert.doesNotMatch(page, /<img/i);
    assert.match(page, /if \(!currentUser \|\| !enrolledCourses\.includes\(course\.id\)\)/);
  });

  it('keeps navigation and account controls reachable on small screens', () => {
    const walletAt = source.indexOf('id="sidebarBalance"');
    const logoutAt = source.indexOf('<button class="btn-logout" onclick="logoutUser()">');
    const menuAt = source.indexOf('<ul class="sidebar-menu">');
    assert.ok(walletAt > 0 && logoutAt > 0 && menuAt > 0);
    assert.ok(walletAt < menuAt);
    assert.ok(logoutAt < menuAt);
    assert.match(source, /\.sidebar-drawer\s*\{[^}]*overflow-y:\s*auto/);
  });

  it('keeps student study details data-driven', () => {
    assert.ok(!source.includes('نشط ومفعل'));
    assert.ok(source.includes('id="studentDisplaySystem"'));
    assert.ok(source.includes('id="studentDisplayTrack"'));
    assert.match(script, /studentProfile\.studySystem/);
    assert.match(script, /studentProfile\.track/);
  });
});
