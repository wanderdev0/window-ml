// local-address.ts — whether a URL names this machine or a local network rather than a public address: the image
// read's refusal (sw-image-fetch.ts) and the approval card's line for a fetch of such a URL (summaries.tsx).

// Name suffixes that only ever resolve on a local network: mDNS, the reserved home and internal zones, and loopback.
const LOCAL_SUFFIXES = ["localhost", "local", "internal", "lan", "home.arpa"];

/**
 * The special-purpose address blocks and what each answers, from IANA's IPv4 and IPv6 Special-Purpose Address Registries
 * (the "Globally Reachable" column, read 2026-12-05; tests/fixtures/iana/ holds the copy the test checks this against),
 * plus multicast (224.0.0.0/4, ff00::/8) and the deprecated site-local fec0::/10, which the registries do not list,
 * and the deprecated 6to4 (2002::/16), which they mark N/A: it can wrap a private IPv4 address, so it is local. `true`
 * is local, `false` public; any other block the registry marks N/A or leaves blank is not listed, so it takes the
 * answer of the block around it. The longest prefix that holds an address decides; an address in none is public.
 * Three blocks answer for the IPv4 address inside them instead (`EMBEDS_V4`).
 */
export const SPECIAL_BLOCKS: readonly (readonly [string, boolean])[] = [
    ["0.0.0.0/8", true], ["0.0.0.0/32", true], ["10.0.0.0/8", true], ["100.64.0.0/10", true], ["127.0.0.0/8", true],
    ["169.254.0.0/16", true], ["172.16.0.0/12", true], ["192.0.0.0/24", true], ["192.0.0.0/29", true],
    ["192.0.0.8/32", true], ["192.0.0.9/32", false], ["192.0.0.10/32", false], ["192.0.0.170/32", true],
    ["192.0.0.171/32", true], ["192.0.2.0/24", true], ["192.31.196.0/24", false], ["192.52.193.0/24", false],
    ["192.88.99.2/32", true], ["192.168.0.0/16", true], ["192.175.48.0/24", false], ["198.18.0.0/15", true],
    ["198.51.100.0/24", true], ["203.0.113.0/24", true], ["224.0.0.0/4", true], ["240.0.0.0/4", true],
    ["255.255.255.255/32", true], ["::/128", true], ["::1/128", true], ["64:ff9b:1::/48", true], ["100::/64", true],
    ["100:0:0:1::/64", true], ["2001::/23", true], ["2001:1::1/128", false], ["2001:1::2/128", false],
    ["2001:1::3/128", false], ["2001:2::/48", true], ["2001:3::/32", false], ["2001:4:112::/48", false],
    ["2001:20::/28", false], ["2001:30::/28", false], ["2001:db8::/32", true], ["2002::/16", true],
    ["2620:4f:8000::/48", false], ["3fff::/20", true], ["5f00::/16", true], ["fc00::/7", true], ["fe80::/10", true],
    ["fec0::/10", true], ["ff00::/8", true],
];

/** The IPv6 blocks whose low 32 bits are an IPv4 address that decides: IPv4-mapped, IPv4-compatible (`::` and `::1`
 *  excepted, as listed above) and the NAT64 well-known prefix, whose traffic goes to that IPv4 address. */
export const EMBEDS_V4: readonly string[] = ["::ffff:0:0/96", "::/96", "64:ff9b::/96"];

/** A block as a number, its prefix length and its width (32 or 128). */
type Block = { base: bigint; len: number; bits: 32 | 128 };

/**
 * An IPv4 dotted quad or an IPv6 address as the URL parser writes it (lower case, `::` compressed, no dotted tail), as a
 * number; null for anything else.
 * @param a the address
 * @returns the number and its width
 */
