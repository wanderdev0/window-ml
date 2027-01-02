// policy.ts — what a read-only survey may read, call, build and write: the denied properties, the per-kind method
// allowlist, the callable roots and safe constructors, and the `ml` facade the dialect sees.

import { isTable } from "../table/table-brand";   // a table facade is recognised by BRAND, and the brand module is itself dependency-free
import { isEmbedding } from "../ml/embedding";   // an embedding is recognised by BRAND too; embedding.ts imports nothing
import { VARS_CALLS, varToWire, type VarsCallName } from "../ml/ml-vars";
import { ML_FS_ROOTS, resolveFsPath } from "../ml/ml-fs";
import { encodingOf } from "../ml/ml-fs-node";
import type { PipeLimits } from "../pointers/text-pipe";
import { Denied, ResourceStop, riskyRegex, PIPE_CHARS_PER_STEP, MAX_STRING, NotInDialect, NeedsPage, EMBED_SURVEY_CHARS, EMBED_SURVEY_CALLS, EMBED_CALL_INPUTS, HOST_SCAN_CHARS_PER_STEP, TASK_TAIL_STEPS, HOST_CHARS_PER_STEP, VIEW_STEPS_PER_TEMPLATE_CHAR, VIEW_COMPILE_STEPS, VIEW_SURVEY_CALLS, VARS_CALL_STEPS } from "./limits";
import { viewCallArgs, type ViewCall } from "../view/view-call";
import { VIEW_MAX_CHARS } from "../view/view-node";
import { asPerson } from "../fetch-credentials";

// Property names that can walk back to the realm (window/Function/…). Denied on
// every read, static or computed. `constructor`/`__proto__` kill the
// `.constructor.constructor` → Function escape; the DOM/window names kill node →
// window.
export const DENIED_PROPS = new Set([
    "constructor", "__proto__", "prototype", "__defineGetter__", "__defineSetter__",
    "__lookupGetter__", "__lookupSetter__", "ownerDocument", "defaultView",
    "contentWindow", "contentDocument", "frameElement", "location", "cookie",
    "parent", "top", "opener", "self", "window", "globalThis", "eval", "Function",
    // Defense-in-depth for getComputedStyle's CSSStyleDeclaration: the ONLY walk-back to window is
    // parentRule → parentStyleSheet → ownerNode → ownerDocument → defaultView, and ownerDocument/
    // defaultView above already cut it — but deny the CSS-object hops too so it's cut at the source.
    "parentRule", "parentStyleSheet", "ownerNode", "sheet",
]);

// The ONLY methods a call may invoke — read/query/pure. No effectful method
// (click/submit/setAttribute/appendChild/remove/fetch/open/…) appears, so even a
// leaked `window` can't do anything: `window.fetch(…)` → method not allowlisted.
// A live DOM collection (NodeList/HTMLCollection) — array-like with a numeric length + an `item()`
// method, but NOT an Array. Detected structurally (no cross-realm/global dependency; works in jsdom).
// A table facade is ruled out FIRST: it throws on a key it does not answer to (that is its job), and `length`
// is one, so probing its shape would trip the guard meant for a model's pandas reach.
// A DOMTokenList (`classList`, `relList`, `sandbox`, …) has the same shape and is ruled out by its BRAND, so it keeps the
// `tokenlist` kind (and `contains`) instead of being copied into an Array of strings: pass the evaluation's brand.
export const isDomCollection = (x: any, isTokenList: (o: unknown) => boolean = isTokenListHere): boolean =>
    x != null && typeof x === "object" && !Array.isArray(x) && !isTable(x) && !isTokenList(x) && typeof x.length === "number" && typeof x.item === "function";

/** The `length` getter of a realm's `DOMTokenList.prototype`, or undefined where there is none (the worker). */
function tokenListLength(ctor: unknown): ((this: unknown) => unknown) | undefined {
    const proto = typeof ctor === "function" ? (ctor as { prototype?: unknown }).prototype : undefined;
    return proto !== null && typeof proto === "object" ? Object.getOwnPropertyDescriptor(proto, "length")?.get : undefined;
}

// Captured when this module loads. Through the registered MAIN-world script (`document_start`, an approved origin) that is
// before the page's own scripts. But the worker also injects the page scripts into a page that has ALREADY run
// (`injectPageScripts`, sw-presence.ts: a page restored after a reload, a site approved while open, a run started on
// one), and then this is whatever `DOMTokenList` the page left: no pristine intrinsic survives a page that already ran.
// A page that replaced it can make its own objects read as token lists, so their `contains`/`item` run with converted
// string arguments, and can break the survey (every object a `tokenlist`, `document` included). That is accepted, not
// defended (docs/dev/readonly-exec.md, "A token list keeps its kind"). The worker has none, and has no DOM to hold one.
const TOKEN_LIST_LENGTH = tokenListLength((globalThis as { DOMTokenList?: unknown }).DOMTokenList);

/** The brand test for a real DOMTokenList, of any realm: BORROWS the interface's own `length` getter, whose receiver check
 *  throws on anything without the platform object's internals (a look-alike, an object whose prototype was set to
 *  `DOMTokenList.prototype`, a `Symbol.toStringTag` claim) and never runs the object's own members. The getter is this
 *  module's realm's; only a realm with NO `DOMTokenList` of its own (a test under Node, holding a jsdom document) takes
 *  it from `view`, the document's window, read before the survey starts. A browser realm with a document always has its
 *  own, so the getter is never re-read from the page's `window` during a survey. All of this holds for the getter
 *  captured at `document_start`; on a late injection the captured one may be the page's (`TOKEN_LIST_LENGTH`). */
export function tokenListBrand(view?: unknown): (o: unknown) => boolean {
    const get = TOKEN_LIST_LENGTH ?? (view !== null && typeof view === "object" ? tokenListLength((view as { DOMTokenList?: unknown }).DOMTokenList) : undefined);
    if (!get) return () => false;
    return (o) => {
        if (o === null || typeof o !== "object") return false;
        try { return typeof get.call(o) === "number"; } catch { return false; }
    };
}

/** {@link tokenListBrand} for this module's own realm: the default where no evaluation supplies one. */
const isTokenListHere = tokenListBrand();

// WHAT MAY BE CALLED, SCOPED TO WHAT IT IS CALLED ON.
//
// This was one flat set of NAMES, allowed on every receiver the dialect could reach — and the flat version
// was never what anyone meant. `querySelector` on a string and `map` on an element are already nonsense; they
// were simply nonsense that was permitted. The cost of that is not tidiness: a name harmless on one kind can
// be EFFECTFUL on another, and the allowlist could not tell them apart. `select` is the case that forced this
// — on a table it picks columns, on an `<input>` it changes the page's text selection.
//
// The codebase had already invented the fix twice, ad hoc: `ANSWER_METHODS` and `ML_READONLY_METHODS` sit
// outside the flat set precisely so `x.remove()` and `x.schema()` on a page object stay out of dialect. This
// generalises that, and those two become ordinary entries.
//
// Rules that make it a security mechanism rather than a lookup table:
//   · `kindOf` DEFAULTS TO DENY. An unrecognised receiver gets no methods at all and never falls back to "*".
//   · "*" is for names that must be harmless on EVERY receiver — which is exactly the property that failed
//     for `select`, so it stays as close to empty as the language allows.
//   · Kinds are decided STRUCTURALLY, not by `instanceof` or a constructor name: the dialect can reach an
//     iframe's document (`queryAll` pierces them), so a cross-realm Array is still an Array, and a page could
//     name a class anything it likes.
//
// Ownership stays a SEPARATE, orthogonal gate (MUTATING_METHODS + `owned`): the kind answers "is this name
// meaningful here", ownership answers "may I mutate THIS object". A Set reached off a page object is still a
// Set, and must not be mutable.
type MethodKind =
    | "array" | "string" | "number" | "date" | "regexp" | "set" | "map" | "promise"
    | "element" | "document" | "collection" | "tokenlist" | "style" | "console" | "table" | "embedding" | "fsnode"
    | "Math" | "JSON" | "ObjectCtor" | "ArrayCtor" | "PromiseCtor" | "DateCtor" | "NumberCtor";

/** What Node's `Stats` and `Dirent` can be asked, each a yes or no. */
const FS_NODE_METHODS = ["isFile", "isDirectory", "isSymbolicLink", "isBlockDevice", "isCharacterDevice", "isFIFO", "isSocket"] as const;
/** The `Stats` and `Dirent` objects `fsNode` made, each with whether it is a folder. */
const FS_NODES = new WeakMap<object, boolean>();   // state: plumbing — gone with the objects
const FS_NODE_ANSWERS = Object.fromEntries(FS_NODE_METHODS.map((name) => [name, {
    value: function (this: object): boolean { const dir = FS_NODES.get(this); return name === "isDirectory" ? dir === true : name === "isFile" && dir === false; },
}]));

/**
 * What a survey holds of a `Stats` or a `Dirent`: its plain fields and its questions, frozen, with nothing of the host's object. The
 * questions are not listed (`Object.keys`, JSON), as Node's are not.
 * @param n the host's object
 */
function fsNode(n: unknown): object {
    const out = Object.defineProperties({ ...(n as object) }, FS_NODE_ANSWERS);
    FS_NODES.set(out, (n as { isDirectory(): boolean }).isDirectory());
    return Object.freeze(out);
}

