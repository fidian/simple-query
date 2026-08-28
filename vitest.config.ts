import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        // Only this package's own suite. Anything vendored under x/ is
        // reference material, not part of the build.
        include: ['test/**/*.test.ts'],
        coverage: {
            include: ['src/**/*.ts'],
            // types.ts declares interfaces only; there is no runtime code in
            // it to cover.
            exclude: ['src/types.ts'],
            reporter: ['text', 'html'],
        },
    },
});
