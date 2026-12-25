import { useEffect, useRef, useState } from 'react';
import api, { uploadApi } from '../lib/api';
import { pinsFromCard, noInventoryItem, NO_INVENTORY_NOTE } from '../lib/utils';
import Modal from './ui/Modal';
import StockTag, { StockNote } from './StockTag';
import { FittingsNeeded } from './HeaterFittings';
import { normalizeFittings, fittingParts, sleeveByWeight } from '../lib/heaterFittings';
import { Upload, Package, X, FileText } from 'lucide-react';

// Design uploads a reference drawing for an order item AND selects the inventory
// that item consumes. Inventory deducts when the owner approves the drawing.
// fileOptional: finished-goods orders may record the inventory without a file.
// inventoryOptional: a replacement made from a customer query may keep no list —
// it can use the material sent back (owner, 26 Oct 2026; server lib/bom.js).
export default function DrawingUploadModal({ orderId, item, label = 'Upload Drawing', fileOptional = false, fgOrder = fileOptional, inventoryOptional = false, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [inventoryItems, setInventoryItems] = useState([]);
  const [selected, setSelected] = useState({}); // { [id]: qty }
  const [reworkOf, setReworkOf] = useState({}); // { [id]: portion of qty drawn from the part's rework bin }
  const [invSearch, setInvSearch] = useState('');
  const [showInvDropdown, setShowInvDropdown] = useState(false);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  // What the inventory rules did with the list (owner, 1 Oct 2026).
  const [result, setResult] = useState(null);
  const fileRef = useRef(null);
  // The heater's fittings (owner, 12 Oct 2026): each needs its part on the list.
  const [fittings, setFittings] = useState(normalizeFittings(item?.fittings));
  // A 6 mm heater takes no inventory: its drawing goes up with no list.
  const sixMm = noInventoryItem(item);

  useEffect(() => {
    api.get('/inventory').then(r => setInventoryItems(r.data)).catch(() => {});
    // Pre-fill the item's existing inventory selection (e.g. re-uploading a rejected drawing)
    if (orderId && item?.id) {
      api.get(`/orders/${orderId}/items`)
        .then(r => {
          const found = (r.data || []).find(it => String(it.id) === String(item.id));
          if (found) setFittings(normalizeFittings(found.fittings));
          if (found?.inventory_items?.length) {
            setSelected(Object.fromEntries(found.inventory_items.map(i => [i.id, i.qty || ''])));
            setReworkOf(Object.fromEntries(found.inventory_items.filter(i => Number(i.rework_qty) > 0).map(i => [i.id, i.rework_qty])));
          }
        }).catch(() => {});
    }
  }, [orderId, item]);

  // Terminal pins are not on the list any more — they come from the job card (owner, 8 Oct 2026).
  const isRegularPin = (i) => pinsFromCard(orderId) && (i?.category || '').trim().toLowerCase() === 'terminal pin';
  const filteredInventory = inventoryItems.filter(i => !isRegularPin(i)).filter(i =>
    (i.item_code || '').toLowerCase().includes(invSearch.toLowerCase()) ||
    (i.name || '').toLowerCase().includes(invSearch.toLowerCase()) ||
    (i.category || '').toLowerCase().includes(invSearch.toLowerCase())
  ).slice(0, 10);

  const toggle = (id) => setSelected(prev => {
    if (id in prev) { const n = { ...prev }; delete n[id]; setReworkOf(r => { const c = { ...r }; delete c[id]; return c; }); return n; }
    return { ...prev, [id]: '' };
  });
  // What this item may claim from the bin: what is free, plus what its own
  // line already holds (re-uploading a rejected drawing keeps the claim).
  const reworkMax = (i) => (Number(i.rework_free) || 0) + (Number(reworkOf[i.id]) || 0);
  const setQty = (id, qty) => setSelected(prev => ({ ...prev, [id]: qty }));
  const selectedList = inventoryItems.filter(i => i.id in selected && !isRegularPin(i));
  // Fins need no qty — they always go by tube length, on every order (owner,
  // 9 Oct 2026); on a finished-goods order by the store heaters' job cards.
  const isFins = (i) => (i?.category || '').trim().toLowerCase() === 'finns';
  const finsIds = new Set(inventoryItems.filter(isFins).map(i => String(i.id)));
  // A Cap heater's sleeve is taken by inch at Nut Washer — length per piece ×
  // the card's qty (owner, 19 Oct 2026) — no quantity here, like the fins.
  const byWeight = (i) => !fgOrder && sleeveByWeight(fittings, i);
  const weightIds = new Set(inventoryItems.filter(byWeight).map(i => String(i.id)));
  // Every production BOM must include a terminal pin (finished-goods exempt —
  // fileOptional marks FG orders, where the heater is already built). Which pin
  // depends on the item's remark: any variation of "heavy terminal pin" there
  // means the Heavy Terminal Pin category is required; otherwise the regular one.
  // From 8 Oct 2026 the regular pin comes from the job card and leaves stock at
  // Spot — only a Heavy Terminal Pin the remark calls for is still asked for.
  const needsHeavyPin = /heavy[\s\-_.]*terminal[\s\-_.]*pin/i.test(item?.remark || '');
  // Orders up to ORD-160-26 keep the old rule: a regular pin on every list.
  const newPins = pinsFromCard(orderId);
  const requiredPinCat = needsHeavyPin ? 'heavy terminal pin' : (newPins ? null : 'terminal pin');
  const hasTerminalPin = !requiredPinCat || selectedList.some(i => (i?.category || '').trim().toLowerCase() === requiredPinCat);

  // A blank Qty with a number in the rework box means the whole line comes
  // from the rework bin, so the rework number is the line's Qty (owner, 3 Oct 2026).
  const lineQty = (id) => {
    const s = selected[id];
    const q = parseFloat(s);
    const rw = parseInt(reworkOf[id], 10);
    if ((s === '' || s == null || q === 0) && rw > 0) return rw;
    return q;
  };
  const handleUpload = async () => {
    if (!file && !fileOptional) return setError('Please choose a drawing file');
    const ids = sixMm ? [] : Object.keys(selected);
    if (ids.length === 0 && !inventoryOptional && !sixMm) return setError('Select at least one inventory item for this drawing');
    const missingQty = ids.filter(id => !finsIds.has(String(id)) && !weightIds.has(String(id)) && !(lineQty(id) > 0));
    if (missingQty.length) return setError('Enter a quantity for every selected inventory item');
    if (!fileOptional && !inventoryOptional && !sixMm && !hasTerminalPin) {
      return setError(needsHeavyPin
        ? 'This item\'s remark calls for a Heavy Terminal Pin — add one from the Heavy Terminal Pin category.'
        : 'A Terminal Pin is required — add one from the Terminal Pin category to this item\'s inventory.');
    }
    const fitMissing = fileOptional || inventoryOptional || sixMm ? [] : fittingParts(fittings, selectedList).filter(p => !p.ok);
    if (fitMissing.length) return setError(`This heater's fittings need these on the list: ${fitMissing.map(p => p.text).join(', ')} — add one of each.`);

    const inventory_item_ids = ids.map(id => ({ id: parseInt(id), qty: finsIds.has(String(id)) || weightIds.has(String(id)) ? 0 : lineQty(id),
      rework_qty: parseInt(reworkOf[id], 10) || 0 }));
    const fd = new FormData();
    if (file) fd.append('file', file);
    fd.append('item_id', item.id);
    fd.append('inventory_item_ids', JSON.stringify(inventory_item_ids));
    if (notes) fd.append('notes', notes);

    setUploading(true);
    setError('');
    try {
      const r = await uploadApi.post(`/orders/${orderId}/drawings`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      if (r.data?.summary && !r.data.fresh) { setResult(r.data); setUploading(false); return; }
      onDone?.();
    } catch (err) {
      setError(err.response?.data?.error || 'Upload failed');
      setUploading(false);
    }
  };

  if (result) {
    const moved = result.mode === 'difference' && (result.moves?.length || result.short?.length);
    return (
      <Modal open title={label} onClose={() => onDone?.()} size="lg">
        <div className="space-y-4">
          <div className={`rounded-lg border px-3 py-2.5 text-sm ${moved ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-green-50 border-green-200 text-green-800'}`}>
            <div className="font-medium mb-0.5">Drawing uploaded — inventory saved</div>
            <div>{result.summary.charAt(0).toUpperCase() + result.summary.slice(1)}.</div>
          </div>
          <p className="text-xs text-gray-500">This is also written on the order's timeline.</p>
          <button type="button" className="btn-primary w-full" onClick={() => onDone?.()}>Done</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open title={label} onClose={onClose} size="lg">
      <div className="space-y-4">
        <div className="text-sm text-gray-500">
          Item: <span className="font-mono font-medium text-gray-700">{item?.drawing_number || `Item ${item?.id}`}</span>
        </div>

        {/* File picker */}
        <div>
          <label className="label">Drawing file {fileOptional
            ? <span className="text-gray-400 font-normal">(optional for finished-goods orders)</span>
            : <span className="text-red-500">*</span>}</label>
          <div
            className={`border-2 border-dashed rounded-xl p-5 text-center cursor-pointer transition-colors ${
              file ? 'border-green-300 bg-green-50' : 'border-gray-200 hover:border-brand-400 hover:bg-brand-50'
            }`}
            onClick={() => fileRef.current?.click()}
          >
            {file ? (
              <div className="flex flex-col items-center gap-1 text-sm">
                <FileText size={24} className="text-green-500" />
                <span className="font-medium text-green-800">{file.name}</span>
                <span className="text-xs text-gray-400">Click to change</span>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-1 text-gray-400">
                <Upload size={22} />
                <p className="text-sm font-medium text-gray-500">Click to select drawing</p>
                <p className="text-xs">PDF, JPG, PNG, DWG, DXF</p>
              </div>
            )}
          </div>
          <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.dwg,.dxf" className="hidden"
            onChange={e => { setFile(e.target.files[0] || null); setError(''); }} />
        </div>

        {sixMm && (
          <p className="text-xs rounded-lg px-3 py-2 border text-sky-800 bg-sky-50 border-sky-200 flex items-center gap-1.5">
            <Package size={13} /> {NO_INVENTORY_NOTE}
          </p>
        )}
        {/* Inventory selector */}
        <div className={sixMm ? 'hidden' : ''}>
          <label className="label flex items-center gap-1.5">
            <Package size={13} /> Inventory consumed by this item {inventoryOptional
              ? <span className="text-gray-400 font-normal">(optional)</span>
              : <span className="text-red-500">*</span>}
          </label>
          {inventoryOptional && (
            <p className="text-[11px] mb-1.5 rounded-lg px-2 py-1 border text-sky-800 bg-sky-50 border-sky-200">
              Replacement for a customer query — adding inventory is optional: it can use the material sent back. Add only what is taken from stock.
            </p>
          )}
          {!fileOptional && !inventoryOptional && (requiredPinCat ? (
            <p className={`text-[11px] mb-1.5 rounded-lg px-2 py-1 border ${hasTerminalPin ? 'text-green-700 bg-green-50 border-green-200' : 'text-amber-700 bg-amber-50 border-amber-200'}`}>
              {hasTerminalPin ? `✓ ${needsHeavyPin ? 'Heavy Terminal Pin' : 'Terminal Pin'} included`
                : needsHeavyPin ? 'This item\'s remark calls for a HEAVY Terminal Pin — one from the Heavy Terminal Pin category is compulsory.'
                : 'A Terminal Pin part is compulsory in every item\'s inventory.'}
            </p>
          ) : (
            <p className="text-[11px] mb-1.5 rounded-lg px-2 py-1 border text-gray-600 bg-gray-50 border-gray-200">
              Terminal pins are not added here — each job card's pins come from the job card and leave stock at Spot (stage 4), like the tube.
            </p>
          ))}
          {!fileOptional && !inventoryOptional && <FittingsNeeded value={fittings} invRows={selectedList} />}
          <div className="relative">
            <input className="input" placeholder="Search inventory by code or name..."
              value={invSearch}
              onChange={e => { setInvSearch(e.target.value); setShowInvDropdown(true); }}
              onFocus={() => setShowInvDropdown(true)}
              onFocusCapture={() => setShowInvDropdown(true)}
              onBlur={() => setTimeout(() => setShowInvDropdown(false), 150)} />
            {showInvDropdown && invSearch && (
              <div className="absolute z-10 w-full bg-white border border-gray-200 rounded-lg shadow-lg mt-1 max-h-52 overflow-y-auto">
                {filteredInventory.length === 0 ? (
                  <div className="px-3 py-2 text-sm text-gray-400">No matches</div>
                ) : filteredInventory.map(i => (
                  <button key={i.id} type="button"
                    className="w-full text-left px-3 py-2 text-sm hover:bg-brand-50 flex items-center justify-between"
                    onMouseDown={() => { toggle(i.id); setInvSearch(''); }}>
                    <span><span className="font-mono">{i.item_code}</span> — {i.name}
                    <StockTag item={i} orderId={orderId} />
                    {Number(i.rework_free) > 0 && <span className="ml-1.5 text-[10px] font-semibold bg-sky-100 text-sky-800 rounded px-1.5 py-0.5">REWORK {i.rework_qty} · {i.rework_free} free</span>}</span>
                    {i.id in selected && <span className="text-xs text-green-600">added</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedList.length > 0 && (
            <div className="mt-2 space-y-1.5">
              {selectedList.map(i => (
                <div key={i.id} className="flex items-center gap-2 bg-gray-50 rounded-lg px-2.5 py-1.5">
                  <span className="text-sm flex-1 truncate"><span className="font-mono">{i.item_code}</span> — {i.name}</span>
                  <StockNote item={i} orderId={orderId} qty={isFins(i) || byWeight(i) ? null : lineQty(i.id)} />
                  {byWeight(i) ? (
                    <span className="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded px-2 py-1 whitespace-nowrap"
                      title="This heater has a Cap: production enters the sleeve length per piece at Nut Washer, and that length × the card's quantity is taken from stock">
                      auto — by inch at Nut Washer
                    </span>
                  ) : isFins(i) ? (
                    <span className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2 py-1 whitespace-nowrap"
                      title={fgOrder ? "By the tube length of the job cards the store heaters were made on, oldest first" : "Deducts automatically from the tube length when the card completes its last stage"}>
                      {fgOrder ? "auto — by store heaters' length" : 'auto — by tube length'}
                    </span>
                  ) : (
                    <>
                      <input className="input w-24 text-sm py-1" type="number" min="0" step="any" placeholder={parseInt(reworkOf[i.id], 10) > 0 ? String(parseInt(reworkOf[i.id], 10)) : 'Qty'}
                        value={selected[i.id]} onChange={e => setQty(i.id, e.target.value)} />
                      <span className="text-xs text-gray-400 w-8">{i.unit}</span>
                      {reworkMax(i) > 0 && (
                        <span className="flex items-center gap-1" title={`${i.rework_free} free in the rework bin`}>
                          <input className="input w-20 text-sm py-1 border-sky-300" type="number" min="0" max={reworkMax(i)} step="1" placeholder="0"
                            value={reworkOf[i.id] || ''} onChange={e => setReworkOf(r => ({ ...r, [i.id]: e.target.value }))} />
                          <span className="text-[10px] text-sky-700 whitespace-nowrap">from rework · {reworkMax(i)} free</span>
                        </span>
                      )}
                    </>
                  )}
                  <button type="button" className="p-1 text-gray-400 hover:text-red-600" onClick={() => toggle(i.id)}>
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Notes */}
        <div>
          <label className="label">Notes <span className="text-gray-400 font-normal">(optional)</span></label>
          <input className="input" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Any note for this drawing..." />
        </div>

        {error && <p className="text-red-600 text-sm bg-red-50 px-3 py-2 rounded-lg">{error}</p>}

        <div className="flex gap-3 pt-1">
          <button type="button" className="btn-secondary flex-1" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary flex-1" onClick={handleUpload} disabled={uploading}>
            {uploading ? 'Uploading…' : (!file && fileOptional) ? 'Save Inventory Selection' : 'Upload Drawing'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
