// deep-manifest.mjs — a made-up program three command levels deep, for the sh card's derivation and probes (#2512).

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
