import { useRef, useState } from 'react';

interface SwipeToDeleteProps {
  onDelete: () => void;
  children: React.ReactNode;
}

const THRESHOLD = 80;

export default function SwipeToDelete({ onDelete, children }: SwipeToDeleteProps) {
  const startXRef = useRef(0);
  const [offset, setOffset] = useState(0);
  const [swiping, setSwiping] = useState(false);

  function handleTouchStart(e: React.TouchEvent) {
    startXRef.current = e.touches[0].clientX;
    setSwiping(true);
  }

  function handleTouchMove(e: React.TouchEvent) {
    if (!swiping) return;
    const diff = startXRef.current - e.touches[0].clientX;
    setOffset(Math.max(0, Math.min(diff, 120)));
  }

  function handleTouchEnd() {
    setSwiping(false);
    if (offset >= THRESHOLD) {
      setOffset(120);
      onDelete();
    } else {
      setOffset(0);
    }
  }

  return (
    <div className="relative overflow-hidden">
      {/* Delete background */}
      <div className="absolute inset-y-0 right-0 w-[120px] bg-red-500 flex items-center justify-center">
        <span className="text-white font-bold text-sm">Delete</span>
      </div>
      {/* Content */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="relative bg-white"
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
