// same-node.mjs — comparing page elements in a test without writing the page out when the comparison fails.
//
// Node builds the message of a failing `assert.equal(a, b)` by writing out both values. An element with a property that
// leads to the window writes out the window too: over a gigabyte, for one failing line. These compare the same way and
// say each side in one short line. `scripts/check-node-compare.mjs` refuses the plain form.
//
// Two forms, because the two assert modules differ: `sameNode` is `assert.equal` of "node:assert/strict" (and
// `assert.strictEqual` of either), `sameNodeLoose` is `assert.equal` of plain "node:assert", where `undefined` equals `null`.
import { AssertionError } from "node:assert";

/**
 * One short line for a value: an element as `<tag#id.first-class>`, anything else by its kind. It never writes out
 * what an object holds.
 * @param {unknown} v the value
 * @returns {string}
 */
export function nodeLine(v) {
    if (typeof v === "string") return JSON.stringify(v.length > 80 ? `${v.slice(0, 80)}…` : v);
    if (typeof v === "function") return "a function";
    if (v === null || typeof v !== "object") return String(v);
    if (Array.isArray(v)) return `an array of ${v.length}`;
    if (v.nodeType === 1) {
        const id = v.getAttribute("id"), cls = (v.getAttribute("class") ?? "").trim().split(/\s+/)[0];
        return `<${v.localName}${id ? `#${id}` : ""}${cls ? `.${cls}` : ""}>`.slice(0, 120);
    }
    return typeof v.nodeType === "number" ? String(v.nodeName) : "an object";
}

const strict = (a, b) => Object.is(a, b);
const loose = (a, b) => a == b || (a !== a && b !== b);

/** Fails with the two short lines alone: the error holds neither value, so no reporter can write one out. */
function fail(a, b, message, operator, from) {
    if (message instanceof Error) throw message;
    const actual = nodeLine(a), expected = nodeLine(b);
    const said = `${actual} ${operator === "sameNode" ? "is not" : "is"} ${expected}`;
    throw new AssertionError({ message: message === undefined ? said : `${message}\n${said}`, actual, expected, operator, stackStartFn: from });
}

/** Passes when both sides are the same element (or both the same `null`), as strict `assert.equal` does. */
export function sameNode(actual, expected, message) {
    if (!strict(actual, expected)) fail(actual, expected, message, "sameNode", sameNode);
}

/** Passes when the two sides are not the same element, as strict `assert.notEqual` does. */
export function notSameNode(actual, expected, message) {
    if (strict(actual, expected)) fail(actual, expected, message, "notSameNode", notSameNode);
}

/** Passes when both sides are the same element, or each is `null` or `undefined`, as plain `assert.equal` does. */
export function sameNodeLoose(actual, expected, message) {
    if (!loose(actual, expected)) fail(actual, expected, message, "sameNode", sameNodeLoose);
}

/** Passes when the two sides differ by the rule of `sameNodeLoose`, as plain `assert.notEqual` does. */
export function notSameNodeLoose(actual, expected, message) {
    if (loose(actual, expected)) fail(actual, expected, message, "notSameNode", notSameNodeLoose);
}

/** Passes when both are lists of the same elements in the same order. `assert.deepEqual` compares two different
 *  elements by what they hold, and writes them out when it fails. */
export function sameNodes(actual, expected, message) {
    const a = [...actual], b = [...expected], at = a.findIndex((x, i) => !strict(x, b[i]));
    if (a.length === b.length && at < 0) return;
    if (message instanceof Error) throw message;
    const said = a.length !== b.length ? `${a.length} in the list, not ${b.length}` : `entry ${at}: ${nodeLine(a[at])} is not ${nodeLine(b[at])}`;
    throw new AssertionError({ message: message === undefined ? said : `${message}\n${said}`, actual: a.map(nodeLine), expected: b.map(nodeLine), operator: "sameNodes", stackStartFn: sameNodes });
}
