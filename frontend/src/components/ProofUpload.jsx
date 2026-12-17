import { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { ImagePlus, X, Loader2 } from 'lucide-react';

// Optional payment screenshot from the phone/computer. presign(file) returns
// { uploadUrl, key } from our server; the picture goes straight to storage.
// onChange(key | null)
export default function ProofUpload({ presign, onChange, dark = false }) {
  const input = useRef(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);

  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.error('Choose a photo or screenshot'); return; }
    if (file.size > 8 * 1024 * 1024) { toast.error('Screenshot is too large (max 8 MB)'); return; }
    setBusy(true);
    try {
      const { data } = await presign(file);
      const put = await fetch(data.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } });
      if (!put.ok) throw new Error('upload');
      setPreview(URL.createObjectURL(file));
      onChange(data.key);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not upload — check your internet and try again');
      onChange(null);
    } finally { setBusy(false); }
  };
  const clear = () => { setPreview(null); onChange(null); };

  return (
    <div data-testid="proof-upload">
      <input ref={input} type="file" accept="image/*" className="hidden" onChange={pick} aria-label="Payment screenshot" />
      {preview ? (
        <div className="flex items-center gap-3">
          <img src={preview} alt="Payment screenshot" className="w-14 h-14 rounded-lg object-cover border border-gray-200" />
          <span className={`text-xs flex-1 ${dark ? 'text-gray-300' : 'text-gray-600'}`}>Screenshot added</span>
          <button type="button" onClick={clear} aria-label="Remove screenshot" className={`p-2 ${dark ? 'text-gray-400' : 'text-gray-500'}`}><X className="w-4 h-4" /></button>
        </div>
      ) : (
        <button type="button" onClick={() => input.current?.click()} disabled={busy}
          className={`w-full min-h-[44px] rounded-xl border-2 border-dashed text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60 ${
            dark ? 'border-gray-700 text-gray-300' : 'border-gray-300 text-gray-600'}`}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}
          {busy ? 'Uploading…' : 'Add payment screenshot (optional)'}
        </button>
      )}
    </div>
  );
}
