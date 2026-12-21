// sh-probes.ts — the synthetic ml.sh calls a proposed "sh" rule is judged on before it reaches the person (#2512).

/**
 * The most probes one proposed "sh" rule is judged on. A lifted tree's probes are counted from its admitted programs'
 * manifest flags and subcommands plus a fixed set of path, context and put probes; a tree whose count passes this cap
 * is refused as too large to describe, never judged on a sample.
 */
export const SH_PROBE_CAP = 2048;
