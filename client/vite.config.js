import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

// Two pages from one build: the factory app (index.html) and the owner's marketing
// dashboard (marketing.html, served at /marketing by server/src/index.js).
//
// Dev only: /marketing and /marketing/<page> are rewritten to marketing.html, so a
// reload on /marketing/leads still opens the dashboard. Files (anything with an
// extension) and /marketing/src are left alone.
function marketingPage() {
  return {
    name: 'phe-marketing-page',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const [path, query] = String(req.url || '').split('?');
        const isPage = (path === '/marketing' || path.startsWith('/marketing/'))
          && !path.startsWith('/marketing/src')
          && !/\.[a-z0-9]+$/i.test(path);
        if (isPage) req.url = '/marketing.html' + (query ? `?${query}` : '');
        next();
      });
    },
  };
}

// DEV ONLY: answer /api calls from a JSON file instead of the real server, for
// building and checking pages without touching the database.
//   MKT_FIXTURES=/path/to/fixtures.json npx vite
// The file maps "<METHOD> <path without query>" to a JSON body, e.g.
//   { "GET /api/auth/me": { "id": 1, "name": "Vama", "role": "owner" },
//     "GET /api/marketing/overview": { ... } }
// A GET with no entry goes on to the normal /api proxy. Every other method (POST,
// PATCH, PUT, DELETE) never reaches a server, so nothing can be written by mistake
// while fixtures are on: it gets the file's "<METHOD> <path>" entry when there is
// one (e.g. "POST /api/marketing/requests/preview"), otherwise { ok: true }. The
// file is read again on every request, so edits show on the next reload.
// Registered in configureServer only, so it never exists in a build.
function devFixtures() {
  const file = process.env.MKT_FIXTURES;
  return {
    name: 'phe-dev-fixtures',
    configureServer(server) {
      if (!file) return;
      server.config.logger.info(`[fixtures] answering /api from ${file}`);
      server.middlewares.use((req, res, next) => {
        const [path] = String(req.url || '').split('?');
        if (path !== '/api' && !path.startsWith('/api/')) return next();
        const send = (status, body) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(body));
        };
        let fixtures;
        try {
          fixtures = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (e) {
          if (req.method !== 'GET' && req.method !== 'HEAD') req.resume();
          return send(500, { error: `Fixtures file could not be read: ${e.message}` });
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          req.resume();   // drain the request body; it is never passed on
          const own = `${req.method} ${path}`;
          if (Object.prototype.hasOwnProperty.call(fixtures, own)) return send(200, fixtures[own]);
          return send(200, { ok: true });
        }
        const key = `GET ${path}`;
        if (Object.prototype.hasOwnProperty.call(fixtures, key)) return send(200, fixtures[key]);
        server.config.logger.info(`[fixtures] no entry for ${key}, passing it to the proxy`);
        return next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), marketingPage(), devFixtures()],
  build: {
    rollupOptions: {
      input: {
        main: `${here}index.html`,
        marketing: `${here}marketing.html`,
      },
    },
  },
  server: {
    allowedHosts: 'all',
    proxy: {
      '/api': { target: 'http://localhost:3001', changeOrigin: true },
      '/uploads': { target: 'http://localhost:3001', changeOrigin: true }
    }
  }
});
