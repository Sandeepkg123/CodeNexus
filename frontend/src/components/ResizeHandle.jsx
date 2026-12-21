import { memo, useRef, useState } from "react";

const KEY_STEP = 16;
const KEY_STEP_LARGE = 64;

/**
 * Drag handle that resizes a panel; also a focusable separator (arrow keys, Shift for bigger steps,
 * Home/End for the limits, double-click to reset).
 * axis "x" resizes a width (a vertical separator), "y" a height. sign: +1 when moving the handle right
 * (or down) grows the panel, -1 when it shrinks it. onChange(size) runs while resizing; onCommit(size)
 * once at the end, to persist it. Pointer capture keeps the drag going over the preview iframe and Monaco.
 */
function ResizeHandle({ axis, sign, value, min, max, defaultValue, onChange, onCommit, label, className = "" }) {
  const drag = useRef(null);
  const [dragging, setDragging] = useState(false);
  const clamp = (v) => Math.round(Math.min(max, Math.max(min, v)));
  const vertical = axis === "x";

  function onPointerDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { start: vertical ? e.clientX : e.clientY, from: value, last: value };
    setDragging(true);
  }
  function onPointerMove(e) {
    const d = drag.current;
    if (!d) return;
    const next = clamp(d.from + sign * ((vertical ? e.clientX : e.clientY) - d.start));
    if (next !== d.last) {
      d.last = next;
      onChange(next);
    }
  }
  function endDrag() {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    onCommit(d.last);
  }
  function set(next) {
    const v = clamp(next);
    onChange(v);
    onCommit(v);
  }
  function onKeyDown(e) {
    const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    // Arrow keys move the separator; sign turns that into growing or shrinking the panel.
    const moves = vertical ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
    if (e.key in moves) set(value + moves[e.key] * sign * step);
    else if (e.key === "Home") set(min);
    else if (e.key === "End") set(max);
    else return;
    e.preventDefault();
  }

  return (
    <>
      <div
        role="separator"
        aria-orientation={vertical ? "vertical" : "horizontal"}
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        title={`${label}: drag, or use the arrow keys. Double-click to reset.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onDoubleClick={() => set(defaultValue)}
        onKeyDown={onKeyDown}
        className={`absolute z-20 touch-none outline-none transition-colors hover:bg-accent/40 focus-visible:bg-accent/60 ${
          dragging ? "bg-accent/60" : ""
        } ${vertical ? "inset-y-0 w-1.5 cursor-col-resize" : "inset-x-0 h-1.5 cursor-row-resize"} ${className}`}
      />
      {/* While dragging, a full-screen layer keeps the cursor and stops iframes and Monaco from reacting. */}
      {dragging && <div className={`fixed inset-0 z-50 ${vertical ? "cursor-col-resize" : "cursor-row-resize"}`} />}
    </>
  );
}

export default memo(ResizeHandle);
