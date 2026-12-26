import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // The DOM, canvas and worker wiring are exercised by the Playwright tests in
      // e2e/; the solver, recogniser, netlist and session they call are covered here.
      exclude: [
        'src/main.ts',
        'src/app/App.ts',
        'src/app/pad.ts',
        'src/render/**',
        'src/vision/worker.ts',
        'src/vision/run.ts',
      ],
      // The recogniser has many fallbacks for unusual drawings that the test photos
      // reach only some of the time; the thresholds sit just under what the suite reaches.
      thresholds: { lines: 95, functions: 94, branches: 85, statements: 93 },
    },
  },
});
