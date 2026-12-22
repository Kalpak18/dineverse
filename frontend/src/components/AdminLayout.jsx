import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import { useAdminAuth } from '../context/AdminAuthContext';
import { useState, Suspense } from 'react';
import LoadingSpinner from './LoadingSpinner';
import DineLogo from './DineLogo';
import { LayoutDashboard, Store, Wallet, Ticket, TrendingUp, Printer, Settings, LogOut, Motorbike, Ban } from 'lucide-react';
import { askLogout } from '../utils/confirm';

const navItems = [
  { to: '/admin/dashboard',  label: 'Dashboard',  icon: LayoutDashboard },
  { to: '/admin/cafes',      label: 'Cafes',       icon: Store },
  { to: '/admin/riders',     label: 'Riders',      icon: Motorbike },
  { to: '/admin/revenue',    label: 'Commission',  icon: Wallet },
  { to: '/admin/cancellations', label: 'Cancellations', icon: Ban },
  { to: '/admin/tickets',    label: 'Support',     icon: Ticket },
  { to: '/admin/analytics',  label: 'Analytics',   icon: TrendingUp },
  { to: '/admin/accessories', label: 'Accessories', icon: Printer },
  { to: '/admin/settings',   label: 'Settings',    icon: Settings },
];

export default function AdminLayout() {
  const { admin, logout } = useAdminAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLogout = async () => { if (!(await askLogout())) return; logout(); navigate('/admin/login'); };

  return (
    <div className="flex h-screen bg-gray-950 overflow-hidden">
      {/* Sidebar */}
      <aside
        className={`${mobileOpen ? 'translate-x-0' : '-translate-x-full'}
          md:translate-x-0 fixed md:static inset-y-0 left-0 z-40
          w-64 bg-gray-900 border-r border-gray-800 flex flex-col transition-transform duration-200`}
      >
        {/* Brand */}
        <div className="px-5 py-5 border-b border-gray-800">
          <DineLogo size="sm" white />
          <p className="text-xs text-gray-400 mt-1 pl-0.5">Developer Console</p>
        </div>

        {/* Nav */}
        <nav className="flex-1 px-3 py-4 space-y-1">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-brand-600 text-white'
                    : 'text-gray-400 hover:bg-gray-800 hover:text-white'
                }`
              }
            >
              <item.icon className="w-4 h-4 flex-shrink-0" />
              {item.label}
            </NavLink>
          ))}
        </nav>

        {/* Admin info + Logout */}
        <div className="px-3 pb-4 border-t border-gray-800 pt-3">
          <p className="text-xs text-gray-500 px-3 mb-2 truncate">{admin?.email}</p>
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-red-400 hover:bg-red-900/30 transition-colors"
          >
            <LogOut className="w-4 h-4 flex-shrink-0" />Log out
          </button>
        </div>
      </aside>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-30 bg-black/60 md:hidden" onClick={() => setMobileOpen(false)} />
      )}

      {/* Main content */}
      <div className="flex-1 flex flex-col overflow-hidden bg-gray-950">
        {/* Mobile top bar */}
        <header className="md:hidden bg-gray-900 border-b border-gray-800 px-4 py-3 flex items-center justify-between">
          <button onClick={() => setMobileOpen(true)} className="p-2 rounded-lg hover:bg-gray-800 text-gray-300">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <span className="font-semibold text-white text-sm">Developer Console</span>
          <div className="w-9" />
        </header>

        <main className="flex-1 overflow-y-auto p-4 md:p-6">
          <Suspense fallback={<LoadingSpinner />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}
