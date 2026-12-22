import { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useTheme, THEMES } from '../../context/ThemeContext';
import { syncPush, getPushPermission, sendTestPush, isIosBrowser } from '../../utils/webPush';
import { SOUND_TUNES, playNotificationSound, RING_PREF_KEY } from '../../hooks/useSocketIO';
import { updateProfile, getOutlets, createOutlet, switchOutlet, deleteCafe, getRouteStatus, connectRoute,
  getRiders, createRider, updateRider, deleteRider,
  getDeliveryPlatforms, saveDeliveryPlatform, deleteDeliveryPlatform } from '../../services/api';
import { getApiError } from '../../utils/apiError';
import ImageUpload from '../../components/ImageUpload';
import MapPicker from '../../components/MapPicker';
import LoginSecurity from '../../components/owner/LoginSecurity';
import toast from 'react-hot-toast';
import { updateReviewLink, getDeliveryMode, setDeliveryMode } from '../../services/api';
import { AlertTriangle, Bell, Motorbike, Check, KeyRound, Lock, Mail, Package, Phone, Shuffle, Smartphone, Volume2, X, Store, BadgeCheck } from 'lucide-react';
import { appUrl } from '../../utils/appOrigins';
import { askConfirm } from '../../utils/confirm';

const toSlug = (str) => str.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const GSTIN_STATE_CODES = {
  '01':'Jammu & Kashmir','02':'Himachal Pradesh','03':'Punjab','04':'Chandigarh',
  '05':'Uttarakhand','06':'Haryana','07':'Delhi','08':'Rajasthan','09':'Uttar Pradesh',
  '10':'Bihar','11':'Sikkim','12':'Arunachal Pradesh','13':'Nagaland','14':'Manipur',
  '15':'Mizoram','16':'Tripura','17':'Meghalaya','18':'Assam','19':'West Bengal',
  '20':'Jharkhand','21':'Odisha','22':'Chhattisgarh','23':'Madhya Pradesh',
  '24':'Gujarat','25':'Daman & Diu','26':'Dadra & Nagar Haveli','27':'Maharashtra',
  '28':'Andhra Pradesh (old)','29':'Karnataka','30':'Goa','31':'Lakshadweep',
  '32':'Kerala','33':'Tamil Nadu','34':'Puducherry','35':'Andaman & Nicobar',
  '36':'Telangana','37':'Andhra Pradesh','38':'Ladakh',
};

function validateGstin(gstin) {
  if (!gstin || !gstin.trim()) return { status: 'empty' };
  const g = gstin.toUpperCase().trim();
  if (g.length < 15) return { status: 'short', msg: `${g.length}/15 characters` };
  if (!GSTIN_REGEX.test(g)) return { status: 'invalid', msg: 'Format invalid — expected: 22AAAAA0000A1Z5' };
  const stateName = GSTIN_STATE_CODES[g.slice(0, 2)];
  if (!stateName) return { status: 'invalid', msg: `Unknown state code: ${g.slice(0, 2)}` };
  return { status: 'valid', msg: `Format valid · ${stateName}` };
}

const INDIAN_STATES = [
  'Andhra Pradesh','Arunachal Pradesh','Assam','Bihar','Chhattisgarh','Goa','Gujarat',
  'Haryana','Himachal Pradesh','Jharkhand','Karnataka','Kerala','Madhya Pradesh',
  'Maharashtra','Manipur','Meghalaya','Mizoram','Nagaland','Odisha','Punjab','Rajasthan',
  'Sikkim','Tamil Nadu','Telangana','Tripura','Uttar Pradesh','Uttarakhand','West Bengal',
  'Andaman & Nicobar Islands','Chandigarh','Dadra & Nagar Haveli and Daman & Diu',
  'Delhi','Jammu & Kashmir','Ladakh','Lakshadweep','Puducherry',
];

const FONT_FAMILIES = [
  { value: 'inherit',          label: 'Default'   },
  { value: 'Georgia, serif',   label: 'Georgia'   },
  { value: 'serif',            label: 'Serif'     },
  { value: 'monospace',        label: 'Mono'      },
  { value: 'cursive',          label: 'Cursive'   },
  { value: 'fantasy',          label: 'Display'   },
];

function parseNameStyle(raw) {
  if (!raw || raw === 'normal') return { fontFamily: 'inherit', fontSize: 18, bold: false, italic: false };
  if (raw === 'bold')        return { fontFamily: 'inherit', fontSize: 18, bold: true,  italic: false };
  if (raw === 'italic')      return { fontFamily: 'inherit', fontSize: 18, bold: false, italic: true  };
  if (raw === 'bold-italic') return { fontFamily: 'inherit', fontSize: 18, bold: true,  italic: true  };
  try { return { fontFamily: 'inherit', fontSize: 18, bold: false, italic: false, ...JSON.parse(raw) }; }
  catch { return { fontFamily: 'inherit', fontSize: 18, bold: false, italic: false }; }
}

function nameStyleToCss(obj) {
  return {
    fontFamily: obj.fontFamily,
    fontSize: obj.fontSize + 'px',
    fontWeight: obj.bold ? 'bold' : 'normal',
    fontStyle: obj.italic ? 'italic' : 'normal',
  };
}

const BUSINESS_TYPES = [
  { value: 'restaurant',     label: 'Restaurant (Non-AC)',              rate: 5  },
  { value: 'restaurant_ac',  label: 'Restaurant (AC)',                  rate: 5  },
  { value: 'cafe',           label: 'Café / Coffee Shop',               rate: 5  },
  { value: 'bakery',         label: 'Bakery / Sweet Shop',              rate: 5  },
  { value: 'hotel_rest',     label: 'Hotel Restaurant (room ≥₹7500)',   rate: 18 },
  { value: 'bar',            label: 'Bar / Pub (with liquor)',           rate: 18 },
  { value: 'food_stall',     label: 'Food Stall / Cloud Kitchen',       rate: 5  },
  { value: 'composition',    label: 'Composition Scheme',               rate: 0  },
  { value: 'unregistered',   label: 'Not GST Registered (<₹20L turnover)', rate: 0 },
];

const TABS = [
  { key: 'branding',   label: 'Branding' },
  { key: 'appearance', label: 'Appearance' },
  { key: 'contact',    label: 'Contact' },
  { key: 'tax',        label: 'Tax & Billing' },
  { key: 'delivery',   label: 'Delivery' },
  { key: 'account',    label: 'Account' },
];

function buildForm(cafe) {
  return {
    name:            cafe?.name            || '',
    description:     cafe?.description     || '',
    address:         cafe?.address         || '',
    address_line2:   cafe?.address_line2   || '',
    city:            cafe?.city            || '',
    state:           cafe?.state           || '',
    pincode:         cafe?.pincode         || '',
    phone:           cafe?.phone           || '',
    logo_url:        cafe?.logo_url        || '',
    cover_image_url: cafe?.cover_image_url || '',
    name_style:      cafe?.name_style      || '',
    latitude:        cafe?.latitude        || null,
    longitude:       cafe?.longitude       || null,
    gst_number:      cafe?.gst_number      || '',
    gst_rate:        cafe?.gst_rate        ?? 5,
    fssai_number:    cafe?.fssai_number    || '',
    upi_id:          cafe?.upi_id          || '',
    bill_prefix:     cafe?.bill_prefix     || 'INV',
    bill_footer:     cafe?.bill_footer     || '',
    pan_number:      cafe?.pan_number      || '',
    tax_inclusive:   cafe?.tax_inclusive   === true,
    business_type:   cafe?.business_type   || 'restaurant',
    country:         cafe?.country         || 'India',
    currency:        cafe?.currency        || 'INR',
    delivery_enabled:    cafe?.delivery_enabled    ?? false,
    delivery_mode:       cafe?.delivery_mode       || 'self',
    delivery_radius_km:  cafe?.delivery_radius_km  ?? 5,
    delivery_fee_base:   cafe?.delivery_fee_base   ?? 0,
    delivery_fee_per_km: cafe?.delivery_fee_per_km ?? 0,
    delivery_min_order:  cafe?.delivery_min_order  ?? 0,
    delivery_est_mins:   cafe?.delivery_est_mins   ?? 30,
  };
}

