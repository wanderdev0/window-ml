// result-marks.ts — which admitted call of the read-only dialect hands back a container it has just BUILT, so that its result is the script's own to write.
//
// The dialect writes only to what the script built. A literal and an instance are the script's; the result of a host
// method is the script's only when that method builds a new container. A method that hands back something that already
// existed (an element of an array, a value held in a Map, an argument) says nothing about who made it, so its result
// keeps the mark it had. Every admitted call is in exactly ONE of the two tables below, by receiver kind, and a test
// walks the whitelists to fail for a name in neither or in both. A name in neither is not marked: a write to its result
// is put to the person.
//
// Ten kinds here are not receivers of `kindOf`: `ml`, `answer`, `sh`, `tasks`, `vars`, `fs`, `view` and `effects` are the facades, told by identity,
// `new` is the constructors and `call` the bare roots.

/** Whether one admitted call built what it returned: always, or judged from its arguments and its result. */
type Built = true | ((args: readonly unknown[], out: unknown) => boolean);
const built = (...names: string[]): Record<string, Built> => Object.fromEntries(names.map((n) => [n, true as const]));
/** The admitted calls, by receiver kind, whose result is a NEW container and so the script's own to write (its outer
 *  container only: what is in it keeps the mark it had). */
export const BUILDS: Readonly<Record<string, Readonly<Record<string, Built>>>> = {
    array: built("map", "filter", "slice", "concat", "flat", "flatMap", "splice", "toSorted", "keys", "values", "entries"),
    string: built("split", "match", "matchAll"),
    regexp: built("exec"),
    set: built("keys", "values", "entries"),
    map: built("keys", "values", "entries"),
    element: built("querySelectorAll", "getElementsByClassName", "getElementsByTagName", "getElementsByName", "getAttributeNames"),
    document: built("querySelectorAll", "getElementsByClassName", "getElementsByTagName", "getElementsByName"),
    collection: built("keys", "values", "entries"),
    tokenlist: built("keys", "values", "entries"),
    table: built("col", "select", "records", "head", "copy"),
    embedding: built("rank"),
    // With a reviver the root is whatever the reviver returned for it, which may be any value the script could read.
    JSON: { parse: (args) => typeof args[1] !== "function" },
    ObjectCtor: built("keys", "values", "entries", "fromEntries", "groupBy"),
    ArrayCtor: built("from", "of"),
    ml: built("queryAll", "range", "a11y", "jsonPath", "models", "serverTools", "capabilities", "config", "ps", "info", "settings", "embed", "table"),
    answer: built("dump"),
    vars: built("get", "keys"),
    fs: built("readdir", "statfs"),
    new: {
        ...built("Set", "Map", "WeakSet", "WeakMap", "Array", "Date", "RegExp", "Number", "String", "Boolean", "Error"),
        // `new Object(o)` is `o` itself when `o` is an object.
        Object: (args, out) => !args.includes(out),
    },
};

