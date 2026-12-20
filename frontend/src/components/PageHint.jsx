import { useState, isValidElement } from 'react';
import { Lightbulb } from 'lucide-react';

/**
 * "How to use this page" tips.
 * First visit: one slim line (the page title stays in view on phones) with
 * "Show tips" and ×. Expanded: the full list. Dismissed: a small
 * "How it works" button that re-opens the list.
 *
 * Props:
 *   storageKey  – unique localStorage key e.g. "dv_hint_orders"
 *   title       – short page description
 *   items       – array of { icon, text } tip objects; icon is a lucide
 *                 component (preferred), a React element, or a string
 *   tip         – optional single pro-tip string shown at bottom
 */
export default function PageHint({ storageKey, title, items = [], tip }) {
  const [dismissed, setDismissed] = useState(() => !!localStorage.getItem(storageKey));
  const [expanded, setExpanded] = useState(false);

  const dismiss = () => {
    localStorage.setItem(storageKey, '1');
    setDismissed(true);
    setExpanded(false);
  };

  if (dismissed && !expanded) {
    return (
      <button
        onClick={() => setExpanded(true)}
        className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-brand-600 border border-gray-200 hover:border-brand-300 px-2.5 py-1.5 rounded-lg transition-colors"
        title="How to use this page"
      >
        <span className="font-bold">?</span> How it works
      </button>
    );
  }

  if (!expanded) {
    return (
      <div className="bg-brand-50 border border-brand-200 rounded-xl pl-3 pr-1 py-1 mb-2 flex items-center gap-2">
        <span className="w-5 h-5 rounded-full bg-brand-500 text-white text-[11px] font-bold flex items-center justify-center flex-shrink-0" aria-hidden="true">?</span>
        {/* Phones: just the page name ("Tips for Orders"), so nothing is cut off */}
        <p className="flex-1 min-w-0 text-sm text-brand-900 truncate">
          <span className="sm:hidden">Tips for {String(title).split(' — ')[0]}</span>
          <span className="hidden sm:inline">{title}</span>
        </p>
        <button
          onClick={() => setExpanded(true)}
          aria-expanded="false"
          className="flex-shrink-0 px-2.5 py-2 rounded-lg text-xs font-semibold text-brand-700 hover:bg-brand-100 whitespace-nowrap"
        >
          Show tips
        </button>
        <button
          onClick={dismiss}
          aria-label="Close tips"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-brand-400 hover:text-brand-700 hover:bg-brand-100 text-xl leading-none flex-shrink-0"
        >
          ×
        </button>
      </div>
    );
  }

  return (
    <div className="bg-brand-50 border border-brand-200 rounded-2xl px-4 py-4 mb-2">
      <div className="flex items-start justify-between gap-3 mb-3">
        <p className="text-sm font-semibold text-brand-900">{title}</p>
        <button
          onClick={dismissed ? () => setExpanded(false) : dismiss}
          aria-label="Close tips"
          className="w-8 h-8 -mt-1.5 -mr-2 rounded-lg flex items-center justify-center text-brand-400 hover:text-brand-700 hover:bg-brand-100 text-xl leading-none flex-shrink-0"
        >
          ×
        </button>
      </div>
      <ul className="space-y-1.5">
        {items.map((item, i) => (
          <li key={i} className="flex gap-2 text-sm text-brand-800">
            <HintIcon icon={item.icon} />
            <span>{item.text}</span>
          </li>
        ))}
      </ul>
      {tip && (
        <p className="mt-3 text-xs text-brand-700 bg-white/60 rounded-xl px-3 py-2 border border-brand-200 flex items-start gap-1.5">
          <Lightbulb className="w-3.5 h-3.5 mt-px flex-shrink-0 text-amber-500" />
          <span>{tip}</span>
        </p>
      )}
      {!dismissed && (
        <button
          onClick={dismiss}
          className="mt-2 -ml-2 px-2 py-2 text-xs text-brand-600 hover:text-brand-800 font-semibold rounded-lg hover:bg-brand-100"
        >
          Got it, don't show again
        </button>
      )}
    </div>
  );
}

function HintIcon({ icon: Icon }) {
  if (!Icon) return <span className="w-1.5 h-1.5 mt-2 rounded-full bg-brand-400 flex-shrink-0" aria-hidden="true" />;
  if (typeof Icon === 'string' || isValidElement(Icon)) return <span className="flex-shrink-0">{Icon}</span>;
  return <Icon className="w-4 h-4 mt-0.5 flex-shrink-0 text-brand-500" />;
}
