import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Versión de la demo para publicar como página de Claude, con la IA y el dictado de quien la abre. */
export default defineConfig({
  root: __dirname,
  base: './',
  publicDir: false,
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist',
    minify: false,
    modulePreload: false,
    rollupOptions: { output: { entryFileNames: 'demo.js', assetFileNames: 'demo[extname]' } },
  },
});
