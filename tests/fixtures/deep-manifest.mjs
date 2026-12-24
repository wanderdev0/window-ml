// deep-manifest.mjs — made-up programs, one three command levels deep, for the sh card's derivation and probes (#2512).

// No shipped manifest has a value-taking option above two subcommand levels, or a spelling two levels share with an effect
// at the lower one, so a derivation can be wrong there and every row over the shipped ones still pass. Here each level has
// an option that takes a value (`--v0`, `--v1`, `--v2`), a plain flag (`--p…`), a flag with an effect of its own kind
// (`--e…`) and one spelling it shares with the level below under another meaning (`-s`: deep and a/b; `-t`: a/b and x/y).

const level = (n, effect, shared, subcommands) => ({
    effects: [], paths: "none", noPaths: "nothing",
    flags: { [`--v${n}`]: { value: true }, [`--p${n}`]: {}, [`--e${n}`]: effect, ...shared },
    ...(subcommands ? { subcommands } : {}),
});
const RUNS = { effects: ["runs-code"] }, WRITES = { effects: ["write"] }, NETWORK = { effects: [{ network: { direction: "both" } }] };
const leaf = () => level(2, NETWORK, { "-t": RUNS });
const middle = () => level(1, WRITES, { "-s": WRITES, "-t": NETWORK }, { x: leaf(), y: leaf() });

/** The program `deep`: `deep [options] a|b [options] x|y [options]`. */
export const DEEP = { program: "deep", version: { args: ["--version"], pattern: "([0-9.]+)", range: ">=1.0.0 <2" }, okCodes: [0], echoes: false,
    command: level(0, RUNS, { "-s": RUNS }, { a: middle(), b: middle() }) };

/** The manifests a derivation or a judge is given to know `deep` alone. */
export const DEEP_MANIFESTS = { deep: DEEP };

const OUT = { effects: ["write"], value: true };
/** The program `knot`: what no shipped manifest and not `deep` has, a flag with an effect that has two spellings and takes a
 *  value (`-o V`, `--out V`), beside letters that stand in one word (`-qo V`), at a level above a subcommand and at it. */
export const KNOT = { program: "knot", version: { args: ["--version"], pattern: "([0-9.]+)", range: ">=1.0.0 <2" }, okCodes: [0], echoes: false,
    command: { effects: [], paths: "none", noPaths: "nothing", clusters: true, flags: { "-o": OUT, "--out": OUT, "-q": {}, "-n": { value: true }, "-r": { effects: ["runs-code"] } },
        subcommands: { a: { effects: [], paths: "none", noPaths: "nothing", clusters: true, flags: { "-o": OUT, "--out": OUT, "-q": {}, "-r": { effects: ["runs-code"] } } } } } };

/** The manifests a derivation or a judge is given to know `knot` alone. */
export const KNOT_MANIFESTS = { knot: KNOT };

/** The program `tool` alone: a flag with an effect that only one of its two flavours has, which no command level lists. */
export const FLAVOURED_MANIFESTS = { tool: { program: "tool", version: { range: "*", args: [], pattern: "" }, okCodes: [0], echoes: false, flavours: { gnu: { probe: { args: ["--version"], pattern: "GNU" } }, bsd: { system: "macos" } },
    command: { effects: ["read"], paths: "none", noPaths: "nothing", flavour: { gnu: { flags: { "--out": { value: true, valueIsPath: "write", effects: ["write"] } } } } } } };
