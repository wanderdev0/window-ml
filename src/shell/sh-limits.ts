// sh-limits.ts — limits of an `ml.sh` call that model-read text states, in a file with no imports so any bundle can read them.

/** The host's own time limit for a call that names no `timeoutMs`: what the prompt and a detached call's text say it runs
 *  under. A COPY: the worker sends no limit for such a call, so the host applies its own `DEFAULT_TIMEOUT_MS`
 *  (window-ml-host, `src/session.rs`). A change there needs the same change here. */
export const SH_HOST_TIMEOUT_MS = 120_000;   // state: fixed
