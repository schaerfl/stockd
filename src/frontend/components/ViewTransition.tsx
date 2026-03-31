import { useRef, useEffect, type ReactNode } from 'react';

interface ViewTransitionProps {
  viewKey: string;
  children: ReactNode;
}

export default function ViewTransition({ viewKey, children }: ViewTransitionProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const prevKeyRef = useRef(viewKey);

  useEffect(() => {
    const el = containerRef.current;
    const prev = prevKeyRef.current;
    prevKeyRef.current = viewKey;

    if (!el || prev === viewKey) return;

    el.getAnimations().forEach((a) => a.cancel());

    const goingIn = viewKey !== 'root';
    el.animate(
      [
        { opacity: 0, transform: `translateY(${goingIn ? '6px' : '-4px'})` },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 200, easing: 'ease-out', fill: 'none' }
    );
  }, [viewKey]);

  return <div ref={containerRef}>{children}</div>;
}
