import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

/** Every sheet over the till: a tap outside or Escape cancels (when
 * `onClose` is given), and focus starts inside so the keyboard works
 * at once (a field with autoFocus keeps it). */
export function TillSheet({
  label,
  onClose,
  className = "",
  style,
  children,
}: {
  label: string;
  onClose?: () => void;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
  }, []);
  return (
    <div
      className="till-sheet-backdrop"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !onClose) return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        ref={panel}
        className={`till-panel glass till-sheet ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        style={{ outline: "none", ...style }}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
