import { X } from 'lucide-react';

// Bottom sheet on phones, centred dialog on larger screens
export default function Sheet({ title, sub, onClose, children, wide = false }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className={`bg-white w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'} rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[90dvh] flex flex-col`}
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="flex items-start justify-between gap-3 px-5 py-3.5 border-b border-gray-100">
          <div className="min-w-0">
            <h2 className="font-bold text-lg text-gray-900 truncate">{title}</h2>
            {sub && <p className="text-xs text-gray-500">{sub}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 -m-2 text-gray-400 hover:text-gray-700">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
