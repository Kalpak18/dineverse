import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { HelmetProvider } from 'react-helmet-async';
import { AuthProvider } from './context/AuthContext';
import { CartProvider } from './context/CartContext';
import { AdminAuthProvider } from './context/AdminAuthContext';
import { RiderAuthProvider } from './context/RiderAuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { Analytics } from '@vercel/analytics/react';
import { SpeedInsights } from '@vercel/speed-insights/react';
import ErrorBoundary from './components/ErrorBoundary';
import { initSentry } from './utils/sentry';
import './index.css';
import { LanguageProvider } from './i18n';
import { ConfirmHost } from './utils/confirm';

// Initialise Sentry BEFORE React mounts so any render-time error is captured.
initSentry();

// Logo wordmark font, non-render-blocking (preloaded in index.html)
const fontLink = document.createElement('link');
fontLink.rel = 'stylesheet';
fontLink.href = 'https://fonts.googleapis.com/css2?family=Poppins:wght@900&display=swap';
document.head.appendChild(fontLink);

// Global safety net: surface unhandled promise rejections / errors so the
// app never silently breaks. ErrorBoundary catches React render errors;
// these handlers catch everything else (axios calls, async event handlers).
window.addEventListener('unhandledrejection', (e) => {
  // Don't spam toasts for cancelled requests or auth-redirects (handled by axios interceptor)
  const msg = e.reason?.response?.data?.message || e.reason?.message || '';
  if (e.reason?.response?.status === 401) return;          // axios interceptor handles
  if (msg.toLowerCase().includes('cancel')) return;         // user-initiated cancel
  // eslint-disable-next-line no-console
  console.error('[unhandledrejection]', e.reason);
  // Sentry auto-captures unhandledrejection via its browser integration, no manual call needed.
});
window.addEventListener('error', (e) => {
  // eslint-disable-next-line no-console
  console.error('[uncaught error]', e.error || e.message);
});

// Register service worker. sw.js calls skipWaiting() + clientsClaim() so a new
// version takes over as soon as it is installed. We never reload while someone
// is using the screen (that wiped half-filled forms right after a QR scan):
// the update is applied on the next screen change instead — see
// ApplyUpdateOnNavigate in App.jsx.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    try {
      await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        // First install on this device: the page is already the latest version
        if (!hadController) return;
        window.__dvUpdateReady = true;
      });
    } catch { /* SW not supported or blocked */ }
  });
}

/** Start one of the DineVerse apps (see src/entries/). */
export default function boot(App) {
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ThemeProvider>
    <HelmetProvider>
    <ErrorBoundary>
      {/* startTransition: keep the current screen up while the next one loads (no blank flash) */}
      <BrowserRouter future={{ v7_startTransition: true }}>
        <AdminAuthProvider>
          <RiderAuthProvider>
          <AuthProvider>
            <CartProvider>
              <LanguageProvider>
              <App />
              <ConfirmHost />
              {/* Vercel-only scripts — off on Cloudflare Pages (they'd 404 there). */}
              {import.meta.env.VITE_VERCEL_ANALYTICS !== 'false' && <><Analytics /><SpeedInsights /></>}
              <Toaster
                position="top-center"
                gutter={8}
                containerStyle={{ top: 64 }} // below the 56px top bar, so it never covers its buttons (Open/Closed)
                toastOptions={{
                  duration: 4000,
                  style: {
                    borderRadius: '10px',
                    fontSize: '13.5px',
                    fontWeight: '500',
                    maxWidth: '360px',
                    padding: '11px 14px',
                    boxShadow: '0 2px 12px rgba(0,0,0,0.08)',
                    lineHeight: '1.45',
                  },
                  success: {
                    style: {
                      background: '#f0fdf4',
                      color: '#166534',
                      border: '1px solid #bbf7d0',
                    },
                    iconTheme: { primary: '#16a34a', secondary: '#dcfce7' },
                  },
                  error: {
                    duration: 5000,
                    style: {
                      background: '#fff7ed',
                      color: '#9a3412',
                      border: '1px solid #fed7aa',
                    },
                    iconTheme: { primary: '#ea580c', secondary: '#fff7ed' },
                  },
                }}
              />
              </LanguageProvider>
            </CartProvider>
          </AuthProvider>
          </RiderAuthProvider>
        </AdminAuthProvider>
      </BrowserRouter>
    </ErrorBoundary>
    </HelmetProvider>
    </ThemeProvider>
  </React.StrictMode>
);
}