const BY_KIND: Record<MethodKind | "*", readonly string[]> = {
    // Harmless on anything. `then` is here because the dialect APPLIES a callback to a non-thenable (the shape
    // models write over auto-awaited ml reads), so its receiver can be any value; `toString` reads nothing.
    "*": ["then", "toString"],
    // Array — readers/pure PLUS the in-place builders (push/pop/…): array mutation is already tolerated
    // (sort/reverse/fill mutate in place), and these operate on a SCRIPT-LOCAL computation array (models write
    // `(o[k] = o[k] || []).push(x)` to build accumulators). Their returns are a length/element/removed-array —
    // plain data, never the realm. The `owned` gate below is what keeps them off the page's arrays.
    array: ["map", "filter", "forEach", "reduce", "reduceRight", "find", "findIndex", "findLast", "findLastIndex",
        "some", "every", "includes", "indexOf", "lastIndexOf", "slice", "concat", "join",
        "flat", "flatMap", "sort", "toSorted", "reverse", "at", "fill", "push", "pop", "shift", "unshift", "splice",
        "keys", "values", "entries"],
    // String, plus the string side of RegExp matching. All side-effect-free; `match`/`matchAll` return match
    // arrays, not the realm.
    string: ["substring", "substr", "toLowerCase", "toUpperCase", "trim", "trimStart", "trimEnd",
        "split", "startsWith", "endsWith", "replace", "replaceAll", "padStart", "padEnd",
        "repeat", "charAt", "charCodeAt", "codePointAt", "normalize", "localeCompare",
        "match", "matchAll", "search", "includes", "indexOf", "lastIndexOf", "slice", "concat", "at"],
    number: ["toFixed", "toPrecision", "toLocaleString"],
    // A Date's READS and FORMATTING (what models write: `new Date(ts).toISOString()`, `.getTime()`), never a `set*`,
    // which changes the Date in place. Each is O(1) and returns a number or a string.
    date: ["getTime", "valueOf", "getTimezoneOffset", "toISOString", "toJSON", "toString", "toDateString", "toTimeString",
        "toUTCString", "toLocaleString", "toLocaleDateString", "toLocaleTimeString",
        "getFullYear", "getMonth", "getDate", "getDay", "getHours", "getMinutes", "getSeconds", "getMilliseconds",
        "getUTCFullYear", "getUTCMonth", "getUTCDate", "getUTCDay", "getUTCHours", "getUTCMinutes", "getUTCSeconds",
        "getUTCMilliseconds"],
    regexp: ["test", "exec"],
    // Set / Map — reads (has/get; size is a property, read via readMember) PLUS the mutators, which the
    // `owned` gate confines to containers the script created. Scoping them here is what stops the same names
    // reaching a DOMTokenList or any other page object that happens to spell a method `add`.
    set: ["has", "add", "delete", "clear", "forEach", "keys", "values", "entries"],
    map: ["has", "get", "set", "delete", "clear", "forEach", "keys", "values", "entries"],
    promise: [],                    // `then` is in "*"; `catch`/`finally` are not in the dialect
    // DOM read / query. Nothing here mutates, and nothing returns the realm — the walk back to `window` is
    // cut by DENIED_PROPS.
    element: ["querySelector", "querySelectorAll", "getElementsByClassName", "getElementsByTagName",
        "getElementsByName", "closest", "matches", "getAttribute", "getAttributeNames", "hasAttribute",
        "contains", "getBoundingClientRect", "getRootNode"],
    document: ["querySelector", "querySelectorAll", "getElementById", "getElementsByClassName",
        "getElementsByTagName", "getElementsByName", "contains", "getRootNode"],
    collection: ["item", "forEach", "keys", "values", "entries", "at"],
    // A DOMTokenList (`classList`, `relList`, `sandbox`, `part`): its READ half. `add`/`remove`/`toggle`/`replace` change
    // the element's attribute and stay out, so on a token list they are refused as withheld, not missing (so is `supports`,
    // a pure read no survey has asked for, and which throws on every list but `rel`'s); `value` is a
    // property (a write to it is refused as any write to a page object is). `keys`/`values`/`entries`/`forEach` are
    // Array.prototype's own on this interface, and an iterator they return is the script's (`iteratorPlace`).
    tokenlist: ["contains", "item", "forEach", "keys", "values", "entries"],
    // CSSStyleDeclaration (getComputedStyle) — pure readers. Named property reads (`.color`) go through
    // readMember. No setProperty/removeProperty: mutation, and they throw on a computed style anyway.
    style: ["getPropertyValue", "getPropertyPriority", "item"],
    console: ["log", "info", "warn", "error", "debug"],
    // A fetched or dereferenced TABLE (table-data.ts's facade). These four names are the reason the gate is
    // scoped at all: `select` picks columns here and CHANGES THE PAGE'S TEXT SELECTION on an `<input>`, so it
    // could never have joined a flat list. Each returns plain data or another facade, reads nothing outside
    // the table, and mutates nothing — the facade itself refuses writes.
    table: ["col", "select", "records", "head", "copy"],
    // An `ml.embed` result (embedding.ts): a unit vector and the two comparisons on it. Each is O(dimensions x
    // candidates), charged before it runs (evaluator.ts `preflight`), and neither reads anything but other embeddings.
    embedding: ["dot", "rank"],
    // What `ml.fs` says a path is (`fsNode`): membership by identity, as a table's.
    fsnode: [...FS_NODE_METHODS],
    Math: ["max", "min", "floor", "ceil", "round", "abs", "pow", "sqrt", "sign", "trunc"],
    JSON: ["stringify", "parse"],
    ObjectCtor: ["keys", "values", "entries", "fromEntries", "assign", "groupBy"],
    ArrayCtor: ["from", "isArray", "of"],
    // Promise combinators. `Promise` itself is never callable (not a CALLABLE_ROOT, and `new` isn't in the
    // dialect), so this cannot mint a promise around anything the gates did not already allow.
    PromiseCtor: ["all", "allSettled"],
    // The clock and two pure parsers. `Date` itself is not a CALLABLE_ROOT, so `Date()` stays refused; `new Date(…)`
    // is a SAFE_CONSTRUCTOR as before.
    DateCtor: ["now", "parse", "UTC"],
    // The number tests and parsers. `Number.isNaN` and `Number.isFinite` do not coerce, unlike the free `isNaN` and
    // `isFinite` the dialect already calls; `Number.parseFloat`/`parseInt` ARE the free ones.
    NumberCtor: ["isNaN", "isFinite", "isInteger", "isSafeInteger", "parseFloat", "parseInt"],
};

// ---------------------------------------------------------------------------------------------------------------
// CONVERSION: which argument of which admitted method the HOST converts to a primitive.
//
// A host method converts an object argument with ToString or ToNumber, which calls the object's own `toString`/`valueOf`:
// a page's code, run inside a survey that promised to run none. So at the host-call site each converting position must
// hold a value `convertible` (evaluator.ts) judges to be data. Every admitted method is in exactly ONE of the two tables
// below, and a test walks `METHODS_BY_KIND` to fail for a method in neither: a method added to the whitelist later has
// to be decided here, not slip through. A position is "all" (every argument) or the indexes that convert.
type Positions = "all" | readonly number[];
/** Types a table of positions, since object literals naming `toString`/`toLocaleString` fight the inherited signatures. */
const all = (...names: string[]): Record<string, Positions> => Object.fromEntries(names.map((n) => [n, "all" as const]));
const pos = (...o: Record<string, Positions>[]): Record<string, Positions> => Object.assign(Object.create(null), ...o);
/** The arguments of each admitted method (by receiver kind) that the host converts to a primitive, running an object's own `toString`/`valueOf`: each must hold a value `converts` accepts. */
export const CONVERTS: Readonly<Record<string, Readonly<Record<string, Positions>>>> = {
    string: {
        substring: "all", substr: "all", slice: "all", at: "all", charAt: "all", charCodeAt: "all", codePointAt: "all",
        repeat: "all", padStart: "all", padEnd: "all", normalize: "all", includes: "all", indexOf: "all", lastIndexOf: "all",
        startsWith: "all", endsWith: "all", concat: "all", localeCompare: "all", split: "all", replace: "all", replaceAll: "all",
        match: [0], matchAll: [0], search: [0],
    },
    regexp: { test: [0], exec: [0] },
    array: { flat: [0], slice: [0, 1], at: [0], splice: [0, 1], fill: [1, 2], includes: [1], indexOf: [1], lastIndexOf: [1] },
    number: pos(all("toFixed", "toPrecision", "toLocaleString"), { toString: [0] }),
    date: pos(all("toLocaleString", "toLocaleDateString", "toLocaleTimeString")),
    Math: { max: "all", min: "all", floor: "all", ceil: "all", round: "all", abs: "all", pow: "all", sqrt: "all", sign: "all", trunc: "all" },
    JSON: { parse: [0], stringify: [2] },
    NumberCtor: { parseFloat: "all", parseInt: "all" },
    DateCtor: { parse: [0], UTC: "all" },
    element: { querySelector: [0], querySelectorAll: [0], getElementsByClassName: [0], getElementsByTagName: [0], getElementsByName: [0],
        closest: [0], matches: [0], getAttribute: [0], hasAttribute: [0], getRootNode: [0] },
    document: { querySelector: [0], querySelectorAll: [0], getElementById: [0], getElementsByClassName: [0], getElementsByTagName: [0],
        getElementsByName: [0], getRootNode: [0] },
    collection: { item: [0], at: [0] },
    tokenlist: { contains: [0], item: [0] },
    style: { getPropertyValue: [0], getPropertyPriority: [0], item: [0] },
    table: { col: "all", select: "all", records: "all", head: "all" },
};

/** The same for the members of `ml` itself, which is no receiver kind: a count, a pointer, a URL, a model's name, a selector. */
export const ML_CONVERTS: Readonly<Record<string, Positions>> = { range: "all", dereference: [0], fetch: [0], capabilities: [0], queryAll: [0] };

/** The arguments of an admitted method that the host reads as OPTIONS or as a list of locales: it converts the FIELDS of an object there, so each
 *  field must hold a value `converts` accepts too. */
export const READS_FIELDS: Readonly<Record<string, Readonly<Record<string, readonly number[]>>>> = {
    string: { localeCompare: [1, 2] },
    number: { toLocaleString: [0, 1] },
    date: { toLocaleString: [0, 1], toLocaleDateString: [0, 1], toLocaleTimeString: [0, 1] },
};

const NONE = "takes no argument";
const DATA = "its arguments are values compared or stored as data, never converted";
/** The admitted methods that convert NO argument, each with the reason. A method here that gains a converting position is a bug the
 *  tests catch by measurement (tests/redteam-coerce-args.test.mjs), not by this list. */
