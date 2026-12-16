import { useEffect, useRef } from 'react';
import { useGoogleMaps } from '../hooks/useGoogleMaps';

/**
 * DeliveryMap — Google Maps with Directions API route rendering.
 *
 * Props:
 *  cafeLat, cafeLng, cafeLabel       — café / pickup pin
 *  customerLat, customerLng          — customer / dropoff pin (optional)
 *  deliveryAddress                   — address string for info window
 *  driverLat, driverLng              — live driver pin (optional, updates reactively)
 *  height                            — CSS height string (default "320px")
 */
export default function DeliveryMap({
  cafeLat, cafeLng, cafeLabel = 'Restaurant',
  customerLat, customerLng, deliveryAddress,
  driverLat, driverLng,
  height = '320px',
}) {
  const { ready, unavailable } = useGoogleMaps();
  const containerRef   = useRef(null);
  const mapRef         = useRef(null);
  const cafeMarkerRef  = useRef(null);
  const custMarkerRef  = useRef(null);
  const driverMarkerRef = useRef(null);
  const directionsRef  = useRef(null); // DirectionsRenderer
  const routeDrawnRef  = useRef(false);

  // ── Initialise map once SDK is ready ──────────────────────────────────────
  useEffect(() => {
    if (!ready || !containerRef.current || mapRef.current) return;
    if (!cafeLat || !cafeLng) return;

    const gm = window.google.maps;

    const map = new gm.Map(containerRef.current, {
      center:            { lat: parseFloat(cafeLat), lng: parseFloat(cafeLng) },
      zoom:              14,
      mapTypeControl:    false,
      streetViewControl: false,
      fullscreenControl: false,
      zoomControl:       true,
      zoomControlOptions: { position: gm.ControlPosition.RIGHT_BOTTOM },
      gestureHandling:   'greedy',
      // Subtle map style — less clutter, DineVerse brand orange roads
      styles: [
        { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
        { featureType: 'transit', elementType: 'labels', stylers: [{ visibility: 'off' }] },
        { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
        { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#fafafa' }] },
        { featureType: 'landscape', elementType: 'geometry', stylers: [{ color: '#f5f5f5' }] },
        { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#c9e4f5' }] },
      ],
    });
    mapRef.current = map;

    // Café marker
    cafeMarkerRef.current = new gm.Marker({
      position: { lat: parseFloat(cafeLat), lng: parseFloat(cafeLng) },
      map,
      title: cafeLabel,
      icon: {
        url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(`
          <svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36">
            <circle cx="18" cy="18" r="17" fill="#f97316" stroke="white" stroke-width="2"/>
            <g transform="translate(9 9) scale(0.75)" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 21v-5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5"/><path d="M17.774 10.31a1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.451 0 1.12 1.12 0 0 0-1.548 0 2.5 2.5 0 0 1-3.452 0 1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.77-3.248l2.889-4.184A2 2 0 0 1 7 2h10a2 2 0 0 1 1.653.873l2.895 4.192a2.5 2.5 0 0 1-3.774 3.244"/><path d="M4 10.95V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8.05"/></g>
          </svg>`),
        scaledSize: new gm.Size(36, 36),
        anchor: new gm.Point(18, 36),
      },
    });

    const cafeInfoWindow = new gm.InfoWindow({ content: `<div style="font-size:13px;font-weight:600;padding:2px 4px">${cafeLabel}</div>` });
    cafeMarkerRef.current.addListener('click', () => cafeInfoWindow.open(map, cafeMarkerRef.current));

    // Customer marker
    if (customerLat && customerLng) {
      custMarkerRef.current = new gm.Marker({
        position: { lat: parseFloat(customerLat), lng: parseFloat(customerLng) },
        map,
        title: 'Delivery address',
        icon: {
          url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(`
            <svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36">
              <circle cx="18" cy="18" r="17" fill="#3b82f6" stroke="white" stroke-width="2"/>
              <g transform="translate(9 9) scale(0.75)" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></g>
            </svg>`),
          scaledSize: new gm.Size(36, 36),
          anchor: new gm.Point(18, 36),
        },
      });

      const custInfoWindow = new gm.InfoWindow({
        content: `<div style="font-size:13px;font-weight:600;padding:2px 4px">Delivery address${deliveryAddress ? '<br><span style="font-weight:400;color:#666">' + deliveryAddress + '</span>' : ''}</div>`,
      });
      custMarkerRef.current.addListener('click', () => custInfoWindow.open(map, custMarkerRef.current));
    }

    // Driver marker
    if (driverLat && driverLng) {
      driverMarkerRef.current = new gm.Marker({
        position: { lat: parseFloat(driverLat), lng: parseFloat(driverLng) },
        map,
        title: 'Driver',
        zIndex: 10,
        icon: {
          url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(`
            <svg xmlns="http://www.w3.org/2000/svg" width="42" height="42" viewBox="0 0 42 42">
              <circle cx="21" cy="21" r="20" fill="#10b981" stroke="white" stroke-width="2.5"/>
              <g transform="translate(10.5 10.5) scale(0.875)" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 14-1-3"/><path d="m3 9 6 2a2 2 0 0 1 2-2h2a2 2 0 0 1 1.99 1.81"/><path d="M8 17h3a1 1 0 0 0 1-1 6 6 0 0 1 6-6 1 1 0 0 0 1-1v-.75A5 5 0 0 0 17 5"/><circle cx="19" cy="17" r="3"/><circle cx="5" cy="17" r="3"/></g>
            </svg>`),
          scaledSize: new gm.Size(42, 42),
          anchor: new gm.Point(21, 42),
        },
      });
    }

    // Draw route with Directions API
    if (customerLat && customerLng) {
      const directionsService  = new gm.DirectionsService();
      const directionsRenderer = new gm.DirectionsRenderer({
        map,
        suppressMarkers: true, // we use our own markers
        polylineOptions: {
          strokeColor:   '#f97316',
          strokeWeight:  5,
          strokeOpacity: 0.85,
        },
      });
      directionsRef.current = directionsRenderer;

      directionsService.route(
        {
          origin:      { lat: parseFloat(cafeLat),      lng: parseFloat(cafeLng)      },
          destination: { lat: parseFloat(customerLat),  lng: parseFloat(customerLng)  },
          travelMode:  gm.TravelMode.DRIVING,
        },
        (result, status) => {
          if (status === 'OK') {
            directionsRenderer.setDirections(result);
            routeDrawnRef.current = true;
          } else {
            // Fallback: fit both markers in view
            const bounds = new gm.LatLngBounds();
            bounds.extend({ lat: parseFloat(cafeLat), lng: parseFloat(cafeLng) });
            bounds.extend({ lat: parseFloat(customerLat), lng: parseFloat(customerLng) });
            map.fitBounds(bounds, 40);
          }
        }
      );
    }

    return () => {
      if (directionsRef.current) directionsRef.current.setMap(null);
      mapRef.current        = null;
      cafeMarkerRef.current  = null;
      custMarkerRef.current  = null;
      driverMarkerRef.current = null;
      directionsRef.current  = null;
      routeDrawnRef.current  = false;
    };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Update driver pin position live ────────────────────────────────────────
  useEffect(() => {
    if (!ready || !mapRef.current || !driverLat || !driverLng) return;
    const gm  = window.google.maps;
    const pos = { lat: parseFloat(driverLat), lng: parseFloat(driverLng) };

    if (driverMarkerRef.current) {
      driverMarkerRef.current.setPosition(pos);
    } else {
      driverMarkerRef.current = new gm.Marker({
        position: pos,
        map: mapRef.current,
        title: 'Driver',
        zIndex: 10,
        icon: {
          url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(`
            <svg xmlns="http://www.w3.org/2000/svg" width="42" height="42" viewBox="0 0 42 42">
              <circle cx="21" cy="21" r="20" fill="#10b981" stroke="white" stroke-width="2.5"/>
              <g transform="translate(10.5 10.5) scale(0.875)" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 14-1-3"/><path d="m3 9 6 2a2 2 0 0 1 2-2h2a2 2 0 0 1 1.99 1.81"/><path d="M8 17h3a1 1 0 0 0 1-1 6 6 0 0 1 6-6 1 1 0 0 0 1-1v-.75A5 5 0 0 0 17 5"/><circle cx="19" cy="17" r="3"/><circle cx="5" cy="17" r="3"/></g>
            </svg>`),
          scaledSize: new gm.Size(42, 42),
          anchor: new gm.Point(21, 42),
        },
      });
    }
  }, [ready, driverLat, driverLng]);

  if (unavailable) return null;

  return (
    <div style={{ position: 'relative', height, width: '100%', borderRadius: '12px', overflow: 'hidden', background: '#f0f0f0' }}>
      {!ready && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="w-7 h-7 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
        </div>
      )}
      <div ref={containerRef} style={{ height: '100%', width: '100%' }} />
    </div>
  );
}
