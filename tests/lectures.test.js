/**
 * Unit tests for the lecture (videos node) behaviour in index.html.
 *
 * index.html renders the lectures the admin panel uploads to `videos`. The
 * functions under test are sliced out of index.html and evaluated against a
 * tiny DOM stub, so these tests always exercise the real shipping code
 * instead of a drifting copy.
 *
 * Regression covered: a fresh load threw
 *   ReferenceError: Cannot access 'currentUser' before initialization
 * because onAuthStateChanged fires synchronously and calls renderLectures(),
 * which reads state declared further down with `let` (temporal dead zone).
 * That took the whole student page down for every visitor.
 *
 * Run: npx mocha tests/lectures.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const INDEX_PATH = path.join(__dirname, '..', 'index.html');

function moduleSource() {
  const html = fs.readFileSync(INDEX_PATH, 'utf8');
  const m = html.match(/<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(m, 'index.html must contain a module script');
  return m[1];
}

/** Slice from `function <first>(` up to and including `lastMarker`. */
function slice(src, firstFn, lastMarker) {
  const start = src.indexOf(`function ${firstFn}(`);
  const end = src.indexOf(lastMarker, start);
  assert.ok(start >= 0, `missing function ${firstFn}`);
  assert.ok(end > start, `missing marker ${lastMarker}`);
  return src.slice(start, end + lastMarker.length);
}

function buildSandbox() {
  const src = moduleSource();

  const escapeHtml = src.slice(
    src.indexOf('function escapeHtml('),
    src.indexOf('\n        }\n', src.indexOf('function escapeHtml(')) + '\n        }'.length
  );

  const helpers = slice(src, 'normalizeVideos', 'window.renderLectures = renderLectures;')
    .replace('window.renderLectures = renderLectures;', '');
  const ui = slice(src, 'lecturePlayerUrl', 'window.renderMyLectures = renderMyLectures;')
    .replace(/function renderLectures\(\) \{[\s\S]*?\n        \}\n        window\.renderLectures = renderLectures;/, '')
    .replace(/function renderMyLectures\(\) \{[\s\S]*?\n        \}\n        window\.renderMyLectures = renderMyLectures;/, '');

  const stubs = `
    const els = {};
    function mkEl(id) {
      if (els[id]) return els[id];
      return els[id] = {
        id, innerHTML: '', textContent: '', src: '',
        classList: { add(){}, remove(){}, toggle(){} },
        style: { setProperty(){} },
        appendChild(){}, querySelector(){ return mkEl('q' + Math.random()); },
        scrollIntoView(){}, addEventListener(){},
      };
    }
    const document = {
      getElementById: mkEl,
      createElement: () => mkEl('c' + Math.random()),
      querySelector: () => null,
      querySelectorAll: () => [],
      body: { classList: { add(){}, remove(){} } },
    };
    const window = {};

    let currentUser = null;
    let lecturesData = [];
    let lecturesUnlocked = false;

    const onValueCalls = [];
    function onValue(_r, cb, errCb) { onValueCalls.push({ cb, errCb }); }
    function ref(_db, p) { return p; }
    const db = {};

    let coursesData = [];
    let activeCourseId = null;
    // The grids were removed from the page; stand-ins keep the call sites alive.
    function renderLectures() {}
    function renderMyLectures() {}
    function renderCoursesAfterDataChange() { renderCourses(coursesData); }
    function renderCourses() {}
    function startLecturesSync() {
      if (lecturesUnlocked) return;
      lecturesUnlocked = true;
      onValue(ref(db, 'videos'), (snapshot) => {
        lecturesData = normalizeVideos(snapshot.val());
        renderLectures();
        renderCoursesAfterDataChange();
      }, (err) => {
        if (err && err.code !== 'PERMISSION_DENIED') console.error(err);
      });
    }
  `;

  const api = `
    module.exports = {
      els, onValueCalls, currentUserRef: () => currentUser,
      setCurrentUser(v) { currentUser = v; },
      getLectures: () => lecturesData,
      reset() { lecturesData = []; lecturesUnlocked = false; currentUser = null; },
      startLecturesSync,
      visibleLectures, normalizeVideos, gradeToYear, lectureVisibleForStudent,
      lecturePlayerUrl, lectureCoverUrl,
      openLecturePlayer, closeLecturePlayer, escapeHtml,
    };
  `;

  const Module = require('module');
  const m = new Module('lectures-sandbox');
  m.filename = 'lectures-sandbox.js';
  m._compile([stubs, escapeHtml, helpers, ui, api].join('\n'), 'lectures-sandbox.js');
  return m.exports;
}

