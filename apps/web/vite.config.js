import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5231,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:4000',
      '/ws': {
        target: 'ws://127.0.0.1:4000',
        ws: true,
        configure(proxy) {
          proxy.on('error', (err, _req, res) => {
            if (err?.code === 'ECONNRESET') return;
            if (res && typeof res.end === 'function' && !res.writableEnded) {
              res.end();
            }
          });
        },
      },
    },
  },
});