// DineVerse Business (business.dine-verse.com): café owners, managers,
// cashiers, waiters, kitchen — and the DineVerse admin console.
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useAdminAuth } from '../context/AdminAuthContext';
import OwnerLayout from '../components/OwnerLayout';
import AdminLayout from '../components/AdminLayout';
import LoadingSpinner from '../components/LoadingSpinner';
import InstallBanner from '../components/InstallBanner';
import PrintPreview from '../components/PrintPreview';
import { lazy, PrefetchPages, AppShell, ElectronBridge, NotFound, legalRoutes, forwardRoutes } from './shared';

// Sign-in screens (tiny — kept separate so the login page loads fast)
const LoginPage          = lazy(() => import('../pages/owner/LoginPage'));
const RegisterPage       = lazy(() => import('../pages/owner/RegisterPage'));
const ForgotPasswordPage = lazy(() => import('../pages/owner/ForgotPasswordPage'));
const BusinessHome       = lazy(() => import('../pages/business/BusinessHome'));

// Home: signed-in owners and staff go straight to work; everyone else sees
// the DineVerse Business page (what Google shows café owners).
function HomeRoute() {
  return localStorage.getItem('dineverse_token') ? <Navigate to="/owner" replace /> : <BusinessHome />;
}

// Owner pages are code-split, but once someone is signed in we fetch them all
// quietly in the background so tapping a sidebar tab never waits on a download.
const ownerLoaders = [];
function ownerPage(load) {
  ownerLoaders.push(load);
  return lazy(load);
}

const DashboardPage      = ownerPage(() => import('../pages/owner/DashboardPage'));
const MenuManagementPage = ownerPage(() => import('../pages/owner/MenuManagementPage'));
const MenuDesignPage     = ownerPage(() => import('../pages/owner/MenuDesignPage'));
const OrdersPage         = ownerPage(() => import('../pages/owner/OrdersPage'));
const AnalyticsPage      = ownerPage(() => import('../pages/owner/AnalyticsPage'));
const GstReportPage      = ownerPage(() => import('../pages/owner/GstReportPage'));
const BillingPage        = ownerPage(() => import('../pages/owner/BillingPage'));
const HelpCenterPage     = ownerPage(() => import('../pages/owner/HelpCenterPage'));
const TablesPage         = ownerPage(() => import('../pages/owner/TablesPage'));
const KitchenPage        = ownerPage(() => import('../pages/owner/KitchenPage'));
const OffersPage         = ownerPage(() => import('../pages/owner/OffersPage'));
const ReservationsPage   = ownerPage(() => import('../pages/owner/ReservationsPage'));
const RatingsPage        = ownerPage(() => import('../pages/owner/RatingsPage'));
const StaffPage          = ownerPage(() => import('../pages/owner/StaffPage'));
const InventoryPage      = ownerPage(() => import('../pages/owner/InventoryPage'));
const CustomersPage      = ownerPage(() => import('../pages/owner/CustomersPage'));
const WaitlistPage       = ownerPage(() => import('../pages/owner/WaitlistPage'));
const SchedulePage       = ownerPage(() => import('../pages/owner/SchedulePage'));
const MessagesPage       = ownerPage(() => import('../pages/owner/MessagesPage'));
const ShiftPage          = ownerPage(() => import('../pages/owner/ShiftPage'));
const LoyaltyPage        = ownerPage(() => import('../pages/owner/LoyaltyPage'));
const ModifiersPage      = ownerPage(() => import('../pages/owner/ModifiersPage'));
const WaiterPage         = ownerPage(() => import('../pages/owner/WaiterPage'));
const ProfilePage        = ownerPage(() => import('../pages/owner/ProfilePage'));
const AccessoriesPage    = ownerPage(() => import('../pages/owner/AccessoriesPage'));

// Admin console
const AdminLoginPage          = lazy(() => import('../pages/admin/AdminLoginPage'));
const AdminSetupPage          = lazy(() => import('../pages/admin/AdminSetupPage'));
const AdminForgotPasswordPage = lazy(() => import('../pages/admin/AdminForgotPasswordPage'));
const AdminDashboardPage      = lazy(() => import('../pages/admin/AdminDashboardPage'));
const AdminCafesPage          = lazy(() => import('../pages/admin/AdminCafesPage'));
const AdminRevenuePage        = lazy(() => import('../pages/admin/AdminRevenuePage'));
const AdminCancellationsPage  = lazy(() => import('../pages/admin/AdminCancellationsPage'));
const AdminTicketsPage        = lazy(() => import('../pages/admin/AdminTicketsPage'));
const AdminRidersPage         = lazy(() => import('../pages/admin/AdminRidersPage'));
const AdminAnalyticsPage      = lazy(() => import('../pages/admin/AdminAnalyticsPage'));
const AdminSettingsPage       = lazy(() => import('../pages/admin/AdminSettingsPage'));
const AdminOffersPage         = lazy(() => import('../pages/admin/AdminOffersPage'));
const AdminAccessoriesPage    = lazy(() => import('../pages/admin/AdminAccessoriesPage'));

