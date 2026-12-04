import { useState, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Camera, ImageIcon, Loader, PaperPlane2, Plus, Trash, Vault3, Check, ShieldCheck } from '../lib/ui-icons';
import PageHeader from '../components/PageHeader';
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
// A worker that dies (e.g. WASM refused to compile) never settles its
// promises, so the scan is also bounded by the worker's error handler and a
// timeout; either way the page falls back to manual entry.
const OCR_TIMEOUT_MS = 120_000;

async function ocrReceipt(image: string): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  let fail: (err: unknown) => void = () => {};
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  const timer = setTimeout(() => fail(new Error('Receipt scan timed out')), OCR_TIMEOUT_MS);
  let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
  try {
    worker = await Promise.race([
      createWorker(['deu', 'eng'], undefined, {
        workerPath: '/tesseract/worker.min.js',
        corePath: '/tesseract',
        langPath: '/tesseract/lang',
        errorHandler: (err: unknown) => fail(err),
      }),
      failed,
    ]);
    const { data } = await Promise.race([worker.recognize(image), failed]);
    return data.text;
  } finally {
    clearTimeout(timer);
    // terminate() can hang on a dead worker too; do not wait for it.
    void worker?.terminate().catch(() => {});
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

  const hasLines = items.some((i) => i.name.trim() && i.quantity > 0);

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <PageHeader
        title={phase === 'review' ? t('receipt.checkTitle') : t('receipt.title')}
        back={{ label: t('receipt.back'), onClick: () => navigate(-1) }}
        actions={
          <>
            {/* Share only exists once there is a photo to share. */}
            {canShare && (
              <button onClick={handleShare} className="hbtn" aria-label={t('family.share')}>
                <PaperPlane2 size={18} />
              </button>
            )}
            {phase === 'review' && (
              <button onClick={reset} className="h-11 px-2 text-[15px] font-bold text-[var(--color-tint)]">
                {t('receipt.retake')}
              </button>
            )}
          </>
        }
      />

      <div className="flex-1 px-4 pt-1 pb-6 overflow-y-auto scroll-container flex flex-col gap-3">
        <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden"
          onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); }} />

        {phase === 'capture' && (
          <>
            <div className="scan-hero flex flex-col items-center text-center gap-3 py-10 px-6">
              <span className="w-14 h-14 rounded-[18px] bg-[var(--color-tint-soft)] text-[var(--color-tint)] flex items-center justify-center">
                <Camera size={26} />
              </span>
              <h2 className="text-[20px] font-extrabold tracking-[-0.02em]">{t('receipt.subtitle')}</h2>
              <p className="text-[14px] leading-[1.45] text-[var(--color-label-2)] max-w-[260px]">{t('receipt.takePhotoHint')}</p>
            </div>

            <button className="cta flex items-center justify-center gap-2"
              onClick={() => { fileRef.current?.setAttribute('capture', 'environment'); fileRef.current?.click(); }}>
              <Camera size={18} /> {t('receipt.takePhoto')}
            </button>
            <button onClick={() => { fileRef.current?.removeAttribute('capture'); fileRef.current?.click(); }}
              className="gbtn flex items-center justify-center gap-2">
              <ImageIcon size={18} /> {t('receipt.upload')}
            </button>

            <p className="flex items-start gap-2.5 px-1 pt-1 text-[13px] leading-[1.45] text-[var(--color-label-2)]">
              <ShieldCheck size={16} className="shrink-0 mt-0.5" />
              {t('receipt.onDevice')}
            </p>
          </>
        )}

        {phase === 'processing' && (
          <>
            <div className="grp overflow-hidden">
              {preview && <img src={preview} alt={t('common.receiptPhotoAlt')} className="w-full" />}
            </div>
            <div className="flex items-center justify-center gap-2 py-4">
              <Loader size={16} className="text-[var(--color-tint)] animate-spin" />
              <span className="text-[14px] text-[var(--color-label-2)]">{t('receipt.processing')}</span>
            </div>
          </>
        )}

        {phase === 'review' && (
          <>
            {/* Money spent — from the receipt's total line, or the sum of the
                (corrected) rows when the paper gave us none. */}
            <div className="feat flex items-center gap-4">
              <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                <label htmlFor="receipt-total" className="text-[13px] font-semibold text-[var(--color-label-2)]">{t('receipt.totalSpent')}</label>
                <input
                  id="receipt-total"
                  type="text" inputMode="decimal"
                  value={total === null ? '' : String(total)}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    setTotal(v === '' ? null : (parseAmount(v) || 0));
                  }}
                  placeholder={items.length > 0 ? money(itemsSum) : '0.00'}
                  className="w-full text-[36px] font-extrabold tracking-[-0.04em] leading-none bg-transparent outline-none tabular-nums placeholder:text-[var(--color-label)]"
                />
                {matchInfo && (
                  <div className="flex gap-1.5 mt-1">
                    <span className="tag neutral">{t('receipt.matchedChecked', { matched: matchInfo.matched, total: matchInfo.total })}</span>
                  </div>
                )}
              </div>
              {preview && (
                <img src={preview} alt={t('common.receiptPhotoAlt')}
                  className="w-16 h-20 rounded-[12px] object-cover border border-[var(--color-separator)] shrink-0" />
              )}
            </div>

            {scanFailed && (
              <p className="text-center text-[14px] text-[var(--color-label-2)]">{t('receipt.scanFailed')}</p>
            )}

            <div className="flex items-baseline justify-between px-1 pt-1.5">
              <span className="text-[13px] font-semibold text-[var(--color-label-2)]">{t('receipt.detectedItems')}</span>
              <span className="text-[12.5px] text-[var(--color-label-2)]">{t('receipt.editHint')}</span>
            </div>
            <div className="grp">
              {items.map((item, i) => (
                <div key={i} className="row gap-2">
                  <input
                    type="text" value={item.name}
                    onChange={(e) => updateItem(i, { name: e.target.value })}
                    className="flex-1 min-w-0 bg-transparent text-[16px] font-semibold outline-none"
                    aria-label={t('search.itemNamePlaceholder')}
                  />
                  <input
                    type="number" value={item.quantity} min={0} step="any"
                    onChange={(e) => updateItem(i, { quantity: Number(e.target.value) || 0 })}
                    className="w-11 h-9 text-center text-[14px] font-semibold bg-[var(--color-fill)] rounded-[10px] outline-none tabular-nums"
                    aria-label={t('addItem.qty')}
                  />
                  {item.unit && <span className="text-[12px] text-[var(--color-label-2)]">{item.unit}</span>}
                  <input
                    type="number" value={item.price} min={0} step="0.01"
                    onChange={(e) => updateItem(i, { price: Number(e.target.value) || 0 })}
                    className="w-[72px] h-9 text-right px-2 text-[14px] font-semibold bg-[var(--color-fill)] rounded-[10px] outline-none tabular-nums"
                    aria-label={t('addItem.price')}
                  />
                  <button onClick={() => setItems((prev) => prev.filter((_, j) => j !== i))}
                    className="w-9 h-9 flex items-center justify-center text-[var(--color-label-2)] shrink-0" aria-label={t('common.delete')}>
                    <Trash size={16} />
                  </button>
                </div>
              ))}
            </div>
            <button onClick={() => setItems((prev) => [...prev, { name: '', quantity: 1, unit: null, price: 0 }])}
              className="gbtn flex items-center justify-center gap-2 text-[var(--color-tint)]" style={{ borderStyle: 'dashed' }}>
              <Plus size={16} /> {t('receipt.addRow')}
            </button>

            {saved && (
              <div className="pt-1">
                <div className="flex items-center justify-center gap-2 text-[var(--color-tint)] text-[14px] font-semibold">
                  <Check size={16} /> {t('receipt.saved')}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {phase === 'review' && (hasLines || !saved) && (
        <div className="shrink-0 px-4 pt-2 flex gap-2" style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
          {hasLines && (
            <button onClick={handleAddToStock} disabled={addedToStock}
              className="gbtn flex-1 flex items-center justify-center gap-2 disabled:opacity-60">
              {addedToStock ? <Check size={16} /> : <Vault3 size={16} />}
              {addedToStock ? t('receipt.addedToStock') : t('receipt.addAllToStock')}
            </button>
          )}
          {!saved && (
            <button onClick={handleSave} disabled={saving || !photo} className="cta flex-1">
              {saving ? <Loader size={16} className="animate-spin mx-auto" /> : t('receipt.save')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
