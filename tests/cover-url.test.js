/**
 * The `coverUrl` fallback is shared across pages.
 *
 * A cover belongs to a lecture (a video record), but a course is what the
 * student actually buys, so a course with no cover of its own borrows the
 * cover of its newest lecture before falling back to the gradient banner.
 * This file holds that rule for index.html (which renders both).
 *
 * Run: npx mocha tests/cover-url.test.js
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

function buildSandbox() {
  const src = moduleSource();
  const start = src.indexOf('function lectureCoverUrl(');
  const end = src.indexOf('window.renderLectures = renderLectures;');
  assert.ok(start >= 0 && end > start, 'cover helpers must exist');

  // lectureCoverUrl's neighbour was removed with the old lecture card, so
  // slice the helper itself by brace matching.
  const coverEnd = src.indexOf('\n        }\n', start) + '\n        }'.length;
  const code = `
    ${src.slice(start, coverEnd)}
    ${src.slice(src.indexOf('function lectureBelongsToCourse('), src.indexOf('function lectureVisibleForStudent('))}
    ${src.slice(src.indexOf('function lecturesForCourse('), src.indexOf('// Course records come from the admin panel.'))}
    ${src.slice(src.indexOf('function presentCourse('), src.indexOf('// Render Courses'))}
    let lecturesData = [];
    let lessonIndexData = {};
    let currentUser = null;
    function setLectures(v) { lecturesData = v; }
    function setLessonIndex(v) { lessonIndexData = v; }
    function setCurrentUser(v) { currentUser = v; }
    module.exports = {
      lectureCoverUrl, presentCourse, lecturesForCourse,
      setLectures, setLessonIndex, setCurrentUser,
      getLectures: () => lecturesData,
    };
  `;

  const Module = require('module');
  const m = new Module('cover-url-sandbox');
  m.filename = 'cover-url-sandbox.js';
  m._compile(code, 'cover-url-sandbox.js');
  return m.exports;
}

describe('lectureCoverUrl', () => {
  let sb;
  before(() => { sb = buildSandbox(); });

  it('keeps a plain https cover', () => {
    assert.strictEqual(
      sb.lectureCoverUrl({ coverUrl: 'https://i.ibb.co/abc/cover.jpg' }),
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
      assert.strictEqual(sb.lectureCoverUrl({ coverUrl: bad }), '', `${bad} must be rejected`);
    }
  });
});

describe('guest lesson list (public lesson index)', () => {
  let sb;
  before(() => { sb = buildSandbox(); });

  beforeEach(() => {
    sb.setLectures([]);
    sb.setLessonIndex({});
    sb.setCurrentUser(null);
  });

  it('lists lessons for a signed-out visitor from the public index', () => {
    sb.setLessonIndex({
      'الفيزياء': {
        l2: { title: 'المحاضرة الثانية', duration: '50 دقيقة', index: 2 },
        l1: { title: 'المحاضرة الأولى', duration: '45 دقيقة', index: 1 },
      },
    });
    const lessons = sb.lecturesForCourse({ id: 'c1', title: 'الفيزياء' });
    assert.deepStrictEqual(lessons.map((l) => l.title), ['المحاضرة الأولى', 'المحاضرة الثانية']);
    assert.ok(lessons.every((l) => l._public === true));
  });

  it('matches the index key case-insensitively and by slug', () => {
    sb.setLessonIndex({ 'الباب-الأول': { l1: { title: 'درس', index: 1 } } });
    const lessons = sb.lecturesForCourse({ id: 'k1', title: 'الباب الأول' });
    assert.strictEqual(lessons.length, 1);
  });

  it('prefers the signed-in student\'s full lecture list when available', () => {
    sb.setLessonIndex({ 'الفيزياء': { l1: { title: 'من الفهرس', index: 1 } } });
    sb.setCurrentUser({ uid: 'u1', grade: '12' });
    sb.setLectures([{ title: 'من الفيديوهات', course: 'الفيزياء', createdAt: 5 }]);
    const lessons = sb.lecturesForCourse({ id: 'c1', title: 'الفيزياء' });
    assert.deepStrictEqual(lessons.map((l) => l.title), ['من الفيديوهات']);
  });

  it('returns an empty list when nothing is published for the course', () => {
    assert.deepStrictEqual(sb.lecturesForCourse({ id: 'c1', title: 'الرياضيات' }), []);
    assert.deepStrictEqual(sb.lecturesForCourse(null), []);
  });
});

describe('presentCourse cover fallback', () => {
  let sb;
  before(() => { sb = buildSandbox(); });

  beforeEach(() => {
    sb.setLectures([]);
    sb.setLessonIndex({});
    // Cover-lending reads the full `videos` node, which only a signed-in
    // student can read; guests fall back to the course's own cover.
    sb.setCurrentUser({ uid: 'u1', grade: '12' });
  });

  it('uses the course cover when the admin set one', () => {
    sb.setLectures([{ title: 'lec', course: 'الفيزياء', coverUrl: 'https://i.ibb.co/lec/cover.jpg', createdAt: 1 }]);
    const course = sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100, coverUrl: 'https://i.ibb.co/course/cover.jpg' });
    assert.strictEqual(course.coverUrl, 'https://i.ibb.co/course/cover.jpg');
  });

  it('borrows the newest lecture cover for a course that has none', () => {
    sb.setLectures([
      { title: 'old', course: 'الفيزياء', coverUrl: 'https://i.ibb.co/old/cover.jpg', createdAt: 10 },
      { title: 'new', course: 'الفيزياء', coverUrl: 'https://i.ibb.co/new/cover.jpg', createdAt: 99 },
      { title: 'other course', course: 'الكيمياء', coverUrl: 'https://i.ibb.co/chem/cover.jpg', createdAt: 200 },
    ]);
    const course = sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100 });
    assert.strictEqual(course.coverUrl, 'https://i.ibb.co/new/cover.jpg', 'newest matching lecture wins');
  });

  it('matches the course name with surrounding spaces and case-insensitively', () => {
    sb.setLectures([{ title: 'lec', course: ' Physics ', coverUrl: 'https://i.ibb.co/p/cover.jpg', createdAt: 1 }]);
    const course = sb.presentCourse({ id: 'c1', title: 'physics', price: 100 });
    assert.strictEqual(course.coverUrl, 'https://i.ibb.co/p/cover.jpg');
  });

  it('leaves the gradient banner when nothing has a cover', () => {
    sb.setLectures([{ title: 'lec', course: 'الفيزياء', createdAt: 1 }]);
    const course = sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100 });
    assert.strictEqual(course.coverUrl, '');
  });

  it('never borrows a non-https lecture cover', () => {
    sb.setLectures([{ title: 'lec', course: 'الفيزياء', coverUrl: 'javascript:alert(1)', createdAt: 1 }]);
    const course = sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100 });
    assert.strictEqual(course.coverUrl, '');
  });

  it('never borrows a lecture from a different course', () => {
    sb.setLectures([{ title: 'lec', course: 'الكيمياء', coverUrl: 'https://i.ibb.co/chem/cover.jpg', createdAt: 1 }]);
    const course = sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100 });
    assert.strictEqual(course.coverUrl, '');
  });

  it('shows only the course\'s own cover to a signed-out visitor', () => {
    // `videos` (and therefore lecture covers) is not readable without auth,
    // so a guest card must not depend on it.
    sb.setCurrentUser(null);
    sb.setLectures([{ title: 'lec', course: 'الفيزياء', coverUrl: 'https://i.ibb.co/lec/cover.jpg', createdAt: 1 }]);
    assert.strictEqual(sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100 }).coverUrl, '');
    assert.strictEqual(
      sb.presentCourse({ id: 'c1', title: 'الفيزياء', price: 100, coverUrl: 'https://i.ibb.co/own/cover.jpg' }).coverUrl,
      'https://i.ibb.co/own/cover.jpg'
    );
  });
});
