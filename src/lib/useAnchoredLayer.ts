import { useLayoutEffect, type RefObject } from "react";

// Native popovers stay above transformed and scrolling panels, even inside a
// modal dialog. Older webviews keep the fixed-position portal as a fallback.
export function useAnchoredLayer(
  open: boolean,
  anchor: RefObject<HTMLElement | null>,
  floating: RefObject<HTMLElement | null>,
  kind: "menu" | "tip",
) {
  useLayoutEffect(() => {
    const trigger = anchor.current;
    const layer = floating.current;
    if (!open || !trigger || !layer) return;
    if (typeof layer.showPopover === "function" && layer.isConnected) layer.showPopover();

    const place = () => {
      const box = trigger.getBoundingClientRect();
      const gap = 6;
      const edge = 16;
      const below = window.innerHeight - box.bottom - edge - gap;
      const above = box.top - edge - gap;
      const tip = kind === "tip";
      const availableWidth = Math.max(1, window.innerWidth - 2 * edge);
      const width = Math.min(tip ? layer.offsetWidth : Math.max(box.width, 176), availableWidth);
      const desired = tip ? box.left + (box.width - width) / 2 : box.left;
      const height = Math.min(288, layer.scrollHeight + 2);
      const flip = tip ? above >= height || above > below : below < height && above > below;
      const maxHeight = Math.max(1, Math.min(288, flip ? above : below));
      Object.assign(layer.style, {
        width: tip ? "max-content" : width + "px",
        left: Math.max(edge, Math.min(desired, window.innerWidth - width - edge)) + "px",
        top: flip ? "auto" : Math.max(edge, box.bottom + gap) + "px",
        bottom: flip ? Math.max(edge, window.innerHeight - box.top + gap) + "px" : "auto",
        maxHeight: maxHeight + "px",
        transformOrigin: flip ? "bottom" : "top",
        visibility: box.bottom < 0 || box.top > window.innerHeight ? "hidden" : "visible",
      });
    };
    let frame = 0;
    const reposition = (event?: Event) => {
      if (frame || event?.target === layer) return;
      frame = requestAnimationFrame(() => { frame = 0; place(); });
    };
    place();
    const observer = new ResizeObserver(() => reposition());
    observer.observe(trigger);
    observer.observe(layer);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
      cancelAnimationFrame(frame);
      if (layer.isConnected && typeof layer.hidePopover === "function") layer.hidePopover();
    };
  }, [open, anchor, floating, kind]);
}
