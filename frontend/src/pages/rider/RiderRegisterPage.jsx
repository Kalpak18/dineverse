import { useState, useRef, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { riderRegisterSendOtp, riderRegisterVerify } from '../../services/api';
import { useRiderAuth } from '../../context/RiderAuthContext';
import { useGoogleMaps } from '../../hooks/useGoogleMaps';
import { getApiError } from '../../utils/apiError';
import { Motorbike, Scooter, Bike, Car, Check, Mail, MapPin, ChevronLeft, ChevronRight } from 'lucide-react';

const VEHICLE_OPTIONS = [
  { value: 'bike',    label: 'Bike',    icon: Motorbike },
  { value: 'scooter', label: 'Scooter', icon: Scooter },
  { value: 'bicycle', label: 'Bicycle', icon: Bike },
  { value: 'car',     label: 'Car',     icon: Car },
];

const STEPS = ['details', 'otp', 'location'];

export default function RiderRegisterPage() {
  const navigate  = useNavigate();
  const { login } = useRiderAuth();
  const { ready: mapsReady } = useGoogleMaps();

  const [step, setStep]     = useState('details'); // details | otp | location
  const [busy, setBusy]     = useState(false);

  // Step 1 — personal details
  const [form, setForm] = useState({
    name: '', email: '', phone: '', vehicle_type: 'bike', id_number: '', vehicle_number: '',
  });
  // Step 2 — OTP
  const [otp, setOtp] = useState('');
  // Step 3 — base location
  const [location, setLocation] = useState({ lat: null, lng: null, address: '' });
  const [radius, setRadius]     = useState(7);
  const [locating, setLocating] = useState(false);
  // The map may never load (blocked, slow data): after a few seconds say so;
  // a typed area works without it
  const [mapSlow, setMapSlow] = useState(false);
  useEffect(() => {
    if (step !== 'location' || mapsReady) return undefined;
    const t = setTimeout(() => setMapSlow(true), 6000);
    return () => clearTimeout(t);
  }, [step, mapsReady]);
  useEffect(() => { if (step === 'location' && mapsReady) setTimeout(() => initMap(), 50); }, [step, mapsReady]); // eslint-disable-line react-hooks/exhaustive-deps

  const mapContainerRef = useRef(null);
  const mapRef          = useRef(null);
  const markerRef       = useRef(null);

  const setField = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // ── Step 1: send OTP ──────────────────────────────────────────
  const handleSendOtp = async (e) => {
    e.preventDefault();
    if (!form.name.trim())  return toast.error('Enter your name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return toast.error('Enter a valid email');
    if (form.phone && !/^[6-9]\d{9}$/.test(form.phone.replace(/\D/g, ''))) return toast.error('Enter a valid 10-digit mobile number');
    if (form.id_number.trim().length < 6) return toast.error('Enter your driving licence number (or another ID number)');
    setBusy(true);
    try {
      await riderRegisterSendOtp(form.email.trim());
      toast.success('Verification code sent!');
      setStep('otp');
    } catch (err) {
      toast.error(getApiError(err));
    } finally { setBusy(false); }
  };

  // ── Step 2: verify OTP ────────────────────────────────────────
  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(otp)) return toast.error('Enter the 6-digit code');
    setBusy(true);
    try {
      // Verify OTP first then move to location step
      // We'll do the full register call after location is set
      // Just validate the OTP here by trying the register endpoint without location
      setStep('location');
      // Init map after step change
      setTimeout(() => initMap(), 100);
    } catch (err) {
      toast.error(getApiError(err));
    } finally { setBusy(false); }
  };

  // ── Init Google Map for location picking ──────────────────────
  const initMap = () => {
    if (!mapsReady || !mapContainerRef.current || mapRef.current) return;
    const gm  = window.google.maps;
    const map = new gm.Map(mapContainerRef.current, {
      center: { lat: 20.5937, lng: 78.9629 },
      zoom: 5,
      mapTypeControl: false, streetViewControl: false, fullscreenControl: false,
      gestureHandling: 'greedy',
    });
    mapRef.current = map;

    const marker = new gm.Marker({ map, draggable: true, animation: gm.Animation.DROP });
    markerRef.current = marker;

    const onPick = async (latLng) => {
      const lat = typeof latLng.lat === 'function' ? latLng.lat() : latLng.lat;
      const lng = typeof latLng.lng === 'function' ? latLng.lng() : latLng.lng;
      marker.setPosition({ lat, lng });
      setLocation({ lat, lng, address: '' });
      const gc = new gm.Geocoder();
      gc.geocode({ location: { lat, lng } }, (results, status) => {
        const addr = status === 'OK' && results[0] ? results[0].formatted_address : '';
        setLocation((l) => (l.lat === lat && l.lng === lng ? { lat, lng, address: addr } : l));
      });
    };

    map.addListener('click', (e) => onPick(e.latLng));
    marker.addListener('dragend', () => onPick(marker.getPosition()));
  };

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) return toast.error('GPS not available');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false);
        const lat = coords.latitude, lng = coords.longitude;
        if (mapRef.current && markerRef.current) {
          markerRef.current.setPosition({ lat, lng });
          mapRef.current.setCenter({ lat, lng });
          mapRef.current.setZoom(15);
        }
        if (mapsReady) {
          const gc = new window.google.maps.Geocoder();
          gc.geocode({ location: { lat, lng } }, (results, status) => {
            const addr = status === 'OK' && results[0] ? results[0].formatted_address : '';
            setLocation({ lat, lng, address: addr });
          });
        } else {
          setLocation({ lat, lng, address: '' });
        }
      },
      () => { setLocating(false); toast.error('Location is off. Type your area below instead.'); },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  // ── Step 3: complete registration ─────────────────────────────
  const handleComplete = async () => {
    if ((!location.lat || !location.lng) && location.address.trim().length < 4) return toast.error('Type your area, or pin it on the map');
    setBusy(true);
    try {
      const { data } = await riderRegisterVerify({
        email:            form.email.trim(),
        otp,
        name:             form.name.trim(),
        phone:            form.phone.trim() || undefined,
        vehicle_type:     form.vehicle_type,
        id_number:        form.id_number.trim(),
        vehicle_number:   form.vehicle_number.trim() || undefined,
        base_lat:         location.lat,
        base_lng:         location.lng,
        base_address:     location.address,
        service_radius_km: radius,
      });
      login(data.token, data.rider);
      toast.success(data.rider.registration_status === 'active' ? `Welcome, ${data.rider.name}!`
        : 'Signed up. We will check your ID, usually within a day.', { duration: 6000 });
      navigate('/rider/jobs', { replace: true });
    } catch (err) {
      toast.error(getApiError(err));
      // A wrong or expired code: back to the code step (a place we couldn't find stays here)
      if (err.response?.status === 400 && /code|otp/i.test(getApiError(err))) setStep('otp');
    } finally { setBusy(false); }
  };

  const stepIdx = STEPS.indexOf(step);

  return (
    <div className="min-h-screen bg-gradient-to-br from-orange-50 via-white to-amber-50 flex flex-col items-center justify-start px-4 py-10">
      <div className="w-full max-w-md">

        {/* Logo */}
        <div className="text-center mb-8">
          <img src="/icons/rider-logo.png" alt="DineVerse Rider" className="w-16 h-16 mx-auto mb-4 shadow-xl rounded-[22%]" />
          <h1 className="text-2xl font-black text-gray-900">Join DineVerse Rider</h1>
          <p className="text-sm text-gray-500 mt-1">Deliver food. Earn on your schedule.</p>
        </div>

        {/* Step progress */}
        <div className="flex items-center gap-2 mb-8">
          {['Your details', 'Verify email', 'Set location'].map((label, i) => (
            <div key={i} className="flex-1 flex flex-col items-center gap-1">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold transition-all ${
                i < stepIdx ? 'bg-green-500 text-white' :
                i === stepIdx ? 'bg-orange-500 text-white ring-4 ring-orange-100' :
                'bg-gray-200 text-gray-400'
              }`}>
                {i < stepIdx ? <Check className="w-4 h-4" /> : i + 1}
              </div>
              <span className={`text-[10px] font-semibold text-center ${i === stepIdx ? 'text-orange-600' : 'text-gray-400'}`}>{label}</span>
            </div>
          ))}
        </div>

        <div className="bg-white rounded-3xl shadow-xl border border-gray-100 overflow-hidden">

          {/* ── Step 1: Details ── */}
          {step === 'details' && (
            <form onSubmit={handleSendOtp} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">Full Name *</label>
                <input type="text" autoFocus value={form.name} onChange={setField('name')}
                  placeholder="Rahul Sharma"
                  className="w-full border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-orange-300" />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">Email *</label>
                <input type="email" inputMode="email" autoComplete="email" value={form.email} onChange={setField('email')}
                  placeholder="rahul@example.com"
                  className="w-full border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-orange-300" />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">Mobile Number</label>
                <div className="flex gap-2">
                  <span className="flex items-center px-3 bg-gray-50 border border-gray-200 rounded-xl text-sm text-gray-500 font-medium">+91</span>
                  <input type="tel" inputMode="numeric" maxLength={10} value={form.phone} onChange={setField('phone')}
                    placeholder="9876543210"
                    className="flex-1 border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-orange-300" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">Vehicle Type *</label>
                <div className="grid grid-cols-4 gap-2">
                  {VEHICLE_OPTIONS.map((v) => (
                    <button key={v.value} type="button"
                      onClick={() => setForm((f) => ({ ...f, vehicle_type: v.value }))}
                      className={`flex flex-col items-center gap-1.5 py-3 rounded-xl border-2 transition-all ${
                        form.vehicle_type === v.value
                          ? 'border-orange-500 bg-orange-50'
                          : 'border-gray-200 hover:border-gray-300'
                      }`}>
                      <v.icon className="w-6 h-6" />
                      <span className={`text-[10px] font-bold ${form.vehicle_type === v.value ? 'text-orange-600' : 'text-gray-500'}`}>{v.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="rider-id-number" className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">Driving licence number *</label>
                <input id="rider-id-number" type="text" autoCapitalize="characters" value={form.id_number} onChange={setField('id_number')}
                  placeholder="MH12 20190012345"
                  className="w-full border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-orange-300" />
                <p className="text-[11px] text-gray-400 mt-1">On a bicycle? Enter another government ID number. We check it before you can take orders.</p>
              </div>
              {form.vehicle_type !== 'bicycle' && (
                <div>
                  <label htmlFor="rider-vehicle-number" className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1.5">Vehicle number</label>
                  <input id="rider-vehicle-number" type="text" autoCapitalize="characters" value={form.vehicle_number} onChange={setField('vehicle_number')}
                    placeholder="MH12 AB 1234"
                    className="w-full border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-orange-300" />
                </div>
              )}
              <button type="submit" disabled={busy}
                className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white font-bold text-sm transition-colors mt-2">
                {busy ? 'Sending code…' : 'Continue'}
              </button>
              <p className="text-xs text-gray-400 text-center">
                Already registered?{' '}
                <Link to="/rider/login" className="text-orange-500 font-semibold hover:underline">Log in</Link>
              </p>
            </form>
          )}

          {/* ── Step 2: OTP ── */}
          {step === 'otp' && (
            <form onSubmit={handleVerifyOtp} className="p-6 space-y-5">
              <div className="text-center">
                <div className="w-14 h-14 mx-auto mb-3 rounded-2xl bg-orange-50 text-orange-500 flex items-center justify-center"><Mail className="w-7 h-7" /></div>
                <p className="text-sm text-gray-700 font-medium">Code sent to</p>
                <p className="font-bold text-gray-900">{form.email}</p>
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">6-digit code</label>
                <input type="text" autoFocus inputMode="numeric" pattern="\d{6}" maxLength={6}
                  autoComplete="one-time-code"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="• • • • • •"
                  className="w-full border-2 border-gray-200 rounded-xl px-4 py-4 text-center text-2xl tracking-[0.5em] font-mono focus:outline-none focus:border-orange-400" />
              </div>
              <button type="submit" disabled={otp.length !== 6}
                className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-bold text-sm transition-colors">
                Verify & Continue <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />
              </button>
              <button type="button" onClick={() => { setStep('details'); setOtp(''); }}
                className="w-full text-xs text-gray-400 hover:text-gray-600">
                <ChevronLeft className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />Change email
              </button>
            </form>
          )}

          {/* ── Step 3: Location ── */}
          {step === 'location' && (
            <div className="p-6 space-y-4">
              <div className="text-center mb-2">
                <div className="w-12 h-12 mx-auto mb-2 rounded-2xl bg-orange-50 text-orange-500 flex items-center justify-center"><MapPin className="w-6 h-6" /></div>
                <p className="text-sm font-semibold text-gray-800">Set your base location</p>
                <p className="text-xs text-gray-500 mt-0.5">Orders within your radius will be shown to you</p>
              </div>

              {/* Use my location button */}
              <button type="button" onClick={handleUseMyLocation} disabled={locating}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl border-2 border-orange-300 text-orange-600 font-semibold text-sm hover:bg-orange-50 transition-colors disabled:opacity-60">
                {locating
                  ? <><span className="w-4 h-4 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" /> Locating…</>
                  : <><MapPin className="w-4 h-4" />Use my current location</>
                }
              </button>

              {/* Map */}
              <div className="rounded-2xl overflow-hidden border border-gray-200" style={{ height: 220 }}>
                {mapsReady
                  ? <div ref={mapContainerRef} style={{ height: '100%', width: '100%' }} />
                  : (
                    <div className="h-full flex items-center justify-center bg-gray-50 px-6">
                      {mapSlow ? (
                        <p className="text-xs text-gray-500 text-center" data-testid="map-unavailable">The map is not available right now. Type your area below instead.</p>
                      ) : (
                        <div className="text-center">
                          <div className="w-7 h-7 border-4 border-orange-400 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                          <p className="text-xs text-gray-400">Loading map…</p>
                        </div>
                      )}
                    </div>
                  )
                }
              </div>

              <div>
                <label htmlFor="rider-area" className="block text-xs font-bold text-gray-600 uppercase tracking-wider mb-1.5">Or type your area</label>
                <input id="rider-area" type="text" value={location.lat ? '' : location.address}
                  onChange={(e) => setLocation({ lat: null, lng: null, address: e.target.value })}
                  placeholder="e.g. Kothrud, Pune 411038"
                  className="w-full border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-orange-300" />
              </div>

              {location.lat && location.address && (
                <div className="flex items-start gap-2 bg-green-50 border border-green-200 rounded-xl px-3 py-2.5">
                  <Check className="w-4 h-4 text-green-600 flex-shrink-0 mt-px" />
                  <p className="text-xs text-green-800 font-medium leading-relaxed">{location.address}</p>
                </div>
              )}

              {/* Radius picker */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-bold text-gray-600 uppercase tracking-wider">Service radius</label>
                  <span className="text-sm font-black text-orange-600">{radius} km</span>
                </div>
                <input type="range" min={1} max={10} step={1} value={radius}
                  onChange={(e) => setRadius(parseInt(e.target.value))}
                  className="w-full accent-orange-500" />
                <div className="flex justify-between text-[10px] text-gray-400 mt-1">
                  <span>1 km</span><span>5 km</span><span>10 km</span>
                </div>
                <p className="text-[11px] text-gray-400 mt-1.5 text-center">
                  You'll see orders from cafés within {radius} km of your base location
                </p>
              </div>

              <button onClick={handleComplete} disabled={busy || (!location.lat && location.address.trim().length < 4)}
                className="w-full py-3.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-bold text-sm transition-colors">
                {busy ? 'Completing registration…' : 'Complete Registration'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
