// Many dish photos at once: pick the files or a whole folder, each photo goes
// to the dish with the same name, check the list, upload.
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FolderOpen, Images } from 'lucide-react';
import toast from 'react-hot-toast';
import { getPresignedBatch, saveMenuPhotos } from '../../services/api';
import { getApiError } from '../../utils/apiError';
import { matchPhotos } from '../../utils/photoMatch';

const BATCH = 8;
const MAX_SIDE = 1400;
const isPhoto = (f) => !f.name.startsWith('.') && (f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic)$/i.test(f.name));

// Phone photos are 5–12 MB: shrink them here so the menu stays fast
async function shrink(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * k);
  canvas.height = Math.round(bmp.height * k);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // see-through PNGs get a white background
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('unreadable'))), 'image/jpeg', 0.86);
  });
}

function Thumb({ file }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url ? <img src={url} alt="" loading="lazy" className="w-12 h-12 rounded-lg object-cover bg-gray-100 flex-shrink-0" /> : <span className="w-12 h-12 flex-shrink-0" />;
}

export default function PhotoUploadModal({ Sheet, items, onClose, onSaved }) {
  const [files, setFiles] = useState([]);
  const [chosen, setChosen] = useState({}); // file name → item id, picked by hand
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0); // photos in this run (the list shrinks as dishes get theirs)
  const [failed, setFailed] = useState([]);
  const [saved, setSaved] = useState(0);
  const folderRef = useRef(null);
  useEffect(() => { folderRef.current?.setAttribute('webkitdirectory', ''); }, []);

  const { matches, unmatched } = useMemo(() => matchPhotos(files, items), [files, items]);
  const sorted = useMemo(() => [...items].sort((a, b) => a.name.localeCompare(b.name)), [items]);

  const plan = useMemo(() => {
    const byHand = new Set(Object.values(chosen).filter(Boolean));
    const rows = [];
    for (const f of files) {
      const id = chosen[f.name];
      const all = id ? items.filter((i) => i.id === id) : (matches.get(f) || []).filter((i) => !byHand.has(i.id));
      const targets = all.filter((i) => replace || !i.image_url || id);
      if (all.length) rows.push({ file: f, all, targets });
    }
    return rows;
  }, [files, items, matches, chosen, replace]);

  const todo = plan.filter((r) => r.targets.length);
  const dishes = todo.reduce((n, r) => n + r.targets.length, 0);
  const already = plan.reduce((n, r) => n + r.all.filter((i) => i.image_url).length, 0);

  const pick = (e) => {
    const seen = new Set();
    const list = [...(e.target.files || [])].filter((f) => isPhoto(f) && !seen.has(f.name) && seen.add(f.name));
    e.target.value = '';
    if (!list.length) { toast.error('No photos found there'); return; }
    setFiles(list); setChosen({}); setFailed([]); setSaved(0); setDone(0); setReplace(false);
  };

  const upload = async () => {
    setBusy(true); setTotal(todo.length); setDone(0); setFailed([]); setSaved(0);
    const bad = [];
    let count = 0;
    for (let i = 0; i < todo.length; i += BATCH) {
      const ready = [];
      for (const row of todo.slice(i, i + BATCH)) {
        try { ready.push({ ...row, blob: await shrink(row.file) }); }
        catch { bad.push(`${row.file.name}: this photo can’t be opened. Save it as JPG and try again.`); }
      }
      try {
        if (ready.length) {
          const { data } = await getPresignedBatch(ready.map((r) => ({ contentType: 'image/jpeg', size: r.blob.size })));
          const sent = await Promise.all(ready.map(async (r, k) => {
            const u = data.uploads[k];
            const res = await fetch(u.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: r.blob }).catch(() => null);
            if (!res?.ok) { bad.push(`${r.file.name}: upload failed`); return []; }
            return r.targets.map((t) => ({ item_id: t.id, image_url: u.objectUrl }));
          }));
          const photos = sent.flat();
          if (photos.length) {
            const { data: out } = await saveMenuPhotos(photos);
            count += out.items.length;
            onSaved(out.items);
          }
        }
      } catch (err) {
        ready.forEach((r) => bad.push(`${r.file.name}: ${getApiError(err)}`));
      }
      setDone(Math.min(i + BATCH, todo.length));
    }
    setSaved(count); setFailed(bad); setBusy(false);
    if (count) toast.success(`Photos added to ${count} dish${count === 1 ? '' : 'es'}`);
  };

  const finished = !busy && done > 0;
  const pickBtn = 'flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-gray-300 hover:border-brand-400 px-4 py-4 min-h-[56px] cursor-pointer text-sm font-semibold text-gray-700 focus-within:ring-2 focus-within:ring-brand-500';

  return (
    <Sheet title="Upload dish photos" wide onClose={busy ? () => {} : onClose}
      footer={(
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} disabled={busy} className="btn-secondary min-h-[44px]">{finished ? 'Done' : 'Cancel'}</button>
          {(!finished || failed.length > 0) && (
            <button type="button" onClick={upload} disabled={busy || !dishes} className="btn-primary min-h-[44px]">
              {busy ? `Uploading ${done} of ${total}…` : finished ? 'Try again' : dishes ? `Add photos to ${dishes} dish${dishes === 1 ? '' : 'es'}` : 'Add photos'}
            </button>
          )}
        </div>
      )}>
      <div className="space-y-4">
        <p className="text-sm text-gray-600">
          Name each photo after its dish, like <b>Cold Coffee.jpg</b>. It goes to that dish by itself. Sizes such as (8 inch) and (10 inch) share one photo.
        </p>
        {!busy && !finished && (
          <div className="grid sm:grid-cols-2 gap-2">
            <label className={pickBtn}>
              <Images className="w-5 h-5 text-gray-400" /> Choose photos
              <input type="file" accept="image/*" multiple className="sr-only" data-testid="photo-files" onChange={pick} />
            </label>
            <label className={`${pickBtn} hidden sm:flex`}>
              <FolderOpen className="w-5 h-5 text-gray-400" /> Choose a folder
              <input ref={folderRef} type="file" multiple className="sr-only" onChange={pick} />
            </label>
          </div>
        )}

        {busy && (
          <div className="h-2 rounded-full bg-gray-100 overflow-hidden" role="progressbar" aria-valuenow={done} aria-valuemax={total}>
            <div className="h-full bg-brand-500 transition-all" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
          </div>
        )}
        {finished && saved > 0 && (
          <p className="flex items-center gap-2 text-sm font-semibold text-green-700"><CheckCircle2 className="w-5 h-5" /> Photos added to {saved} dish{saved === 1 ? '' : 'es'}</p>
        )}
        {failed.length > 0 && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 max-h-40 overflow-y-auto" role="alert">
            <p className="text-sm font-semibold text-red-700 mb-1">{failed.length} photo{failed.length === 1 ? '' : 's'} not uploaded</p>
            <ul className="text-xs text-red-700 space-y-0.5">{failed.map((f) => <li key={f}>{f}</li>)}</ul>
          </div>
        )}

        {files.length > 0 && !busy && !finished && (
          <>
            <p className="text-sm font-semibold text-gray-800" data-testid="photo-summary">
              {plan.length} of {files.length} photos matched
            </p>
            {already > 0 && (
              <label className="flex items-center gap-3 rounded-xl bg-gray-50 border border-gray-200 px-3 min-h-[44px] text-sm text-gray-700 cursor-pointer">
                <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} className="w-4 h-4" />
                Replace the photo on {already} dish{already === 1 ? '' : 'es'} that already {already === 1 ? 'has' : 'have'} one
              </label>
            )}
            {unmatched.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                <p className="text-sm font-semibold text-amber-900 mb-2">No dish with this name. Choose one, or leave it out:</p>
                <ul className="space-y-2 max-h-64 overflow-y-auto">
                  {unmatched.map((f) => (
                    <li key={f.name} className="flex items-center gap-3">
                      <Thumb file={f} />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-gray-600 truncate">{f.name}</p>
                        <select aria-label={`Dish for ${f.name}`} className="input !py-2 text-sm" value={chosen[f.name] || ''}
                          onChange={(e) => setChosen((c) => ({ ...c, [f.name]: e.target.value }))}>
                          <option value="">Leave out</option>
                          {sorted.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                        </select>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ul className="divide-y divide-gray-100 border border-gray-200 rounded-xl max-h-80 overflow-y-auto">
              {plan.map(({ file, all, targets }) => (
                <li key={file.name} className={`flex items-center gap-3 px-3 py-2 ${targets.length ? '' : 'opacity-50'}`}>
                  <Thumb file={file} />
                  <div className="min-w-0 text-sm">
                    <p className="text-gray-900 break-words">{(targets.length ? targets : all).map((i) => i.name).join(', ')}</p>
                    {!targets.length && <p className="text-xs text-gray-500">Already has a photo</p>}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Sheet>
  );
}
