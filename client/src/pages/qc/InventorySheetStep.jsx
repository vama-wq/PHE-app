import { useEffect, useMemo, useRef, useState } from 'react';
import api, { uploadApi } from '../../lib/api';
import { fmtDateTime } from '../../lib/utils';
import { Camera, Loader2, FileText, CheckCircle, AlertTriangle, RotateCcw, Image as ImageIcon } from 'lucide-react';

// ══ The issued sheet at Inventory QC (owner, 30 Dec 2026) ═════════════════════
// "when she clicks inventory qc she is first asked to add the sheet and then
// shown what you scanned to approve". Step 1: a photo of the material slip the
// store issued against. Step 2: what was read beside what the app took, with
// the suggested take more / give back — QC ticks, changes and approves, then
// finishes the card on the usual Inventory QC screen.

const fmtN = (n) => (n == null || n === '' ? '—'
  : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 4 }));

// Phone photos run to 5–12 MB; the reader takes up to ~5 MB. Shrink to 2400 px
// on the long side as a JPEG — still sharp enough for handwriting. A file the
// browser cannot draw (a PDF, HEIC on some browsers) goes as it is.
async function shrinkPhoto(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)) return file;
  try {
    const url = URL.createObjectURL(file);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
    if (scale === 1 && file.size < 3.5 * 1024 * 1024 && /jpeg|png|webp/i.test(file.type)) { URL.revokeObjectURL(url); return file; }
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.88));
    if (!blob) return file;
    return new File([blob], (file.name || 'sheet').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

const KIND_LABEL = { take: 'Take more', give_back: 'Give back', scrap: 'Scrap' };
// The sheet and the app agree (a note may still sit beside it, e.g. an unclear match).
const agrees = (l) => !!l.inventory_item_id && l.sheet_total != null && !l.change
  && (!l.sheet_unit || l.sheet_unit.toLowerCase().startsWith(String(l.unit || '').toLowerCase().slice(0, 2)))
  && Math.abs(Number(l.sheet_total) - Number(l.app_has)) < 1e-6;
const isMatch = (l) => agrees(l) && !l.rework;

export default function InventorySheetStep({ cardId, card, sheet, adding, onDone, onCancel }) {
  // sheet: the view's latest sheet. 'read' = waiting for approval → review.
  const [data, setData] = useState(null);          // { sheet, review } from the server
  const [loading, setLoading] = useState(sheet?.status === 'read' && !adding);
  const [error, setError] = useState('');
  const showReview = !!data?.review || (sheet?.status === 'read' && !adding && !data);

  useEffect(() => {
    if (sheet?.status !== 'read' || adding) return;
    api.get(`/qc/${cardId}/inventory/sheet`)
      .then(r => setData(r.data))
      .catch(e => setError(e.response?.data?.error || 'Could not load the sheet'))
      .finally(() => setLoading(false));
  }, [cardId, sheet?.id]);

  if (loading) return <div className="py-12 text-center text-gray-400 text-sm"><Loader2 size={16} className="inline animate-spin mr-1" /> Loading the sheet…</div>;
  if (error && !data) return <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">{error}</div>;
  if (showReview && data?.review) {
    return (
      <SheetReview cardId={cardId} card={card} sheet={data.sheet} review={data.review}
        onApproved={onDone} onRetake={() => setData(null)} />
    );
  }
  return <SheetUpload cardId={cardId} card={card} adding={adding} onRead={(d) => setData(d)} onSkipped={onDone} onCancel={onCancel} />;
}

// ── Step 1: the photo ─────────────────────────────────────────────────────────
function SheetUpload({ cardId, card, adding, onRead, onSkipped, onCancel }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [noSheet, setNoSheet] = useState(false);
  const [reason, setReason] = useState('');
  const input = useRef(null);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const pick = (f) => {
    setError('');
    if (!f) return;
    setFile(f);
    setPreview(/^image\//.test(f.type) ? URL.createObjectURL(f) : null);
  };

  const read = async () => {
    if (!file) return setError('Take or choose the photo of the sheet first.');
    setReading(true); setError('');
    try {
      const small = await shrinkPhoto(file);
      const fd = new FormData();
      fd.append('file', small);
      const r = await uploadApi.post(`/qc/${cardId}/inventory/sheet`, fd);
      onRead(r.data);
    } catch (e) {
      setError(e.response?.data?.error || 'The photo could not be sent — try again.');
    } finally {
      setReading(false);
    }
  };

  const skip = async () => {
    if (!reason.trim()) return setError('Say why there is no sheet for this card.');
    setReading(true); setError('');
    try {
      await api.post(`/qc/${cardId}/inventory/sheet/skip`, { reason: reason.trim() });
      onSkipped('Carrying on without a sheet.');
    } catch (e) {
      setError(e.response?.data?.error || 'Could not save that.');
    } finally {
      setReading(false);
    }
  };

  return (
    <div className="border-2 border-indigo-200 bg-indigo-50/40 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <div className="text-xs font-semibold text-indigo-700 uppercase tracking-wide">Step 1 of 2</div>
          <div className="text-base font-semibold text-gray-900">{adding ? 'Add another inventory sheet' : 'Add the inventory sheet'}</div>
        </div>
        {adding && <button className="btn-secondary btn-sm" onClick={onCancel} disabled={reading}>Cancel</button>}
      </div>
      <p className="text-sm text-gray-700">
        Take a photo of the material slip (સામાન સ્લિપ) issued for <b>{card.job_card_no}</b>: the whole sheet, flat, in good light,
        with the handwritten Issued figures and anything written below the table.
      </p>

      <input ref={input} type="file" accept="image/*,application/pdf" className="hidden"
        onChange={e => pick(e.target.files?.[0])} />
      <div className="flex items-start gap-3 flex-wrap">
        <button className="btn-secondary" onClick={() => input.current?.click()} disabled={reading}>
          <Camera size={15} /> {file ? 'Take / choose another' : 'Take / choose photo'}
        </button>
        {file && (
          preview
            ? <img src={preview} alt="The sheet" className="h-28 rounded-lg border border-gray-200 object-contain bg-white" />
            : <span className="text-sm text-gray-600 flex items-center gap-1"><FileText size={14} /> {file.name}</span>
        )}
      </div>

      {error && <div className="p-2 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">{error}</div>}

      <div className="flex items-center gap-3 flex-wrap">
        <button className="btn-primary bg-indigo-600 hover:bg-indigo-700 border-indigo-600" onClick={read} disabled={!file || reading}>
          {reading ? <><Loader2 size={15} className="animate-spin" /> Reading the sheet… about half a minute</> : <>Read the sheet</>}
        </button>
        {!adding && !reading && (
          <button className="text-xs text-gray-500 underline" onClick={() => setNoSheet(v => !v)}>No sheet for this card?</button>
        )}
      </div>

      {noSheet && !adding && (
        <div className="border border-gray-200 bg-white rounded-lg p-3 space-y-2">
          <label className="text-xs font-medium text-gray-600">Why is there no sheet?</label>
          <textarea className="input w-full text-sm" rows={2} value={reason} onChange={e => setReason(e.target.value)}
            placeholder="e.g. finished-goods card, nothing issued from the store" />
          <button className="btn-secondary btn-sm" onClick={skip} disabled={reading}>Continue without a sheet</button>
        </div>
      )}
    </div>
  );
}

// ── Step 2: what was read, to approve ─────────────────────────────────────────
function SheetReview({ cardId, card, sheet, review, onApproved, onRetake }) {
  const lines = review.lines || [];
  const [rows, setRows] = useState(() => Object.fromEntries(lines.map(l => [l.key, {
    on: !!l.default_on,
    kind: l.change?.kind || 'take',
    qty: l.change ? String(l.change.qty) : '',
    // a "+" on the sheet → the rework bin, for QC to confirm (owner, 30 Dec 2026)
    rwOn: !!l.rework?.default_on,
    rwQty: l.rework ? String(l.rework.qty) : '',
  }])));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (key, patch) => setRows(r => ({ ...r, [key]: { ...r[key], ...patch } }));

  const scope = review.scope || {};
  const others = (scope.cards || []).filter(c => c.id !== card.id);
  const chosen = useMemo(() => lines.filter(l => l.inventory_item_id && rows[l.key]?.on), [lines, rows]);
  const reworkChosen = useMemo(() => lines.filter(l => l.inventory_item_id && l.rework && rows[l.key]?.rwOn), [lines, rows]);
  const total = chosen.length + reworkChosen.length;

  const approve = async () => {
    setError('');
    const changes = [];
    const where = scope.kind === 'family' ? ` — sheet of ${scope.target} (${scope.sheet_qty} pcs)` : '';
    // line by line, the take before its rework, so the rework is counted on what the card used
    for (const l of lines) {
      const r = rows[l.key];
      if (!l.inventory_item_id || !r) continue;
      if (r.on) {
        const q = parseFloat(r.qty);
        if (!(q > 0)) return setError(`${l.item_code}: enter a quantity above 0, or untick it.`);
        changes.push({ inventory_item_id: l.inventory_item_id, kind: r.kind, qty: q,
          note: `issued "${l.written}"${l.sheet_total != null ? ` = ${fmtN(l.sheet_total)}` : ''}, app had ${fmtN(l.app_has)}${where}` });
      }
      if (l.rework && r.rwOn) {
        const q = parseFloat(r.rwQty);
        if (!(q > 0) || !Number.isInteger(q)) return setError(`${l.item_code}: the rework bin takes whole pieces — enter a number, or untick it.`);
        changes.push({ inventory_item_id: l.inventory_item_id, kind: 'rework', qty: q,
          note: `issued "${l.written}" — the + went to rework${where}` });
      }
    }
    setSaving(true);
    try {
      const r = await api.post(`/qc/${cardId}/inventory/sheet/${sheet.id}/approve`, { changes });
      onApproved(r.data.message || 'Sheet approved', r.data.negative || []);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not save — try again.');
      setSaving(false);
    }
  };

  const skipUnreadable = async () => {
    setSaving(true); setError('');
    try {
      await api.post(`/qc/${cardId}/inventory/sheet/skip`, { reason: 'the sheet photo could not be read' });
      onApproved('Carrying on without the sheet.', []);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not save that.');
      setSaving(false);
    }
  };

  if (!review.readable) {
    return (
      <div className="border-2 border-amber-200 bg-amber-50 rounded-xl p-4 space-y-3">
        <div className="font-semibold text-amber-900 flex items-center gap-2"><AlertTriangle size={16} /> The sheet could not be read</div>
        <p className="text-sm text-amber-900">{review.notes}</p>
        {error && <div className="p-2 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">{error}</div>}
        <div className="flex gap-2 flex-wrap">
          <button className="btn-primary" onClick={onRetake}><RotateCcw size={14} /> Take the photo again</button>
          <button className="btn-secondary" onClick={skipUnreadable} disabled={saving}>Carry on without it</button>
        </div>
      </div>
    );
  }

  const matchCount = lines.filter(isMatch).length;

  return (
    <div className="border-2 border-indigo-200 bg-white rounded-xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs font-semibold text-indigo-700 uppercase tracking-wide">Step 2 of 2</div>
          <div className="text-base font-semibold text-gray-900">Check what was read from the sheet</div>
          <div className="text-xs text-gray-500 mt-0.5">
            Sheet for <b className="text-gray-700">{review.job_card_no || 'card number not read'}</b>
            {review.slip_qty != null && <> · Qty {review.slip_qty}</>}
            {review.reprint && <> · REPRINT</>}
            {sheet?.created_by_name && <> · photo by {sheet.created_by_name}, {fmtDateTime(sheet.created_at)}</>}
          </div>
        </div>
        {sheet?.file_path && (
          <a href={`/uploads/${sheet.file_path}`} target="_blank" rel="noopener noreferrer"
            className="text-xs text-brand-600 hover:underline flex items-center gap-1"><ImageIcon size={13} /> Open the photo</a>
        )}
      </div>

      {scope.kind === 'other' && (
        <div className="rounded-lg px-3 py-2 text-sm bg-red-50 border border-red-200 text-red-800">
          This sheet seems to be for <b>{review.job_card_no}</b>, not <b>{card.job_card_no}</b>. Check that you photographed the right sheet. Nothing is ticked.
        </div>
      )}
      {scope.kind === 'family' && !scope.open && (
        <div className="rounded-lg px-3 py-2 text-sm bg-sky-50 border border-sky-200 text-sky-900">
          This sheet is for <b>{scope.target}</b> ({scope.sheet_qty} pcs), so it is compared with all {scope.cards.length} cards made from it
          ({scope.cards.map(c => `${c.job_card_no} · ${c.qty}`).join(', ')}). Any change goes on this card.
        </div>
      )}
      {scope.kind === 'family' && scope.open && (
        <div className="rounded-lg px-3 py-2 text-sm bg-amber-50 border border-amber-200 text-amber-900">
          This sheet is for <b>{scope.target}</b> ({scope.sheet_qty} pcs), and{' '}
          {others.filter(c => !c.done).map(c => `${c.job_card_no} (${c.qty})`).join(', ')} {others.filter(c => !c.done).length === 1 ? 'is' : 'are'} still in production.
          The sheet is not final yet, so <b>nothing is suggested</b>. The figures are shown; tick a line only if you are sure.
        </div>
      )}

      <div className="overflow-x-auto border border-gray-200 rounded-lg">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              <th className="px-2 py-2 w-8"></th>
              <th className="px-2 py-2 text-left text-xs font-semibold text-gray-500 uppercase">Item</th>
              <th className="px-2 py-2 text-left text-xs font-semibold text-gray-500 uppercase">Sheet says</th>
              <th className="px-2 py-2 text-right text-xs font-semibold text-gray-500 uppercase">App has</th>
              <th className="px-2 py-2 text-left text-xs font-semibold text-gray-500 uppercase">Change</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {lines.map(l => {
              const r = rows[l.key] || {};
              const matches = agrees(l);   // the rework box can still sit under it
              return (
                <tr key={l.key} className={`align-top ${r.on ? 'bg-indigo-50/40' : ''}`}>
                  <td className="px-2 py-2">
                    {l.inventory_item_id && !matches && !l.locked && (
                      <input type="checkbox" className="mt-1" checked={!!r.on} onChange={e => set(l.key, { on: e.target.checked })} />
                    )}
                  </td>
                  <td className="px-2 py-2">
                    <div className="font-mono text-xs text-gray-900">{l.item_code || '—'}</div>
                    {l.inventory_item_id && <div className="text-xs text-gray-500">{l.name}</div>}
                    {l.source === 'handwritten' && <span className="text-[10px] bg-amber-100 text-amber-800 px-1.5 rounded">written by hand</span>}
                  </td>
                  <td className="px-2 py-2">
                    {l.written === 'blank'
                      ? <div className="text-gray-400 italic">blank</div>
                      : <div className="text-gray-900">“{l.written}”</div>}
                    {l.sheet_total != null && <div className="text-xs text-gray-500">= {fmtN(l.sheet_total)} {l.sheet_unit || l.unit}</div>}
                  </td>
                  <td className="px-2 py-2 text-right whitespace-nowrap">
                    {l.inventory_item_id ? <>{fmtN(l.app_has)} <span className="text-xs text-gray-400">{l.unit}</span></> : '—'}
                  </td>
                  <td className="px-2 py-2">
                    {matches ? (
                      <span className="text-xs text-green-700 flex items-center gap-1"><CheckCircle size={13} /> matches</span>
                    ) : l.inventory_item_id && !l.locked ? (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <select className="input py-1 text-xs w-auto" value={r.kind} onChange={e => set(l.key, { kind: e.target.value, on: true })}>
                          {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                        </select>
                        <input className="input py-1 text-xs w-20" inputMode="decimal" value={r.qty} placeholder="qty"
                          onChange={e => set(l.key, { qty: e.target.value, on: e.target.value !== '' })} />
                        <span className="text-xs text-gray-400">{l.unit}</span>
                      </div>
                    ) : null}
                    {l.rework && (
                      <label className="mt-1.5 flex items-center gap-1.5 flex-wrap text-xs text-sky-800 bg-sky-50 border border-sky-200 rounded-md px-2 py-1 w-fit">
                        <input type="checkbox" checked={!!r.rwOn} onChange={e => set(l.key, { rwOn: e.target.checked })} />
                        Put in the rework bin
                        <input className="input py-0.5 text-xs w-16" inputMode="numeric" value={r.rwQty}
                          onChange={e => set(l.key, { rwQty: e.target.value, rwOn: e.target.value !== '' })} />
                        <span className="text-sky-600">{l.unit}</span>
                      </label>
                    )}
                    {l.flags.length > 0 && (
                      <ul className="mt-1 space-y-0.5">
                        {l.flags.map((f, i) => <li key={i} className="text-[11px] text-amber-700">{f}</li>)}
                      </ul>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {(review.notes_written?.length > 0 || review.notes) && (
        <div className="text-xs text-gray-600 space-y-1">
          {review.notes_written?.length > 0 && <div><b>Written on the sheet:</b> {review.notes_written.join(' · ')}</div>}
          {review.notes && <div><b>Reader's notes:</b> {review.notes}</div>}
        </div>
      )}

      {error && <div className="p-2 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">{error}</div>}

      <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
        <div className="text-xs text-gray-500">{matchCount} line{matchCount === 1 ? '' : 's'} match the app · {total} change{total === 1 ? '' : 's'} ticked{reworkChosen.length ? ` (${reworkChosen.length} into the rework bin)` : ''}</div>
        <div className="flex gap-2 flex-wrap">
          <button className="btn-secondary" onClick={onRetake} disabled={saving}><RotateCcw size={14} /> Take the photo again</button>
          <button className="btn-primary bg-indigo-600 hover:bg-indigo-700 border-indigo-600" onClick={approve} disabled={saving}>
            {saving ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle size={15} />}
            {total ? `Approve ${total} change${total === 1 ? '' : 's'} and continue` : 'Nothing to change — continue'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── On the Inventory QC screen once the sheet is dealt with ───────────────────
export function SheetBox({ sheet, editable, onAddAnother }) {
  if (!sheet) return null;
  return (
    <div className="border border-indigo-100 bg-indigo-50/30 rounded-lg px-3 py-2 text-xs text-gray-700 flex items-center justify-between gap-3 flex-wrap">
      <span className="flex items-center gap-1.5 flex-wrap">
        <FileText size={13} className="text-indigo-500" />
        {sheet.status === 'skipped' ? (
          <>No inventory sheet — {sheet.skip_reason} <span className="text-gray-400">({sheet.created_by_name || '—'}, {fmtDateTime(sheet.created_at)})</span></>
        ) : sheet.status === 'applied' ? (
          <>Inventory sheet approved{sheet.applied_by_name ? ` by ${sheet.applied_by_name}` : ''} · {fmtDateTime(sheet.applied_at)}
            {' · '}{sheet.changes_applied.length ? `${sheet.changes_applied.length} change${sheet.changes_applied.length === 1 ? '' : 's'} from it` : 'matched, nothing changed'}</>
        ) : <>Inventory sheet waiting for approval</>}
        {sheet.file_path && (
          <a href={`/uploads/${sheet.file_path}`} target="_blank" rel="noopener noreferrer" className="text-brand-600 hover:underline ml-1">View photo</a>
        )}
      </span>
      {editable && (
        <button className="text-brand-600 hover:underline" onClick={onAddAnother}>{sheet.status === 'skipped' ? 'Add a sheet' : 'Add another sheet'}</button>
      )}
    </div>
  );
}
