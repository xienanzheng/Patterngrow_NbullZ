import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  base: command === 'serve' ? '/' : '/frontend/', // local routes stay reloadable; Vercel assets use /frontend/*
  plugins: [react()],
  // The backend sees the host of the page, not its own. Its way back from a broker's sign-in page then ends on this site.
  server: { proxy: { '/api': { target: 'http://localhost:4000', changeOrigin: false } } },
  build: {
    chunkSizeWarningLimit: 1600,
  },
}));