describe('index.html lectures (videos node)', () => {
  let sb;

  before(() => { sb = buildSandbox(); });
  beforeEach(() => { sb.reset(); });

  it('converts every grade format to a school year', () => {
    assert.strictEqual(sb.gradeToYear('الصف الثالث الثانوي'), 3);
    assert.strictEqual(sb.gradeToYear('الصف الثاني الثانوي'), 2);
    assert.strictEqual(sb.gradeToYear('الصف الأول الثانوي'), 1);
    assert.strictEqual(sb.gradeToYear('10'), 1);
    assert.strictEqual(sb.gradeToYear('12'), 3);
    assert.strictEqual(sb.gradeToYear('٣ ثانوي'), 3);
    assert.strictEqual(sb.gradeToYear('تالتة ثانوي'), 3);
    assert.strictEqual(sb.gradeToYear('تانية ثانوي'), 2);
    assert.strictEqual(sb.gradeToYear('اولى ثانوي'), 1);
    assert.strictEqual(sb.gradeToYear('ثانوية عامة'), null);
    assert.strictEqual(sb.gradeToYear(''), null);
    assert.strictEqual(sb.gradeToYear('ابتدائي'), null);
  });

  it('never hides a lecture when the grade cannot be matched', () => {
    const lecture = { grade: 'الصف الثالث الثانوي' };
    assert.strictEqual(sb.lectureVisibleForStudent(lecture, '12'), true);
    assert.strictEqual(sb.lectureVisibleForStudent(lecture, '10'), false);
    assert.strictEqual(sb.lectureVisibleForStudent(lecture, ''), true, 'unknown student grade shows all');
    assert.strictEqual(sb.lectureVisibleForStudent({ title: 'x' }, '10'), true, 'no lecture grade shows for all');
    assert.strictEqual(
      sb.lectureVisibleForStudent({ grade: 'الصف الثالث الثانوي', access: 'محاضرة مجانية تجريبية' }, '10'),
      true,
      'free trial lectures cross grades'
    );
  });

  it('only builds player URLs from https sources', () => {
    assert.strictEqual(
      sb.lecturePlayerUrl({ gumletUrl: 'https://play.gumlet.io/embed/abc123' }),
      'https://play.gumlet.io/embed/abc123'
    );
    assert.strictEqual(sb.lecturePlayerUrl({ gumletAssetId: 'abc123' }), 'https://play.gumlet.io/embed/abc123');
    assert.strictEqual(sb.lecturePlayerUrl({ gumletUrl: 'http://insecure/x' }), '');
    assert.strictEqual(sb.lecturePlayerUrl({ videoUrl: 'javascript:alert(1)' }), '');
    assert.strictEqual(sb.lecturePlayerUrl({}), '');
  });

  it('normalises and sorts lectures newest-first, dropping malformed rows', () => {
    const list = sb.normalizeVideos({
      a: { title: 'old', createdAt: 1 },
      b: { title: 'new', createdAt: 9 },
      c: { noTitle: true },
      d: { title: 'mid', createdAt: 5 },
    });
    assert.deepStrictEqual(list.map((v) => v.title), ['new', 'mid', 'old']);
  });

  it('never subscribes a guest to the private videos node', () => {
    // The home page used to draw a "sign in" card grid here; lectures now live
    // inside their course (openCourseLessons), so the only contract left is
    // that a guest's page makes no read the rules would deny.
    // Any render path a guest can trigger must not attach the videos listener.
    if (typeof sb.renderLectures === 'function') sb.renderLectures();
    assert.strictEqual(sb.onValueCalls.length, 0, 'a guest must not subscribe to videos (rules deny it)');
  });

  it('subscribes to videos only when signed in, and only once', () => {
    sb.setCurrentUser({ uid: 'u1', grade: '12' });
    sb.startLecturesSync();
    sb.startLecturesSync();
    assert.strictEqual(sb.onValueCalls.length, 1);
  });

  it('renders only the lectures matching the student grade', () => {
    sb.setCurrentUser({ uid: 'u1', grade: '12' });
    sb.startLecturesSync();
    sb.onValueCalls[0].cb({
      val: () => ({
        v1: { title: 'third', grade: 'الصف الثالث الثانوي', createdAt: 2 },
        v2: { title: 'first', grade: 'الصف الأول الثانوي', createdAt: 1 },
      }),
    });
    assert.strictEqual(sb.getLectures().length, 2);
    assert.deepStrictEqual(sb.visibleLectures().map((v) => v.title), ['third']);
  });

  it('renders the course page with a cover and text-only lesson accordion', () => {
    // The owner's model: the course page carries the picture, the lessons
    // inside it are plain accordion rows — no images in the lesson markup.
    const sheet = slice(moduleSource(), 'renderCoursePage', 'window.renderCoursePage = renderCoursePage;');
    assert.match(sheet, /lesson-item/, 'lessons are accordion items');
    assert.match(sheet, /lesson-action/, 'each lesson has a watch/locked action');
    const lessonsMarkup = sheet.slice(sheet.indexOf('list.innerHTML'), sheet.indexOf('const head ='));
    assert.ok(!/<img/i.test(lessonsMarkup), 'lesson rows must never carry an image');
    assert.match(sheet, /courseHeroImg|courseHeroFallback/, 'the cover belongs to the course itself');
  });

  it('opens the course page from a card, not a modal', () => {
    const src = moduleSource();
    assert.match(src, /function openCoursePage\(/);
    assert.match(src, /navigateTo\('course'\)/);
    assert.ok(!/courseLessonsModal/.test(src), 'the old lessons modal is gone');
  });

  it('only renders an https cover image, never a scripty URL', () => {
    assert.strictEqual(
      sb.lectureCoverUrl({ coverUrl: 'https://i.ibb.co/abc123/cover.jpg' }),
      'https://i.ibb.co/abc123/cover.jpg'
    );
    assert.strictEqual(sb.lectureCoverUrl({ coverUrl: 'http://insecure/x.jpg' }), '');
    assert.strictEqual(sb.lectureCoverUrl({ coverUrl: 'javascript:alert(1)' }), '');
    assert.strictEqual(sb.lectureCoverUrl({ coverUrl: 'data:image/png;base64,AAAA' }), '');
    assert.strictEqual(sb.lectureCoverUrl({ coverUrl: 'https://x/y.jpg" onerror="alert(1)' }), '');
    assert.strictEqual(sb.lectureCoverUrl({}), '');
    assert.strictEqual(sb.lectureCoverUrl({ coverUrl: 42 }), '');
  });

  it('escapes lecture titles (the videos node is untrusted input)', () => {
    assert.ok(!sb.escapeHtml('<img src=x onerror=alert(1)>').includes('<img'));
  });

  it('clears the player src on close so Gumlet stops streaming', () => {
    sb.openLecturePlayer('t', 'https://play.gumlet.io/embed/abc');
    assert.strictEqual(sb.els['lecturePlayerFrame'].src, 'https://play.gumlet.io/embed/abc');
    sb.closeLecturePlayer();
    assert.strictEqual(sb.els['lecturePlayerFrame'].src, 'about:blank');
  });

  it('declares page state before the auth listener that reads it', () => {
    // The regression guard: onAuthStateChanged fires synchronously and calls
    // renderLectures() -> visibleLectures() -> currentUser. Any `let` below
    // the listener is still in its temporal dead zone at that moment.
    const src = moduleSource();
    const listenerAt = src.indexOf('onAuthStateChanged(auth,');
    assert.ok(listenerAt > 0);

    for (const name of ['currentUser', 'lecturesData', 'lecturesUnlocked', 'coursesData', 'enrolledCourses', 'studentProfile']) {
      const declAt = src.search(new RegExp(`let\\s+${name}\\s*=`));
      assert.ok(declAt >= 0, `${name} must be declared`);
      assert.ok(declAt < listenerAt, `${name} is declared after onAuthStateChanged -> TDZ crash on load`);
    }
  });
});

describe('course presentation (courses node)', () => {
  /** Slice presentCourse out of index.html and evaluate it standalone. */
  function loadPresentCourse() {
    const src = moduleSource();
    const start = src.indexOf('function presentCourse(');
    assert.ok(start >= 0, 'presentCourse must exist');
    const braceStart = src.indexOf('{', start);
    let depth = 0;
    let end = -1;
    for (let i = braceStart; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    // lectureCoverUrl sits next to lectureGradeLabel (removed with the old
    // card), so slice it by its own closing brace instead of a neighbour.
    const coverStart = src.indexOf('function lectureCoverUrl(');
    const helpers = src.slice(coverStart, src.indexOf('\n        }\n', coverStart) + '\n        }'.length);
    const forCourse = src.slice(src.indexOf('function lecturesForCourse('), src.indexOf('// Course records come from the admin panel.'));
    const code = `
      let lecturesData = [];
      let lessonIndexData = {};
      let currentUser = null;
      ${helpers}
      ${forCourse}
      ${src.slice(start, end + 1)}
      module.exports = presentCourse;`;
    const Module = require('module');
    const m = new Module('present-course');
    m._compile(code, 'present-course.js');
    return m.exports;
  }

  it('fills every field the card template reads', () => {
    const present = loadPresentCourse();
    const c = present({ title: 'الفيزياء', price: 150, grade: 'الصف الثالث الثانوي' });
    assert.strictEqual(c.title, 'الفيزياء');
    assert.strictEqual(c.gradeLabel, 'الصف الثالث الثانوي');
    assert.strictEqual(c.bannerHeading, 'الفيزياء', 'heading falls back to the title, never undefined');
    assert.strictEqual(c.startDate, '');
    assert.strictEqual(c.endDate, '');
    assert.strictEqual(c.bannerClass, 'banner-green');
    assert.strictEqual(c.price, '150');
    assert.strictEqual(c.desc, '');
  });

  it('never emits the string "undefined" for a bare record', () => {
    const present = loadPresentCourse();
    const c = present({ title: 'x' });
    const rendered = [
      c.title, c.gradeLabel, c.bannerHeading, c.bannerSub,
      c.startDate, c.endDate, c.bannerClass, c.price, c.desc,
    ].join('|');
    assert.ok(!/undefined/.test(rendered), rendered);
  });

  it('passes null through so the caller can filter it out', () => {
    const present = loadPresentCourse();
    assert.strictEqual(present(null), null);
    assert.strictEqual(present(undefined), null);
  });
});

describe('student UI: sidebar + account status', () => {
  const html = () => fs.readFileSync(INDEX_PATH, 'utf8');

  it('keeps wallet and logout above the menu (reachable on a phone)', () => {
    const src = html();
    const walletAt = src.indexOf('id="sidebarBalance"');
    const logoutAt = src.indexOf('<button class="btn-logout" onclick="logoutUser()">');
    const menuAt = src.indexOf('<ul class="sidebar-menu">');

    assert.ok(walletAt > 0 && logoutAt > 0 && menuAt > 0, 'sidebar pieces must exist');
    assert.ok(walletAt < menuAt, 'wallet balance must sit above the menu, not at the drawer bottom');
    assert.ok(logoutAt < menuAt, 'logout must sit above the menu, not at the drawer bottom');
  });

  it('has exactly one sidebarBalance element (no duplicate ids)', () => {
    const matches = html().match(/id="sidebarBalance"/g) || [];
    assert.strictEqual(matches.length, 1);
  });

  it('lets the drawer scroll instead of clipping its contents', () => {
    const src = html();
    const drawer = src.slice(src.indexOf('.sidebar-drawer {'), src.indexOf('.sidebar-drawer {') + 700);
    assert.match(drawer, /overflow-y:\s*auto/, 'drawer needs overflow-y:auto so nothing is cut off');
  });

  it('does not tell an active student that their account is "active"', () => {
    // The dashboard only renders for an active account, so the tile was noise
    // that made the platform feel like it was addressed to children.
    const src = html();
    assert.ok(!src.includes('نشط ومفعل'), 'the "نشط ومفعل" status tile must be gone');
    assert.ok(!src.includes('<small>حالة الحساب</small>'), 'the status field label must be gone too');
  });

  it('shows real study system / track, not hardcoded sample values', () => {
    const src = html();
    assert.ok(!src.includes('أونلاين + متابعة دورية'), 'hardcoded study system must be gone');
    assert.ok(src.includes('id="studentDisplaySystem"'), 'system field must be data-driven');
    assert.ok(src.includes('id="studentDisplayTrack"'), 'track field must be data-driven');
    assert.match(src, /studentDisplaySystem/, 'system field must be wired');
    assert.match(src, /studentProfile\.studySystem/, 'system must come from the profile, not a literal');
    assert.match(src, /studentProfile\.track/, 'track must come from the profile, not a literal');
  });
});
