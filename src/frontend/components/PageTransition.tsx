import { useRef, useEffect, useState } from 'react';
import { useLocation } from 'react-router';

// Track navigation depth to determine slide direction
const routeDepth: Record<string, number> = {
  '/': 0,
  '/search': 0,
  '/family': 0,
  '/account': 0,
};

function getDepth(path: string): number {
  if (routeDepth[path] !== undefined) return routeDepth[path];
  // Deeper routes: /lists/:id = 1, /lists/:id/items/new = 2, /lists/new = 1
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

      if (newDepth > prevDepth) {
        setAnimClass('page-slide-enter');
      } else if (newDepth < prevDepth) {
        setAnimClass('page-slide-back-enter');
      } else {
        // Same depth (tab switches) — no animation
        setAnimClass('');
      }

      prevPathRef.current = newPath;

      // Clear animation class after it completes
      const timer = setTimeout(() => setAnimClass(''), 300);
      return () => clearTimeout(timer);
    }
  }, [location.pathname]);

  return <div className={animClass}>{children}</div>;
}
