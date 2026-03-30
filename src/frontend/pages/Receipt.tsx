import { useState, useRef } from 'react';
import { useNavigate } from 'react-router';
import { ChevronLeft, Camera, Upload, Loader2 } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

export default function Receipt() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);

  function handleFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => setPreview(reader.result as string);
    reader.readAsDataURL(file);
    // In a future version, this would send to an OCR/AI backend
    setProcessing(true);
    setTimeout(() => setProcessing(false), 2000);
  }

  return (
    <div className="flex flex-col min-h-screen bg-warm-50">
      <div className="bg-forest-500 px-4 pb-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center gap-2 mb-1">
          <button onClick={() => navigate(-1)} className="flex items-center gap-1 text-white/80 text-sm font-bold">
            <ChevronLeft size={14} /> {t('receipt.back')}
          </button>
        </div>
        <h1 className="text-xl font-bold text-white">{t('receipt.title')}</h1>
        <p className="text-white/45 text-xs mt-0.5">{t('receipt.subtitle')}</p>
      </div>

      <div className="flex-1 px-3.5 pt-4 pb-6">
        <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden"
          onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); }} />

        {!preview ? (
          <div className="space-y-3">
            <button onClick={() => { fileRef.current?.setAttribute('capture', 'environment'); fileRef.current?.click(); }}
              className="w-full bg-white rounded-2xl border border-forest-500/7 p-6 flex flex-col items-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-forest-50 flex items-center justify-center">
                <Camera size={24} className="text-forest-500" />
              </div>
              <div className="text-center">
                <p className="text-[15px] font-bold text-forest-500">{t('receipt.takePhoto')}</p>
                <p className="text-xs text-muted mt-0.5">{t('receipt.takePhotoHint')}</p>
              </div>
            </button>

            <button onClick={() => { fileRef.current?.removeAttribute('capture'); fileRef.current?.click(); }}
              className="w-full bg-white rounded-2xl border border-forest-500/7 p-6 flex flex-col items-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-forest-50 flex items-center justify-center">
                <Upload size={24} className="text-forest-500" />
              </div>
              <div className="text-center">
                <p className="text-[15px] font-bold text-forest-500">{t('receipt.upload')}</p>
                <p className="text-xs text-muted mt-0.5">{t('receipt.uploadHint')}</p>
              </div>
            </button>

            <p className="text-center text-xs text-muted mt-4">{t('receipt.comingSoon')}</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="bg-white rounded-2xl border border-forest-500/7 overflow-hidden">
              <img src={preview} alt="Receipt" className="w-full" />
            </div>
            {processing ? (
              <div className="flex items-center justify-center gap-2 py-4">
                <Loader2 size={16} className="text-forest-500 animate-spin" />
                <span className="text-sm text-muted">{t('receipt.processing')}</span>
              </div>
            ) : (
              <div className="text-center py-4">
                <p className="text-sm text-muted">{t('receipt.comingSoonFull')}</p>
                <button onClick={() => setPreview(null)}
                  className="mt-3 px-5 py-2.5 bg-forest-500 text-white rounded-xl font-bold text-sm">
                  {t('receipt.tryAnother')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
