import { useEffect, useRef, useState } from "react";
import type { Language } from "../types/endurance";
import { TEXT } from "./i18n";
import { api } from "./tauri";

// One launch per gesture burst. A retained view may hide and resume during
// the cooldown, so only the operation that holds the token can release it.
export function useBrowserLink(url: string, language: Language, notify?: (message: string) => void) {
  const [busy, setBusy] = useState(false);
  const flight = useRef<symbol | null>(null);
  useEffect(() => {
    setBusy(false);
    return () => { flight.current = null; };
  }, [url, language]);
  async function open() {
    if (flight.current) return;
    const token = Symbol();
    flight.current = token;
    setBusy(true);
    try {
      await api.openExternalUrl(url);
      if (flight.current !== token) return;
      notify?.(TEXT[language].browserOpened);
      await new Promise(resolve => setTimeout(resolve, 900));
    } catch {
      if (flight.current === token) notify?.(TEXT[language].browserFailed);
    } finally {
      if (flight.current === token) {
        flight.current = null;
        setBusy(false);
      }
    }
  }
  return { busy, open };
}
