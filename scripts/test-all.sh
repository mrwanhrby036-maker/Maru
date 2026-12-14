#!/usr/bin/env bash
set -e

# Mandatory environment for the Firebase emulators in this sandbox:
#  - LANG/LC_ALL=C.UTF-8 : the Database Emulator JVM dies with
#    "InvalidPathException: Malformed input" on the Arabic project path
#    unless the locale is UTF-8.
#  - HOME=/tmp/fbhome     : avoids a firebase-tools configstore ENOTDIR error
#    caused by /home/user/.config being a root-owned regular file.
#  - PLAYWRIGHT_BROWSERS_PATH : point Playwright at the already-installed
#    Chromium download (it defaults to $HOME/.cache which we override above).
export LANG=C.UTF-8
export LC_ALL=C.UTF-8
export HOME=/tmp/fbhome
export PLAYWRIGHT_BROWSERS_PATH=/home/user/.cache/ms-playwright
mkdir -p "$HOME"

echo "Running Firebase Emulator + Playwright tests..."

# 0) Pure unit tests: no emulators, no network (fetch and the DOM are stubbed).
npx mocha tests/api-gumlet.test.js tests/api-cover.test.js tests/api-center-code-login.test.js tests/api-admin-endpoints.test.js tests/center-codes.test.js tests/admin-cover-ui.test.js tests/cover-url.test.js tests/lectures.test.js tests/enrollment.test.js tests/admin-charges.test.js tests/admin-lessons.test.js

# 1) Rules unit tests: emulators run WITH database.rules.json (from firebase.json)
npx firebase emulators:exec --project chatapp-11788 --only auth,database 'npx mocha tests/rules.test.js'

# 2) E2E tests: emulators run WITHOUT database rules (e2e.firebase.json).
#    Security rules are already covered by the rules unit tests above; the e2e
#    run exercises the real UI against a permissive local database.
npx firebase emulators:exec --project chatapp-11788 --only auth,database --config e2e.firebase.json 'npx playwright test --timeout 60000'

echo ""
echo "All tests passed ✓"
