// The café's map pin: a saved or hand-placed pin never moves by itself, weak
// address matches ask for a check. Google Maps is replaced with a small fake.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q } = require('../support');

const fakeGoogle = () => {
  const ll = (p) => ({ lat: () => p.lat, lng: () => p.lng });
  const plain = (p) => ({ lat: typeof p.lat === 'function' ? p.lat() : p.lat, lng: typeof p.lng === 'function' ? p.lng() : p.lng });
  class Base {
    constructor() { this.h = {}; }
    addListener(n, f) { this.h[n] = f; return {}; }
  }
  class Map extends Base {
    constructor(el, o) { super(); window.fake.map = this; this.pans = 0; this.center = o.center; }
    panTo(p) { this.pans += 1; this.center = p; } setCenter(p) { this.center = p; } setZoom() {}
  }
  class Marker extends Base {
    constructor(o) { super(); window.fake.marker = this; this.pos = plain(o.position); }
    setPosition(p) { this.pos = plain(p); } getPosition() { return ll(this.pos); }
  }
  class Geocoder {
    geocode(req, cb) {
      if (req.location) {
        // The first lookup is the slowest, so its answer comes last
        const n = (window.fake.reverse += 1);
        setTimeout(() => cb([{ formatted_address: `Spot ${n}` }], 'OK'), n === 1 ? 1500 : 50);
        return;
      }
      window.fake.asked.push(req.address);
      const exact = /Gajanan Plaza/.test(req.address);
      cb([{ formatted_address: exact ? 'Gajanan Plaza, Vasind' : 'Raviraj Plaza, Vasind', partial_match: !exact,
        geometry: { location: ll(exact ? { lat: 19.4088, lng: 73.2613 } : { lat: 19.41, lng: 73.27 }), location_type: 'ROOFTOP' } }], 'OK');
    }
  }
  window.fake = { asked: [], reverse: 0 };
  window.google = { maps: { Map, Marker, Geocoder, Animation: {}, ControlPosition: {}, event: { clearInstanceListeners() {} } } };
};

async function openContact(page, c) {
  await page.addInitScript(fakeGoogle);
  await signIn(page, c.cafe.email);
  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Contact', exact: false }).first().click();
}
const pin = async (c) => { const [r] = await q('SELECT latitude::float lat, longitude::float lng FROM cafes WHERE id = $1', [c.cafe.id]); return r; };
const drag = (page, lat, lng) => page.evaluate(([a, b]) => { window.fake.marker.setPosition({ lat: a, lng: b }); window.fake.marker.h.dragend(); }, [lat, lng]);

test('saved and dragged pins stay put; a new address offers to move them', async ({ page }) => {
  const c = await seedCafe();
  await q(`UPDATE cafes SET phone = '9876543210', address = 'Gajanan Plaza', city = 'Vasind', pincode = '421601', latitude = 19.5, longitude = 73.5 WHERE id = $1`, [c.cafe.id]);
  await openContact(page, c);
  await page.getByRole('button', { name: 'Edit pin on map' }).click();
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.fake.asked)).toEqual([]);      // the saved pin was not looked up again

  // Two quick drags: the second one counts, and the map doesn't jump under the finger
  await drag(page, 19.501, 73.501);
  await drag(page, 19.502, 73.502);
  await expect(page.getByTestId('map-status')).toHaveText('Pin placed at Spot 2');
  await page.waitForTimeout(1700);
  await expect(page.getByTestId('map-status')).toHaveText('Pin placed at Spot 2');
  expect(await page.evaluate(() => [window.fake.marker.pos, window.fake.map.pans, window.fake.asked.length])).toEqual([{ lat: 19.502, lng: 73.502 }, 0, 0]);

  // Typing leaves the pin alone and offers the move instead
  await page.getByPlaceholder('Shop 4, Sunrise Complex, MG Road').fill('Shop 2, Gajanan Plaza');
  await expect(page.getByText('The address changed. The pin is still where you put it.')).toBeVisible();
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => window.fake.marker.pos.lat)).toBe(19.502);
  await page.screenshot({ path: test.info().outputPath('stale.png') });
  await page.getByRole('button', { name: 'Save Contact Info' }).click();
  await expect.poll(() => pin(c)).toEqual({ lat: 19.502, lng: 73.502 });

  await page.getByRole('button', { name: 'Move pin to this address' }).click();
  await expect(page.getByTestId('map-status')).toHaveText('Found: Gajanan Plaza, Vasind');
  expect(await page.evaluate(() => window.fake.marker.pos)).toEqual({ lat: 19.4088, lng: 73.2613 });
});

test('no pin yet: the typed address places it, and a weak match asks for a check', async ({ page }) => {
  const c = await seedCafe();
  await q(`UPDATE cafes SET phone = '9876543210', address = NULL, city = NULL, pincode = NULL, latitude = NULL, longitude = NULL WHERE id = $1`, [c.cafe.id]);
  await openContact(page, c);
  const addr = page.getByPlaceholder('Shop 4, Sunrise Complex, MG Road');
  await addr.fill('Xqzv Plaza, Shop 99');
  await page.waitForTimeout(1300);
  expect(await page.evaluate(() => window.fake.asked)).toEqual([]);      // no city yet: too early to search
  await page.getByPlaceholder('Mumbai', { exact: true }).fill('Vasind');
  await expect(page.getByTestId('map-status')).toHaveText('Closest match: Raviraj Plaza, Vasind. Drag the pin to your door.');
  await expect(page.getByText('Tap the map or drag the pin to your exact door.', { exact: false })).toBeVisible();  // map opened

  await addr.fill('Gajanan Plaza');                                      // still following the address
  await expect(page.getByTestId('map-status')).toHaveText('Found: Gajanan Plaza, Vasind');
  await page.getByRole('button', { name: 'Save Contact Info' }).click();
  await expect.poll(() => pin(c)).toEqual({ lat: 19.4088, lng: 73.2613 });
});
