// wait-clock.ts — the time a read-only survey may spend waiting for values of its own (docs/dev/readonly-exec.md, "Halting").

import { WaitedOut } from "./limits";

// Taken once, as the module loads: in a page that is before the page's own scripts run.
const later = globalThis.setTimeout, cancel = globalThis.clearTimeout;
const now: () => number = typeof performance === "object" ? performance.now.bind(performance) : Date.now;

/** One survey's waiting time, a total: it runs while the driver waits for a value and no `ml` call of the script is in
 *  flight, and it is paused, never reset. Once it is spent, {@link over} holds the refusal and the script is not resumed. */
export class WaitClock {
    /** The refusal, once the time is spent. */
    over: WaitedOut | null = null;
    private left: number;
    private calls = 0;
    private end: ((e: WaitedOut) => void) | null = null;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private since = 0;
    constructor(private total: number) { this.left = total; }

    /** An `ml` call of the script is in flight until the returned function is called; calling it again does nothing. */
    call(): () => void {
        this.calls++;
        this.turn();
        let open = true;
        return () => { if (!open) return; open = false; this.calls--; this.turn(); };
    }
    /** The driver waits for a value from now on; `end` is called with the refusal if the time runs out first. */
    wait(end: (e: WaitedOut) => void): void { this.end = end; this.turn(); }
    /** The driver waits no longer. */
    done(): void { this.end = null; this.turn(); }

    /** Start or stop the timer, as the state now asks, keeping what is left. */
    private turn(): void {
        const runs = this.end !== null && this.calls === 0 && this.over === null;
        if (runs === (this.timer !== undefined)) return;
        if (!runs) {
            cancel(this.timer);
            this.timer = undefined;
            this.left = Math.max(0, this.left - (now() - this.since));
            return;
        }
        this.since = now();
        this.timer = later(() => {
            this.timer = undefined;
            this.over = new WaitedOut(this.total);
            this.end?.(this.over);
        }, this.left);
    }
}
