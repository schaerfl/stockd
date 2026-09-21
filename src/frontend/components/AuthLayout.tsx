import type { ReactNode } from 'react';
import type { IconComponent } from '../lib/ui-icons';

// Shared shell of the signed-out screens: brand mark, headline, subtitle, then
// the screen's own content (field card, primary button, secondary links).
export default function AuthLayout({ icon: Icon, title, subtitle, children }: {
  icon: IconComponent;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="h-lvh overflow-y-auto bg-[var(--color-warm-50)]">
      <div className="mx-auto max-w-md flex flex-col gap-3.5 px-5"
        style={{ paddingTop: 'max(40px, calc(env(safe-area-inset-top) + 24px))', paddingBottom: 'max(34px, env(safe-area-inset-bottom))' }}>
        <span className="auth-mark"><Icon size={28} /></span>
        <h1 className="mt-3.5 text-[32px] font-extrabold leading-[1.05] tracking-[-0.045em] text-[var(--color-label)]">{title}</h1>
        {subtitle && <p className="mb-3 max-w-[300px] text-[15px] leading-[1.45] text-[var(--color-label-2)]">{subtitle}</p>}
        {children}
      </div>
    </div>
  );
}
