// local-address-py.test.mjs — the address classifier checked against a second, independent reading of the same IANA
// registries: CPython's `ipaddress` (`is_global`), on both sides of every block edge. Where the two disagree, the
// difference is listed below with its reason, so a change on either side shows up as a new or a stale entry.
//
// Real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it).
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { isBlockedFetchTarget } from "../src/local-address.ts";
import { boundaryPoints, urlOf, value } from "./fixtures/iana-blocks.mjs";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

/**
 * Where the classifier and `ipaddress` part, by block: `[cidr, classifier says local, reason]`. Every disagreeing
 * point must fall in one of these (the longest that holds it), and each must still hold a disagreeing point.
 */
const KNOWN = [
    ["192.88.99.2/32", true, "IANA marks the 6a44 relay anycast address not globally reachable; ipaddress does not list it"],
    ["224.0.0.0/4", true, "multicast: ipaddress calls it global; the classifier adds it as local (no registry lists it)"],
    ["::/96", true, "IPv4-compatible: the classifier reads the IPv4 address in the low 32 bits; ipaddress does not"],
    ["64:ff9b::/96", true, "NAT64: the classifier reads the IPv4 address its traffic goes to; ipaddress does not"],
    ["100:0:0:1::/64", true, "IANA's dummy IPv6 prefix, not globally reachable; ipaddress does not list it"],
    ["2001:1::3/128", false, "IANA marks the DNS-SD SRP anycast address globally reachable; ipaddress keeps 2001::/23's answer"],
    ["2002::/16", false, "6to4 is N/A in the registry, so it takes the answer around it (public); ipaddress calls it private"],
    ["5f00::/16", true, "IANA's segment-routing SIDs, not globally reachable; ipaddress does not list them"],
    ["fec0::/10", true, "deprecated site-local: the classifier adds it as local; ipaddress calls it global"],
    ["ff00::/8", true, "multicast: ipaddress calls it global; the classifier adds it as local (no registry lists it)"],
];

let py = null;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
}, { timeout: 180000 });

/**
 * Does a CIDR block hold a point?
 * @param cidr the block
 * @param p the point
 * @returns whether it does
 */
function within(cidr, p) {
    const [a, n] = cidr.split("/");
    const b = value(a);
    const shift = BigInt(b.bits - Number(n));
    return b.bits === p.bits && (p.v >> shift) === (b.v >> shift);
}

/** Every boundary point where the two disagree: `{ address, local }`, `local` the classifier's answer. */
function disagreements() {
    const points = boundaryPoints();
    const global = JSON.parse(py.runPython(`import ipaddress, json
json.dumps([ipaddress.ip_address(a).is_global for a in ${JSON.stringify(points.map((p) => p.address))}])`));
    return points.flatMap((p, i) => {
        const local = isBlockedFetchTarget(urlOf(p));
        return local === !global[i] ? [] : [{ ...p, local }];
    });
}

// --- the classifier against CPython's ipaddress -----------------------------------------------------------------------

test("every boundary point where the classifier and ipaddress.is_global disagree lies in a listed block, the listed way", { skip }, () => {
    const unexplained = [];
    for (const d of disagreements()) {
        const k = KNOWN.filter(([c]) => within(c, d)).sort((x, y) => Number(y[0].split("/")[1]) - Number(x[0].split("/")[1]))[0];
        if (!k || k[1] !== d.local) unexplained.push(`${d.address} classifier ${d.local ? "local" : "public"}`);
    }
    assert.deepEqual(unexplained, []);
});

test("each listed block still holds a disagreement: an entry the two sides have since agreed on is removed", { skip }, () => {
    const found = disagreements();
    assert.deepEqual(KNOWN.filter(([c]) => !found.some((d) => within(c, d))).map(([c]) => c), []);
});