// ─── Staff roles ─────────────────────────────────────────────────────────────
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

function ProtectedRoute({ children }) {
  const { cafe, loading } = useAuth();
  // A phone already logged in opens straight on the saved café while the
  // session is checked in the background (a rejected session still logs out)
  if (loading && !cafe) return <LoadingSpinner />;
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

const INSTALL_ON = [/^\/owner\/login\/?$/, /^\/owner\/dashboard\/?$/];

export default function BusinessApp() {
  return (
    <AppShell
      before={(
        <>
          <InstallBanner
            showOn={INSTALL_ON}
            appName="DineVerse Business"
            icon="/icons/business-192.png"
            hint="Orders, kitchen and billing on your home screen"
          />
          {/* Desktop shell deep links work on every page */}
          <ElectronBridge />
          {/* Bills / KOTs open here first: Print · WhatsApp · Share · Close */}
          <PrintPreview />
        </>
      )}
    >
      <Routes>
        <Route path="/" element={<HomeRoute />} />
        {legalRoutes}

        <Route path="/owner/login"           element={<OwnerAuthPage mode="login" />} />
        <Route path="/owner/register"        element={<OwnerAuthPage mode="register" />} />
        <Route path="/owner/forgot-password" element={<ForgotPasswordPage />} />

        <Route
          path="/owner"
          element={(
            <ProtectedRoute>
              <StaffGuard>
                <PrefetchPages loaders={ownerLoaders} />
                <OwnerLayout />
              </StaffGuard>
            </ProtectedRoute>
          )}
        >
          <Route index element={<StaffAwareIndex />} />
          <Route path="dashboard"    element={<DashboardPage />} />
          <Route path="menu"         element={<MenuManagementPage />} />
          <Route path="menu-design"  element={<MenuDesignPage />} />
          <Route path="orders"       element={<OrdersPage />} />
          <Route path="analytics"    element={<AnalyticsPage />} />
          <Route path="gst"          element={<GstReportPage />} />
          <Route path="billing"      element={<BillingPage />} />
          <Route path="help"         element={<HelpCenterPage />} />
          <Route path="tables"       element={<TablesPage />} />
          <Route path="kitchen"      element={<KitchenPage />} />
          <Route path="offers"       element={<OffersPage />} />
          <Route path="reservations" element={<ReservationsPage />} />
          <Route path="ratings"      element={<RatingsPage />} />
          <Route path="staff"        element={<StaffPage />} />
          <Route path="inventory"    element={<InventoryPage />} />
          <Route path="customers"    element={<CustomersPage />} />
          <Route path="waitlist"     element={<WaitlistPage />} />
          <Route path="schedule"     element={<SchedulePage />} />
          <Route path="messages"     element={<MessagesPage />} />
          <Route path="shift"        element={<ShiftPage />} />
          <Route path="loyalty"      element={<LoyaltyPage />} />
          <Route path="modifiers"    element={<ModifiersPage />} />
          <Route path="waiter"       element={<WaiterPage />} />
          <Route path="profile"      element={<ProfilePage />} />
          <Route path="accessories"  element={<AccessoriesPage />} />
        </Route>

        <Route path="/admin/login"           element={<AdminLoginPage />} />
        <Route path="/admin/setup"           element={<AdminSetupPage />} />
        <Route path="/admin/forgot-password" element={<AdminForgotPasswordPage />} />
        <Route path="/admin" element={<AdminRoute><AdminLayout /></AdminRoute>}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard"   element={<AdminDashboardPage />} />
          <Route path="cafes"       element={<AdminCafesPage />} />
          <Route path="revenue"     element={<AdminRevenuePage />} />
          <Route path="cancellations" element={<AdminCancellationsPage />} />
          <Route path="tickets"     element={<AdminTicketsPage />} />
          <Route path="riders"      element={<AdminRidersPage />} />
          <Route path="analytics"   element={<AdminAnalyticsPage />} />
          <Route path="offers"      element={<AdminOffersPage />} />
          <Route path="accessories" element={<AdminAccessoriesPage />} />
          <Route path="settings"    element={<AdminSettingsPage />} />
        </Route>

        {/* Links that belong to the other apps */}
        {forwardRoutes({
          '/cafe': 'customer', '/restaurants': 'customer', '/explore': 'customer',
          '/account': 'customer', '/map': 'customer', '/scan': 'customer',
          '/rider': 'rider', '/driver': 'rider',
        })}

        <Route path="*" element={<NotFound home="/owner" />} />
      </Routes>
    </AppShell>
  );
}
