// DineVerse Rider (rider.dine-verse.com): delivery riders' jobs, earnings and
// profile, plus the one-tap tracking link a café sends to a driver.
import { Routes, Route, Navigate } from 'react-router-dom';
import InstallBanner from '../components/InstallBanner';
import { lazy, PrefetchPages, AppShell, NotFound, legalRoutes, forwardRoutes } from './shared';

const riderLoaders = [
  () => import('../pages/rider/RiderJobsPage'),
  () => import('../pages/rider/RiderEarningsPage'),
  () => import('../pages/rider/RiderProfilePage'),
];
const RiderLoginPage    = lazy(() => import('../pages/rider/RiderLoginPage'));
const RiderRegisterPage = lazy(() => import('../pages/rider/RiderRegisterPage'));
const RiderJobsPage     = lazy(riderLoaders[0]);
const RiderEarningsPage = lazy(riderLoaders[1]);
const RiderProfilePage  = lazy(riderLoaders[2]);
const DriverTracking    = lazy(() => import('../pages/driver/DriverTracking'));
// Home: signed-in riders go straight to their jobs (inside RiderHome)
const RiderHome         = lazy(() => import('../pages/rider/RiderHome'));

const INSTALL_ON = [/^\/rider\/login\/?$/, /^\/rider\/jobs\/?$/];

export default function RiderApp() {
  return (
    <AppShell
      before={(
        <InstallBanner
          showOn={INSTALL_ON}
          appName="DineVerse Rider"
          icon="/icons/rider-192.png"
          hint="Get delivery jobs on your home screen"
        />
      )}
    >
      <Routes>
        <Route path="/"               element={<RiderHome />} />
        <Route path="/rider"          element={<Navigate to="/rider/jobs" replace />} />
        <Route path="/rider/login"    element={<RiderLoginPage />} />
        <Route path="/rider/register" element={<RiderRegisterPage />} />
        <Route path="/rider/jobs"     element={<><PrefetchPages loaders={riderLoaders} /><RiderJobsPage /></>} />
        <Route path="/rider/earnings" element={<RiderEarningsPage />} />
        <Route path="/rider/profile"  element={<RiderProfilePage />} />
        <Route path="/driver/:orderId/:token" element={<DriverTracking />} />
        {legalRoutes}

        {/* Links that belong to the other apps */}
        {forwardRoutes({
          '/cafe': 'customer', '/explore': 'customer', '/account': 'customer',
          '/owner': 'business', '/admin': 'business',
        })}

        <Route path="*" element={<NotFound home="/rider/jobs" />} />
      </Routes>
    </AppShell>
  );
}
