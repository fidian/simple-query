import { defineConfig } from 'vite';

export default defineConfig({
    build: {
        lib: {
            entry: 'src/index.ts',
            name: 'simpleQuery',
            fileName: (format) =>
                format === 'es' ? 'simple-query.js' : 'simple-query.cjs',
            formats: ['es', 'cjs'],
        },
        sourcemap: true,
        target: 'es2022',
    },
});
