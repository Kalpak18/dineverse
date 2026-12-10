// Demo mode: asks the server for a sample order every 20 s while on.
// One runner per browser tab (module singleton) so moving between Orders and
// Kitchen doesn't start a second one; the server also allows only one demo
// order per 15 s per café, so several devices running it can't flood.
import { demoTick } from '../services/api';

const KEY = 'dv_demo_on';
let timer = null;
const listeners = new Set();

export const demoOn = () => { try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; } };
const notify = () => listeners.forEach((fn) => fn(demoOn()));
export function onDemoChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

async function tick() {
  try {
    await demoTick();
  } catch (err) {
    // Menu has nothing simple to order / not allowed: stop instead of retrying forever
    if ([400, 403].includes(err?.response?.status)) {
      stopDemo();
      onError?.(err);
    }
  }
}
let onError = null;

export function startDemo(errorHandler) {
  onError = errorHandler || null;
  try { sessionStorage.setItem(KEY, '1'); } catch { /* ignore */ }
  if (!timer) {
    tick();
    timer = setInterval(tick, 20000);
  }
  notify();
}

export function stopDemo() {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
  if (timer) { clearInterval(timer); timer = null; }
  notify();
}

// Resume after a page reload in the same tab
export function resumeDemo(errorHandler) {
  if (demoOn() && !timer) startDemo(errorHandler);
}
