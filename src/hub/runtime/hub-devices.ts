// hub-devices.ts — the devices this runtime has seen on its account, and what it has revoked: the runtime's
// ALLOWLIST, which is the authoritative revocation (window-ml-hub docs/design/revocation.md). A revoked device stops
// being answered and granted the moment it is revoked here; the signed list this also produces is for the publishers
// the runtime cannot reach any other way (box connectors), which verify it and rotate.
//
// A device is on the list because it was SEEN: presence with a chain that verified to the account root. Pairing happens
// on the root device, so the runtime learns of a device when it first comes online, and `lastSeenMs` is what makes a
// forgotten one visible (a runtime renews what it lists, so nothing leaves by expiring).
//
// chrome-free; persistence is injected (the keyring's records, in the worker).
import type { Certificate } from "../../proto/wmlhub/v1/identity.gen";
import { CertificateBody } from "../../proto/wmlhub/v1/identity.gen";
import type { DeviceInfo } from "../../session/session-host";
import { principalId, type Identity, type Verified } from "../keys";
import { bytes, type Bytes } from "../hpke";
import { Revoked, certificateHash, signRevocations } from "../revocation";
import { CLOCK_WINDOW_MS } from "../seal";
import { Role } from "../wire";

const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string): Bytes => new Uint8Array(h.match(/../g)!.map((b) => parseInt(b, 16))) as Bytes;

/** One device as the runtime last saw it. */
interface Seen {
    principal: string;
    label: string;
    role: DeviceInfo["role"];
    scopes: string[];
    mayPair: boolean;
    mayRevoke: boolean;
    /** What the account has NARROWED this device to, when it has. Kept beside the certificate's own scopes rather
     *  than replacing them: the certificate is what other publishers verify and this runtime cannot change it, so the
     *  two are different facts and the effective set is their intersection (`allowed`). */
    narrowed?: string[];
    notAfterMs: number;
    lastSeenMs: number;
    /** hex principal of the issuer, when a delegate issued it */
    grantedBy?: string;
}

/** What is persisted. */
export interface DeviceState {
    devices: Record<string, Seen>;
    revoked: { principals: string[]; certificates: string[] };
    /** the version of the last list signed, epoch ms: each new one is later, however fast the clock moves */
    version: number;
    /** when a list was last signed, so it is re-signed at least daily (the publishers' freshness floor is 7 days) */
    signedAtMs: number;
    /**
     * THE COMMANDS ALREADY ADMITTED, per sender (a principal already a key of `devices`): `[nonce hex, forget at ms]`.
     * Kept here, beside the allowlist, because this record is what outlives a connection, a worker eviction and a
     * browser restart; a replay window kept with the connection was new again on the next one (`admit`). Random nonces
     * and expiries only: no session, command or body. A revoke keeps them until they expire. Never listed (`list`), never in a hub message, never backed up
     * (the hub keyring is `backup: "never"`, backup-inventory.ts). Absent in a record written before it existed.
     */
    admitted?: Record<string, Array<[string, number]>>;
}

/** How many commands one sender may have admitted at once; past it the sender is refused as busy, never forgotten early. */
export const MAX_ADMITTED_PER_SENDER = 512;
/** How long an admitted nonce is kept: after this its command fails the clock check anyway (the rule in seal.ts's `ReplayWindow`). */
export const ADMIT_KEEP_MS = 2 * CLOCK_WINDOW_MS + 1;
/** What `admit` decided: run it, a replay, a sender over its share, or recorded in memory but not on disk. */
export type Admission = "new" | "replay" | "busy" | "unsaved";

/** How often a list is re-signed with the same entries, so the publishers' freshness floor never bites. */
export const RESIGN_EVERY_MS = 24 * 60 * 60 * 1000;

const ROLE: Record<number, DeviceInfo["role"]> = { [Role.ROLE_CLIENT]: "client", [Role.ROLE_RUNTIME]: "runtime", [Role.ROLE_BOX_CONNECTOR]: "box-connector" };

/** The runtime's allowlist and revocations, persisted through `load` / `save`. */
export class DeviceRegistry {
    private state: DeviceState = { devices: {}, revoked: { principals: [], certificates: [] }, version: 0, signedAtMs: 0 };
    private writing: Promise<void> = Promise.resolve();

    private constructor(private readonly save: (s: DeviceState) => Promise<void>) {}

    static async open(load: () => Promise<DeviceState | null>, save: (s: DeviceState) => Promise<void>): Promise<DeviceRegistry> {
        const r = new DeviceRegistry(save);
        const had = await load().catch(() => null);
        if (had) r.state = had;
        return r;
    }

