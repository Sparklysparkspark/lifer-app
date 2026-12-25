import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Pill from "./Pill";
import { formatNumber } from "../lib/format";

// Mutually exclusive options (e.g. RAW: Any/With/Without) as a row of Pills.
export default function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  size = "sm",
  label,
  collapse = false,
}: {
  value: T;
  /** `count` shows muted after the label, e.g. how many items a tab holds; `icon` before it. */
  options: ReadonlyArray<{ value: T; label: string; count?: number; icon?: ReactNode }>;
  onChange: (value: T) => void;
  size?: "sm" | "md";
  /** Names the group for screen readers. */
  label?: string;
  /** One row filling its container; when icons and labels don't fit it drops the icons, then shows
   *  only the icons, each named by its tooltip. */
  collapse?: boolean;
}) {
  const row = useRef<HTMLDivElement>(null);
  // How far it gave way (0 icons and labels, 1 labels, 2 icons), for these labels and this width;
  // anything else measures again.
  const fit = `${options.map((o) => o.label).join("\n")}\n${useWidth(row, collapse)}`;
  const [squeezed, setSqueezed] = useState({ fit, level: 0 });
  const level = collapse && squeezed.fit === fit ? squeezed.level : 0;
  useLayoutEffect(() => {
    const el = row.current;
    if (collapse && level < 2 && el && el.scrollWidth > el.clientWidth) setSqueezed({ fit, level: level + 1 });
  }, [collapse, level, fit]);
  const compact = level === 2;
  return (
    <div
      ref={row}
      className={collapse ? "flex gap-1 overflow-hidden" : "flex flex-wrap gap-1"}
      role={label ? "group" : undefined}
      aria-label={label}
    >
      {options.map((o) => (
        <Pill
          key={o.value}
          size={size}
          active={value === o.value}
          onClick={() => onChange(o.value)}
          title={compact ? o.label : undefined}
          className={collapse ? "shrink-0 grow" : undefined}
        >
          {o.icon && level !== 1 ? (
            <span className="flex items-center gap-1.5">
              {o.icon}
              {!compact && o.label}
            </span>
          ) : (
            o.label
          )}
          {o.count !== undefined && (
            // The space keeps the count a separate word for screen readers; a flex row drops it visually.
            <>
              {" "}
              <span className="ml-1.5 tabular-nums opacity-75">{formatNumber(o.count)}</span>
            </>
          )}
        </Pill>
      ))}
    </div>
  );
}

// The element's width while `watch` is on, so a resized window measures the fit again.
function useWidth(ref: React.RefObject<HTMLElement | null>, watch: boolean): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!watch || !el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(Math.round(el.clientWidth)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, watch]);
  return width;
}
