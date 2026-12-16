import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Owner stats site. Needs VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY at build time (public values).
export default defineConfig({
  root: __dirname,
  base: './',
  plugins: [react()],
  build: { outDir: '../dist/dashboard', emptyOutDir: true },
});