export const NO_CONVERSION: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    "*": { then: "takes a callback, judged by onlyOurFunctions", toString: NONE + " (a number's radix is under `number`)" },
    array: { map: "callback", filter: "callback", forEach: "callback", reduce: "callback", reduceRight: "callback", find: "callback",
        findIndex: "callback", findLast: "callback", findLastIndex: "callback", some: "callback", every: "callback", flatMap: "callback",
        sort: "callback or none", toSorted: "as sort", join: "its separator is judged by joinsData and the string-separator check",
        concat: DATA, reverse: NONE, push: DATA, pop: NONE, shift: NONE, unshift: DATA, keys: NONE, values: NONE, entries: NONE },
    string: { toLowerCase: NONE, toUpperCase: NONE, trim: NONE, trimStart: NONE, trimEnd: NONE },
    date: { getTime: NONE, getTimezoneOffset: NONE, valueOf: NONE, toISOString: NONE, toJSON: NONE, toString: NONE, toDateString: NONE,
        toTimeString: NONE, toUTCString: NONE, getFullYear: NONE, getMonth: NONE, getDate: NONE, getDay: NONE, getHours: NONE,
        getMinutes: NONE, getSeconds: NONE, getMilliseconds: NONE, getUTCFullYear: NONE, getUTCMonth: NONE, getUTCDate: NONE,
        getUTCDay: NONE, getUTCHours: NONE, getUTCMinutes: NONE, getUTCSeconds: NONE, getUTCMilliseconds: NONE },
    set: { has: DATA, add: DATA, delete: DATA, clear: NONE, forEach: "callback", keys: NONE, values: NONE, entries: NONE },
    map: { has: DATA, get: DATA, set: DATA, delete: DATA, clear: NONE, forEach: "callback", keys: NONE, values: NONE, entries: NONE },
    promise: {},
    element: { getAttributeNames: NONE, contains: "takes a Node: a TypeError, never a conversion", getBoundingClientRect: NONE },
    document: { contains: "takes a Node: a TypeError, never a conversion" },
    collection: { forEach: "callback", keys: NONE, values: NONE, entries: NONE },
    tokenlist: { forEach: "callback", keys: NONE, values: NONE, entries: NONE },
    console: { log: "recorded through printable(), never converted", info: "as log", warn: "as log", error: "as log", debug: "as log" },
    embedding: { dot: "arguments are validated as embeddings by preflight", rank: "as dot" },
    fsnode: { isFile: NONE, isDirectory: NONE, isSymbolicLink: NONE, isBlockDevice: NONE, isCharacterDevice: NONE, isFIFO: NONE, isSocket: NONE },
    table: { copy: NONE },
    ObjectCtor: { keys: "property reads, not conversion", values: "as keys", entries: "as keys", fromEntries: "each pair's key is converted, judged by the evaluator's `pairs`", assign: "as keys",
        groupBy: "its items are an iterable judged by `iterates`; what its callback answers is a key, judged by `converts`" },
    ArrayCtor: { from: "its first argument is an iterable judged by `iterates` (an array-like included), its mapper by onlyOurFunctions", isArray: DATA, of: DATA },
    PromiseCtor: { all: DATA, allSettled: DATA },
    DateCtor: { now: NONE },
    NumberCtor: { isNaN: "does not coerce", isFinite: "does not coerce", isInteger: "does not coerce", isSafeInteger: "does not coerce" },
};

/** The argument indexes of `args` that `kind`'s method `key` converts to a primitive, or none. */
export function convertingArgs(kind: string | null, key: string, count: number): number[] {
    if (kind === null) return [];
    const table = kind === "ml" ? ML_CONVERTS : CONVERTS[kind];
    const at = table !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
    if (at === undefined) return [];
    return at === "all" ? Array.from({ length: count }, (_, i) => i) : at.filter((i) => i < count);
}

/** The constructors (`SAFE_CONSTRUCTORS`) that convert their arguments, with the positions: `new Date(o)`, `new String(o)`, `new RegExp(o, flags)`. A collection's iterable is `CTOR_ITERABLES`; the rest are `NO_CTOR_CONVERSION`. */
export const CTOR_CONVERTS: Readonly<Record<string, Positions>> = { Date: "all", RegExp: [0, 1], Number: "all", String: "all", Error: [0] };

/** The constructors whose first argument is an ITERABLE the host walks by calling its `Symbol.iterator` and `next` (`new Set(o)`): a page's own
 *  iterator is page code, so the argument must be a string, an array, a Set or a Map without an own iterator (judged in `iterates`). */
export const CTOR_ITERABLES: ReadonlySet<string> = new Set(["Set", "Map", "WeakSet", "WeakMap"]);

/** The `SAFE_CONSTRUCTORS` that neither convert an argument nor walk an iterable, each with the reason; a test enumerates the whitelist against
 *  this and `CTOR_CONVERTS` and `CTOR_ITERABLES`, so a constructor added later has to be decided. */
export const NO_CTOR_CONVERSION: Readonly<Record<string, string>> = {
    Array: "a length (a number) or the elements themselves, stored as data",
    Object: "wraps its argument as it is",
    Boolean: "truthiness, never a conversion that calls a method",
};

/** The bare roots that convert their arguments (`String(o)`, `parseInt(o)`), with the positions: `getComputedStyle`'s pseudo-element
 *  is the one converting argument of a function whose first is an element. */
export const ROOT_CONVERTS: Readonly<Record<string, Positions>> = { String: "all", Number: "all", parseInt: "all", parseFloat: "all", isNaN: "all", isFinite: "all", getComputedStyle: [1] };

/** The prototypes a script-built object may inherit from without any of them being a page's: compared by identity. */
const INTRINSIC_PROTOS: ReadonlySet<unknown> = new Set([Object.prototype, Array.prototype, Date.prototype, RegExp.prototype, String.prototype, Number.prototype, Boolean.prototype, Map.prototype, Set.prototype]);

/** Does a SCRIPT-BUILT object convert to a primitive only through code the engine mediates? Its own `toString`, `valueOf` and
 *  `Symbol.toPrimitive` must be a function the script wrote (`ours`; a page's function stored in a literal is not), it has no
 *  accessor for them and no own `Symbol.toStringTag`, and its prototype chain is intrinsic prototypes only. Only ever asked
 *  of a value the evaluator owns: inspecting a page's object this way could itself run its Proxy traps. */
export function convertsByIntrinsics(o: object, ours: (f: unknown) => boolean): boolean {
    for (const k of Reflect.ownKeys(o)) {
        if (k === Symbol.toStringTag) return false;
        if (k === "toString" || k === "valueOf" || k === Symbol.toPrimitive) {
            const d = Object.getOwnPropertyDescriptor(o, k);
            if (!d || !("value" in d) || (typeof d.value === "function" ? !ours(d.value) : d.value != null)) return false;
        }
    }
    for (let p = Object.getPrototypeOf(o); p !== null; p = Object.getPrototypeOf(p)) if (!INTRINSIC_PROTOS.has(p)) return false;
    return true;
}

/** Every method the dialect admits, by receiver kind (`*` is every receiver): what the completeness walk in the tests reads. */
export const METHODS_BY_KIND: Readonly<Record<string, readonly string[]>> = BY_KIND;

const KIND_SETS = new Map<string, Set<string>>(Object.entries(BY_KIND).map(([k, v]) => [k, new Set(v)]));

const ANY_KIND = KIND_SETS.get("*")!;

/** The methods a completion may OFFER on a receiver of `kind` (a watch's input, the read-only console): the kind's own
 *  allowlist, without the mutators, since what a completion is offered is state the script did not build and may only
 *  read. Empty for a kind with none, and for a name that is no kind. */
export function offeredMethods(kind: string): readonly string[] {
    // OWN keys only: `BY_KIND.constructor` is Object's, and a typed name is not to reach it.
    return Object.hasOwn(BY_KIND, kind) ? BY_KIND[kind as MethodKind].filter((m) => !MUTATING_METHODS.has(m)) : [];
}

/** What KIND of receiver is this, for the purpose of deciding which method names are callable on it?
 *
 *  Structural throughout, because `instanceof` is realm-bound and the dialect can hold a value from an
 *  iframe's realm (`ml.queryAll` pierces them). Returns null for anything unrecognised — and null means NO
 *  methods, never a fallback, so a receiver this does not understand cannot be called at all. */
export function kindOf(obj: unknown, isTokenList: (o: unknown) => boolean = isTokenListHere): MethodKind | null {
    if (obj == null) return null;
    if (typeof obj === "string") return "string";
    if (typeof obj === "number") return "number";
    if (Array.isArray(obj)) return "array";
    if (typeof obj === "function") {
        // The namespace/constructor objects whose STATICS the dialect allows. Compared by identity against
        // this realm's builtins; a cross-realm `Array` is a different function object and simply is not one of
        // these, which fails closed.
        if (obj === Math as unknown) return "Math";
        if (obj === (Object as unknown)) return "ObjectCtor";
        if (obj === (Array as unknown)) return "ArrayCtor";
        if (obj === (Promise as unknown)) return "PromiseCtor";
        if (obj === (Date as unknown)) return "DateCtor";
        if (obj === (Number as unknown)) return "NumberCtor";
        return null;
    }
    if (obj === (JSON as unknown)) return "JSON";
    if (obj === (Math as unknown)) return "Math";
    if (typeof obj !== "object") return null;
    // BY IDENTITY, before anything structural: a table facade is a Proxy that THROWS on an unknown key, so
    // shape-testing it would trip its own guard — and a page must not be able to CLAIM the kind, which a
    // property or a well-known symbol would allow (see table-brand.ts). Only `asTable` grants membership.
    if (isTable(obj)) return "table";
    // The same for an embedding: only `Embedding.from` grants it, so a page object cannot claim `dot`.
    if (isEmbedding(obj)) return "embedding";
    if (FS_NODES.has(obj)) return "fsnode";
    const o = obj as Record<string, unknown>;
    // A String OBJECT, not a primitive: `ml.dereference` returns a String subclass (DerefText) so a pointer
    // read is usable as the string it is. It must get the string methods, or the wrapper silently costs the
    // caller `.split`/`.startsWith`.
    // By BRAND, not by `toString` tag (a page sets that through Symbol.toStringTag, and reading it RUNS the page's getter).
    if (isStringObject(o)) return "string";
    // Set / Map, told apart by their own brand rather than by prototype identity: calling the getter on a
    // foreign object throws, which is the check. (`size` is an accessor on Set.prototype/Map.prototype.)
    if (isSet(o)) return "set";
    if (isMap(o)) return "map";
    if (typeof (o as { then?: unknown }).then === "function") return "promise";
    // By BRAND, not by `toString` tag: a page object can claim `Symbol.toStringTag = "Date"`, and since a date now has
    // methods, a claimed one would have its OWN `getTime` called. The borrowed getter throws on anything without a
    // Date's internal slot, across realms too.
    if (isDate(o)) return "date";
    if (isRegExpObject(o)) return "regexp";
    // By BRAND, before the structural `collection` it would otherwise match: a page object with a `length`, an `item`
    // and a `contains` of its own stays a collection, whose allowlist has no `contains`.
    if (isTokenList(o)) return "tokenlist";
    // A DOCUMENT before an element: it answers `getElementById`, which an element does not.
    if (typeof (o as { createElement?: unknown }).createElement === "function" && typeof (o as { getElementById?: unknown }).getElementById === "function") return "document";
    if (typeof (o as { nodeType?: unknown }).nodeType === "number") return "element";
    if (typeof (o as { getPropertyValue?: unknown }).getPropertyValue === "function") return "style";
    if (isDomCollection(o, isTokenList)) return "collection";
    // The CAPTURED console — the evaluator swaps in its own recorder, so this is matched by shape rather
    // than by identity with the global (which the interpreter deliberately never holds).
    if (typeof (o as { log?: unknown }).log === "function" && typeof (o as { warn?: unknown }).warn === "function") return "console";
    return null;
}

