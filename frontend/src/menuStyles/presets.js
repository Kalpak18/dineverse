// Customer-menu looks a café can pick (Profile → Menu design).
// Keep the ids in step with MENU_PRESETS in backend cafeController.js.
//
// Each preset is a full set of design tokens, applied as CSS variables
// (see index.css → .menu-theme / .m-*). Fonts load from Google Fonts only
// when a menu that uses them is opened.

export const MENU_LAYOUTS = [
  { id: 'list', name: 'Photo list', hint: 'Dish details with a photo on the side' },
  { id: 'grid', name: 'Photo grid', hint: 'Big photos, two per row' },
  { id: 'card', name: 'Menu card', hint: 'Elegant text menu, like a printed card' },
];

const INTER = "'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const DM_SANS = "'DM Sans', ui-sans-serif, system-ui, -apple-system, sans-serif";

export const MENU_PRESETS = {
  classic: {
    name: 'Classic',
    vibe: 'Bright and familiar, like the delivery apps',
    fonts: ['Inter:wght@400;500;600;700;800'],
    layout: 'list',
    header: 'card',
    tabs: 'pill',
    emoji: true,
    dark: false,
    tokens: {
      bg: '#f6f6f7', surface: '#ffffff', text: '#111827', muted: '#6b7280', line: '#eceef1',
      accent: '#ea580c', chip: '#ffffff', cart: '#ea580c', onCart: '#ffffff', // cart bar in the brand orange, not green
      radius: '18px', radiusSm: '12px',
      fontBody: INTER, fontDisplay: INTER, displayWeight: '800', displayStyle: 'normal', displayTracking: '-0.01em',
      itemWeight: '700', sectionCase: 'none', sectionTracking: '-0.01em',
    },
  },
  minimal: {
    name: 'Minimal',
    vibe: 'Black on white, lots of space — specialty coffee',
    fonts: ['Inter:wght@400;500;600;700'],
    layout: 'grid',
    header: 'hero',
    tabs: 'underline',
    emoji: false,
    dark: false,
    tokens: {
      bg: '#ffffff', surface: '#ffffff', text: '#0a0a0a', muted: '#737373', line: '#ececec',
      accent: '#0a0a0a', chip: '#f4f4f4', cart: '#0a0a0a', onCart: '#ffffff',
      radius: '10px', radiusSm: '8px',
      fontBody: INTER, fontDisplay: INTER, displayWeight: '600', displayStyle: 'normal', displayTracking: '-0.03em',
      itemWeight: '500', sectionCase: 'uppercase', sectionTracking: '0.14em',
    },
  },
  paper: {
    name: 'Paper',
    vibe: 'Cream paper and serif type — a printed menu card',
    fonts: ['Fraunces:ital,opsz,wght@0,9..144,500;0,9..144,600;1,9..144,400', 'DM+Sans:wght@400;500;700'],
    layout: 'card',
    header: 'hero',
    tabs: 'underline',
    emoji: false,
    dark: false,
    tokens: {
      bg: '#f4eee2', surface: '#fbf7ee', text: '#2b2118', muted: '#7a6a58', line: '#e2d8c6',
      accent: '#8a3b12', chip: 'transparent', cart: '#2b2118', onCart: '#fbf7ee',
      radius: '6px', radiusSm: '4px',
      fontBody: DM_SANS, fontDisplay: "'Fraunces', Georgia, serif", displayWeight: '600', displayStyle: 'normal', displayTracking: '-0.01em',
      itemWeight: '600', sectionCase: 'none', sectionTracking: '0',
    },
  },
  noir: {
    name: 'Noir',
    vibe: 'Dark and gold — bars, fine dining, night cafés',
    fonts: ['Cormorant+Garamond:ital,wght@0,500;0,600;0,700;1,500', 'Inter:wght@400;500;600'],
    layout: 'card',
    header: 'hero',
    tabs: 'underline',
    emoji: false,
    dark: true,
    tokens: {
      bg: '#0f0f10', surface: '#18181a', text: '#f3efe6', muted: '#a39e93', line: '#2c2c2f',
      accent: '#c9a66b', chip: 'transparent', cart: '#c9a66b', onCart: '#141414',
      radius: '4px', radiusSm: '3px',
      fontBody: INTER, fontDisplay: "'Cormorant Garamond', Georgia, serif", displayWeight: '600', displayStyle: 'normal', displayTracking: '0.01em',
      itemWeight: '600', sectionCase: 'uppercase', sectionTracking: '0.2em',
    },
  },
  pastel: {
    name: 'Pastel',
    vibe: 'Soft and sweet — bakeries, desserts, brunch',
    fonts: ['DM+Serif+Display:ital@0;1', 'Quicksand:wght@500;600;700'],
    layout: 'grid',
    header: 'hero',
    tabs: 'pill',
    emoji: false,
    dark: false,
    tokens: {
      bg: '#fdf2f0', surface: '#ffffff', text: '#3b2a33', muted: '#94808a', line: '#f3dfdd',
      accent: '#d9627e', chip: '#ffffff', cart: '#d9627e', onCart: '#ffffff',
      radius: '24px', radiusSm: '16px',
      fontBody: "'Quicksand', ui-rounded, system-ui, sans-serif", fontDisplay: "'DM Serif Display', Georgia, serif", displayWeight: '400', displayStyle: 'normal', displayTracking: '0',
      itemWeight: '400', sectionCase: 'none', sectionTracking: '0',
    },
  },
  sage: {
    name: 'Sage',
    vibe: 'Calm greens — matcha bars, healthy cafés',
    fonts: ['Outfit:wght@400;500;600;700'],
    layout: 'list',
    header: 'hero',
    tabs: 'pill',
    emoji: false,
    dark: false,
    tokens: {
      bg: '#f2f4ee', surface: '#ffffff', text: '#1f2a1f', muted: '#6b7a6b', line: '#e0e6d8',
      accent: '#4f6f52', chip: '#e6ecdf', cart: '#3f5a42', onCart: '#ffffff',
      radius: '16px', radiusSm: '12px',
      fontBody: "'Outfit', ui-sans-serif, system-ui, sans-serif", fontDisplay: "'Outfit', ui-sans-serif, system-ui, sans-serif", displayWeight: '600', displayStyle: 'normal', displayTracking: '-0.02em',
      itemWeight: '600', sectionCase: 'none', sectionTracking: '-0.01em',
    },
  },
  terracotta: {
    name: 'Terracotta',
    vibe: 'Warm clay and italics — earthy, artisanal',
    fonts: ['Instrument+Serif:ital@0;1', 'DM+Sans:wght@400;500;700'],
    layout: 'list',
    header: 'hero',
    tabs: 'underline',
    emoji: false,
    dark: false,
    tokens: {
      bg: '#f5ebe0', surface: '#fffaf3', text: '#3a2416', muted: '#8b6f5c', line: '#eadac8',
      accent: '#c0532b', chip: 'transparent', cart: '#3a2416', onCart: '#fffaf3',
      radius: '14px', radiusSm: '10px',
      fontBody: DM_SANS, fontDisplay: "'Instrument Serif', Georgia, serif", displayWeight: '400', displayStyle: 'italic', displayTracking: '0',
      itemWeight: '400', sectionCase: 'none', sectionTracking: '0',
    },
  },
};

