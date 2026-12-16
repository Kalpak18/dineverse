// Generates the three Play Store (Trusted Web Activity) projects from the live web manifests.
const path = require('path');
const fs = require('fs');
const { TwaManifest, TwaGenerator, ConsoleLog } = require('@bubblewrap/core');

const KEY = path.join(process.env.HOME, 'dineverse-android/keys/dineverse-upload.jks');
const APPS = [
  { dir: 'customer', id: 'com.dineverse.customer', url: 'https://www.dine-verse.com/site.webmanifest',
    name: 'DineVerse', launcher: 'DineVerse', theme: '#f97316', location: true, orientation: 'portrait' },
  { dir: 'business', id: 'com.dineverse.business', url: 'https://business.dine-verse.com/business.webmanifest',
    name: 'DineVerse Business', launcher: 'DV Business', theme: '#111827', location: false, orientation: 'default' },
  { dir: 'rider', id: 'com.dineverse.rider', url: 'https://rider.dine-verse.com/rider.webmanifest',
    name: 'DineVerse Rider', launcher: 'DV Rider', theme: '#f97316', location: true, orientation: 'portrait' },
];

(async () => {
  for (const a of APPS) {
    const dir = path.join(process.env.HOME, 'dineverse-android', a.dir);
    fs.mkdirSync(dir, { recursive: true });
    const m = await TwaManifest.fromWebManifest(a.url);
    Object.assign(m, {
      packageId: a.id,
      name: a.name,
      launcherName: a.launcher,
      themeColor: m.themeColor.constructor.fromString ? m.themeColor.constructor.fromString(a.theme) : m.themeColor,
      enableNotifications: true,          // new-order / order-status notifications show as this app
      signingKey: { path: KEY, alias: 'dineverse-upload' },
      appVersionName: '1.0.0',
      appVersionCode: 1,
      orientation: a.orientation,
      fallbackType: 'customtabs',
      minSdkVersion: 24,
    });
    m.features = a.location ? { locationDelegation: { enabled: true } } : {};
    await m.saveToFile(path.join(dir, 'twa-manifest.json'));
    await new TwaGenerator().createTwaProject(dir, m, new ConsoleLog('gen'));
    console.log(`${a.name}: project ready in ${dir} (start ${m.startUrl})`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
