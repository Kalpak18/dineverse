const logger = require('../utils/logger');

// Address → map point, using OpenStreetMap's free Nominatim search.
//
// Nominatim's rules: at most one request a second and a real User-Agent. So
// every lookup goes through one queue with a 1.1 s gap, and answers are kept
// for a day (the cart asks again each time the customer pauses typing).

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const GAP_MS = 1100;
const CACHE_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 1000;

const cache = new Map(); // query -> { at, result }
let queue = Promise.resolve();
let lastCall = 0;

function buildAddressQuery(parts = []) {
  return parts
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(', ');
}

function fromCache(query) {
  const hit = cache.get(query);
  if (!hit) return undefined;
  if (Date.now() - hit.at > CACHE_MS) { cache.delete(query); return undefined; }
  return hit.result;
}

function remember(query, result) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(query, { at: Date.now(), result });
}

async function fetchOnce(query, params) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      `${NOMINATIM}?format=json&limit=1&${params}`,
      {
        signal: controller.signal,
        headers: {
          'Accept-Language': 'en',
          'User-Agent': 'DineVerse/1.0 support@dine-verse.com',
        },
      }
    );
    if (!res.ok) return { result: null, keep: false };
    const data = await res.json();
    const first = Array.isArray(data) ? data[0] : null;
    if (!first?.lat || !first?.lon) return { result: null, keep: true };
    return {
      keep: true,
      result: {
        latitude: parseFloat(first.lat),
        longitude: parseFloat(first.lon),
        display_name: first.display_name || query,
      },
    };
  } catch (error) {
    logger.warn('Geocoding failed for "%s": %s', query, error.message);
    return { result: null, keep: false };
  } finally {
    clearTimeout(timeout);
  }
}

// Map box around a point: Nominatim then only answers with places inside it,
// so "Lane 3" can't match a Lane 3 in another part of the city
function boxAround(near) {
  if (!near || !Number.isFinite(near.lat) || !Number.isFinite(near.lng) || !(near.km > 0)) return '';
  const dLat = near.km / 111;
  const dLng = near.km / (111 * Math.max(0.2, Math.cos((near.lat * Math.PI) / 180)));
  const r = (n) => n.toFixed(4);
  return `&viewbox=${r(near.lng - dLng)},${r(near.lat + dLat)},${r(near.lng + dLng)},${r(near.lat - dLat)}&bounded=1`;
}

// One search, queued behind the others so we never go faster than Nominatim allows.
// query: free text; opts.near: { lat, lng, km } keeps answers inside that box;
// opts.postalcode: search the PIN code area instead of free text
async function lookup(query, opts = {}) {
  const params = (opts.postalcode
    ? `postalcode=${encodeURIComponent(opts.postalcode)}&countrycodes=in`
    : `q=${encodeURIComponent(query)}`) + boxAround(opts.near);
  const key = params;
  const cached = fromCache(key);
  if (cached !== undefined) return cached;

  const run = queue.then(async () => {
    const again = fromCache(key); // asked while waiting in line
    if (again !== undefined) return again;
    const wait = lastCall + GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    const { result, keep } = await fetchOnce(query || opts.postalcode, params);
    if (keep) remember(key, result); // network errors are not remembered
    return result;
  });
  queue = run.catch(() => null);
  return run;
}

async function geocodeAddress(parts = []) {
  const query = buildAddressQuery(parts);
  if (!query) return null;
  return lookup(query);
}

// A delivery address as people type it ("Flat 4, Sai Heights, Lane 3,
// Prabhat Road") is often too detailed for the map to find in one go. Try:
//   1. the full address, 2. without the landmark line,
//   3. the street address with its leading pieces dropped one at a time,
//   4. each named piece on its own ("Sai Heights", "Prabhat Road").
// Pieces with a number in them ("Flat 4", "Lane 3", "Gully 7") are never
// searched on their own or as the start of a search: there are hundreds of
// them in every city, so they'd match the wrong place.
const MAX_TRIES = 7;
const hasNumber = (p) => /\d|\b(floor|basement)\b/i.test(p); // "Ground floor" is in every city too

