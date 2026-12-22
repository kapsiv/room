import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import listenBrainzLive from './api/listenbrainz-live.js';

export default defineConfig({
  plugins: [{
    name: 'listenbrainz-live',
    configureServer(server) {
      server.middlewares.use('/api/listenbrainz-live', (request, response, next) => {
        const apiResponse = {
          setHeader: (name, value) => response.setHeader(name, value),
          status(code) {
            response.statusCode = code;
            return this;
          },
          json(data) {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify(data));
          },
        };
        listenBrainzLive(request, apiResponse).catch(next);
      });
    },
  }],
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        notFound: resolve(__dirname, '404.html'),
        blog: resolve(__dirname, 'blog.html'),
        hide: resolve(__dirname, 'hide.html'),
      },
    },
  },
});
