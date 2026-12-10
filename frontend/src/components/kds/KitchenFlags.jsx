import { dietaryFlags } from '../../utils/kitchenFlags';

// ⚡ RUSH + ALLERGY / JAIN / NO ONION-GARLIC badges for a kitchen ticket
export function KitchenBadges({ order, compact = false, hideRush = false }) {
  const flags = dietaryFlags(order);
  const rush = !!order?.rush_at && !hideRush;
  if (!rush && !flags.length) return null;
  const size = compact ? 'text-[10px] px-1.5 py-0.5' : 'text-xs px-2 py-0.5';
  return (
    <span className="flex flex-wrap gap-1" data-testid="kitchen-badges">
      {rush && <span className={`${size} rounded font-black bg-red-600 text-white animate-pulse`}>⚡ RUSH</span>}
      {flags.map((f) => (
        <span key={f.key} className={`${size} rounded font-black bg-red-100 text-red-700 border border-red-500`}>⚠ {f.label}</span>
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
      {alert ? '⚠ ' : '📝 '}{order.notes}
    </p>
  );
}
