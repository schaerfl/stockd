import { useLayoutEffect, useRef } from 'react';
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

// Set a data-tx attribute on <html> so CSS can pick the right view-transition
// animation. react-router-v7 calls document.startViewTransition() when a Link
// or navigate() is invoked with viewTransition:true; the actual animation is
// driven by ::view-transition-old/-new CSS in styles/index.css.
export default function PageTransition({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const prevPathRef = useRef(location.pathname);

  useLayoutEffect(() => {
    const prevPath = prevPathRef.current;
    const newPath = location.pathname;
    if (prevPath === newPath) return;

    const prevTab = getTabIndex(prevPath);
    const newTab = getTabIndex(newPath);
    const prevDepth = getDepth(prevPath);
    const newDepth = getDepth(newPath);

    let dir: 'left' | 'right' | 'forward' | 'back' | null = null;
    if (prevTab !== null && newTab !== null && prevTab !== newTab) {
      dir = newTab > prevTab ? 'right' : 'left';
    } else if (newDepth !== prevDepth) {
      dir = newDepth > prevDepth ? 'forward' : 'back';
    }

    if (dir) document.documentElement.setAttribute('data-tx', dir);
    else document.documentElement.removeAttribute('data-tx');

    prevPathRef.current = newPath;
  }, [location.pathname]);

  return <div className="bg-warm-50 h-dvh overflow-hidden">{children}</div>;
}
