import LoadingSpinner from './LoadingSpinner';
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { BadgeProvider, useBadges } from '../context/BadgeContext';
import { getOutlets, switchOutlet, toggleCafeOpen, getCafeMenu, getCafeTables } from '../services/api';
import { useState, useEffect, useRef, Suspense } from 'react';
import useOrderAlerts from '../hooks/useOrderAlerts';
import AlertPermission from './AlertPermission';
import toast from 'react-hot-toast';
import NotificationCenter from './NotificationCenter';
import NavIcon from './NavIcon';
import DineLogo from './DineLogo';
import { startOfflineSync, saveCopy } from '../utils/offlineBilling';
import { Check, ChevronDown, ChevronUp, Settings } from 'lucide-react';
import { askConfirm, askLogout } from '../utils/confirm';

// All nav items — filtered by role below
// Sidebar sections (order = display order)
const NAV_GROUPS = [
  { key: 'operate',  label: 'Operate' },
  { key: 'menu',     label: 'Menu' },
  { key: 'grow',     label: 'Grow' },
  { key: 'settings', label: 'Settings' },
];

const ALL_NAV = [
  { to: '/owner/dashboard',    label: 'Dashboard',    icon: 'dashboard',    group: 'operate', roles: ['owner', 'manager'] },
  { to: '/owner/orders',       label: 'Orders',       icon: 'orders',       group: 'operate', roles: ['owner', 'manager', 'cashier'] },
  { to: '/owner/waiter',       label: 'Waiter',       icon: 'waiter',       group: 'operate', roles: ['owner', 'manager', 'waiter'] },
  { to: '/owner/messages',     label: 'Messages',     icon: 'messages',     group: 'operate', roles: ['owner', 'manager', 'cashier'] },
  { to: '/owner/kitchen',      label: 'Kitchen',      icon: 'kitchen',      group: 'operate', roles: ['owner', 'manager', 'cashier', 'kitchen'] },
  { to: '/owner/menu',         label: 'Menu',         icon: 'menu',         group: 'menu', roles: ['owner', 'manager'] },
  { to: '/owner/menu-design',  label: 'Menu design',  icon: 'palette',      group: 'menu', roles: ['owner', 'manager'] },
  { to: '/owner/offers',       label: 'Offers',       icon: 'offers',       group: 'grow', roles: ['owner', 'manager'] },
  { to: '/owner/reservations', label: 'Reservations', icon: 'reservations', group: 'operate', roles: ['owner', 'manager', 'cashier'] },
  { to: '/owner/ratings',      label: 'Ratings',      icon: 'ratings',      group: 'grow', roles: ['owner', 'manager'] },
  { to: '/owner/analytics',    label: 'Analytics',    icon: 'analytics',    group: 'grow', roles: ['owner', 'manager'] },
  { to: '/owner/gst',          label: 'GST & Tally',  icon: 'gst',          group: 'grow', roles: ['owner', 'manager'] },
  { to: '/owner/staff',        label: 'Staff',        icon: 'staff',        group: 'settings', roles: ['owner'] },
  { to: '/owner/tables',       label: 'Table setup',  icon: 'tables',       group: 'operate', roles: ['owner', 'manager'] },
  { to: '/owner/inventory',    label: 'Inventory',    icon: 'inventory',    group: 'menu', roles: ['owner', 'manager'] },
  { to: '/owner/customers',    label: 'Customers',    icon: 'customers',    group: 'grow', roles: ['owner', 'manager'] },
  { to: '/owner/waitlist',     label: 'Waitlist',     icon: 'waitlist',     group: 'operate', roles: ['owner', 'manager', 'cashier'] },
  { to: '/owner/shift',        label: 'Shift',        icon: 'shift',        group: 'operate', roles: ['owner', 'manager', 'cashier'] },
  { to: '/owner/loyalty',      label: 'Loyalty',      icon: 'loyalty',      group: 'grow', roles: ['owner', 'manager'] },
  { to: '/owner/modifiers',    label: 'Add-ons',      icon: 'modifiers',    group: 'menu', roles: ['owner', 'manager'] },
  { to: '/owner/schedule',     label: 'Schedule',     icon: 'schedule',     group: 'menu', roles: ['owner', 'manager'] },
  { to: '/owner/billing',      label: 'Billing',      icon: 'billing',      group: 'settings', roles: ['owner'] },
  { to: '/owner/accessories',  label: 'Accessories',  icon: 'qrcode',       group: 'settings', roles: ['owner', 'manager'] },
  { to: '/owner/help',         label: 'Help',         icon: 'help',         group: 'settings', roles: ['owner', 'manager'] },
];

