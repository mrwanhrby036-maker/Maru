/**
 * Unit tests for "add a lesson inside its course" in admin.html.
 *
 * The standalone «رفع الفيديوهات» tab was removed on purpose: a lesson has to
 * be created from inside a course, otherwise it is published outside every
 * course and never shows up on the course page. These tests slice the real
 * functions out of admin.html and prove that contract:
 *
 *   - no course open  -> nothing is written,
 *   - a course open   -> the lesson record carries that course's title + grade
 *                        (and its database key), no matter what the hidden
 *                        inputs say,
 *   - the lesson is mirrored into its course-scoped index right away,
 *   - the upload form is cleared but the sheet stays open for the next lesson.
 *
 * Run: npx mocha tests/admin-lessons.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ADMIN_PATH = path.join(__dirname, '..', 'admin.html');

function adminSource() {
  return fs.readFileSync(ADMIN_PATH, 'utf8');
}

function sliceFunction(src, name) {
  const asyncAt = src.indexOf(`async function ${name}(`);
  const plainAt = src.indexOf(`function ${name}(`);
  const useAsync = asyncAt >= 0 && (plainAt < 0 || asyncAt <= plainAt);
  const start = useAsync ? asyncAt : plainAt;
  assert.ok(start >= 0, `missing function ${name} in admin.html`);
  const braceStart = src.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

function buildSandbox(opts = {}) {
  const src = adminSource();
  const fns = ['handleVideoUpload', 'lessonsOfCourse']
    .map((n) => sliceFunction(src, n))
    .join('\n\n');

  const code = `
    const toasts = [];
    const writes = [];
    let syncCalls = 0;
    let listRenders = 0;

    function showToast(m) { toasts.push(String(m)); }
    function renderCourseLessonsAdmin() { listRenders++; }
    function renderCoursesAdmin() { listRenders++; }
    async function syncLessonIndex() { syncCalls++; }
    function setUploadProgress() {}
    function hideUploadProgress() {}
    async function requestGumletUploadTicket() { return { asset_id: 'asset123', upload_url: 'https://upload.gumlet/x' }; }
    async function putFileToGumlet(url, file, onProgress) {
      if (onProgress) { onProgress(0); onProgress(100); }
    }

    const els = {};
    function el(id) {
      if (!els[id]) els[id] = { id, value: '', textContent: '', files: [], dataset: {}, reset() { els[id].wasReset = true; } };
      return els[id];
    }
    // The form object the submit event carries.
    const form = {
      reset() { form.wasReset = true; },
      querySelector() { return null; },
    };
    const document = { getElementById: (id) => el(id) };

    const firebase = {
      database() {
        return {
          ref(p) { return { push() { return { set(rec) { writes.push([p, rec]); return Promise.resolve(); } }; } }; },
        };
      },
    };
    const console = { error() {} };

    let coursesCache = ${JSON.stringify(opts.courses || {})};
    let lessonModalCourseKey = ${JSON.stringify(opts.openKey || null)};
    let videosCache = ${JSON.stringify(opts.videos || [])};
  `;

  const api = `
    module.exports = {
      toasts, writes, form, els, el,
      get syncCalls() { return syncCalls; },
      get listRenders() { return listRenders; },
      setOpenKey(k) { lessonModalCourseKey = k; },
      lessonsOfCourse,
      run(file) {
        el('videoTitleInput').value = 'المحاضرة الأولى - شرح الباب الأول';
        el('videoDurationInput').value = '60 دقيقة';
        el('videoAccessSelect').value = 'للمشتركين فقط';
        el('videoDescInput').value = '';
        el('videoFileInput').files = file ? [file] : [];
        el('videoGradeSelect').value = 'قيمة مزيفة لا تخص الكورس';
        el('videoCourseSelect').value = 'كورس مزيف';
        return handleVideoUpload({ preventDefault() {}, target: form });
      },
    };
  `;

  const Module = require('module');
  const m = new Module('admin-lessons-sandbox');
  m.filename = 'admin-lessons-sandbox.js';
  m._compile([code, fns, api].join('\n'), 'admin-lessons-sandbox.js');
  return m.exports;
}

const COURSES = {
  '-courseA': {
    title: 'التاريخ — الصف الثالث الثانوي',
    grade: 'الصف الثالث الثانوي',
    price: 440,
    createdAt: 1,
  },
};

const file = () => ({ name: 'lesson.mp4', size: 1024 });

describe('admin.html: a lesson is created inside its course', () => {
  it('refuses to publish a lesson when no course is open', async () => {
    const sb = buildSandbox({ courses: COURSES, openKey: null });

    await sb.run(file());

    assert.strictEqual(sb.writes.length, 0, 'nothing may be written without a course');
    assert.match(sb.toasts.join(' '), /افتح الكورس/);
  });

  it('saves the lesson under the open course, ignoring the hidden inputs', async () => {
    const sb = buildSandbox({ courses: COURSES, openKey: '-courseA' });

    await sb.run(file());

    assert.strictEqual(sb.writes.length, 1);
    const [pathName, record] = sb.writes[0];
    assert.strictEqual(pathName, 'videos');
    assert.strictEqual(record.course, COURSES['-courseA'].title);
    assert.strictEqual(record.grade, COURSES['-courseA'].grade);
    assert.strictEqual(record.courseKey, '-courseA');
    assert.strictEqual(record.title, 'المحاضرة الأولى - شرح الباب الأول');
    assert.strictEqual(record.gumletUrl, 'https://play.gumlet.io/embed/asset123');
    assert.strictEqual(record.coverUrl, undefined, 'a lesson carries no image of its own');
  });

  it('mirrors the new lesson into its course index and repaints', async () => {
    const sb = buildSandbox({ courses: COURSES, openKey: '-courseA' });

    await sb.run(file());

    assert.strictEqual(sb.syncCalls, 1, 'enrolled students must see the new lesson without a reload');
    assert.ok(sb.listRenders >= 1, 'the course + lesson lists are repainted');
  });

  it('clears the form but keeps the course open for the next lesson', async () => {
    const sb = buildSandbox({ courses: COURSES, openKey: '-courseA' });

    await sb.run(file());

    assert.strictEqual(sb.form.wasReset, true);
    assert.match(sb.toasts.join(' '), /التاريخ — الصف الثالث الثانوي/);
  });

  it('does not upload anything when no file was picked', async () => {
    const sb = buildSandbox({ courses: COURSES, openKey: '-courseA' });

    await sb.run(null);

    assert.strictEqual(sb.writes.length, 0);
    assert.match(sb.toasts.join(' '), /اختر ملف فيديو/);
  });

  it('counts a course\'s lessons by exact course key, regardless of repeated titles', () => {
    const sb = buildSandbox({
      courses: COURSES,
      openKey: '-courseA',
      videos: [
        { _key: 'v1', title: 'محاضرة 1', courseKey: '-courseA', course: COURSES['-courseA'].title, duration: '60 دقيقة' },
        { _key: 'v2', title: 'محاضرة 2', courseKey: '-courseB', course: COURSES['-courseA'].title, duration: '50 دقيقة' },
        { _key: 'v3', title: 'محاضرة قديمة', course: COURSES['-courseA'].title, duration: '40 دقيقة' },
      ],
    });

    const lessons = sb.lessonsOfCourse(COURSES['-courseA'], '-courseA');
    assert.deepStrictEqual(lessons.map((v) => v._key), ['v1']);
  });
});
