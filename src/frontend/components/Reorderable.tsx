import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

// Long-press (touch or mouse) a row, then drag it vertically to reorder.
// Moving before the hold completes cancels the press, so scrolling and
// SwipeToDelete's horizontal swipe keep working exactly as before.
//
// The drag itself is driven by direct style writes, like SwipeToDelete, so
// React only re-renders once: when onReorder hands back the new order.

const HOLD_MS = 380;
const MOVE_TOLERANCE = 8;
const EDGE_ZONE = 64;
const MAX_SCROLL_SPEED = 14;
const AUTOSCROLL_ARM = 16; // px the finger must travel toward an edge first
const SETTLE_MS = 170;
const LIFT_SCALE = 1.03;
const EASE = 'cubic-bezier(.2, .8, .2, 1)';

interface ReorderableProps<T> {
  items: T[];
  getId: (item: T) => string;
  /** Called with every id in its new order, only when the order changed. */
  onReorder: (ids: string[]) => void;
  children: (item: T) => ReactNode;
  className?: string;
  disabled?: boolean;
}

interface DragState {
  el: HTMLElement;
  rows: HTMLElement[];
  tops: number[];
  heights: number[];
  gap: number;
  from: number;
  to: number;
  startY: number;
  scroller: HTMLElement | null;
  startScroll: number;
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}

function clearStyles(container: HTMLElement | null) {
  if (!container) return;
  container.classList.remove('reorder-active');
  for (const row of Array.from(container.children) as HTMLElement[]) {
    row.classList.remove('reorder-lifted');
    row.style.transition = '';
    row.style.transform = '';
  }
}

