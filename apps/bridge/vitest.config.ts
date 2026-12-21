import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The compile stage (#67) emits the specs under build/; vitest must not run the compiled copies too.
    exclude: [...configDefaults.exclude, '**/build/**'],
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
});
