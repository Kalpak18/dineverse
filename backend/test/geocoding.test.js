// Delivery address lookup: detailed addresses fall back to simpler searches
// instead of failing. No network: fetch is replaced with a fake map.
const test = require('node:test');
const assert = require('node:assert');
const geo = require('../src/services/geocodingService');

function fakeMap(known) {
  const asked = [];
  global.fetch = async (url) => {
    const sp = new URL(url).searchParams;
    const q = sp.get('q') ?? `PIN ${sp.get('postalcode')}`;
    asked.push(q);
    const hit = known[q];
    return { ok: true, json: async () => (hit ? [{ lat: String(hit[0]), lon: String(hit[1]), display_name: q }] : []) };
  };
  return asked;
}

const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; geo._resetForTests(); });

test('tries the full address, then without the landmark, then drops leading street pieces', () => {
  const qs = geo.deliveryQueries({
    address: 'Flat 4, Sai Heights, Jangali Maharaj Road', address2: 'near Balgandharva',
    city: 'Pune', zipcode: '411004',
  });
  assert.deepStrictEqual(qs, [
    'Flat 4, Sai Heights, Jangali Maharaj Road, near Balgandharva, Pune, 411004, India',
    'Flat 4, Sai Heights, Jangali Maharaj Road, Pune, 411004, India',
    'Sai Heights, Jangali Maharaj Road, Pune, 411004, India',
    'Jangali Maharaj Road, Pune, 411004, India',
    'Sai Heights, Pune, 411004, India',
  ]);
});

test('numbered pieces like "Lane 3" or "Gully 7" are never searched on their own', () => {
  const qs = geo.deliveryQueries({ address: 'Flat 9, Shree Krupa Apts, Gully 7', city: 'Pune', zipcode: '' });
  assert.ok(!qs.some((q) => q.startsWith('Gully 7')), qs.join(' | '));
  assert.ok(!qs.some((q) => q.startsWith('Flat 9,') && q !== qs[0] && q !== qs[1]));
  assert.ok(qs.includes('Shree Krupa Apts, Pune, India'));
});

test('searches stay inside the box around the café', { timeout: 15000 }, async () => {
  let url = '';
  global.fetch = async (u) => { url = u; return { ok: true, json: async () => [] }; };
  await geo.geocodeAddress(['Somewhere']);
  assert.ok(!url.includes('viewbox'));
  await geo.geocodeDeliveryAddress({ address: 'Prabhat Road', city: 'Pune' }, { lat: 18.53, lng: 73.85, km: 10 });
  const sp = new URL(url).searchParams;
  assert.equal(sp.get('bounded'), '1');
  const [w, n, e, so] = sp.get('viewbox').split(',').map(Number);
  assert.ok(w < 73.85 && e > 73.85 && n > 18.53 && so < 18.53);
});

test('a detailed street address is found by a simpler search', { timeout: 15000 }, async () => {
  const asked = fakeMap({ 'Deccan Gymkhana, Pune, 411004, India': [18.52, 73.84] });
  const r = await geo.geocodeDeliveryAddress({
    address: 'Deccan Gymkhana, Jangali Maharaj Road', city: 'Pune', zipcode: '411004',
  });
  assert.equal(r.precision, 'address');
  assert.equal(r.latitude, 18.52);
  assert.equal(asked.at(-1), 'Deccan Gymkhana, Pune, 411004, India');
});

test('falls back to the PIN code area and says the distance is approximate', { timeout: 15000 }, async () => {
  fakeMap({ 'PIN 411004': [18.515, 73.84] });
  const r = await geo.geocodeDeliveryAddress({ address: 'Flat 9, Nowhere Lane', city: 'Pune', zipcode: '411004' });
  assert.equal(r.precision, 'pincode');
});

test('no PIN fallback without a 6-digit PIN, so a whole city is never used', { timeout: 15000 }, async () => {
  const asked = fakeMap({ 'Pune, India': [18.5, 73.8] });
  const r = await geo.geocodeDeliveryAddress({ address: 'Flat 9, Nowhere Lane', city: 'Pune', zipcode: '' });
  assert.equal(r, null);
  assert.ok(!asked.includes('Pune, India'));
  assert.ok(!asked.some((q) => q.startsWith('PIN')));
});

test('answers are cached, and searches are spaced at least a second apart', { timeout: 15000 }, async () => {
  const asked = fakeMap({});
  const times = [];
  const prev = global.fetch;
  global.fetch = async (url) => { times.push(Date.now()); return prev(url); };
  await geo.geocodeAddress(['Somewhere', 'Pune']);
  await geo.geocodeAddress(['Elsewhere', 'Pune']);
  await geo.geocodeAddress(['Somewhere', 'Pune']); // cached: no new search
  assert.equal(asked.length, 2);
  assert.ok(times[1] - times[0] >= 1000, `gap was ${times[1] - times[0]} ms`);
});

test('a café address with a shop and floor is found by its street; "Ground floor" is never searched alone', { timeout: 15000 }, async () => {
  const asked = fakeMap({ 'Station Road, Vasind, 421601, India': [19.41, 73.26] });
  const r = await geo.geocodeCafeAddress({ address: 'Shop 4, Ground Floor, Station Road', address_line2: 'near Kotak Bank', city: 'Vasind', pincode: '421601' });
  assert.equal(r.latitude, 19.41);
  assert.ok(!asked.some((q) => q.startsWith('Ground Floor')), asked.join(' | '));
  assert.equal(await geo.geocodeCafeAddress({}), null);
});

test('a café address nobody can find: the town with its PIN, never the middle of the PIN area', { timeout: 15000 }, async () => {
  const asked = fakeMap({ 'Vasind, 421601, India': [19.4, 73.26], 'PIN 421601': [19.47, 73.31] });
  const r = await geo.geocodeCafeAddress({ address: 'Xqzv Plaza', city: 'Vasind', pincode: '421601' });
  assert.deepEqual([r.latitude, r.precision], [19.4, 'town']);
  assert.ok(!asked.some((q) => q.startsWith('PIN')));
});

test('a rider\'s typed line falls back to simpler searches, never to the town alone', { timeout: 15000 }, async () => {
  const asked = fakeMap({ 'Station Road, Vasind, 421601, India': [19.41, 73.26], 'Pune, India': [18.5, 73.8] });
  assert.equal((await geo.geocodeTypedPlace('Room 4, Station Road, Vasind 421601')).latitude, 19.41);
  assert.equal(await geo.geocodeTypedPlace('Nowhere Lane, Pune'), null);
  assert.ok(!asked.includes('Pune, India'));
});
