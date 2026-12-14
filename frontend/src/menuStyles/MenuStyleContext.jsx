import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useMenuStyle } from './useMenuStyle';
import { resolveMenuStyle } from './presets';

// One owner for the café's look across every customer screen (entry, menu,
// cart, tracking). Pages that load the café pass its saved style in; the
// last one seen is cached per café so the cart/tracking pages — which don't
// fetch the café — open in the right look straight away.
const MenuStyleCtx = createContext(null);

const cacheKey = (slug) => `dv_menu_style_${slug}`;
const readCache = (slug) => {
  try { return JSON.parse(localStorage.getItem(cacheKey(slug)) || 'null'); } catch { return null; }
};

export function MenuStyleProvider({ slug, children }) {
  const [saved, setSaved] = useState(() => readCache(slug));
  useEffect(() => { setSaved(readCache(slug)); }, [slug]);
  const style = useMenuStyle(saved);

  const setMenuStyle = useCallback((next) => {
    const value = next && typeof next === 'object' ? next : {};
    setSaved((prev) => (JSON.stringify(prev) === JSON.stringify(value) ? prev : value));
    try { localStorage.setItem(cacheKey(slug), JSON.stringify(value)); } catch { /* private mode */ }
  }, [slug]);

  return <MenuStyleCtx.Provider value={{ style, setMenuStyle }}>{children}</MenuStyleCtx.Provider>;
}

// Pass the café's saved menu_style once it's loaded (undefined = not yet)
export function useCafeMenuStyle(cafeStyle) {
  const ctx = useContext(MenuStyleCtx);
  const key = cafeStyle === undefined ? undefined : JSON.stringify(cafeStyle ?? {});
  useEffect(() => {
    if (key !== undefined && ctx) ctx.setMenuStyle(JSON.parse(key));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return ctx?.style ?? resolveMenuStyle(cafeStyle);
}
