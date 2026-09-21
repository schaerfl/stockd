import type { CSSProperties, ReactNode } from 'react';

// Backdrop + dismiss-on-outside-click shared by every sheet and dialog.
// `className` is the inner panel's full class list, passed through verbatim.
export default function Modal({ align, onClose, className, style, children }: {
  align: 'end' | 'center' | 'end-sm-center';
  onClose: () => void;
  className: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const items = align === 'end' ? 'items-end' : align === 'center' ? 'items-center' : 'items-end sm:items-center';
  return (
    <div className={`fixed inset-0 z-50 flex ${items} justify-center bg-black/45 modal-backdrop`} onClick={onClose}>
      <div className={className} style={style} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
