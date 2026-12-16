/**
 * Course cover URLs come directly from the course record so their image loads
 * with the course snapshot instead of waiting for the videos node.
 *
 * Run: npx mocha tests/cover-url.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const INDEX_PATH = path.join(__dirname, '..', 'index.html');

function moduleSource() {
  const html = fs.readFileSync(INDEX_PATH, 'utf8').replace(/\r\n/g, '\n');
  const m = html.match(/<script[^>]*type="module"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(m, 'index.html must contain a module script');
  return m[1];
}

function buildSandbox() {
  const src = moduleSource();
  const start = src.indexOf('function courseCoverUrl(');
  assert.ok(start >= 0, 'cover helpers must exist');

  // Slice the helper itself by brace matching.
  const coverEnd = src.indexOf('\n        }\n', start) + '\n        }'.length;
  const code = `
    ${src.slice(start, coverEnd)}
    ${src.slice(src.indexOf('function lectureBelongsToCourse('), src.indexOf('function escapeHtml('))}
    ${src.slice(src.indexOf('function lecturesForCourse('), src.indexOf('// Course records come from the admin panel.'))}
    ${src.slice(src.indexOf('function presentCourse('), src.indexOf('// Render Courses'))}
    let lecturesData = [];
    let currentUser = null;
    let enrolledCourses = [];
    function setLectures(v) { lecturesData = v; }
    function setCurrentUser(v) { currentUser = v; }
    function setEnrolledCourses(v) { enrolledCourses = v; }
    module.exports = {
      courseCoverUrl, presentCourse, lecturesForCourse,
      setLectures, setCurrentUser, setEnrolledCourses,
      getLectures: () => lecturesData,
    };
  `;

  const Module = require('module');
  const m = new Module('cover-url-sandbox');
  m.filename = 'cover-url-sandbox.js';
  m._compile(code, 'cover-url-sandbox.js');
  return m.exports;
}

describe('courseCoverUrl', () => {
  let sb;
  before(() => { sb = buildSandbox(); });

  it('keeps a plain https cover', () => {
    assert.strictEqual(
      sb.courseCoverUrl({ coverUrl: 'https://i.ibb.co/abc/cover.jpg' }),
      'https://i.ibb.co/abc/cover.jpg'
    );
  });

  it('drops anything that is not a plain https URL', () => {
    for (const bad of [
      'http://insecure/x.jpg',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      '//evil.example/x.jpg',
      'https://x/y.jpg" onerror="alert(1)',
      '',
      42,
      null,
    ]) {
      assert.strictEqual(sb.courseCoverUrl({ coverUrl: bad }), '', `${bad} must be rejected`);
    }
  });
});

describe('course lesson visibility', () => {
  let sb;
  before(() => { sb = buildSandbox(); });

  beforeEach(() => {
    sb.setLectures([]);
    sb.setCurrentUser(null);
    sb.setEnrolledCourses([]);
  });

  it('hides all lessons from guests', () => {
    sb.setLectures([{ title: 'محاضرة', courseKey: 'c1', course: 'الفيزياء' }]);
    assert.deepStrictEqual(sb.lecturesForCourse({ id: 'c1', title: 'الفيزياء' }), []);
  });

  it('hides lessons from signed-in students who are not enrolled', () => {
    sb.setCurrentUser({ uid: 'u1' });
    sb.setLectures([{ title: 'محاضرة', courseKey: 'c1', course: 'الفيزياء' }]);
    assert.deepStrictEqual(sb.lecturesForCourse({ id: 'c1', title: 'الفيزياء' }), []);
  });

  it('shows only videos keyed to an enrolled course', () => {
    sb.setEnrolledCourses(['c1']);
    sb.setCurrentUser({ uid: 'u1' });
    sb.setLectures([
      { title: 'الدرس المطلوب', courseKey: 'c1', createdAt: 5 },
      { title: 'درس آخر', courseKey: 'c2', createdAt: 6 },
    ]);
    const lessons = sb.lecturesForCourse({ id: 'c1', title: 'الفيزياء' });
    assert.deepStrictEqual(lessons.map((l) => l.title), ['الدرس المطلوب']);
  });

});

describe('presentCourse cover source', () => {
  let sb;
  before(() => { sb = buildSandbox(); });

  beforeEach(() => {
    sb.setLectures([]);
    sb.setCurrentUser({ uid: 'u1', grade: '12' });
    sb.setEnrolledCourses([]);
  });

  it('uses the course record cover even when lecture covers differ', () => {
    sb.setEnrolledCourses(['c1']);
    sb.setLectures([{ title: 'lec', courseKey: 'c1', coverUrl: 'https://i.ibb.co/lec/cover.jpg', createdAt: 1 }]);
    const course = sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100, coverUrl: 'https://i.ibb.co/course/cover.jpg' });
    assert.strictEqual(course.coverUrl, 'https://i.ibb.co/course/cover.jpg');
  });

  it('does not wait for a lecture cover when the course has none', () => {
    sb.setEnrolledCourses(['c1']);
    sb.setLectures([{ title: 'lec', courseKey: 'c1', coverUrl: 'https://i.ibb.co/lec/cover.jpg', createdAt: 1 }]);
    const course = sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100 });
    assert.strictEqual(course.coverUrl, '');
  });

  it('rejects an invalid course cover without borrowing a lecture cover', () => {
    sb.setEnrolledCourses(['c1']);
    sb.setLectures([{ title: 'lec', courseKey: 'c1', coverUrl: 'https://i.ibb.co/lec/cover.jpg', createdAt: 1 }]);
    const course = sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100, coverUrl: 'javascript:alert(1)' });
    assert.strictEqual(course.coverUrl, '');
  });

  it('leaves the fallback when the course has no cover', () => {
    const course = sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100 });
    assert.strictEqual(course.coverUrl, '');
  });

  it('uses the course record cover for signed-out visitors', () => {
    sb.setCurrentUser(null);
    sb.setLectures([{ title: 'lec', course: 'الفيزياء', coverUrl: 'https://i.ibb.co/lec/cover.jpg', createdAt: 1 }]);
    assert.strictEqual(sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100 }).coverUrl, '');
    assert.strictEqual(
      sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100, coverUrl: 'https://i.ibb.co/own/cover.jpg' }).coverUrl,
      'https://i.ibb.co/own/cover.jpg'
    );
  });
});

describe('course cover loading UI', () => {
  const src = moduleSource();

  it('creates eager, high-priority image requests for the first visible covers', () => {
    assert.match(src, /data-cover-src="\$\{escapeHtml\(course\.coverUrl\)\}"[^`]*loading="\$\{prioritizeCover \? 'eager' : 'lazy'\}" fetchpriority="\$\{prioritizeCover \? 'high' : 'low'\}"/);
  });

  it('attaches card image events before assigning the source', () => {
    const loaded = src.indexOf("cover.addEventListener('load'");
    const failed = src.indexOf("cover.addEventListener('error'");
    const assigned = src.indexOf('cover.src = cover.dataset.coverSrc');
    assert.ok(loaded >= 0 && failed > loaded && assigned > failed);
  });

  it('preloads one validated course cover after the course snapshot arrives', () => {
    assert.match(src, /preload\.rel = 'preload';[\s\S]*?preload\.as = 'image';[\s\S]*?preload\.href = coverUrl;/);
    // Rendering now goes through the active grade filter (renderCourses(applyGradeFilter(...))),
    // so assert the intent: the cover preload happens before the grid repaint.
    const preloadAt = src.indexOf('preloadFirstCourseCover(coursesData);');
    const renderAt = src.indexOf('renderCourses(', preloadAt);
    assert.ok(preloadAt >= 0 && renderAt > preloadAt);
  });

  it('keeps the course-page fallback until the eager image loads', () => {
    const loadHandler = src.indexOf('img.onload = () => {', src.indexOf('function renderCoursePage()'));
    const fallbackHidden = src.indexOf("fallback.style.display = 'none'", loadHandler);
    const sourceAssigned = src.indexOf('img.src = presented.coverUrl', loadHandler);
    assert.ok(loadHandler >= 0 && fallbackHidden > loadHandler && sourceAssigned > fallbackHidden);
    assert.match(src, /img\.loading = 'eager';[\s\S]*?img\.setAttribute\('fetchpriority', 'high'\);/);
  });
});
