import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '../..', '');
  const target = env.API_URL || `http://127.0.0.1:${env.API_PORT || 3000}`;
  return {
    envDir: '../..',
    server: {
      host: '127.0.0.1',
      port: 3001,
      proxy: {
        '/api': {
          target,
          // As in `serve.ts`: the API gets the real peer, never what the client claims.
          configure: (proxy) => {
            proxy.on('proxyReq', (outgoing, incoming) => {
              outgoing.removeHeader('x-forwarded-for');
              const peer = incoming.socket.remoteAddress;
              if (peer) outgoing.setHeader('x-forwarded-for', peer);
            });
          },
        },
      },
    },
    resolve: { tsconfigPaths: true },
    plugins: [tailwindcss(), tanstackStart(), react()],
  };
});
