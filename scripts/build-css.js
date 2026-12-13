#!/usr/bin/env node
// Build Tailwind utilities and keep them embedded in index.html for single-file deployment.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const htmlPath = path.join(root, 'index.html');
const tempCssPath = path.join(os.tmpdir(), `maru-tailwind-${process.pid}.css`);
const startMarker = '/* tailwind-build:start */';
const endMarker = '/* tailwind-build:end */';

try {
  execFileSync(path.join(root, 'node_modules', '.bin', 'tailwindcss'), [
    '-c', path.join(root, 'tailwind.config.js'),
    '-i', path.join(root, 'tailwind.input.css'),
    '-o', tempCssPath,
    '--minify',
  ], { cwd: root, stdio: 'inherit' });

  const html = fs.readFileSync(htmlPath, 'utf8');
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) throw new Error('Could not find embedded Tailwind CSS markers in index.html');

  const css = fs.readFileSync(tempCssPath, 'utf8').trim();
  const updated = html.slice(0, start + startMarker.length)
    + '\n' + css + '\n'
    + html.slice(end);
  fs.writeFileSync(htmlPath, updated);
  console.log('Embedded the generated Tailwind CSS in index.html.');
} finally {
  fs.rmSync(tempCssPath, { force: true });
}
