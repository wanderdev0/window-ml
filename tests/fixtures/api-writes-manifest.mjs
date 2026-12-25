// api-writes-manifest.mjs — a program with a flag that writes a file, one that writes to a declared API resource, and one that does both.

const MERGE = { resource: "repo", family: "pr.merge", op: "write" };

/** The one manifest, by program. No shipped manifest declares a resource, so a rule's card is built over this one. */
export const API_WRITES = { hubber: {
    program: "hubber", version: { args: ["--version"], pattern: "([0-9.]+)", range: ">=1.0.0 <2" }, okCodes: [0], echoes: false,
    resources: { repo: { pattern: "^[a-z]+/[a-z]+$", from: [{ flag: ["--repo"] }] } },
    command: { effects: [], paths: "none", noPaths: "nothing", flags: {
        "--repo": { value: true }, "--merge": { effects: [MERGE] }, "--save": { effects: ["write"] }, "--both": { effects: ["write", MERGE] },
        "--fetch": { effects: [{ network: { direction: "write" } }] },
    } },
} };

/** The rule that admits every call of the program. */
export const API_WRITES_RULE = '(c) => c.argv[0] === "hubber"';
