// Test settings for the API.
// The end-to-end tests start a mock vendor and a fresh Postgres (PGlite) per
// test and load up to 1,500 surveys, which takes a few seconds on a slow
// machine (CI runners, a laptop with a hard drive). Vitest's default limit
// is 5 s per test, so give them room. A truly stuck test still fails.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 60_000,
    hookTimeout: 120_000, // beforeAll that loads data
  },
});
