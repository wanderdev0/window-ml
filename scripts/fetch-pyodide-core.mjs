// fetch-pyodide-core.mjs — puts this clone's pinned Pyodide core in `pyodide-core/`, never writing into a core other clones share through a symlink.
//
// Clones share one core by symlinking `pyodide-core` to the main checkout's. When this clone pins a different core
// than the link's target holds, refetching through the link would break every clone on the other pin, so the link is
// replaced by a clone-local folder and its target is left alone. A link whose target already holds the pin is kept.
// `scripts/fetch-pyodide-wheels.mjs` (`npm run fetch-pyodide`) calls `installCore`; the decision is `decideCore`.

import { lstat, stat, readlink, readFile, rm, mkdir, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

/** The sha256 a core folder's `.pin` ("<artefact.name> <sha256>") records, or null when it has none. */
async function readPinSha(dir) {
    try {
        return (await readFile(path.join(dir, ".pin"), "utf8")).trim().split(" ")[1] || null;
    } catch (e) {
        if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
        throw e;
    }
}

/**
 * What `dir` is on disk: absent, a real folder (`dir`), or a symlink (`link`) with its resolved target, whether that
 * target exists, and the sha256 the core it reaches records in `.pin` (null when it has none).
 * @param {string} dir
 * @returns {Promise<{kind: "absent"} | {kind: "dir", pin: string|null} | {kind: "link", target: string, targetExists: boolean, pin: string|null}>}
 */
export async function inspectCore(dir) {
    let st;
    try {
        st = await lstat(dir);
    } catch (e) {
        if (e.code === "ENOENT") return { kind: "absent" };
        throw e;
    }
    if (!st.isSymbolicLink()) return { kind: "dir", pin: await readPinSha(dir) };
    const target = path.resolve(path.dirname(dir), await readlink(dir));
    const targetExists = await stat(dir).then(() => true, () => false);
    return { kind: "link", target, targetExists, pin: targetExists ? await readPinSha(dir) : null };
}

/**
 * What to do with `pyodide-core` given what it is and the sha256 this clone pins: `keep` it (a link whose target holds
 * the pin), `fetch` into it in place (absent or a real folder, as before links were handled), or `unlink` it and fetch
 * into a clone-local folder (a link whose target holds another core, no `.pin`, or nothing). A link is never fetched
 * through: its target belongs to other clones. `why` says why a link is kept or replaced, else null.
 * @param {Awaited<ReturnType<typeof inspectCore>>} state
 * @param {string|null|undefined} pinnedSha
 * @returns {{action: "keep"|"fetch"|"unlink", why: string|null}}
 */
export function decideCore(state, pinnedSha) {
    if (state.kind !== "link") return { action: "fetch", why: null };
    const short = (s) => s.slice(0, 12);
    if (!state.targetExists) return { action: "unlink", why: `it points at ${state.target}, which does not exist` };
    if (!state.pin) return { action: "unlink", why: `${state.target} has no .pin, so which core it holds is unknown` };
    if (!pinnedSha) return { action: "unlink", why: `no sha256 is pinned, so ${state.target} cannot be shown to hold this clone's core` };
    if (state.pin === pinnedSha) return { action: "keep", why: `${state.target} already holds the pinned core (sha256 ${short(pinnedSha)}…)` };
    return { action: "unlink", why: `${state.target} holds sha256 ${short(state.pin)}… but this clone pins ${short(pinnedSha)}…` };
}

/** Unpacks a core tarball's bytes into `dir`, through a temporary `.tarball.tgz` that is removed after. */
export async function unpackTarball(buf, dir) {
    await writeFile(path.join(dir, ".tarball.tgz"), buf);
    execFileSync("tar", ["-xzf", path.join(dir, ".tarball.tgz"), "-C", dir]);
    await rm(path.join(dir, ".tarball.tgz"));
}

/**
 * Installs the pinned core into `dir` as `decideCore` says: downloads (`obtain`), checks the sha256 against the pin
 * BEFORE anything on disk changes, unpacks (`unpack`) and writes `.pin`. A replaced link is unlinked, never removed
 * recursively, so its target is untouched; one line through `log` says it was replaced and why.
 * @param {string} dir
 * @param {{name: string, pinnedSha?: string|null, obtain: () => Promise<Buffer>, unpack?: (buf: Buffer, dir: string) => Promise<void>, log?: (line: string) => void}} opts
 * @returns {Promise<{action: "keep"|"fetch"|"unlink", why: string|null}>}
 */
export async function installCore(dir, { name, pinnedSha, obtain, unpack = unpackTarball, log = console.log }) {
    const state = await inspectCore(dir);
    const decision = decideCore(state, pinnedSha);
    if (decision.action === "keep") {
        log(`${dir} is a link and ${decision.why}: left as it is.`);
        return decision;
    }
    const buf = await obtain();
    const sha = createHash("sha256").update(buf).digest("hex");
    if (pinnedSha && sha !== pinnedSha) throw new Error(`core tarball sha256 ${sha} ≠ pinned ${pinnedSha}`);
    if (decision.action === "unlink") {
        await unlink(dir);
        log(`${dir} was a link shared with other clones and ${decision.why}: replaced it with this clone's own folder, leaving the link's target untouched.`);
    } else {
        await rm(dir, { recursive: true, force: true });
    }
    await mkdir(dir, { recursive: true });
    await unpack(buf, dir);
    await writeFile(path.join(dir, ".pin"), `${name} ${sha}\n`);
    log(`Core ${name} (${(buf.length / 1e6).toFixed(1)} MB, sha256 ${sha.slice(0, 12)}…) → ${dir}/`);
    return decision;
}
