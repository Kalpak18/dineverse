import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Settings, Printer, MessageCircle, Share2 } from 'lucide-react';
import { PRINT_EVENT, printNow, setPreviewMounted } from '../utils/printWindow';
import { encodeReceipt } from '../utils/escpos';
import { getPrinter, sendToPrinter, PRINTER_METHODS } from '../utils/printers';
import PrinterSetup from './PrinterSetup';

// In-app preview for bills, KOTs and serving slips (like Petpooja / Toast):
// staff see the document inside the app and choose Print, WhatsApp, Share or
// Close. The phone's Back button closes the preview and stays in the app.
export default function PrintPreview() {
  const [doc, setDoc] = useState(null); // { html, title, share, receipt }
  const [printing, setPrinting] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [printer, setPrinter] = useState(getPrinter);
  const pushed = useRef(false);
  // Customer's WhatsApp number: filled from the order, staff can type or fix it
  const [waPhone, setWaPhone] = useState('');
  useEffect(() => { setWaPhone(doc?.share?.phone || ''); }, [doc]);

  useEffect(() => {
    setPreviewMounted(true);
    const open = (e) => setDoc(e.detail);
    window.addEventListener(PRINT_EVENT, open);
    return () => { setPreviewMounted(false); window.removeEventListener(PRINT_EVENT, open); };
  }, []);

  // While the preview is up, sheets underneath (e.g. the billing sheet it was
  // opened from) step out of sight so nothing peeks around or overlaps it;
  // they come back as they were when the preview closes (index.css)
  useEffect(() => {
    if (!doc) return undefined;
    document.body.classList.add('dv-preview-open');
    return () => document.body.classList.remove('dv-preview-open');
  }, [doc]);

  // Back button / gesture closes the preview instead of leaving the page
  useEffect(() => {
    if (!doc) return undefined;
    if (!pushed.current) {
      window.history.pushState({ dvPrintPreview: true }, '');
      pushed.current = true;
    }
    const onPop = () => { pushed.current = false; setDoc(null); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('keydown', onKey); };
  }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    if (pushed.current) { pushed.current = false; window.history.back(); } // popstate clears it
    setDoc(null);
  };

  // Print: straight to this device's receipt printer when one is set up,
  // otherwise (or if it fails) the device's print screen
  const print = async () => {
    const cfg = getPrinter();
    if (cfg.method === 'system' || !doc.receipt) { printNow(doc.html); return; }
    setPrinting(true);
    try {
      await sendToPrinter(encodeReceipt(doc.receipt, cfg), { choose: true });
      toast.success('Sent to the printer');
    } catch (err) {
      toast((t) => (
        <span className="flex items-center gap-3">
          Printer: {err?.message || 'not reachable'}
          <button type="button" className="min-h-[36px] px-3 rounded-lg bg-gray-900 text-white text-sm font-bold"
            onClick={() => { toast.dismiss(t.id); printNow(doc.html); }}>Use print screen</button>
        </span>
      ), { duration: 8000 });
    } finally {
      setPrinting(false);
    }
  };
  const methodLabel = PRINTER_METHODS.find((m) => m.id === printer.method)?.label || 'Device print screen';

  if (!doc) return null;

  const waNumber = whatsappNumber(waPhone);
  // With a number WhatsApp opens that customer's chat, message ready to send
  const waLink = doc.share?.text && `https://wa.me/${waNumber}?text=${encodeURIComponent(doc.share.text)}`;
  const canShare = !!doc.share?.text && typeof navigator.share === 'function';

  // Compact, receipt-sized sheet: header · the paper (the only part that
  // scrolls, sized to the document so nothing is cut off) · one row of actions.
  // Phones: bottom sheet; tablets/desktop: small centred card.
  return (
    <div data-print-preview="" className="fixed inset-0 z-[9990] flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
      role="dialog" aria-modal="true" aria-label={`${doc.title} preview`}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="bg-white w-full sm:w-[380px] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col max-h-[88dvh] sm:max-h-[min(86vh,760px)] overflow-hidden">
        <div className="flex items-center gap-2 pl-4 pr-1 py-1.5 border-b border-gray-100 flex-shrink-0">
          <div className="min-w-0 flex-1">
            <h2 className="font-bold text-gray-900 leading-tight">{doc.title}</h2>
            <p className="text-[11px] text-gray-500 truncate">
              Printer: {methodLabel}{printer.method !== 'system' ? ` · ${printer.width} mm` : ''}
            </p>
          </div>
          <button type="button" onClick={() => setSetupOpen(true)} aria-label="Printer setup" title="Printer setup"
            className="min-w-[44px] min-h-[44px] rounded-xl text-gray-600 hover:bg-gray-100 inline-flex items-center justify-center"><Settings className="w-5 h-5" /></button>
          <button type="button" onClick={close} aria-label="Close" title="Close"
            className="min-w-[44px] min-h-[44px] rounded-xl text-2xl leading-none text-gray-500 hover:bg-gray-100">×</button>
        </div>

        {/* The document exactly as it will print; sandboxed (scripts never run) */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-gray-100 px-3 py-3">
          <PaperFrame title={`${doc.title} document`} html={doc.html} />
        </div>

        {doc.share?.text && (
          <label className="flex-shrink-0 border-t border-gray-100 px-3 pt-2.5 flex items-center gap-2 text-xs font-semibold text-gray-600">
            <MessageCircle className="w-4 h-4 text-green-600 flex-shrink-0" />
            <span className="flex-shrink-0">Customer WhatsApp</span>
            <input type="tel" inputMode="tel" autoComplete="off" value={waPhone} onChange={(e) => setWaPhone(e.target.value)}
              placeholder="10-digit mobile number" aria-label="Customer WhatsApp number"
              className={`min-w-0 flex-1 min-h-[40px] rounded-lg border px-2.5 text-sm font-medium text-gray-900 ${
                waPhone && !waNumber ? 'border-red-300' : 'border-gray-200'}`} />
          </label>
        )}
        <div className={`flex-shrink-0 ${doc.share?.text ? '' : 'border-t border-gray-100 '}p-3 flex gap-2`} style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}>
          <button type="button" onClick={print} disabled={printing}
            className="flex-1 min-h-[48px] rounded-xl bg-gray-900 text-white font-bold disabled:opacity-60 inline-flex items-center justify-center gap-2">
            {printing ? 'Printing…' : <><Printer className="w-4 h-4" />Print</>}
          </button>
          {waLink && (
            <a href={waLink} target="_blank" rel="noopener noreferrer" aria-label="WhatsApp" title="Send on WhatsApp"
              className="min-h-[48px] px-3 rounded-xl bg-green-600 text-white text-sm font-semibold flex items-center justify-center gap-1.5">
              <MessageCircle className="w-4 h-4" />WhatsApp
            </a>
          )}
          {canShare && (
            <button type="button" onClick={() => navigator.share({ title: doc.title, text: doc.share.text }).catch(() => {})}
              aria-label="Share" title="Share"
              className="min-h-[48px] min-w-[48px] rounded-xl border border-gray-300 text-gray-700 inline-flex items-center justify-center"><Share2 className="w-5 h-5" /></button>
          )}
        </div>
      </div>
      {setupOpen && <PrinterSetup onClose={() => { setSetupOpen(false); setPrinter(getPrinter()); }} />}
    </div>
  );
}

