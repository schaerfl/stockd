import { useRef, useState, useCallback, useEffect } from 'react';

const PULL_THRESHOLD = 60;

interface PullToRefreshOptions {
  onRefresh: () => Promise<void>;
  containerRef: React.RefObject<HTMLElement | null>;
}

export function usePullToRefresh({ onRefresh, containerRef }: PullToRefreshOptions) {
  const startYRef = useRef(0);
  const startXRef = useRef(0);
  const directionRef = useRef<'none' | 'vertical' | 'horizontal'>('none');
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const handleTouchStart = useCallback((e: TouchEvent) => {
    directionRef.current = 'none';
    if (containerRef.current && containerRef.current.scrollTop === 0) {
      startYRef.current = e.touches[0].clientY;
      startXRef.current = e.touches[0].clientX;
    } else {
      startYRef.current = 0;
      startXRef.current = 0;
    }
  }, [containerRef]);

  const handleTouchMove = useCallback((e: TouchEvent) => {
    if (!startYRef.current || refreshing) return;

    const diffY = e.touches[0].clientY - startYRef.current;
    const diffX = Math.abs(e.touches[0].clientX - startXRef.current);

    // Lock direction on first significant movement
    if (directionRef.current === 'none' && (diffY > 5 || diffX > 5)) {
      directionRef.current = diffX > Math.abs(diffY) ? 'horizontal' : 'vertical';
    }

    // Only pull-to-refresh on vertical swipes
    if (directionRef.current === 'horizontal') return;

    if (diffY > 0) {
      setPullDistance(Math.min(diffY * 0.5, 100));
    }
  }, [refreshing]);

  const handleTouchEnd = useCallback(async () => {
    if (directionRef.current !== 'horizontal' && pullDistance >= PULL_THRESHOLD && !refreshing) {
      setRefreshing(true);
      try {
        await onRefresh();
      } finally {
        setRefreshing(false);
      }
    }
    setPullDistance(0);
    startYRef.current = 0;
    startXRef.current = 0;
    directionRef.current = 'none';
  }, [pullDistance, refreshing, onRefresh]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.addEventListener('touchstart', handleTouchStart, { passive: true });
    el.addEventListener('touchmove', handleTouchMove, { passive: true });
    el.addEventListener('touchend', handleTouchEnd);
    return () => {
      el.removeEventListener('touchstart', handleTouchStart);
      el.removeEventListener('touchmove', handleTouchMove);
      el.removeEventListener('touchend', handleTouchEnd);
    };
  }, [containerRef, handleTouchStart, handleTouchMove, handleTouchEnd]);

  return { pullDistance, refreshing };
}
