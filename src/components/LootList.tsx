import { useState, type ReactNode } from "react";
import { TEXT, formatSilver } from "../lib/i18n";
import type { Language } from "../types/endurance";

const PAGE_SIZE = 50;

function normalize(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

// Filter before slicing. Only visible rows create elements or request artwork.
export function LootList<T>({ items, language, className, searchText, children }: {
  items: T[];
  language: Language;
  className: string;
  searchText?: (item: T) => string;
  children: (item: T, index: number) => ReactNode;
}) {
  const t = TEXT[language];
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [query, setQuery] = useState("");
  const key = normalize(query.trim());
  const matches = key && searchText ? items.filter(item => normalize(searchText(item)).includes(key)) : items;
  const remaining = matches.length - limit;
  return (
    <>
      {searchText && (items.length > PAGE_SIZE || query) && (
        <input type="search" className="wl-input mx-2 my-1 h-9 shrink-0 rounded-lg px-3 text-xs"
          aria-label={t.lootSearch} placeholder={t.lootSearch} value={query}
          onChange={event => {
            setQuery(event.target.value);
            setLimit(PAGE_SIZE);
          }} />
      )}
      <ul className={"loot-scroll " + className}>
        {matches.slice(0, limit).map(children)}
        {key && !matches.length && <li className="p-3 text-center text-xs text-zinc-300">{t.lootNoMatches}</li>}
        {remaining > 0 && (
          <li>
            <button type="button" className="w-full py-3 text-xs font-medium text-zinc-200 hover:bg-white/5 hover:text-white"
              onClick={() => setLimit(n => n + PAGE_SIZE)}>
              {t.lootShowMore.replace("{count}", formatSilver(remaining, language))}
            </button>
          </li>
        )}
      </ul>
    </>
  );
}