function deliveryQueries({ address, address2, city, zipcode, country = 'India' }) {
  const street = String(address || '').trim();
  const pieces = street.split(',').map((p) => p.trim()).filter(Boolean);
  const tail = [city, zipcode, country];

  const tries = [
    [street, address2, ...tail],
    [street, ...tail],
  ];
  for (let i = 1; i < pieces.length; i++) {
    if (!hasNumber(pieces[i])) tries.push([pieces.slice(i).join(', '), ...tail]);
  }
  for (const p of pieces) {
    if (!hasNumber(p) && p.length >= 4) tries.push([p, ...tail]);
  }

  const seen = new Set();
  const queries = [];
  for (const parts of tries) {
    const q = buildAddressQuery(parts);
    if (q && !seen.has(q)) { seen.add(q); queries.push(q); }
  }
  return queries.slice(0, MAX_TRIES);
}

// fields: { address, address2, city, zipcode }; near: { lat, lng, km } is the
// area to search in (the café and its delivery radius, with a margin).
// Returns { latitude, longitude, display_name, precision }: precision is
// 'address' (found from the street address) or 'pincode' (only the PIN code
// area was found, so the distance is approximate). null if nothing matched.
async function geocodeDeliveryAddress(fields = {}, near = null) {
  for (const q of deliveryQueries(fields)) {
    const hit = await lookup(q, { near });
    if (hit) return { ...hit, precision: 'address' };
  }
  // Last resort: the PIN code area, only for a real 6-digit Indian PIN and
  // only inside the search area (never a whole city)
  const pin = String(fields.zipcode || '').replace(/\s/g, '');
  if (/^\d{6}$/.test(pin)) {
    const hit = await lookup('', { postalcode: pin, near });
    if (hit) return { ...hit, precision: 'pincode' };
  }
  return null;
}

// Where a café or rider is based, when no pin was sent. Same steps as a delivery
// address, then the town with its PIN code. Not the PIN code alone: outside the
// cities one PIN covers many villages and its middle can be 8 km away.
// Few steps, because someone is waiting for the save (one search a second).
async function geocodeBase(fields) {
  for (const q of deliveryQueries(fields).slice(0, 4)) {
    const hit = await lookup(q);
    if (hit) return { ...hit, precision: 'address' };
  }
  const pin = String(fields.zipcode || '').replace(/\s/g, '');
  if (!fields.city || !/^\d{6}$/.test(pin)) return null;
  const hit = await lookup(buildAddressQuery([fields.city, pin, fields.country || 'India']));
  return hit ? { ...hit, precision: 'town' } : null;
}

async function geocodeCafeAddress({ address, address_line2, city, pincode, country } = {}) {
  if (!buildAddressQuery([address, address_line2, city, pincode])) return null;
  return geocodeBase({ address, address2: address_line2, city, zipcode: pincode, country: country || 'India' });
}

// One typed line, "Shop 4, Station Road, Vasind, 421601": the last named piece
// is the town, so a line that isn't found never turns into a whole city
async function geocodeTypedPlace(text) {
  const pin = (String(text || '').match(/\b\d{6}\b/) || [''])[0];
  const pieces = String(text || '').replace(pin, '').split(',').map((p) => p.trim()).filter(Boolean);
  const city = pieces.length > 1 ? pieces.pop() : '';
  return geocodeBase({ address: pieces.join(', '), city, zipcode: pin });
}

const _resetForTests = () => { cache.clear(); lastCall = 0; queue = Promise.resolve(); };

module.exports = { geocodeAddress, geocodeDeliveryAddress, geocodeCafeAddress, geocodeTypedPlace, deliveryQueries, buildAddressQuery, _resetForTests };
