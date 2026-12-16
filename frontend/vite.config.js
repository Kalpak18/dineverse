import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Three apps from one codebase, each with its own HTML entry (see src/entries/):
//   index.html → customer (www.dine-verse.com; built as customer.html, see below)
//   business.html → owner/staff/admin (business.dine-verse.com)
//   rider.html → riders (rider.dine-verse.com)
// vercel.json picks the HTML by host in production; locally the same happens
// on business.localhost:PORT and rider.localhost:PORT.
const APP_HTML = { business: '/business.html', rider: '/rider.html' };

function appHostRouting() {
  // dev serves the source index.html; preview serves the build (customer.html)
  const route = (customer) => (req, _res, next) => {
    const html = APP_HTML[(req.headers.host || '').split('.')[0]] || customer;
    const path = (req.url || '').split('?')[0];
    const isPage = req.method === 'GET' && (req.headers.accept || '').includes('text/html') && !/\.[a-z0-9]+$/i.test(path);
    if (html && isPage) req.url = html;
    next();
  };
  return {
    name: 'dineverse-app-hosts',
    configureServer(server) { server.middlewares.use(route(null)); },
    configurePreviewServer(server) { server.middlewares.use(route('/customer.html')); },
  };
}

// On Vercel a file named index.html is served for "/" on EVERY address, before
// vercel.json's per-address rewrites run — so business./ and rider./ showed the
// customer home. Shipping it as customer.html sends "/" through the rewrites.
function customerHtmlName() {
  return {
    name: 'dineverse-customer-html',
    apply: 'build',
    enforce: 'post',
    generateBundle(_opts, bundle) {
      const page = bundle['index.html'];
      if (!page) return;
      delete bundle['index.html'];
      page.fileName = 'customer.html';
      bundle['customer.html'] = page;
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const backendUrl = env.VITE_BACKEND_URL || 'http://localhost:5000';

  return {
    plugins: [
      appHostRouting(),
      customerHtmlName(),
      react(),
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.js',
        injectManifest: {
          injectionPoint: 'self.__WB_MANIFEST',
          // Only the tiny app manifests up front. Screens are cached the first
          // time they are used, so a customer's phone never downloads the
          // owner or rider screens (that was ~2 MB per install).
          globPatterns: ['*.webmanifest'],
        },
        manifest: false, // we already have public/site.webmanifest
      }),
    ],
    build: {
      // Source maps shipped alongside the bundle so Sentry can de-minify
      // production stack traces. They are not referenced by index.html so
      // browsers don't download them by default — only Sentry fetches them.
      sourcemap: true,
      // Raise chunk-size warning threshold; our lazy-split chunks are intentionally larger
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        input: {
          customer: 'index.html',
          business: 'business.html',
          rider: 'rider.html',
        },
        external: ['@capacitor-community/barcode-scanner'],
        output: {
          // Vendor libraries are versioned by npm, so they can be cached forever.
          // Splitting them into a separate chunk means a deploy that touches only
          // app code never invalidates the user's cached React/socket.io download.
          manualChunks(id) {
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/react-router') || id.includes('node_modules/@remix-run')) {
              return 'vendor-router';
            }
            if (id.includes('node_modules/socket.io-client') || id.includes('node_modules/engine.io-client')) {
              return 'vendor-socket';
            }
            if (id.includes('node_modules/recharts') || id.includes('node_modules/d3-')) {
              return 'vendor-charts';
            }
            if (id.includes('node_modules/jsqr')) {
              return 'vendor-jsqr';
            }
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: backendUrl,
          changeOrigin: true,
          configure: (proxy) => {
            proxy.on('error', () => {});
          },
        },
        '/socket.io': {
          target: backendUrl,
          ws: true,
          configure: (proxy) => {
            proxy.on('error', () => {});
          },
        },
      },
    },
  };
});
