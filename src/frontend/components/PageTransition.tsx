import { useRef, useEffect, useState } from 'react';
import { useLocation } from 'react-router';

const TAB_PATHS = ['/', '/search', '/stock', '/family', '/account'];

function getTabIndex(path: string): number | null {
  if (path === '/' || path.startsWith('/lists')) return 0;
  if (path.startsWith('/search')) return 1;
  if (path.startsWith('/stock')) return 2;
  if (path.startsWith('/family')) return 3;
  if (path.startsWith('/account')) return 4;
  return null;
}

function getDepth(path: string): number {
  if (getTabIndex(path) !== null && !path.startsWith('/lists/')) return 0;
  const segments = path.split('/').filter(Boolean);
  return segments.length;
}

export default function PageTransition({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const prevPathRef = useRef(location.pathname);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prevPath = prevPathRef.current;
    const newPath = location.pathname;
    const el = containerRef.current;

    if (prevPath === newPath || !el) {
      prevPathRef.current = newPath;
      return;
    }

    const prevDepth = getDepth(prevPath);
    const newDepth = getDepth(newPath);

    let fromX = '0%';
    let fromOpacity = 1;

    if (newDepth > prevDepth) {
      // Push: new page slides in from the right
      fromX = '16%';
      fromOpacity = 0;
    } else if (newDepth < prevDepth) {
      // Pop: page slides in from the left
      fromX = '-10%';
      fromOpacity = 0.6;
    } else {
      // Tab switch
      const prevTab = getTabIndex(prevPath);
      const newTab = getTabIndex(newPath);
      if (prevTab !== null && newTab !== null && prevTab !== newTab) {
        fromX = newTab > prevTab ? '8%' : '-8%';
        fromOpacity = 0;
      }
    }

    // Cancel any running animation
    el.getAnimations().forEach((a) => a.cancel());

    el.animate(
      [
        { transform: `translateX(${fromX})`, opacity: fromOpacity },
        { transform: 'translateX(0)', opacity: 1 },
      ],
      {
        duration: 280,
        easing: 'cubic-bezier(0.32, 0.72, 0, 1)', // iOS-like spring approximation
        fill: 'none',
      }
    );

    prevPathRef.current = newPath;
  }, [location.pathname]);

  return <div ref={containerRef}>{children}</div>;
}
