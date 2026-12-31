import { useLayoutEffect, useRef, useState } from "react";
import { version } from "../../package.json";
import emblem from "../../src-tauri/icons/128x128@2x.png";
import { LAUNCH_ART } from "../lib/bannerCatalog";
import { isTauriRuntime } from "../lib/webAdapter.ts";
import { CardArt } from "./BannerArt";

const KEY = "endurance_launch_curtain_v1";
const DURATION = 3500;

export function firstLaunchOfVersion(): boolean {
    if (!isTauriRuntime()) return false;
    try {
        return localStorage.getItem(KEY) !== version;
    } catch {
        // When storage is unavailable, daily launches still go straight to the client.
        return false;
    }
}

export function LaunchCurtain({ onFinish }: { onFinish: () => void }) {
    const root = useRef<HTMLDivElement>(null);
    const [ready, setReady] = useState(false);
    useLayoutEffect(() => {
        if (!isTauriRuntime()) {
            onFinish();
            return;
        }
        const media = window.matchMedia("(prefers-reduced-motion: reduce)");
        try {
            localStorage.setItem(KEY, version);
        } catch {
            onFinish();
            return;
        }
        if (media.matches) {
            onFinish();
            return;
        }
        let stopped = false;
        const finish = () => {
            if (!stopped) onFinish();
            stopped = true;
        };
        media.addEventListener("change", finish);
        // Decode the actual elements to avoid a second decode during the crossfade.
        // A missing file, suspended animator or failed decoder must never block boot.
        let timer = window.setTimeout(finish, 1800);
        const images = Array.from(root.current?.querySelectorAll("img") ?? []);
        void Promise.all(images.map(async img => img.decode()))
            .then(() => {
                if (stopped) return;
                clearTimeout(timer);
                setReady(true);
                timer = window.setTimeout(finish, DURATION + 120);
            })
            .catch(finish);
        return () => {
            stopped = true;
            clearTimeout(timer);
            media.removeEventListener("change", finish);
        };
    }, [onFinish]);

    return (
        <div
            ref={root}
            aria-hidden="true"
            className="launch-curtain fixed inset-0 z-[100] isolate grid place-items-center overflow-hidden"
            data-ready={ready}
            style={{ animationDuration: DURATION + "ms" }}
            onAnimationEnd={event => {
                if (event.target === event.currentTarget) onFinish();
            }}
        >
            {LAUNCH_ART.map(art => (
                <CardArt key={art.src} src={art.src} className="launch-wall" />
            ))}
            <div className="launch-veil absolute inset-0" />
            <div className="relative flex flex-col items-center gap-4">
                <img
                    src={emblem}
                    width={96}
                    height={96}
                    alt=""
                    draggable={false}
                    className="rounded-full ring-1 ring-white/45 shadow-[0_16px_40px_rgba(4,9,20,0.55)]"
                />
                <span className="font-display text-[clamp(42px,4.8vw,66px)] leading-none font-semibold tracking-[-0.045em] text-white [text-shadow:0_2px_18px_rgba(6,12,24,0.72)]">
                    Endurance
                </span>
            </div>
            <div className="launch-beam absolute inset-x-0 bottom-0 h-[2px] origin-left" />
        </div>
    );
}
