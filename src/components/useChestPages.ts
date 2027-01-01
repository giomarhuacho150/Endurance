import { useCallback, useEffect, useRef, useState } from "react";
import { accumulateChestPage } from "../lib/chestLog";

export function useChestPages(initial: string, es: boolean, initialPages?: number) {
  const [raw, setRaw] = useState(initial);
  const [pages, setPages] = useState(initialPages ?? (initial.trim() ? 1 : 0));
  const [warning, setWarning] = useState("");
  const current = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(timer.current); }, []);

  const replace = useCallback((text: string, pageCount?: number) => {
    clearTimeout(timer.current);
    current.current = text;
    setRaw(text);
    setWarning("");
    if (pageCount !== undefined) setPages(pageCount);
    else setPages(n => text.trim() ? Math.max(1, n) : 0);
  }, []);

  const pastePage = useCallback(async (text: string) => {
    const { added, raw: next } = accumulateChestPage(current.current, text);
    if (!added) {
      setWarning(es ? "0 depósitos nuevos. Página repetida, solo retiros o formato inválido." : "0 new deposits. Duplicate page, withdrawals only or invalid format.");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setWarning(""), 3500);
      return;
    }
    current.current = next;
    setRaw(next);
    setPages(n => n + 1);
    setWarning("");
    return next;
  }, [es]);

  return { raw, replace, pastePage, pages, warning };
}
