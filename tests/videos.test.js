const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const VideoUtils = require('../js/video-utils');

const course = { id: 'c1', title: 'باقة الفيزياء', gradeLabel: 'الصف الثالث الثانوي' };
test('HTTPS links only; reject temporary, executable, and malformed URLs', () => {
    for (const value of ['', undefined, 'blob:test', 'javascript:alert(1)', 'http://host/video', 'https://user:pass@host/video']) {
        assert.equal(VideoUtils.safeUrl(value), '');
    }
    assert.equal(VideoUtils.safeUrl('https://play.gumlet.io/embed/test'), 'https://play.gumlet.io/embed/test');
});
test('stable course ID and legacy course title/grade both match enrollments', () => {
    assert.equal(VideoUtils.canWatch({ courseId: 'c1' }, [course], ['c1']), true);
    assert.equal(VideoUtils.canWatch({ course: course.title, grade: course.gradeLabel }, [course], ['c1']), true);
    assert.equal(VideoUtils.canWatch({ course: course.title, grade: 'other' }, [course], ['c1']), false);
    assert.equal(VideoUtils.canWatch({ courseId: 'other', course: course.title }, [course], ['c1']), false);
    assert.equal(VideoUtils.canWatch({ courseId: 'c1' }, [course], []), false);
    assert.equal(VideoUtils.canWatch({ access: 'محاضرة مجانية تجريبية' }, [], []), true);
});
function uploadHarness(url, fail = false) {
    const source = fs.readFileSync('admin.html', 'utf8');
    const helper = source.slice(source.indexOf('        function publicVideoCard'), source.indexOf('        // Video Upload & Gumlet Integration'));
    const fn = source.slice(source.indexOf('        async function handleVideoUpload'), source.indexOf('        async function deleteVideo'));
    const values = {
        videoTitleInput: 'المحاضرة الأولى', videoGradeSelect: course.gradeLabel,
        videoCourseSelect: course.title, videoDurationInput: '55 دقيقة', videoAccessSelect: 'للمشتركين فقط',
        videoHostSelect: 'gumlet', videoGumletUrlInput: url, videoDescInput: 'شرح الفصل الأول'
    };
    const elements = Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { value }]));
    elements.videoCourseSelect.selectedOptions = [{ dataset: { courseId: 'c1' } }];
    const writes = [], removals = [], messages = [];
    let reset = false;
    const btn = { textContent: 'نشر', dataset: {} };
    const database = () => ({ ref: path => ({
        push: () => ({ key: 'video-1' }),
        set: async value => {
            if (fail) throw Error('denied');
            writes.push({ path, value });
        },
        remove: async () => removals.push(path)
    }) });
    database.ServerValue = { TIMESTAMP: { '.sv': 'timestamp' } };
    const ctx = vm.createContext({ document: { getElementById: id => elements[id] }, VideoUtils,
        firebase: { database }, showToast: msg => messages.push(msg), toggleGumletUrlInput() {}, console: { error() {} },
        Promise });
    vm.runInContext(`${helper}\n${fn}`, ctx);
    return { writes, removals, messages, btn, wasReset: () => reset,
        run: () => ctx.handleVideoUpload({ preventDefault() {}, target: { querySelector: () => btn, reset() { reset = true; } } }) };
}
test('admin publishes safe public card metadata and keeps playback URL separate', async () => {
    const h = uploadHarness('https://play.gumlet.io/embed/test');
    await h.run();
    assert.equal(h.writes.length, 3);
    assert.deepEqual(h.writes.map(write => write.path), [
        'videoContent/video-1', 'videos/video-1', 'videoCatalog/video-1'
    ]);
    assert.equal(h.writes[0].value.videoUrl, 'https://play.gumlet.io/embed/test');
    assert.equal(h.writes[0].value.host, 'gumlet');
    assert.equal(h.writes[0].value.description, 'شرح الفصل الأول');
    assert.equal(h.writes[1].value.courseId, 'c1');
    assert.equal(h.writes[1].value.description, 'شرح الفصل الأول');
    assert.equal('videoUrl' in h.writes[1].value, false);
    assert.equal('videoUrl' in h.writes[2].value, false);
    assert.equal('description' in h.writes[2].value, false);
    assert.equal(h.wasReset(), true);
    assert.equal(h.btn.disabled, false);
});
test('missing URL never writes metadata or reports successful publication', async () => {
    const h = uploadHarness('');
    await h.run();
    assert.equal(h.writes.length, 0);
    assert.equal(h.wasReset(), false);
    assert.equal(h.btn.disabled, false);
    assert.match(h.messages[0], /HTTPS/);
});
test('database rejection preserves form and reports failure', async () => {
    const h = uploadHarness('https://play.gumlet.io/embed/test', true);
    await h.run();
    assert.equal(h.wasReset(), false);
    assert.equal(h.btn.disabled, false);
    assert.match(h.messages[0], /تعذر/);
});

function deleteHarness({ confirmResult = true, fail = false } = {}) {
    const source = fs.readFileSync('admin.html', 'utf8');
    const fn = source.slice(source.indexOf('        async function deleteVideo'), source.indexOf('        function renderVideos'));
    const calls = [], messages = [], errors = [];
    const database = () => ({ ref: path => {
        calls.push(['ref', path]);
        return { remove: async () => {
            calls.push(['remove', path]);
            if (fail) throw Object.assign(Error('denied'), { code: 'PERMISSION_DENIED' });
        } };
    } });
    const ctx = vm.createContext({
        firebase: { database },
        confirm: () => confirmResult,
        showToast: message => messages.push(message),
        console: { error: (...args) => errors.push(args) }
    });
    vm.runInContext(fn, ctx);
    return { calls, messages, errors, run: key => ctx.deleteVideo(key) };
}

