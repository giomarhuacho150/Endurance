import { Store } from "lucide-react";
import type { AlbionServer, Language } from "../types/pandora";

interface MarketplaceBoardProps {
  language: Language;
  server: AlbionServer;
  playerName: string | null;
  onNotify: (msg: string) => void;
}

export function MarketplaceBoard({ language }: MarketplaceBoardProps) {
  const isEs = language === "es";

  return (
    <section className="wl-animate-fade flex min-h-[calc(100vh-120px)] w-full items-center justify-center">
      <div className="flex max-w-md flex-col items-center px-6 text-center">
        <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl border border-white/[0.08] bg-[#111113]/85 text-zinc-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <Store className="h-5 w-5" />
        </div>
        <h2 className="font-display text-3xl font-semibold tracking-[-0.02em] text-zinc-100 sm:text-4xl">
          {isEs ? "En desarrollo" : "In development"}
        </h2>
        <p className="mt-2.5 text-[14.5px] font-medium text-zinc-400">
          {isEs
            ? "Tienda Global para todo Albion Online"
            : "Global Store for all of Albion Online"}
        </p>
      </div>
    </section>
  );
}
