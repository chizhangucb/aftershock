import { defineConfig } from 'vitest/config';

// The database and API suites. They need a real Postgres (TEST_DATABASE_URL) and run one file at a time.
export default defineConfig({
  test: {
    include: ['tests/db/**/*.test.ts', 'tests/api/**/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 300_000,
  },
});
