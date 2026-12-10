// Spoken alerts for the counter / kitchen: "टेबल 4 से नया ऑर्डर".
// Per device (localStorage): 'off' | 'hi' | 'en'. Uses the browser's own
// speech voices — no network, no cost. If no Hindi voice is installed the
// English line is spoken instead.
import { tableName } from './tableName';

const KEY = 'dv_voice_alerts';
const MODES = ['off', 'hi', 'en'];
export const VOICE_LABEL = { off: 'Voice off', hi: 'Voice: हिंदी', en: 'Voice: English' };

export const voiceSupported = () => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';
export function voiceMode() {
  try { const v = localStorage.getItem(KEY); return MODES.includes(v) ? v : 'off'; } catch { return 'off'; }
}
export function nextVoiceMode() {
  const next = MODES[(MODES.indexOf(voiceMode()) + 1) % MODES.length];
  try { localStorage.setItem(KEY, next); } catch { /* private mode */ }
  if (next !== 'off') speak({ hi: 'आवाज़ चालू है', en: 'Voice alerts on' }, null, true);
  return next;
}

// Several screens can hear the same event — speak each one once
const spoken = new Set();

function pickVoice(lang) {
  const voices = window.speechSynthesis.getVoices() || [];
  return voices.find((v) => v.lang?.toLowerCase().replace('_', '-') === lang)
    || voices.find((v) => v.lang?.toLowerCase().startsWith(lang.slice(0, 2)));
}

export function speak(lines, key = null, force = false) {
  const mode = voiceMode();
  if ((!force && mode === 'off') || !voiceSupported()) return;
  if (key) {
    if (spoken.has(key)) return;
    spoken.add(key);
    if (spoken.size > 300) spoken.clear();
  }
  try {
    let lang = mode === 'en' ? 'en-in' : 'hi-in';
    let voice = pickVoice(lang);
    let text = mode === 'en' ? lines.en : lines.hi;
    if (mode !== 'en' && !voice) { lang = 'en-in'; voice = pickVoice(lang); text = lines.en; }
    const u = new window.SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = voice?.lang || (lang === 'hi-in' ? 'hi-IN' : 'en-IN');
    u.rate = 0.95;
    window.speechSynthesis.speak(u);
  } catch { /* speech is a nice-to-have */ }
}

const placeHi = (o) => (o.order_type === 'dine-in' || !o.order_type) && o.table_number
  ? `टेबल ${String(tableName(o.table_number)).replace(/^Table\s*/i, '')}`
  : `टोकन ${o.daily_order_number ?? ''}`;
const placeEn = (o) => (o.order_type === 'dine-in' || !o.order_type) && o.table_number
  ? tableName(o.table_number)
  : `token ${o.daily_order_number ?? ''}`;

export function announceNewOrder(o) {
  if (!o?.id) return;
  const takeaway = o.order_type === 'takeaway';
  const delivery = o.order_type === 'delivery';
  speak({
    hi: delivery ? 'नया डिलीवरी ऑर्डर' : takeaway ? `नया टेकअवे ऑर्डर, ${placeHi(o)}` : `${placeHi(o)} से नया ऑर्डर`,
    en: delivery ? 'New delivery order' : takeaway ? `New takeaway order, ${placeEn(o)}` : `New order from ${placeEn(o)}`,
  }, `order:${o.id}`);
}

export function announceRequest(r) {
  if (!r?.id) return;
  const amt = Math.round(Number(r.amount) || 0);
  const lines = r.type === 'paid'
    ? { hi: `${placeHi(r)} ने ${amt} रुपये यूपीआई से भेजे, कृपया जांचें`, en: `${placeEn(r)} says paid ${amt} rupees by UPI, please check` }
    : r.type === 'bill'
      ? { hi: `${placeHi(r)} बिल मांग रहे हैं`, en: `${placeEn(r)} is asking for the bill` }
      : { hi: `${placeHi(r)} वेटर बुला रहे हैं`, en: `${placeEn(r)} is calling a waiter` };
  speak(lines, `req:${r.id}:${r.utr || ''}`);
}
