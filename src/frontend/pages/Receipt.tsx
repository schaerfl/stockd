import { useState, useRef } from 'react';
import { useNavigate } from 'react-router';
import { ChevronLeft, Camera, Upload, Loader2, Share } from 'lucide-react';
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
    setProcessing(true);
    setTimeout(() => setProcessing(false), 2000);
  }

  return (
    <div className="flex flex-col h-lvh bg-warm-50">
      <div className="px-3.5" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center justify-between min-h-[38px]">
          <button onClick={() => navigate(-1)} className="flex items-center gap-0.5 text-forest-500 text-[15px]">
            <ChevronLeft size={18} strokeWidth={2.2} /> {t('receipt.back')}
          </button>
          <span className="text-[15px] font-semibold">{t('receipt.title')}</span>
          <button className="hbtn"><Share size={14} strokeWidth={1.7} /></button>
        </div>
      </div>

      <div className="lt-block">
        <h1>{t('receipt.title')}</h1>
        <p className="sub">{t('receipt.subtitle')}</p>
      </div>

      <div className="flex-1 px-3.5 pt-2 pb-6 overflow-y-auto scroll-container">
        <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden"
          onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); }} />

        {!preview ? (
          <>
            <div className="grp">
              <button onClick={() => { fileRef.current?.setAttribute('capture', 'environment'); fileRef.current?.click(); }}
                className="row w-full text-left">
                <div className="ic ic-tile tint"><Camera size={15} strokeWidth={1.8} /></div>
                <div className="nm">
                  <div className="t">{t('receipt.takePhoto')}</div>
                  <div className="s">{t('receipt.takePhotoHint')}</div>
                </div>
              </button>
              <button onClick={() => { fileRef.current?.removeAttribute('capture'); fileRef.current?.click(); }}
                className="row w-full text-left">
                <div className="ic"><Upload size={14} strokeWidth={1.8} /></div>
                <div className="nm">
                  <div className="t">{t('receipt.upload')}</div>
                  <div className="s">{t('receipt.uploadHint')}</div>
                </div>
              </button>
            </div>
            <p className="text-center text-xs text-[var(--color-label-2)] mt-6">{t('receipt.comingSoon')}</p>
          </>
        ) : (
          <div className="space-y-3">
            <div className="grp overflow-hidden">
              <img src={preview} alt="Receipt" className="w-full" />
            </div>
            {processing ? (
              <div className="flex items-center justify-center gap-2 py-4">
                <Loader2 size={16} className="text-forest-500 animate-spin" />
                <span className="text-sm text-muted">{t('receipt.processing')}</span>
              </div>
            ) : (
              <>
                <p className="text-center text-sm text-muted py-2">{t('receipt.comingSoonFull')}</p>
                <button onClick={() => setPreview(null)} className="cta">{t('receipt.tryAnother')}</button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