export default function ProfilePage() {
  const { cafe, updateCafe, refreshCafe, role } = useAuth();
  // Café settings (UPI, GSTIN, bank…) are the owner's: staff can look, not change
  const isStaff = role === 'STAFF';
  const { themeId, setThemeId } = useTheme();
  const [form, setForm]     = useState(() => buildForm(cafe));
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState('branding');
  // Phone alerts: checking | on | ask | blocked | offline | unsupported
  const [alerts, setAlerts] = useState('checking');
  const [selectedTune, setSelectedTune] = useState(() => localStorage.getItem('dv_sound_tune') || 'classic');
  const [keepRinging, setKeepRinging] = useState(() => localStorage.getItem(RING_PREF_KEY) === 'true');
  const [testing, setTesting] = useState(false);
  const handleTestPush = async () => {
    setTesting(true);
    const err = await sendTestPush();
    setTesting(false);
    if (err) toast.error(err); else toast.success('Test alert sent. Lock the phone to see how it shows');
  };

  // Delivery — riders + platforms
  const [riders, setRiders]           = useState([]);
  const [platforms, setPlatforms]     = useState([]);
  const [newRider, setNewRider]       = useState({ name: '', phone: '', email: '' });
  const [newPlatform, setNewPlatform] = useState({ platform: '', api_key: '', display_name: '' });
  const [deliveryLoading, setDeliveryLoading] = useState(false);

  // "On" means the server really has this phone. Checked again after the
  // phone's question is answered or its settings are changed.
  useEffect(() => {
    let live = true;
    const check = async () => {
      const perm = await getPushPermission();
      const next = perm === 'unsupported' ? 'unsupported' : perm === 'denied' ? 'blocked'
        : perm === 'default' ? 'ask' : (await syncPush()) ? 'on' : 'offline';
      if (live) setAlerts(next);
    };
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    check();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    window.addEventListener('alerts:answered', check);
    return () => { live = false; document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', check); window.removeEventListener('alerts:answered', check); };
  }, []);

  useEffect(() => {
    if (cafe?.id) setForm(buildForm(cafe));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cafe?.id]);

  useEffect(() => {
    if (activeTab !== 'delivery') return;
    getRiders().then(r => setRiders(r.data.riders)).catch(() => {});
    getDeliveryPlatforms().then(r => setPlatforms(r.data.platforms)).catch(() => {});
  }, [activeTab]);

  // Outlets
  const [outlets, setOutlets]               = useState([]);
  const [showOutletForm, setShowOutletForm] = useState(false);
  const [outletForm, setOutletForm]         = useState({ name: '', slug: '', address: '', address_line2: '', city: '', state: '', pincode: '', phone: '' });
  const [savingOutlet, setSavingOutlet]     = useState(false);
  const [switchingId, setSwitchingId]       = useState(null);

  useEffect(() => {
    getOutlets().then(({ data }) => setOutlets(data.outlets || [])).catch(() => {});
  }, []);

  // Payout
  const [routeStatus, setRouteStatus]         = useState(null);
  const [routeForm, setRouteForm]             = useState({ legal_business_name: '', contact_name: '' });
  const [connectingRoute, setConnectingRoute] = useState(false);

  useEffect(() => {
    getRouteStatus()
      .then(({ data }) => setRouteStatus(data))
      .catch(() => setRouteStatus({ status: 'not_connected' }));
  }, []);

  const handleConnectRoute = async (e) => {
    e.preventDefault();
    if (!routeForm.legal_business_name.trim()) return toast.error('Legal business name is required');
    if (!routeForm.contact_name.trim()) return toast.error('Contact name is required');
    setConnectingRoute(true);
    try {
      await connectRoute(routeForm);
      setRouteStatus({ status: 'pending' });
      toast.success('Payout account submitted! Verification in progress.');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to connect payout account');
    } finally {
      setConnectingRoute(false);
    }
  };

  const handleCreateOutlet = async (e) => {
    e.preventDefault();
    if (!outletForm.name.trim()) return toast.error('Outlet name is required');
    if (!outletForm.slug.trim()) return toast.error('Slug is required');
    setSavingOutlet(true);
    try {
      const { data } = await createOutlet(outletForm);
      setOutlets((prev) => [...prev, data.outlet]);
      setShowOutletForm(false);
      setOutletForm({ name: '', slug: '', address: '', address_line2: '', city: '', state: '', pincode: '', phone: '' });
      window.dispatchEvent(new Event('outlets:changed')); // the switcher in the sidebar
      toast.success(`${data.outlet.name} added${data.menu_items ? ` with ${data.menu_items} menu items` : ''}. Switch to it to check the map pin and tables.`, { duration: 7000 });
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to create outlet');
    } finally {
      setSavingOutlet(false);
    }
  };

  const handleSwitch = async (id) => {
    setSwitchingId(id);
    try {
      const { data } = await switchOutlet(id);
      localStorage.setItem('dineverse_token', data.token);
      if (data.refreshToken) localStorage.setItem('dineverse_refresh_token', data.refreshToken);
      updateCafe({ id: data.cafe_id, slug: data.slug, name: data.name });
      window.location.href = '/owner/dashboard';
    } catch {
      toast.error('Could not switch outlet');
    } finally {
      setSwitchingId(null);
    }
  };

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const saveTab = async (requirePhone = false) => {
    if (requirePhone && !form.phone.trim()) { toast.error('Phone number is required'); return; }
    if (!form.phone.trim()) { toast.error('Phone number is required — fill in Contact tab first'); return; }
    const oldUpi = (cafe?.upi_id || '').trim(); const newUpi = (form.upi_id || '').trim();
    if (oldUpi && oldUpi !== newUpi && !(await askConfirm(newUpi
      ? { title: 'Change your UPI ID?', body: `Customers will pay to:\n${newUpi}\ninstead of:\n${oldUpi}`, action: 'Change' }
      : { title: 'Remove your UPI ID?', body: 'Customers will not be able to scan and pay you.', action: 'Remove' }))) return;
    setSaving(true);
    try {
      await updateProfile(form);
      await refreshCafe();
      toast.success('Saved!');
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setSaving(false);
    }
  };

  const nameStyleObj = parseNameStyle(form.name_style);
  const gCheck = validateGstin(form.gst_number);

  const setNameStyle = (changes) =>
    setForm((f) => ({ ...f, name_style: JSON.stringify({ ...parseNameStyle(f.name_style), ...changes }) }));

  return (
    <div className="max-w-2xl space-y-4">
      <h1 className="text-2xl font-bold text-gray-900">Café Profile</h1>
      {isStaff && (
        <p className="text-sm rounded-xl px-4 py-3 bg-gray-50 border border-gray-200 text-gray-700 flex items-center gap-2" data-testid="profile-readonly">
          <Lock className="w-4 h-4 flex-shrink-0" />Only the café owner can change these settings. Ask them if something needs updating.
        </p>
      )}

      {/* Tab bar */}
      <div className="flex gap-1 bg-gray-100 rounded-xl p-1 overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setActiveTab(t.key)}
            className={`flex-shrink-0 px-3.5 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === t.key
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <fieldset disabled={isStaff} className={`space-y-4 min-w-0 ${isStaff ? '[&_button]:hidden' : ''}`}>
      {/* ── BRANDING TAB ── */}
      {activeTab === 'branding' && (
        <div className="card space-y-5">
          <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Branding</h2>

          <div>
            <label className="label">Café Name</label>
            <input className="input" value={form.name} onChange={set('name')} style={nameStyleToCss(nameStyleObj)} required />
            {/* Rich text toolbar */}
            <div className="flex items-center gap-2 mt-2 p-1.5 bg-gray-50 border border-gray-200 rounded-lg flex-wrap">
              <select
                value={nameStyleObj.fontFamily}
                onChange={(e) => setNameStyle({ fontFamily: e.target.value })}
                className="text-xs border border-gray-300 rounded px-1.5 py-1 bg-white"
                style={{ fontFamily: nameStyleObj.fontFamily }}
              >
                {FONT_FAMILIES.map((f) => (
                  <option key={f.value} value={f.value} style={{ fontFamily: f.value }}>{f.label}</option>
                ))}
              </select>
              <div className="flex items-center gap-1">
                <button type="button"
                  onClick={() => setNameStyle({ fontSize: Math.max(12, nameStyleObj.fontSize - 2) })}
                  className="w-6 h-6 flex items-center justify-center border border-gray-300 rounded bg-white text-sm font-bold text-gray-600 hover:bg-gray-100">−</button>
                <span className="text-xs w-8 text-center text-gray-600">{nameStyleObj.fontSize}px</span>
                <button type="button"
                  onClick={() => setNameStyle({ fontSize: Math.min(64, nameStyleObj.fontSize + 2) })}
                  className="w-6 h-6 flex items-center justify-center border border-gray-300 rounded bg-white text-sm font-bold text-gray-600 hover:bg-gray-100">+</button>
              </div>
              <button type="button"
                onClick={() => setNameStyle({ bold: !nameStyleObj.bold })}
                className={`w-7 h-7 font-bold border rounded text-sm transition-colors ${nameStyleObj.bold ? 'bg-brand-500 text-white border-brand-500' : 'bg-white border-gray-300 text-gray-600 hover:bg-gray-100'}`}
              >B</button>
              <button type="button"
                onClick={() => setNameStyle({ italic: !nameStyleObj.italic })}
                className={`w-7 h-7 italic border rounded text-sm transition-colors ${nameStyleObj.italic ? 'bg-brand-500 text-white border-brand-500' : 'bg-white border-gray-300 text-gray-600 hover:bg-gray-100'}`}
              >I</button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Café Logo</label>
              <ImageUpload value={form.logo_url} onChange={(url) => setForm((f) => ({ ...f, logo_url: url }))} uploadType="logo" label="" aspectClass="aspect-square" />
            </div>
            <div>
              <label className="label">Cover Image</label>
              <ImageUpload value={form.cover_image_url} onChange={(url) => setForm((f) => ({ ...f, cover_image_url: url }))} uploadType="cover" label="" aspectClass="aspect-video" />
            </div>
          </div>

          <div>
            <label className="label">Description</label>
            <textarea className="input resize-none" rows={2} value={form.description} onChange={set('description')} placeholder="Tell customers about your café…" />
          </div>

          <div>
            <label className="label">Your Public URL</label>
            <div className="input bg-gray-50 text-gray-500 select-all text-sm">
              {appUrl('customer', `/cafe/${cafe?.slug}`)}
            </div>
          </div>

          <button type="button" disabled={saving} onClick={() => saveTab()} className="btn-primary w-full">
            {saving ? 'Saving…' : 'Save Branding'}
          </button>
        </div>
      )}

      {/* ── APPEARANCE TAB ── */}
      {activeTab === 'appearance' && (
        <div className="card space-y-6">
          <div>
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-1">Colour Theme</h2>
            <p className="text-xs text-gray-400">Choose a colour palette for your dashboard. Changes apply instantly.</p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {Object.entries(THEMES).map(([id, t]) => (
              <button
                key={id}
                type="button"
                onClick={() => setThemeId(id)}
                className={`flex flex-col items-center gap-2 p-3 rounded-xl border-2 transition-all hover:shadow-md ${
                  themeId === id
                    ? 'border-gray-700 shadow-md bg-gray-50'
                    : 'border-gray-100 hover:border-gray-300 bg-white'
                }`}
              >
                <span
                  style={{ background: t.swatch }}
                  className={`w-10 h-10 rounded-full border-2 transition-transform ${themeId === id ? 'border-gray-600 scale-110' : 'border-transparent'}`}
                />
                <span className={`text-xs font-semibold ${themeId === id ? 'text-gray-800' : 'text-gray-500'}`}>{t.name}</span>
                {themeId === id && (
                  <span className="text-[10px] font-bold text-white bg-gray-700 px-2 py-0.5 rounded-full">Active</span>
                )}
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-400">Theme preference is saved on this device. Staff members may see a different theme.</p>

          {/* Notifications */}
          <div className="border-t border-gray-100 pt-6 space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-1">Notifications</h2>
              <p className="text-xs text-gray-400">Control how DineVerse alerts you on this device.</p>
            </div>

            {/* New order alerts: always on; the phone's own setting decides */}
            <div className="flex items-center justify-between gap-3 py-3 px-4 rounded-xl border bg-white border-gray-200" data-testid="phone-alerts">
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center flex-shrink-0"><Bell className="w-5 h-5" /></span>
                <div>
                  <p className="text-sm font-medium text-gray-900">Phone alerts for new orders</p>
                  <p className={`text-xs ${alerts === 'on' ? 'text-green-700' : ['blocked', 'offline'].includes(alerts) ? 'text-red-600' : 'text-gray-500'}`}>
                    {{
                      checking: 'Checking this phone…',
                      on: 'Working. This phone rings even when it is locked. To stop it, turn off notifications in the phone settings.',
                      ask: 'Tap Allow when this phone asks about notifications.',
                      blocked: 'Blocked by this phone. Allow notifications for DineVerse in the phone settings.',
                      offline: 'Allowed, but this phone could not connect for alerts. Check the internet and open DineVerse again.',
                      unsupported: isIosBrowser() ? 'On iPhone: tap Share, then Add to Home Screen, and open DineVerse from there.' : 'This browser cannot show alerts.',
                    }[alerts]}
                  </p>
                </div>
              </div>
              {alerts === 'on' && (
                <button type="button" onClick={handleTestPush} disabled={testing}
                  className="min-h-[40px] px-3 rounded-lg bg-gray-900 text-white text-xs font-semibold flex-shrink-0 disabled:opacity-60">
                  {testing ? 'Sending…' : 'Send test alert'}
                </button>
              )}
            </div>

            {/* Sound alert tune selector */}
            <div className="py-3 px-4 rounded-xl border bg-white border-gray-200 space-y-3">
              <div className="flex items-center gap-3">
                <span className="w-9 h-9 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center flex-shrink-0"><Volume2 className="w-5 h-5" /></span>
                <div>
                  <p className="text-sm font-medium text-gray-900">Order sound alert</p>
                  <p className="text-xs text-gray-400">Choose the tune that plays when a new order arrives</p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {Object.entries(SOUND_TUNES).map(([id, tune]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setSelectedTune(id);
                      localStorage.setItem('dv_sound_tune', id);
                      playNotificationSound(id, { preview: true });
                    }}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm font-medium transition-colors ${
                      selectedTune === id
                        ? 'border-brand-500 bg-brand-50 text-brand-700'
                        : 'border-gray-200 bg-gray-50 text-gray-700 hover:border-gray-300 hover:bg-gray-100'
                    }`}
                  >
                    <Volume2 className="w-4 h-4 flex-shrink-0 opacity-70" />
                    <span className="truncate">{tune.label}</span>
                    {tune.fresh && selectedTune !== id && <span className="ml-auto text-[10px] font-bold uppercase text-brand-600 bg-brand-50 rounded px-1">New</span>}
                    {selectedTune === id && (
                      <span className="ml-auto text-brand-500">
                        <svg className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                        </svg>
                      </span>
                    )}
                  </button>
                ))}
              </div>
              <p className="text-xs text-gray-400">Tap any tune to preview it. Selection is saved on this device.</p>
              <label className="flex items-center justify-between gap-3 pt-2 border-t border-gray-100 cursor-pointer">
                <span>
                  <span className="block text-sm font-medium text-gray-900">Keep ringing until someone looks</span>
                  <span className="block text-xs text-gray-400">Repeats every 5 seconds, for up to a minute, until the screen is touched</span>
                </span>
                <input type="checkbox" role="switch" className="w-5 h-5 accent-brand-500 flex-shrink-0" checked={keepRinging}
                  onChange={(e) => { setKeepRinging(e.target.checked); localStorage.setItem(RING_PREF_KEY, e.target.checked ? 'true' : 'false'); }} />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* ── CONTACT TAB ── */}
      {activeTab === 'contact' && (
        <div className="card space-y-4">
          <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Contact &amp; Address</h2>

          <div>
            <label className="label">Phone <span className="text-red-500">*</span></label>
            <input className="input" value={form.phone} onChange={set('phone')} placeholder="+91 xxxxx xxxxx" required />
          </div>

          <div className="space-y-3">
            <div>
              <label className="label">Address Line 1</label>
              <input className="input" value={form.address} onChange={set('address')} placeholder="Shop 4, Sunrise Complex, MG Road" />
            </div>
            <div>
              <label className="label">Address Line 2 <span className="text-gray-400 font-normal text-xs">(optional)</span></label>
              <input className="input" value={form.address_line2} onChange={set('address_line2')} placeholder="Near Kotak Bank, Andheri West" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="label">City</label>
                <input className="input" value={form.city} onChange={set('city')} placeholder="Mumbai" />
              </div>
              <div>
                <label className="label">Pincode</label>
                <input className="input" value={form.pincode} onChange={set('pincode')} placeholder="400001" maxLength={10} />
              </div>
              <div>
                <label className="label">State</label>
                <select className="input" value={form.state} onChange={set('state')}>
                  <option value="">Select…</option>
                  {INDIAN_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            </div>
            <MapPicker
              lat={form.latitude} lng={form.longitude}
              address={[form.address, form.address_line2, form.city, form.state, form.pincode].filter(Boolean).join(', ')}
              addressReady={form.city.trim().length > 1}
              onChange={({ lat, lng }) => setForm((f) => ({ ...f, latitude: lat, longitude: lng }))}
            />
          </div>

          <button type="button" disabled={saving} onClick={() => saveTab(true)} className="btn-primary w-full">
            {saving ? 'Saving…' : 'Save Contact Info'}
          </button>
        </div>
      )}

      {/* ── TAX & BILLING TAB ── */}
      {activeTab === 'tax' && (
        <div className="card space-y-4">
          <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Tax &amp; Billing</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Business Type</label>
              <select className="input" value={form.business_type}
                onChange={(e) => {
                  const btype = BUSINESS_TYPES.find((b) => b.value === e.target.value);
                  setForm((f) => ({ ...f, business_type: e.target.value, gst_rate: btype?.rate ?? f.gst_rate }));
                }}>
                {BUSINESS_TYPES.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Currency</label>
              <select className="input" value={form.currency} onChange={set('currency')}>
                <option value="INR">INR — ₹</option>
                <option value="USD">USD — $</option>
                <option value="EUR">EUR — €</option>
                <option value="GBP">GBP — £</option>
                <option value="AUD">AUD — A$</option>
                <option value="CAD">CAD — C$</option>
                <option value="SGD">SGD — S$</option>
                <option value="AED">AED — د.إ</option>
              </select>
            </div>
          </div>

          {/* Tax & Compliance */}
          <div className="pt-2 border-t border-gray-100">
            <p className="text-sm font-semibold text-gray-700 mb-0.5">Tax &amp; Compliance</p>
            <p className="text-xs text-gray-400 mb-4">
              These details appear on customer bills and tax invoices. Leave GSTIN blank if you are not GST-registered — GST will be hidden from customer bills.
            </p>
          </div>

          <div>
            <label className="label">
              GSTIN
              <span className="ml-1 text-[10px] text-gray-400 font-normal">(GST Identification Number)</span>
              {gCheck.status === 'valid' && <span className="ml-2 inline-flex items-center gap-1 text-xs text-green-600 font-semibold bg-green-50 px-2 py-0.5 rounded-full"><Check className="w-3 h-3" />Valid</span>}
            </label>
            <input
              className={`input uppercase font-mono tracking-wider ${gCheck.status === 'valid' ? 'border-green-400' : gCheck.status === 'invalid' ? 'border-red-400' : ''}`}
              value={form.gst_number}
              onChange={(e) => setForm((f) => ({ ...f, gst_number: e.target.value.toUpperCase().replace(/\s/g, '') }))}
              placeholder="22AAAAA0000A1Z5" maxLength={15}
            />
            {gCheck.status === 'valid'   && <p className="text-xs text-green-600 mt-1 flex items-center gap-1"><Check className="w-3.5 h-3.5 flex-shrink-0" />{gCheck.msg}</p>}
            {gCheck.status === 'invalid' && <p className="text-xs text-red-500 mt-1 flex items-center gap-1"><X className="w-3.5 h-3.5 flex-shrink-0" />{gCheck.msg}</p>}
            {gCheck.status === 'short'   && form.gst_number && <p className="text-xs text-amber-600 mt-1">{gCheck.msg}</p>}
            {!form.gst_number && <p className="text-xs text-gray-400 mt-1">No GSTIN? Leave blank — GST will not appear on customer bills.</p>}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">PAN Number</label>
              <input className="input uppercase font-mono tracking-wider" value={form.pan_number}
                onChange={(e) => setForm((f) => ({ ...f, pan_number: e.target.value.toUpperCase().replace(/\s/g, '') }))}
                placeholder="AAAAA0000A" maxLength={10} />
              {form.pan_number && !/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(form.pan_number)
                ? <p className="text-xs text-red-500 mt-1 flex items-center gap-1"><X className="w-3.5 h-3.5 flex-shrink-0" />Format: ABCDE1234F</p>
                : form.pan_number ? <p className="text-xs text-green-600 mt-1 flex items-center gap-1"><Check className="w-3.5 h-3.5 flex-shrink-0" />Format valid</p> : null}
            </div>
            <div>
              <label className="label">FSSAI License No.</label>
              <input className="input font-mono" value={form.fssai_number} onChange={set('fssai_number')} placeholder="10020012345678" maxLength={20} />
              {form.fssai_number && form.fssai_number.length !== 14
                ? <p className="text-xs text-amber-600 mt-1">FSSAI is 14 digits</p>
                : form.fssai_number ? <p className="text-xs text-green-600 mt-1 flex items-center gap-1"><Check className="w-3.5 h-3.5 flex-shrink-0" />Length valid</p> : null}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="label">GST Rate (%)</label>
              <select className="input" value={form.gst_rate} onChange={(e) => setForm((f) => ({ ...f, gst_rate: parseInt(e.target.value) }))}>
                <option value={0}>0% — Not registered</option>
                <option value={5}>5% — Food &amp; beverages (standard)</option>
                <option value={12}>12% — Packaged / special items</option>
                <option value={18}>18% — AC restaurant / alcohol</option>
                <option value={28}>28% — Luxury / 5-star</option>
              </select>
              <p className="text-xs text-gray-400 mt-1">
                Split equally as CGST + SGST on every bill (e.g. 5% = 2.5% CGST + 2.5% SGST).
              </p>
            </div>
            <div>
              <label className="label">How are your menu prices listed?</label>
              <div className="flex flex-col gap-2 mt-0.5">
                <button type="button" onClick={() => setForm((f) => ({ ...f, tax_inclusive: true }))}
                  className={`flex items-start gap-2.5 px-3 py-2.5 rounded-xl border-2 text-left transition-colors ${form.tax_inclusive === true ? 'border-brand-500 bg-brand-50' : 'border-gray-200 bg-white hover:bg-gray-50'}`}>
                  <span className={`mt-0.5 w-4 h-4 rounded-full border-2 flex-shrink-0 ${form.tax_inclusive === true ? 'border-brand-500 bg-brand-500' : 'border-gray-300'}`}>
                    {form.tax_inclusive === true && <span className="block w-1.5 h-1.5 rounded-full bg-white m-auto mt-[3px]" />}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-gray-900">GST included in menu price</p>
                    <p className="text-[11px] text-gray-500 mt-0.5">e.g. Item priced ₹100 → customer pays ₹100 (GST extracted for returns).</p>
                  </div>
                </button>
                <button type="button" onClick={() => setForm((f) => ({ ...f, tax_inclusive: false }))}
                  className={`flex items-start gap-2.5 px-3 py-2.5 rounded-xl border-2 text-left transition-colors ${form.tax_inclusive === false ? 'border-brand-500 bg-brand-50' : 'border-gray-200 bg-white hover:bg-gray-50'}`}>
                  <span className={`mt-0.5 w-4 h-4 rounded-full border-2 flex-shrink-0 ${form.tax_inclusive === false ? 'border-brand-500 bg-brand-500' : 'border-gray-300'}`}>
                    {form.tax_inclusive === false && <span className="block w-1.5 h-1.5 rounded-full bg-white m-auto mt-[3px]" />}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-gray-900">GST added on top at checkout</p>
                    <p className="text-[11px] text-gray-500 mt-0.5">e.g. Item priced ₹100 → customer pays ₹{form.gst_rate > 0 ? (100 * (1 + form.gst_rate / 100)).toFixed(0) : '100'}.</p>
                  </div>
                </button>
              </div>
            </div>
          </div>

          {/* Live customer-side bill preview — owner can see exactly what's shown to the customer */}
          {form.gst_rate > 0 && (
            <div className="mt-1 rounded-xl border border-blue-100 bg-blue-50/50 p-3">
              <p className="text-[11px] font-bold uppercase tracking-wide text-blue-700 mb-2">Customer's bill preview · ₹100 menu price</p>
              {(() => {
                const r = parseFloat(form.gst_rate) || 0;
                let base, tax, customerSeesItem, total;
                if (form.tax_inclusive) {
                  customerSeesItem = 100;
                  base = parseFloat((100 / (1 + r / 100)).toFixed(2));
                  tax  = parseFloat((100 - base).toFixed(2));
                } else {
                  customerSeesItem = 100;
                  base = 100;
                  tax  = parseFloat((100 * r / 100).toFixed(2));
                }
                const subtotal = form.tax_inclusive ? customerSeesItem : (customerSeesItem + tax);
                // Menu prices are never changed; dine-in has no DineVerse fee
                total = parseFloat(subtotal.toFixed(2));
                return (
                  <div className="bg-white rounded-lg p-3 text-[12px] space-y-1 font-mono">
                    <div className="flex justify-between text-gray-600"><span>Item × 1</span><span>₹{customerSeesItem.toFixed(2)}</span></div>
                    {form.tax_inclusive ? (
                      <>
                        <div className="flex justify-between text-gray-500"><span>Order subtotal (incl. GST)</span><span>₹{subtotal.toFixed(2)}</span></div>
                        <div className="pl-3 text-[11px] text-gray-400 italic">includes GST {r}% · CGST ₹{(tax/2).toFixed(2)} + SGST ₹{(tax/2).toFixed(2)}</div>
                      </>
                    ) : (
                      <>
                        <div className="flex justify-between text-gray-500"><span>Order subtotal</span><span>₹{base.toFixed(2)}</span></div>
                        <div className="flex justify-between text-gray-500"><span>CGST ({(r/2).toFixed(1)}%)</span><span>₹{(tax/2).toFixed(2)}</span></div>
                        <div className="flex justify-between text-gray-500"><span>SGST ({(r/2).toFixed(1)}%)</span><span>₹{(tax/2).toFixed(2)}</span></div>
                      </>
                    )}
                    <div className="flex justify-between font-bold text-gray-900 pt-1 border-t border-gray-100"><span>Total</span><span>₹{total.toFixed(2)}</span></div>
                    <p className="pt-1 text-[11px] text-gray-400 font-sans">Dine-in: no DineVerse fee. App takeaway/delivery: customer pays a small app fee to DineVerse.</p>
                  </div>
                );
              })()}
            </div>
          )}

          <div className="border-t border-gray-100 pt-4 space-y-4">
            <p className="text-sm font-semibold text-gray-700">Billing Details</p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">UPI ID</label>
                <input className="input" value={form.upi_id} onChange={set('upi_id')} placeholder="yourcafe@upi" />
              </div>
              <div>
                <label className="label">Invoice Prefix</label>
                <input className="input uppercase" value={form.bill_prefix} onChange={set('bill_prefix')} placeholder="INV" maxLength={10} />
                <p className="text-xs text-gray-400 mt-1">e.g. INV → INV-0001</p>
              </div>
            </div>

            <div>
              <label className="label">Bill Footer Message</label>
              <textarea className="input resize-none" rows={2} value={form.bill_footer} onChange={set('bill_footer')}
                placeholder="Thank you for visiting! Come back soon." maxLength={200} />
            </div>
          </div>

          <button type="button" disabled={saving} onClick={() => saveTab()} className="btn-primary w-full">
            {saving ? 'Saving…' : 'Save Tax & Billing'}
          </button>

          <ReviewLinkField cafe={cafe} updateCafe={updateCafe} />
        </div>
      )}

      {/* ── DELIVERY TAB ── */}
      {activeTab === 'delivery' && (
        <div className="space-y-4">

          {/* Enable + zone settings */}
          <div className="card space-y-4">
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Delivery Settings</h2>

            <DeliveryWho form={form} setForm={setForm} updateCafe={updateCafe} />

            {form.delivery_enabled && (
              <div className="space-y-4 border-t border-gray-100 pt-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="label">Radius (km)</label>
                    <input type="number" min="0.5" step="0.5" className="input" value={form.delivery_radius_km}
                      onChange={(e) => setForm((f) => ({ ...f, delivery_radius_km: parseFloat(e.target.value) || 5 }))} />
                  </div>
                  <div>
                    <label className="label">Est. Time (min)</label>
                    <input type="number" min="5" step="5" className="input" value={form.delivery_est_mins}
                      onChange={(e) => setForm((f) => ({ ...f, delivery_est_mins: parseInt(e.target.value) || 30 }))} />
                  </div>
                  {form.delivery_mode !== 'dineverse' && <>
                  <div>
                    <label className="label">Base Fee (₹)</label>
                    <input type="number" min="0" step="1" className="input" value={form.delivery_fee_base}
                      onChange={(e) => setForm((f) => ({ ...f, delivery_fee_base: parseFloat(e.target.value) || 0 }))} />
                  </div>
                  <div>
                    <label className="label">Per-km Fee (₹)</label>
                    <input type="number" min="0" step="0.5" className="input" value={form.delivery_fee_per_km}
                      onChange={(e) => setForm((f) => ({ ...f, delivery_fee_per_km: parseFloat(e.target.value) || 0 }))} />
                  </div>
                  </>}
                </div>
                <div>
                  <label className="label">Min. Order for Delivery (₹)</label>
                  <input type="number" min="0" step="10" className="input" value={form.delivery_min_order}
                    onChange={(e) => setForm((f) => ({ ...f, delivery_min_order: parseFloat(e.target.value) || 0 }))} />
                </div>
              </div>
            )}

            <button type="button" disabled={saving} onClick={() => saveTab()} className="btn-primary w-full">
              {saving ? 'Saving…' : 'Save Delivery Settings'}
            </button>

            {/* ── Readiness warning ── */}
            {form.delivery_enabled && (() => {
              const needsRiders    = form.delivery_mode === 'self' && riders.filter(r => r.is_active).length === 0;
              const needsPlatforms = ['third_party', 'both'].includes(form.delivery_mode) && platforms.filter(p => p.is_active && p.has_api_key).length === 0;
              const selfOnly       = form.delivery_mode === 'self'        && needsRiders;
              const thirdOnly      = form.delivery_mode === 'third_party' && needsPlatforms;
              const bothMissing    = form.delivery_mode === 'both'        && needsRiders && needsPlatforms;
              const bothPartial    = form.delivery_mode === 'both'        && (needsRiders || needsPlatforms) && !bothMissing;

              if (!selfOnly && !thirdOnly && !bothMissing && !bothPartial) return null;

              let msg = '';
              if (selfOnly)    msg = 'You have no active riders. Customers can place delivery orders but no one will be available to fulfill them. Add at least one rider below.';
              if (thirdOnly)   msg = 'No courier platform has an API key configured. Delivery orders will arrive but cannot be dispatched. Add a platform with an API key below.';
              if (bothMissing) msg = 'No active riders and no courier platforms configured. Delivery orders cannot be fulfilled until you add riders or a courier platform.';
              if (bothPartial) msg = needsRiders
                ? 'No active riders. Orders will be dispatched to your courier platforms only — you won\'t be able to use own-rider delivery until you add riders below.'
                : 'No courier platform has an API key. Only own-rider delivery is available right now.';

              return (
                <div className="flex items-start gap-2.5 bg-amber-50 border border-amber-200 rounded-xl px-3 py-3 text-xs text-amber-800 mt-2">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <p className="leading-relaxed">{msg}</p>
                </div>
              );
            })()}
          </div>

          {/* Rider pool — shown for self / both modes */}
          {form.delivery_enabled && form.delivery_mode !== 'dineverse' && (
            <div className="card space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Your Riders</h2>
                <p className="text-xs text-gray-400 mt-0.5">Add your delivery staff — you'll assign them to orders from the Orders page.</p>
              </div>

              {/* Rider list */}
              {riders.length > 0 && (
                <div className="space-y-2">
                  {riders.map((r) => (
                    <div key={r.id} className={`flex items-center justify-between px-3 py-2 rounded-xl border ${r.is_active ? 'border-gray-200 bg-white' : 'border-gray-100 bg-gray-50 opacity-60'}`}>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-gray-800 truncate">{r.name}</p>
                        <div className="flex items-center gap-3 mt-0.5">
                          {r.phone && <p className="text-xs text-gray-400 flex items-center gap-1"><Phone className="w-3 h-3 flex-shrink-0" />{r.phone}</p>}
                          {r.email && <p className="text-xs text-gray-400 flex items-center gap-1 min-w-0"><Mail className="w-3 h-3 flex-shrink-0" /><span className="truncate">{r.email}</span></p>}
                          {r.email && (
                            <span className="text-[10px] bg-green-100 text-green-700 font-semibold px-1.5 py-0.5 rounded-full flex-shrink-0">
                              Login enabled
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        onClick={async () => {
                          if (r.is_active && !(await askConfirm({ title: `Deactivate ${r.name}?`, body: 'They will not get your delivery orders until you activate them again.', action: 'Deactivate' }))) return;
                          await updateRider(r.id, { is_active: !r.is_active });
                          setRiders((prev) => prev.map((x) => x.id === r.id ? { ...x, is_active: !x.is_active } : x));
                        }}
                        className="text-xs text-gray-400 hover:text-red-500 transition-colors px-2 py-1"
                      >
                        {r.is_active ? 'Deactivate' : 'Activate'}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Add new rider */}
              <div className="space-y-2 pt-1">
                <div className="flex gap-2">
                  <input type="text" placeholder="Rider name *" value={newRider.name}
                    onChange={(e) => setNewRider((r) => ({ ...r, name: e.target.value }))}
                    className="input flex-1" />
                  <input type="tel" placeholder="Phone" value={newRider.phone}
                    onChange={(e) => setNewRider((r) => ({ ...r, phone: e.target.value }))}
                    className="input w-32" />
                </div>
                <div className="flex gap-2">
                  <input type="email" placeholder="Email (so they can log in to the rider app)" value={newRider.email}
                    onChange={(e) => setNewRider((r) => ({ ...r, email: e.target.value }))}
                    className="input flex-1" />
                  <button
                    type="button"
                    disabled={!newRider.name.trim() || deliveryLoading}
                    onClick={async () => {
                      if (!newRider.name.trim()) return;
                      setDeliveryLoading(true);
                      try {
                        const { data } = await createRider(newRider);
                        setRiders((prev) => [...prev, data.rider]);
                        setNewRider({ name: '', phone: '', email: '' });
                        toast.success(newRider.email
                          ? 'Rider added — share dine-verse.com/rider/login with them'
                          : 'Rider added');
                      } catch (err) { toast.error(err.response?.data?.message || 'Failed to add rider'); }
                      finally { setDeliveryLoading(false); }
                    }}
                    className="btn-primary px-4 whitespace-nowrap disabled:opacity-50"
                  >
                    + Add
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Third-party platforms — shown for third_party / both modes */}
          {form.delivery_enabled && ['third_party', 'both'].includes(form.delivery_mode) && (
            <div className="card space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Courier Platforms</h2>
                <p className="text-xs text-gray-400 mt-0.5">Enter your API key from each platform. You'll pick which one to use per order.</p>
              </div>

              {/* Configured platforms */}
              {platforms.length > 0 && (
                <div className="space-y-2">
                  {platforms.map((p) => (
                    <div key={p.id} className="flex items-center justify-between px-3 py-2 rounded-xl border border-gray-200 bg-white">
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${p.is_active ? 'bg-green-500' : 'bg-gray-300'}`} />
                        <p className="text-sm font-medium text-gray-800 capitalize">{p.platform}</p>
                        <span className="text-xs text-gray-400 inline-flex items-center gap-1">{p.has_api_key ? <><KeyRound className="w-3 h-3" />API key set</> : <><AlertTriangle className="w-3 h-3 text-amber-500" />No API key</>}</span>
                      </div>
                      <button
                        onClick={async () => {
                          if (!(await askConfirm({ title: `Remove ${p.platform}?`, body: 'Its saved API key will be deleted.', action: 'Remove' }))) return;
                          await deleteDeliveryPlatform(p.id);
                          setPlatforms((prev) => prev.filter((x) => x.id !== p.id));
                          toast('Platform removed');
                        }}
                        className="text-xs text-red-400 hover:text-red-600 px-2 py-1"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Add platform */}
              <div className="space-y-2 border-t border-gray-100 pt-3">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="label">Platform</label>
                    <select className="input" value={newPlatform.platform}
                      onChange={(e) => setNewPlatform((p) => ({ ...p, platform: e.target.value }))}>
                      <option value="">Select…</option>
                      <option value="dunzo">Dunzo</option>
                      <option value="porter">Porter</option>
                      <option value="shadowfax">Shadowfax</option>
                      <option value="wefast">Wefast (Borzo)</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  {newPlatform.platform === 'other' && (
                    <div>
                      <label className="label">Name</label>
                      <input type="text" placeholder="e.g. EKart" className="input"
                        value={newPlatform.display_name}
                        onChange={(e) => setNewPlatform((p) => ({ ...p, display_name: e.target.value }))} />
                    </div>
                  )}
                </div>
                <div>
                  <label className="label">API Key</label>
                  <input type="password" placeholder="Paste your API key from the platform" className="input"
                    value={newPlatform.api_key}
                    onChange={(e) => setNewPlatform((p) => ({ ...p, api_key: e.target.value }))} />
                </div>
                <button
                  type="button"
                  disabled={!newPlatform.platform || !newPlatform.api_key.trim() || deliveryLoading}
                  onClick={async () => {
                    setDeliveryLoading(true);
                    try {
                      const { data } = await saveDeliveryPlatform(newPlatform);
                      setPlatforms((prev) => {
                        const exists = prev.find((p) => p.platform === data.platform.platform);
                        return exists ? prev.map((p) => p.platform === data.platform.platform ? data.platform : p) : [...prev, data.platform];
                      });
                      setNewPlatform({ platform: '', api_key: '', display_name: '' });
                      toast.success('Platform saved');
                    } catch { toast.error('Failed to save platform'); }
                    finally { setDeliveryLoading(false); }
                  }}
                  className="btn-primary w-full disabled:opacity-50"
                >
                  Save Platform
                </button>
              </div>

              {/* Aggregator note */}
              <div className="rounded-xl bg-blue-50 border border-blue-200 p-3">
                <p className="text-xs font-semibold text-blue-700 mb-1 flex items-center gap-1.5"><Smartphone className="w-3.5 h-3.5" />Zomato / Swiggy orders</p>
                <p className="text-xs text-blue-600">
                  Zomato and Swiggy orders come in via UrbanPiper integration — their riders handle delivery automatically.
                  Contact your account manager to get your webhook URL set up.
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── ACCOUNT TAB ── */}
      {activeTab === 'account' && (
        <div className="space-y-6">
          {!isStaff && <LoginSecurity />}

          {/* Payout Account — only once DineVerse opens online payments
              (until then customers pay at the counter) */}
          {routeStatus?.available !== false && (
          <div className="card space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Payout Account</h2>
              <p className="text-xs text-gray-400 mt-0.5">Connect your bank so customer payments go directly to you. DineVerse's platform fee is deducted automatically.</p>
            </div>

            {routeStatus === null && <p className="text-sm text-gray-400">Loading…</p>}

            {routeStatus?.status === 'active' && (
              <div className="flex items-center gap-3 bg-green-50 border border-green-200 rounded-xl px-4 py-3">
                <div className="w-8 h-8 bg-green-100 rounded-full flex items-center justify-center flex-shrink-0">
                  <svg className="w-4 h-4 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <div>
                  <p className="text-sm font-semibold text-green-800">Payouts active</p>
                  <p className="text-xs text-green-600 mt-0.5">Customer payments split automatically: 99% to your bank, 1% to DineVerse.</p>
                </div>
              </div>
            )}

            {routeStatus?.status === 'pending' && (
              <div className="flex items-center gap-3 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
                <div className="w-8 h-8 bg-amber-100 rounded-full flex items-center justify-center flex-shrink-0">
                  <svg className="w-4 h-4 text-amber-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <div>
                  <p className="text-sm font-semibold text-amber-800">Verification in progress</p>
                  <p className="text-xs text-amber-600 mt-0.5">Razorpay is reviewing your details (usually 1–2 business days).</p>
                </div>
              </div>
            )}

            {routeStatus?.status === 'not_connected' && (
              <form onSubmit={handleConnectRoute} className="space-y-4">
                <div className="bg-blue-50 border border-blue-100 rounded-xl px-3 py-2.5 text-xs text-blue-700 space-y-1">
                  <p className="font-semibold">How it works</p>
                  <p>1. Fill in your business name &amp; contact.</p>
                  <p>2. Razorpay emails you a secure link to add your bank details &amp; complete KYC.</p>
                  <p>3. Once verified, every payment splits: 99% to your bank, 1% to DineVerse.</p>
                </div>

                <div>
                  <label className="label">Legal Business Name <span className="text-red-500">*</span></label>
                  <input className="input" value={routeForm.legal_business_name}
                    onChange={(e) => setRouteForm((f) => ({ ...f, legal_business_name: e.target.value }))}
                    placeholder="As registered (e.g. Sunrise Café Pvt. Ltd.)" />
                </div>

                <div>
                  <label className="label">Contact Person Name <span className="text-red-500">*</span></label>
                  <input className="input" value={routeForm.contact_name}
                    onChange={(e) => setRouteForm((f) => ({ ...f, contact_name: e.target.value }))}
                    placeholder="Owner / Director" />
                </div>

                <button type="submit" disabled={connectingRoute} className="btn-primary w-full">
                  {connectingRoute ? 'Setting up…' : 'Set Up Payouts'}
                </button>

                <p className="text-xs text-gray-400 text-center">
                  Razorpay will email <strong>{cafe?.email}</strong> with a secure link to complete KYC. We never see your bank details.
                </p>
              </form>
            )}
          </div>
          )}

          {/* Outlets / Branches */}
          {!cafe?.parent_cafe_id && (
            <div className="card space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Outlets / Branches</h2>
                  <p className="text-xs text-gray-400 mt-0.5">Multiple locations under the same brand</p>
                </div>
                <button onClick={() => setShowOutletForm((v) => !v)} className="btn-primary text-sm px-4">
                  {showOutletForm ? 'Cancel' : '+ Add Outlet'}
                </button>
              </div>

              {showOutletForm && (
                <form onSubmit={handleCreateOutlet} className="bg-gray-50 rounded-xl p-4 space-y-3 border border-gray-200">
                  <p className="text-xs font-semibold text-gray-600">New Outlet</p>
                  <div>
                    <label className="label">Name *</label>
                    <input className="input" placeholder="e.g. The Coffee House — Bandra"
                      value={outletForm.name} onChange={(e) => setOutletForm((f) => ({ ...f, name: e.target.value, slug: toSlug(e.target.value) }))} />
                  </div>
                  <div>
                    <label className="label">Slug *</label>
                    <div className="flex">
                      <span className="bg-gray-100 border border-r-0 border-gray-300 rounded-l-lg px-3 flex items-center text-xs text-gray-500">/cafe/</span>
                      <input className="input rounded-l-none text-sm" placeholder="coffee-house-bandra"
                        value={outletForm.slug} onChange={(e) => setOutletForm((f) => ({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') }))} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="label">Address</label>
                      <input className="input" value={outletForm.address} onChange={(e) => setOutletForm((f) => ({ ...f, address: e.target.value }))} />
                    </div>
                    <div>
                      <label className="label">City</label>
                      <input className="input" value={outletForm.city} onChange={(e) => setOutletForm((f) => ({ ...f, city: e.target.value }))} />
                    </div>
                    <div>
                      <label className="label" htmlFor="outlet-pincode">Pincode</label>
                      <input id="outlet-pincode" className="input" inputMode="numeric" maxLength={6} value={outletForm.pincode} onChange={(e) => setOutletForm((f) => ({ ...f, pincode: e.target.value.replace(/\D/g, '') }))} />
                    </div>
                    <div>
                      <label className="label">Phone</label>
                      <input className="input" value={outletForm.phone} onChange={(e) => setOutletForm((f) => ({ ...f, phone: e.target.value }))} />
                    </div>
                    <div>
                      <label className="label">State</label>
                      <select className="input" value={outletForm.state} onChange={(e) => setOutletForm((f) => ({ ...f, state: e.target.value }))}>
                        <option value="">Select…</option>
                        {INDIAN_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </div>
                  </div>
                  <div className="bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 text-xs text-blue-700">
                    Your menu, photos, logo and tax settings are copied to the new outlet. After that it runs on its own: menu, prices, orders, tables and staff. You use the same login and switch between them. Each outlet has its own free month and its own plan.
                  </div>
                  <button type="submit" disabled={savingOutlet} className="btn-primary text-sm w-full">
                    {savingOutlet ? 'Creating…' : 'Create Outlet'}
                  </button>
                </form>
              )}

              {outlets.length > 0 ? (
                <div className="space-y-2">
                  {outlets.map((o) => {
                    const isCurrent = o.id === cafe?.id;
                    const isMain    = !o.parent_cafe_id;
                    return (
                      <div key={o.id} className={`flex items-center justify-between p-3 rounded-xl border ${isCurrent ? 'bg-brand-50 border-brand-200' : 'bg-white border-gray-200'}`}>
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="font-semibold text-sm text-gray-900">{o.name}</p>
                            {isMain    && <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full font-medium">Main</span>}
                            {isCurrent && <span className="text-xs bg-brand-100 text-brand-700 px-2 py-0.5 rounded-full font-medium">Active</span>}
                          </div>
                          <p className="text-xs text-gray-400 mt-0.5">/{o.slug}{o.city ? ` · ${o.city}` : ''}</p>
                        </div>
                        {!isCurrent && (
                          <button onClick={() => handleSwitch(o.id)} disabled={!!switchingId}
                            className="text-xs font-semibold text-brand-600 hover:text-brand-800 px-3 py-1.5 rounded-lg border border-brand-200 hover:bg-brand-50 transition-colors disabled:opacity-50">
                            {switchingId === o.id ? 'Switching…' : 'Switch'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-gray-400 text-center py-4">No outlets yet.</p>
              )}
            </div>
          )}

          {/* Danger Zone */}
          <DangerZone cafe={cafe} />
        </div>
      )}
      </fieldset>
    </div>
  );
}

function DangerZone({ cafe }) {
  const { logout } = useAuth();
  const [open, setOpen]               = useState(false);
  const [action, setAction]           = useState('deactivate');
  const [confirmName, setConfirmName] = useState('');
  const [busy, setBusy]               = useState(false);

  const handleConfirm = async () => {
    if (!confirmName.trim()) return;
    setBusy(true);
    try {
      await deleteCafe({ action, confirm_name: confirmName.trim() });
      toast.success(
        action === 'deactivate'
          ? 'Café deactivated. Contact support to reactivate.'
          : 'Café permanently deleted.',
        { duration: 6000 }
      );
      logout();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Action failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="card border border-red-200 bg-red-50">
        <h2 className="font-bold text-red-700 mb-1">Danger Zone</h2>
        <p className="text-sm text-red-600 mb-4">These actions are irreversible. Please be certain before proceeding.</p>
        <div className="flex flex-wrap gap-3">
          <button onClick={() => { setAction('deactivate'); setConfirmName(''); setOpen(true); }}
            className="px-4 py-2 rounded-xl border-2 border-red-300 text-red-700 text-sm font-semibold hover:bg-red-100 transition-colors">
            Deactivate Café
          </button>
          <button onClick={() => { setAction('delete'); setConfirmName(''); setOpen(true); }}
            className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold transition-colors">
            Delete Permanently
          </button>
        </div>
      </div>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6">
            <div className={`w-12 h-12 mx-auto mb-3 rounded-full flex items-center justify-center ${action === 'delete' ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'}`}>
              {action === 'delete' ? <AlertTriangle className="w-6 h-6" /> : <Lock className="w-6 h-6" />}
            </div>
            <h3 className="font-bold text-gray-900 text-lg text-center mb-1">
              {action === 'delete' ? 'Delete Café Permanently' : 'Deactivate Café'}
            </h3>
            <p className="text-sm text-gray-500 text-center mb-4">
              {action === 'delete'
                ? 'All data will be permanently erased. This cannot be undone.'
                : 'Your café will be hidden from customers.'}
            </p>
            <p className="text-xs text-gray-600 mb-1 font-medium">
              Type your café name to confirm: <span className="font-bold text-gray-900">"{cafe?.name}"</span>
            </p>
            <input type="text" className="input w-full mb-4" placeholder={cafe?.name}
              value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoFocus />
            <div className="flex gap-3">
              <button onClick={() => setOpen(false)} disabled={busy}
                className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-semibold text-gray-700 hover:bg-gray-50">
                Cancel
              </button>
              <button onClick={handleConfirm}
                disabled={busy || confirmName.trim().toLowerCase() !== cafe?.name?.trim().toLowerCase()}
                className={`flex-1 py-2.5 rounded-xl text-sm font-bold text-white disabled:opacity-40 ${
                  action === 'delete' ? 'bg-red-600 hover:bg-red-700' : 'bg-orange-500 hover:bg-orange-600'
                }`}>
                {busy ? 'Processing…' : action === 'delete' ? 'Yes, Delete' : 'Yes, Deactivate'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// Google review link → a "Rate us on Google" QR on every paid receipt
function ReviewLinkField({ cafe, updateCafe }) {
  const [url, setUrl] = useState(cafe?.google_review_url || '');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setUrl(cafe?.google_review_url || ''); }, [cafe?.google_review_url]);
  const save = async () => {
    setSaving(true);
    try {
      const { data } = await updateReviewLink(url.trim());
      updateCafe({ google_review_url: data.google_review_url });
      toast.success(data.google_review_url ? 'Review QR will print on paid receipts' : 'Review QR removed');
    } catch (err) {
      toast.error(getApiError(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="border-t border-gray-100 pt-4 space-y-2">
      <label className="label" htmlFor="google-review-url">Google review link</label>
      <input id="google-review-url" className="input" type="url" inputMode="url" value={url}
        onChange={(e) => setUrl(e.target.value)} placeholder="https://g.page/r/…/review" maxLength={300} />
      <p className="text-xs text-gray-400">
        Google Business Profile → "Ask for reviews" → copy the link. Paid receipts get a "Rate us on Google" QR.
      </p>
      <button type="button" disabled={saving || url.trim() === (cafe?.google_review_url || '')} onClick={save}
        className="btn-secondary w-full min-h-[44px]">
        {saving ? 'Saving…' : 'Save review link'}
      </button>
    </div>
  );
}

// Who delivers: the café's own riders or DineVerse riders. Two switches;
// turning one on turns the other off, so both can never be on.
function DeliveryWho({ form, setForm, updateCafe }) {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(null);
  useEffect(() => { getDeliveryMode().then(({ data }) => setInfo(data)).catch(() => {}); }, []);
  const on = (mode) => !!form.delivery_enabled && (form.delivery_mode || 'self') === mode;
  const flip = async (mode) => {
    const enable = !on(mode);
    const other = mode === 'self' ? 'dineverse' : 'self';
    if (!enable && !(await askConfirm({ title: 'Turn off delivery?', body: 'Customers will not be able to order for delivery.', action: 'Turn off' }))) return;
    if (enable && on(other) && !(await askConfirm({ title: mode === 'dineverse' ? 'Switch to DineVerse riders?' : 'Switch to your own riders?', body: 'New delivery orders will go to them from now on.', action: 'Switch', danger: false }))) return;
    setBusy(mode);
    try {
      const { data } = await setDeliveryMode(enable ? { delivery_enabled: true, delivery_mode: mode } : { delivery_enabled: false });
      const message = data.message;
      setInfo(data);
      setForm((f) => ({ ...f, delivery_enabled: data.delivery_enabled, delivery_mode: data.delivery_mode }));
      updateCafe?.({ delivery_enabled: data.delivery_enabled, delivery_mode: data.delivery_mode });
      toast.success(message || 'Saved');
    } catch (err) { toast.error(getApiError(err)); }
    finally { setBusy(null); }
  };
  const dv = info?.dineverse;
  const r = dv?.rates;
  const Row = ({ mode, Icon, title, desc, children }) => (
    <div className={`rounded-xl border p-3 ${on(mode) ? 'border-brand-500 bg-brand-50' : 'border-gray-200'}`} data-testid={`delivery-${mode}`}>
      <div className="flex items-start gap-3">
        <span className="w-9 h-9 rounded-lg bg-white border border-gray-100 text-gray-700 flex items-center justify-center flex-shrink-0"><Icon className="w-4 h-4" /></span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-gray-800">{title}</p>
          <p className="text-xs text-gray-500 mt-0.5">{desc}</p>
        </div>
        <button type="button" role="switch" aria-checked={on(mode)} aria-label={title} disabled={!!busy}
          onClick={() => flip(mode)}
          className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${on(mode) ? 'bg-brand-500' : 'bg-gray-200'}`}>
          <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${on(mode) ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>
      {children}
    </div>
  );
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-gray-800">Who delivers your orders?</p>
      <p className="text-xs text-gray-500 -mt-1">Pick one. Both off means no delivery.</p>
      <Row mode="self" Icon={Store} title="My own riders" desc="Your staff deliver. You set the delivery fee and keep it." />
      <Row mode="dineverse" Icon={BadgeCheck} title="DineVerse riders"
        desc="DineVerse finds a nearby rider for every order. No riders to hire; customers pay DineVerse's low delivery price.">
        {r && (
          <div className="mt-3 pl-12 text-xs text-gray-600 space-y-1">
            <p>Customer pays: delivery ₹{r.base_fee} up to {r.base_km} km, then ₹{r.per_km}/km · handling ₹{r.handling} · platform ₹{r.platform}. Up to {dv.radius_km} km from you.</p>
            <p>Customers pay your UPI before cooking starts. The rider's part (delivery + handling + tip) is added to your DineVerse balance; you keep the food money.</p>
            <p className={dv.riders_nearby ? 'text-green-700 font-semibold' : 'text-amber-700 font-semibold'} data-testid="dv-riders-nearby">
              {dv.riders_nearby ? `${dv.riders_nearby} DineVerse ${dv.riders_nearby === 1 ? 'rider' : 'riders'} near you` : 'No DineVerse riders near you yet'}
            </p>
            {!dv.has_upi && <p className="text-amber-700">Add your UPI ID in Tax &amp; Billing first.</p>}
            {!dv.has_location && <p className="text-amber-700">Set your café location on the map first.</p>}
          </div>
        )}
      </Row>
    </div>
  );
}