export default function Reorderable<T>({ items, getId, onReorder, children, className, disabled }: ReorderableProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const ids = items.map(getId);
  const idsKey = ids.join(',');
  const pendingClearRef = useRef(false);
  const latest = useRef({ ids, onReorder });
  latest.current = { ids, onReorder };

  // The new order is committed to the DOM before this runs and before the
  // browser paints, so dropping the drag transforms here never flashes the
  // old order.
  useLayoutEffect(() => {
    if (pendingClearRef.current) {
      pendingClearRef.current = false;
      clearStyles(containerRef.current);
    }
  }, [idsKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || disabled) return;
    const container: HTMLDivElement = el;

    let holdTimer = 0;
    let settleTimer = 0;
    let fallbackTimer = 0;
    let raf = 0;
    let pressed: HTMLElement | null = null;
    let drag: DragState | null = null;
    let settling = false;
    let suppressClick = false;
    let startX = 0;
    let startY = 0;
    let lastY = 0;

    function cancelPress() {
      clearTimeout(holdTimer);
      pressed = null;
    }

    function press(target: EventTarget | null, x: number, y: number) {
      suppressClick = false;
      if (drag || settling) return;
      const el = target as Element | null;
      // Controls inside a row (steppers, inline inputs) keep their own gestures.
      if (!el || el.closest('input, select, textarea, button, a, [data-no-drag]')) return;
      const row = el.closest<HTMLElement>('[data-reorder-id]');
      if (!row || row.parentElement !== container || container.children.length < 2) return;
      pressed = row;
      startX = x;
      startY = lastY = y;
      holdTimer = window.setTimeout(begin, HOLD_MS);
    }

    function begin() {
      const el = pressed;
      pressed = null;
      if (!el) return;
      const rows = Array.from(container.children) as HTMLElement[];
      const from = rows.indexOf(el);
      if (from < 0) return;
      const rects = rows.map((r) => r.getBoundingClientRect());
      const scroller = scrollParent(container);
      drag = {
        el, rows, from, to: from,
        tops: rects.map((r) => r.top),
        heights: rects.map((r) => r.height),
        gap: rows.length > 1 ? rects[1].top - rects[0].bottom : 0,
        startY: lastY,
        scroller,
        startScroll: scroller?.scrollTop ?? 0,
      };
      suppressClick = true;
      container.classList.add('reorder-active');
      el.classList.add('reorder-lifted');
      el.style.transition = `transform 150ms ${EASE}`;
      el.style.transform = `scale(${LIFT_SCALE})`;
      for (const r of rows) if (r !== el) r.style.transition = `transform 180ms ${EASE}, opacity .2s ease, filter .2s ease`;
      navigator.vibrate?.(8);
      raf = requestAnimationFrame(autoScroll);
    }

    function move(clientY: number) {
      const d = drag;
      if (!d) return;
      const last = d.rows.length - 1;
      const scrolled = (d.scroller?.scrollTop ?? 0) - d.startScroll;
      const minDy = d.tops[0] - d.tops[d.from];
      const maxDy = d.tops[last] + d.heights[last] - (d.tops[d.from] + d.heights[d.from]);
      const dy = Math.min(maxDy, Math.max(minDy, clientY - d.startY + scrolled));
      d.el.style.transition = ''; // track the finger 1:1 once the lift has started
      d.el.style.transform = `translateY(${dy}px) scale(${LIFT_SCALE})`;

      // A row swaps once the lifted row's leading edge passes its midpoint.
      // Edges, not the centre: the drag is clamped to the group, so a tall row
      // could never get its centre past a shorter last row's midpoint.
      const top = d.tops[d.from] + dy;
      const bottom = top + d.heights[d.from];
      let to = d.from;
      for (let i = d.from + 1; i <= last; i++) if (bottom > d.tops[i] + d.heights[i] / 2) to = i;
      for (let i = d.from - 1; i >= 0; i--) if (top < d.tops[i] + d.heights[i] / 2) to = i;

      if (to === d.to) return;
      d.to = to;
      const shift = d.heights[d.from] + d.gap;
      d.rows.forEach((row, i) => {
        if (i === d.from) return;
        const offset = d.from < i && i <= to ? -shift : to <= i && i < d.from ? shift : 0;
        row.style.transform = offset ? `translateY(${offset}px)` : '';
      });
    }

    // Scroll the list while the finger rests near its top or bottom edge. The
    // bottom edge is the tab bar when there is one, since it covers the list.
    function autoScroll() {
      const d = drag;
      if (!d) return;
      if (d.scroller) {
        const rect = d.scroller.getBoundingClientRect();
        const tabTop = document.querySelector('.tab-bar')?.getBoundingClientRect().top ?? Infinity;
        const bottom = Math.min(rect.bottom, tabTop, window.innerHeight);
        let speed = 0;
        if (lastY < rect.top + EDGE_ZONE) speed = -(1 - (lastY - rect.top) / EDGE_ZONE);
        else if (lastY > bottom - EDGE_ZONE) speed = 1 - (bottom - lastY) / EDGE_ZONE;
        speed = Math.max(-1, Math.min(1, speed)) * MAX_SCROLL_SPEED;
        // Only scroll toward where the finger is heading, and only once it has
        // actually moved: a row picked up inside an edge zone must not start
        // the content sliding under a finger that hasn't moved yet.
        const travelled = lastY - d.startY;
        if ((speed > 0 && travelled < AUTOSCROLL_ARM) || (speed < 0 && travelled > -AUTOSCROLL_ARM)) speed = 0;
        if (speed) {
          d.scroller.scrollTop += speed;
          move(lastY);
        }
      }
      raf = requestAnimationFrame(autoScroll);
    }

    function drop() {
      const d = drag;
      drag = null;
      cancelAnimationFrame(raf);
      if (!d) return;
      const { from, to } = d;

      // Glide the lifted row into the slot it will occupy after the reorder.
      let target = 0;
      if (to > from) for (let i = from + 1; i <= to; i++) target += d.heights[i] + d.gap;
      else for (let i = to; i < from; i++) target -= d.heights[i] + d.gap;
      d.el.style.transition = `transform ${SETTLE_MS}ms ${EASE}, box-shadow ${SETTLE_MS}ms ease`;
      d.el.style.transform = `translateY(${target}px)`;

      settling = true;
      settleTimer = window.setTimeout(() => {
        settling = false;
        if (to === from) {
          clearStyles(container);
          return;
        }
        const next = [...latest.current.ids];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        pendingClearRef.current = true;
        latest.current.onReorder(next);
        // If the parent never re-renders with the new order, don't leave rows
        // stranded in their dragged positions.
        fallbackTimer = window.setTimeout(() => {
          if (pendingClearRef.current) {
            pendingClearRef.current = false;
            clearStyles(container);
          }
        }, 500);
      }, SETTLE_MS);
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 1) { cancelPress(); return; }
      press(e.target, e.touches[0].clientX, e.touches[0].clientY);
    };
    // Capture phase + non-passive: while dragging, this must stop the page from
    // scrolling and keep SwipeToDelete / pull-to-refresh from seeing the move.
    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (drag) {
        e.preventDefault();
        e.stopPropagation();
        lastY = t.clientY;
        move(lastY);
      } else if (pressed && (Math.abs(t.clientX - startX) > MOVE_TOLERANCE || Math.abs(t.clientY - startY) > MOVE_TOLERANCE)) {
        cancelPress();
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      cancelPress();
      if (drag) {
        e.preventDefault();
        drop();
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0) press(e.target, e.clientX, e.clientY);
    };
    const onWindowMouseMove = (e: MouseEvent) => {
      if (drag) {
        lastY = e.clientY;
        move(lastY);
      } else if (pressed && (Math.abs(e.clientX - startX) > MOVE_TOLERANCE || Math.abs(e.clientY - startY) > MOVE_TOLERANCE)) {
        cancelPress();
      }
    };
    const onContainerMouseMove = (e: MouseEvent) => {
      if (drag) e.stopPropagation();
    };
    const onWindowMouseUp = () => {
      cancelPress();
      if (drag) drop();
    };

    const onClick = (e: MouseEvent) => {
      if (suppressClick) {
        e.stopPropagation();
        e.preventDefault();
        suppressClick = false;
      }
    };
    // Android fires contextmenu on long-press.
    const onContextMenu = (e: MouseEvent) => {
      if (pressed || drag) e.preventDefault();
    };

    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
    container.addEventListener('touchend', onTouchEnd);
    container.addEventListener('touchcancel', onTouchEnd);
    container.addEventListener('mousedown', onMouseDown);
    container.addEventListener('mousemove', onContainerMouseMove, true);
    container.addEventListener('click', onClick, true);
    container.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('mousemove', onWindowMouseMove, true);
    window.addEventListener('mouseup', onWindowMouseUp, true);

    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove, { capture: true });
      container.removeEventListener('touchend', onTouchEnd);
      container.removeEventListener('touchcancel', onTouchEnd);
      container.removeEventListener('mousedown', onMouseDown);
      container.removeEventListener('mousemove', onContainerMouseMove, true);
      container.removeEventListener('click', onClick, true);
      container.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('mousemove', onWindowMouseMove, true);
      window.removeEventListener('mouseup', onWindowMouseUp, true);
      clearTimeout(holdTimer);
      clearTimeout(settleTimer);
      clearTimeout(fallbackTimer);
      cancelAnimationFrame(raf);
      // A remote update landed mid-drag (or the list was disabled): abandon
      // the gesture rather than drop onto rows that no longer match.
      if (!pendingClearRef.current) clearStyles(container);
    };
  }, [idsKey, disabled]);

  return (
    <div ref={containerRef} className={className}>
      {items.map((item) => (
        <div key={getId(item)} data-reorder-id={getId(item)} className="reorder-row">
          {children(item)}
        </div>
      ))}
    </div>
  );
}
