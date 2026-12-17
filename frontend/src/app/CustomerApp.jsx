// DineVerse — the customer app (www.dine-verse.com): QR menus, ordering,
// tracking, bookings, accounts, plus the customer home page.
import { Routes, Route, Navigate, useParams } from 'react-router-dom';
import CafeLayout from '../components/CafeLayout';
import InstallBanner from '../components/InstallBanner';
import { lazy, PrefetchPages, AppShell, NotFound, legalRoutes, forwardRoutes } from './shared';

const CustomerHome = lazy(() => import('../pages/customer/CustomerHome'));
const ExplorePage = lazy(() => import('../pages/customer/ExplorePage'));
const AccountPage = lazy(() => import('../pages/customer/AccountPage'));
const MapPage     = lazy(() => import('../pages/customer/MapPage'));
const ScanPage    = lazy(() => import('../pages/customer/ScanPage'));

// After a QR scan the next screens (menu → cart → tracking) are fetched in
// idle time, so on weak mobile data "View Menu" doesn't wait.
const customerLoaders = [
  () => import('../pages/customer/MenuPage'),
  () => import('../pages/customer/CartPage'),
  () => import('../pages/customer/OrderConfirmation'),
];
const CafeEntry         = lazy(() => import('../pages/customer/CafeEntry'));
const MenuPage          = lazy(customerLoaders[0]);
const CartPage          = lazy(customerLoaders[1]);
const OrderConfirmation = lazy(customerLoaders[2]);
const MyOrdersPage      = lazy(() => import('../pages/customer/MyOrdersPage'));
const ReviewsPage       = lazy(() => import('../pages/customer/ReviewsPage'));

function CitySlugRedirect() {
  const { slug } = useParams();
  return <Navigate to={`/cafe/${slug}`} replace />;
}

export default function CustomerApp() {
  return (
    <AppShell before={<InstallBanner />}>
      <Routes>
        <Route path="/"        element={<CustomerHome />} />
        <Route path="/explore" element={<ExplorePage />} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/map"     element={<MapPage />} />
        <Route path="/scan"    element={<ScanPage />} />
        {legalRoutes}

        <Route path="/cafe/:slug" element={<><PrefetchPages loaders={customerLoaders} /><CafeLayout /></>}>
          <Route index               element={<CafeEntry />} />
          <Route path="menu"         element={<MenuPage />} />
          <Route path="cart"         element={<CartPage />} />
          <Route path="confirmation" element={<OrderConfirmation />} />
          <Route path="my-orders"    element={<MyOrdersPage />} />
          <Route path="reviews"      element={<ReviewsPage />} />
        </Route>
        <Route path="/restaurants/:city/:slug" element={<CitySlugRedirect />} />

        {/* Old links into the other apps */}
        {forwardRoutes({ '/owner': 'business', '/admin': 'business', '/rider': 'rider', '/driver': 'rider' })}

        <Route path="*" element={<NotFound home="/" />} />
      </Routes>
    </AppShell>
  );
}
