import { useRef, useEffect } from 'react';
import { useLocation } from 'react-router';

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
  return path.split('/').filter(Boolean).length;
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

    el.getAnimations().forEach((a) => a.cancel());

    if (newDepth !== prevDepth) {
      // Push / pop — subtle fade + tiny shift
      const goingDeeper = newDepth > prevDepth;
      el.animate(
        [
          { opacity: 0, transform: `translateY(${goingDeeper ? '6px' : '-4px'})` },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        { duration: 200, easing: 'ease-out', fill: 'none' }
      );
    } else {
      // Tab switch — quick crossfade only, no movement
      el.animate(
        [{ opacity: 0 }, { opacity: 1 }],
        { duration: 150, easing: 'ease-out', fill: 'none' }
      );
    }

    prevPathRef.current = newPath;
  }, [location.pathname]);

  return <div ref={containerRef}>{children}</div>;
}
