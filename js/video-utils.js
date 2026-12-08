(function (root) {
    const api = {
        safeUrl(value) {
            try {
                const url = new URL(value);
                return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
            } catch { return ''; }
        },
        playback(value) {
            const safe = api.safeUrl(value);
            if (!safe) return { url: '', embed: false };
            const url = new URL(safe);
            const watch = url.pathname.match(/^\/watch\/([a-zA-Z0-9_-]+)\/?$/);
            if (['gumlet.tv', 'www.gumlet.tv'].includes(url.hostname) && watch) {
                return { url: `https://play.gumlet.io/embed/${watch[1]}`, embed: true };
            }
            return { url: safe, embed: url.hostname === 'play.gumlet.io' && url.pathname.startsWith('/embed/') };
        },
        matchesCourse(video, course) {
            return video.courseId ? String(video.courseId) === String(course.id)
                : video.course === course.title && (!video.grade || video.grade === course.gradeLabel);
        },
        canWatch(video, courses, enrolled) {
            return video.access === 'محاضرة مجانية تجريبية' || courses.some(course =>
                api.matchesCourse(video, course) && enrolled.some(id => String(id) === String(course.id)));
        }
    };
    root.VideoUtils = api;
    if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
