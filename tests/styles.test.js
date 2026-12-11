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

  it('has a rule for every class used in the markup', () => {
    const missing = [...used].filter((c) => !defined.has(c) && !ALLOWED.has(c)).sort();
    assert.deepStrictEqual(missing, [], `classes without CSS: ${missing.join(', ')}`);
  });
});