test('admin deletes public metadata, student metadata, and protected playback by key', async () => {
    const h = deleteHarness();
    await h.run('-Oabc123');
    const removedPaths = h.calls.filter(([kind]) => kind === 'remove').map(([, path]) => path).sort();
    assert.deepEqual(removedPaths, [
        'videoCatalog/-Oabc123', 'videoContent/-Oabc123', 'videos/-Oabc123'
    ]);
    assert.match(h.messages[0], /تم حذف/);
});

test('video deletion is cancelled without touching Firebase', async () => {
    const h = deleteHarness({ confirmResult: false });
    await h.run('-Oabc123');
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.messages, []);
});

test('video deletion reports permission failures instead of a false success', async () => {
    const h = deleteHarness({ fail: true });
    await h.run('-Oabc123');
    assert.match(h.messages[0], /صلاحية/);
    assert.equal(h.errors.length, 1);
});

test('invalid video key is rejected before confirmation or database access', async () => {
    const h = deleteHarness();
    await h.run('');
    assert.deepEqual(h.calls, []);
    assert.match(h.messages[0], /تحديد المحاضرة/);
});

test('public visitors see video cards and clicking one asks them to sign in', () => {
    const source = fs.readFileSync('index.html', 'utf8');
    const start = source.indexOf('        function renderLectures()');
    const end = source.indexOf('        // Navigation', start);
    const fn = source.slice(start, end);
    const list = {
        children: [],
        replaceChildren() { this.children = []; },
        append(...items) { this.children.push(...items); }
    };
    const document = {
        getElementById: id => id === 'lecturesList' ? list : null,
        createElement: tag => ({ tagName: tag.toUpperCase(), style: {}, children: [], append(...items) { this.children.push(...items); } }),
        createTextNode: text => ({ textContent: text })
    };
    const navigations = [], messages = [];
    const ctx = vm.createContext({
        document,
        auth: { currentUser: null },
        publishedVideos: [{ id: 'v1', title: 'محاضرة تجريبية', course: course.title, grade: course.gradeLabel, duration: '55 دقيقة' }],
        activeLectureCourse: null,
        coursesData: [],
        enrolledCourses: [],
        VideoUtils,
        navigateTo: view => navigations.push(view),
        showToast: message => messages.push(message)
    });
    vm.runInContext(fn, ctx);
    ctx.renderLectures();
    assert.equal(list.children.length, 1);
    const card = list.children[0];
    assert.equal(card.children[0].textContent, 'محاضرة تجريبية');
    const button = card.children[2];
    assert.match(button.textContent, /سجّل الدخول/);
    button.onclick();
    assert.deepEqual(navigations, ['login']);
    assert.match(messages[0], /سجّل الدخول/);
});

test('student sidebar places a visible red logout button above the wallet balance', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    const sidebar = html.slice(html.indexOf('<aside class="sidebar-drawer"'), html.indexOf('</aside>'));
    assert.match(sidebar, /class="btn-logout sidebar-logout"/);
    assert.ok(sidebar.indexOf('sidebar-logout') < sidebar.indexOf('sidebar-wallet-box'));
    assert.match(html, /\.sidebar-drawer \.sidebar-logout\s*\{[^}]*background:\s*#dc2626/s);
    assert.match(html, /\.sidebar-menu\s*\{[^}]*flex:\s*0 0 auto/s);
});

test('all inline application scripts parse', () => {
    for (const path of ['admin.html', 'index.html']) {
        const html = fs.readFileSync(path, 'utf8');
        for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
            const script = match[1].replace(/^\s*import .*;\s*$/gm, '');
            new vm.Script(script, { filename: path });
        }
    }
});

test('Gumlet watch URLs from legacy saved lectures become embed URLs at playback', () => {
    const id = '6b1716bbda5c7ebac0e148f6';
    assert.deepEqual(VideoUtils.playback(`https://gumlet.tv/watch/${id}`), {
        url: `https://play.gumlet.io/embed/${id}`, embed: true
    });
    assert.equal(VideoUtils.playback(`https://www.gumlet.tv/watch/${id}/?share=1`).url,
        `https://play.gumlet.io/embed/${id}`);
    assert.equal(VideoUtils.playback(`https://play.gumlet.io/embed/${id}`).embed, true);
    assert.equal(VideoUtils.playback('https://cdn.example.com/video.mp4').embed, false);
    assert.equal(VideoUtils.playback(`https://gumlet.tv.evil.example/watch/${id}`).embed, false);
    assert.equal(VideoUtils.playback('javascript:alert(1)').url, '');
});

test('home opens with courses instead of a welcome introduction; lectures remain', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    const home = html.slice(html.indexOf('<main id="view-home"'), html.indexOf('</main>'));
    assert.doesNotMatch(home, /hero-section|ابدأ رحلتك الآن/);
    assert.match(home, /id="coursesSection"/);
    assert.match(home, /id="lecturesList"/);
    assert.match(html, /id="lecturePlayerModal"/);
});
