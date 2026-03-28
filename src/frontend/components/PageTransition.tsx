import { useRef, useEffect, useState } from 'react';
import { useLocation } from 'react-router';

// Tab order for direction-aware tab switching animations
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
  // Top-level tab routes are depth 0
  if (getTabIndex(path) !== null && !path.startsWith('/lists/')) return 0;
  // /lists itself is depth 0, /lists/:id is depth 1
  const segments = path.split('/').filter(Boolean);
  return segments.length;
}

export default function PageTransition({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const prevPathRef = useRef(location.pathname);
  const [animClass, setAnimClass] = useState('');

  useEffect(() => {
    const prevPath = prevPathRef.current;
    const newPath = location.pathname;

    if (prevPath !== newPath) {
      const prevDepth = getDepth(prevPath);
      const newDepth = getDepth(newPath);

      let cls = '';
      if (newDepth > prevDepth) {
        cls = 'page-slide-enter';
      } else if (newDepth < prevDepth) {
        cls = 'page-slide-back-enter';
      } else {
        // Same depth = tab switch — determine direction from tab order
        const prevTab = getTabIndex(prevPath);
        const newTab = getTabIndex(newPath);
        if (prevTab !== null && newTab !== null) {
          cls = newTab > prevTab ? 'tab-slide-right' : 'tab-slide-left';
        }
      }

      setAnimClass(cls);
      prevPathRef.current = newPath;

      // Clear animation class after it completes
      const timer = setTimeout(() => setAnimClass(''), 300);
      return () => clearTimeout(timer);
    }
  }, [location.pathname]);

  return <div className={animClass}>{children}</div>;
}
