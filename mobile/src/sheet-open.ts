// sheet-open.ts — which bottom sheets are on screen, by phase, so Android's Back and the screen reader know a sheet
// owns the screen from the moment it starts to slide in until it has gone.

/** Where a sheet is in its life: `opening` and `closing` are its animations, which a person can act during. */
export type SheetPhase = "closed" | "opening" | "open" | "closing";

// state: ui (which sheets are on screen, so what is behind them can leave the accessibility tree and Back closes the sheet)
const phases = new Map<string, SheetPhase>();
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
 *  accessibility tree. Opening counts: the rows are on screen and tappable while the sheet slides in, and a Back
 *  there used to reach the session layer, which closed under a sheet left stuck over the list. */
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
            if (toIndex >= 0) setPhase(id, fromIndex < 0 ? "opening" : "open");
            else if (sheetPhase(id) !== "closed") setPhase(id, "closing");
        },
        onChange: (index) => setPhase(id, index >= 0 ? "open" : "closed"),
        onDismiss: () => setPhase(id, "closed"),
    };
}

/** Forget a sheet that unmounted, whatever phase it was in. */
export function dropSheet(id: string): void {
    setPhase(id, "closed");
}
