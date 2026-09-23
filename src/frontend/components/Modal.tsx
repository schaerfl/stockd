import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

// Backdrop + dismiss-on-outside-click shared by every sheet and dialog.
// `className` is the inner panel's full class list, passed through verbatim.
export default function Modal({ align, onClose, className, style, children }: {
  align: 'end' | 'center' | 'end-sm-center';
  onClose: () => void;
  className: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const backdrop = useRef<HTMLDivElement>(null);

  // `position: fixed` is pinned to the layout viewport, which iOS leaves at
  // full height when the keyboard opens — a bottom sheet then sits behind the
  // keyboard, and scrolling to reveal the focused input drags the whole
  // overlay off-screen with it. Following the visual viewport instead keeps
  // the backdrop exactly over what is visible, so the sheet rests on top of
  // the keyboard wherever iOS has moved things.
  useEffect(() => {
    const vv = window.visualViewport;
    const el = backdrop.current;
    if (!vv || !el) return;
    const follow = () => {
      el.style.top = `${vv.offsetTop}px`;
      el.style.left = `${vv.offsetLeft}px`;
      el.style.width = `${vv.width}px`;
      el.style.height = `${vv.height}px`;
    };
    follow();
    vv.addEventListener('resize', follow);
    vv.addEventListener('scroll', follow);
    return () => {
      vv.removeEventListener('resize', follow);
      vv.removeEventListener('scroll', follow);
    };
  }, []);

  // Closing has to take the keyboard with it. iOS keeps it up when the focused
  // input is merely unmounted, leaving the bar stranded over the page.
  useEffect(() => () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, []);

  const items = align === 'end' ? 'items-end' : align === 'center' ? 'items-center' : 'items-end sm:items-center';
  return (
    <div ref={backdrop} className={`fixed inset-0 z-50 flex ${items} justify-center bg-black/45 modal-backdrop`} onClick={onClose}>
      <div className={className} style={style} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
