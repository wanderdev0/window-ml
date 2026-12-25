// resource-target.ts — which thing beyond the filesystem a call acts on (a repository on an API's server): a manifest's `resources` read over the argv and the repository's remotes, to one canonical name or null.

// The rules are docs/spec/PROGRAM_MANIFEST.md, "Resources". Every source that yields a value is collected and they must
// agree; nothing is first-match. Null means "nobody can tell", which no policy's allow covers, so every doubt is null.
// The host canonicalizes a remote's URL by the same rule (window-ml-host's gitconfig.rs, `canonical_remote`).

/** A kind of thing a program acts on beyond the filesystem: the form of its canonical name, and where a call says which
 *  one it is. */
export interface ResourceSpec {
    /** The regex a whole canonical name matches (lowercase, `owner/repo`, no `.git`). */
    pattern: string;
    /** Every place a call can name one. */
    from: readonly ResourceSource[];
}

/** One place a call names a resource. */
export type ResourceSource =
    // The value of one of these flags.
    | { flag: readonly string[] }
    // An operand matching a regex, whose group 1 is the name.
    | { operand: { pattern: string } }
    // The repository the call runs in, by its git remotes on these hosts; used only when the arguments name none.
    | { cwd: { gitRemote: { hosts: readonly string[] } } };

/** One remote of a repository as the host reports it (`repo.remotes`): never a URL, which can hold a token. */
export type RepoRemote = { name: string; host: string; target: string };

/** What an argv says that could name a resource: each flag with its value (absent when it was given none), each operand. */
export type NamedByArgv = { flags: readonly { name: string; value?: string }[]; operands: readonly string[] };

/** The longest argument read as a name, as long as the longest remote URL the host reads. */
const MAX_NAME = 2048;

/** Printable ASCII with no percent-escape: `toLowerCase` folds some characters outside it onto ASCII letters (the Kelvin
 *  sign onto `k`), and an escape can spell a separator. */
const plain = (s: string): boolean => s.length <= MAX_NAME && /^[!-~]+$/.test(s) && !s.includes("%");

/**
 * The canonical name a value gives, or null: `owner/repo` or `host/owner/repo` with a listed host, lowercased, one
 * trailing `.git` stripped, the whole of it matching the resource's pattern.
 * @param value the name as given
 * @param pattern the resource's `pattern`
 * @param hosts the hosts a value may name (lowercase)
 */
export function canonicalTarget(value: string, pattern: string, hosts: readonly string[]): string | null {
    if (!plain(value)) return null;
    let segs = value.toLowerCase().split("/");
    if (segs.length === 3) {
        if (!hosts.includes(segs[0])) return null;
        segs = segs.slice(1);
    }
    if (segs.length !== 2) return null;
    const [owner, repo] = [segs[0], segs[1].replace(/\.git$/, "")];
    if ([owner, repo].some((s) => s === "" || s === "." || s === "..")) return null;
    const name = `${owner}/${repo}`;
    return new RegExp(`^(?:${pattern})$`).test(name) ? name : null;
}

/** Whether an operand is a URL, whatever its scheme's case: one that names no resource names something else. */
const isUrl = (a: string): boolean => a.includes(":/");

/**
 * The one thing a call acts on, over the whole argv together, or null when the call does not say, says two different
 * things, or says one in a form that is not read.
 * @param spec the resource as its manifest declares it
 * @param argv the flags and operands the call's grammar read
 * @param remotes the remotes of the repository the call runs in, or null when the host did not say
 */
export function resolveTarget(spec: ResourceSpec, argv: NamedByArgv, remotes: readonly RepoRemote[] | null | undefined): string | null {
    const flags = new Set(spec.from.flatMap((s) => "flag" in s ? s.flag : []));
    const operands = spec.from.flatMap((s) => "operand" in s ? [new RegExp(s.operand.pattern)] : []);
    const hosts = spec.from.flatMap((s) => "cwd" in s ? s.cwd.gitRemote.hosts : []);
    const canon = (v: string | undefined) => v === undefined ? null : canonicalTarget(v, spec.pattern, hosts);

    const given: (string | null)[] = argv.flags.filter((f) => flags.has(f.name)).map((f) => canon(f.value));
    for (const a of argv.operands) {
        // Too long to match a regex against, and a name nobody writes.
        if (a.length > MAX_NAME) { given.push(null); continue; }
        const hits = operands.map((re) => re.exec(a)).filter((x) => x !== null);
        // A dot segment or an escape in the rest of the operand can move it off the name in front.
        const sound = plain(a) && !a.split(/[/\\?#]/).some((s) => s === "." || s === "..");
        if (hits.length) for (const h of hits) given.push(sound ? canon(h[1]) : null);
        else if (isUrl(a)) given.push(null);
    }
    if (given.length) return agreed(given);
    // Every remote on a listed host must name the same thing, so which of them the program would pick does not matter.
    // The host reports no remotes when a remote's `gh-resolved` is not `base`, so agreement is enough.
    return agreed((remotes ?? []).filter((r) => hosts.includes(r.host)).map((r) => canon(r.target)));
}

/** The one value every entry holds, or null when there are none, two that differ, or one that is null. */
function agreed(values: readonly (string | null)[]): string | null {
    return values.length && values.every((v) => v === values[0]) ? values[0] : null;
}
