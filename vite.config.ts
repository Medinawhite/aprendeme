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
            // Un chunk por unidad: tocar una no obliga a descargar las demás.
            { name: 'content-docker', test: /[\\/]content[\\/]units[\\/]docker[\\/].*\.json$/, priority: 1 },
            { name: 'content-kubernetes', test: /[\\/]content[\\/]units[\\/]kubernetes[\\/].*\.json$/, priority: 1 },
            { name: 'content', test: /[\\/]content[\\/].*\.json$/ },
            // CodeMirror solo lo usa el editor de los labs, que se carga bajo demanda.
            { name: 'codemirror', test: /[\\/]node_modules[\\/](@codemirror|@lezer|crelt|style-mod|w3c-keyname)[\\/]/, priority: 1 },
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
