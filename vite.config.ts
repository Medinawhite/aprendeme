import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // Rutas relativas: el build funciona en cualquier hosting estático (GitHub Pages, Netlify…).
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@core': r('./src/core'),
      '@units': r('./src/units'),
      '@app': r('./src/app'),
    },
  },
  build: {
    rolldownOptions: {
      output: {
        // El contenido y las librerías cambian a ritmos distintos que el código: chunks separados se cachean mejor.
        codeSplitting: {
          groups: [
            { name: 'content', test: /[\\/]content[\\/].*\.json$/ },
            { name: 'vendor', test: /[\\/]node_modules[\\/]/ },
          ],
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