const regexpGlobal = Object.getOwnPropertyDescriptor(RegExp.prototype, "global")?.get;

/** The built-in classes a receiver is told by, each with the intrinsic that only its real instances answer. Asked by
 *  BORROWING it: it throws on anything without that class's internal slot, which no shape-copying by a page object can fake,
 *  it runs none of the object's own code (`valueOf`, `Symbol.toStringTag`), and it works across realms, where `instanceof`
 *  does not. `global` answers `undefined` for this realm's `RegExp.prototype`, which is no regexp. */
const BRANDS: readonly (readonly [Brand, (o: object) => boolean])[] = [
    ["string", (o) => { String.prototype.valueOf.call(o); return true; }],
    ["set", slotGetter(Set.prototype, "size")],
    ["map", slotGetter(Map.prototype, "size")],
    ["date", (o) => { Date.prototype.getTime.call(o); return true; }],
    ["regexp", (o) => typeof regexpGlobal?.call(o) === "boolean"],
    ["boxed", (o) => { Number.prototype.valueOf.call(o); return true; }],
    ["boxed", (o) => { Boolean.prototype.valueOf.call(o); return true; }],
    ["boxed", (o) => { BigInt.prototype.valueOf.call(o); return true; }],
];
type Brand = "string" | "set" | "map" | "date" | "regexp" | "boxed";

/** The test "does this accessor answer for it", for a class told by an accessor on its prototype. */
function slotGetter(proto: object, prop: string): (o: object) => boolean {
    const get = Object.getOwnPropertyDescriptor(proto, prop)?.get;
    return (o) => { get?.call(o); return !!get; };
}

// state: cache — an object's brand, which never changes: the slots are given when it is made. One failed test costs a thrown
// error, and a method call asks up to eight of them several times, so a call on a Map cost ten times one on a string.
const brands = new WeakMap<object, Brand | "none">();

/** Which built-in class an object really is, or null for none of {@link BRANDS}. Remembered per object, except when a test
 *  ended by anything but the intrinsic's own TypeError (the stack ran out): that says nothing about the object. */
function brandOf(o: unknown): Brand | null {
    if (o === null || typeof o !== "object") return null;
    const known = brands.get(o);
    if (known !== undefined) return known === "none" ? null : known;
    let sure = true;
    for (const [brand, has] of BRANDS) {
        try { if (has(o)) { brands.set(o, brand); return brand; } } catch (e) { sure &&= e instanceof TypeError; }
    }
    if (sure) brands.set(o, "none");
    return null;
}

/** A real Error, of any realm. An engine without `Error.isError` has only the tag and this realm's class to tell one by. */
export function isError(o: unknown): o is Error {
    if (o === null || typeof o !== "object") return false;
    const told = (Error as unknown as { isError?: (v: unknown) => boolean }).isError;
    return typeof told === "function" ? told(o) : o instanceof Error || Object.prototype.toString.call(o) === "[object Error]";
}

/** A real Set, of any realm. */
export const isSet = (o: unknown): boolean => brandOf(o) === "set";

/** A real Map, of any realm. */
export const isMap = (o: unknown): boolean => brandOf(o) === "map";

/** Is this a real Date, from any realm? */
const isDate = (o: object): boolean => brandOf(o) === "date";

/** Is this a real String object, from any realm? */
export const isStringObject = (o: object): boolean => brandOf(o) === "string";

/** Is this a real Number, Boolean or BigInt object, from any realm? `JSON.stringify` writes one as its primitive, never its names. */
export const isBoxedPrimitive = (o: object): boolean => brandOf(o) === "boxed";

/** Is this a real RegExp, from any realm? */
export const isRegExpObject = (o: object): boolean => brandOf(o) === "regexp";

const regexpSticky = Object.getOwnPropertyDescriptor(RegExp.prototype, "sticky")?.get;

/** Does a search with this RegExp write its `lastIndex`? With the `g` or `y` flag it does. Read by the intrinsic accessors,
 *  so a flag the object claims for itself changes nothing. */
export const regexKeepsPlace = (re: RegExp): boolean => regexpGlobal?.call(re) === true || regexpSticky?.call(re) === true;

const ARRAY_WALK = Array.prototype[Symbol.iterator], SET_WALK = Set.prototype[Symbol.iterator], MAP_WALK = Map.prototype[Symbol.iterator];

/** Does a walk of this array, Set or Map use this realm's own iterator for its kind? Found by descriptors up the prototypes, so
 *  a getter a class puts there is not run. A subclass with an iterator of its own, and another realm's collection, answer no. */
export function walksByIntrinsic(o: object): boolean {
    for (let at: object | null = o; at !== null; at = Object.getPrototypeOf(at)) {
        const d = Object.getOwnPropertyDescriptor(at, Symbol.iterator);
        if (d !== undefined) return d.value === (Array.isArray(o) ? ARRAY_WALK : isMap(o) ? MAP_WALK : SET_WALK);
    }
    return false;
}

/** What the host looks up on an array to convert it to a primitive, with this realm's own answer for each. */
type Conversion = readonly (readonly [PropertyKey, unknown])[];
const ARRAY_CONVERSION: Conversion = [["toString", Array.prototype.toString], ["join", Array.prototype.join], ["valueOf", Object.prototype.valueOf], [Symbol.toPrimitive, undefined]];
const STRING_CONVERSION: Conversion = [["toString", String.prototype.toString], ["valueOf", String.prototype.valueOf], [Symbol.toPrimitive, undefined]];
const NUMBER_CONVERSION: Conversion = [["toString", Number.prototype.toString], ["valueOf", Number.prototype.valueOf], [Symbol.toPrimitive, undefined]];

/** Does converting `a` call only the functions `table` names? Found by descriptors up the prototypes, so no getter is run. `protos`
 *  remembers the answer for each prototype, for a caller that asks about many values at once. */
function convertsAs(table: Conversion, a: object, protos: Map<object | null, boolean>): boolean {
    const proto = Object.getPrototypeOf(a) as object | null;
    const from = (start: object | null): boolean => table.every(([k, want]) => {
        for (let at = start; at !== null; at = Object.getPrototypeOf(at)) {
            const d = Object.getOwnPropertyDescriptor(at, k);
            if (d !== undefined) return "value" in d && d.value === want;
        }
        return want === undefined;
    });
    if (table.some(([k]) => Object.hasOwn(a, k))) return from(a);
    let known = protos.get(proto);
    if (known === undefined) protos.set(proto, known = from(proto));
    return known;
}

/** Does converting this array to text or a number call only this realm's own functions? An array or a class with a conversion of its
 *  own, and another realm's array, answer no. */
export function arrayConvertsByIntrinsics(a: object, protos: Map<object | null, boolean>): boolean { return convertsAs(ARRAY_CONVERSION, a, protos); }

/** Does writing this String or Number object as JSON call only this realm's own functions? `JSON.stringify` converts either to its primitive;
 *  a Boolean or a BigInt object it reads by its slot, so those, and anything that is no such object, answer yes. */
export function boxWritesByIntrinsics(o: object, protos: { string: Map<object | null, boolean>; number: Map<object | null, boolean> }): boolean {
    if (isStringObject(o)) return convertsAs(STRING_CONVERSION, o, protos.string);
    if (!isBoxedPrimitive(o)) return true;
    try { Number.prototype.valueOf.call(o); } catch { return true; }
    return convertsAs(NUMBER_CONVERSION, o, protos.number);
}

type IteratorNext = (this: unknown) => IteratorResult<unknown>;
const ITERATOR_PROTOS = [[].values(), new Set().values(), new Map().entries(), "".matchAll(/x/g)].map((it) => Object.getPrototypeOf(it) as object);
const ITERATOR_NEXTS = ITERATOR_PROTOS.map((p) => (p as { next: IteratorNext }).next);

const STRING_MATCH_ALL = String.prototype.matchAll, REGEXP = RegExp, FUNCTION_TEXT = Function.prototype.toString;
const MATCH_ALL_TEXT = FUNCTION_TEXT.call(RegExp.prototype[Symbol.matchAll]);
/** `fn.call(str, pattern)` for a string's `matchAll`, and whether the engine built the answer: a regex's own `Symbol.matchAll`, or one a page put on
 *  a prototype, answers what it likes. The matcher is read once, as the engine reads it, so what is judged is what runs. An engine's function is
 *  told by its source text, which no other function has, since a frame's regex brings that frame's. */
