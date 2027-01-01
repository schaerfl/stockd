import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { isMeasured, loadReader, packSize, productCode } from '../lib/barcode';
import { guessCategory } from '../lib/foodCategory';
import { suggestNames } from '../lib/productNames';
import { Check, Xmark } from '../lib/ui-icons';
import { useI18n } from '../i18n/I18nContext';
import Modal from './Modal';
import Stepper from './Stepper';

type Lookup = Omit<Awaited<ReturnType<typeof api.getBarcode>>, 'source'> & { source: 'household' | 'openfoodfacts' | 'unknown' | 'failed' };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
// A pack that is still in the picture after it was dealt with is not read again.
const REST_MS = 1500;

// Reads barcodes one after the other, into and out of the stock or, with a
// listId, onto that list. The picture never leaves the device.
export default function ScanSheet({ listId, onClose }: { listId?: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<'starting' | 'on' | 'none' | 'noReader'>('starting');
  const [using, setUsing] = useState(false);
  const [typed, setTyped] = useState('');
  const [badCode, setBadCode] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [product, setProduct] = useState<Lookup | null>(null);
  const [name, setName] = useState('');
  const [qty, setQty] = useState(1);
  // Stock kept in grams or litres: what was typed, or null for the size of the pack.
  const [typedAmount, setTypedAmount] = useState<string | null>(null);
  const [expiry, setExpiry] = useState('');
  const [done, setDone] = useState('');

  const { data: stock = [] } = useQuery({ queryKey: ['stock'], queryFn: api.getStock });
  const { data: history = [] } = useQuery({ queryKey: ['searchItems', ''], queryFn: () => api.searchItems({}) });
  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: api.getCategories });
  const { data: groups = [] } = useQuery({ queryKey: ['items', listId], queryFn: () => api.getItems(listId!), enabled: !!listId });

  const inStock = stock.find((s) => same(s.name, name));
  const onList = groups.some((g) => g.items.some((i) => !i.is_checked && same(i.name, name)));
  const measured = !listId && isMeasured(inStock?.unit);
  const pack = product && isMeasured(inStock?.unit) ? packSize(product.amount, inStock!.unit!) : null;
  const amountText = typedAmount ?? String((measured && pack) || '');
  const amount = measured ? Math.round(Number(amountText.replace(',', '.')) * 100) / 100 : using ? 1 : qty;

  // ---- Camera: runs as long as the sheet is open, reads only while no product is shown.
  const reading = useRef(true);
  reading.current = code === null;
  const last = useRef({ code: '', at: 0 });
  const found = useRef<(code: string) => void>(() => {});
  found.current = (c) => { navigator.vibrate?.(40); open(c); };

  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    const stop = () => stream?.getTracks().forEach((track) => track.stop());
    (async () => {
      try {
        // Missing without HTTPS, refused by the user, or no camera at all.
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
      } catch {
        if (!over) setCamera('none');
        return;
      }
      if (over) return stop();
      const el = video.current!;
      el.srcObject = stream;
      await el.play().catch(() => {});
      let read;
      try {
        read = await loadReader();
      } catch {
        stop();
        if (!over) setCamera('noReader');
        return;
      }
      if (over) return;
      setCamera('on');
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      let before: string | null = null;
      const tick = async () => {
        if (reading.current && el.videoWidth) {
          const scale = Math.min(1, 1280 / Math.max(el.videoWidth, el.videoHeight));
          canvas.width = Math.round(el.videoWidth * scale);
          canvas.height = Math.round(el.videoHeight * scale);
          ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
          const c = await read(ctx.getImageData(0, 0, canvas.width, canvas.height)).catch(() => null);
          if (over) return;
          // Now and then a blurred picture gives a wrong but valid number, so it
          // has to be the same twice in a row.
          const sure = c !== null && c === before;
          before = c;
          if (sure) {
            const again = c === last.current.code && Date.now() - last.current.at < REST_MS;
            last.current = { code: c, at: Date.now() };
            if (!again && reading.current) found.current(c);
          }
        }
        timer = setTimeout(tick, 120);
      };
      tick();
    })();
    return () => { over = true; clearTimeout(timer); stop(); };
  }, []);

  // ---- One product
  const current = useRef('');
  async function open(c: string) {
    current.current = c;
    reading.current = false;
    save.reset();
    setCode(c); setProduct(null); setDone(''); setBadCode(false); setTyped(''); setQty(1); setTypedAmount(null); setExpiry('');
    let p: Lookup;
    try {
      p = await api.getBarcode(c, locale);
    } catch (err: any) {
      p = { code: c, source: err?.status === 404 ? 'unknown' : 'failed', name: '', brand: '', generic: '', amount: '' };
    }
    if (current.current !== c) return;
    setProduct(p);
    setName(p.name);
  }

  function next() {
    current.current = '';
    last.current.at = Date.now();
    setCode(null);
    setProduct(null);
  }

  const save = useMutation({
    mutationFn: async () => {
      const label = name.trim();
      const category = () => {
        const shelf = guessCategory(label) ?? guessCategory(product!.generic);
        return inStock?.category_id ?? history.find((h) => same(h.name, label))?.category_id ?? categories.find((c) => c.name === shelf)?.id;
      };
      const withUnit = (n: number) => (measured ? `${n} ${inStock!.unit}` : String(n));
      let message: string;
      if (listId) {
        // Ticked off, it is added to the stock: in grams if that is how the stock is kept.
        const wanted = pack ? { quantity: Math.round(pack * qty * 100) / 100, unit: inStock!.unit! } : { quantity: qty, unit: 'pcs' };
        await api.addItem(listId, { name: label, ...wanted, category_id: category() ?? undefined });
        message = t('scan.doneList', { name: label });
      } else if (using) {
        const left = Math.max(0, Math.round((inStock!.quantity - amount) * 100) / 100);
        await api.updateStock(inStock!.id, { quantity: left });
        message = t('scan.doneOut', { name: label, qty: withUnit(left) });
      } else {
        const now = await api.addStock({ name: label, quantity: amount, category_id: category() ?? undefined, expires_on: expiry || undefined });
        // The demo stores nothing and names no quantity.
        message = t('scan.doneIn', { name: label, qty: withUnit(now.quantity ?? (inStock?.quantity ?? 0) + amount) });
      }
      // Only a convenience for the next time, so it must not fail the scan.
      if (product!.source !== 'household' || !same(product!.name, label)) await api.nameBarcode(code!, label).catch(() => {});
      return message;
    },
    onSuccess: (message) => {
      setDone(message);
      next();
      for (const key of listId ? [['items', listId], ['lists'], ['searchItems']] : [['stock']]) qc.invalidateQueries({ queryKey: key });
    },
  });

  function lookUpTyped() {
    const c = productCode(typed);
    if (c) open(c); else setBadCode(true);
  }

  const names = product ? suggestNames(product, [...new Set([...stock, ...history].map((i) => i.name))]).filter((n) => !same(n, name)) : [];
  const details = product ? [product.brand, product.amount].filter(Boolean).join(' · ') : '';
  const atHome = (inStock?.quantity ?? 0) > 0;
  const missing = using && !atHome;
  const ready = !!name.trim() && !missing && !(listId && onList) && amount > 0 && !save.isPending;
  const live = camera === 'starting' || camera === 'on';

  return (
    <Modal align="end" onClose={onClose} className="bg-[var(--color-warm-100)] rounded-t-[28px] p-5 w-full max-w-lg modal-sheet max-h-[92%] overflow-y-auto"
      style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}>
      <div role="dialog" aria-modal="true" aria-labelledby="scan-title">
        <div className="sheet-grabber" />
        <div className="flex items-center justify-between mb-3">
          <h3 id="scan-title" className="text-lg font-bold text-forest-500">{t(listId ? 'scan.titleList' : 'scan.titleStock')}</h3>
          <button onClick={onClose} className="hbtn" aria-label={t('common.close')}><Xmark size={16} /></button>
        </div>

        {!listId && (
          <div className="seg mb-3">
            <button className={using ? '' : 'on'} aria-pressed={!using} onClick={() => setUsing(false)}>{t('scan.modeIn')}</button>
            <button className={using ? 'on' : ''} aria-pressed={using} onClick={() => setUsing(true)}>{t('scan.modeOut')}</button>
          </div>
        )}

        {/* Hidden, not removed, while a product is shown: the camera stays ready. */}
        <div hidden={code !== null}>
          {live && (
            <div className="relative rounded-[22px] overflow-hidden bg-black aspect-[4/3] mb-3">
              <video ref={video} playsInline muted className="absolute inset-0 w-full h-full object-cover" />
              <div aria-hidden="true" className="absolute inset-x-[12%] inset-y-[26%] rounded-[18px] border-[3px] border-white shadow-[0_0_0_999px_rgba(0,0,0,.35)]" />
              <p className="absolute inset-x-3 bottom-3 text-center text-white text-[15px] font-semibold">{t(camera === 'on' ? 'scan.hint' : 'scan.starting')}</p>
            </div>
          )}
          {!live && <p role="alert" className="text-[15px] mb-3">{t(camera === 'none' ? 'scan.noCamera' : 'scan.noReader')}</p>}
          <p role="status" className={done ? 'flex items-center gap-2 text-[15px] font-semibold text-[var(--color-tint)] mb-3' : ''}>
            {done && <><Check size={16} className="shrink-0" /><span className="min-w-0 break-words">{done}</span></>}
          </p>
          <form className="flex gap-2 items-end" onSubmit={(e) => { e.preventDefault(); lookUpTyped(); }}>
            <div className="flex-1 min-w-0">
              <label className="lbl" htmlFor="scan-code">{t('scan.manual')}</label>
              <input id="scan-code" className="input" inputMode="numeric" autoComplete="off" value={typed}
                aria-invalid={badCode} aria-describedby={badCode ? 'scan-bad' : undefined}
                onChange={(e) => { setTyped(e.target.value); setBadCode(false); }} />
            </div>
            <button type="submit" className="gbtn shrink-0" style={{ width: 'auto', height: 50 }} disabled={!typed.trim()}>{t('scan.lookUp')}</button>
          </form>
          {badCode && <p id="scan-bad" role="alert" className="text-[13px] text-[var(--color-warn)] mt-2">{t('scan.badCode')}</p>}
        </div>

        {code !== null && !product && <p role="status" className="text-center text-muted text-[15px] py-10">{t('scan.looking')}</p>}

        {code !== null && product && (
          <form onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate(); }}>
            {product.source !== 'household' && (
              <p className="text-[14px] text-[var(--color-label-2)] mb-3">
                {t(product.source === 'openfoodfacts' ? 'scan.new' : product.source === 'unknown' ? 'scan.unknown' : 'scan.lookupFailed')}
              </p>
            )}
            <label className="lbl" htmlFor="scan-name">{t('scan.name')}</label>
            <input id="scan-name" className="input" value={name} maxLength={200} autoComplete="off" onChange={(e) => setName(e.target.value)} />
            {names.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {names.map((n) => <button key={n} type="button" className="chip max-w-full" onClick={() => setName(n)}><span className="truncate">{n}</span></button>)}
              </div>
            )}
            {details && <p className="text-[13px] text-[var(--color-label-2)] mt-2">{details}</p>}
            {product.source === 'openfoodfacts' && (
              <a href={`https://world.openfoodfacts.org/product/${product.code}`} target="_blank" rel="noreferrer" className="inline-block py-1 text-[13px] text-[var(--color-label-2)] underline">{t('scan.source')}</a>
            )}

            <div role="status" className="text-[15px] font-semibold my-3 empty:hidden">
              {listId && onList ? t('scan.onList')
                : atHome ? t('scan.atHome', { qty: String(inStock!.quantity), unit: inStock!.unit || 'pcs' })
                : missing && name.trim() ? t('scan.notInStock', { name: name.trim() }) : ''}
            </div>

            {(!using || (measured && !missing)) && (
              <div className="grp my-3">
                {measured ? (
                  <div className="field">
                    <label htmlFor="scan-amount">{t('addItem.qty')} ({inStock!.unit})</label>
                    <input id="scan-amount" inputMode="decimal" autoComplete="off" value={amountText} placeholder={t('scan.amountHint')} onChange={(e) => setTypedAmount(e.target.value)} />
                  </div>
                ) : (
                <div className="row" style={{ cursor: 'default' }}>
                  <span className="nm"><span className="t">{t('addItem.qty')}</span></span>
                  <Stepper value={qty} onDec={() => setQty(Math.max(1, qty - 1))} onInc={() => setQty(Math.min(999, qty + 1))} decLabel={t('common.decrease')} incLabel={t('common.increase')} />
                </div>
                )}
                {!listId && !using && (
                  <>
                    <div className="h-px bg-[var(--color-separator)] mx-3.5" />
                    <div className="field">
                      <label htmlFor="scan-expiry">{t('stock.expiryDate')}</label>
                      <input id="scan-expiry" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
                    </div>
                  </>
                )}
              </div>
            )}
            {save.isError && <p role="alert" className="text-[13px] text-[var(--color-warn)] mb-2">{t('scan.error')}</p>}
            <div className="flex gap-2">
              <button type="button" onClick={next} disabled={save.isPending} className="gbtn flex-1">{t('scan.again')}</button>
              <button type="submit" className="cta flex-1" disabled={!ready}>
                {t(listId ? 'scan.toList' : using ? (measured ? 'scan.takeOut' : 'scan.useOne') : 'scan.toStock')}
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
