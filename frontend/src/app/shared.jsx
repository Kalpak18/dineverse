// Pieces every DineVerse app (customer, business, rider) shares.
import { lazy as reactLazy, Suspense, useEffect, useRef } from 'react';
import { Route, Link, useLocation, useNavigate } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import LoadingSpinner from '../components/LoadingSpinner';
import NetworkBanner from '../components/NetworkBanner';
import { appUrl, appForHost } from '../utils/appOrigins';

// A screen left open across a deploy can ask for a page file that no longer
// exists. Load the fresh version once instead of showing a broken screen.
export function lazy(load) {
  return reactLazy(() => load().catch((err) => {
    const last = Number(sessionStorage.getItem('dv_chunk_reload') || 0);
    if (Date.now() - last > 30000) {
      sessionStorage.setItem('dv_chunk_reload', String(Date.now()));
      window.location.reload();
      return new Promise(() => {}); // keep the loader up until the reload
    }
    throw err;
  }));
}

// Fetch the next likely screens in idle time so taps never wait on a download
export function PrefetchPages({ loaders }) {
  useEffect(() => {
    if (navigator.connection?.saveData) return undefined;
    const run = () => loaders.forEach((load) => load().catch(() => {}));
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(run, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const t = setTimeout(run, 2000);
    return () => clearTimeout(t);
  }, [loaders]);
  return null;
}

// A new version was installed while this screen was open: switch to it on the
// next screen change (a normal-looking page load), never mid-tap or mid-form.
function ApplyUpdateOnNavigate() {
  const location = useLocation();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    // Screens opened with in-memory data (e.g. the "Order placed" popup) wait for the next change
    if (window.__dvUpdateReady && !location.state) {
      window.__dvUpdateReady = false;
      window.location.reload();
    }
  }, [location.pathname]);
  return null;
}

// Desktop (Electron) shell: menu items and deep links navigate inside the app
export function ElectronBridge() {
  const navigate = useNavigate();
  useEffect(() => {
    if (window.electronAPI?.registerNavigate) {
      window.electronAPI.registerNavigate((route) => navigate(route));
    }
  }, [navigate]);
  return null;
}

export function NotFound({ home = '/' }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-screen gap-3 px-6 text-center">
      <p className="text-gray-500 text-lg">Page not found</p>
      <Link to={home} className="text-brand-600 font-semibold text-sm">Go to home</Link>
    </div>
  );
}

/** Frame every app renders inside: update handling, offline bar, page loader. */
// Every page tells Google its own address (pages with their own <Helmet>, like
// a café page, override this). Without it the HTML's homepage canonical would
// claim every page is the homepage. Legal pages exist on all three addresses:
// the www copy is the one to index.
const SHARED_PAGES = new Set(['/terms', '/privacy', '/refund', '/contact']);
function RouteCanonical() {
  const { pathname } = useLocation();
  const path = pathname.replace(/\/+$/, '') || '/';
  const href = appUrl(SHARED_PAGES.has(path) ? 'customer' : appForHost(), path);
  return (
    <Helmet>
      <link rel="canonical" href={href} />
      <meta property="og:url" content={href} />
    </Helmet>
  );
}

// Tapping a phone alert while the app is already open: the service worker
// asks the open screen to move (instant) instead of reloading the whole app
function OpenFromAlert() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined;
    const onMessage = (e) => {
      if (e.data?.type !== 'dv-open' || typeof e.data.url !== 'string') return;
      e.ports?.[0]?.postMessage('ok');
      const target = new URL(e.data.url, window.location.origin);
      if (target.origin !== window.location.origin) return;
      navigate(target.pathname + target.search + target.hash);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate]);
  return null;
}

export function AppShell({ before = null, children }) {
  return (
    <>
      <RouteCanonical />
      <OpenFromAlert />
      {before}
      <ApplyUpdateOnNavigate />
      {/* Offline / weak-connection bar for every screen */}
      <NetworkBanner />
      {/* Outer boundary for first load only — each layout has its own boundary
          so the sidebar / nav never disappears */}
      <Suspense fallback={<LoadingSpinner />}>{children}</Suspense>
    </>
  );
}

const TermsPage   = lazy(() => import('../pages/TermsPage'));
const PrivacyPage = lazy(() => import('../pages/PrivacyPage'));
const RefundPage  = lazy(() => import('../pages/RefundPage'));
const ContactPage = lazy(() => import('../pages/ContactPage'));

/** Legal and contact pages, available in every app (sign-up forms link to them). */
export const legalRoutes = [
  <Route key="terms"   path="/terms"   element={<TermsPage />} />,
  <Route key="privacy" path="/privacy" element={<PrivacyPage />} />,
  <Route key="refund"  path="/refund"  element={<RefundPage />} />,
  <Route key="contact" path="/contact" element={<ContactPage />} />,
];

/**
 * A page that belongs to another app (old bookmark, typed address): send the
 * browser there with the same path. The hosting config does this too; this
 * covers client-side navigation and preview deployments.
 */
export function GoToApp({ app }) {
  const { pathname, search, hash } = useLocation();
  useEffect(() => {
    window.location.replace(appUrl(app, `${pathname}${search}${hash}`));
  }, [app, pathname, search, hash]);
  return <LoadingSpinner />;
}

/** Route elements that forward whole path families to another app. */
export function forwardRoutes(map) {
  return Object.entries(map).flatMap(([prefix, app]) => [
    <Route key={prefix} path={prefix} element={<GoToApp app={app} />} />,
    <Route key={`${prefix}/*`} path={`${prefix}/*`} element={<GoToApp app={app} />} />,
  ]);
}
