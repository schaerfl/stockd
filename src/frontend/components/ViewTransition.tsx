import { useRef, useEffect, useState, type ReactNode } from 'react';

interface ViewTransitionProps {
  viewKey: string;
  children: ReactNode;
}

/**
 * Animates between child views when `viewKey` changes.
 * - Forward (entering a detail): slide in from right + fade
 * - Backward (returning to grid): slide in from left + fade
 */
export default function ViewTransition({ viewKey, children }: ViewTransitionProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const prevKeyRef = useRef(viewKey);
  const [direction, setDirection] = useState<'forward' | 'back' | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    const prev = prevKeyRef.current;
    prevKeyRef.current = viewKey;

    if (!el || prev === viewKey) return;

    // Going into a detail = forward, going back to root = back
    const isForward = viewKey !== 'root';
    const dir = isForward ? 'forward' : 'back';

    el.getAnimations().forEach((a) => a.cancel());

    const fromX = dir === 'forward' ? '12%' : '-8%';

    el.animate(
      [
        { transform: `translateX(${fromX})`, opacity: 0 },
        { transform: 'translateX(0)', opacity: 1 },
      ],
      {
        duration: 280,
        easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
        fill: 'none',
      }
    );
  }, [viewKey]);

  return <div ref={containerRef}>{children}</div>;
}