    private persist(): Promise<void> {
        const snapshot = structuredClone(this.state);
        this.writing = this.writing.then(() => this.save(snapshot)).catch(() => { /* kept in memory; written next time */ });
        return this.writing;
    }

    /** `persist`, in the same queue, but the caller learns when THIS write failed. */
    private persistOrThrow(): Promise<void> {
        const snapshot = structuredClone(this.state);
        const write = this.writing.then(() => this.save(snapshot));
        this.writing = write.catch(() => { /* the caller was told */ });
        return write;
    }

    /** The admitted nonces still live at `nowMs`, read defensively: a malformed field is an empty window, never a throw. */
    private live(nowMs: number): Record<string, Array<[string, number]>> {
        const had = this.state.admitted;
        const out: Record<string, Array<[string, number]>> = {};
        if (had && typeof had === "object" && !Array.isArray(had)) {
            for (const [sender, list] of Object.entries(had)) {
                if (!/^[0-9a-f]{64}$/.test(sender) || !Array.isArray(list)) continue;
                const kept = list.filter((e): e is [string, number] =>
                    Array.isArray(e) && typeof e[0] === "string" && /^[0-9a-f]{32}$/.test(e[0]) && typeof e[1] === "number" && e[1] > nowMs);
                if (kept.length) out[sender] = kept;
            }
        }
        this.state.admitted = out;
        return out;
    }

    /**
     * ADMIT A COMMAND ONCE, across connections, worker evictions and restarts: the check and the mark happen together,
     * synchronously (commands are answered concurrently), and the record is WRITTEN before the caller may run it.
     * `unsaved` keeps the mark in memory, so this worker still refuses a replay, but the caller must not run the
     * command: a worker evicted after running it would find no mark and run it again.
     */
    async admit(sender: string, nonce: string, nowMs: number): Promise<Admission> {
        const from = sender.toLowerCase();
        const n = nonce.toLowerCase();
        const all = this.live(nowMs);
        const mine = all[from] ?? [];
        if (mine.some(([x]) => x === n)) return "replay";
        if (mine.length >= MAX_ADMITTED_PER_SENDER) return "busy";
        all[from] = [...mine, [n, nowMs + ADMIT_KEEP_MS]];
        try {
            await this.persistOrThrow();
        } catch {
            return "unsaved";
        }
        return "new";
    }

    /** The revocations as a `Revoked`, which is what knows how to test a chain (ANY certificate named, renewals, undecodable). */
    private held(): Revoked {
        return new Revoked(this.state.version, "", new Set(this.state.revoked.principals), new Set(this.state.revoked.certificates));
    }

    /** Is anything in this chain revoked here? */
    revokes(chain: Certificate[]): Promise<boolean> {
        return this.held().revokes(chain);
    }

    /** Is this principal revoked outright? */
    isRevoked(principal: string): boolean {
        return this.state.revoked.principals.includes(principal.toLowerCase());
    }

    /** A device came online with a chain that verified. Recorded (or refreshed) unless it is revoked. */
    async seen(chain: Certificate[], verified: Verified, nowMs: number): Promise<void> {
        const principal = hex(verified.principal);
        if (this.isRevoked(principal) || (await this.revokes(chain))) return;
        const leaf = verified.leaf;
        const issuer = chain.length > 1 ? CertificateBody.decode(chain[1].body).subject : null;
        this.state.devices[principal] = {
            principal, label: leaf.label, role: ROLE[leaf.role] ?? "client", scopes: [...leaf.scopes],
            mayPair: leaf.mayPair, mayRevoke: leaf.mayRevoke, notAfterMs: Number(leaf.notAfterMs), lastSeenMs: nowMs,
            // CARRIED THROUGH, because this runs on every connection: a device that reconnected would otherwise widen
            // itself back to whatever its certificate says, which is the one thing narrowing must survive.
            ...(this.state.devices[principal]?.narrowed ? { narrowed: this.state.devices[principal].narrowed } : {}),
            ...(issuer ? { grantedBy: hex(await principalId(bytes(issuer))) } : {}),
        };
        await this.persist();
    }

