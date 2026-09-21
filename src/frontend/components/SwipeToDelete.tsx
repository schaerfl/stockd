import { useRef, useCallback } from 'react';
import { useI18n } from '../i18n/I18nContext';

interface SwipeToDeleteProps {
  onDelete: () => void;
  children: React.ReactNode;
  label?: string;
  bgColor?: string;
}

const THRESHOLD = 72;
const MAX_OFFSET = 88;

export default function SwipeToDelete({ onDelete, children, label, bgColor = 'bg-[var(--color-warn)]' }: SwipeToDeleteProps) {
  const { t } = useI18n();
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const offsetRef = useRef(0);
  const swipingRef = useRef(false);
  const didSwipeRef = useRef(false);
  const isHorizontalRef = useRef<boolean | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const actionRef = useRef<HTMLDivElement>(null);
  const committedRef = useRef(false);

  // Capture-phase click blocker
  const containerRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    node.addEventListener('click', (e) => {
      if (didSwipeRef.current) {
        e.stopPropagation();
        e.preventDefault();
        didSwipeRef.current = false;
      }
    }, true);
  }, []);

  function applyOffset(px: number) {
    offsetRef.current = px;
    if (contentRef.current) {
      contentRef.current.style.transform = `translateX(${-px}px)`;
    }
    if (actionRef.current) {
      actionRef.current.style.opacity = String(Math.min(1, px / THRESHOLD));
      // Scale the action button from 0.6 to 1 as we approach threshold
      const scale = 0.6 + 0.4 * Math.min(1, px / THRESHOLD);
      const actionSpan = actionRef.current.firstElementChild as HTMLElement | null;
      if (actionSpan) {
        actionSpan.style.transform = `scale(${scale})`;
      }
    }
  }

  function animateTo(target: number, duration = 300) {
    const el = contentRef.current;
    if (!el) return;

    const start = offsetRef.current;
    if (Math.abs(start - target) < 1) {
      applyOffset(target);
      return;
    }

    el.style.transition = `transform ${duration}ms cubic-bezier(0.32, 0.72, 0, 1)`;
    el.style.transform = `translateX(${-target}px)`;
    offsetRef.current = target;

    if (actionRef.current) {
      actionRef.current.style.transition = `opacity ${duration}ms cubic-bezier(0.32, 0.72, 0, 1)`;
      actionRef.current.style.opacity = String(Math.min(1, target / THRESHOLD));
    }

    const cleanup = () => {
      el.style.transition = '';
      if (actionRef.current) actionRef.current.style.transition = '';
      el.removeEventListener('transitionend', cleanup);
    };
    el.addEventListener('transitionend', cleanup, { once: true });
    // Fallback cleanup
    setTimeout(cleanup, duration + 50);
  }

  // Rubber-band: beyond threshold, each extra pixel is dampened
  function dampened(rawDx: number): number {
    if (rawDx <= THRESHOLD) return rawDx;
    const over = rawDx - THRESHOLD;
    return THRESHOLD + over * 0.3;
  }

  function handleTouchStart(e: React.TouchEvent) {
    // If already committed (action visible), a tap anywhere should close
    if (committedRef.current) {
      animateTo(0, 250);
      committedRef.current = false;
      didSwipeRef.current = true;
      return;
    }
    startXRef.current = e.touches[0].clientX;
    startYRef.current = e.touches[0].clientY;
    isHorizontalRef.current = null;
    swipingRef.current = true;
    didSwipeRef.current = false;
    // Kill any running transition
    if (contentRef.current) contentRef.current.style.transition = '';
    if (actionRef.current) actionRef.current.style.transition = '';
  }

  function handleTouchMove(e: React.TouchEvent) {
    if (!swipingRef.current) return;
    const dx = startXRef.current - e.touches[0].clientX;
    const dy = e.touches[0].clientY - startYRef.current;

    if (isHorizontalRef.current === null && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
      isHorizontalRef.current = Math.abs(dx) > Math.abs(dy);
    }
    if (isHorizontalRef.current === false) return;

    const clamped = Math.max(0, dx);
    applyOffset(dampened(clamped));
  }

  function handleTouchEnd() {
    if (!swipingRef.current) return;
    swipingRef.current = false;
    isHorizontalRef.current = null;

    const off = offsetRef.current;
    if (off >= THRESHOLD) {
      // Snap open to reveal action button
      animateTo(MAX_OFFSET, 250);
      committedRef.current = true;
      didSwipeRef.current = true;
    } else {
      if (off > 5) didSwipeRef.current = true;
      animateTo(0, 200);
      committedRef.current = false;
    }
  }

  // Mouse events (desktop)
  function handleMouseDown(e: React.MouseEvent) {
    if (committedRef.current) {
      animateTo(0, 250);
      committedRef.current = false;
      didSwipeRef.current = true;
      return;
    }
    startXRef.current = e.clientX;
    startYRef.current = e.clientY;
    swipingRef.current = true;
    didSwipeRef.current = false;
    if (contentRef.current) contentRef.current.style.transition = '';
    if (actionRef.current) actionRef.current.style.transition = '';
  }

  function handleMouseMove(e: React.MouseEvent) {
    if (!swipingRef.current) return;
    const dx = startXRef.current - e.clientX;
    applyOffset(dampened(Math.max(0, dx)));
  }

  function handleMouseUp() {
    if (!swipingRef.current) return;
    swipingRef.current = false;
    const off = offsetRef.current;
    if (off >= THRESHOLD) {
      animateTo(MAX_OFFSET, 250);
      committedRef.current = true;
      didSwipeRef.current = true;
    } else {
      if (off > 5) didSwipeRef.current = true;
      animateTo(0, 200);
      committedRef.current = false;
    }
  }

  function handleMouseLeave() {
    if (swipingRef.current) {
      swipingRef.current = false;
      animateTo(0, 200);
      committedRef.current = false;
    }
  }

  function handleAction() {
    // Slide the whole row off-screen before deleting
    const el = contentRef.current;
    if (el) {
      el.style.transition = 'transform 250ms cubic-bezier(0.32, 0.72, 0, 1), opacity 250ms ease-out';
      el.style.transform = 'translateX(-100%)';
      el.style.opacity = '0';
    }
    setTimeout(() => {
      onDelete();
      // Reset in case the component is reused
      if (el) {
        el.style.transition = '';
        el.style.transform = '';
        el.style.opacity = '';
      }
      offsetRef.current = 0;
      committedRef.current = false;
    }, 260);
  }

  return (
    <div ref={containerRef} className="relative overflow-hidden rounded-2xl">
      {/* Action background — always rendered, opacity controlled by ref */}
      <div
        ref={actionRef}
        className={`absolute inset-y-0 right-0 w-[88px] ${bgColor} flex items-center justify-center cursor-pointer rounded-r-2xl`}
        style={{ opacity: 0 }}
        onClick={handleAction}
      >
        <span className="text-white font-bold text-sm transition-transform">{label ?? t('common.delete')}</span>
      </div>
      {/* Content */}
      <div
        ref={contentRef}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseLeave}
        className="relative"
        style={{ willChange: 'transform', touchAction: 'pan-y' }}
      >
        {children}
      </div>
    </div>
  );
}