// The printed document at paper width, grown to its full height (no inner
// scrollbar, nothing cut off). allow-same-origin only lets us measure it —
// without allow-scripts nothing in the document can run.
function PaperFrame({ title, html }) {
  const ref = useRef(null);
  const [height, setHeight] = useState(480);
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return undefined;
    let ro;
    const fit = () => {
      const body = frame.contentDocument?.body;
      if (!body) return;
      setHeight(Math.ceil(Math.max(body.scrollHeight, frame.contentDocument.documentElement.scrollHeight)) + 2);
      if (!ro && typeof ResizeObserver === 'function') { ro = new ResizeObserver(fit); ro.observe(body); }
    };
    frame.addEventListener('load', fit);
    fit();
    return () => { frame.removeEventListener('load', fit); ro?.disconnect(); };
  }, [html]);
  return (
    <iframe ref={ref} title={title} sandbox="allow-same-origin" srcDoc={html} scrolling="no"
      style={{ height }}
      className="block mx-auto bg-white shadow-sm rounded-sm w-[318px] max-w-full border-0" />
  );
}

// A number WhatsApp's link understands (country code, digits only), or ''
// when it isn't a full number — then WhatsApp asks whom to send it to.
export function whatsappNumber(raw) {
  let d = String(raw || '').replace(/\D/g, '').replace(/^0+/, '');
  if (d.length === 10) d = `91${d}`;            // Indian mobile without +91
  return d.length >= 11 && d.length <= 15 ? d : '';
}
