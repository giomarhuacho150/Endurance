import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/tauri";
import { appendChestPage } from "../lib/chestReview";

export function useChestPages(initial: string, es: boolean, initialPages?: number) {
  const [raw, setRaw] = useState(initial);
  const [pages, setPages] = useState(initialPages ?? (initial.trim() ? 1 : 0));
  const [warning, setWarning] = useState("");
  const current = useRef(initial);
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { generation.current++; clearTimeout(timer.current); }, []);

  const replace = useCallback((text: string, pageCount?: number) => {
    generation.current++;
    current.current = text;
    setRaw(text);
    setWarning("");
    if (pageCount !== undefined) setPages(pageCount);
    else if (!text.trim()) setPages(0);
  }, []);

  const pastePage = useCallback(async (text: string) => {
    const version = generation.current;
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const parsed = await api.parseChestLog(lines.join("\n"), { mode: "all" }).catch(() => null);
    if (version !== generation.current) return;
    const valid = new Set(parsed?.entries.map(entry => entry.raw_line));
    const seen = new Set(current.current.split(/\r?\n/).map(line => line.trim()));
    const added = lines.filter((line, i) => valid.has(i + 1) && !seen.has(line));
    if (!added.length) {
      setWarning(es ? "Sin líneas nuevas: página ya pegada o formato no reconocido" : "No new lines: duplicate page or unrecognized format");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setWarning(""), 3500);
      return;
    }
    // Preserve the first column mapping for nonstandard export orders.
    if (!current.current.trim() && parsed?.detected_language && !valid.has(1)) added.unshift(lines[0]);
    const next = appendChestPage(current.current, added.join("\n"));
    current.current = next;
    setRaw(next);
    setPages(n => n + 1);
    setWarning("");
    return next;
  }, [es]);

  return { raw, replace, pastePage, pages, warning };
}
