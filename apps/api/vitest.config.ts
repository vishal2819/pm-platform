import { defineConfig } from 'vitest/config';

// Integration tests read the same .env the CLI uses. Vitest does not load it automatically.
try {
  process.loadEnvFile('../../.env');
} catch {
  // No .env: CI supplies environment variables directly.
}

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'],
    // One database, one schema: parallel files would truncate each other's fixtures.
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/server.ts', 'src/**/*.test.ts', 'src/db/migrations/**'],
    },
  },
});