export function matchAllOf(fn: unknown, str: unknown, pattern: unknown): { out: unknown; built: boolean } {
    if (fn !== STRING_MATCH_ALL) return { out: (fn as typeof STRING_MATCH_ALL).call(str as string, pattern as RegExp), built: false };
    const re = (pattern !== null && typeof pattern === "object" && isRegExpObject(pattern) ? pattern : new REGEXP(pattern === undefined ? "" : String(pattern), "g")) as RegExp;
    let built = false;
    // Stands in for the regex: the engine reads these of it, in its own order, and each read goes on to the regex.
    const asked = {
        get [Symbol.match]() { return re[Symbol.match]; },
        get flags() { return re.flags; },
        get [Symbol.matchAll]() {
            const matcher = re[Symbol.matchAll] as unknown;
            if (typeof matcher !== "function") return matcher;
            built = FUNCTION_TEXT.call(matcher) === MATCH_ALL_TEXT;
            return (s: string): unknown => matcher.call(re, s) as unknown;
        },
        toString: () => String(re),
    };
    const out: unknown = STRING_MATCH_ALL.call(str as string, asked as unknown as RegExp);
    return { out, built };
}

/** Where a script's walk of an iterator stands: the iterator read, and the intrinsic `next` that reads it. `of`: the collection it
 *  walks, or a string. `shown`: how often the script had written to `of` when a print read the iterator to its end. */
export interface IteratorPlace { at: object; next: IteratorNext; of?: unknown; shown?: number }
/** The place of a list's own new iterator, made by the intrinsic. */
export function listPlace(items: unknown[]): IteratorPlace { return { at: ARRAY_WALK.call(items) as object, next: ITERATOR_NEXTS[0] }; }
/** The place of the Array, Set, Map or `matchAll` iterator a host call just built, or null when `o` is none. One of this realm is read by its
 *  prototype alone, so nothing is used up; another realm's is read whole and walked from that list. */
export function iteratorPlace(o: object): IteratorPlace | null {
    const i = ITERATOR_PROTOS.indexOf(Object.getPrototypeOf(o) as object);
    if (i >= 0) return { at: o, next: ITERATOR_NEXTS[i] };
    const items = drainIterator(o);
    return items && listPlace(items);
}

/** The items of a real Array, Set or Map ITERATOR of this realm, drained by BORROWING the intrinsic `next` (it throws on
 *  anything that is no such iterator, before consuming a thing), or null when `o` is not one. Never runs the object's own
 *  `next`, `Symbol.iterator` or `Symbol.toStringTag`, which a page object can all set. */
function drainIterator(o: object): unknown[] | null {
    for (const next of ITERATOR_NEXTS) {
        let r: IteratorResult<unknown>;
        try { r = next.call(o); } catch { continue; }
        const items: unknown[] = [];
        for (; !r.done; r = next.call(o)) items.push(r.value);
        return items;
    }
    return null;
}

/** May `key` be CALLED on `obj`? The whole method gate, in one place: the receiver's kind decides, an
 *  unrecognised receiver gets nothing, and "*" holds only what is harmless everywhere. */
export function methodAllowed(obj: unknown, key: string, isTokenList?: (o: unknown) => boolean): boolean {
    if (ANY_KIND.has(key)) return true;
    const kind = kindOf(obj, isTokenList);
    return kind !== null && (KIND_SETS.get(kind)?.has(key) ?? false);
}

// Free identifiers that may be CALLED directly: coercion/parse builtins + getComputedStyle (a pure,
// same-origin read; bound to the view in evalReadonly so it never hands back `window`, and its result's
// walk-back to window is cut by DENIED_PROPS). Historic :visited history-sniffing is dead — every modern
// browser returns the UNVISITED style through getComputedStyle.
// `Array(n)` is included so the idiomatic bounded counter loop `[...Array(n).keys()].map(…)` resolves —
// pure (a holey array of length n), and its only new failure mode (a huge spread) is the same unbounded
// allocation `Array.from({length:n}, …)` already permits, not a new capability. `Array.from`/`Array.isArray`
// stay reachable as member calls regardless.
export const CALLABLE_ROOTS = new Set(["String", "Number", "Boolean", "Array", "parseInt", "parseFloat", "isNaN", "isFinite", "getComputedStyle"]);

/** The engine's OWN functions a script may hand a host method as its callback by bare name (`.map(Number)`, `.filter(Boolean)`):
 *  this module's intrinsics, matched by identity, so a function a page handed back as data is never one of them. A member
 *  reference (`Math.abs`) is the inert `METHOD_REF`, which throws if called and so is always admitted. `getComputedStyle`
 *  is admitted by the evaluator against its own root, not here. */
export const INTRINSIC_CALLBACKS: ReadonlySet<unknown> = new Set([String, Number, Boolean, Array, parseInt, parseFloat, isNaN, isFinite]);

/** The engine's own function for each bare root a script may call by name (all of `CALLABLE_ROOTS` but `getComputedStyle`, which is per realm):
 *  a call is allowed only when the name still holds THIS function, by identity. */
export const INTRINSIC_ROOTS: Readonly<Record<string, unknown>> = { String, Number, Boolean, Array, parseInt, parseFloat, isNaN, isFinite };

/** The intrinsics in `INTRINSIC_CALLBACKS` that COERCE their argument (all but `Boolean` and `Array`): as a callback they
 *  run an element's own `valueOf`/`toString`, so the elements they are handed must be data. */
export const COERCING_CALLBACKS: ReadonlySet<unknown> = new Set([String, Number, parseInt, parseFloat, isNaN, isFinite]);

// A target a member WRITE may land on: a SCRIPT-LOCAL computation container only — a plain object (`{}` /
// `Object.create(null)` / a JSON.parse result / an `ml.config()` value) or an Array. A DOM node (proto is
// HTMLElement.prototype), a NodeList, a Set/Map, `window`, the interpreter's scope — anything with a
// non-plain prototype — is REFUSED, so `o[k] = v` can never mutate the PAGE or the realm. Combined with
// guardKey (which denies __proto__/constructor/prototype), assignment stays read-only w.r.t. the page.
export function isWritableTarget(o: unknown): boolean {
    if (Array.isArray(o)) return true;
    if (o == null || typeof o !== "object") return false;
    const proto = Object.getPrototypeOf(o);
    return proto === Object.prototype || proto === null;
}

// The ONLY constructors `new X(…)` may build — pure, side-effect-free, realm-safe builtins. Everything else
// is ABSENT → Denied: `new Function('code')` (code gen), `new Image`/`XMLHttpRequest`/`WebSocket`/`Worker`
// (network / side effect), any host constructor. Resolved by NAME, not by a scope lookup, so it can't be
// rebound. Their RESULTS are ordinary values that flow through the same read/call mediation as everything else.
export const SAFE_CONSTRUCTORS: Record<string, new (...a: any[]) => unknown> = {
    Set, Map, WeakSet, WeakMap, Array, Object, Date, RegExp, Number, String, Boolean, Error,
};

// In-place MUTATORS (array push/…, plus Set.add and Map/Set set/delete/clear). Allowed ONLY on a container
// the SCRIPT created (tracked in `owned`) — never a container reached off a page object. So `pageState.items
// .push(x)` / `.sort()` / `document.body.classList.add('x')` can't grow/reorder/mutate the page's own data;
// only the survey's local accumulators (`(o[k] = o[k] || []).push(x)`, `new Set()`, `new Map()`) can.
export const MUTATING_METHODS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "add", "set", "delete", "clear"]);

/** Allowed methods that WRITE one of their ARGUMENTS, by receiver kind, to the argument indices they write: the library
 *  manifest's `mutates(i)` in miniature (docs/spec/READONLY_LIBRARY_MANIFEST.md). Each listed argument must be what
 *  `o[k] = v` may write: a plain object or array the script built, not being iterated. A new allowed member that writes
 *  an argument is covered by a line here, and `tests/readonly-exec.test.mjs` enumerates this table. */
export const ARG_WRITERS: Readonly<Partial<Record<MethodKind, Readonly<Record<string, readonly number[]>>>>> = {
    ObjectCtor: { assign: [0] },
};

/** The argument indices `obj.key(…)` writes, from {@link ARG_WRITERS}; empty for a call that writes none. */
export function argWrites(obj: unknown, key: string): readonly number[] {
    const kind = kindOf(obj);
    const row = kind ? ARG_WRITERS[kind as MethodKind] : undefined;
    return row && Object.hasOwn(row, key) ? row[key] : [];
}

// The ONLY methods callable on the `ml.answer` facade (curate the run's own user-facing answer). Kept
// local so this interpreter stays dependency-free; must match makeAnswerFacade's surface in answer-set.ts.
// Deliberately NOT in ALLOWED_METHODS — so `x.remove()`/`x.dump()` on any OTHER object stays out of dialect.
export const ANSWER_METHODS = new Set(["add", "remove", "clear", "dump"]);

// The `window.ml` methods this dialect may call — side-effect-free reads: no privilege, no page
// mutation, no tokens/VRAM. Everything else is simply ABSENT from the facade we build, so it can't
// be reached: setModel/unload MUTATE (setModel would re-point the model the run itself is using),
// chat/agent/read spend tokens and can recurse, pythonExec/screenshot are privileged. `config()` is
// already the non-secret MlPublicConfig subset — no URL, no API key. `queryAll` returns live Elements
// (not plain data), but those flow through the SAME read-mediation as document.querySelectorAll's —
// a pure shadow/iframe-piercing query, no new capability over what the dialect already reaches.
// `a11y` takes a LIVE element (from queryAll) and returns a fresh plain OBJECT of STRINGS — role / accessible
// name / aria state / `>>>` reference — pure reads of one node (the same a11y + reference expertise the
// interactives/findByText tools use). It adds no capability the dialect lacks (it already reaches elements +
// reads their attributes); it just packages it. The object's values are strings and its `constructor`/proto
// stay denied by guardKey, so it can't reach a realm/effect, and it neither mutates nor spends.
// `info` is machine CAPACITY (VRAM totals, system RAM) — a read of the hardware, spending nothing and
// changing nothing, and it exposes no more than `ps` already does. A survey asking "will this fit" shouldn't
// cost a prompt.
// `dereference` belongs here for the same reason the rest do: it is a pure READ of values THIS run already
// captured — no page mutation, no egress, no token spend, and nothing it returns wasn't already produced by an
// approved call. A survey that re-reads its own earlier output should not cost a prompt. (It is also run-bound
// on the real API, so outside a run it throws before the facade is even reached.)
// `schema` is here rather than in ALLOWED_METHODS deliberately: the facade is dispatched by IDENTITY, so
// this grants `ml.schema(…)` and nothing else, where allowing the NAME would grant `.schema()` on every
// object the dialect can reach. Pure — it reads data and returns a type string, spending nothing.
// `settings` is the person's settings as a free read gives them (docs/spec/MODEL_SETTINGS.md, "`ml.settings()` in a
// read-only survey"): only the worker's host `ml` of a run the worker built has it, so the facade binds it there and
// nowhere else, and its secrets are hidden and the values that could ride a free call out are held.
export const ML_READONLY_METHODS = ["getModel", "config", "models", "capabilities", "ps", "serverTools", "queryAll", "range", "a11y", "dereference", "info", "schema", "settings"] as const;

