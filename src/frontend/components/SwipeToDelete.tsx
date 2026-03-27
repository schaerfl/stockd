import { useRef, useState, useCallback } from 'react';

interface SwipeToDeleteProps {
  onDelete: () => void;
  children: React.ReactNode;
  label?: string;
  bgColor?: string;
}

const THRESHOLD = 80;

export default function SwipeToDelete({ onDelete, children, label = 'Delete', bgColor = 'bg-red-500' }: SwipeToDeleteProps) {
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const [offset, setOffset] = useState(0);
  const [swiping, setSwiping] = useState(false);
  const didSwipeRef = useRef(false);
  const isHorizontalRef = useRef<boolean | null>(null);

  // Capture phase click handler: block clicks that follow a swipe
  const containerRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    // Use capture phase so we intercept before the child onClick fires
    node.addEventListener('click', (e) => {
      if (didSwipeRef.current) {
        e.stopPropagation();
        e.preventDefault();
        didSwipeRef.current = false;
      }
    }, true);
  }, []);

  function handleTouchStart(e: React.TouchEvent) {
    startXRef.current = e.touches[0].clientX;
    startYRef.current = e.touches[0].clientY;
    isHorizontalRef.current = null;
    setSwiping(true);
    didSwipeRef.current = false;
  }

  function handleTouchMove(e: React.TouchEvent) {
    if (!swiping) return;
    const dx = startXRef.current - e.touches[0].clientX;
    const dy = e.touches[0].clientY - startYRef.current;

    // Lock direction on first significant movement
    if (isHorizontalRef.current === null && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
      isHorizontalRef.current = Math.abs(dx) > Math.abs(dy);
    }

    // If scrolling vertically, don't swipe
    if (isHorizontalRef.current === false) return;

    setOffset(Math.max(0, Math.min(dx, 120)));
  }

  function handleTouchEnd() {
    setSwiping(false);
    isHorizontalRef.current = null;
    if (offset >= THRESHOLD) {
      setOffset(120);
      didSwipeRef.current = true;
    } else {
      // Any horizontal drag (even below threshold) should suppress the click
      // to avoid navigating when the user was trying to swipe
      if (offset > 5) didSwipeRef.current = true;
      setOffset(0);
    }
  }

  // Mouse events (desktop)
  function handleMouseDown(e: React.MouseEvent) {
    startXRef.current = e.clientX;
    setSwiping(true);
    didSwipeRef.current = false;
  }

  function handleMouseMove(e: React.MouseEvent) {
    if (!swiping) return;
    const diff = startXRef.current - e.clientX;
    setOffset(Math.max(0, Math.min(diff, 120)));
  }

  function handleMouseUp() {
    setSwiping(false);
    if (offset >= THRESHOLD) {
      setOffset(120);
      didSwipeRef.current = true;
    } else {
      if (offset > 5) didSwipeRef.current = true;
      setOffset(0);
    }
  }

  function handleMouseLeave() {
    if (swiping) {
      setSwiping(false);
      if (offset >= THRESHOLD) {
        setOffset(120);
        didSwipeRef.current = true;
      } else {
        if (offset > 5) didSwipeRef.current = true;
        setOffset(0);
      }
    }
  }

  function handleDelete() {
    onDelete();
    setOffset(0);
  }

  return (
    <div ref={containerRef} className="relative overflow-hidden rounded-2xl">
      {/* Delete background — only visible when swiped */}
      {offset > 0 && (
        <div
          className={`absolute inset-y-0 right-0 w-[120px] ${bgColor} flex items-center justify-center cursor-pointer rounded-r-2xl`}
          onClick={handleDelete}
        >
          <span className="text-white font-bold text-sm">{label}</span>
        </div>
      )}
      {/* Content */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseLeave}
        className="relative"
        style={{
          transform: `translateX(-${offset}px)`,
          transition: swiping ? 'none' : 'transform 0.2s ease-out',
        }}
      >
        {children}
      </div>
    </div>
  );
}
