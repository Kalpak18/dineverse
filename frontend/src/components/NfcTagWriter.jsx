import { useState, useRef, useEffect } from 'react';
import toast from 'react-hot-toast';
import { Nfc, Copy, Check } from 'lucide-react';

// Tap-to-order: an NFC sticker on the table holds the same link as the QR, so
// a customer taps their phone on it and the café's menu opens for that table.
// Phones read such tags without any app (iPhone XS and newer, Android with NFC
// on). Writing the tag works straight from this page in Chrome on Android
// (Web NFC); anywhere else the owner copies the link into a free tag-writing app.
const canWrite = typeof window !== 'undefined' && 'NDEFReader' in window;

export default function NfcTagWriter({ url, label }) {
  const [state, setState] = useState('idle'); // idle | waiting | done
  const [copied, setCopied] = useState(false);
  const abortRef = useRef(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const write = async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setState('waiting');
    try {
      // eslint-disable-next-line no-undef
      const ndef = new NDEFReader();
      await ndef.write({ records: [{ recordType: 'url', data: url }] }, { signal: ctrl.signal, overwrite: true });
      setState('done');
      toast.success(`NFC tag ready for ${label}`);
    } catch (err) {
      setState('idle');
      if (err?.name === 'AbortError') return;
      toast.error(err?.name === 'NotAllowedError'
        ? 'Allow NFC for this site, and turn NFC on in the phone settings'
        : 'Could not write the tag. Hold it still on the back of the phone and try again');
    }
  };

  const cancel = () => { abortRef.current?.abort(); setState('idle'); };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { toast.error('Could not copy. Select the link above and copy it'); }
  };

  return (
    <div className="rounded-xl border border-gray-200 p-3 text-left space-y-2" data-testid="nfc-writer">
      <p className="text-sm font-semibold text-gray-800 flex items-center gap-1.5">
        <Nfc className="w-4 h-4 text-brand-600" aria-hidden="true" />Tap to order (NFC)
      </p>
      <p className="text-xs text-gray-500">
        Stick an NFC tag on the table. Customers tap their phone on it and the menu opens for {label}, just like scanning the QR.
      </p>
      {canWrite ? (
        state === 'waiting' ? (
          <div className="flex items-center gap-2">
            <p className="flex-1 text-xs font-medium text-brand-700 animate-pulse">Hold the tag on the back of this phone…</p>
            <button onClick={cancel} className="text-xs text-gray-500 underline min-h-[36px]">Stop</button>
          </div>
        ) : (
          <button onClick={write} className="w-full min-h-[44px] rounded-xl bg-gray-900 hover:bg-gray-800 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5">
            {state === 'done' ? <><Check className="w-4 h-4" />Written. Write another tag</> : <><Nfc className="w-4 h-4" />Write to NFC tag</>}
          </button>
        )
      ) : (
        <>
          <button onClick={copy} className="w-full min-h-[44px] rounded-xl border border-gray-200 text-gray-800 text-sm font-semibold hover:bg-gray-50 inline-flex items-center justify-center gap-1.5">
            {copied ? <><Check className="w-4 h-4" />Link copied</> : <><Copy className="w-4 h-4" />Copy link for the NFC tag</>}
          </button>
          <p className="text-[11px] text-gray-400">
            To write it from here, open this page in Chrome on an Android phone. Or paste the link into a free app such as NFC Tools and write it as a URL.
          </p>
        </>
      )}
    </div>
  );
}
