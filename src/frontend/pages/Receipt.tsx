import { useState, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Camera, Upload, Loader2, ScanLine, Share, Plus, Trash2, PackagePlus, Check } from 'lucide-react';
import { api } from '../lib/api';
import { parseReceiptText, parseAmount, type ReceiptItem } from '../lib/receiptParse';
import { useCurrency } from '../hooks/useCurrency';
import { useI18n } from '../i18n/I18nContext';

type Phase = 'capture' | 'processing' | 'review';

// OCR runs fully on-device via tesseract.js (WASM) — no receipt photo ever
// leaves the phone for recognition. Worker, core and language data are served
// from the app itself (/tesseract, cached by the service worker after first
// use), so a scan needs no internet access. The library is imported lazily so
// its worker only loads when a scan actually starts.
async function ocrReceipt(image: string): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker(['deu', 'eng'], undefined, {
    workerPath: '/tesseract/worker.min.js',
    corePath: '/tesseract',
    langPath: '/tesseract/lang',
  });
  try {
    const { data } = await worker.recognize(image);
    return data.text;
  } finally {
    await worker.terminate();
  }
}

export default function Receipt() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { money } = useCurrency();
  const fileRef = useRef<HTMLInputElement>(null);
  // When opened from a list (/receipt?list=<id>) the saved receipt is attached
  // to that list and its lines auto-tick matching list items.
  const [searchParams] = useSearchParams();
  const listId = searchParams.get('list');

  const [phase, setPhase] = useState<Phase>('capture');
  const [preview, setPreview] = useState<string | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [items, setItems] = useState<ReceiptItem[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [scanFailed, setScanFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [addedToStock, setAddedToStock] = useState(false);
  const [matchInfo, setMatchInfo] = useState<{ matched: number; total: number } | null>(null);

  async function handleFile(file: File) {
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      setPreview(dataUrl);
      setPhoto(file);
      setPhase('processing');
      setScanFailed(false);
      try {
        const text = await ocrReceipt(dataUrl);
        const parsed = parseReceiptText(text);
        setItems(parsed.items);
        setTotal(parsed.total);
        if (parsed.items.length === 0) setScanFailed(true);
        setPhase('review');
      } catch (err) {
        console.error('[receipt] OCR failed:', err);
        setScanFailed(true);
        setItems([]);
        setTotal(null);
        setPhase('review');
      }
    };
    reader.readAsDataURL(file);
  }

  function updateItem(index: number, patch: Partial<ReceiptItem>) {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, ...patch } : it)));
  }

  // The saved total follows the human's edits: if they corrected prices, the
  // sum of the rows is more truthful than what the OCR read off the paper.
  const itemsSum = Math.round(items.reduce((s, i) => s + i.price, 0) * 100) / 100;

  async function handleSave() {
    if (!photo) return;
    setSaving(true);
    try {
      const confirmed = items.filter((i) => i.name.trim());
      const res = await api.uploadReceipt(photo, {
        items: confirmed,
        total: total ?? (items.length > 0 ? itemsSum : null),
        list_id: listId ?? undefined,
      });
      if (res.matches) {
        setMatchInfo({ matched: res.matches.matched.length, total: confirmed.length });
        qc.invalidateQueries({ queryKey: ['items', listId] });
        qc.invalidateQueries({ queryKey: ['lists'] });
      }
      setSaved(true);
    } catch (err) {
      console.error('[receipt] save failed:', err);
    } finally {
      setSaving(false);
    }
  }

  async function handleAddToStock() {
    const valid = items.filter((i) => i.name.trim() && i.quantity > 0);
    if (valid.length === 0) return;
    try {
      await Promise.all(valid.map((i) => api.addStock({ name: i.name.trim(), quantity: i.quantity, unit: i.unit ?? undefined })));
      qc.invalidateQueries({ queryKey: ['stock'] });
      setAddedToStock(true);
    } catch (err) {
      console.error('[receipt] add to stock failed:', err);
    }
  }

  async function handleShare() {
    if (!photo) return;
    try {
      if (navigator.canShare?.({ files: [photo] })) {
        await navigator.share({ files: [photo], title: t('receipt.title') });
      }
    } catch {
      // User dismissed the share sheet — nothing to do.
    }
  }

  function reset() {
    setPhase('capture');
    setPreview(null);
    setPhoto(null);
    setItems([]);
    setTotal(null);
    setScanFailed(false);
    setSaved(false);
    setAddedToStock(false);
    setMatchInfo(null);
  }

  const canShare = photo && typeof navigator.canShare === 'function' && navigator.canShare({ files: [photo] });

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <div className="px-3.5" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between min-h-[38px]">
          <button onClick={() => navigate(-1)} className="flex items-center gap-0.5 text-forest-500 text-[15px]">
            <ChevronLeft size={18} strokeWidth={2.2} /> {t('receipt.back')}
          </button>
          <span className="text-[15px] font-semibold">{t('receipt.title')}</span>
          {/* Share only exists once there is a photo to share. */}
          {canShare ? (
            <button onClick={handleShare} className="hbtn" aria-label={t('family.share')}>
              <Share size={14} strokeWidth={1.7} />
            </button>
          ) : <span className="w-[30px]" />}
        </div>
      </div>

      <div className="lt-block">
        <h1>{t('receipt.title')}</h1>
        <p className="sub">{t('receipt.subtitle')}</p>
      </div>

      <div className="flex-1 px-3.5 pt-2 pb-6 overflow-y-auto scroll-container">
        <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden"
          onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); }} />

        {phase === 'capture' && (
          <>
            {/* Scan hero — the camera is the primary action, upload secondary */}
            <div className="scan-hero">
              <span className="scan-ic"><ScanLine size={20} strokeWidth={1.9} /></span>
              <h2 className="scan-t">{t('receipt.takePhoto')}</h2>
              <p className="scan-s">{t('receipt.takePhotoHint')}</p>
              <button aria-label={t('receipt.takePhoto')} className="scan-cam"
                onClick={() => { fileRef.current?.setAttribute('capture', 'environment'); fileRef.current?.click(); }}>
                <Camera size={28} strokeWidth={1.9} />
              </button>
            </div>

            <button onClick={() => { fileRef.current?.removeAttribute('capture'); fileRef.current?.click(); }}
              className="gbtn mt-3 flex items-center justify-center gap-2">
              <Upload size={17} strokeWidth={1.9} />
              {t('receipt.upload')}
            </button>

            <p className="text-center text-xs text-[var(--color-label-3)] mt-6">{t('receipt.onDevice')}</p>
          </>
        )}

        {phase === 'processing' && (
          <>
            <div className="grp overflow-hidden">
              {preview && <img src={preview} alt={t('common.receiptPhotoAlt')} className="w-full" />}
            </div>
            <div className="flex items-center justify-center gap-2 py-4">
              <Loader2 size={16} className="text-forest-500 animate-spin" />
              <span className="text-sm text-muted">{t('receipt.processing')}</span>
            </div>
          </>
        )}

        {phase === 'review' && (
          <>
            {preview && (
              <div className="grp overflow-hidden mb-3">
                <img src={preview} alt={t('common.receiptPhotoAlt')} className="w-full max-h-56 object-cover" />
              </div>
            )}

            {scanFailed && (
              <p className="text-center text-sm text-muted py-2">{t('receipt.scanFailed')}</p>
            )}

            {/* Money spent — from the receipt's total line, or the sum of the
                (corrected) rows when the paper gave us none. */}
            <div className="feat flex items-center justify-between mb-3">
              <span className="text-[13px] font-semibold">{t('receipt.totalSpent')}</span>
              <input
                type="text" inputMode="decimal"
                value={total === null ? '' : String(total)}
                onChange={(e) => {
                  const v = e.target.value.trim();
                  setTotal(v === '' ? null : (parseAmount(v) || 0));
                }}
                placeholder={items.length > 0 ? money(itemsSum) : '0.00'}
                className="w-24 text-right text-[15px] font-bold text-forest-500 bg-transparent outline-none tabular-nums"
                aria-label={t('receipt.totalSpent')}
              />
            </div>

            <p className="sh">{t('receipt.detectedItems')}</p>
            <p className="text-xs text-[var(--color-label-3)] mb-2 px-1">{t('receipt.editHint')}</p>
            <div className="grp mb-3">
              {items.map((item, i) => (
                <div key={i} className="row !items-center gap-2">
                  <input
                    type="text" value={item.name}
                    onChange={(e) => updateItem(i, { name: e.target.value })}
                    className="flex-1 min-w-0 bg-transparent text-[14px] font-medium outline-none"
                    aria-label={t('search.itemNamePlaceholder')}
                  />
                  <input
                    type="number" value={item.quantity} min={0} step="any"
                    onChange={(e) => updateItem(i, { quantity: Number(e.target.value) || 0 })}
                    className="w-14 text-center text-[13px] bg-[var(--color-fill)] rounded-md py-1 outline-none tabular-nums"
                    aria-label={t('addItem.qty')}
                  />
                  {item.unit && <span className="text-[11px] text-[var(--color-label-3)]">{item.unit}</span>}
                  <input
                    type="number" value={item.price} min={0} step="0.01"
                    onChange={(e) => updateItem(i, { price: Number(e.target.value) || 0 })}
                    className="w-16 text-right text-[13px] bg-[var(--color-fill)] rounded-md py-1 outline-none tabular-nums"
                    aria-label={t('addItem.price')}
                  />
                  <button onClick={() => setItems((prev) => prev.filter((_, j) => j !== i))}
                    className="text-[var(--color-label-3)] shrink-0" aria-label={t('common.delete')}>
                    <Trash2 size={14} strokeWidth={1.8} />
                  </button>
                </div>
              ))}
              <div className="row justify-center" onClick={() => setItems((prev) => [...prev, { name: '', quantity: 1, unit: null, price: 0 }])}>
                <span className="flex items-center gap-1.5 text-forest-500 text-[13px] font-semibold py-0.5">
                  <Plus size={14} strokeWidth={2.2} /> {t('receipt.addRow')}
                </span>
              </div>
            </div>

            {saved ? (
              <div className="py-3">
                <div className="flex items-center justify-center gap-2 text-forest-500 text-sm font-semibold">
                  <Check size={16} strokeWidth={2.4} /> {t('receipt.saved')}
                </div>
                {/* Auto-tick summary — only for list-attached receipts. */}
                {matchInfo && (
                  <p className="text-center text-xs text-muted mt-1.5">
                    {t('receipt.matchedChecked', { matched: matchInfo.matched, total: matchInfo.total })}
                  </p>
                )}
              </div>
            ) : (
              <button onClick={handleSave} disabled={saving || !photo} className="cta">
                {saving ? <Loader2 size={16} className="animate-spin mx-auto" /> : t('receipt.save')}
              </button>
            )}

            {items.some((i) => i.name.trim() && i.quantity > 0) && (
              <button onClick={handleAddToStock} disabled={addedToStock}
                className="gbtn mt-2 flex items-center justify-center gap-2 disabled:opacity-60">
                {addedToStock ? <Check size={16} strokeWidth={2.2} /> : <PackagePlus size={16} strokeWidth={1.9} />}
                {addedToStock ? t('receipt.addedToStock') : t('receipt.addAllToStock')}
              </button>
            )}

            <button onClick={reset} className="w-full text-center text-[13px] text-muted mt-4">
              {t('receipt.tryAnother')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
