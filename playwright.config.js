const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  testIgnore: ['**/rules.test.js', '**/helpers/**'],
  fullyParallel: false,
  workers: 1,
  headless: true,
  baseURL: 'http://localhost:8080',
  webServer: {
    command: 'python3 -m http.server 8080',
    reuseExistingServer: true,
    port: 8080,
  },
  reporter: [['list']],
  trace: 'on-first-retry',
  screenshot: 'only-on-failure',
});