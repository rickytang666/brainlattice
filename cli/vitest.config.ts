import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // points HOME at a temp folder, so tests never touch the real ~/.brainlattice
    setupFiles: ['test/setup.ts'],
  },
});
