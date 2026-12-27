// show-thinking.ts — WHETHER A FINISHED REPLY KEEPS ITS THINKING, as this phone's own setting: the chat page's "Show
// thinking in finished replies", which the app's Settings screen draws as a native switch.
//
// The APP owns it and the PAGE applies it, as for the code size (code-size.ts): the value lives in AsyncStorage here and
// rides to the page on the theme message (`BridgeTheme.showThinking`), because the WebView keeps nothing
// (mobile/AGENTS.md). Off unless this phone turned it on. While a reply is being written its thinking shows either way.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

const KEY = "wml-show-thinking";

let on = false;
const listeners = new Set<() => void>();
const snapshot = (): boolean => on;

/** Read this device's choice into memory. Call once at startup, beside the code size. Anything but a stored "true" is off. */
export async function loadShowThinking(): Promise<void> {
    try { on = (await AsyncStorage.getItem(KEY)) === "true"; } catch { on = false; }
    for (const cb of listeners) cb();
}

/** Keep, or leave out, the thinking of finished replies here. */
export function setShowThinking(next: boolean): void {
    on = next;
    for (const cb of listeners) cb();
    void AsyncStorage.setItem(KEY, String(next));
}

/** Whether finished replies keep their thinking, re-rendering the caller when it changes. */
export function useShowThinking(): boolean {
    return useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, snapshot, snapshot);
}
