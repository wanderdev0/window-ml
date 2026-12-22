// sheet-open.ts — which bottom sheets are on screen, by phase, so Android's Back and the screen reader know a sheet
// owns the screen from the moment it is presented until it has gone, and what Back does to the newest one.

/** Where a sheet is in its life. `presenting`: asked to open, before the library has mounted it (it waits a frame, and
 *  its first animation came 50 to 100 ms later on the emulator); `opening` and `closing` are its animations, which a
 *  person can act during. */
export type SheetPhase = "closed" | "presenting" | "opening" | "open" | "closing";

/** How long a `presenting` sheet may wait for its open animation before it gives the screen back: a present() the
 *  library dropped must not keep Back and the screen reader from the screen behind for good. A Back it took is kept,
 *  so a sheet that still shows after this is dismissed as it starts. */
export const PRESENT_TIMEOUT_MS = 2000;

// state: ui (which sheets are on screen, newest last, so what is behind them can leave the accessibility tree and Back closes the newest)
const phases = new Map<string, SheetPhase>();
// state: ui (each presented sheet's own dismiss, which Back calls)
const dismissers = new Map<string, () => void>();
// state: ui (sheets Back dismissed while they were only presenting: dismissed when their open animation starts)
const pendingDismiss = new Set<string>();
// state: ui (each presenting sheet's fallback timer, replaced on every present so a sheet presented again is timed from its new present)
const fallbacks = new Map<string, ReturnType<typeof setTimeout>>();
// state: ui (the subscribers of `useSheetOpen`)
export const sheetListeners = new Set<() => void>();

/** Set one sheet's phase, telling the subscribers only when whether ANY sheet is on screen changed. */
function setPhase(id: string, phase: SheetPhase): void {
    const was = anySheetOpen();
    if (phase === "closed") phases.delete(id); else phases.set(id, phase);
    if (was !== anySheetOpen()) for (const l of sheetListeners) l();
}

/** The phase of one sheet; a sheet never seen is `closed`. */
export function sheetPhase(id: string): SheetPhase {
    return phases.get(id) ?? "closed";
}

/** Whether any sheet is in any phase but `closed`: then Back closes the sheet, and what is behind it is out of the
 *  accessibility tree. Presenting and opening count: a Back there used to reach the session layer, which closed under
 *  a sheet that then slid in and stayed stuck over the list. */
export function anySheetOpen(): boolean {
    return phases.size > 0;
}

/** The BottomSheetModal callbacks that keep one sheet's phase. `onAnimate` fires when an animation STARTS, which is
 *  what marks a sheet open before its rows can be tapped; `onChange` fires once it has settled. */
export function sheetEvents(id: string): {
    onAnimate: (fromIndex: number, toIndex: number) => void;
    onChange: (index: number) => void;
    onDismiss: () => void;
} {
    return {
        onAnimate: (fromIndex, toIndex) => {
            if (toIndex >= 0) {
                setPhase(id, fromIndex < 0 ? "opening" : "open");
                // A Back came while the library had not mounted it: dismiss now that it can be.
                if (pendingDismiss.delete(id)) dismissers.get(id)?.();
            } else if (sheetPhase(id) !== "closed") setPhase(id, "closing");
        },
        onChange: (index) => setPhase(id, index >= 0 ? "open" : "closed"),
        onDismiss: () => setPhase(id, "closed"),
    };
}

/** Present a sheet: it owns the screen from this call, before the library has mounted it. Refused while its host
 *  (the session layer) is shut, so a tap that reaches JS after a Back closed the layer opens nothing over the list.
 *  `present` and `dismiss` are the library's own. Returns whether it presented. */
export function presentSheet(id: string, hostOpen: boolean, present: () => void, dismiss: () => void): boolean {
    if (!hostOpen) return false;
    dismissers.set(id, dismiss);
    if (sheetPhase(id) === "closed") {
        // A new request to see it: a Back queued for an earlier present that never showed is not for this one.
        pendingDismiss.delete(id);
        setPhase(id, "presenting");
        clearTimeout(fallbacks.get(id));
        fallbacks.set(id, setTimeout(() => {
            fallbacks.delete(id);
            // The queued dismiss stays: a sheet the library mounts after this still closes for the Back it took.
            if (sheetPhase(id) === "presenting") setPhase(id, "closed");
        }, PRESENT_TIMEOUT_MS));
    }
    present();
    return true;
}

/** Android's Back, asked at press time: with a sheet on screen it dismisses the newest one (once it starts animating,
 *  if it is only presenting) and takes the Back; with none it lets Back go on. A `hardwareBackPress` handler. */
export function backToSheet(): boolean {
    const id = [...phases.keys()].pop();
    if (id === undefined) return false;
    if (phases.get(id) === "presenting") pendingDismiss.add(id);
    else dismissers.get(id)?.();
    return true;
}

/** Forget a sheet that unmounted, whatever phase it was in, and any dismiss Back queued for it. */
export function dropSheet(id: string): void {
    pendingDismiss.delete(id);
    dismissers.delete(id);
    setPhase(id, "closed");
}
