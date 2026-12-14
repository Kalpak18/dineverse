import { useEffect, useMemo } from 'react';
import { resolveMenuStyle, fontsHref } from './presets';

// Adds a Google Fonts stylesheet once per page (shared by previews and menu)
export function ensureFontStylesheet(href) {
  if (!href || typeof document === 'undefined') return;
  if ([...document.head.querySelectorAll('link[data-menu-font]')].some((l) => l.dataset.menuFont === href)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.menuFont = href;
  document.head.appendChild(link);
}

export function useFontStylesheet(href) {
  useEffect(() => { ensureFontStylesheet(href); }, [href]);
}

// Applies a café's menu look while the menu is on screen.
// The variables go on <html> (not just the menu div) so sheets that portal
// to <body> and the customer bottom bar pick them up too; they are removed
// again when the customer leaves the menu.
export function useMenuStyle(savedStyle) {
  const key = JSON.stringify(savedStyle || {});
  const style = useMemo(() => resolveMenuStyle(savedStyle), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useFontStylesheet(fontsHref(style.preset));

  useEffect(() => {
    const root = document.documentElement;
    Object.entries(style.vars).forEach(([k, v]) => root.style.setProperty(k, v));
    // Customer screens use the app's brand-* colours in many places (buttons,
    // highlights): point them at the café's accent while these screens are
    // open, and put back whatever was there (the owner's dashboard theme).
    const brand = brandScale(style.vars['--m-accent']);
    const prevBrand = Object.fromEntries(Object.keys(brand).map((k) => [k, root.style.getPropertyValue(k)]));
    Object.entries(brand).forEach(([k, v]) => root.style.setProperty(k, v));
    root.dataset.menuDark = style.dark ? 'true' : 'false';
    // The page behind the centred menu (wide screens) takes the menu colour too
    const prevBodyBg = document.body.style.background;
    document.body.style.background = style.vars['--m-bg'];
    const meta = document.querySelector('meta[name="theme-color"]');
    const prevColor = meta?.getAttribute('content');
    meta?.setAttribute('content', style.vars['--m-bg']);
    return () => {
      Object.keys(style.vars).forEach((k) => root.style.removeProperty(k));
      Object.entries(prevBrand).forEach(([k, v]) => (v ? root.style.setProperty(k, v) : root.style.removeProperty(k)));
      delete root.dataset.menuDark;
      document.body.style.background = prevBodyBg;
      if (meta && prevColor) meta.setAttribute('content', prevColor);
    };
  }, [style]);

  return style;
}

// brand-50 … brand-900 from one accent colour (light tints → dark shades)
function brandScale(accent) {
  const mix = (pct, other) => `color-mix(in srgb, ${accent} ${pct}%, ${other})`;
  return {
    '--brand-50': mix(8, '#ffffff'),
    '--brand-100': mix(15, '#ffffff'),
    '--brand-200': mix(28, '#ffffff'),
    '--brand-300': mix(45, '#ffffff'),
    '--brand-400': mix(72, '#ffffff'),
    '--brand-500': accent,
    '--brand-600': mix(88, '#000000'),
    '--brand-700': mix(76, '#000000'),
    '--brand-800': mix(62, '#000000'),
    '--brand-900': mix(48, '#000000'),
  };
}
