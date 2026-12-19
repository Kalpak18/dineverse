import { useEffect, useState } from 'react';
import { CloudUpload, TriangleExclamationPoint, X } from 'lucide-react';
import { failedOps, clearFailed } from '../utils/offlineBilling';

// What this counter kept while offline: how many changes are still waiting
// to reach the server, and any the server refused (shown to the manager,
// never dropped silently).
export default function OfflineSyncBar({ cafeId, waiting, offline, onRetry }) {
  const [failed, setFailed] = useState(() => (cafeId ? failedOps(cafeId) : []));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!cafeId) return undefined;
    const update = () => setFailed(failedOps(cafeId));
    update();
    window.addEventListener('dv:offline-changed', update);
    return () => window.removeEventListener('dv:offline-changed', update);
  }, [cafeId]);

  return (
    <>
      {waiting > 0 && (
        <div role="status" aria-label="Offline sync"
          className={`rounded-xl px-4 py-2 flex items-center justify-between gap-3 text-sm font-bold ${offline ? 'bg-red-600 text-white' : 'bg-amber-100 text-amber-900'}`}>
          <span className="flex items-start gap-2">
            <CloudUpload className="w-4 h-4 flex-shrink-0 mt-0.5" />
            {offline
              ? `Offline — keep billing. ${waiting} change${waiting === 1 ? '' : 's'} saved on this device, will sync when the internet is back.`
              : `Syncing ${waiting} offline change${waiting === 1 ? '' : 's'}…`}
          </span>
          <button type="button" onClick={onRetry} className={`min-h-[40px] px-3 rounded-lg flex-shrink-0 ${offline ? 'bg-white/20' : 'bg-amber-200'}`}>Sync now</button>
        </div>
      )}
      {failed.length > 0 && (
        <div role="alert" className="rounded-xl bg-orange-50 border border-orange-300 text-orange-900 px-4 py-2 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-start gap-2 font-bold">
              <TriangleExclamationPoint className="w-4 h-4 flex-shrink-0 mt-0.5" />
              {failed.length} offline change{failed.length === 1 ? '' : 's'} could not be saved — check {failed.length === 1 ? 'it' : 'them'} by hand
            </span>
            <button type="button" onClick={() => setOpen((v) => !v)} className="min-h-[40px] px-3 rounded-lg bg-orange-100 font-semibold flex-shrink-0">{open ? 'Hide' : 'Show'}</button>
          </div>
          {open && (
            <ul className="mt-2 space-y-1.5">
              {failed.map((f, i) => (
                <li key={i} className="bg-white rounded-lg px-3 py-2 text-xs">
                  <b>{f.kind === 'pay' ? 'Payment' : f.kind === 'add' ? 'Added items' : 'Order'}</b>
                  {f.body?.items ? ` · ${f.body.items.reduce((n, it) => n + it.quantity, 0)} item(s)` : ''}
                  {f.mode ? ` · ${f.mode}` : ''} · {new Date(f.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                  <span className="block text-orange-700">{f.error}</span>
                </li>
              ))}
              <li>
                <button type="button" onClick={() => { clearFailed(cafeId); setOpen(false); }}
                  className="min-h-[40px] px-3 rounded-lg bg-orange-600 text-white font-semibold inline-flex items-center gap-1.5">
                  <X className="w-4 h-4" />Done, I've handled these
                </button>
              </li>
            </ul>
          )}
        </div>
      )}
    </>
  );
}
