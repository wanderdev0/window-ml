// sw-ignored-files.ts — the files git ignores in a worktree `git worktree remove` is about to delete, listed by a sandboxed call of its own.

import { bytesOf, READ_CHUNK, type HostFacts } from "../shell/host-protocol";
import { boundedName, envelopeFor, GRANT_ENVELOPE, IGNORED_SHOWN, parseShRun, planSpawn, shFacts, type IgnoredFiles, type ShFacts, type ShFactsPlace } from "../shell/sh-call";
import { judgeCall } from "./sw-policies";
import { maskName } from "../secret-mask";
import { secretFormsNow } from "./sw-scrub";
import type { ShellHost } from "./sw-shell";
import { spawnBound } from "./sw-spawn";

/** The most of git's list that is read; past it the count is a least one. */
const LIST_BYTES = 4 * 1024 * 1024;
/** A folder whose list takes longer than this is reported as not listed. */
const LIST_TIMEOUT_MS = 10_000;

/** What the listing needs of the call it is made for. */
export interface IgnoredFor {
    host: ShellHost;
    /** The run the call belongs to: its session's hiding rules and policies apply to the listing too. */
    runId: string;
    /** The owner the host records. */
    owner: { run: string; seq: number };
    /** Whether the run was cancelled or its task ended: nothing starts then. */
    over: () => boolean;
    /** The run's cancel: it cancels a listing the host is running. */
    signal: AbortSignal;
    place: ShFactsPlace;
    /** git's version, as the call itself was described with. */
    version: string | null;
}

/**
 * The files git ignores in the folder of a `git worktree remove`, as they are now, or null when they could not be
 * listed. The listing is a call like any other: described by git's manifest, judged by the policies, and started only
 * when it runs without asking, from the same program file and under the host's sandbox. It never raises a card. A folder
 * outside the roots, one that looks secret and one a rule hides is not listed, whoever allowed the removal.
 * @param at the call it is for
 * @param facts that call's facts from the host
 * @param call the same call as it is judged
 * @returns the list, or null: unknown, never "none"
 */
export async function ignoredFiles(at: IgnoredFor, facts: HostFacts, call: Pick<ShFacts, "paths">): Promise<IgnoredFiles | null> {
    const named = call.paths[0], folder = named?.path;
    if (!folder || !named.inRoot || named.secret || named.hiddenBy !== undefined || at.over()) return null;
    let id: string | null = null;
    const cancel = (): void => { if (id) void at.host.client.cancel(id).catch(() => { /* already done */ }); };
    const stop = setTimeout(cancel, LIST_TIMEOUT_MS);
    at.signal.addEventListener("abort", cancel);
    try {
        const plan = planSpawn(parseShRun([[facts.program.path, "ls-files", "--others", "--ignored", "--exclude-standard", "-z"], { cwd: folder, timeoutMs: LIST_TIMEOUT_MS }]),
            { cwd: folder, roots: at.place.roots, ...(at.place.stored ? { stored: at.place.stored } : {}), tilde: false });
        const got = await spawnBound(at.host, at.runId, { ...plan.spawn, owner: at.owner });
        const drop = (): Promise<unknown> => at.host.client.discard(got.id).catch(() => { /* gone */ });
        const f: ShFacts = shFacts(got, at.version, at.place);
        const same = !!got.program.fingerprint && got.program.fingerprint === facts.program.fingerprint && got.placement === "host-sandbox";
        if (!same || judgeCall(at.runId, "sh", f as unknown as Parameters<typeof judgeCall>[2], f.placement).decision !== "allow" || at.over()) { await drop(); return null; }
        id = got.id;
        await at.host.client.start(got.id, envelopeFor(f) ?? GRANT_ENVELOPE);
        const done = await at.host.client.waitDone(got.id);
        if (!("error" in done.stderr)) await at.host.client.release(done.stderr.ptr).catch(() => { /* gone */ });
        if ("error" in done.stdout) return null;
        const { ptr, size, truncated } = done.stdout;
        try {
            if (done.code !== 0) return null;
            const files: string[] = [];
            let count = 0, last = 0, tail: Uint8Array[] = [];
            for (let off = 0; off < Math.min(size, LIST_BYTES);) {
                const part = bytesOf((await at.host.client.read(ptr, off, Math.min(READ_CHUNK, LIST_BYTES - off))).data);
                if (!part.length) return null;
                off += part.length;
                last = part[part.length - 1];
                let from = 0;
                for (let i = part.indexOf(0); i >= 0; i = part.indexOf(0, from)) {
                    if (count++ < IGNORED_SHOWN) files.push(textOf([...tail, part.subarray(from, i)]));
                    tail = [];
                    from = i + 1;
                }
                if (files.length < IGNORED_SHOWN) tail.push(part.subarray(from));
            }
            const cut = truncated || size > LIST_BYTES;
            // git ends every name with a NUL: a whole answer that does not is no list of names.
            if (!cut && last !== 0) return null;
            // Masked whole, before anything cuts or quotes them. Secrets that cannot be read throw: no list is shown then.
            const forms = await secretFormsNow();
            return { files: files.map((n) => boundedName(maskName(n, forms))), count, ...(cut ? { atLeast: true as const } : {}) };
        } finally { await at.host.client.release(ptr).catch(() => { /* gone with the session */ }); }
    } catch { return null; } finally { clearTimeout(stop); at.signal.removeEventListener("abort", cancel); }
}

/**
 * `done.grant` with the registered secrets taken out of every name in it, whole, before `shResult` cuts them. Where the
 * secrets cannot be read no name is said; how many there are still is.
 * @param grant what `done` carried
 * @returns the same report, its names masked
 */
export async function maskedGrant(grant: unknown): Promise<unknown> {
    if (typeof grant !== "object" || grant === null) return grant;
    const g = grant as { entry?: unknown; folder?: unknown; unexpected?: unknown };
    let mask = (_n: string): string => "[REDACTED]";
    try { const forms = await secretFormsNow(); mask = (n) => maskName(n, forms); } catch { /* no name is said */ }
    const text = (n: unknown): unknown => typeof n === "string" ? mask(n) : n;
    const place = (p: unknown): unknown => typeof p === "object" && p !== null && "name" in p ? { ...p, name: text(p.name) } : p;
    return { ...g, entry: place(g.entry), folder: place(g.folder), unexpected: Array.isArray(g.unexpected) ? g.unexpected.map(text) : g.unexpected };
}

/** One name from its pieces; bytes that are no UTF-8 show as U+FFFD. */
function textOf(parts: readonly Uint8Array[]): string {
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    return new TextDecoder().decode(all);
}
