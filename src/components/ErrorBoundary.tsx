import { Component, useLayoutEffect, useRef, type ReactNode } from "react";
import { CardArt } from "./BannerArt";
import { LAUNCH_ART } from "../lib/bannerCatalog";
import { TEXT } from "../lib/i18n";
import { useDismissLayer } from "../lib/shortcuts";
import type { Language } from "../types/endurance";

interface Props {
  language?: Language;
  onHome?: () => void;
  onClose?: () => void;
  resetKey?: symbol;
  children: ReactNode;
}

export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  private retry = () => this.setState({ failed: false });

  render() {
    if (!this.state.failed) return this.props.children;
    return <Recovery {...this.props} retry={this.retry} />;
  }
}

function Recovery({ language, onHome, onClose, retry, resetKey }: Props & { retry: () => void }) {
  // Activity suspends lifecycle callbacks while hidden and reconnects layout
  // effects on reveal. A fresh navigation token also covers a rapid A → B → A.
  const failedAt = useRef(resetKey);
  useLayoutEffect(() => {
    if (failedAt.current === resetKey) return;
    failedAt.current = resetKey;
    retry();
  }, [resetKey, retry]);
  const t = TEXT[language ?? (document.documentElement.lang === "en" ? "en" : "es")];
  useDismissLayer(!!onClose, () => onClose?.());
  return (
    <div className={"isolate grid place-items-center p-5 text-white " +
      (onClose ? "endurance-modal-scrim fixed inset-0 z-[90]" : onHome ? "relative min-h-72 flex-1" : "relative min-h-screen bg-slate-900")}>
      {!onHome && !onClose && <CardArt src={LAUNCH_ART[0].src} className="-z-10 opacity-60" />}
      <section role="alert" className="endurance-obsidian-shell rounded-2xl p-7 text-center">
        <h2 className="font-display mb-6 text-xl font-semibold">
          {t.viewError}
        </h2>
        <div className="flex flex-wrap justify-center gap-2 text-sm">
          <button type="button" className="wl-btn-primary rounded-lg px-4 py-2" onClick={retry}>
            {t.reloadView}
          </button>
          {(onClose || onHome) && <button type="button" className="wl-btn-secondary rounded-lg px-4 py-2"
            onClick={onClose ?? (() => { onHome?.(); retry(); })}>
            {onClose ? t.close : t.returnHome}
          </button>}
        </div>
      </section>
    </div>
  );
}
