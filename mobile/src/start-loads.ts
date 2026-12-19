// start-loads.ts — RUN THE APP'S STARTUP LOADS SO ONE FAILING STORAGE READ CANNOT BLANK THE APP: each load is caught on
// its own, the rest still run, and the caller starts after all of them have settled either way.

/** Run every load at once and resolve, never rejecting, with each one's value, or undefined where it threw (`onError`
 *  hears which, so the failure is logged and not lost). */
export async function loadEach(loads: (() => Promise<unknown>)[], onError?: (e: unknown, index: number) => void): Promise<unknown[]> {
    return Promise.all(loads.map(async (load, i) => {
        try { return await load(); } catch (e) { onError?.(e, i); return undefined; }
    }));
}
