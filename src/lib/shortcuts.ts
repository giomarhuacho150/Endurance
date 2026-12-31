import { startTransition, useEffect, useLayoutEffect, useRef } from "react";
import type { ActiveTab } from "../components/TopNav";

const tabs: ActiveTab[] = [
  "home",
  "combatloot",
  "battles",
  "market",
  "news",
  "mobileqr",
];

// Portals and Activity boundaries can mount independently. Register only visible
// layers and keep their order stable when a parent rerenders.
const layers: Array<{ dismiss: () => void; modal: boolean }> = [];

export function useDismissLayer(
  open: boolean,
  close: () => void,
  modal = true,
) {
  const latest = useRef(close);
  useLayoutEffect(() => {
    latest.current = close;
  });
  useLayoutEffect(() => {
    if (!open) return;
    const layer = { dismiss: () => latest.current(), modal };
    layers.push(layer);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
    };
  }, [open, modal]);
}

export function useShellShortcuts(
  enabled: boolean,
  tab: ActiveTab,
  select: (next: ActiveTab) => void,
) {
  const previous = useRef<ActiveTab>("home");
  useEffect(() => {
    if (tab !== "settings") previous.current = tab;
    function handleKey(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      const escape = event.key === "Escape" && !event.altKey;
      if (!escape && !event.altKey) return;
      const target =
        event.target instanceof HTMLElement
          ? event.target
          : document.activeElement;
      const editing =
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input,textarea,select"));
      const layer = layers[layers.length - 1];
      // Native dialogs own Escape, including cancel handlers during save/export.
      if (document.querySelector("dialog[open]")) return;
      if (escape) {
        if (layer) layer.dismiss();
        else if (!editing && enabled && tab === "settings")
          startTransition(() => select(previous.current));
        else return;
      } else {
        if (!enabled || editing || layers.some((l) => l.modal)) return;
        const digit =
          /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1] ?? event.key;
        if (!/^[1-9]$/.test(digit)) return;
        const next = tabs[Number(digit) - 1];
        if (!next) return;
        layer?.dismiss();
        startTransition(() => select(next));
      }
      event.preventDefault();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [enabled, tab, select]);
}
