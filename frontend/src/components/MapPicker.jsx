/**
 * MapPicker — click/drag to pin a location, search by address.
 *
 * Uses Google Maps if VITE_GOOGLE_MAPS_API_KEY is set.
 * If the key is absent or the SDK fails to load, the map section is hidden
 * and the address field continues to work normally (no coords).
 *
 * Props:
 *   lat, lng   — current coordinates (number | null)
 *   address    — current address string
 *   addressReady — false while the address is too short to search (no city yet)
 *   onChange({ lat, lng, address }) — called when location changes
 *
 * Who placed the pin decides whether typing may move it:
 *   'auto'          — found from the typed address: follows further edits
 *   'hand'/'saved'  — placed by a person, or already saved: never moves by
 *                     itself; a button offers to move it to the new address
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import { useGoogleMaps } from '../hooks/useGoogleMaps';
import { MapPin } from 'lucide-react';

// ── Geocoding helpers (Google) ─────────────────────────────────────────────────
async function reverseGeocode(lat, lng) {
  return new Promise((resolve) => {
    const gc = new window.google.maps.Geocoder();
    gc.geocode({ location: { lat, lng } }, (results, status) => {
      resolve(status === 'OK' && results[0] ? results[0].formatted_address : '');
    });
  });
}

async function forwardGeocode(query) {
  return new Promise((resolve) => {
    const gc = new window.google.maps.Geocoder();
    gc.geocode({ address: query, region: 'in' }, (results, status) => {
      resolve(status === 'OK' ? results : []);
    });
  });
}

// Google always answers with its best guess. Only an exact building counts as
// found; a street, an area or a partly matching name needs a person to check.
const isExact = (r) => !r.partial_match && r.geometry.location_type === 'ROOFTOP';
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

export default function MapPicker({ lat, lng, address, addressReady = true, onChange }) {
  const { ready, unavailable } = useGoogleMaps();
  const [expanded, setExpanded]             = useState(false);
  const [search, setSearch]                 = useState('');
  const [suggestions, setSuggestions]       = useState([]);
  const [searching, setSearching]           = useState(false);
  const [locating, setLocating]             = useState(false);
  const [status, setStatus]                 = useState(null); // { text, warn }
  const [stale, setStale]                   = useState(false); // address changed after the pin was placed
  const [autoLocating, setAutoLocating]     = useState(false);

  const mapRef       = useRef(null); // google.maps.Map
  const markerRef    = useRef(null); // google.maps.Marker
  const containerRef = useRef(null);
  const autocompleteRef = useRef(null);
  const pinnedForRef    = useRef('');    // the typed address this pin belongs to
  const sourceRef       = useRef(null);  // null | 'saved' | 'auto' | 'hand'
  const emittedRef      = useRef(null);  // last point we reported ourselves
  const seqRef          = useRef(0);     // newest action wins; slow answers to older ones are dropped
  const onChangeRef     = useRef(onChange);
  const addressRef      = useRef('');
  onChangeRef.current   = onChange;
  addressRef.current    = (address || '').trim();
  const inputRef        = useRef(null);

  // Put the pin somewhere and report it straight away (never wait for a lookup)
  const place = useCallback((newLat, newLng, source, { move = true, zoom, addr, forAddress } = {}) => {
    const pos = { lat: newLat, lng: newLng };
    emittedRef.current = pos;
    sourceRef.current = source;
    pinnedForRef.current = forAddress ?? addressRef.current;
    setStale(false);
    markerRef.current?.setPosition(pos);
    if (move && mapRef.current) {
      mapRef.current.panTo(pos);
      if (zoom) mapRef.current.setZoom(zoom);
    }
    onChangeRef.current({ ...pos, address: addr || addressRef.current });
  }, []);

  // Pin set by hand: the map stays still, the address under it follows
  const pickByHand = useCallback(async (newLat, newLng, opts) => {
    const seq = ++seqRef.current;
    setAutoLocating(false);
    place(newLat, newLng, 'hand', opts);
    setStatus({ text: 'Pin placed' });
    const addr = await reverseGeocode(newLat, newLng);
    if (seq === seqRef.current && addr) setStatus({ text: `Pin placed at ${addr}` });
  }, [place]);

  // A pin that came from outside (saved café, restored draft) is kept as it is
  useEffect(() => {
    const p = { lat: num(lat), lng: num(lng) };
    if (p.lat === null || p.lng === null) return;
    const e = emittedRef.current;
    if (e && e.lat === p.lat && e.lng === p.lng) return;
    seqRef.current += 1;
    setAutoLocating(false);
    emittedRef.current = p;
    sourceRef.current = 'saved';
    pinnedForRef.current = addressRef.current;
    setStale(false);
    markerRef.current?.setPosition(p);
    mapRef.current?.panTo(p);
  }, [lat, lng]);

  // ── Init Google Map when expanded + SDK ready ────────────────────────────────
  useEffect(() => {
    if (!expanded || !ready || mapRef.current) return;

    const initLat = parseFloat(lat) || 20.5937;
    const initLng = parseFloat(lng) || 78.9629;
    const initZoom = parseFloat(lat) ? 17 : 5;

    const map = new window.google.maps.Map(containerRef.current, {
      center:            { lat: initLat, lng: initLng },
      zoom:              initZoom,
      mapTypeControl:    false,
      streetViewControl: false,
      fullscreenControl: false,
      zoomControl:       true,
      zoomControlOptions: { position: window.google.maps.ControlPosition.RIGHT_BOTTOM },
      gestureHandling:   'greedy',
      styles: [
        { featureType: 'poi.business', stylers: [{ visibility: 'off' }] },
      ],
    });

    const marker = new window.google.maps.Marker({
      position: { lat: initLat, lng: initLng },
      map,
      draggable: true,
      animation: window.google.maps.Animation.DROP,
    });

    const pick = (p) => pickByHand(p.lat(), p.lng(), { move: false });
    map.addListener('click', (e) => { marker.setPosition(e.latLng); pick(e.latLng); });
    marker.addListener('dragend', () => pick(marker.getPosition()));

    mapRef.current    = map;
    markerRef.current = marker;

    // Places Autocomplete on the search input
    if (inputRef.current && window.google.maps.places) {
      const ac = new window.google.maps.places.Autocomplete(inputRef.current, {
        types: ['geocode', 'establishment'],
      });
      ac.addListener('place_changed', () => {
        const found = ac.getPlace();
        if (!found.geometry?.location) return;
        const loc = found.geometry.location;
        setSearch('');
        pickByHand(loc.lat(), loc.lng(), { zoom: 17, addr: found.formatted_address || found.name });
      });
      autocompleteRef.current = ac;
    }

    return () => {
      window.google.maps.event.clearInstanceListeners(map);
      window.google.maps.event.clearInstanceListeners(marker);
      mapRef.current    = null;
      markerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, ready]);

  // ── Find the typed address ──────────────────────────────────────────────────
  const locate = useCallback(async (query) => {
    const seq = ++seqRef.current;
    setAutoLocating(true);
    const results = await forwardGeocode(query);
    if (seq !== seqRef.current) return; // the address changed or the pin was moved meanwhile
    setAutoLocating(false);
    const r = results[0];
    if (!r) {
      pinnedForRef.current = query;
      setStatus({ warn: true, text: 'This address isn’t on the map. Open the map and put the pin on your door.' });
      return;
    }
    const exact = isExact(r);
    setStatus(exact
      ? { text: `Found: ${r.formatted_address}` }
      : { warn: true, text: `Closest match: ${r.formatted_address}. Drag the pin to your door.` });
    if (!exact) setExpanded(true);
    place(r.geometry.location.lat(), r.geometry.location.lng(), 'auto', { zoom: 17, forAddress: query });
  }, [place]);

  useEffect(() => {
    const query = (address || '').trim();
    if (!ready || query.length < 8 || query === pinnedForRef.current) { setStale(false); return undefined; }
    if (sourceRef.current === 'hand' || sourceRef.current === 'saved') { setStale(true); return undefined; }
    if (!addressReady) return undefined;
    const timer = setTimeout(() => locate(query), 900);
    return () => clearTimeout(timer);
  }, [address, addressReady, ready, lat, lng, locate]);

  const handleUseMyLocation = useCallback(() => {
    if (!navigator.geolocation) { setStatus({ warn: true, text: 'Location not available on this device' }); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async ({ coords }) => {
        setLocating(false);
        const rough = coords.accuracy > 100;
        await pickByHand(coords.latitude, coords.longitude, { zoom: rough ? 16 : 19 });
        if (rough) setStatus({ warn: true, text: `Your phone only knows this to about ${Math.round(coords.accuracy)} m. Drag the pin to your door.` });
      },
      () => { setLocating(false); setStatus({ warn: true, text: 'Could not access your location' }); },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }, [pickByHand]);

  // Manual search fallback (if Places Autocomplete isn't available)
  const handleManualSearch = useCallback(async () => {
    const q = search.trim();
    if (!q || !ready) return;
    setSearching(true);
    const results = await forwardGeocode(q);
    setSearching(false);
    if (!results.length) { setStatus({ warn: true, text: 'No results found' }); setSuggestions([]); return; }
    setSuggestions(results.slice(0, 5));
  }, [search, ready]);

  const pickSuggestion = (r) => {
    const loc = r.geometry.location;
    setSuggestions([]);
    setSearch('');
    pickByHand(loc.lat(), loc.lng(), { zoom: 17, addr: r.formatted_address });
  };

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-2">
      {/* Toggle button — hide entirely when unavailable */}
      {!unavailable && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 text-sm text-brand-600 font-medium hover:underline"
        >
          <MapPin className="w-4 h-4" />{expanded ? 'Hide map' : lat ? 'Edit pin on map' : 'Pick location on map'}
        </button>
      )}

      {/* Coords display when collapsed */}
      {lat && lng && !expanded && !unavailable && (
        <p className="text-xs text-gray-400">
          Pinned: {parseFloat(lat).toFixed(5)}, {parseFloat(lng).toFixed(5)}
        </p>
      )}

      {/* Status messages */}
      {(autoLocating || status) && !unavailable && (
        <p data-testid="map-status" role="status" className={`text-xs ${!autoLocating && status?.warn ? 'text-amber-700' : 'text-green-700'}`}>
          {autoLocating ? 'Finding this address on the map…' : status.text}
        </p>
      )}
      {stale && !unavailable && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
          <span>The address changed. The pin is still where you put it.</span>
          <button type="button" onClick={() => locate((address || '').trim())} className="font-semibold underline min-h-[32px]">
            Move pin to this address
          </button>
        </div>
      )}

      {/* Map panel */}
      {expanded && !unavailable && (
        <div className="border border-gray-200 rounded-xl overflow-hidden">
          {/* Search bar */}
          <div className="p-2 sm:p-3 bg-gray-50 border-b border-gray-200 relative space-y-2">
            <div className="flex gap-2">
              <input
                ref={inputRef}
                type="text"
                className="input flex-1 text-sm py-2"
                placeholder="Search address, area or landmark…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleManualSearch(); } }}
              />
              <button
                type="button"
                onClick={handleUseMyLocation}
                disabled={locating}
                title="Use my location"
                className="btn-secondary text-sm px-3 py-2 whitespace-nowrap flex items-center gap-1.5"
              >
                {locating ? (
                  <span className="w-3.5 h-3.5 border-2 border-brand-500 border-t-transparent rounded-full animate-spin inline-block" />
                ) : (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/></svg>
                )}
                <span className="hidden sm:inline">{locating ? 'Locating…' : 'My location'}</span>
              </button>
            </div>

            {/* Fallback suggestions (when Places Autocomplete not available) */}
            {suggestions.length > 0 && (
              <div className="absolute left-2 right-2 top-full mt-1 bg-white border border-gray-200 rounded-xl shadow-lg z-[9999] max-h-56 overflow-y-auto">
                {suggestions.map((r, i) => (
                  <button key={i} type="button" onClick={() => pickSuggestion(r)}
                    className="w-full text-left px-3 py-2.5 text-sm text-gray-700 hover:bg-gray-50 border-b border-gray-100 last:border-0">
                    {r.formatted_address}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Map loading skeleton */}
          {!ready && (
            <div className="flex items-center justify-center bg-gray-100" style={{ height: 'clamp(280px, 45vh, 480px)' }}>
              <div className="flex flex-col items-center gap-3 text-gray-400">
                <div className="w-8 h-8 border-2 border-brand-400 border-t-transparent rounded-full animate-spin" />
                <p className="text-sm">Loading map…</p>
              </div>
            </div>
          )}

          {/* Google Map container */}
          <div
            ref={containerRef}
            style={{ height: ready ? 'clamp(280px, 45vh, 480px)' : 0, width: '100%' }}
          />

          <p className="px-3 py-2 text-xs text-gray-400 bg-gray-50">
            Tap the map or drag the pin to your exact door. Riders and customers are sent to this spot.
          </p>
        </div>
      )}
    </div>
  );
}
