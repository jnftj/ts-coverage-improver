import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const backend = 'http://127.0.0.1:' + (process.env.PORT ?? '4317');
const proxy = { '/api': backend };

export default defineConfig({
  server: { proxy },
  optimizeDeps: { include: ['@tscoverage/contract'] },
  build: { commonjsOptions: { include: [/node_modules/, /packages\/contract\/dist/] } },
  plugins: [tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
});
