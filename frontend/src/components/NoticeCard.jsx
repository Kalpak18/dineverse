import { ChevronRight, X } from 'lucide-react';

/** One on-screen notification, sliding in from the right. */
export default function NoticeCard({ icon: Icon, color = 'bg-orange-500', label, title, body, hint, seconds, onOpen, onClose }) {
  return (
    <div role="status" className="w-[22rem] max-w-[calc(100vw-1.5rem)] rounded-2xl bg-white shadow-2xl border border-gray-200 overflow-hidden pointer-events-auto notice-in">
      <div className="flex items-stretch">
        <button type="button" onClick={onOpen} className="flex-1 min-w-0 flex items-start gap-3 p-3.5 text-left">
          <span className={`w-10 h-10 rounded-xl ${color} text-white flex items-center justify-center flex-shrink-0`}><Icon className="w-5 h-5" aria-hidden="true" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-bold uppercase tracking-wide text-gray-500">{label}</span>
            <span className="block text-sm font-semibold text-gray-900 leading-snug break-words">{title}</span>
            {body && <span className="block text-xs text-gray-600 mt-0.5 break-words">{body}</span>}
            {hint && <span className="block text-xs font-semibold text-brand-600 mt-1">{hint} <ChevronRight className="inline-block w-3.5 h-3.5 align-[-2px]" aria-hidden="true" /></span>}
          </span>
        </button>
        <button type="button" onClick={onClose} aria-label="Dismiss" className="w-11 min-h-[44px] flex items-start justify-center pt-3.5 text-gray-400 hover:text-gray-700 flex-shrink-0"><X className="w-4 h-4" /></button>
      </div>
      {seconds && <div className="h-1 bg-gray-100"><div className={`h-full ${color}`} style={{ animation: `noticeDrain ${seconds}s linear forwards` }} /></div>}
    </div>
  );
}
