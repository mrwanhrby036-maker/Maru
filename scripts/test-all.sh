#!/usr/bin/env bash
set -e

echo "Running Firebase Emulator + Playwright tests..."

# Run rules unit tests
npx firebase emulators:exec --only auth,database 'node tests/rules.test.js'

# Run E2E tests
npx playwright test