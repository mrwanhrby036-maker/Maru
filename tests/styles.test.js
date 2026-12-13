/**
 * Guard: every class used in index.html markup must have a CSS rule.
 *
 * A whole CSS block (the course-card body + its action buttons) was deleted by
 * accident along with the old "lessons sheet", so «الإشتراك في الكورس» and
 * «شوف محاضرات الكورس» shipped as invisible text with no border or background.
 * Nothing failed loudly — the page just looked broken. This test fails loudly.
 *
 * Run: npx mocha tests/styles.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const INDEX_PATH = path.join(__dirname, '..', 'index.html');

// Classes whose only styling is inline in the markup (so a missing rule is
// fine), Font Awesome names, and behaviour-only hooks JS toggles/binds to.
const ALLOWED = new Set([
  'inactive',          // toggled by JS, styled through .view-section
  'course-lessons-btn', 'course-subscribe-btn', 'course-enter-btn', // hooks
  'step-wizard-nav', 'step-indicator', 'reg-step', // inline styling in the markup
]);

function indexSource() {
  return fs.readFileSync(INDEX_PATH, 'utf8');
}

function cssClasses(src) {
  const style = src.slice(src.indexOf('<style>') + 7, src.indexOf('</style>'));
  const out = new Set();
  for (const m of style.matchAll(/\.([A-Za-z][\w-]*)/g)) out.add(m[1]);
  return out;
}

/**
 * Drop every `${ ... }` expression (brace-matched) so the template strings
 * renderCourses() builds can be scanned for their *literal* classes only.
 */
function stripExpressions(src) {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '$' && src[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        i++;
      }
      i--;
      continue;
    }
    out += src[i];
  }
  return out;
}

// Every literal class in a class="" attribute, including those inside the
// template strings renderCourses() builds (they are real markup too).
function usedClasses(src) {
  const out = new Set();
  for (const m of stripExpressions(src).matchAll(/class="([^"]*)"/g)) {
    m[1].split(/\s+/).forEach((raw) => {
      const cls = raw.trim();
      if (!cls || cls.includes('${')) return;
      if (cls.startsWith('fa-') || cls === 'fa-solid' || cls === 'fa-regular' || cls === 'fa-brands') return;
      out.add(cls);
    });
  }
  return out;
}

describe('index.html stylesheet coverage', () => {
  const src = indexSource();
  const defined = cssClasses(src);
  const used = usedClasses(src);

  it('styles the course-card action buttons', () => {
    for (const cls of ['btn-solid-blue', 'btn-outline-blue', 'course-actions']) {
      assert.ok(defined.has(cls), `.${cls} must have a CSS rule — without it the button is invisible`);
    }
    assert.match(src, /\.course-actions\s*\{[^}]*display:\s*flex/, '.course-actions lays its buttons out');
  });

  it('styles the course-card body so the title/price/buttons do not collide', () => {
    for (const cls of ['course-body', 'course-title', 'course-title-row', 'course-meta',
      'price-tag', 'grade-pill', 'course-desc', 'banner-content', 'banner-tag',
      'instructor-avatar-graphic', 'badge-grade']) {
      assert.ok(defined.has(cls), `.${cls} must have a CSS rule`);
    }
  });

  it('keeps a skeleton visible inside course cover containers while loading', () => {
    assert.ok(defined.has('course-cover-skeleton'));
    assert.match(src, /\.course-banner\.is-loading \.course-cover-skeleton/);
    assert.match(src, /\.course-hero\.is-loading \.course-cover-skeleton/);
    assert.match(src, /prefers-reduced-motion:\s*reduce/);
  });

  it('fades the bottom of the home hero image into the page background', () => {
    assert.match(src, /\.hero-illustration img\s*\{[^}]*-webkit-mask-image:\s*linear-gradient\(to bottom,[^}]*transparent 100%\)/);
    assert.match(src, /\.hero-illustration img\s*\{[^}]*mask-image:\s*linear-gradient\(to bottom,[^}]*transparent 100%\)/);
  });

  it('shows an accessible platform loader until initial data is ready', () => {
    assert.ok(defined.has('platform-loader'));
    assert.ok(defined.has('platform-loader-hand'));
    assert.ok(defined.has('platform-loader-finger'));
    assert.ok(defined.has('platform-loader-palm'));
    assert.ok(defined.has('platform-loader-thumb'));
    assert.match(src, /From Uiverse\.io by Pradeepsaranbishnoi/);
    assert.match(src, /id="platformLoader"[^>]*role="status"[^>]*aria-live="polite"/);
    assert.match(src, /loader\.hidden = true/);
  });

  it('uses only the bounded, animated support chat FAB for signed-in students', () => {
    assert.ok(defined.has('student-support-widget'));
    assert.match(src, /body\.logged-in \.student-support-widget\s*\{\s*display:\s*block/);
    assert.match(src, /id="studentSupportPanel"[^>]*aria-label="محادثة الدعم الفني"/);
    assert.match(src, /id="studentSupportCompose"[^>]*onsubmit="sendStudentSupportMessage\(event\)"/);
    assert.doesNotMatch(src, /class="fab-support"/);
    assert.doesNotMatch(src, /function contactSupport\(/);
    assert.match(src, /animation:\s*studentSupportFabPulse/);
    assert.match(src, /button\.addEventListener\('pointerdown'/);
    assert.match(src, /window\.addEventListener\('pointermove'/);
    assert.match(src, /Math\.max\(0, Math\.min\(maxLeft, left\)\)/);
  });

  it('has a rule for every class used in the markup', () => {
    const missing = [...used].filter((c) => !defined.has(c) && !ALLOWED.has(c)).sort();
    assert.deepStrictEqual(missing, [], `classes without CSS: ${missing.join(', ')}`);
  });
});
