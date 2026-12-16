import { Suspense } from 'react';
import { Outlet, useParams } from 'react-router-dom';
import LoadingSpinner from './LoadingSpinner';
import CustomerBottomNav from './CustomerBottomNav';
import { MenuStyleProvider } from '../menuStyles/MenuStyleContext';

export default function CafeLayout() {
  const { slug } = useParams();

  return (
    // The café's chosen look (Menu design) applies to every screen in here
    <MenuStyleProvider slug={slug}>
      <div className="flex flex-col min-h-screen">
        {/* padding keeps content above the fixed bottom nav (60px) + iPhone home indicator */}
        <div style={{ flex: 1, paddingBottom: 'calc(60px + env(safe-area-inset-bottom))' }}>
          <Suspense fallback={<LoadingSpinner />}>
            <Outlet />
          </Suspense>
        </div>
        <CustomerBottomNav />
      </div>
    </MenuStyleProvider>
  );
}
