// iana-blocks.mjs — the reference the address classifier is checked against, read from the committed copies of IANA's
// registries in tests/fixtures/iana/ (fetched 2026-12-05; no network in a test), and the boundary points to check it on.
//
// The reference: a block whose "Globally Reachable" is False is local, True is public, and N/A or blank takes the answer
// of the block around it (none: public). Multicast (224.0.0.0/4, ff00::/8) and fec0::/10 are added because the
// registries do not list them; 6to4 (2002::/16, N/A there) is added as local. The longest block holding an address
// decides. IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96) and NAT64 (64:ff9b::/96) answer for the IPv4 address
// in their low 32 bits.
import fs from "node:fs";
import path from "node:path";

const DIR = path.join(import.meta.dirname, "iana");

/** The extra blocks, each with why it is here. */
export const EXTRA_BLOCKS = [
    ["224.0.0.0/4", true, "multicast: not in the IPv4 special-purpose registry (it has its own)"],
    ["ff00::/8", true, "multicast: not in the IPv6 special-purpose registry"],
    ["fec0::/10", true, "deprecated site-local (RFC 3879): in no registry"],
    ["2002::/16", true, "6to4, deprecated (RFC 7526): N/A in the registry, and it can wrap a private IPv4 address"],
];

/** The blocks that answer for the IPv4 address inside them. */
export const EMBEDDING = ["::ffff:0:0/96", "::/96", "64:ff9b::/96"];

/**
 * Parse an RFC 4180 CSV (quoted fields may hold commas, quotes and newlines).
 * @param text the file
 * @returns rows of fields
 */
function parseCsv(text) {
    const rows = [];
    let row = [], f = "", q = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (q) {
            if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c;
        } else if (c === '"') q = true;
        else if (c === ",") { row.push(f); f = ""; } else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; } else if (c !== "\r") f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows;
}

/**
 * An address as a BigInt: an IPv4 dotted quad, or IPv6 in any `::` form.
 * @param a the address
 * @returns its value and width
 */
export function value(a) {
    if (a.includes(".")) return { v: BigInt(a.split(".").reduce((n, p) => n * 256 + Number(p), 0)), bits: 32 };
    const [hi, lo] = a.includes("::") ? a.split("::") : [a, null];
    const head = hi ? hi.split(":") : [], tail = lo ? lo.split(":") : [];
    const g = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
    return { v: g.reduce((n, x) => (n << 16n) | BigInt(parseInt(x || "0", 16)), 0n), bits: 128 };
}

/**
 * An address value back to text: dotted quad, or eight full hex groups.
 * @param v the value
 * @param bits 32 or 128
 * @returns the text
 */
export function text(v, bits) {
    if (bits === 32) return [24n, 16n, 8n, 0n].map((s) => String((v >> s) & 255n)).join(".");
    return Array.from({ length: 8 }, (_, i) => ((v >> BigInt(112 - 16 * i)) & 0xffffn).toString(16)).join(":");
}

/** A CIDR block as `{ cidr, base, len, bits }`. */
const block = (cidr) => { const [a, n] = cidr.split("/"); const { v, bits } = value(a); return { cidr, base: v, bits, len: Number(n) }; };

/** Every registry row: `{ cidr, reachable: "True" | "False" | "N/A" | "", name }`, one per block it lists. */
export function registryRows() {
    const out = [];
    for (const f of ["iana-ipv4-special-registry-1.csv", "iana-ipv6-special-registry-1.csv"]) {
        const [head, ...rows] = parseCsv(fs.readFileSync(path.join(DIR, f), "utf8"));
        const at = (k) => head.indexOf(k);
        for (const r of rows) {
            if (r.length < head.length) continue;
            const reachable = r[at("Globally Reachable")].replace(/\s*\[\d+\]/g, "").trim();
            for (const c of r[at("Address Block")].replace(/\s*\[\d+\]/g, "").split(",")) out.push({ cidr: c.trim(), reachable, name: r[at("Name")].trim() });
        }
    }
    return out;
}

/** The reference's decided blocks: `{ cidr, base, len, bits, local }`, registry then extras. N/A and blank are left out. */
export function referenceBlocks() {
    const decided = registryRows().filter((r) => r.reachable === "True" || r.reachable === "False").map((r) => ({ ...block(r.cidr), local: r.reachable === "False" }));
    return [...decided, ...EXTRA_BLOCKS.map(([c, local]) => ({ ...block(c), local }))];
}

const holds = (b, v, bits) => b.bits === bits && (v >> BigInt(bits - b.len)) === (b.base >> BigInt(bits - b.len));

/**
 * The reference's answer for an address.
 * @param v the value
 * @param bits 32 or 128
 * @returns true for local
 */
export function referenceLocal(v, bits) {
    const blocks = referenceBlocks().filter((b) => !EMBEDDING.includes(b.cidr));
    let best = null;
    for (const b of blocks) if (holds(b, v, bits) && (!best || b.len > best.len)) best = b;
    if (bits === 128 && !(best && best.len === 128)) for (const e of EMBEDDING.map(block)) if (holds(e, v, 128)) return referenceLocal(v & 0xffffffffn, 32);
    return best?.local ?? false;
}

/**
 * Both sides of every boundary: each block's first and last address and the addresses just outside them, for every
 * registry row (N/A and blank included), every extra and every embedding block. Sorted, without repeats.
 * @returns `{ v, bits, address }`
 */
export function boundaryPoints() {
    const seen = new Map();
    const cidrs = [...registryRows().map((r) => r.cidr), ...EXTRA_BLOCKS.map(([c]) => c), ...EMBEDDING];
    for (const c of cidrs) {
        const b = block(c);
        const size = 1n << BigInt(b.bits - b.len);
        const first = (b.base >> BigInt(b.bits - b.len)) << BigInt(b.bits - b.len);
        const max = (1n << BigInt(b.bits)) - 1n;
        for (const v of [first - 1n, first, first + size - 1n, first + size]) if (v >= 0n && v <= max) seen.set(`${b.bits}:${v}`, { v, bits: b.bits, address: text(v, b.bits) });
    }
    return [...seen.values()].sort((a, b) => a.bits - b.bits || (a.v < b.v ? -1 : a.v > b.v ? 1 : 0));
}

/** The URL of an address, as a fetch would name it. */
export const urlOf = (p) => (p.bits === 32 ? `http://${p.address}/` : `http://[${p.address}]/`);

/** IANA's delegated top-level domains, lower case. */
export const tlds = () => fs.readFileSync(path.join(DIR, "tlds-alpha-by-domain.txt"), "utf8").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.trim().toLowerCase());

/** IANA's special-use domain names, lower case, without the trailing dot. */
export const specialUseNames = () => parseCsv(fs.readFileSync(path.join(DIR, "special-use-domain.csv"), "utf8")).slice(1).filter((r) => r[0]).map((r) => r[0].replace(/\s*\(.*\)\s*$/, "").trim().replace(/\.$/, "").toLowerCase());
