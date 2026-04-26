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

    const prevTab = getTabIndex(prevPath);
    const newTab = getTabIndex(newPath);
    const prevDepth = getDepth(prevPath);
    const newDepth = getDepth(newPath);

    el.getAnimations().forEach((a) => a.cancel());

    if (prevTab !== null && newTab !== null && prevTab !== newTab) {
      // Tab switch — subtle cross-fade with tiny horizontal hint
      const goingRight = newTab > prevTab;
      el.animate(
        [
          { opacity: 0, transform: `translateX(${goingRight ? '12px' : '-12px'})` },
          { opacity: 1, transform: 'translateX(0)' },
        ],
        { duration: 180, easing: 'ease-out', fill: 'none' }
      );
    } else if (newDepth !== prevDepth) {
      // Push / pop — subtle fade + tiny shift
      const goingDeeper = newDepth > prevDepth;
      el.animate(
        [
          { opacity: 0.3, transform: `translateY(${goingDeeper ? '4px' : '-3px'})` },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        { duration: 180, easing: 'ease-out', fill: 'none' }
      );
    }

    prevPathRef.current = newPath;
  }, [location.pathname]);

  return <div ref={containerRef} className="bg-warm-50 h-dvh overflow-hidden">{children}</div>;
}
