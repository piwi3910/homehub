import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Where the hub runs. */
const hub = process.env.HOMEHUB_URL ?? 'http://127.0.0.1:4280';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { '/ws': { target: hub, ws: true }, '/api': hub },
  },
});