/** The two `ml.sh` members a survey may call: run a program and read a held output. Everything else on `ml.sh` (`put`, which
 *  writes) is not here, so a script naming it is not in the dialect and is put to the person whole. The worker's survey has
 *  them, and no other realm does: a program is run by the worker, from a step it holds. */
export const SH_READONLY_METHODS: ReadonlySet<string> = new Set(["run", "read"]);

/** The one `ml.tasks` member a survey may call: read a task's output so far. `wait` claims a result and `cancel` ends a task,
 *  so a script calling either is put to the person whole. The worker's survey has it, and no other realm does. */
export const TASKS_READONLY_METHODS: ReadonlySet<string> = new Set(["tail"]);
/** The `ml.tasks` members a survey may not call. They are on its facade only as names that refuse, so a script that takes one
 *  off it first (`const { wait } = ml.tasks`) is put to the person too, and never told the member does not exist. */
const TASKS_ASKING = ["wait", "cancel"];

/** The `ml.vars` members a survey may call: all four. Its changes wait in a buffer the worker keeps, and reach the run only when the
 *  script has ended for good (sw-vars-door.ts `surveyVars`), so a script put to the person has changed nothing. The worker's survey
 *  has them, and no other realm does. */
export const VARS_READONLY_METHODS: ReadonlySet<string> = new Set(VARS_CALLS);

/** The `ml.fs` members a survey may call: Node's reads that answer data (docs/spec/FILE_ATTACHMENTS.md, "`ml.fs`"). An allow list, so
 *  every member that writes, one that hands out a live handle, and any added later, puts the script to the person. The worker's
 *  survey has them, and no other realm does. */
export const FS_READONLY_METHODS: ReadonlySet<string> = new Set(["readFile", "readdir", "stat", "lstat", "access", "statfs", "realpath"]);

/** The folders at the top of `ml.fs`'s disk a survey reads without asking. A list of its own: a root `ml.fs` serves later asks until it
 *  is named here. `/` itself is free, since it holds only the roots' names. */
export const FS_READONLY_ROOTS: ReadonlySet<string> = new Set(["files"]);

/** The host's side of a survey's `ml.fs` (sw-fs-survey.ts `surveyFs`): its members, each request charged through `charge` before it is sent. */
export type SurveyFsHost = (charge: (steps: number) => void) => Record<string, unknown>;

/** The refusal of an `ml.fs` member, or a form of one, that a survey may not call. */
export function fsAsks(what: string, name = what): NotInDialect {
    return new NotInDialect(`ml.fs.${what} is not in the read-only dialect: it is put to the person`, { name: `ml.fs.${name}` });
}

/** The refusal of an `ml.tasks` member outside {@link TASKS_READONLY_METHODS}. */
export function tasksAsks(key: string): NotInDialect {
    return new NotInDialect(`ml.tasks.${key} is not in the read-only dialect: it is put to the person`, { name: `ml.tasks.${key}` });
}

/** The one `ml.view` member a survey may call: compile a template against an output the run already holds, which answers the
 *  shape, an outline and errors and no value. The worker's survey has it, in a run the worker built, and no other realm does. */
export const VIEW_READONLY_METHODS: ReadonlySet<string> = new Set(["compile"]);

/** The worker's side of `ml.view` for one survey, as the host hands it in: only what {@link viewCallArgs} read crosses to it. */
export interface SurveyViewHost {
    /** Compile, or note a call refused before it got here; rejects with the worker's own sentence. */
    compile(call: ViewCall): Promise<unknown>;
    /** How many characters of value a handle binds, for the charge; 0 for one the run does not hold. */
    size(handle: string): number;
    /** The sentence of each refusal made before the worker is asked. */
    refusals: Readonly<Record<"viewTemplate" | "viewOneHandle", string>>;
    /** What a compile nobody awaited prints as. */
    notAwaited: string;
}

/**
 * What one `ml.view.compile` call costs in evaluation steps, known before anything is compiled: a survey's and a Python
 * cell's (sw-ml-view.ts) price. A call refused as it was read pays the flat part.
 * @param call the call as read
 * @param host the step's host, which knows how much value the handle binds
 * @returns the steps
 */
export function viewCallSteps(call: ViewCall, host: Pick<SurveyViewHost, "size">): number {
    if ("refused" in call) return VIEW_COMPILE_STEPS;
    const size = call.args[1] === null ? 0 : host.size(call.args[1]);
    return VIEW_COMPILE_STEPS + Math.min(call.args[0].length, VIEW_MAX_CHARS) * VIEW_STEPS_PER_TEMPLATE_CHAR + Math.ceil(size / HOST_CHARS_PER_STEP);
}

/**
 * A fresh, plain copy of an argument handed to the host's `ml.sh` or `ml.tasks`: strings, finite numbers, booleans, null, and arrays and
 * plain objects of those, by own data properties only. A getter, a Proxy, a function, a symbol or anything else the script
 * built is refused here, so the host reads data and never runs the script's code, and the copy is the only thing it holds.
 * @param v the script's value
 * @param depth how far down this is
 * @param of the member's namespace, for the refusals
 */
function plainCopy(v: unknown, depth = 0, of = "ml.sh"): unknown {
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number" && Number.isFinite(v)) return v;
    // A String OBJECT (what `ml.dereference` returns) is its string, told by brand and read by `valueOf` on the String prototype, never
    // through anything the object itself defines.
    if (typeof v === "object" && v !== null && isStringObject(v)) return String.prototype.valueOf.call(v);
    if (depth > 4) throw new TypeError(`${of}: an argument nests too deep`);
    if (Array.isArray(v)) {
        // An index loop, NOT `map`: `map` skips a hole, so the check below would never see one.
        const out: unknown[] = [];
        for (let i = 0; i < v.length; i++) {
            const d = Object.getOwnPropertyDescriptor(v, i);
            if (!d || !("value" in d)) throw new TypeError(`${of}: an argument has a hole or an accessor`);
            out.push(plainCopy(d.value, depth + 1, of));
        }
        return out;
    }
    if (v !== null && typeof v === "object" && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)) {
        const out: Record<string, unknown> = Object.create(null);
        for (const k of Object.keys(v)) {
            const d = Object.getOwnPropertyDescriptor(v, k);
            if (!d || !("value" in d)) throw new TypeError(`${of}: an argument has an accessor`);
            out[k] = plainCopy(d.value, depth + 1, of);
        }
        return out;
    }
    throw new TypeError(`${of}: an argument must be plain data (strings, numbers, booleans, arrays, plain objects), got ${typeof v}`);
}

/** The read-only members that read the PAGE, so a worker-side evaluation has none of them and defers to the page. */
const PAGE_ML_METHODS: ReadonlySet<string> = new Set(["queryAll", "a11y"]);

/** Where a survey is evaluated. `page`: the page's main world, with its DOM. `worker`: the service worker, with no
 *  DOM, where the run's own context can be read without it ever entering the page (docs/spec/CURRENT_CONTEXT.md).
 *  `policy`: a policy over one call's facts (docs/spec/POLICIES.md), with no `ml`, no DOM and no clock but the instant it is given, whose only root
 *  is `c`, a facade that refuses a field it does not have; `==` and `!=` are refused there (`evalPolicy`). */
export type ReadonlyRealm = "page" | "worker" | "policy";

/** Build the `ml` object the dialect sees: ONLY {@link ML_READONLY_METHODS}, bound to the real API.
 *  A purpose-built facade rather than `window.ml` itself, so the free set is enforced by what exists,
 *  not only by a name check. Returns null when there's no ml (→ `ml` isn't in scope at all). */