export function addressValue(a: string): { v: bigint; bits: 32 | 128 } | null {
    const q = a.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (q) {
        const p = q.slice(1).map(Number);
        return p.every((n) => n <= 255) ? { v: BigInt(((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]), bits: 32 } : null;
    }
    if (!/^[0-9a-f:]+$/.test(a) || a.split("::").length > 2) return null;
    const [hi, lo] = a.includes("::") ? a.split("::") : [a, null];
    const head = hi ? hi.split(":") : [], tail = lo ? lo.split(":") : [];
    const fill = lo === null ? 0 : 8 - head.length - tail.length;
    if (fill < 0 || (lo === null && head.length !== 8)) return null;
    const groups = [...head, ...Array(fill).fill("0"), ...tail];
    if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
    return { v: groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n), bits: 128 };
}

/**
 * A block in CIDR form as a number and its prefix length.
 * @param cidr e.g. `10.0.0.0/8` or `fc00::/7`
 * @returns the block
 */
function blockOf(cidr: string): Block {
    const [a, n] = cidr.split("/");
    const { v, bits } = addressValue(a)!;
    return { base: v, len: Number(n), bits };
}

const blocks = SPECIAL_BLOCKS.map(([c, local]) => ({ ...blockOf(c), local }));   // state: fixed
const embeds = EMBEDS_V4.map(blockOf);   // state: fixed

/**
 * Does a block hold an address?
 * @param b the block
 * @param v the address
 * @param bits its width
 * @returns whether its top `b.len` bits are the block's
 */
const holds = (b: Block, v: bigint, bits: number): boolean => b.bits === bits && (v >> BigInt(bits - b.len)) === (b.base >> BigInt(bits - b.len));

/**
 * Is this address local by the table: the longest block that holds it decides, and an IPv6 address in an `EMBEDS_V4`
 * block answers for the IPv4 address in its low 32 bits.
 * @param v the address
 * @param bits 32 or 128
 * @returns true for local, false for public
 */
export function isLocalAddress(v: bigint, bits: 32 | 128): boolean {
    let best: { len: number; local: boolean } | null = null;
    for (const b of blocks) if (holds(b, v, bits) && (!best || b.len > best.len)) best = b;
    if (bits === 128 && !(best && best.len === 128)) {
        for (const e of embeds) if (holds(e, v, 128)) return isLocalAddress(v & 0xffffffffn, 32);
    }
    return best?.local ?? false;
}

/** Does this URL name a host an image read must never contact: a non-http(s) scheme, an unparseable URL, a loopback,
 *  private, link-local, CGNAT or multicast address, or a name that resolves only locally (single-label, `.local`,
 *  `.internal`, `.lan`, `.home.arpa`, `localhost`)? Judged on the NAME: a public name that resolves to a private address
 *  is not caught, since a worker cannot resolve DNS. */
export function isBlockedFetchTarget(rawUrl: string): boolean {
    let u: URL;
    try { u = new URL(rawUrl); } catch { return true; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return true;
    const h = u.hostname.toLowerCase();
    const addr = addressValue(h.startsWith("[") ? h.slice(1, -1) : h);
    if (addr) return isLocalAddress(addr.v, addr.bits);
    const name = h.replace(/\.$/, "");
    if (!name.includes(".")) return true;   // a single label: a LAN, docker or tailnet (MagicDNS) name
    return LOCAL_SUFFIXES.some((s) => name === s || name.endsWith("." + s));
}

/**
 * The host to name on the approval card when a fetch's URL is an http(s) URL whose host is not a public address
 * ({@link isBlockedFetchTarget}): loopback, private, link-local, CGNAT, multicast or reserved, or a name that resolves
 * only locally. Judged on the URL alone, as the URL parser reads it, so `http://example.com@127.0.0.1/` names
 * `127.0.0.1` and `http://2130706433/` names `127.0.0.1`.
 * @param rawUrl the URL the call fetches
 * @returns the host with its port as the URL parser writes it, or null for a public host or a URL that is not http(s)
 */
export function localHostOf(rawUrl: string): string | null {
    let u: URL;
    try { u = new URL(rawUrl); } catch { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return isBlockedFetchTarget(u.href) ? u.host : null;
}