const PRIMITIVE = "a primitive or nothing";
const HELD = "an element the receiver already held";
const RECEIVER = "the receiver itself, which had to be the script's own to be called so";
const NODE = "a DOM object of the page";
const kept = (why: string, ...names: string[]): Record<string, string> => Object.fromEntries(names.map((n) => [n, why]));
const keeps = (...o: Record<string, string>[]): Record<string, string> => Object.assign(Object.create(null), ...o);
/** The admitted calls whose result keeps the mark it had, each with what it is instead of a new container. */
export const KEEPS_MARK: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    "*": keeps(kept("what the callback returned", "then"), kept(PRIMITIVE, "toString")),
    array: keeps(kept(HELD, "at", "find", "findLast", "pop", "shift"), kept("what the callback returned, or an element", "reduce", "reduceRight"),
        kept(RECEIVER, "sort", "reverse", "fill"),
        kept(PRIMITIVE, "forEach", "findIndex", "findLastIndex", "some", "every", "includes", "indexOf", "lastIndexOf", "join", "push", "unshift")),
    string: kept(PRIMITIVE, "substring", "substr", "toLowerCase", "toUpperCase", "trim", "trimStart", "trimEnd", "startsWith", "endsWith",
        "replace", "replaceAll", "padStart", "padEnd", "repeat", "charAt", "charCodeAt", "codePointAt", "normalize", "localeCompare",
        "search", "includes", "indexOf", "lastIndexOf", "slice", "concat", "at"),
    number: kept(PRIMITIVE, "toFixed", "toPrecision", "toLocaleString"),
    date: kept(PRIMITIVE, "getTime", "valueOf", "getTimezoneOffset", "toISOString", "toJSON", "toString", "toDateString", "toTimeString",
        "toUTCString", "toLocaleString", "toLocaleDateString", "toLocaleTimeString",
        "getFullYear", "getMonth", "getDate", "getDay", "getHours", "getMinutes", "getSeconds", "getMilliseconds",
        "getUTCFullYear", "getUTCMonth", "getUTCDate", "getUTCDay", "getUTCHours", "getUTCMinutes", "getUTCSeconds", "getUTCMilliseconds"),
    regexp: kept(PRIMITIVE, "test"),
    set: keeps(kept(RECEIVER, "add"), kept(PRIMITIVE, "has", "delete", "clear", "forEach")),
    map: keeps(kept("a value the map already held", "get"), kept(RECEIVER, "set"), kept(PRIMITIVE, "has", "delete", "clear", "forEach")),
    element: keeps(kept(NODE, "querySelector", "closest", "getBoundingClientRect", "getRootNode"), kept(PRIMITIVE, "matches", "getAttribute", "hasAttribute", "contains")),
    document: keeps(kept(NODE, "querySelector", "getElementById", "getRootNode"), kept(PRIMITIVE, "contains")),
    collection: keeps(kept(HELD, "item", "at"), kept(PRIMITIVE, "forEach")),
    tokenlist: kept(PRIMITIVE, "contains", "item", "forEach"),
    style: kept(PRIMITIVE, "getPropertyValue", "getPropertyPriority", "item"),
    console: kept(PRIMITIVE, "log", "info", "warn", "error", "debug"),
    embedding: kept(PRIMITIVE, "dot"),
    Math: kept(PRIMITIVE, "max", "min", "floor", "ceil", "round", "abs", "pow", "sqrt", "sign", "trunc"),
    JSON: kept(PRIMITIVE, "stringify"),
    ObjectCtor: kept("its first argument, which had to be the script's own to be written", "assign"),
    ArrayCtor: kept(PRIMITIVE, "isArray"),
    PromiseCtor: kept("a promise", "all", "allSettled"),
    DateCtor: kept(PRIMITIVE, "now", "parse", "UTC"),
    NumberCtor: kept(PRIMITIVE, "isNaN", "isFinite", "isInteger", "isSafeInteger", "parseFloat", "parseInt"),
    ml: keeps(kept(PRIMITIVE, "getModel", "schema", "pipe"), kept("a stored value, read-only or of a class no write lands on", "dereference"),
        kept("the read the cache holds, which later reads share", "fetch")),
    answer: kept(PRIMITIVE, "add", "remove", "clear"),
    sh: kept("a promise of the worker's answer", "run", "read"),
    tasks: kept("a promise of the worker's answer", "tail"),
    vars: kept("a promise of nothing", "set", "delete"),
    fs: keeps(kept(PRIMITIVE, "readFile", "access", "realpath"), kept("frozen data the facade made", "stat", "lstat")),
    fsnode: kept(PRIMITIVE, "isFile", "isDirectory", "isSymbolicLink", "isBlockDevice", "isCharacterDevice", "isFIFO", "isSocket"),
    view: kept("a promise of the worker's answer", "compile"),
    effects: kept(PRIMITIVE, "has", "uses"),
    call: keeps(kept(PRIMITIVE, "String", "Number", "Boolean", "parseInt", "parseFloat", "isNaN", "isFinite"), kept(NODE, "getComputedStyle"),
        kept("a new array, left unmarked: `[]` and `new Array(n)` are the forms a script writes to", "Array")),
};

/** Did this admitted call BUILD what it returned? False for a name in no table, so a write to its result asks. */
export function buildsResult(kind: string | null, name: string, args: readonly unknown[], out: unknown): boolean {
    const row = kind !== null && Object.hasOwn(BUILDS, kind) ? BUILDS[kind] : undefined;
    const b = row !== undefined && Object.hasOwn(row, name) ? row[name] : undefined;
    return b === true || (typeof b === "function" && b(args, out));
}
