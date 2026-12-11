import {
  defineConfig,
} from "vitest/config";

// The configuration for running the unit tests. They run in Node, apart
// from the renderer's, which ask for happy-dom's emulation of the page in
// their own files (@vitest-environment), since they render into a
// document and click through it.
//
// Note that we limit the search for tests to tests/unit/ since the
// end-to-end tests in tests/e2e/ are run by Playwright.
//
export default defineConfig ({
  test: {
    include:     ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx"],
    exclude:     process.platform === "linux" ? [] : ["tests/unit/appimage/**"],
    environment: "node",

    // The idea is that we should be able to run any of the tests
    // individually and get the same result as when running the entire
    // test suite. In particular, a test should be able to assume that
    // none of the functions it calls have been replaced by a previous
    // test.
    //
    // Since Vitest keeps track of the changes made via vi.spyOn(),
    // vi.stubGlobal(), etc., we can have it undo these changes before
    // each test. This saves us from having to arrange for this in each
    // test that makes such a change (and potentially forgetting to do
    // so).
    //
    // Note that this only takes care of the state that Vitest knows
    // about. If a test modifies process.env directly, for example,
    // then it is up to the test to restore it.
    //
    // @@ If we ever start running tests from the same file concurrently,
    //    we will need to revisit this. The restoration of a function
    //    may interfere with another test that is still using its
    //    replacement.
    //
    restoreMocks:  true,
    unstubGlobals: true,
    unstubEnvs:    true,

    // One particularly unpleasant way for a test to pass is for it to
    // never get around to checking the result of whatever it is testing.
    // This can happen, for example, if we place the assertion in a
    // callback that, for some reason, never gets called.
    //
    // We can at least catch the more obvious instances of this by
    // requiring every test to execute an expect() assertion. Note
    // that this implies we should use Vitest's expect() even for
    // fairly straightforward assertions that we could otherwise make
    // with Node's assert().
    //
    expect: {requireAssertions: true},

    // By default Vitest permits the use of test.only() during local
    // development. The problem with this is that one can leave such
    // a call behind and carry on making changes under the impression
    // that all the tests are passing.
    //
    // If we do want to run a particular test during development, we
    // can specify its name on the command line.
    //
    allowOnly: false,
  },
});
