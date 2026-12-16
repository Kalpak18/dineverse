import { lazy as reactLazy, Suspense, useEffect, useRef } from 'react';

// A screen left open across a deploy can ask for a page file that no longer
// exists. Load the fresh version once instead of showing a broken screen.
function lazy(load) {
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
import { Routes, Route, Navigate, useNavigate, useParams, useLocation, Link } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { useAdminAuth } from './context/AdminAuthContext';

// Always-eager: tiny wrappers and auth guards that gate everything else
import OwnerLayout from './components/OwnerLayout';
import AdminLayout from './components/AdminLayout';
import CafeLayout from './components/CafeLayout';
import LoadingSpinner from './components/LoadingSpinner';
import InstallBanner from './components/InstallBanner';
import PrintPreview from './components/PrintPreview';
import NetworkBanner from './components/NetworkBanner';

// ─── Lazy page bundles ────────────────────────────────────────────────────────
// Each group becomes its own JS chunk. The browser downloads only the chunk
// needed for the current route, then caches it permanently (content-hashed).

// Public / landing
const LandingPage  = lazy(() => import('./pages/LandingPage'));
const ExplorePage  = lazy(() => import('./pages/customer/ExplorePage'));
const AccountPage  = lazy(() => import('./pages/customer/AccountPage'));
const MapPage      = lazy(() => import('./pages/customer/MapPage'));
const TermsPage    = lazy(() => import('./pages/TermsPage'));
const PrivacyPage  = lazy(() => import('./pages/PrivacyPage'));
const RefundPage   = lazy(() => import('./pages/RefundPage'));
const ContactPage  = lazy(() => import('./pages/ContactPage'));

// Customer — after a QR scan the next screens (menu → cart → tracking) are
// fetched in idle time, so on weak mobile data "View Menu" doesn't wait.
const customerLoaders = [
  () => import('./pages/customer/MenuPage'),
  () => import('./pages/customer/CartPage'),
  () => import('./pages/customer/OrderConfirmation'),
];
const CafeEntry         = lazy(() => import('./pages/customer/CafeEntry'));
const MenuPage          = lazy(customerLoaders[0]);
const CartPage          = lazy(customerLoaders[1]);
const OrderConfirmation = lazy(customerLoaders[2]);
const MyOrdersPage      = lazy(() => import('./pages/customer/MyOrdersPage'));
const ScanPage          = lazy(() => import('./pages/customer/ScanPage'));
const DriverTracking    = lazy(() => import('./pages/driver/DriverTracking'));

// Owner auth (tiny — keep separate so login page loads fast)
const LoginPage           = lazy(() => import('./pages/owner/LoginPage'));
const RegisterPage        = lazy(() => import('./pages/owner/RegisterPage'));
const ForgotPasswordPage  = lazy(() => import('./pages/owner/ForgotPasswordPage'));

// Owner pages are code-split, but once someone is signed in we fetch them all
// quietly in the background so tapping a sidebar tab never waits on a download.
const ownerLoaders = [];
function ownerPage(load) {
  ownerLoaders.push(load);
  return lazy(load);
}

function PrefetchPages({ loaders }) {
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

// Owner dashboard — grouped because they're all behind ProtectedRoute anyway
const DashboardPage       = ownerPage(() => import('./pages/owner/DashboardPage'));
const MenuManagementPage  = ownerPage(() => import('./pages/owner/MenuManagementPage'));
const MenuDesignPage      = ownerPage(() => import('./pages/owner/MenuDesignPage'));
const OrdersPage          = ownerPage(() => import('./pages/owner/OrdersPage'));
const AnalyticsPage       = ownerPage(() => import('./pages/owner/AnalyticsPage'));
const BillingPage         = ownerPage(() => import('./pages/owner/BillingPage'));
const HelpCenterPage      = ownerPage(() => import('./pages/owner/HelpCenterPage'));
const TablesPage          = ownerPage(() => import('./pages/owner/TablesPage'));
const KitchenPage         = ownerPage(() => import('./pages/owner/KitchenPage'));
const OffersPage          = ownerPage(() => import('./pages/owner/OffersPage'));
const ReservationsPage    = ownerPage(() => import('./pages/owner/ReservationsPage'));
const RatingsPage         = ownerPage(() => import('./pages/owner/RatingsPage'));
const StaffPage           = ownerPage(() => import('./pages/owner/StaffPage'));
const InventoryPage       = ownerPage(() => import('./pages/owner/InventoryPage'));
const CustomersPage       = ownerPage(() => import('./pages/owner/CustomersPage'));
const WaitlistPage        = ownerPage(() => import('./pages/owner/WaitlistPage'));
const SchedulePage        = ownerPage(() => import('./pages/owner/SchedulePage'));
const MessagesPage        = ownerPage(() => import('./pages/owner/MessagesPage'));
const ShiftPage           = ownerPage(() => import('./pages/owner/ShiftPage'));
const LoyaltyPage         = ownerPage(() => import('./pages/owner/LoyaltyPage'));
const ModifiersPage       = ownerPage(() => import('./pages/owner/ModifiersPage'));
const WaiterPage          = ownerPage(() => import('./pages/owner/WaiterPage'));
const ProfilePage         = ownerPage(() => import('./pages/owner/ProfilePage'));
const AccessoriesPage     = ownerPage(() => import('./pages/owner/AccessoriesPage'));

// Rider PWA
const RiderLoginPage      = lazy(() => import('./pages/rider/RiderLoginPage'));
const RiderRegisterPage   = lazy(() => import('./pages/rider/RiderRegisterPage'));
const RiderJobsPage       = lazy(() => import('./pages/rider/RiderJobsPage'));
const RiderProfilePage    = lazy(() => import('./pages/rider/RiderProfilePage'));
const RiderEarningsPage   = lazy(() => import('./pages/rider/RiderEarningsPage'));

// Admin
const AdminLoginPage          = lazy(() => import('./pages/admin/AdminLoginPage'));
const AdminSetupPage          = lazy(() => import('./pages/admin/AdminSetupPage'));
const AdminForgotPasswordPage = lazy(() => import('./pages/admin/AdminForgotPasswordPage'));
const AdminDashboardPage      = lazy(() => import('./pages/admin/AdminDashboardPage'));
const AdminCafesPage          = lazy(() => import('./pages/admin/AdminCafesPage'));
const AdminRevenuePage        = lazy(() => import('./pages/admin/AdminRevenuePage'));
const AdminTicketsPage        = lazy(() => import('./pages/admin/AdminTicketsPage'));
const AdminAnalyticsPage      = lazy(() => import('./pages/admin/AdminAnalyticsPage'));
const AdminSettingsPage       = lazy(() => import('./pages/admin/AdminSettingsPage'));
const AdminOffersPage         = lazy(() => import('./pages/admin/AdminOffersPage'));
const AdminAccessoriesPage    = lazy(() => import('./pages/admin/AdminAccessoriesPage'));

// ─── Role config ──────────────────────────────────────────────────────────────
const STAFF_DEFAULT = {
  cashier: '/owner/orders',
  kitchen: '/owner/kitchen',
  manager: '/owner/dashboard',
  waiter:  '/owner/waiter',
};
// Must match OwnerLayout's nav roles and the backend's requireRole guards
const STAFF_ALLOWED = {
  kitchen: ['/owner/kitchen', '/owner/help', '/owner/profile'],
  waiter:  ['/owner/waiter',  '/owner/help', '/owner/profile'],
  cashier: ['/owner/orders', '/owner/messages', '/owner/kitchen', '/owner/reservations',
            '/owner/waitlist', '/owner/shift', '/owner/help', '/owner/profile'],
  manager: null, // everything except STAFF_BLOCKED
};
const STAFF_BLOCKED = {
  manager: ['/owner/staff', '/owner/billing'],
};

// ─── Guards ───────────────────────────────────────────────────────────────────
function StaffGuard({ children }) {
  const { role, staffRole } = useAuth();
  const location = useLocation();
  if (role !== 'STAFF') return children;
  const blocked = STAFF_BLOCKED[staffRole] || [];
  if (blocked.some((p) => location.pathname.startsWith(p))) {
    return <Navigate to={STAFF_DEFAULT[staffRole] || '/owner/orders'} replace />;
  }
  const allowed = STAFF_ALLOWED[staffRole];
  if (!allowed) return children;
  const ok = allowed.some((p) => location.pathname.startsWith(p));
  if (!ok) return <Navigate to={STAFF_DEFAULT[staffRole] || '/owner/orders'} replace />;
  return children;
}

function CitySlugRedirect() {
  const { slug } = useParams();
  return <Navigate to={`/cafe/${slug}`} replace />;
}

function ProtectedRoute({ children }) {
  const { cafe, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  if (!cafe && localStorage.getItem('dineverse_token')) return <LoadingSpinner />;
  if (!cafe) return <Navigate to="/owner/login" replace />;
  if (cafe.setup_completed === false) return <Navigate to="/owner/register" replace />;
  return children;
}

function AdminRoute({ children }) {
  const { admin, loading } = useAdminAuth();
  if (loading) return <LoadingSpinner />;
  if (!admin) return <Navigate to="/admin/login" replace />;
  return children;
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

function ElectronBridge() {
  const navigate = useNavigate();
  useEffect(() => {
    if (window.electronAPI?.registerNavigate) {
      window.electronAPI.registerNavigate((route) => navigate(route));
    }
  }, [navigate]);
  return null;
}

function StaffAwareIndex() {
  const { role, staffRole } = useAuth();
  if (role === 'STAFF') return <Navigate to={STAFF_DEFAULT[staffRole] || '/owner/orders'} replace />;
  return <Navigate to="dashboard" replace />;
}

function OwnerAuthPage({ mode }) {
  const { cafe, loading } = useAuth();
  if (loading) return <LoadingSpinner />;
  if (cafe?.setup_completed === false) {
    return mode === 'register' ? <RegisterPage /> : <Navigate to="/owner/register" replace />;
  }
  if (cafe) return <Navigate to="/owner/dashboard" replace />;
  return mode === 'register' ? <RegisterPage /> : <LoginPage />;
}

// ─── App ──────────────────────────────────────────────────────────────────────
export default function App() {
  return (
    <>
      <InstallBanner />
      {/* Always mounted (not a catch-all route) so Electron deep links work on
          every page and the real 404 route below can match */}
      <ElectronBridge />
      <ApplyUpdateOnNavigate />
      {/* Offline / weak-connection bar for every screen */}
      <NetworkBanner />
      {/* Bills / KOTs open here first: Print · WhatsApp · Share · Close */}
      <PrintPreview />
      {/* Outer boundary for first load only — each layout (owner, admin, café)
          has its own boundary so the sidebar / nav never disappears */}
      <Suspense fallback={<LoadingSpinner />}>
        <Routes>
          {/* Landing + public */}
          <Route path="/"        element={<LandingPage />} />
          <Route path="/explore" element={<ExplorePage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/map"     element={<MapPage />} />
          <Route path="/scan"    element={<ScanPage />} />
          <Route path="/terms"   element={<TermsPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/refund"  element={<RefundPage />} />
          <Route path="/contact" element={<ContactPage />} />

          {/* Customer */}
          <Route path="/cafe/:slug" element={<><PrefetchPages loaders={customerLoaders} /><CafeLayout /></>}>
            <Route index            element={<CafeEntry />} />
            <Route path="menu"         element={<MenuPage />} />
            <Route path="cart"         element={<CartPage />} />
            <Route path="confirmation" element={<OrderConfirmation />} />
            <Route path="my-orders"    element={<MyOrdersPage />} />
          </Route>

          <Route path="/driver/:orderId/:token" element={<DriverTracking />} />

          {/* Rider PWA — logged-in rider experience (separate from magic-link DriverTracking) */}
          <Route path="/rider"                    element={<Navigate to="/rider/jobs" replace />} />
          <Route path="/rider/login"              element={<RiderLoginPage />} />
          <Route path="/rider/register"           element={<RiderRegisterPage />} />
          <Route path="/rider/jobs"               element={<RiderJobsPage />} />
          <Route path="/rider/profile"            element={<RiderProfilePage />} />
          <Route path="/rider/earnings"           element={<RiderEarningsPage />} />

          <Route path="/restaurants/:city/:slug" element={<CitySlugRedirect />} />

          {/* Owner auth */}
          <Route path="/owner/login"           element={<OwnerAuthPage mode="login" />} />
          <Route path="/owner/register"        element={<OwnerAuthPage mode="register" />} />
          <Route path="/owner/forgot-password" element={<ForgotPasswordPage />} />

          {/* Owner dashboard */}
          <Route
            path="/owner"
            element={
              <ProtectedRoute>
                <StaffGuard>
                  <PrefetchPages loaders={ownerLoaders} />
                  <OwnerLayout />
                </StaffGuard>
              </ProtectedRoute>
            }
          >
            <Route index element={<StaffAwareIndex />} />
            <Route path="dashboard"   element={<DashboardPage />} />
            <Route path="menu"        element={<MenuManagementPage />} />
            <Route path="menu-design" element={<MenuDesignPage />} />
            <Route path="orders"      element={<OrdersPage />} />
            <Route path="analytics"   element={<AnalyticsPage />} />
            <Route path="billing"     element={<BillingPage />} />
            <Route path="help"        element={<HelpCenterPage />} />
            <Route path="tables"      element={<TablesPage />} />
            <Route path="kitchen"     element={<KitchenPage />} />
            <Route path="offers"      element={<OffersPage />} />
            <Route path="reservations" element={<ReservationsPage />} />
            <Route path="ratings"     element={<RatingsPage />} />
            <Route path="staff"       element={<StaffPage />} />
            <Route path="inventory"   element={<InventoryPage />} />
            <Route path="customers"   element={<CustomersPage />} />
            <Route path="waitlist"    element={<WaitlistPage />} />
            <Route path="schedule"    element={<SchedulePage />} />
            <Route path="messages"    element={<MessagesPage />} />
            <Route path="shift"       element={<ShiftPage />} />
            <Route path="loyalty"     element={<LoyaltyPage />} />
            <Route path="modifiers"   element={<ModifiersPage />} />
            <Route path="waiter"      element={<WaiterPage />} />
            <Route path="profile"     element={<ProfilePage />} />
            <Route path="accessories" element={<AccessoriesPage />} />
          </Route>

          {/* Admin */}
          <Route path="/admin/login"           element={<AdminLoginPage />} />
          <Route path="/admin/setup"           element={<AdminSetupPage />} />
          <Route path="/admin/forgot-password" element={<AdminForgotPasswordPage />} />
          <Route
            path="/admin"
            element={
              <AdminRoute>
                <AdminLayout />
              </AdminRoute>
            }
          >
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route path="dashboard" element={<AdminDashboardPage />} />
            <Route path="cafes"     element={<AdminCafesPage />} />
            <Route path="revenue"   element={<AdminRevenuePage />} />
            <Route path="tickets"   element={<AdminTicketsPage />} />
            <Route path="analytics" element={<AdminAnalyticsPage />} />
            <Route path="offers"    element={<AdminOffersPage />} />
            <Route path="accessories" element={<AdminAccessoriesPage />} />
            <Route path="settings"  element={<AdminSettingsPage />} />
          </Route>

          <Route path="*" element={
            <div className="flex flex-col items-center justify-center min-h-screen gap-3">
              <p className="text-gray-500 text-lg">Page not found</p>
              <Link to="/" className="text-brand-600 font-semibold text-sm">Go to home</Link>
            </div>
          } />
        </Routes>
      </Suspense>
    </>
  );
}
