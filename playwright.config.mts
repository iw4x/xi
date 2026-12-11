import {
  defineConfig,
} from "@playwright/test";

// The end-to-end tests, which start the packaged test build (see the e2e
// script). Each test starts its own Xi with a home of its own, and they
// run one at a time, since Xi holds a single-instance lock.
//
export default defineConfig ({
  testDir:       "tests/e2e",
  testMatch:     "*.test.ts",
  workers:       "100%",
  fullyParallel: true,
  timeout:       60_000,
  reporter:      "list",
  outputDir:     "test-results",
});
