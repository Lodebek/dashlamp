import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The tests must never read the real Amberlight status folders on the PC they run on.
    // Tests of that feature name their own temporary folders.
    env: { DASHLAMP_AMBERLIGHT_DIRS: '' },
  },
});
