import { Star } from 'lucide-react';

// Rating colour like food apps: green for good, amber for middling, red for poor
export function ratingTone(v) {
  if (v == null) return 'bg-gray-100 text-gray-600';
  if (v >= 4) return 'bg-emerald-600 text-white';
  if (v >= 3) return 'bg-amber-500 text-white';
  return 'bg-red-500 text-white';
}

// "4.3 ★" pill, or "New" when there are no ratings yet
export default function RatingPill({ value, count, size = 'sm', className = '' }) {
  const v = value != null && Number(count) > 0 ? Number(value) : null;
  const sz = size === 'lg' ? 'text-sm px-2 py-1 gap-1' : 'text-xs px-1.5 py-0.5 gap-0.5';
  return (
    <span data-testid="rating-pill" className={`inline-flex items-center rounded-md font-bold leading-none ${sz} ${ratingTone(v)} ${className}`}>
      {v == null ? 'New' : <>{v.toFixed(1)}<Star className={size === 'lg' ? 'w-3.5 h-3.5' : 'w-3 h-3'} fill="currentColor" strokeWidth={0} /></>}
    </span>
  );
}

export function Stars({ value, className = 'w-3.5 h-3.5' }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${value} out of 5`}>
      {[1, 2, 3, 4, 5].map((s) => (
        <Star key={s} className={`${className} ${s <= Math.round(value) ? 'text-amber-400' : 'text-gray-200'}`} fill="currentColor" strokeWidth={0} />
      ))}
    </span>
  );
}
