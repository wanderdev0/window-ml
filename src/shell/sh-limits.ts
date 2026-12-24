// sh-limits.ts — limits of an `ml.sh` call that model-read text states, in a file with no imports so any bundle can read them.

/** The host's own time limit for a call that names no `timeoutMs` (window-ml-host `DEFAULT_TIMEOUT_MS`): what a detached
 *  call is told it still runs under. */
export const SH_HOST_TIMEOUT_MS = 120_000;   // state: fixed