const ROLE_BADGE = {
  cashier: { label: 'Cashier',  cls: 'bg-blue-100 text-blue-700' },
  kitchen: { label: 'Kitchen',  cls: 'bg-orange-100 text-orange-700' },
  manager: { label: 'Manager',  cls: 'bg-purple-100 text-purple-700' },
  waiter:  { label: 'Waiter',   cls: 'bg-teal-100 text-teal-700' },
};


export default function OwnerLayout() {
  return (
    <BadgeProvider>
      <OwnerLayoutInner />
    </BadgeProvider>
  );
}

function OwnerLayoutInner() {
  const { badges } = useBadges();
  const { cafe, role, staffRole, staffInfo, logout, updateCafe } = useAuth();
  // Orders / payments kept on this device while offline go to the server
  // from whichever screen is open (a waiter may never open Orders)
  useEffect(() => (cafe?.id ? startOfflineSync(cafe.id, (n) => toast.success(
    `Back online — ${n} offline change${n === 1 ? '' : 's'} synced`, { id: 'offline-synced', position: 'bottom-center' })) : undefined), [cafe?.id]);
  // A fresh copy of the menu and tables on this device (every 10 min), so
  // orders can still be taken on any staff screen if the internet drops
  useEffect(() => {
    if (!cafe?.slug) return undefined;
    const save = () => {
      getCafeMenu(cafe.slug).then(({ data }) => saveCopy(cafe.id, 'menu', data.menu || [])).catch(() => {});
      getCafeTables(cafe.slug).then(({ data }) => saveCopy(cafe.id, 'tables', data.areas || [])).catch(() => {});
    };
    save();
    const t = setInterval(save, 10 * 60 * 1000);
    return () => clearInterval(t);
  }, [cafe?.slug, cafe?.id]);
  const navigate  = useNavigate();
  const location  = useLocation();
  const [mobileOpen, setMobileOpen]   = useState(false);
  const [outlets, setOutlets]         = useState([]);
  const [outletOpen, setOutletOpen]   = useState(false);
  const [switching, setSwitching]     = useState(false);
  const [isOpen, setIsOpen]           = useState(cafe?.is_open ?? true);
  const [togglingOpen, setTogglingOpen] = useState(false);
  const [reorderMode, setReorderMode] = useState(false);
  const [dragIdx, setDragIdx]         = useState(null);
  const [dragOverIdx, setDragOverIdx] = useState(null);

  // Sync local isOpen whenever AuthContext cafe.is_open changes (e.g. toggled from Dashboard)
  useEffect(() => { setIsOpen(cafe?.is_open ?? true); }, [cafe?.is_open]);
  const [collapsed, setCollapsed]     = useState(
    () => localStorage.getItem('dv_sidebar_collapsed') === 'true'
  );

  const toggleCollapsed = () => {
    setCollapsed((v) => {
      const next = !v;
      localStorage.setItem('dv_sidebar_collapsed', String(next));
      return next;
    });
  };

  const isStaff    = role === 'STAFF';
  const effectiveRole = isStaff ? (staffRole || 'cashier') : 'owner';
  const handlesOrders = ['owner', 'manager', 'cashier'].includes(effectiveRole); // whoever has the Orders screen
  useOrderAlerts(cafe?.id, handlesOrders);

  // Only load outlets for owners
  useEffect(() => {
    if (isStaff) return undefined;
    const load = () => getOutlets().then(({ data }) => setOutlets(data.outlets || [])).catch(() => {});
    load();
    window.addEventListener('outlets:changed', load);
    return () => window.removeEventListener('outlets:changed', load);
  }, [cafe?.id, isStaff]);

  const handleSwitchOutlet = async (id) => {
    if (id === cafe?.id) return;
    setSwitching(true);
    try {
      const { data } = await switchOutlet(id);
      localStorage.setItem('dineverse_token', data.token);
      if (data.refreshToken) localStorage.setItem('dineverse_refresh_token', data.refreshToken);
      window.location.href = '/owner/dashboard';
    } catch {
      toast.error('Could not switch outlet');
    } finally {
      setSwitching(false);
      setOutletOpen(false);
    }
  };

  const handleToggleOpen = async () => {
    if (isOpen && !(await askConfirm({ title: 'Close the café?', body: 'Customers will not be able to order until you open it again.', action: 'Close café' }))) return;
    setTogglingOpen(true);
    try {
      const res = await toggleCafeOpen();
      setIsOpen(res.data.is_open);
      updateCafe({ is_open: res.data.is_open });
      toast.success(res.data.is_open ? 'Café is now Open' : 'Café is now Closed');
    } catch {
      toast.error('Failed to update status');
    } finally {
      setTogglingOpen(false);
    }
  };

  const handleLogout = async () => {
    if (!(await askLogout('This device will stop ringing for new orders until someone logs in again.'))) return;
    logout();
    navigate('/owner/login');
  };


  // Filter nav by role, then apply saved order
  const baseNav = ALL_NAV.filter((item) => item.roles.includes(effectiveRole));
  const savedOrder = (() => {
    try { return JSON.parse(localStorage.getItem(`dv_nav_order_${effectiveRole}`) || 'null'); } catch { return null; }
  })();
  const visibleNav = savedOrder
    ? [...baseNav].sort((a, b) => {
        const ai = savedOrder.indexOf(a.to);
        const bi = savedOrder.indexOf(b.to);
        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
      })
    : baseNav;

  const [navItems, setNavItems] = useState(visibleNav);
  const onKitchen = location.pathname.startsWith('/owner/kitchen');

  // A one-screen role (e.g. kitchen) gets the slim sidebar by default — on a
  // kitchen tablet the full one only wasted a fifth of the width.
  useEffect(() => {
    if (navItems.length <= 1 && localStorage.getItem('dv_sidebar_collapsed') === null) setCollapsed(true);
  }, [navItems.length]);
  // On short laptop screens the lower sections (Menu, Grow, Settings) sit
  // below the fold of the sidebar — say so instead of hiding them silently.
  const navRef = useRef(null);
  const [moreBelow, setMoreBelow] = useState(false);
  useEffect(() => {
    const el = navRef.current;
    if (!el) return undefined;
    const check = () => setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 24);
    check();
    el.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => { el.removeEventListener('scroll', check); window.removeEventListener('resize', check); };
  }, [navItems, collapsed]);
  // Sync navItems when effectiveRole changes
  useEffect(() => { setNavItems(visibleNav); }, [effectiveRole]); // eslint-disable-line

  const saveNavOrder = (items) => {
    localStorage.setItem(`dv_nav_order_${effectiveRole}`, JSON.stringify(items.map((i) => i.to)));
  };

  const handleDragStart = (e, idx) => {
    setDragIdx(idx);
    e.dataTransfer.effectAllowed = 'move';
  };
  const handleDragOver = (e, idx) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverIdx(idx);
  };
  const handleDrop = (idx) => {
    if (dragIdx === null || dragIdx === idx) { setDragIdx(null); setDragOverIdx(null); return; }
    const next = [...navItems];
    const [moved] = next.splice(dragIdx, 1);
    next.splice(idx, 0, moved);
    setNavItems(next);
    saveNavOrder(next);
    setDragIdx(null);
    setDragOverIdx(null);
  };
  const moveItem = (idx, dir) => {
    const target = idx + dir;
    if (target < 0 || target >= navItems.length) return;
    const next = [...navItems];
    [next[idx], next[target]] = [next[target], next[idx]];
    setNavItems(next);
    saveNavOrder(next);
  };
  const resetNavOrder = () => {
    localStorage.removeItem(`dv_nav_order_${effectiveRole}`);
    setNavItems(baseNav);
    setReorderMode(false);
  };

  const renderNavLink = (item) => {
    const badgeCount = badges[item.to] || 0;
    return (
      <NavLink
        key={item.to}
        to={item.to}
        onClick={() => setMobileOpen(false)}
        title={collapsed ? item.label : undefined}
        className={({ isActive }) =>
          `flex items-center rounded-lg text-sm font-medium transition-colors ${
            collapsed ? 'justify-center p-2.5 [@media(max-height:820px)]:p-2' : 'gap-3 px-3 py-2.5 [@media(max-height:820px)]:py-1.5'
          } ${
            isActive
              ? 'bg-brand-50 text-brand-700'
              : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
          }`
        }
      >
        <div className="relative flex-shrink-0">
          <NavIcon name={item.icon} />
          {collapsed && badgeCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-brand-500 text-white text-[9px] font-bold flex items-center justify-center leading-none">
              {badgeCount > 9 ? '9+' : badgeCount}
            </span>
          )}
        </div>
        {!collapsed && (
          <>
            <span className="flex-1">{item.label}</span>
            {badgeCount > 0 && (
              <span className="ml-auto min-w-[18px] h-[18px] px-1 rounded-full bg-brand-500 text-white text-[10px] font-bold flex items-center justify-center leading-none">
                {badgeCount > 99 ? '99+' : badgeCount}
              </span>
            )}
          </>
        )}
      </NavLink>
    );
  };

  // Avatar: logo image or first-letter fallback
  const Avatar = ({ size = 'md' }) => {
    const cls = size === 'lg'
      ? 'w-14 h-14 rounded-xl text-2xl'
      : size === 'sm'
      ? 'w-9 h-9 rounded-lg text-base'
      : 'w-10 h-10 rounded-lg text-lg';
    return cafe?.logo_url ? (
      <img
        src={cafe.logo_url}
        alt={cafe.name}
        className={`${cls} object-cover flex-shrink-0 border border-gray-200`}
      />
    ) : (
      <div className={`${cls} bg-brand-500 flex items-center justify-center text-white font-bold flex-shrink-0`}>
        {cafe?.name?.charAt(0) || 'C'}
      </div>
    );
  };

  return (
    // 100dvh = the visible viewport (iOS Safari's 100vh includes the hidden
    // toolbar area, which let the page scroll and the top bar slide away).
    // h-screen stays as the fallback where dvh isn't supported.
    <div className="flex h-screen bg-gray-50 overflow-hidden" style={{ height: '100dvh' }}>
      {cafe?.id && handlesOrders && <AlertPermission />}

      {/* ── Sidebar ── */}
      <aside
        className={`${mobileOpen ? 'translate-x-0' : '-translate-x-full'}
          md:translate-x-0 fixed md:static inset-y-0 left-0 z-50 md:z-40
          ${collapsed ? 'md:w-16' : 'w-64'}
          bg-white border-r border-gray-200 flex flex-col transition-all duration-200 overflow-hidden`}
      >
        {/* Brand + profile header */}
        <div className={`pt-4 pb-3 border-b border-gray-100 flex-shrink-0 ${collapsed ? 'px-2' : 'px-4 space-y-3'}`}>
          {!collapsed && <div data-testid="dashboard-brand"><DineLogo size="sm" /></div>}
          {collapsed ? (
            /* Collapsed: show avatar/icon only + open/close dot */
            <div className="flex flex-col items-center gap-2">
              <div data-testid="dashboard-brand" title="DineVerse"><DineLogo size="sm" icon /></div>
              {isStaff ? (
                <div className="w-9 h-9 rounded-lg bg-gray-100 flex items-center justify-center text-gray-600">
                  <NavIcon name={effectiveRole === 'kitchen' ? 'chef' : effectiveRole === 'cashier' ? 'cashier' : 'manager'} className="w-5 h-5" />
                </div>
              ) : (
                <div className="relative">
                  <NavLink to="/owner/profile" onClick={() => setMobileOpen(false)} title={cafe?.name}>
                    <Avatar size="sm" />
                  </NavLink>
                  <button type="button" onClick={handleToggleOpen} disabled={togglingOpen} role="switch" aria-checked={isOpen}
                    aria-label="Café open for orders" title={isOpen ? 'Open: click to close' : 'Closed: click to open'}
                    className={`absolute -bottom-1 -right-1 w-4 h-4 rounded-full border-2 border-white ${isOpen ? 'bg-green-500' : 'bg-red-500'}`} />
                </div>
              )}
            </div>
          ) : (
            /* Expanded: full header */
            <>
              {isStaff ? (
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-lg bg-gray-100 flex items-center justify-center flex-shrink-0 text-gray-600">
                    <NavIcon name={effectiveRole === 'kitchen' ? 'chef' : effectiveRole === 'cashier' ? 'cashier' : 'manager'} className="w-5 h-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-gray-900 truncate text-sm">
                      {staffInfo?.name || 'Staff'}
                    </p>
                    <span className={`text-[11px] font-medium px-1.5 py-0.5 rounded-full ${ROLE_BADGE[effectiveRole]?.cls || 'bg-gray-100 text-gray-600'}`}>
                      {ROLE_BADGE[effectiveRole]?.label || effectiveRole}
                    </span>
                    <span className="text-[11px] text-gray-400 ml-1">· {cafe?.name}</span>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <NavLink
                    to="/owner/profile"
                    onClick={() => setMobileOpen(false)}
                    className="flex items-center gap-3 min-w-0 group"
                  >
                    <Avatar />
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-gray-900 truncate text-sm group-hover:text-brand-600 transition-colors">
                        {cafe?.name}
                      </p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <button
                          type="button"
                          onClick={(e) => { e.preventDefault(); navigate('/owner/billing'); }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-green-100 text-green-700 hover:opacity-75 transition-opacity"
                        >
                          Billing
                        </button>
                      </div>
                    </div>
                    <NavIcon name="profile" className="w-4 h-4 flex-shrink-0 text-gray-300 group-hover:text-brand-400" />
                  </NavLink>
                </div>
              )}

              {/* Open/Closed: on laptops it lives here; phones use the top bar */}
              {!isStaff && (
                <div className={`hidden md:flex items-center justify-between px-3 py-2 rounded-lg border ${isOpen ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full flex-shrink-0 ${isOpen ? 'bg-green-500' : 'bg-red-400'}`} />
                    <span className={`text-xs font-semibold ${isOpen ? 'text-green-800' : 'text-red-700'}`}>
                      {togglingOpen ? 'Updating…' : isOpen ? 'Open for orders' : 'Closed'}
                    </span>
                  </div>
                  <button
                    onClick={handleToggleOpen}
                    disabled={togglingOpen}
                    role="switch"
                    aria-checked={isOpen}
                    aria-label="Café open for orders"
                    style={{ width: 36, height: 20 }}
                    className={`relative rounded-full transition-colors duration-200 flex-shrink-0 focus:outline-none ${isOpen ? 'bg-green-500' : 'bg-gray-300'}`}
                  >
                    <span
                      style={{
                        width: 14, height: 14,
                        transform: isOpen ? 'translateX(18px)' : 'translateX(3px)',
                        top: 3, position: 'absolute',
                        transition: 'transform 200ms',
                      }}
                      className="rounded-full bg-white shadow block"
                    />
                  </button>
                </div>
              )}

              {/* Outlet dropdown (owner only) */}
              {!isStaff && outlets.length > 1 && (
                <div className="relative mt-2">
                  <button
                    onClick={() => setOutletOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-gray-50 hover:bg-gray-100 border border-gray-200 text-xs text-gray-600 font-medium transition-colors"
                  >
                    <span>{outlets.find((o) => o.id === cafe?.id)?.parent_cafe_id ? 'Outlet' : 'Main branch'}</span>
                    <ChevronDown className={`w-3.5 h-3.5 text-gray-400 transition-transform ${outletOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>
                  {outletOpen && (
                    <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg z-50 overflow-hidden">
                      {outlets.map((o) => {
                        const isCurrent = o.id === cafe?.id;
                        return (
                          <button
                            key={o.id}
                            onClick={() => handleSwitchOutlet(o.id)}
                            disabled={isCurrent || switching}
                            className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between transition-colors ${
                              isCurrent
                                ? 'bg-brand-50 text-brand-700 font-semibold cursor-default'
                                : 'hover:bg-gray-50 text-gray-700'
                            }`}
                          >
                            <span>{o.name}</span>
                            {isCurrent
                              ? <span className="text-[10px] bg-brand-100 text-brand-700 px-1.5 py-0.5 rounded-full">Active</span>
                              : !o.parent_cafe_id
                                ? <span className="text-[10px] text-gray-400">Main</span>
                                : null
                            }
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Nav — scrollable */}
        <nav ref={navRef} className={`flex-1 overflow-y-auto py-3 space-y-0.5 ${collapsed ? 'px-1.5' : 'px-3'}`}>
          {/* Grouped view (sections) unless reordering or only a handful of pages */}
          {!reorderMode && navItems.length > 6 && NAV_GROUPS.map((g, gi) => {
            const items = navItems.filter((i) => i.group === g.key);
            if (!items.length) return null;
            return (
              <div key={g.key} className={gi ? 'pt-3' : ''} role="group" aria-label={g.label}>
                {collapsed
                  ? (gi > 0 && <div className="mx-2 mb-2 border-t border-gray-100" />)
                  : <p className="px-3 pb-1 text-[10px] font-bold uppercase tracking-widest text-gray-400">{g.label}</p>}
                <div className="space-y-0.5">{items.map(renderNavLink)}</div>
              </div>
            );
          })}
          {(reorderMode || navItems.length <= 6) && navItems.map((item, idx) => {
            const badgeCount = badges[item.to] || 0;
            const isDragTarget = dragOverIdx === idx && dragIdx !== null && dragIdx !== idx;
            return (
              <div
                key={item.to}
                draggable={reorderMode && !collapsed}
                onDragStart={reorderMode ? (e) => handleDragStart(e, idx) : undefined}
                onDragOver={reorderMode ? (e) => handleDragOver(e, idx) : undefined}
                onDrop={reorderMode ? () => handleDrop(idx) : undefined}
                onDragEnd={() => { setDragIdx(null); setDragOverIdx(null); }}
                className={`relative transition-all ${isDragTarget ? 'border-t-2 border-brand-400' : ''} ${reorderMode && !collapsed ? 'cursor-grab active:cursor-grabbing' : ''}`}
              >
                {reorderMode && !collapsed ? (
                  <div className={`flex items-center gap-1 rounded-lg px-2 py-1.5 ${dragIdx === idx ? 'opacity-40' : ''} text-gray-600 hover:bg-gray-100`}>
                    <span className="text-gray-300 text-base leading-none select-none cursor-grab px-0.5">⠿</span>
                    <div className="relative flex-shrink-0"><NavIcon name={item.icon} /></div>
                    <span className="flex-1 text-sm font-medium">{item.label}</span>
                    <div className="flex flex-col gap-0 ml-auto">
                      <button onClick={() => moveItem(idx, -1)} disabled={idx === 0} className="text-gray-300 hover:text-gray-600 leading-none px-1 disabled:opacity-20" aria-label="Move up"><ChevronUp className="w-3.5 h-3.5" /></button>
                      <button onClick={() => moveItem(idx, 1)} disabled={idx === navItems.length - 1} className="text-gray-300 hover:text-gray-600 leading-none px-1 disabled:opacity-20" aria-label="Move down"><ChevronDown className="w-3.5 h-3.5" /></button>
                    </div>
                  </div>
                ) : (
                  <NavLink
                    to={item.to}
                    onClick={() => setMobileOpen(false)}
                    title={collapsed ? item.label : undefined}
                    className={({ isActive }) =>
                      `flex items-center rounded-lg text-sm font-medium transition-colors ${
                        collapsed ? 'justify-center p-2.5 [@media(max-height:820px)]:p-2' : 'gap-3 px-3 py-2.5 [@media(max-height:820px)]:py-1.5'
                      } ${
                        isActive
                          ? 'bg-brand-50 text-brand-700'
                          : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                      }`
                    }
                  >
                    <div className="relative flex-shrink-0">
                      <NavIcon name={item.icon} />
                      {collapsed && badgeCount > 0 && (
                        <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-brand-500 text-white text-[9px] font-bold flex items-center justify-center leading-none">
                          {badgeCount > 9 ? '9+' : badgeCount}
                        </span>
                      )}
                    </div>
                    {!collapsed && (
                      <>
                        <span className="flex-1">{item.label}</span>
                        {badgeCount > 0 && (
                          <span className="ml-auto min-w-[18px] h-[18px] px-1 rounded-full bg-brand-500 text-white text-[10px] font-bold flex items-center justify-center leading-none">
                            {badgeCount > 99 ? '99+' : badgeCount}
                          </span>
                        )}
                      </>
                    )}
                  </NavLink>
                )}
              </div>
            );
          })}
        </nav>
        {/* "More" sits under the list, not on top of it, so it never hides a page */}
        {moreBelow && (
          <div className="flex-shrink-0 flex justify-center border-t border-gray-100 py-1">
            <button type="button"
              onClick={() => navRef.current?.scrollBy({ top: navRef.current.clientHeight - 60, behavior: 'smooth' })}
              aria-label="Scroll to more pages"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-gray-500 rounded-full px-3 min-h-[28px] hover:text-gray-800 hover:bg-gray-50">
              {!collapsed && 'More'}<ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Bottom: Reorder + Profile + Logout + Collapse */}
        <div className={`pb-3 pt-2 border-t border-gray-100 flex-shrink-0 space-y-0.5 ${collapsed ? 'px-1.5' : 'px-3'}`}>

          {/* Reorder toggle — owner only, expanded mode only */}
          {!isStaff && !collapsed && (
            <div>
              {reorderMode ? (
                <div className="flex gap-1.5 mb-1">
                  <button
                    onClick={() => setReorderMode(false)}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-xs font-semibold bg-brand-500 text-white hover:bg-brand-600 transition-colors"
                  >
                    <Check className="w-3.5 h-3.5" /> Done
                  </button>
                  <button
                    onClick={resetNavOrder}
                    className="px-2 py-1.5 rounded-lg text-xs font-medium text-gray-500 hover:bg-gray-100 border border-gray-200 transition-colors"
                  >
                    Reset
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setReorderMode(true)}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-gray-500 hover:bg-gray-100 transition-colors"
                >
                  <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                  </svg>
                  <span>Reorder sidebar</span>
                </button>
              )}
            </div>
          )}

          {!isStaff && (
            <NavLink
              to="/owner/profile"
              onClick={() => setMobileOpen(false)}
              title={collapsed ? 'Profile' : undefined}
              className={({ isActive }) =>
                `flex items-center rounded-lg text-sm font-medium transition-colors ${
                  collapsed ? 'justify-center p-2.5 [@media(max-height:820px)]:p-2' : 'gap-3 px-3 py-2.5 [@media(max-height:820px)]:py-1.5'
                } ${
                  isActive
                    ? 'bg-brand-50 text-brand-700'
                    : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                }`
              }
            >
              <NavIcon name="profile" />
              {!collapsed && <span>Profile</span>}
            </NavLink>
          )}
          <button
            onClick={handleLogout}
            title={collapsed ? 'Log out' : undefined}
            className={`w-full flex items-center rounded-lg text-sm font-medium text-red-600 hover:bg-red-50 transition-colors ${
              collapsed ? 'justify-center p-2.5 [@media(max-height:820px)]:p-2' : 'gap-3 px-3 py-2.5 [@media(max-height:820px)]:py-1.5'
            }`}
          >
            <NavIcon name="logout" />
            {!collapsed && <span>Log out</span>}
          </button>

          {/* Collapse toggle — desktop only */}
          <button
            onClick={toggleCollapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className={`hidden md:flex w-full items-center rounded-lg text-sm font-medium text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors ${
              collapsed ? 'justify-center p-2.5 [@media(max-height:820px)]:p-2' : 'gap-3 px-3 py-2.5 [@media(max-height:820px)]:py-1.5'
            }`}
          >
            <svg className={`w-4 h-4 transition-transform ${collapsed ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7M19 19l-7-7 7-7" />
            </svg>
            {!collapsed && <span>Collapse</span>}
          </button>
        </div>
      </aside>


      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* ── Main area ── */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Top bar (mobile) — a normal row above the scrolling <main>; the
            dvh-sized root keeps it in view on iOS without position:fixed */}
        {/* On the Kitchen screen (dark) the bar goes dark too */}
        <header className={`md:hidden flex-shrink-0 z-40 border-b px-4 py-3 flex items-center justify-between gap-2 ${
          onKitchen ? 'bg-gray-950 border-gray-800 text-gray-100' : 'bg-white border-gray-200'}`}>

          <button
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
            className={`p-2 rounded-lg ${onKitchen ? 'hover:bg-gray-800' : 'hover:bg-gray-100'}`}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <img src="/icons/header_logo_round_192x192.png" alt="DineVerse" data-testid="topbar-brand"
              className="w-7 h-7 rounded-full flex-shrink-0" />
            <span className={`font-semibold text-sm truncate ${onKitchen ? 'text-gray-100' : 'text-gray-800'}`}>
              {isStaff ? (staffInfo?.name || 'Staff') : cafe?.name}
            </span>
            {isStaff && (
              <span className={`text-[11px] font-medium px-1.5 py-0.5 rounded-full ${ROLE_BADGE[effectiveRole]?.cls || ''}`}>
                {ROLE_BADGE[effectiveRole]?.label}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 relative">
            {!isStaff && (
              <button
                onClick={handleToggleOpen}
                disabled={togglingOpen}
                role="switch"
                aria-checked={isOpen}
                aria-label="Café open for orders"
                title={isOpen ? 'Open: tap to close' : 'Closed: tap to open'}
                className={`px-2.5 min-h-[36px] rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                  onKitchen
                    ? (isOpen ? 'bg-green-950 border-green-800 text-green-300' : 'bg-red-950 border-red-800 text-red-300')
                    : (isOpen ? 'bg-green-50 border-green-200 text-green-700' : 'bg-red-50 border-red-200 text-red-700')
                }`}
              >
                <span className={`inline-block w-1.5 h-1.5 rounded-full mr-1 align-middle ${isOpen ? 'bg-green-500' : 'bg-red-500'}`} />
                {togglingOpen ? 'Updating…' : isOpen ? 'Open' : 'Closed'}
              </button>
            )}
            {!isStaff && <NotificationCenter cafeId={cafe?.id} />}
            {!isStaff && (
              <NavLink to="/owner/profile" className={`p-2 rounded-lg inline-flex items-center justify-center ${onKitchen ? 'text-gray-300 hover:bg-gray-800' : 'text-gray-500 hover:bg-gray-100 hover:text-gray-700'}`} aria-label="Settings" title="Settings">
                <Settings className="w-4 h-4" />
              </NavLink>
            )}
          </div>
        </header>



        {/* Notification bell — desktop, owner only (the kitchen display has its own sound toggle) */}
        {!isStaff && !location.pathname.startsWith('/owner/kitchen') && (
          <div className="hidden md:flex absolute top-4 right-4 z-50 items-center gap-2">
            <NotificationCenter cafeId={cafe?.id} />
          </div>
        )}

        {/* Page content — the kitchen display is full-bleed and manages its own scrolling */}
        <main className={location.pathname.startsWith('/owner/kitchen')
          ? 'flex-1 min-h-0 overflow-hidden'
          : 'flex-1 overflow-y-auto p-4 md:p-6'}>
          <Suspense fallback={<LoadingSpinner />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}

