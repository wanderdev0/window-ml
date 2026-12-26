// app.tsx — the toolbar popup's frame: the header's three ways out, the main view and the settings sliding over it, the tooltip and the confirmation.

import { signal } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import { IconChat, IconGear, IconPuzzle } from "../sidebar/icons";
import { CursorTipLayer, cursorTipOn } from "../sidebar/ui-kit";
import { StatusLine } from "./common";
import { form } from "./config";
import { ManageCard } from "./manage";
import { openChat, openExtensionPage, Settings } from "./settings";
import { SiteCard } from "./site-card";
import { holdBelow, ReviewDialog, reviewing, WaitingCard } from "./waiting";

/** Which view shows. */
export const view = signal<"main" | "settings">("main");   // state: ui

/**
 * The popup.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 */
export function Popup() {
    const settings = view.value === "settings";
    const blocked = !!reviewing.value;
    const viewport = useRef<HTMLDivElement>(null);
    const panes = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
    // The viewport is as tall as the view that shows, so the popup's height follows it.
    const fit = (): void => {
        const pane = panes[view.value === "settings" ? 1 : 0].current;
        if (pane && viewport.current) viewport.current.style.height = pane.offsetHeight ? `${pane.offsetHeight}px` : "";
    };
    useLayoutEffect(fit);
    useLayoutEffect(() => {
        if (typeof ResizeObserver !== "function") return;
        const observer = new ResizeObserver(fit);
        for (const p of panes) observer.observe(p.current!);
        return () => observer.disconnect();
    }, []);
    return (
        <>
            <div class="pm-head" inert={blocked}>
                <h1>window.ml</h1>
                <span class="pm-icons">
                    <button type="button" id="openExtensions" class="icon-btn" aria-label="Open this extension's page in the browser" {...cursorTipOn("This extension's page in the browser: pin it, turn it off, allow it in incognito")} onClick={() => void openExtensionPage("head")}><IconPuzzle /></button>
                    <button type="button" id="openChat" class="icon-btn" aria-label="Open all sessions and chats" {...cursorTipOn("All sessions and chats: read them, answer them, start new ones")} onClick={() => openChat()}><IconChat /></button>
                    <button type="button" id="openConfig" class="icon-btn" aria-label="Settings" aria-expanded={settings} aria-controls="config" {...cursorTipOn("Settings: connection, permissions, appearance")} onClick={() => { view.value = settings ? "main" : "settings"; }}>
                        <IconGear />
                        {/* Something in the settings still needs doing: there is no connection yet. */}
                        <span class="pend" id="configPending" hidden={!!form.value.chatUrl.trim()} />
                    </button>
                </span>
            </div>
            <div inert={blocked}><StatusLine at="head" /></div>
            <div class="pm-viewport" ref={viewport} inert={blocked}>
                <div class="pm-track" data-view={view.value}>
                    <div class="pm-pane main" ref={panes[0]} inert={settings} {...holdBelow}>
                        <WaitingCard />
                        <ManageCard />
                        <SiteCard />
                    </div>
                    <div id="config" class="pm-pane settings" ref={panes[1]} inert={!settings}>
                        <Settings onBack={() => { view.value = "main"; }} />
                    </div>
                </div>
            </div>
            <ReviewDialog />
            <CursorTipLayer />
        </>
    );
}