    /** The devices this runtime lists: seen and not revoked, most recently seen first. */
    list(): DeviceInfo[] {
        return Object.values(this.state.devices)
            .filter((d) => !this.isRevoked(d.principal))
            .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
            .map((d) => ({
                principal: d.principal, label: d.label, role: d.role,
                kind: d.role === "runtime" ? "browser" : d.role === "box-connector" ? "headless" : "phone",
                // What it may ACTUALLY do, which is what a person reading the list is asking. A certificate this
                // runtime cannot change still says the wider set; the narrowing is the account's and is enforced here.
                scopes: this.allowed(d.principal, d.scopes) as DeviceInfo["scopes"], notAfterMs: d.notAfterMs, lastSeenMs: d.lastSeenMs,
                ...(d.mayPair ? { mayPair: true } : {}), ...(d.mayRevoke ? { mayRevoke: true } : {}),
                ...(d.grantedBy ? { grantedBy: d.grantedBy } : {}),
            }));
    }

    /**
     * WHAT A DEVICE MAY ACTUALLY DO: the scopes its certificate carries, narrowed by whatever the account has taken
     * away. The intersection rather than the override, so a narrowing can never hand a device something its
     * certificate does not carry — this runtime cannot issue scopes (it holds none), and the allowlist must not
     * become a way around that.
     */
    allowed(principal: string, certScopes: readonly string[]): string[] {
        const narrowed = this.state.devices[principal.toLowerCase()]?.narrowed;
        return narrowed ? certScopes.filter((s) => narrowed.includes(s)) : [...certScopes];
    }

    /**
     * NARROW a device to `scopes`, and only narrow: widening is not this runtime's to do. A delegate may issue only
     * scopes it holds and a runtime holds none, so the wider certificate a device would need can come from the root
     * alone. Refusing here is the honest answer; the alternative is a setting that appears to work and changes
     * nothing a publisher verifying the certificate would see.
     *
     * Immediate, like revocation and for the same reason: waiting for the device to come and ask would leave it
     * holding the wider set for as long as it stayed away.
     *
     * Returns what it may do now, or null when the device is not held. Throws when asked to widen, naming what it
     * would have to carry. The caller rotates when `view` was among what went.
     */
    async narrow(principal: string, scopes: readonly string[]): Promise<string[] | null> {
        const p = principal.toLowerCase();
        const d = this.state.devices[p];
        if (!d || this.isRevoked(p)) return null;
        const now = this.allowed(p, d.scopes);
        const extra = scopes.filter((s) => !now.includes(s));
        if (extra.length) {
            throw new Error(`this runtime cannot grant ${extra.join(", ")}: it holds no scopes of its own, so a wider certificate comes from the root device. Pair it again with what it should have.`);
        }
        d.narrowed = [...new Set(scopes)];
        await this.persist();
        return this.allowed(p, d.scopes);
    }

    /**
     * Revoke a device entirely, by principal: from this moment it is neither answered nor granted, and neither is
     * anything whose chain passes through it. Returns false when it was revoked already. The caller signs and
     * publishes a new list, and rotates.
     */
    async revoke(principal: string): Promise<boolean> {
        const p = principal.toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(p)) throw new Error("a principal is 64 hex characters");
        if (this.state.revoked.principals.includes(p)) return false;
        this.state.revoked.principals.push(p);
        // Its admitted marks are KEPT until their own forget time (two clock windows at most): a seal it sent before the
        // revoke stays refused at admit, silently, whatever happens to the device after (a fresh certificate for the same
        // key is the same principal). Dropping them would reopen the replay for as long as the old seal is in its window.
        await this.persist();
        return true;
    }

    /** Revoke one certificate (not the device): a fresh certificate for the same device is untouched. */
    async revokeCertificate(cert: Certificate): Promise<void> {
        const h = hex(await certificateHash(cert));
        if (!this.state.revoked.certificates.includes(h)) this.state.revoked.certificates.push(h);
        await this.persist();
    }

    /** Is a list due: never signed, or last signed more than `RESIGN_EVERY_MS` ago? */
    due(nowMs: number): boolean {
        return !this.state.signedAtMs || nowMs - this.state.signedAtMs >= RESIGN_EVERY_MS;
    }

    /**
     * Sign the whole current list as `signer`, at a version later than any before it. Published whenever it changes,
     * whenever this runtime reconnects, and at least daily, so a publisher's freshness floor never bites while this
     * runtime is up.
     */
    async sign(signer: Identity, chain: Certificate[], accountRoot: Bytes, nowMs: number) {
        const version = Math.max(nowMs, this.state.version + 1);
        const list = await signRevocations(signer, chain, accountRoot, version, this.state.revoked.principals.map(unhex), this.state.revoked.certificates.map(unhex));
        this.state.version = version;
        this.state.signedAtMs = nowMs;
        await this.persist();
        return list;
    }
}