export function mlFacade(ml: unknown, reused?: string[], answerFacade?: unknown, meter?: { charge(steps: number): void }, realm: ReadonlyRealm = "page"): Record<string, unknown> | null {
    if (!ml || typeof ml !== "object") return null;
    const out: Record<string, unknown> = Object.create(null);
    // IN THE WORKER the facade is an ALLOW list of what is safe there, built by leaving out what reads the page,
    // rather than a deny list of what does not: a member nobody listed is ABSENT, and reaching an absent member in
    // the worker defers the survey to the page (NeedsPage) instead of failing. So a page-reading member added later
    // costs one extra hop, never a hole. Left out here: the DOM reads, the page's fetch cache, the answer set.
    const worker = realm === "worker";
    for (const name of ML_READONLY_METHODS) {
        if (worker && PAGE_ML_METHODS.has(name)) continue;
        const fn = (ml as Record<string, unknown>)[name];
        if (typeof fn === "function") out[name] = (fn as (...a: unknown[]) => unknown).bind(ml);
    }
    // `ml.fetch(url)` in the dialect is CACHE-ONLY: it returns an ALREADY-fetched result (a pure read of
    // bytes the user already approved fetching) and THROWS on a cache miss — so a NEW url falls through to
    // the normal approval + full eval, which does the real (egress) fetch. It NEVER egresses in read-only,
    // so a survey that re-reads an approved URL auto-approves (the python_exec+Sheet parallel). Kept OUT of
    // ML_READONLY_METHODS (which drives the "always free" docs) because it's free only for cached URLs.
    const cachedFetch = (ml as Record<string, unknown>)["_fetchCached"];
    // Each realm reads its OWN cache, and neither ever fetches: the page's is `ml.fetch`'s in the main world, the
    // worker's is what the run's `fetch_url` read there (worker-tools.ts). In the worker, anything it cannot answer
    // (a miss, a non-default mode) defers to the page, whose cache an approved exec's inline fetch fills and whose
    // live document answers a session render of itself; there a miss is refused as before.
    if (typeof cachedFetch === "function") {
        out.fetch = (url: unknown, opts?: unknown): unknown => {
            // The MODE is part of the question, so it is handed to the host rather than dropped: the cache holds
            // only default-mode results, and a `rendered` or `format: "html"` read answered from it would be a
            // different document under the name of the one asked for. Handed over as a fresh copy of the four
            // fields the host reads, never the script's own object.
            const o = opts && typeof opts === "object" ? opts as Record<string, unknown> : {};
            const mode = { fresh: !!o.fresh, credentials: asPerson(o.credentials), rendered: !!o.rendered, format: o.format === "html" ? "html" as const : "markdown" as const };
            // `fresh` skips the cache by definition: always egress, so never here.
            if (mode.fresh) throw new Denied("fetch({ fresh }) is a live fetch — it needs approval");
            let r = (cachedFetch as (u: unknown, m: typeof mode) => unknown).call(ml, url, mode);
            // Defence in depth, kept HERE rather than trusted to the host: a non-default mode is only ever
            // answered by a LIVE read of the page you are on (nothing else in those modes is cached), so any
            // other answer to one is a host bug handing back the wrong document — refused, not served.
            if (r !== undefined && (mode.credentials || mode.rendered) && !(r as { live?: unknown })?.live) r = undefined;
            if (r === undefined && worker) throw new NeedsPage(`fetch(${JSON.stringify(String(url))}) is not in the worker's cache`);
            if (r === undefined) throw new Denied(mode.credentials
                ? "fetch({ credentials }) is an authenticated fetch — it needs approval"
                : `fetch(${JSON.stringify(String(url))}) isn't cached in this mode — approve it once, then re-reads are free`);
            // A cache HIT = this survey re-read a URL you already approved (transparency). A LIVE read of the page
            // you are on reused no grant, so it is not reported as one.
            if (!(r as { live?: unknown }).live) reused?.push(String(url));
            return r;
        };
    }
    // `ml.table(src, opts)` — a whole table the survey owns (docs/spec/ML_TABLE.md). Judged by the host's source rule
    // before it reads: a page table, a pointer or a URL already in the fetch cache is free; a Sheet or an unfetched URL
    // is refused here and goes to the person. The source is resolved ONCE (`_tableSurvey`) and the read is of that
    // resolution, so a source the page shapes (an accessor answering differently each read) cannot be one kind to the
    // ask and another to the read. The worker has no page, so the member is absent there, and reaching it defers to the
    // page like any absent member. Only the three options the host reads are passed, as a fresh copy, never the
    // script's own object.
    const tableSurvey = (ml as Record<string, unknown>)["_tableSurvey"];
    if (!worker && typeof tableSurvey === "function") {
        out.table = (src: unknown, opts?: unknown): unknown => {
            const s = (tableSurvey as (src: unknown) => { asks: string | null; read: (o: object) => Promise<unknown> }).call(ml, src);
            if (s.asks) throw new Denied(s.asks);
            const o = opts && typeof opts === "object" ? opts as object : {};
            const own = (k: string): unknown => Object.getOwnPropertyDescriptor(o, k)?.value;
            return s.read({ raw: own("raw") === true, ...(typeof own("delimiter") === "string" ? { delimiter: own("delimiter") as string } : {}), ...(typeof own("header") === "boolean" ? { header: own("header") as boolean } : {}) });
        };
    }
    // `ml.pipe(text, stages)` — the `grep | head` line scanner, which models reach for constantly, often in place of
    // the JS they would otherwise have to write (`ml.pipe(JSON.stringify(cfg, null, 1), "grep -iE 'model|approve' |
    // head 40")`). Pure: no I/O, no DOM, no tokens. Free here on three conditions the host enforces through `limits`,
    // because one pipe is one host call the step budget cannot otherwise see:
    //   - every regex it is about to compile passes `riskyRegex` (V8 has no match timeout, and `grep -E` and `sed`
    //     compile what the model wrote), else the survey goes to the human;
    //   - each stage is charged its input at PIPE_CHARS_PER_STEP, so a pipe inside a `.map` costs what it does;
    //   - no stage may produce more than MAX_STRING characters, and the two that grow by more than a constant factor
    //     (`sed`, and JSON pretty-printing, which is quadratic in depth) are refused BEFORE they build it.
    // The SOURCE is unwrapped HERE, from own data properties only: handing the host an arbitrary object would let
    // it read a getter, and on the page a getter is the page's code. A third argument from the script is never
    // forwarded, so a script cannot pass its own (absent) limits.
    const pipeLimits = (of: string): PipeLimits => ({
        onPattern: (src: string) => {
            const why = riskyRegex(src);
            if (why) throw new Denied(`${of}: the pattern ${JSON.stringify(src)} has ${why}, which can run for hours on one line — it needs approval`);
        },
        charge: (chars: number) => meter?.charge(Math.ceil(chars / PIPE_CHARS_PER_STEP)),
        ...(meter ? { steps: (n: number) => meter.charge(n) } : {}),
        maxChars: MAX_STRING,
        tooLarge: (_msg: string, stage: string): never => { throw new ResourceStop("string", { stage }); },
    });
    const hostPipe = (ml as Record<string, unknown>)["pipe"];
    if (typeof hostPipe === "function") {
        const own = (o: object, k: string): unknown => Object.getOwnPropertyDescriptor(o, k)?.value;
        out.pipe = (source: unknown, stages?: unknown): unknown => {
            let text: unknown = source;
            if (source !== null && typeof source === "object" && (Array.isArray(source) || isWritableTarget(source))) {
                const md = own(source, "markdown"), tx = own(source, "text");
                if (typeof md === "string" || typeof tx === "string") text = typeof md === "string" ? md : tx;
            }
            if (typeof text !== "string") {
                const got = text === null ? "null" : Array.isArray(text) ? "an array" : typeof text === "object" ? "an object" : typeof text;
                throw new Error(`ml.pipe needs a string (or a fetch result), got ${got}. For an object, JSON.stringify it first — the \`.path\`/keys/schema stages then read it.`);
            }
            if (stages != null && typeof stages !== "string" && !(Array.isArray(stages) && stages.every(x => typeof x === "string")))
                throw new Error("ml.pipe's stages are a string (\"grep x | head 5\") or an array of strings, one stage each.");
            return (hostPipe as (...a: unknown[]) => unknown).call(ml, text, Array.isArray(stages) ? [...stages] : stages, pipeLimits("ml.pipe"));
        };
    }
    // `ml.jsonPath(value, expr, { paths })` — RFC 9535 JSONPath over JSON data (json-path.ts): no eval, its own parser.
    // Free here under the same three bounds as the pipe, and for the same reason (one host call, work the step count
    // cannot otherwise see, over an expression the model wrote): every node it visits is CHARGED to the step budget
    // (`$..[?@..x]` is quadratic), every `match()`/`search()` pattern passes `riskyRegex` before it is compiled, and only
    // a sanitized `{ paths }` is forwarded, never the script's own object. It reads members as DATA, so a getter on a
    // page object is refused, not run, and a cycle is an error, not a hang.
    const hostJsonPath = (ml as Record<string, unknown>)["jsonPath"];
    if (typeof hostJsonPath === "function") {
        out.jsonPath = (source: unknown, expr: unknown, opts?: unknown): unknown => {
            if (typeof expr !== "string") throw new Error('ml.jsonPath takes an expression string as its second argument, such as "$..id"');
            const paths = !!(opts && typeof opts === "object" && Object.getOwnPropertyDescriptor(opts, "paths")?.value === true);
            return (hostJsonPath as (...a: unknown[]) => unknown).call(ml, source, expr, { paths }, {
                charge: (n: number) => meter?.charge(n),
                ...(meter ? { steps: (n: number) => meter.charge(n) } : {}),
                onPattern: (src: string) => {
                    const why = riskyRegex(src);
                    if (why) throw new Denied(`ml.jsonPath: the pattern ${JSON.stringify(src)} has ${why}, which can run for hours on one value — it needs approval`);
                },
            });
        };
    }
    // `ml.embed(text | texts)` — the ONE survey member that makes a live model call: the configured embedding model,
    // nothing else, so a survey can find WHERE a long text talks about something (embed its pages, rank them against
    // a query) without a prompt. Free on four conditions, because a call is a round trip to the embedding server
    // whose time the step budget cannot see:
    //   - only the configured model: any second argument (`{ model }`) goes to the person;
    //   - the inputs are read as DATA here: a string, a String object, or an array of them, copied out of own
    //     indexed data properties, so a getter on a page array never runs; anything else is a TypeError the
    //     survey can catch;
    //   - each call is charged the interpreter's own work, its inputs scanned (a vector costs a step an element read,
    //     and `dot`/`rank` are charged their dimensions);
    //   - the server's work is capped per survey: EMBED_SURVEY_CHARS characters and EMBED_SURVEY_CALLS calls in all,
    //     EMBED_CALL_INPUTS strings a call; past any of them the survey goes to the person, who sees the code.
    // A survey that embeds and then falls out of dialect has spent that time, but changed nothing anyone else reads:
    // the vectors were the survey's own, and the approved run that replaces it embeds again.
    // A PAGE member: in the worker it is absent whatever the host has, so a worker survey defers to the page, and a
    // facade built with no meter (the Python wire's, sw-ml-wire.ts) never makes a live call, since nothing would charge it.
    const hostEmbed = (ml as Record<string, unknown>)["embed"];
    if (typeof hostEmbed === "function" && !worker && meter) {
        let chars = 0, calls = 0;
        // A String OBJECT is told by BRAND (`isStringObject`), never by the tag: reading it runs the getter a page can set.
        const textOf = (x: unknown): string | null =>
            typeof x === "string" ? x : x !== null && typeof x === "object" && isStringObject(x) ? String.prototype.valueOf.call(x) : null;
        out.embed = (input: unknown, opts?: unknown): unknown => {
            if (opts !== undefined) throw new Denied("ml.embed with options (a { model }) chooses what runs; in a survey only the configured embedding model does, so it needs approval");
            const many = Array.isArray(input);
            let texts: string[];
            if (many) {
                const arr = input as unknown[];
                const n = Object.getOwnPropertyDescriptor(arr, "length")?.value;
                if (typeof n !== "number" || n > EMBED_CALL_INPUTS) throw new NotInDialect(`ml.embed of more than ${EMBED_CALL_INPUTS.toLocaleString("en-US")} strings in one call, which is too much to embed without asking`);
                texts = [];
                for (let i = 0; i < n; i++) {
                    const t = textOf(Object.getOwnPropertyDescriptor(arr, i)?.value);
                    if (t === null) throw new TypeError(`ml.embed takes a string or an array of strings; item ${i} is not a string`);
                    texts.push(t);
                }
            } else {
                const t = textOf(input);
                if (t === null) throw new TypeError("ml.embed takes a string or an array of strings");
                texts = [t];
            }
            const size = texts.reduce((a, t) => a + t.length, 0);
            if (++calls > EMBED_SURVEY_CALLS) throw new NotInDialect(`more than ${EMBED_SURVEY_CALLS} ml.embed calls in one survey, which is too much to embed without asking; pass an array to embed many strings in one call`);
            if ((chars += size) > EMBED_SURVEY_CHARS) throw new NotInDialect(`ml.embed of over ${EMBED_SURVEY_CHARS.toLocaleString("en-US")} characters in one survey, which is too much to embed without asking`);
            meter?.charge(Math.ceil(size / HOST_SCAN_CHARS_PER_STEP));
            // A fresh array of the copied strings, never the script's own, and no options: the configured model. What
            // it builds (a unit vector a string) is bounded by EMBED_CALL_INPUTS; reading one costs a step an element.
            return (hostEmbed as (i: unknown) => unknown).call(ml, many ? texts : texts[0]);
        };
    }
    // `ml.sh` — run a program, or read what one printed. The worker's survey only: the host's `sh` is the worker's own call
    // (sw-shell-call.ts), which judges EACH call at the time it is made (a policy or the built-in default lets it run, no
    // opinion raises a nested ask the script waits on, a deny throws), so the script's being free says nothing about what its
    // calls are allowed to do. Rebuilt here from the two names and called with a plain copy of the arguments, never the
    // script's own objects; `put` is not on it. Dispatched by IDENTITY (`onSh` in evaluator.ts), like `ml.answer`.
    const hostSh = (ml as Record<string, unknown>)["sh"];
    if (worker && hostSh && typeof hostSh === "object") {
        const sh: Record<string, unknown> = Object.create(null);
        for (const name of SH_READONLY_METHODS) {
            const fn = (hostSh as Record<string, unknown>)[name];
            if (typeof fn === "function") sh[name] = (...args: unknown[]): unknown => (fn as (...a: unknown[]) => unknown).apply(hostSh, args.slice(0, 2).map((x) => x === undefined ? undefined : plainCopy(x)));
        }
        if (Object.keys(sh).length) out.sh = Object.freeze(sh);
    }
    // `ml.tasks.tail` — a task's output so far, as the worker's own call answers it (sw-ml-tasks.ts): scoped to this run, scrubbed,
    // and writing nothing, so a script that falls out of the dialect after one can be run again. Charged before the call.
    const hostTail = ((ml as Record<string, unknown>)["tasks"] as Record<string, unknown> | undefined)?.tail;
    if (worker && typeof hostTail === "function") {
        const tasks: Record<string, unknown> = Object.create(null);
        tasks.tail = (...args: unknown[]): unknown => {
            meter?.charge(TASK_TAIL_STEPS);
            return (hostTail as (...a: unknown[]) => unknown)(...args.slice(0, 3).map((x) => x === undefined ? undefined : plainCopy(x, 0, "ml.tasks")));
        };
        for (const name of TASKS_ASKING) tasks[name] = (): never => { throw tasksAsks(name); };
        out.tasks = Object.freeze(tasks);
    }
    // `ml.vars` — the run's kept values, over the worker's buffer for this script (sw-vars-door.ts `surveyVars`). The host gets a
    // plain copy in the ml wire's form, never the script's own objects, with the size charged as it is copied and the call's own
    // price before anything is read. A pipe meets the same limits as `ml.pipe`. Dispatched by IDENTITY (`onVars` in evaluator.ts).
    const hostVars = (ml as Record<string, unknown>)["vars"];
    if (worker && typeof hostVars === "function") {
        const vars: Record<string, unknown> = Object.create(null);
        for (const name of VARS_CALLS) vars[name] = (...args: unknown[]): unknown => {
            meter?.charge(VARS_CALL_STEPS);
            const plain = args.slice(0, name === "set" ? 1 : 2).map((x) => x === undefined ? null : plainCopy(x, 0, "ml.vars"));
            if (name === "set" && args.length > 1) plain.push(varToWire(args[1], (chars) => meter?.charge(Math.ceil(chars / HOST_CHARS_PER_STEP))));
            return (hostVars as (call: VarsCallName, a: unknown[], l: PipeLimits) => unknown)(name, plain, pipeLimits("ml.vars.get"));
        };
        out.vars = Object.freeze(vars);
    }
    // `ml.fs` — the run's own files, read through the reader an approved exec reads them through (sw-fs-survey.ts `surveyFs`). The host gets
    // plain copies, and what it answers is rebuilt as data. The host charges each request before it is sent. Dispatched by IDENTITY
    // (`onFs` in evaluator.ts).
    const hostFs = (ml as Record<string, unknown>)["fs"];
    if (worker && typeof hostFs === "function") {
        const host = (hostFs as SurveyFsHost)((steps) => meter?.charge(steps));
        const fs: Record<string, unknown> = Object.create(null);
        for (const name of Object.keys(host)) if (typeof host[name] === "function" && !FS_READONLY_METHODS.has(name)) fs[name] = (): never => { throw fsAsks(name); };
        for (const name of FS_READONLY_METHODS) fs[name] = (...args: unknown[]): unknown => {
            const [path, opts] = args.slice(0, 2).map((x) => x === undefined ? undefined : plainCopy(x, 0, "ml.fs"));
            const o = (opts !== null && typeof opts === "object" ? opts : {}) as Record<string, unknown>;
            if (typeof path === "string") {
                const { root } = resolveFsPath(path);
                const asking = root === "/" ? o.recursive ? ML_FS_ROOTS.find((r) => !FS_READONLY_ROOTS.has(r)) : undefined : root !== null && !FS_READONLY_ROOTS.has(root) ? root : undefined;
                if (asking !== undefined) throw fsAsks(`${name} under /${asking}`, name);
            }
            if (name === "readFile") {
                if (o.flag !== undefined && o.flag !== null && o.flag !== "r") throw fsAsks(`${name} with a flag other than "r"`, name);
                const enc = typeof opts === "string" ? opts : o.encoding;
                if (enc === undefined || enc === null || enc === "buffer") throw fsAsks(`${name} without a text encoding, which answers bytes,`, name);
            }
            if (name === "statfs" && o.bigint) throw fsAsks(`${name} with bigint`, name);
            return (host[name] as (...a: unknown[]) => Promise<unknown>)(path, opts).then((r) => {
                // Text longer than the bytes it was read from, which were charged at the open. The encoding is the one the read decoded by,
                // whatever its spelling.
                const enc = name === "readFile" && typeof r === "string" ? encodingOf(opts) : null;
                if (enc === "hex" || enc === "base64") meter?.charge(Math.ceil((r as string).length / HOST_CHARS_PER_STEP));
                if (name === "stat" || name === "lstat") return fsNode(r);
                return Array.isArray(r) ? r.map((e) => typeof e === "string" ? e : fsNode(e)) : r;
            });
        };
        fs.constants = Object.freeze({ ...(host.constants as object) });
        Object.defineProperty(fs, "promises", { value: fs });
        out.fs = Object.freeze(fs);
    }
    // `ml.view.compile` — compile a view against an output of this run (sw-view-exec.ts). It gives a survey nothing it could
    // not read itself, and leaves nothing: a view is recorded on the step only when the survey is answered. The call is
    // read by the function an approved exec's world reads it with, so the host gets strings alone. Counted and charged
    // before it runs. Dispatched by IDENTITY (`onView` in evaluator.ts), like `ml.sh`.
    const hostView = (ml as Record<string, unknown>)["view"] as SurveyViewHost | undefined;
    if (worker && hostView && typeof hostView === "object" && typeof hostView.compile === "function") {
        let calls = 0;
        const view: Record<string, unknown> = Object.create(null);
        view.compile = (template: unknown, data?: unknown, opts?: unknown): unknown => {
            if (++calls > VIEW_SURVEY_CALLS) throw new NotInDialect(`more than ${VIEW_SURVEY_CALLS} ml.view.compile calls in one script, which is too many to run without asking`, { name: "ml.view.compile" });
            const call = viewCallArgs(template, data, opts);
            meter?.charge(viewCallSteps(call, hostView));
            const asked = hostView.compile(call);
            // A refusal is told to the host too, so the exec's result can say it when the script never awaits the call.
            asked.catch(() => {});
            const r = "refused" in call ? Promise.reject(new TypeError(hostView.refusals[call.refused])) : asked;
            r.catch(() => {});
            return Object.defineProperty(r, "toJSON", { value: () => hostView.notAwaited });
        };
        out.view = Object.freeze(view);
    }
    // `ml.answer` — the run's curated answer set (a curate-only facade: add/remove/clear/dump/length, built by
    // the CALLER via makeAnswerFacade so this interpreter stays dependency-free + DOM-free). Mutating your OWN
    // user-facing answer is a safe terminating operation (the dialect already builds + mutates script-local
    // arrays/Sets), so it's free here — the FIRST mutating facade member. It grants nothing: the facade exposes
    // no nodes/media, and the page can already call ml.answer from its own console.
    // The answer set holds the PAGE's elements, so it is a page member.
    if (answerFacade && typeof answerFacade === "object" && !worker) out.answer = answerFacade;
    return Object.keys(out).length ? out : null;
}
