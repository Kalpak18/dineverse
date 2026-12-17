import axios from 'axios';
import api from './api';
import { withCookies } from '../utils/session';
import { Banknote, Monitor, Printer, Puzzle, QrCode, Smartphone, Tag, Volume2 } from 'lucide-react';

// ─── Owner / manager ──────────────────────────────────────────
export const getAccessories = () => api.get('/accessories');

// ─── Platform admin (admin token, same as services/api.js adminApi) ──
const adminApi = withCookies(axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  timeout: 15000,
}));
adminApi.interceptors.request.use((config) => {
  const token = localStorage.getItem('dineverse_admin_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
adminApi.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      localStorage.removeItem('dineverse_admin_token');
      window.dispatchEvent(new Event('admin:logout'));
    }
    return Promise.reject(err);
  }
);

export const adminGetAccessories   = () => adminApi.get('/accessories/admin');
export const adminCreateAccessory  = (data) => adminApi.post('/accessories/admin', data);
export const adminUpdateAccessory  = (id, data) => adminApi.patch(`/accessories/admin/${id}`, data);
export const adminDeleteAccessory  = (id) => adminApi.delete(`/accessories/admin/${id}`);

// ─── Shared display helpers ───────────────────────────────────
export const CATEGORY_LABELS = {
  printer: 'Receipt printers',
  soundbox: 'UPI soundbox',
  drawer: 'Cash drawer',
  display: 'Kitchen display',
  qr_stand: 'Table QR stands',
  pos: 'Android POS',
  label_printer: 'Label printers',
  other: 'Other',
};
// Category → lucide icon component. Render as <Icon className="…" />.
export const CATEGORY_ICONS = {
  printer: Printer, soundbox: Volume2, drawer: Banknote, display: Monitor, qr_stand: QrCode, pos: Smartphone, label_printer: Tag, other: Puzzle,
};
export const CONNECTION_LABELS = {
  bluetooth: 'Bluetooth',
  usb: 'USB',
  serial: 'Bluetooth classic / serial',
  network: 'LAN / Wi-Fi (RawBT app)',
  upi: 'your UPI ID',
  display: 'the Kitchen screen in Chrome',
  none: '',
};

// The app's Content-Security-Policy only allows images from our own storage
// (S3) — anything else would be blocked, so those show the category icon.
export function imageAllowed(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname.endsWith('.amazonaws.com');
  } catch { return false; }
}