export const DEFAULT_PRESET = 'classic';

// Readable text colour on top of a background colour (WCAG contrast)
export function onColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  // White text when it reaches 3.2:1 (WCAG's bar for bold/large text and
  // controls, the usual look on orange/pink buttons), else near-black —
  // e.g. on Noir's gold, where white would be ~2.3:1.
  const onWhite = 1.05 / (L + 0.05);
  return onWhite >= 3.2 ? '#ffffff' : '#141414';
}

// The café's saved choice → everything the menu needs to render it
export function resolveMenuStyle(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const presetId = MENU_PRESETS[s.preset] ? s.preset : DEFAULT_PRESET;
  const preset = MENU_PRESETS[presetId];
  const layout = MENU_LAYOUTS.some((l) => l.id === s.layout) ? s.layout : preset.layout;
  const accent = /^#[0-9a-f]{6}$/i.test(s.accent || '') ? s.accent : preset.tokens.accent;
  const t = preset.tokens;
  // A custom accent also colours the cart bar, unless the preset's cart is
  // deliberately neutral (ink/black) — that stays, it's part of the look.
  const neutralCart = t.cart === t.text || t.cart === '#0a0a0a';
  const cart = s.accent && !neutralCart ? accent : t.cart;

  const vars = {
    '--m-bg': t.bg,
    '--m-surface': t.surface,
    '--m-text': t.text,
    '--m-muted': t.muted,
    '--m-line': t.line,
    '--m-accent': accent,
    '--m-on-accent': onColor(accent),
    '--m-chip': t.chip,
    '--m-cart': cart,
    '--m-on-cart': s.accent && !neutralCart ? onColor(accent) : t.onCart,
    '--m-radius': t.radius,
    '--m-radius-sm': t.radiusSm,
    '--m-font-body': t.fontBody,
    '--m-font-display': t.fontDisplay,
    '--m-display-weight': t.displayWeight,
    '--m-display-style': t.displayStyle,
    '--m-display-tracking': t.displayTracking,
    '--m-item-weight': t.itemWeight,
    '--m-section-case': t.sectionCase,
    '--m-section-tracking': t.sectionTracking,
  };
  return { presetId, preset, layout, accent, vars, dark: preset.dark };
}

export function fontsHref(preset) {
  if (!preset?.fonts?.length) return null;
  return `https://fonts.googleapis.com/css2?${preset.fonts.map((f) => `family=${f}`).join('&')}&display=swap`;
}
