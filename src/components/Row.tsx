import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { classNames } from "../lib/format";

export function Row({
  children,
  ariaLabel,
  className = "",
  itemWidth,
}: {
  children: ReactNode;
  ariaLabel?: string;
  className?: string;
  itemWidth?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 8);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
  }, []);

  useEffect(() => {
    update();
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [update, children]);

  const scroll = (dir: number) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.72), behavior: "smooth" });
  };

  return (
    <div className={classNames("row-wrap", className)}>
      <div className="row-scroll" ref={ref} role="list" aria-label={ariaLabel}>
        {children}
      </div>
      {canLeft && (
        <button className="row-arrow left" onClick={() => scroll(-1)} aria-label="Scroll left">
          <ChevronLeft size={20} />
        </button>
      )}
      {canRight && (
        <button className="row-arrow right" onClick={() => scroll(1)} aria-label="Scroll right">
          <ChevronRight size={20} />
        </button>
      )}
    </div>
  );
}
