import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        coverage: {
            include: ['src/**/*.ts'],
            // types.ts declares interfaces only; there is no runtime code in
            // it to cover.
            exclude: ['src/types.ts'],
            reporter: ['text', 'html'],
        },
    },
});
