import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Each test file boots its own in-memory PostgreSQL (PGlite, about one second).
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Files run in parallel workers; tests inside a file share one database and run in order.
    pool: 'forks',
  },
});
