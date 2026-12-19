import { Gift, Zap, TriangleExclamationPoint, StickyNote } from 'lucide-react';
import { compLabel, dietaryFlags } from '../../utils/kitchenFlags';

// RUSH + ALLERGY / JAIN / NO ONION-GARLIC badges for a kitchen ticket
export function KitchenBadges({ order, compact = false, hideRush = false }) {
  const flags = dietaryFlags(order);
  const rush = !!order?.rush_at && !hideRush;
  const free = compLabel(order);
  if (!rush && !flags.length && !free) return null;
  const size = compact ? 'text-[10px] px-1.5 py-0.5' : 'text-xs px-2 py-0.5';
  const icon = compact ? 'w-2.5 h-2.5 flex-shrink-0' : 'w-3 h-3 flex-shrink-0';
  return (
    <span className="flex flex-wrap gap-1" data-testid="kitchen-badges">
      {rush && <span className={`${size} inline-flex items-center gap-1 rounded font-black bg-red-600 text-white animate-pulse`}><Zap className={icon} fill="currentColor" />RUSH</span>}
      {free && <span className={`${size} inline-flex items-center gap-1 rounded font-black bg-violet-600 text-white`}><Gift className={icon} />{free}</span>}
      {flags.map((f) => (
        <span key={f.key} className={`${size} inline-flex items-center gap-1 rounded font-black bg-red-100 text-red-700 border border-red-500`}><TriangleExclamationPoint className={icon} strokeWidth={2.5} />{f.label}</span>
      ))}
    </span>
  );
}

// Order note — red when it mentions an allergy / Jain / no onion-garlic
export function KitchenNote({ order, className = '' }) {
  if (!order?.notes) return null;
  const alert = dietaryFlags({ notes: order.notes }).length > 0;
  return (
    <p className={`${className} whitespace-pre-wrap break-words font-bold ${alert ? 'bg-red-600 text-white ring-2 ring-red-300' : 'bg-yellow-300 text-gray-950'}`}>
      {alert
        ? <TriangleExclamationPoint className="inline-block w-4 h-4 mr-1.5 -mt-0.5 align-middle" strokeWidth={2.5} />
        : <StickyNote className="inline-block w-4 h-4 mr-1.5 -mt-0.5 align-middle" strokeWidth={2.5} />}
      {order.notes}
    </p>
  );
}
