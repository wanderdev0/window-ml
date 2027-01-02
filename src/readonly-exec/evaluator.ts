// evaluator.ts — the read-only exec dialect's mediated evaluator (a generator over the AST) and the two drivers that
// run it: `runAsync` awaits each yield, `runSync` serves the callbacks a host method invokes synchronously.

import { dateConversion, dateLacks, dateLookup, dateMs, dateOperator, newPolicyDate } from "./policy-date";
import { buildCopy, type NameCopy } from "./name-copy";
import type { CurrentSnapshot } from "../agent/current-context";
import { CURRENT_READ_ONLY, currentWriteText } from "../agent/current-read-only";   // imports nothing
import { isEmbedding } from "../ml/embedding";   // by brand, as a table is; embedding.ts imports nothing
import { isTable, isStoredTable, isFrozenTablePart, isEditableTable, READ_ONLY_TABLE } from "../table/table-brand";   // a table facade is recognised by BRAND, and the brand module is itself dependency-free
import { NotInDialect, ResourceStop, Stopped, MAX_STRING, MAX_COLLECTION, Denied, riskyRegex, MAX_STORED_CELLS, STEP_BUDGET, NeedsPage, MAX_CALL_DEPTH, HOST_CHARS_PER_STEP, HOST_HASH_ELEMENTS_PER_STEP, HOST_NAMED_ELEMENTS_PER_STEP, HOST_PRINT_CHARS_PER_STEP, HOST_SCAN_CHARS_PER_STEP, FIXED_SLICE_FREE_CHARS, HOST_SCAN_ELEMENTS_PER_STEP, HOST_COPY_ELEMENTS_PER_STEP, EXPANDED_PARTS_PER_STEP, MAX_EXPANDED, MAX_EXPANDED_CHARS } from "./limits";
import { Node } from "./read-script";
import { regexSteps } from "./regex-cost";
import { buildsResult } from "./result-marks";
import type { WaitClock } from "./wait-clock";
import { replaceSize, replaceWorstCase } from "./replace-size";
import { isSet, isMap, isError, isStringObject, isRegExpObject, regexKeepsPlace, iteratorPlace, listPlace, matchAllOf, type IteratorPlace, walksByIntrinsic, arrayConvertsByIntrinsics, boxWritesByIntrinsics, READS_FIELDS, isWritableTarget, ReadonlyRealm, DENIED_PROPS, isDomCollection, tokenListBrand, SAFE_CONSTRUCTORS, ANSWER_METHODS, SH_READONLY_METHODS, TASKS_READONLY_METHODS, VIEW_READONLY_METHODS, VARS_READONLY_METHODS, FS_READONLY_METHODS, fsAsks, tasksAsks, methodAllowed, kindOf, MUTATING_METHODS, CALLABLE_ROOTS, INTRINSIC_CALLBACKS, INTRINSIC_ROOTS, COERCING_CALLBACKS, convertingArgs, ROOT_CONVERTS, CTOR_CONVERTS, CTOR_ITERABLES, convertsByIntrinsics, argWrites, isBoxedPrimitive } from "./policy";
import { PrintSwap, abridgeRow, asIs, diffSwap, jsonPathKey } from "./print";

/** Per-frame set of names declared `const`, kept off the frame's own enumerable keys. */
const CONSTS = Symbol("consts");

const RETURN = Symbol("return");   // sentinel wrapper for a `return` value
/** What a statement answers when a `break` or a `continue` ran in it: these two objects, never a value a script holds. */
const BREAK = Object.freeze({ [Symbol("break")]: true }), CONTINUE = Object.freeze({ [Symbol("continue")]: true });   // state: fixed

// Sentinel: an optional chain (`a?.b.c()`) short-circuited. It propagates through the rest of the chain
// (evalChain/readMember/evalCall) and is unwrapped to `undefined` the moment the chain result is CONSUMED
// (the `eval` dispatch for Member/Call), so it never leaks into arithmetic, args, or comparisons.
const SHORT = Symbol("optional-short-circuit");

// Inert stand-in returned when code reads a method as a value (existence guards).
// Truthy + typeof "function", but calling it throws → the real method never leaks.
const METHOD_REF = function (): never { throw new NotInDialect("a method reference cannot be called indirectly"); };

/** A guard signal: what a script's `try`/`catch`/`finally` can never swallow, because it ends the attempt rather than
 *  being a fault of the script (a refusal, a denial, or running out of steps). */
const isGuard = (e: unknown): e is NotInDialect | Denied | ResourceStop => e instanceof NotInDialect || e instanceof Denied || e instanceof ResourceStop;

/** Why a BigInt asks at a bit operator: what its `<<` builds grows with the right side. */
const BIGINT_BITS = "a BigInt operand of a bit operator is not supported";   // state: fixed

/** Did a statement END the construct around it? A `return`, a `break` or a `continue`: a block passes each
 *  outward, and the loop or `switch` around it takes the `break` or `continue` that is its own. */
const completed = (v: unknown): boolean => v === BREAK || v === CONTINUE || v !== null && typeof v === "object" && RETURN in (v as object);

// An evaluation in progress: `yield` a value to have the driver await it.
type Ev<T = unknown> = Generator<unknown, T, unknown>;

// WHAT A HOST CALL IS CHARGED, beyond its one step (limits.ts, HOST_CHARS_PER_STEP and the rest). A step is a fair unit
// only if no step does unbounded work, and a host method on a long string or a large array does work proportional to
// it, so a loop of them outran the budget by hours.

/** String methods that read a fixed slice, whatever the receiver's length: free up to FIXED_SLICE_FREE_CHARS. */
const FIXED_SLICE_STRING = new Set(["charAt", "charCodeAt", "codePointAt", "at", "slice", "substring", "substr", "startsWith", "endsWith"]);

/** String methods that run a regex when handed one (regex-cost.ts prices the search). */
const REGEX_STRING = new Set(["match", "matchAll", "search", "replace", "replaceAll", "split"]);

/** The String methods that move the `lastIndex` of a `g` or `y` pattern. The other three leave it as it was. */
const MOVES_PATTERN = new Set(["match", "replace", "replaceAll"]);

/** The String methods that also COMPILE a pattern handed as anything other than a RegExp. */
const COMPILES_PATTERN = new Set(["match", "matchAll", "search"]);

/** Refuse a replace before it builds a result over {@link MAX_STRING}. The count stops once past it, so the message
 *  names the limit, not a size the replace would not have stopped at. */
function tooMuchReplaced(): never {
    throw new ResourceStop("string");
}

/** String methods that only scan, hash or compare (HOST_SCAN_CHARS_PER_STEP); every other one builds (HOST_CHARS_PER_STEP). */
const SCANNING_STRING = new Set(["includes", "indexOf", "lastIndexOf", "search", "localeCompare", "normalize", "trim", "trimStart", "trimEnd", "test"]);

/** Methods that STORE their arguments or compare them by identity, never expand them: their arguments are not walked
 *  (an accumulator handed to `push` would otherwise be walked whole on every call). `includes`/`indexOf`/`lastIndexOf`
 *  on an array compare by SameValue, which never coerces. On a string they coerce, so a string receiver walks its
 *  arguments regardless. A string argument of a KEYED one is hashed, which is charged (KEYED). */
const STORES = new Set(["push", "unshift", "add", "set", "has", "get", "delete", "includes", "indexOf", "lastIndexOf", "fill", "splice", "then", "isArray", "item"]);

/** The stores that hash a key: a long string key is charged its length. */
const KEYED = new Set(["add", "set", "has", "get", "delete"]);

/** Calls that read their arguments ONE level deep and coerce nothing: `Object.keys(o)` lists o's own keys,
 *  `Array.from(x)`/`new Set(x)`/`Object.groupBy(x, f)` iterate x, `concat` spreads an array argument once, `Promise.all` awaits each element.
 *  None calls `toString` on what it finds, so a shared-part array inside costs nothing here: it is walked when something
 *  expands it. Their arguments are charged their top level ({@link oneLevelRate}), not walked whole.
 *  `Object.fromEntries` is NOT one: it coerces every key. */
const ONE_LEVEL = new Set(["keys", "values", "entries", "assign", "from", "of", "concat", "all", "allSettled", "groupBy"]);

/** Constructors that store or iterate their arguments one level; the rest (`Date`, `String`, `Error`…) coerce them. */
const ONE_LEVEL_CTORS = new Set(["Set", "Map", "WeakSet", "WeakMap", "Array", "Object"]);

/** The {@link ONE_LEVEL} calls that list their argument's OWN NAMES, whatever kind of object it is: a string's or a typed
 *  array's indexes, and the names put on a Set, a Date or a function. */
const LISTS_NAMES = new Set(["keys", "values", "entries", "assign"]);

/** Elements of `v` that cost one step when a {@link ONE_LEVEL} call or constructor reads it: what the host does for each
 *  is a copy, a hash, or a read by name, and those differ by a factor of twenty. */
function oneLevelRate(key: string, v: unknown): number {
    // Each name is listed and then read or written, or gets a promise and a result object of its own.
    if (key === "assign" || key === "values" || key === "entries" || key === "allSettled") return HOST_NAMED_ELEMENTS_PER_STEP / 2;
    if (key === "keys" || key === "all" || key === "groupBy") return HOST_NAMED_ELEMENTS_PER_STEP;
    if ((key === "Set" || key === "WeakSet") && isMap(v)) return HOST_NAMED_ELEMENTS_PER_STEP;   // a pair array is built for each entry, then hashed
    if (key === "Set" || key === "Map" || key === "WeakSet" || key === "WeakMap" || (key === "from" && isMap(v))) return HOST_HASH_ELEMENTS_PER_STEP;
    return HOST_COPY_ELEMENTS_PER_STEP;
}

const TYPED_PROTO = Object.getPrototypeOf(Uint8Array.prototype);
const typedName = Object.getOwnPropertyDescriptor(TYPED_PROTO, Symbol.toStringTag)!.get!, typedCount = Object.getOwnPropertyDescriptor(TYPED_PROTO, "length")!.get!;
/** How many elements a typed array of any kind or realm has, read by the host's own getter, never by a name a page can
 *  shadow. 0 for anything else, an ArrayBuffer and a DataView included: they have no elements a host call lists. */
const typedLength = (o: object): number => typedName.call(o) === undefined ? 0 : typedCount.call(o) as number;

/** One-level calls that keep a string argument WHOLE; every other one takes it apart, a character an element. */
const KEEPS_TEXT = new Set(["of", "concat", "Array", "Object", "WeakSet", "WeakMap"]);

/** Array methods that scan the receiver's top level with no callback to tick per element. */
const ARRAY_SCANS = new Set(["indexOf", "lastIndexOf", "includes"]);

/** Array methods that move or overwrite the receiver in place. (`slice`/`concat` build a new array, charged by its size.) */
const ARRAY_MOVES = new Set(["reverse", "fill", "shift", "unshift", "splice"]);

/** Array methods that EXPAND the receiver: they read it whole, every nested array included (`join` and a default
 *  `sort` coerce each element, and coercing an array is `join` again). */
const ARRAY_EXPANDS = new Set(["join", "toString", "sort", "toSorted", "flat", "flatMap"]);

/** Host calls that COERCE what a script arrow they call returns: a comparator's result is ToNumber'd, a replacer's
 *  ToString'd, a stringify replacer's serialised. A callback's return is walked for these, since the walk of the
 *  arguments cannot see it. (`map`, `reduce`, `Array.from` store what a callback returns, which is walked where it is
 *  later expanded.) */
const COERCES_CALLBACK = new Set(["sort", "toSorted", "replace", "replaceAll", "stringify"]);

/** `ml` members that read their arguments as DATA and charge their own work, so the dialect neither walks nor charges
 *  them: `pipe` unwraps its source from own data properties and charges each stage per character, `jsonPath` reads
 *  members as data, charges every node, and refuses a getter or a cycle; `embed` copies its strings out of own data
 *  properties, charges their characters, and hands the host only the copies (policy.ts `mlFacade`). Every other member
 *  (`range`, `dereference`, `schema`, `fetch`, `queryAll`, `a11y`, `capabilities`) may coerce or walk an argument, and
 *  the answer facade's `add` coerces with `String`. */
const DATA_MEMBERS = new Set(["pipe", "jsonPath", "embed"]);

/** Marks, on the walk's stack, that the container below it is being left. */
const LEAVE = Symbol("leave");
/** What `writesAsData` remembers of the prototypes it has read, for one walk. */
const boxProtos = () => ({ string: new Map<object | null, boolean>(), number: new Map<object | null, boolean>() });
/** Whether `JSON.stringify` takes `r` as a replacer: a function or a list of names. It ignores anything else. */
const replaces = (r: unknown): boolean => typeof r === "function" || Array.isArray(r);
/** How many characters `JSON.stringify` indents a level by for its third argument: ten at most, which an object is taken for. */
const indentOf = (s: unknown): number => typeof s === "number" ? Math.max(0, Math.min(10, Math.trunc(s) || 0))
    : typeof s === "string" ? Math.min(10, s.length) : s !== null && typeof s === "object" ? 10 : 0;

/** A RegExp, of any realm, by its BRAND (`isRegExpObject`): a page object can claim the tag, and reading it runs the page's getter. */
const isRegExp = (v: unknown): v is RegExp => v !== null && typeof v === "object" && isRegExpObject(v);

/** The mediated evaluator: walks the parsed AST as a generator, gating every read, call, write and allocation. */
/** The `ml.current` fields `adoptCurrent` treats specially; every other field is copied whole. */
const SPECIAL_CURRENT_FIELDS = new Set(["run", "messages", "meta", "log", "debug"]);
/** How many objects one non-special `ml.current` field may copy into a survey before the rest is cut. */
const PLAIN_COPY_NODES = 10_000;

/** One host function's row of a {@link CellMeter}: how often the script called it, and the steps charged to it. */
export interface CellMeterRow { calls: number; charged: number }

/** What a cell spent, for its recorded facts (docs/spec/CELL_FACTS.md): the steps of its own code, each host function's
 *  row by name, and how often it called each `ml` member. `own` plus every row's `charged` is every step it spent. */
export interface CellMeter { own: number; lifted: Map<string, CellMeterRow>; wire: Map<string, number>; steps?: { used: number; budget: number } }

/** An empty {@link CellMeter}. */
export const newCellMeter = (): CellMeter => ({ own: 0, lifted: new Map(), wire: new Map() });

/** The name a host function's row is kept under: the receiver's kind (a namespace's own name for its statics) and the method. */
const hostName = (obj: unknown, key: string, isTokenList: (o: unknown) => boolean): string => `${(kindOf(obj, isTokenList) ?? "value").replace(/Ctor$/, "")}.${key}`;

/** A name an earlier exec left, as a survey is given it. */
export interface GivenName { copy: NameCopy; home: boolean; isConst: boolean }

export class Evaluator {
    /** The realm's own bound `getComputedStyle` (set by the entry point; absent in the worker), the one bare callback besides the intrinsics. */
    ownGetComputedStyle: Function | undefined;
    /** The brand test for a real DOMTokenList (`policy.ts` `tokenListBrand`), set by the entry point from the document's realm;
     *  until then, this module's realm's. It decides the `tokenlist` kind and keeps a token list out of the collections copied into Arrays. */
    isTokenList: (o: unknown) => boolean = tokenListBrand();
    /** Whether the script has read a token list: only then does {@link printable} walk a value that has no rows to abridge. */
    private readTokenList = false;
    // Arrows we created — the only functions we'll invoke directly. Keyed to their node+scope so a
    // DIRECT call (an IIFE) can be driven by the CALLER's driver (an await inside it still works),
    // while the bare wrapper a host method receives stays synchronous.
    private ourFns = new WeakMap<Function, { node: Node; scope: any }>();
    private depth = 0;
    /** The call depth of a host call in progress that coerces what its callbacks return (COERCES_CALLBACK), or -1. */
    coercingAt = -1;
    /** The method of that call: the host makes a number of what a `sort` comparator answers, and writes what a `stringify` replacer does. */
    private coercingFor = "";
    /** The call depth of an `Object.groupBy` in progress, which makes a key of what its callback returns, or -1. */
    private groupingAt = -1;
    /** The call depth at which a callback's answer is being converted ({@link answered}), or -1. */
    private answeringAt = -1;
    /** A `replace` in progress whose replacer is a script arrow: the call depth, and the characters it has built so far
     *  (the receiver's, plus what each call returned). Each return is counted before the host adds it to the result. */
    private replacing: { depth: number; chars: number } | null = null;
    // What is left of the step budget. Spent by every node evaluated and every element iterated.
    /** The source line of the statement being evaluated — reported when a script throws. */
    line = 0;
    /** The source offset of the expression a throw came out of (an identifier, a member read, a call), or -1. */
    failAt = -1;
    private fuel: number;
    /** The run is offered `ml.sh` (set by the entry point), which the budget error names as the way to run a long computation. */
    shell = false;
    /** Cells read out of STORED tables so far in this run. Each read is one host call doing work proportional to the
     *  table, which the step budget never sees, so the total has its own bound (MAX_STORED_CELLS). */
    private storedCells = 0;
    // Collections being iterated right now (a count, since loops over one collection can nest). A mutator or a
    // property write on one of these is refused: that is what keeps every loop's trip count fixed at its start.
    private iterating = new Map<object, number>();

    /** What the cell spent, per host function, for its recorded facts (docs/spec/CELL_FACTS.md). Set by a caller that asks
     *  for them, before the script runs; only written here, and no decision reads it. */
    meter: CellMeter | null = null;
    /** The host call whose row a step is charged to while the meter runs, or null while the script's own code runs (its
     *  top level, and every callback a host call runs). */
    private chargeTo: CellMeterRow | null = null;
    /** Charge work a host call does that the evaluator cannot see (a pipe's stages), against the same budget. */
    spend(n: number): void { this.tick(n); }
    private tick(n = 1): void {
        const m = this.meter;
        if (m !== null) { if (this.chargeTo !== null) this.chargeTo.charged += n; else m.own += n; }
        if ((this.fuel -= n) < 0) throw new ResourceStop("steps", { budget: this.budget, shell: this.shell });
    }
    /** The meter's row for a host function, counted as called once more, or null while no meter runs. */
    private meterRow(name: string): CellMeterRow | null {
        const m = this.meter;
        if (m === null) return null;
        let row = m.lifted.get(name);
        if (!row) m.lifted.set(name, row = { calls: 0, charged: 0 });
        row.calls++;
        return row;
    }
    /** Refuse a value one step made too big to have been cheap (see MAX_COLLECTION / MAX_STRING). */
    private sized<T>(v: T): T {
        if (typeof v === "string" ? v.length > MAX_STRING
            : Array.isArray(v) ? v.length > MAX_COLLECTION
                : (v instanceof Set || v instanceof Map) && v.size > MAX_COLLECTION)
            throw new ResourceStop(typeof v === "string" ? "string" : "collection");
        return v;
    }
    /** `Array.from` of an iterable a pattern destructures, charged its size first: a string's characters, a Set's or a
     *  Map's members. Destructuring a 10-million-character string in a loop was one step an iteration. */
    private copied(from: unknown): unknown[] {
        const val = this.walked("destructuring", from);
        const n = typeof val === "string" ? val.length / HOST_SCAN_CHARS_PER_STEP
            // A pair array is built for each entry of a Map.
            : (isSet(val) || isMap(val)) ? (val as Set<unknown>).size / (isMap(val) ? HOST_NAMED_ELEMENTS_PER_STEP : HOST_COPY_ELEMENTS_PER_STEP)
                : typeof (val as { length?: unknown }).length === "number" ? (val as { length: number }).length / HOST_COPY_ELEMENTS_PER_STEP : 0;
        this.tick(Math.floor(n));
        return Array.from(val as Iterable<unknown>);
    }
    private hold(o: unknown): void { if (o !== null && typeof o === "object") this.iterating.set(o, (this.iterating.get(o) ?? 0) + 1); }
    private release(o: unknown): void {
        if (o === null || typeof o !== "object") return;
        const n = (this.iterating.get(o) ?? 1) - 1;
        if (n > 0) this.iterating.set(o, n); else this.iterating.delete(o);
    }
    private notIterating(o: unknown, what: string): void {
        if (o === null || typeof o !== "object" || !this.iterating.has(o)) return;
        if (this.judged.includes(o)) throw new Denied(`can't ${what} a value while it is being converted to text or a number — change it before or after`);
        throw new Denied(`can't ${what} a collection while it is being iterated — build a new one instead`);
    }
    /** What {@link converts} judged and the host has not finished converting: held ({@link hold}), so that an arrow the
     *  conversion runs cannot change a value after it was judged. A stack: whoever converts notes its length before judging, and
     *  lets go of everything above that when the host is done ({@link letGo}). */
    private judged: object[] = [];
    private keepStill(o: object): void { this.hold(o); this.judged.push(o); }
    private letGo(from: number): void { while (this.judged.length > from) this.release(this.judged.pop()); }
    /** `Array(n)` / `new Array(n)` allocate n in one step, which the budget never sees: refused past the cap, and charged. */
    private allocation(name: string, args: unknown[]): void {
        if (name !== "Array" || args.length !== 1 || typeof args[0] !== "number") return;
        if (args[0] > MAX_COLLECTION) throw new ResourceStop("collection");
        if (args[0] > 0) this.tick(Math.floor(args[0] / HOST_COPY_ELEMENTS_PER_STEP));
    }
    /** A pattern given as a STRING becomes a regex inside the host call (`match`, `matchAll`, `search`, `new RegExp`),
     *  so it gets the same check a regex literal does. */
    private patternArg(p: unknown): void {
        const risk = typeof p === "string" ? riskyRegex(p) : null;
        if (risk) throw new NotInDialect(`a regex that could backtrack without end (${risk})`);
    }
    /** The text a host call coerces a pattern or a searched value to. A string, a String object or a primitive is its
     *  `String()`; anything else is refused, since the host would coerce it by running its `toString`, and an array
     *  or an object with a `toString` arrow handed `match` a backtracking pattern no check had read. */
    private regexText(v: unknown, what: string): string {
        if (v === null || typeof v !== "object" || kindOf(v, this.isTokenList) === "string") return String(v);
        throw new NotInDialect(`a regex ${what} that is not a string or a regex`);
    }
    /** The regex a host call is about to run and the text it searches, or null when it runs none: a String method
     *  handed a RegExp (or, for `match`/`matchAll`/`search`, a pattern it compiles), or a RegExp's `test`/`exec`. */
    private regexSearch(obj: unknown, key: string, args: unknown[], str: string | null): [string, string, string] | null {
        if (str !== null && REGEX_STRING.has(key)) {
            const p = args[0];
            if (isRegExp(p)) return [String(p.source), String(p.flags), str];
            if (!COMPILES_PATTERN.has(key)) return null;
            return [p === undefined ? "(?:)" : this.regexText(p, "pattern"), key === "matchAll" ? "g" : "", str];
        }
        if (isRegExp(obj) && (key === "test" || key === "exec")) return [String(obj.source), String(obj.flags), this.regexText(args[0], "search over a value")];
        return null;
    }
    /** Charge a regex search for the backtracking it can do on THIS input (regex-cost.ts), before it runs: one host
     *  call, unbounded by anything else (`/a+b/` on a long run of "a" is quadratic). Over what is left of the budget,
     *  the survey goes to the person. */
    private regexCharge(search: [string, string, string]): void {
        const [source, flags, input] = search;
        const steps = regexSteps(source, flags, input, (n) => this.tick(n), HOST_SCAN_CHARS_PER_STEP);
        if (steps > this.fuel) throw new ResourceStop("steps-left", { budget: this.budget, left: this.fuel, shell: this.shell });
        this.tick(steps);
    }
    /** Charge a `replace` or `replaceAll` for the text it BUILDS, before it builds it. The host sizes and allocates its
     *  result in one call, so the check after it (`sized`) came only once a string of up to V8's limit was in memory,
     *  and a result under {@link MAX_STRING} was charged as if it were the receiver: 300 replaces of 8.8 million
     *  characters each ran without asking. The worst case is tried first and, when it is over the limit, the replace is
     *  measured match by match (replace-size.ts: a second search, charged as the first was). A replacer arrow is
     *  counted as it returns (`replacing`). */
    private replaceCharge(str: string, key: string, args: unknown[], search: [string, string, string] | null): void {
        const [p, r] = args;
        // `replaceAll` with a RegExp that is not global throws before it does anything: let it say so itself.
        if (key === "replaceAll" && isRegExp(p) && !String(p.flags).includes("g")) return;
        if (typeof r === "function") {
            if (!this.ourFns.has(r)) throw new NotInDialect("a replacer that is not an arrow written in the script");
            return;
        }
        const text = this.replacementText(r);
        const global = key === "replaceAll" || (isRegExp(p) && String(p.flags).includes("g"));
        let size = replaceWorstCase(str.length, text, global);
        if (size > MAX_STRING) {
            const pattern = isRegExp(p) ? p as RegExp : this.regexText(p, "pattern");
            if (search) this.regexCharge(search); else this.scans(str);
            const measured = replaceSize(str, pattern, text, global, MAX_STRING);
            this.tick(Math.floor(measured.matches / HOST_COPY_ELEMENTS_PER_STEP));
            size = measured.size;
        }
        if (size > MAX_STRING) tooMuchReplaced();
        this.tick(Math.floor(Math.max(0, size) / HOST_CHARS_PER_STEP));
    }
    /** The text a host call coerces a replacement to. A string, a String object or a primitive is its `String()`; an
     *  object is refused, since the host would coerce it by running its `toString`, and the text it returns (a `$'`) is
     *  what decides the size. */
    private replacementText(v: unknown): string {
        if (v === null || typeof v !== "object" || kindOf(v, this.isTokenList) === "string") return String(v);
        throw new NotInDialect("a replacement that is not a string or a function");
    }
    /** What a replacer arrow returned for one match, counted before the host adds it to the result (`replacing`): the
     *  result so far grows by the return and loses the match it replaces. Answers what the host is given: a String object's primitive. */
    private replaced(rep: { chars: number }, answer: unknown, match: unknown): unknown {
        if (answer !== null && typeof answer === "object" && !isStringObject(answer))
            throw new NotInDialect("a replacer that returns an object, which the host would turn into text by running its toString");
        const ret = this.converts("a replacer's answer", answer);
        const len = String(ret).length;
        rep.chars += len - String(match).length;
        if (rep.chars > MAX_STRING) tooMuchReplaced();
        this.tick(Math.floor(len / HOST_CHARS_PER_STEP));
        return ret;
    }
    /** How many parts `v` expands to when walked whole, counting a part as often as a walk would visit it (so an array
     *  that shares its parts counts at its expanded size), and how many characters its strings hold. Throws past
     *  {@link MAX_EXPANDED}: that walk is what `JSON.stringify`, `flat` and every coercion of an array would do, and an
     *  array built by `d = [d, d]` forty times expands to 2^40. A cycle is not followed (stringify throws on it, and
     *  `join` prints it empty). Only arrays, plain objects, Sets and Maps are entered: anything else is one part. Iterative, so a
     *  deep value cannot overflow the stack here. `elements`: count a typed array's elements too, for a host call that
     *  is about to write each; without it a typed array is one part (the returned value, {@link checkExpands}).
     *  `serialises`: the value is about to be written as JSON, which reads the own names of EVERY kind of object, so each
     *  is entered by them. JSON.stringify throws at the first cycle, so the walk ends there too, in stringify's order. Not
     *  under a `joins` value: an array printed after that throw is joined whole (`safeStr`, print.ts), and a replacer may leave
     *  the cycle out. `gap`: how many characters stringify indents a level by, so each line costs its depth times that. */
    private expanded(v: unknown, elements = false, serialises = false, joins = false, gap = 0): { parts: number; named: number; chars: number } {
        let parts = 0, named = 0, chars = 0;
        // Stop as soon as the walk alone would spend what is left of the budget: the refusal is the same either way.
        const cap = Math.min(MAX_EXPANDED, Math.max(0, this.fuel) * EXPANDED_PARTS_PER_STEP);
        // Over what is LEFT of the budget is a `steps-left` stop; over the size a value may have at all is an `expanded` stop.
        // Both are a ResourceStop the model reads; neither asks the person.
        const overCap = (n: number): void => {
            if (n <= cap) return;
            if (cap < MAX_EXPANDED) throw new ResourceStop("steps-left", { budget: this.budget, left: this.fuel, shell: this.shell });
            throw new ResourceStop("expanded");
        };
        const onPath = new Set<object>();
        // Objects on the path that stringify may read otherwise than this walk: one with a `toJSON`, and a Set or a Map, whose
        // members it never reads. A cycle below one may never be met.
        const answersItself = new Set<object>();
        // A value, or LEAVE followed by the container being left (popped in that order).
        const stack: unknown[] = [v], boxes = boxProtos();
        while (stack.length) {
            const x = stack.pop();
            if (x === LEAVE) { const left = stack.pop() as object; onPath.delete(left); answersItself.delete(left); continue; }
            if (typeof x === "string") { chars += x.length; continue; }
            if (x === null || typeof x !== "object" || isTable(x)) continue;
            const plain = Array.isArray(x) || isWritableTarget(x), coll = !plain && (isSet(x) || isMap(x));
            if (!plain && !coll) {
                // A String object (a pointer's text) is its characters; anything else is one part, read no further.
                if (serialises) this.writesAsData(x, boxes);
                if (isStringObject(x)) { chars += String.prototype.valueOf.call(x).length; continue; }
                if (serialises && isBoxedPrimitive(x)) continue;
                const items = elements ? typedLength(x) : 0;
                parts += items;
                if (serialises) named += items;
                overCap(parts);
                if (!serialises) continue;
            }
            if (onPath.has(x)) {
                this.looped = true;
                // JSON.stringify throws here and reads nothing more. An element of a page built with a framework holds such a cycle.
                if (serialises && !joins && !answersItself.size) break;
                continue;
            }
            if (dateMs(x) !== undefined) { chars += 27; continue; }   // a policy's date: its ISO text, at most this long
            // A toJSON the SCRIPT wrote (an arrow on an object or an array it built) is called by JSON.stringify, inside
            // the dialect or in the caller's serialisation of the result, and what it returns is never walked.
            // On any other kind of object only the page, or this realm's own code, can have put one: charged by its text (`wrote`).
            if (plain && typeof Object.getOwnPropertyDescriptor(x, "toJSON")?.value === "function")
                throw new NotInDialect("a value with its own toJSON, which a serialisation would call: it needs approval");
            onPath.add(x);
            if (serialises && (coll || "toJSON" in x)) answersItself.add(x);
            stack.push(x, LEAVE);
            // An object's members are read as DATA: a getter is not run by the walk. An ARRAY's elements are read
            // directly, so a getter on a page array's index does run: a descriptor a read costs 35 ns an element against
            // the walk's charge of about 20 a part, and on the page leg the page's code running is accepted anyway
            // (docs/dev/readonly-exec.md, "Threat questions answered"); the worker has no page values. A member that
            // must not run one reads its arguments as data itself (DATA_MEMBERS).
            // A Map's keys and values, and a Set's members, are walked too: `Object.fromEntries(map)` coerces each key.
            // Written as JSON, either is read by its own names as well. A typed array's indexes, counted above, are listed first.
            const names = Array.isArray(x) || (coll && !serialises) ? [] : Object.keys(x).slice(typedLength(x));
            const byName = names.map((k) => Object.getOwnPropertyDescriptor(x, k)?.value);
            const kids: unknown[] = Array.isArray(x) ? x
                : coll ? [...(isMap(x) ? [...(x as Map<unknown, unknown>)].flat() : [...(x as Set<unknown>)]), ...byName] : byName;
            parts += kids.length;
            named += names.length;
            if (serialises) for (const n of names) chars += n.length;
            if (gap) chars += gap * onPath.size * (1 + kids.length + typedLength(x));
            overCap(parts);
            for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
            if (chars > MAX_EXPANDED_CHARS) throw new ResourceStop("expanded-chars");
        }
        if (chars > MAX_EXPANDED_CHARS) throw new ResourceStop("expanded-chars");
        return { parts, named, chars };
    }
    /** Refuse a String or Number object that `JSON.stringify` would convert by a function of its own ({@link boxWritesByIntrinsics}). */
    private writesAsData(v: unknown, protos: ReturnType<typeof boxProtos>): void {
        if (v !== null && typeof v === "object" && !boxWritesByIntrinsics(v, protos))
            throw new NotInDialect("a String or Number object with a conversion of its own, which a serialisation would call: it needs approval");
    }
    /** Characters the walks of this call have charged already, of what it is about to write as JSON. The call's own: it ends
     *  with the call however the call ends, and one inside another neither spends nor clears the outer one's. */
    private foreseen = 0;
    /** `chars` of JSON were written: what no walk could charge before it is charged now, a number's digits as much as what the
     *  page's own code answered (a `toJSON` no script wrote, a getter). */
    wrote(chars: number): void {
        const paid = this.foreseen;
        this.foreseen = 0;
        this.tick(Math.floor(Math.max(0, chars - paid) / HOST_CHARS_PER_STEP));
    }
    /** A walk met a cycle since the last `JSON.stringify` call: that call is given {@link asIs}, see `jsonText` (print.ts). */
    private looped = false;
    /** Charge the walk of `v` (see {@link expanded}) to the budget: what a host call or a coercion is about to do to it. */
    private expands(v: unknown, serialises = false, joins = false, gap = 0): void {
        if (typeof v === "string") { if (serialises) this.foreseen += v.length; this.tick(Math.floor(v.length / HOST_CHARS_PER_STEP)); return; }
        if (v === null || typeof v !== "object") return;
        const { parts, named, chars } = this.expanded(v, true, serialises, joins, gap);
        if (serialises) this.foreseen += chars;
        // A member read by its NAME costs about twice an element, so an object's are counted again.
        this.tick(Math.floor((parts + named) / EXPANDED_PARTS_PER_STEP) + Math.floor(chars / HOST_CHARS_PER_STEP));
    }
    /** Charge a ONE-LEVEL read of `v` (see ONE_LEVEL): its top-level length, and the strings at that level, which a
     *  Set hashes. Nothing below the top is read, so nothing below it is walked. `key`: the method or constructor.
     *  EVERY kind of value is counted by what the host reads of it: a call that lists names (LISTS_NAMES) by the names
     *  `v` has, any other by what it iterates, a String object like the string it holds. A call that keeps an object
     *  whole (`Array.of(o)`) reads none of its names, so they are not listed here either: listing is itself work. The
     *  names are listed, never read, so no getter runs here. */
    private shallow(v: unknown, key: string): void {
        const text = typeof v === "string" ? v : v !== null && typeof v === "object" && isStringObject(v) ? String.prototype.valueOf.call(v) : null;
        if (typeof v === "string" || (text !== null && !LISTS_NAMES.has(key))) {
            this.tick(Math.floor(text!.length / (KEEPS_TEXT.has(key) ? HOST_SCAN_CHARS_PER_STEP : oneLevelRate(key, text))));
            return;
        }
        if (v === null || (typeof v !== "object" && typeof v !== "function")) return;
        let n = 0, chars = 0;
        if (Array.isArray(v)) { n = v.length; for (const x of v) if (typeof x === "string") chars += x.length; }
        else if (isSet(v) || isMap(v)) n = (v as Set<unknown>).size;
        // A page's proxy that throws when asked its prototype stops the call here, before the host is given it.
        else if (typeof v === "object") isWritableTarget(v);
        // A table facade throws on a name it does not answer to, and lists its few members itself.
        if (LISTS_NAMES.has(key)) n = Math.max(n, Object.keys(v).length);
        else if ((key === "from" || key === "all" || key === "allSettled") && !isTable(v)) n = Math.max(n, Math.min(this.arrayLikeLength(v), MAX_COLLECTION));
        this.tick(Math.floor(n / oneLevelRate(key, v)) + Math.floor(chars / HOST_SCAN_CHARS_PER_STEP));
    }
    /** How many elements `Array.from`, `Promise.all` and `allSettled` take out of what is not an array, a Set or a Map: a DOM collection's, a token list's or a typed array's
     *  `length`, or the script's own `length` property where it is a number or text. 0 for anything else. May be over
     *  {@link MAX_COLLECTION}, which the call site refuses before the host builds anything. */
    private arrayLikeLength(v: object): number {
        const len = isDomCollection(v, this.isTokenList) || this.isTokenList(v) ? (v as ArrayLike<unknown>).length
            : typedLength(v) || Object.getOwnPropertyDescriptor(v, "length")?.value;
        const n = typeof len === "number" || typeof len === "string" ? Number(len) : 0;
        return n > 0 ? n : 0;
    }
    /** A string that is about to be hashed, compared, parsed as a number or flattened: charged its length. */
    private scans(...vs: unknown[]): void {
        let n = 0;
        for (const v of vs) if (typeof v === "string") n += v.length;
        if (n >= HOST_SCAN_CHARS_PER_STEP) this.tick(Math.floor(n / HOST_SCAN_CHARS_PER_STEP));
    }
    /** Refuse a value that expands past {@link MAX_EXPANDED}, without charging: for what the caller serialises after the
     *  survey has finished (the returned value). */
    checkExpands(v: unknown): void { if (v !== null && typeof v === "object") this.expanded(v, false, true, Array.isArray(v)); }
    /** A COERCION of operands (`+`, `<`, a template, a computed key), returned as the values to USE: each is judged by
     *  {@link converts}, and a String object is replaced by its primitive. The caller lets go of them ({@link letGo}) once converted. */
    private coerces(via: string, ...vs: unknown[]): unknown[] {
        return vs.map((v) => {
            const u = this.converts(via, v);
            if (v !== null && typeof v === "object") this.expands(v);   // the ORIGINAL: a String object is charged its length before it is unboxed
            return u;
        });
    }
    /** A value as a number (unary `+` and `-`, `++`, `--`), judged by {@link coerces} and held until it is one. */
    private toNumber(via: string, v: unknown, negate = false): number {
        const still = this.judged.length;
        try {
            const [u] = this.coerces(via, v);
            this.scans(u);
            return negate ? -(u as number) : +(u as number);
        } finally { this.letGo(still); }
    }
    /** A value as the name of a property, as the host makes one: its text, judged by {@link coerces} and held
     *  until it is one. A symbol asks. */
    private toKey(via: string, v: unknown): string {
        const still = this.judged.length;
        try {
            const [u] = this.coerces(via, v);
            this.scans(u);
            if (typeof u === "symbol") throw new NotInDialect(`${via} with a symbol key`);
            return `${u as string}`;
        } finally { this.letGo(still); }
    }
    /** Convert a callback's answer by `convert`. An arrow that runs inside it (the answer's own `valueOf` or `toString`) is a
     *  conversion and no callback: what it answers is judged by {@link answersOurs} and left for the conversion to read. */
    private answered<T>(convert: () => T): T {
        const was = [this.coercingAt, this.groupingAt, this.answeringAt] as const;
        this.coercingAt = this.groupingAt = -1;
        this.answeringAt = this.depth;
        try { return convert(); } finally { [this.coercingAt, this.groupingAt, this.answeringAt] = was; }
    }
    /** What a conversion method of a callback's answer may answer: a primitive, or an object or function the script made, which the
     *  conversion drops as JavaScript does. Anything else asks. In the worker a handed-in object is marked owned too, so an object must
     *  also convert by no method but the intrinsic ones and the script's own. */
    private answersOurs(v: unknown): void {
        if (v === null || (typeof v !== "object" && typeof v !== "function")) return;
        if (typeof v === "function" ? this.ourFns.has(v) || v === METHOD_REF
            : this.owned.has(v) && (Array.isArray(v) || dateMs(v) !== undefined || convertsByIntrinsics(v, (f) => this.ourFns.has(f as Function)))) return;
        throw new NotInDialect("a conversion that answers with an object the script did not build");
    }
    /** THE predicate for a value a host call or an operator would CONVERT to a primitive (running its own `toString`/`valueOf`/
     *  `Symbol.toPrimitive`), answering the value to use instead. A primitive is data. A String object is its primitive, read by the
     *  intrinsic's slot (which a Proxy or an own `toString` cannot change): it is data whatever it carries. An array is data if
     *  `joinsData` says so; a RegExp is a pattern where `pattern` says so. Anything else must be an object the SCRIPT built
     *  (`owned`) whose own conversions are its arrows. Provenance, never inspection of a page's object (a Proxy answers `has` and
     *  `getPrototypeOf`). A function is not judged here. `via` names the method or operator, never the value; `walk` is `joinsData`'s. */
    private converts(via: string, v: unknown, pattern = false, walk?: { parts: number }): unknown {
        // A function converts through its own `toString` too (a page's can be an own property): only an arrow the script wrote, or the
        // inert method reference, is data. A callback position is also `onlyOurFunctions`'s.
        if (typeof v === "function") {
            if (this.ourFns.has(v) || v === METHOD_REF) return v;
            throw new NotInDialect(`${via} was given a function that is not an arrow written in the script, whose own toString could run page code`);
        }
        if (v === null || typeof v !== "object") return v;
        if (dateMs(v) !== undefined) {
            if (via === "Number" || via === "unary +") return dateMs(v);
            throw new NotInDialect(dateConversion(via));
        }
        if (isStringObject(v)) return String.prototype.valueOf.call(v);
        if (Array.isArray(v)) { this.joinsData(v, via, walk); return v; }
        if (pattern && isRegExpObject(v)) return v;
        if (this.owned.has(v) && convertsByIntrinsics(v, (f) => this.ourFns.has(f as Function))) { this.keepStill(v); return v; }
        throw new NotInDialect(`${via} was given an object the script did not build, which converting would run its own toString or valueOf`);
    }
    /** The iterable a collection constructor walks (`new Set(o)`): the host calls its `Symbol.iterator` and `next`, so only a string, an array, a Set or a
     *  Map with no iterator of its own is data. One whose class or realm answers another iterator is given as a list of its contents.
     *  Anything else, a page's iterable included, is `NotInDialect`. Answers the value to use. */
    private iterates(via: string, v: unknown, arrayLike = false): unknown {
        if (v == null || typeof v === "string") return v;
        if (this.isIterator(v)) return this.taken(v);
        if (typeof v === "object") {
            if (isStringObject(v)) return String.prototype.valueOf.call(v);
            if ((Array.isArray(v) || isSet(v) || isMap(v)) && !Object.hasOwn(v, Symbol.iterator)) return walksByIntrinsic(v) ? v : this.contents(via, v);
            // `Array.from` also reads an array-like (`{ length: 3 }`): one the script built, whose length converts by its own arrows, and which has no iterator of its own.
            // The realm's own DOM collections are iterated by the host, not by the page.
            if (arrayLike && (isDomCollection(v, this.isTokenList) || this.isTokenList(v))) return v;
            if (arrayLike && this.owned.has(v) && !Object.hasOwn(v, Symbol.iterator) && convertsByIntrinsics(v, (f) => this.ourFns.has(f as Function))) {
                // The host converts a length that is an object itself, so how much it is about to build cannot be known first.
                const len = Object.getOwnPropertyDescriptor(v, "length")?.value;
                if (len !== null && (typeof len === "object" || typeof len === "function")) throw new NotInDialect(`${via} was given a length that is an object: write it as a number`);
                return v;
            }
        }
        throw new NotInDialect(`${via} was given an iterable the script did not build, which would run its own Symbol.iterator`);
    }
    /** Every converting argument of a host call (`CONVERTS`) judged by {@link converts} and replaced by the value to use (a String
     *  object by its primitive), in place. */
    private convertingArgsAreData(kind: ReturnType<typeof kindOf> | "ml", key: string, args: unknown[]): void {
        const pattern = kind === "string" && REGEX_STRING.has(key);
        for (const i of convertingArgs(kind, key, args.length)) args[i] = this.converts(key, args[i], pattern && i === 0);
        // The host reads named fields of these: it is handed a copy of the judged own fields that inherits nothing. An array is a list
        // only as the locales; as the options (the last position) its named fields are read like any object's.
        const reads = kind !== null && Object.hasOwn(READS_FIELDS, kind) && Object.hasOwn(READS_FIELDS[kind], key) ? READS_FIELDS[kind][key] : [];
        for (const i of reads) {
            const o = args[i], locales = i !== reads[reads.length - 1];
            if (o === null || o === undefined || (locales && (typeof o === "string" || Array.isArray(o)))) continue;
            const copy: Record<string, unknown> = Object.create(null);
            if (typeof o === "object") for (const k of Object.keys(o)) { this.tick(1); copy[k] = this.converts(key, Object.getOwnPropertyDescriptor(o, k)?.value); }
            args[i] = copy;
        }
        if (kind === "ArrayCtor" && key === "from" && args.length) args[0] = this.iterates("Array.from", args[0], true);
        if (kind === "ObjectCtor" && key === "groupBy" && args.length) args[0] = this.iterates("Object.groupBy", args[0], true);
        if (kind === "PromiseCtor" || (kind === "ObjectCtor" && key === "fromEntries")) args[0] = this.walked(key, args[0]);
        if (kind === "ObjectCtor" && key === "fromEntries") args[0] = this.pairs(args[0]);
    }
    /** What `Object.fromEntries` is handed instead of the iterable it was given: a list of the same pairs, read once as data, with
     *  each key judged by {@link converts}, since the host makes a name of it. The iterable is judged as a collection constructor's
     *  is ({@link iterates}). A pair is an array; a primitive is left for the host to refuse. */
    private pairs(from: unknown): unknown {
        const via = "Object.fromEntries";
        if (from === null || typeof from !== "object") return from;
        if (this.owned.has(from) && !(Symbol.iterator in from)) return from;   // the script's own mistake, which the host names
        this.noteNulls(from);
        const list = this.iterates(via, from);   // an iterator of the script's came as its list (`walked`)
        if (typeof list !== "object" || list === null) return list;
        const walk = { parts: 0 };   // one count for all the keys: many pairs may share one long array
        return this.contents(via, list).map((pair) => {
            if (pair === null || typeof pair !== "object") return pair;
            if (!Array.isArray(pair)) throw new NotInDialect(`${via} was given a pair that is not an array`);
            const k = this.converts(via, this.dataItem(pair, 0, via), false, walk);
            if (typeof k === "symbol") throw new NotInDialect(`${via} with a symbol key`);
            return [k, this.inert(this.dataItem(pair, 1, via))];
        });
    }
    /** A list of what an array, a Set or a Map holds (a Map's as pairs), read without its iterator: a collection's by the
     *  intrinsic `forEach`, an array's items as own data ({@link dataItem}). */
    private contents(via: string, v: object): unknown[] {
        const charge = (n: number): void => { this.tick(Math.floor(n / HOST_COPY_ELEMENTS_PER_STEP)); };
        if (Array.isArray(v)) {
            if (v.length > MAX_COLLECTION) throw new ResourceStop("collection");
            charge(v.length);
            return Array.from({ length: v.length }, (_, i) => this.dataItem(v, i, via));
        }
        const out: unknown[] = [];
        const take = (x: unknown): void => { if (out.push(x) > MAX_COLLECTION) throw new ResourceStop("collection"); };
        if (isMap(v)) Map.prototype.forEach.call(v as Map<unknown, unknown>, (x, k) => take([k, x]));
        else Set.prototype.forEach.call(v as Set<unknown>, take);
        charge(out.length);
        return out;
    }
    /** Item `i` of an array as `via` reads it, or undefined for a hole: own data only, so neither a getter nor what a prototype
     *  holds there is run. */
    private dataItem(a: unknown[], i: number, via: string): unknown {
        const d = Object.getOwnPropertyDescriptor(a, i);
        if (d === undefined) {
            if (i in a) throw new NotInDialect(`item ${i} is inherited, which ${via} would read by running page code`);
            return undefined;
        }
        if (!("value" in d)) throw new NotInDialect(`item ${i} is a getter, which ${via} would run`);
        return d.value;
    }
    /** A host method is handed a FUNCTION only if the script wrote it: the host calls its callbacks itself (`map`, `sort`,
     *  `Array.from`'s mapper, `JSON.parse`'s reviver, `forEach` of a Set, a Map or a DOM collection, ...), outside the
     *  interpreter, so a function a page handed back as data (`ml.models()` can) would run page code in the middle of a
     *  survey. One predicate at the call site, not a list of methods: a method added to the whitelist later is covered. */
    /** Is `v` the realm's own function for the root `name` (`Number`, `parseInt`, ..., `getComputedStyle`)? Identity, never the name:
     *  a script's frame can shadow any root. */
    private isOwnRoot(name: string, v: unknown): boolean {
        return name === "getComputedStyle" ? v !== undefined && v === this.ownGetComputedStyle : v === INTRINSIC_ROOTS[name];
    }
    private onlyOurFunctions(key: string, obj: unknown, args: unknown[]): void {
        for (const a of args) {
            if (typeof a !== "function" || a === METHOD_REF || this.ourFns.has(a)) continue;
            if (!INTRINSIC_CALLBACKS.has(a)) {
                // The realm's own bound getComputedStyle, admitted as `getComputedStyle(el)` is: by IDENTITY against the function
                // the realm made, never against the name in the script's frame (a script can shadow the name). None in the worker.
                if (a === this.ownGetComputedStyle) continue;
                throw new NotInDialect(`${key} was given a function that is not an arrow written in the script, which would run page code during a survey`);
            }
            // `Number`, `String`, `parseInt`, ... coerce what the host hands them, so an object element would run its own
            // `valueOf`/`toString`: the elements must be data, judged like any other coercion.
            // A string receiver (`replace`'s replacer) hands only substrings, which are data already.
            if (COERCING_CALLBACKS.has(a) && typeof obj !== "string") {
                const src = obj === Array ? args[0] : obj;
                if (!Array.isArray(src)) throw new NotInDialect(`${key} was given ${(a as Function).name}, which coerces, over something that is not an array`);
                const still = this.judged.length;
                this.joinsData(src, `${(a as Function).name} as a callback`, undefined, true);
                this.letGo(still);   // no arrow runs beside an intrinsic callback
            }
        }
    }
    /** Refuse an array that `join` (so `toString`, `+`, a template, and a `sort` with no comparator) would turn into text by COERCING an element: only a
     *  primitive, or an array of them, becomes text without running a function the page chose, since the host calls an
     *  object's own `toString`/`valueOf` for it. Elements are read as own DATA descriptors, so a getter is refused instead of
     *  run and a hole must be a real one (nothing inherited). Run BEFORE `expands`, which reads elements too. Each array is visited once, and past MAX_EXPANDED elements it is refused.
     *  An array converts through its own `toString`, `join`, `valueOf` and `Symbol.toPrimitive`, which must be this realm's
     *  (`arrayConvertsByIntrinsics`); `receiver` says the script called a method of `arr` by name, which is a call and no conversion of `arr` itself. Every array read is held until the caller lets go. A Proxy's
     *  traps are page code by design and are not made worse here; a cycle is followed once, as `join` prints it empty.
     *  A caller that judges many values in one call passes one `walk` for all of them: its parts are charged as they are
     *  read, and bounded together. */
    private joinsData(arr: unknown[], via: string, walk?: { parts: number }, receiver = false): void {
        const seen = new Set<object>();
        const stack: unknown[][] = [arr];
        const protos = new Map<object | null, boolean>();
        let visited = 0;
        while (stack.length) {
            const a = stack.pop()!;
            if (seen.has(a)) continue;
            seen.add(a);
            this.keepStill(a);
            if (seen.size % HOST_NAMED_ELEMENTS_PER_STEP === 0) this.tick();   // what looking up an array's conversions and holding it costs, which its length does not say
            if (!(receiver && a === arr) && !arrayConvertsByIntrinsics(a, protos)) throw new NotInDialect(`${via} was given an array with a conversion of its own, which would run its own toString, join or valueOf`);
            const n = Object.getOwnPropertyDescriptor(a, "length")?.value;
            if (typeof n !== "number") throw new NotInDialect(`an array whose length is not plain data, which ${via} would read by running page code`);
            if ((visited += n) > MAX_EXPANDED) throw new ResourceStop("expanded");
            if (walk !== undefined) {
                const before = walk.parts;
                walk.parts += n + 1;   // the array itself too, so empty ones are counted
                if (walk.parts > MAX_EXPANDED) throw new ResourceStop("expanded");
                this.tick(Math.floor(walk.parts / HOST_SCAN_ELEMENTS_PER_STEP) - Math.floor(before / HOST_SCAN_ELEMENTS_PER_STEP));
            }
            for (let i = 0; i < n; i++) {
                const v = this.dataItem(a, i, via);
                if (Array.isArray(v)) stack.push(v);
                else if (v !== null && (typeof v === "object" || typeof v === "function"))
                    throw new NotInDialect(`item ${i} is an object, which ${via} would turn into text by running its own toString: use strings and numbers`);
            }
        }
    }

    /** The host calls that do work proportional to an ARGUMENT, checked before they run: afterwards is too late. */
    private preflight(obj: unknown, key: string, args: unknown[], member: "ml" | "answer" | null = null): void {
        const big = (kind: "string" | "collection" = "collection"): never => { throw new ResourceStop(kind); };
        // A String OBJECT is a string here: `new String(…)` is a safe constructor and `ml.dereference` returns one
        // (DerefText), and while this read only `typeof obj === "string"` a pointer's text took a backtracking pattern.
        const str = typeof obj === "string" ? obj : kindOf(obj, this.isTokenList) === "string" ? String(obj) : null;
        if (str !== null) {
            if (key === "repeat" && str.length * Math.max(0, Number(args[0]) || 0) > MAX_STRING) big("string");
            if ((key === "padStart" || key === "padEnd") && Number(args[0]) > MAX_STRING) big("string");
            if (COMPILES_PATTERN.has(key) && args[0] !== undefined && !isRegExp(args[0])) this.patternArg(this.regexText(args[0], "pattern"));
            if (FIXED_SLICE_STRING.has(key)) { if (str.length > FIXED_SLICE_FREE_CHARS) this.scans(str); }
            else if (SCANNING_STRING.has(key)) this.scans(str);
            else this.tick(Math.floor(str.length / HOST_CHARS_PER_STEP));
        }
        // A RegExp the script did not build (a page value's property, on the page realm) never passed the literal or
        // `new RegExp` check, so every one a call is handed, as receiver or argument, is checked here.
        for (const v of [obj, ...args]) if (isRegExp(v)) this.patternArg(String(v.source));
        // join's SEPARATOR is coerced by the host like an element: an object (or function) would run its own toString.
        if (Array.isArray(obj) && key === "join" && args[0] !== null && (typeof args[0] === "object" || typeof args[0] === "function"))
            throw new NotInDialect("the separator is an object, which join would turn into text by running its own toString: use a string");
        if (Array.isArray(obj) && key === "join" && obj.length * String(args[0] ?? ",").length > MAX_STRING) big("string");
        if (Array.isArray(obj) && ARRAY_EXPANDS.has(key)) { if (key === "join" || key === "toString" || ((key === "sort" || key === "toSorted") && args[0] === undefined)) this.joinsData(obj, key === "toString" ? "toString" : key === "join" ? "join" : "a sort with no comparator", undefined, true); this.expands(obj); }
        else if (Array.isArray(obj) && ARRAY_SCANS.has(key)) this.tick(Math.floor(obj.length / HOST_SCAN_ELEMENTS_PER_STEP));
        else if (Array.isArray(obj) && ARRAY_MOVES.has(key)) this.tick(Math.floor(obj.length / HOST_COPY_ELEMENTS_PER_STEP));
        // A typed array's text is every element's.
        if (key === "toString" && obj !== null && typeof obj === "object") this.tick(Math.floor(typedLength(obj) / EXPANDED_PARTS_PER_STEP));
        // `entries()` makes a pair for each element, and is drained into an array (the copy's own charge is after the call).
        if (key === "entries" && (Array.isArray(obj) || isSet(obj) || isMap(obj)))
            this.tick(Math.floor((Array.isArray(obj) ? obj.length : (obj as Set<unknown>).size) / HOST_NAMED_ELEMENTS_PER_STEP));
        // The ARGUMENTS: a host method may coerce, copy or walk any of them, so each is charged its size and an array
        // sharing its parts is refused before anything expands it. `Object.assign`'s target is written to, not read.
        // An `ml` member's arguments are walked whatever its name, except the two that read them as data (DATA_MEMBERS);
        // the answer facade's `add` coerces. A one-level reader is charged its arguments' top level (ONE_LEVEL). A
        // keyed store hashes a string key. A string PRINTED is copied once and kept or counted (output-clip.ts), at a rate
        // of its own; anything else the console stringifies.
        const printing = kindOf(obj, this.isTokenList) === "console";
        if (member === "ml" && DATA_MEMBERS.has(key)) { /* reads as data, charges its own work */ }
        else if (member !== null) args.forEach((a) => this.expands(a));
        else if (str === null && STORES.has(key)) { if (KEYED.has(key)) this.scans(...args); }
        else if (ONE_LEVEL.has(key) && str === null) args.forEach((a, i) => { if (!(key === "assign" && i === 0)) this.shallow(a, key); });
        else args.forEach((a) => { if (printing && typeof a === "string") this.tick(Math.floor(a.length / HOST_PRINT_CHARS_PER_STEP)); else this.expands(a, printing || key === "stringify", (printing && Array.isArray(a)) || (key === "stringify" && replaces(args[1])), key === "stringify" ? indentOf(args[2]) : 0); });
        // `Array.from({ length: n })` walks n indices inside the host, with or without a mapper.
        const src = args[0];
        if (key === "from" && src !== null && typeof src === "object" && !Array.isArray(src) && !isTable(src)
            && this.arrayLikeLength(src) > MAX_COLLECTION) big();
        // A TABLE facade builds its result in one host call: `records()` makes an object per row with a key per
        // column, `select` a row per row with a cell per name. Rows × width is the work, checked here because the
        // budget never sees inside the call. (Page tables are capped at 200k rows, so `col` alone never trips it;
        // a wide `records()` over a big one does.)
        // A STORED table's reads (`col`, `records`) cover every row (its `shape`), not the preview in `rows`, and each is a
        // request the step budget cannot see, so their total across the run is bounded too. Its `select` and `head` are
        // views over the rows in hand and read nothing (docs/spec/ML_TABLE.md, "Views of a stored table in JS"): a view's
        // own reads are charged by the view's `shape`, which is how its limit and its columns count.
        // Last, once the arguments are walked: the search's own backtracking, which nothing above bounds.
        const search = this.regexSearch(obj, key, args, str);
        if (search) this.regexCharge(search);
        if (str !== null && (key === "replace" || key === "replaceAll")) this.replaceCharge(str, key, args, search);
        if (isTable(obj)) {
            const t = obj as { rows: unknown[]; columns: unknown[]; shape: [number, number] };
            const stored = isStoredTable(obj);
            const all = stored && (key === "col" || key === "records") ? t.shape[0] : t.rows.length;
            const width = key === "records" || key === "copy" ? t.columns.length
                : key === "select" ? (Array.isArray(args[0]) ? args[0].length : 0)
                    : key === "head" ? t.columns.length : 1;
            // A copy is of the rows in hand, never the whole stored file.
            const height = key === "head" ? Math.min(all, Math.max(0, Number(args[0] ?? 5)) || 0) : key === "copy" ? t.rows.length : all;
            if (height * width > MAX_COLLECTION) big();
            // Charged by the cell, and a row that takes no cell (`select([])`) as one: each method builds its rows anew. `head`
            // alone shares its parent's, so it costs a copied element a row.
            this.tick(key === "head" ? Math.floor(height / HOST_COPY_ELEMENTS_PER_STEP) : Math.floor(height * Math.max(1, width) / HOST_HASH_ELEMENTS_PER_STEP));
            if (stored && (key === "col" || key === "records")) {
                this.storedCells += height * width;
                if (this.storedCells > MAX_STORED_CELLS) throw new ResourceStop("cells");
            }
        }
        // An EMBEDDING's comparisons are O(dimensions) a candidate inside one host call. Their arguments are read as
        // data first: another real embedding for `dot`, and for `rank` an array of plain `{ key, embedding }` objects
        // whose two members are own DATA properties, so the host's reads of them run no getter.
        if (isEmbedding(obj)) {
            const dims = obj.dims;
            if (key === "dot") {
                if (!isEmbedding(args[0])) throw new TypeError("dot takes another embedding from ml.embed");
                this.tick(Math.floor(dims / HOST_SCAN_ELEMENTS_PER_STEP));
            }
            if (key === "rank") {
                const c = args[0];
                const wrong = () => new TypeError("rank takes an array of { key, embedding }, each embedding from ml.embed");
                if (!Array.isArray(c)) throw wrong();
                if (c.length > MAX_COLLECTION) big();
                for (let i = 0; i < c.length; i++) {
                    const x = Object.getOwnPropertyDescriptor(c, i)?.value;
                    if (x === null || typeof x !== "object" || Array.isArray(x) || !isWritableTarget(x)) throw wrong();
                    const k = Object.getOwnPropertyDescriptor(x, "key"), e = Object.getOwnPropertyDescriptor(x, "embedding");
                    if (k && !("value" in k)) throw wrong();
                    if (!e || !("value" in e) || !isEmbedding(e.value)) throw wrong();
                }
                // Each candidate's dot product, then the sort: n log n comparisons of two numbers.
                this.tick(Math.floor(c.length * dims / HOST_SCAN_ELEMENTS_PER_STEP) + Math.floor(c.length * Math.log2(c.length + 1) / HOST_SCAN_ELEMENTS_PER_STEP));
            }
        }
    }
    // Containers the SCRIPT created: plain object/array literals, `new`, and what an admitted method BUILT (BUILDS in
    // result-marks.ts: .map/.filter/.slice/Object.entries/JSON.parse/…). ONLY these may be mutated (assignment +
    // push/sort/…). A value reached by reading a property, or handed back by a method that returns something that
    // already existed (KEEPS_MARK: .at/.find/.reduce/Map.get/…), is not marked by that: it is here only if the script
    // built it earlier.
    private owned = new WeakSet<object>();
    // The regex literals the script made, which are no container: using one changes its `lastIndex`, which is the script's to
    // do only here; no property of one may be written.
    private made = new WeakSet<object>();
    /** Refuse a call that would move the `lastIndex` of a regex the script did not build: a `g` or `y` regex as the receiver of
     *  `test`/`exec`, or as the pattern of `match`, `replace` or `replaceAll`. `matchAll` and `split` work on a copy and `search`
     *  puts `lastIndex` back, so those are free. The flags are read by the intrinsic accessors, never the object's own. */
    private regexIsOurs(kind: ReturnType<typeof kindOf>, obj: unknown, key: string, args: unknown[]): void {
        // A search reads `lastIndex` as a number, whatever the flags: an object there would be converted.
        for (const v of [kind === "regexp" ? obj : null, kind === "string" && REGEX_STRING.has(key) ? args[0] : null])
            if (v !== null && typeof v === "object" && isRegExpObject(v)) {
                const at = Object.getOwnPropertyDescriptor(v, "lastIndex")?.value as unknown;
                if (at !== null && (typeof at === "object" || typeof at === "function")) throw new NotInDialect(`${key} was given a regex whose lastIndex is an object, which would run its own toString or valueOf`);
            }
        const re = kind === "regexp" && key !== "toString" ? obj : kind === "string" && MOVES_PATTERN.has(key) ? args[0] : null;
        if (!isRegExp(re) || !regexKeepsPlace(re) || this.owned.has(re) || this.made.has(re)) return;
        throw new Denied(`'${key}' would change the lastIndex of a regex the script did not build (it has the g or y flag): use a copy, new RegExp(re)`, { name: key });
    }
    // The Array, Set, Map and `matchAll` iterators the script's calls built (`m.keys()`), each to where its walk stands. Every walk goes through
    // here, never through the object: its `next` and `Symbol.iterator` are found on a prototype a page can write.
    private iterators = new WeakMap<object, IteratorPlace>();
    private builtIterators = false;
    // How often the script wrote to each thing it built: an iterator shown before such a write no longer stands where the engine's does.
    private writes = new WeakMap<object, number>();
    private changes(o: object): void { this.writes.set(o, (this.writes.get(o) ?? 0) + 1); }
    /** The count for `o`. While a call or a loop works on it (`sort` writes after its last callback) the count matches no later one. */
    private writesTo(o: unknown): number { return o === null || typeof o !== "object" ? 0 : this.iterating.has(o) ? NaN : this.writes.get(o) ?? 0; }
    private isIterator(v: unknown): v is object { return v !== null && typeof v === "object" && this.iterators.has(v); }
    /** The next item of a script's iterator, which uses it up by one. */
    private nextOf(it: object): IteratorResult<unknown> {
        const { at, next, of, shown } = this.iterators.get(it)!;
        if (shown !== undefined && shown !== this.writesTo(of)) throw new NotInDialect("an iterator was used after it was shown (printed, or given to an ml call) and its collection was changed: list it once, `const items = [...it]`, and use that");
        try { return next.call(at); } catch { throw new NotInDialect("a value that is no iterator of a list, a Set, a Map or matchAll was walked as one"); }
    }
    /** Up to `most` items of a script's iterator, used up by it and charged as a copy. */
    private taken(it: object, most = Infinity): unknown[] {
        const items: unknown[] = [];
        while (items.length < most) {
            const r = this.nextOf(it);
            if (r.done) break;
            if (items.push(r.value) > MAX_COLLECTION) throw new ResourceStop("collection");
        }
        this.tick(Math.floor(items.length / HOST_COPY_ELEMENTS_PER_STEP));
        return this.own(items);
    }
    /** `v` with each iterator of the script's in it, at any depth of what the script built, shown as the list of what it has
     *  left: for a print, the returned value and an `ml` member's argument. A copy is made only of what leads to an iterator, and a
     *  list that holds itself stays one. Showing reads an iterator to its end and puts a list of those items in its place, which would
     *  miss a later change to its collection: a use after the script wrote to that asks (`nextOf`). */
    listed(v: unknown): unknown {
        if (!this.builtIterators || v === null || typeof v !== "object") return v;
        // Each part once, with what holds it: a list (an iterator's items are one) or an object, and the keys to look under.
        const parts = new Map<object, { list: object; into: object[] }>(), left: [object, object | null][] = [[v, null]], holds: object[] = [];
        while (left.length) {
            const [o, from] = left.pop()!;
            const known = parts.get(o);
            if (known) { if (from) known.into.push(from); continue; }
            const it = this.isIterator(o);
            if (!it && (!this.owned.has(o) || !(Array.isArray(o) || isWritableTarget(o)))) continue;
            let list = o;
            if (it) {
                const { of } = this.iterators.get(o)!, items = this.taken(o);
                this.iterators.set(o, { ...listPlace(items), of, shown: this.writesTo(of) });
                list = items.slice();
                holds.push(o);
            }
            parts.set(o, { list, into: from ? [from] : [] });
            const keys = Object.keys(list);
            this.tick(1 + Math.floor(keys.length / HOST_COPY_ELEMENTS_PER_STEP));
            for (const k of keys) {
                const c = (list as Record<string, unknown>)[k];
                if (c !== null && typeof c === "object") left.push([c, o]);
            }
        }
        if (!holds.length) return v;
        // From each iterator up to all that holds it, then a copy of each of those, pointed at the copies.
        const copies = new Map<object, Record<string, unknown>>();
        while (holds.length) {
            const o = holds.pop()!;
            if (copies.has(o)) continue;
            const { list, into } = parts.get(o)!;
            copies.set(o, this.own((Array.isArray(list) ? list.slice() : { ...list }) as Record<string, unknown>));
            for (const p of into) holds.push(p);
        }
        for (const copy of copies.values()) for (const k of Object.keys(copy)) {
            const to = copies.get(copy[k] as object);
            if (to) copy[k] = to;
        }
        return copies.get(v) ?? v;
    }
    /** What a walk of `v` (`for…of`, a spread, destructuring, `Promise.all`) is given. An ITERATOR the script did not make is refused:
     *  reading one uses it up, for whoever holds it. A collection is not one: each walk of an array, a Set, a Map, a string or a
     *  DOM list starts an iterator of its own. A String object is its primitive, since the String iterator converts what it walks. */
    private walked(via: string, v: unknown): unknown {
        if (this.isIterator(v)) return this.taken(v);
        if (v === null || typeof v !== "object" || Array.isArray(v) || isSet(v) || isMap(v) || isTable(v)) return v;
        if (isStringObject(v)) return String.prototype.valueOf.call(v);
        if (typeof (v as { next?: unknown }).next === "function") throw new Denied(`${via} would use up an iterator the script did not build`);
        return v;
    }
    private own<T>(v: T): T {
        if (v === null || typeof v !== "object" || isFrozenTablePart(v)) return v;   // a read-only table is never the script's
        // A COPY (`t.copy()` and its own `select`/`head`) is the script's down to its rows, so `c.rows[0][1] = x` and
        // `c.rows.push(r)` work on it as on an array it built. Any other table may share its rows with a store, a cache
        // or the table it was cut from (`head` shares its parent's rows), so only the facade itself is marked.
        if (isEditableTable(v)) {
            const t = v as unknown as { rows: unknown[]; columns: unknown[] };
            this.owned.add(t.rows); this.owned.add(t.columns);
            for (const r of t.rows) if (Array.isArray(r)) this.owned.add(r);
            return v;
        }
        if (isWritableTarget(v)) this.owned.add(v as object);
        return v;
    }
    /** Whether a list is the script's own down to the values of its records, by provenance: an object it did not build
     *  answers false before anything reads a property of it. Charged a step for each part it looks at. */
    private ownRecords(list: unknown[]): boolean {
        const ours = (v: unknown): boolean => v === null || typeof v !== "object" || this.owned.has(v);
        if (!this.owned.has(list)) return false;
        for (let i = 0; i < list.length; i++) {
            const record = list[i];
            this.tick(1);
            if (!ours(record)) return false;
            if (record === null || typeof record !== "object") continue;
            for (const k of Object.keys(record)) { this.tick(1); if (!ours((record as Record<string, unknown>)[k])) return false; }
        }
        return true;
    }
    /** Every object under `ml.current`, itself included, to the sentence a write to it throws. Not a refusal (the person
     *  would be asked about a script that cannot do what it says) but a TypeError the model reads: a copy that took the
     *  write and lost it by the next exec would teach that editing its context works. `messages` will one day take
     *  writes that MEAN something (docs/spec/AGENT_COMPACTION.md). */
    private readOnly = new WeakMap<object, string>();
    /** Each message row, to its index: the print boundary abridges a large one and names how to print it whole. */
    private rows = new Map<object, number>();
    constructor(private ml: Record<string, unknown> | null, private budget: number = STEP_BUDGET, private realm: ReadonlyRealm = "page") { this.fuel = budget; }
    /** The survey's waiting time, which an `ml` call in flight holds still; null where nothing is awaited (a policy). */
    waiting: WaitClock | null = null;
    /** The steps spent so far, at most the budget: what a caller that shares one budget across evaluations charges. */
    stepsSpent(): number { return Math.min(this.budget, this.budget - this.fuel); }
    /** The step budget this evaluation runs under. */
    stepBudget(): number { return this.budget; }

    /** STRICT FACADES: the policy realm's `c` and every object and array inside it. Reading a field one does not have
     *  is a REFUSAL, never `undefined`, so a typo'd `deny` is a broken policy the person sees rather than a rule that
     *  silently never fires (docs/spec/POLICIES.md, "The policy realm"). An array is strict for its non-index keys
     *  only: an index past the end reads `undefined`, as `c.argv[1] === "status"` on a one-word argv needs. Decided by
     *  the member-read path itself, so an alias (`const x = c; x.argv0`) is refused the same way. */
    private strict = new WeakSet<object>();
    /** Mark a policy facade object strict (see {@link strict}); only `evalPolicy` builds them. */
    markStrict<T extends object>(o: T): T { this.strict.add(o); return o; }
    /** The first fact this evaluation read that is `null`, by its field name. A `null` fact is UNKNOWN, and an ALLOW
     *  whose condition read one never fires (docs/spec/POLICIES.md, the tree's ruling of 2026-10-21); `evalPolicy` reads
     *  this after the call, and sets it before the call for a list holding a `null` (see `buildFacade`). */
    nullRead: string | undefined;
    /** The call's ROOT facade (`c`), which `evalPolicy` names before the call, so a read of `c.credential` is told apart from
     *  a field of the same name deeper in the facts. */
    factsRoot: object | undefined;
    /** Whether this evaluation read `credential` by name off the call's root facade: a member read, through an alias or a
     *  destructuring too. A wholesale read (`JSON.stringify(c)`, `Object.values(c)`, a spread) and `"credential" in c` do
     *  not count, so a policy that never named the fact has no say over a call that sends one (docs/spec/POLICIES.md, "A
     *  call that sends the person's credential"). */
    credentialRead = false;
    /** The instant a policy's `c.now` is, in {@link policyNow}'s form, which `evalPolicy` gives; undefined when the caller gave
     *  none, and `now` is then a field the call does not have. Never an own field of `c`, so a wholesale read (`Object.keys(c)`,
     *  `JSON.stringify(c)`, a spread) does not carry it. */
    now: string | undefined;
    /** Whether this evaluation read `now`, so its verdict holds for that instant only. */
    nowRead = false;
    /** The instant, when this read is `now` by name off the call's root facade and there is one; else undefined. */
    private instantRead(obj: unknown, key: string): string | undefined {
        if (key !== "now" || this.now === undefined || obj === undefined || obj !== this.factsRoot) return undefined;
        this.nowRead = true;
        return this.now;
    }
    /** The instant in epoch milliseconds, for a policy's `Date`, noted as a read of the time. */
    readonly clock = (): number => {
        if (this.now === undefined) throw new NotInDialect("this policy is given no time");
        this.nowRead = true;
        return Date.parse(this.now);
    };
    /** Strict facades, to whether one holds a `null` field anywhere beneath it (they are frozen, so it is fixed). */
    private nullBeneath = new WeakMap<object, boolean>();
    /** Note a `null` field a builtin or a constructor takes out of the call wholesale (`JSON.stringify(c)`,
     *  `Object.values(c.program)`, `new Map(Object.entries(c))`), which reads every field without a member read. The
     *  walk goes through what the script built (`JSON.stringify([c])`) to the facades inside it. */
    private noteNulls(v: unknown): void {
        if (this.realm !== "policy" || this.nullRead !== undefined || v === null || typeof v !== "object") return;
        if (this.holdsNull(v, new Set())) this.nullRead = "a fact that is null";
    }
    /** Whether a strict facade at or beneath `v` holds a `null` field. */
    private holdsNull(v: object, seen: Set<object>): boolean {
        if (seen.has(v)) return false;
        seen.add(v);
        const strict = this.strict.has(v);
        if (strict) { const got = this.nullBeneath.get(v); if (got !== undefined) return got; }
        const out = Object.values(v).some((x) => x === null ? strict : typeof x === "object" && this.holdsNull(x, seen));
        if (strict) this.nullBeneath.set(v, out);
        return out;
    }
    /** Refuse a read of a field a strict facade does not have; note a read of one that is `null`. */
    private strictRead(obj: unknown, key: string): void {
        // A policy reading off null or undefined is a TypeError, as in JavaScript. A survey reads `undefined` there, a
        // forgiveness that in a policy turns `c.argv[9].length > 0` into a quiet `false`, and a `deny` into nothing.
        if (obj == null && this.realm === "policy") throw new TypeError(`Cannot read properties of ${String(obj)} (reading '${key}')`);
        // A string's typo (`c.url.lenght`) is refused in a policy too: a string has its length, its indices and its
        // methods (read as values only to be called), and nothing else.
        if (this.realm === "policy" && typeof obj === "string" && !(key in Object(obj))) throw new NotInDialect(`a string has no field '${key}'`);
        if (obj === null || typeof obj !== "object" || !this.strict.has(obj)) return;
        const own = Object.prototype.hasOwnProperty.call(obj, key);
        if (!own && !(Array.isArray(obj) && /^(0|[1-9]\d*)$/.test(key))) throw new NotInDialect(dateLacks(obj, key) ?? `the call has no field '${key}'`);
        if (own && (obj as Record<string, unknown>)[key] === null && this.nullRead === undefined) this.nullRead = Array.isArray(obj) ? "a fact that is null" : key;
        if (own && key === "credential" && obj === this.factsRoot) this.credentialRead = true;
    }

    /** Members this run does not have, to why (ml-member-tools.ts): the host leaves them off the facade, and reaching
     *  one is a runtime error saying so, since no approval would give the run a tool it was not built with. */
    hidden: ReadonlyMap<string, string> = new Map();
    /** Members the host gives an approved exec and never a survey: reaching one puts the script to the person, by name. */
    asking: ReadonlySet<string> = new Set();
    /** Throw when `key` is a member the script may not have here: put to the person, or the run's reason it has none. */
    private hiddenMember(key: string): void {
        if (this.asking.has(key)) throw new NotInDialect(`ml.${key} is not in the read-only dialect: it is put to the person`, { name: `ml.${key}` });
        const why = this.hidden.get(key);
        if (why) throw new Error(why);
    }

    /** Reaching a member the facade does not carry, by a READ or a destructuring. In the worker every one defers the
     *  survey to the page. On the page a read of an absent member has always been `undefined` (an existence guard
     *  reads that way), EXCEPT for the run's context: `ml.current` there would make a survey that needs both the page
     *  and the run evaluate to a plausible wrong answer (`title + undefined`) with no one asked. So that name refuses. */
    private absentRead(key: string): void {
        this.hiddenMember(key);
        if (this.realm === "worker") this.absentMl(key);
        if (key === "current") throw new NotInDialect("ml.current is the run's context, which a survey on the page does not have", { name: "ml.current" });
    }
    /** A member the facade does not carry. In the worker that defers the survey to the page; on the page it is a
     *  refusal, as it always was. */
    private absentMl(key: string): never {
        this.hiddenMember(key);
        if (this.realm === "worker") throw new NeedsPage(`ml.${key} is not available in the worker`);
        throw new NotInDialect(`method '${key}' not allowed`, { name: `ml.${key}` });
    }

    /** Build what `ml.current` reads from a snapshot: every field, all of it read-only ({@link readOnly}). `messages` is
     *  the snapshot's own array; the rest is copied, so no record the run keeps is reachable. A field this does not name
     *  (`env`, and whatever comes next) is copied whole, so nothing new is silently absent from a survey. */
    adoptCurrent(snap: CurrentSnapshot): Record<string, unknown> {
        snap.messages.forEach((m, i) => this.rows.set(m as object, i));
        const current: Record<string, unknown> = Object.assign(Object.create(null), {
            run: { ...snap.run },
            messages: snap.messages,
            meta: snap.meta.map((r) => ({ ...r })),
            log: Object.assign(snap.log.map((r) => ({ ...r })), { text: snap.log.text }),
            ...(snap.debug ? { debug: structuredClone({ userWatches: snap.debug.userWatches }) } : {}),
            ...Object.fromEntries(Object.entries(snap).filter(([k, v]) => !SPECIAL_CURRENT_FIELDS.has(k) && v !== undefined).map(([k, v]) => [k, this.plainCopy(v)])),
        });
        this.readOnly.set(current, CURRENT_READ_ONLY);
        for (const [k, v] of Object.entries(current)) this.protect(v, currentWriteText(k));
        return current;
    }

    /** Mark `v` and everything inside it read-only, with the sentence a write throws. A queue, so depth costs no stack. */
    private protect(v: unknown, say: string): void {
        const queue = [v];
        for (let n = 0; n < queue.length; n++) {
            const x = queue[n];
            if (x === null || typeof x !== "object" || this.readOnly.has(x)) continue;
            this.readOnly.set(x, say);
            for (const y of Object.values(x)) queue.push(y);
        }
    }

    /** A copy of `v`, made breadth first so a deep field cannot overflow the stack (`structuredClone`
     *  recurses). Plain objects and arrays are copied; anything else is cloned whole as a leaf. Past
     *  {@link PLAIN_COPY_NODES} objects the rest is cut to a note rather than handed over by reference. */
    private plainCopy(v: unknown): unknown {
        const fresh = (x: object): object => Array.isArray(x) ? new Array(x.length) : {};
        const plain = (x: object): boolean => Array.isArray(x) || [Object.prototype, null].includes(Object.getPrototypeOf(x));
        if (v === null || typeof v !== "object") return v;
        if (!plain(v)) return structuredClone(v);
        const seen = new Map<object, object>([[v, fresh(v)]]);
        const queue: object[] = [v];
        for (let n = 0; n < queue.length; n++) {
            const from = queue[n], to = seen.get(from) as Record<string, unknown>;
            for (const [k, x] of Object.entries(from)) {
                if (x === null || typeof x !== "object") to[k] = x;
                else if (seen.has(x)) to[k] = seen.get(x);
                else if (!plain(x)) to[k] = structuredClone(x);
                else if (seen.size >= PLAIN_COPY_NODES) to[k] = `[cut: over ${PLAIN_COPY_NODES} objects]`;
                else { seen.set(x, fresh(x)); to[k] = seen.get(x); queue.push(x); }
            }
        }
        return seen.get(v);
    }

    /** The PRINT boundary for `ml.current.messages`. Holding the context costs nothing; printing it is what spends
     *  tokens, and a model sees 500 characters of a result, so `console.log(ml.current.messages)` would show half a
     *  system prompt and nothing else. A row whose text is larger than {@link ABRIDGE_OVER} prints as a summary that
     *  names the expression printing it whole; the VALUE is untouched. Keyed to size, not role, so a large tool result
     *  abridges like the system prompt. Walks plain arrays and objects only, so anything else (an element a survey
     *  returns) passes through by reference. */
    printable(v: unknown, swaps: PrintSwap[] = [], where = "the returned value", path = "$", depth = 0, budget = { n: 20_000 }): unknown {
        if ((!this.rows.size && !this.readTokenList) || v === null || typeof v !== "object" || depth > 6 || --budget.n < 0) return v;
        // A token list prints as its tokens, as it did while a member read copied it into an Array: `JSON.stringify`
        // would give `{"0":"btn"}`. A faithful view, so no swap is recorded.
        if (this.isTokenList(v)) return Array.from(v as Iterable<string>);
        const at = this.rows.get(v);
        if (at !== undefined) {
            // EVERY SUBSTITUTION IS RECORDED HERE, by diffing what is printed against the value. The note a reader
            // gets is generated from that diff (`describeSwaps`), so a new kind of substitution is described the
            // day it is added, with no sentence of its own to write or keep true.
            const view = abridgeRow(v as Record<string, unknown>, at);
            if (view !== v) swaps.push(diffSwap(path, v as Record<string, unknown>, view as Record<string, unknown>, where));
            return view;
        }
        if (Array.isArray(v)) return v.map((x, i) => this.printable(x, swaps, where, `${path}[${i}]`, depth + 1, budget));
        if (!isWritableTarget(v)) return v;
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) out[k] = this.printable(x, swaps, where, `${path}${jsonPathKey(k)}`, depth + 1, budget);
        return out;
    }

    private refuseWrite(obj: unknown, key?: string): void {
        if (isFrozenTablePart(obj)) throw new TypeError(READ_ONLY_TABLE);
        if (obj === null || typeof obj !== "object") return;
        // `ml.current = x`, and `ml.current.messages = []`, which is told about the messages.
        if (obj === this.ml && key === "current" && Object.hasOwn(obj, key)) throw new TypeError(CURRENT_READ_ONLY);
        const say = this.readOnly.get(obj);
        if (say !== undefined) throw new TypeError(obj === this.ml?.current && key !== undefined ? currentWriteText(key) : say);
    }

    private guardKey(key: unknown): string {
        const still = this.judged.length;
        let k: string;
        try {
            if (typeof key === "symbol") throw new NotInDialect("a symbol as a property key");
            [key] = this.coerces("a computed key", key);   // a computed key is coerced with `String`, which walks an array whole
            this.scans(key);     // and a string key is hashed
            k = String(key);
        } finally { this.letGo(still); }
        if (DENIED_PROPS.has(k)) throw new Denied(`access to '${k}' is not allowed`, { name: k });
        return k;
    }

    // Read one property with the SAME mediation as readMember: a denied key throws, a function value becomes
    // the inert sentinel (never the real method — so `const { fetch } = someWindow` can't extract a live fetch),
    // a DOM collection becomes a real Array. Used by object destructuring.
    private prop(obj: unknown, key: string): unknown {
        this.guardKey(key);
        if (this.ml !== null && obj === this.ml && !Object.prototype.hasOwnProperty.call(this.ml, key)) this.absentRead(key);
        const instant = this.instantRead(obj, key);
        if (instant !== undefined) return instant;
        this.strictRead(obj, key);
        if (key === "stack" && isError(obj)) return this.errorText(obj);
        const v = (obj as any)?.[key];
        if (typeof v === "function") return METHOD_REF;
        return this.memberValue(v);
    }

    // read a member (NOT in call position). A function-valued read returns an
    // INERT sentinel, never the real method — so the common existence-guard idiom
    // `el.querySelector && el.querySelector('x')` stays in-dialect (the sentinel is
    // truthy, typeof "function"), while a method still can't be pulled off and
    // invoked past the call gate: calling the sentinel (directly or via .map)
    // throws, dropping the whole survey back to approval.
    // Evaluate a node that is a LINK in a member/call chain WITHOUT unwrapping the short-circuit sentinel,
    // so an optional access (`a?.b`) that hit nullish propagates SHORT through the rest of the chain
    // (`.c.d()`), exactly like JS: the whole chain after `?.` is skipped, not evaluated onto `undefined`.
    // A non-chain node goes through the normal eval (which never yields SHORT).
    private *evalChain(node: Node, scope: any): Ev {
        if (node.type === "Member") return yield* this.readMember(node, scope);
        if (node.type === "Call") return yield* this.evalCall(node, scope);
        return yield* this.eval(node, scope);
    }

    private *readMember(node: Node, scope: any): Ev {
        const obj = yield* this.evalChain(node.obj, scope);
        if (obj === SHORT) return SHORT;                       // an earlier `?.` short-circuited → keep skipping
        if (node.optional && obj == null) return SHORT;        // this `?.` short-circuits the rest of the chain
        const key = node.computed ? this.guardKey(yield* this.eval(node.prop, scope)) : this.guardKey(node.prop);
        if (this.ml !== null && obj === this.ml && !Object.prototype.hasOwnProperty.call(this.ml, key)) this.absentRead(key);
        const instant = this.instantRead(obj, key);
        if (instant !== undefined) return instant;
        this.strictRead(obj, key);
        if (key === "stack" && isError(obj)) return this.errorText(obj);
        const v = (obj as any)?.[key];
        if (typeof v === "function") return METHOD_REF;
        return this.memberValue(v);
    }

    /** A value as a field of an object the script built: a function the script did not write is the inert reference. */
    private inert(v: unknown): unknown { return typeof v === "function" && !this.ourFns.has(v) ? METHOD_REF : v; }

    /** What `stack` reads as on an error: its name and its message, as `Error.prototype.toString` joins them. */
    private errorText(e: Error): string {
        const { name, message } = e as { name: unknown; message: unknown };
        const n = typeof name === "string" ? name : "Error", m = typeof message === "string" ? message : "";
        return this.sized(n && m ? `${n}: ${m}` : n || m);
    }

    /** A member's value as the script holds it. Uniformly with querySelectorAll (evalCall), a collection PROPERTY
     *  (.children/.rows/.cells/…) reads as a real Array, so `el.children.map(…)` works like `qsa('x').map(…)`. A token list
     *  (`classList`) stays itself, so `contains` answers; it is printed as its tokens ({@link printable}). */
    private memberValue(v: unknown): unknown {
        if (this.isTokenList(v)) { this.readTokenList = true; return v; }
        return isDomCollection(v, this.isTokenList) ? this.domArray(v as ArrayLike<unknown>) : v;
    }
    /** A NodeList or HTMLCollection as a real Array, charged its length BEFORE the copy: the copy is made after the
     *  new-array charge a host call's result gets, so `querySelectorAll('*')` on a huge page copied it for one step. */
    private domArray(v: ArrayLike<unknown>): unknown[] {
        this.tick(Math.floor(v.length / HOST_COPY_ELEMENTS_PER_STEP));
        return Array.from(v);
    }

    /** Copy `src`'s OWN ENUMERABLE properties into `into`, for a spread or a pattern's rest: each through the member-read
     *  guard (denied props throw; a function value is the inert sentinel, so neither can launder a live method into a plain
     *  object) and for a step. null, undefined and numbers give nothing.
     *  @param but the names left out */
    private copyFields(src: unknown, into: Record<string, unknown>, but?: ReadonlySet<string>): Record<string, unknown> {
        const named = this.credentialRead;
        const from = Object(src);   // nothing of null and undefined
        // The names are taken once, and each is asked for again at its turn: a getter read before it may have deleted it.
        for (const k of Object.getOwnPropertyNames(from)) { this.tick(); if (!but?.has(k) && Object.prototype.propertyIsEnumerable.call(from, k)) into[k] = this.prop(src, k); }
        this.credentialRead = named;   // it takes every field and names none
        return into;
    }

    /** `Object.assign`: each field is written as `o[k] = v` writes one, so a key that assignment asks for asks here, a symbol included.
     *  A value is a mediated read, but for an arrow of the script's, which an assignment keeps. */
    private assigned([into, ...sources]: readonly unknown[]): unknown {
        const named = this.credentialRead;
        for (const src of sources) {
            const from = Object(src), enumerable = (k: PropertyKey): boolean => Object.prototype.propertyIsEnumerable.call(from, k);
            if (Object.getOwnPropertySymbols(from).some(enumerable)) throw new NotInDialect("Object.assign from an object with a symbol key");
            for (const k of Object.getOwnPropertyNames(from)) {
                this.tick();
                if (!enumerable(k)) continue;
                const held = Object.getOwnPropertyDescriptor(from, k)?.value;
                const v = typeof held === "function" && this.ourFns.has(held) ? (this.guardKey(k), held) : this.prop(src, k);
                (into as Record<string, unknown>)[k] = v;
            }
        }
        this.credentialRead = named;   // it takes every field and names none
        return into;
    }

    // Bind a destructuring pattern (`const {a,b} = …`, `([a,b]) => …`) MEDIATED: every extracted property goes
    // through `this.prop` (a denied key like `constructor`/`__proto__` throws; a live method → the inert
    // METHOD_REF sentinel), so you can GET a property but not USE it to escape. Shared by VarDecl + arrow params.
    private bindPattern(scope: any, pattern: Node, val: unknown, isConst = false): void {
        const bind = (name: string, v: unknown): void => { scope[name] = v; if (isConst) this.markConst(scope, name); };
        if (pattern.type === "ArrayPattern") {
            const arr = Array.isArray(val) ? val
                // Only as many as there are names, so the rest stays in the iterator.
                : this.isIterator(val) ? this.taken(val, pattern.rest ? Infinity : (pattern.elems as unknown[]).length)
                : (val != null && typeof (val as any)[Symbol.iterator] === "function") ? this.sized(this.copied(val))
                    : (() => { throw new TypeError("cannot destructure a non-iterable value"); })();
            (pattern.elems as (string | null)[]).forEach((name, i) => { if (name) bind(name, this.prop(arr, String(i))); });
            if (pattern.rest) {
                this.tick(Math.floor(Math.max(0, arr.length - (pattern.elems as unknown[]).length) / HOST_COPY_ELEMENTS_PER_STEP));
                bind(pattern.rest as string, this.own(arr.slice((pattern.elems as unknown[]).length)));
            }
        } else {   // ObjectPattern — each key read through the member-read guard (denied → throw, method → inert)
            if (pattern.rest && val == null) throw new TypeError(`cannot destructure ${val} with a rest`);
            for (const k of pattern.keys as string[]) bind(k, this.prop(val, k));
            if (pattern.rest) bind(pattern.rest as string, this.own(this.copyFields(val, {}, new Set(pattern.keys as string[]))));
        }
    }


    /** Apply one binary operator. Shared by `a + b` and by `a += b`, so the compound form cannot quietly skip
     *  `sized` — which is the guard that stops a loop building an unbounded string one concatenation at a time. */
    private applyBinary(op: string, l: any, r: any): unknown {
        if (this.realm === "policy" && (dateMs(l) !== undefined || dateMs(r) !== undefined)) return dateOperator(op, l, r);
        const still = this.judged.length;
        try { return this.operate(op, l, r); } finally { this.letGo(still); }
    }
    private operate(op: string, l: any, r: any): unknown {
        // `===` and `!==` never coerce, nor does `==` between two objects or against null; every other operator may call
        // an object operand's `toString`.
        const loose = op === "==" || op === "!=";
        // In a POLICY a coercing comparison is where a quiet mistake becomes a grant (`"0" == 0`), so it is refused there.
        if (loose && this.realm === "policy") throw new NotInDialect(`${op} coerces; compare with ${op}=`);
        // So does an ordering between a string and a number (`c.n < "10"`): refused there too.
        if (this.realm === "policy" && (op === "<" || op === ">" || op === "<=" || op === ">=") && typeof l !== typeof r)
            throw new NotInDialect(`${op} between a ${typeof l} and a ${typeof r} coerces`);
        if (op !== "===" && op !== "!==" && !(loose && (l == null || r == null || (typeof l === "object") === (typeof r === "object")))) [l, r] = this.coerces(`the operator ${op}`, l, r);
        // A string operand of anything but `+` (a rope stays O(1) there) is flattened and compared or parsed: charged its
        // length. `===` between strings of different lengths answers from the lengths alone.
        if (op === "===" || op === "!==") { if (typeof l === "string" && typeof r === "string" && l.length === r.length) this.scans(l, r); }
        else if (op !== "+") this.scans(l, r);
        switch (op) {
            case "===": return l === r; case "!==": return l !== r;
            case "==": return l == r; case "!=": return l != r;
            case "<": return l < r; case ">": return l > r;
            case "<=": return l <= r; case ">=": return l >= r;
            case "+": return this.sized(l + r); case "-": return l - r;
            case "*": return l * r; case "/": return l / r; case "%": return l % r;
            // A NUMBER power is one O(1) operation. A BigInt one grows with the exponent inside a single host
            // operation no step budget sees, so it is refused outright (BigInt is not reachable in the dialect
            // today; this keeps it that way if it ever becomes so).
            case "**":
                if (typeof l === "bigint" || typeof r === "bigint") throw new NotInDialect("a BigInt power is not bounded");
                return l ** r;
            // Two 32-bit numbers, one operation. A BigInt's `<<` grows with its right side, so a BigInt asks; its `>>>` is the
            // TypeError JavaScript gives.
            case ">>>": return l >>> r;
            case "~": case "&": case "|": case "^": case "<<": case ">>":
                if (typeof l === "bigint" || typeof r === "bigint") throw new NotInDialect(BIGINT_BITS);
                return op === "~" ? ~l : op === "&" ? l & r : op === "|" ? l | r : op === "^" ? l ^ r : op === "<<" ? l << r : l >> r;
        }
        throw new NotInDialect(`operator ${op}`);
    }

    /** Which scope FRAME actually holds this binding, or null when nothing does. Frames are a prototype chain of
     *  plain objects, one per block / loop iteration / arrow call; the one at the end — the host's `document`,
     *  `ml`, `Math`, `console` — is built with `Object.create(null)`, so a null prototype IS the test for "this
     *  name belongs to the environment, not to the script". */
    private frameOf(scope: any, name: string): any {
        for (let f = scope; f; f = Object.getPrototypeOf(f)) if (Object.prototype.hasOwnProperty.call(f, name)) return f;
        return null;
    }
    /** Record that a name was declared `const` in this frame. The set is an OWN, non-enumerable property: read
     *  through the prototype chain it would be the ENCLOSING frame's set, and marking there would make an inner
     *  `const x` freeze an outer `let x` that merely shares its name. */
    private markConst(frame: any, name: string): void {
        if (!Object.prototype.hasOwnProperty.call(frame, CONSTS))
            Object.defineProperty(frame, CONSTS, { value: new Set<string>(), enumerable: false, configurable: true });
        (frame[CONSTS] as Set<string>).add(name);
    }
    private isConst(frame: any, name: string): boolean {
        return Object.prototype.hasOwnProperty.call(frame, CONSTS) && (frame[CONSTS] as Set<string>).has(name);
    }
    /** The frame a BARE NAME may be written to. The whole extension is this function: a binding the script itself declared has no
     *  existence outside the evaluator, so writing to one cannot be observed by the page — which is the same
     *  argument that already lets a script build an array and push to it. Everything else is refused, and the
     *  three refusals are each a different way the page could otherwise be reached: the environment's own names
     *  (`document = …`), a name nothing declared (an implicit global, which in real JS creates one), and a
     *  `const`, where accepting it would make the dialect compute a value real JavaScript would not. */
    // The names earlier execs left, in a frame between the environment's and the script's own (docs/spec/ONE_EXECUTOR.md
    // section 9). A read-only exec's are built owned, so they may be changed in place. An approved exec's (`keptHome`) are
    // built NOT owned and refuse assignment: this is a copy, and an edit here would leave the live value as it was.
    private keptFrame: any = null;
    private keptHome = new Set<string>();
    private keptDeletable = new Set<string>();
    /** The names the script deleted, for the report. */
    readonly keptDeleted = new Set<string>();
    /**
     * Bind the names earlier execs left.
     * @param root the environment's frame
     * @param given each name the script uses: its checked copy, whether an approved exec's, whether a const
     * @param deletable the names `delete` may drop
     * @returns the frame the script's own goes over
     */
    bindKept(root: any, given: ReadonlyMap<string, GivenName>, deletable: Iterable<string>): any {
        const frame = this.keptFrame = Object.create(root);
        this.keptDeletable = new Set(deletable);
        for (const [name, g] of given) {
            if (name in root) continue;   // never in front of a name of the environment's
            frame[name] = buildCopy(g.copy, g.home ? undefined : (o) => { this.owned.add(o); });
            if (g.home) this.keptHome.add(name); else if (g.isConst) this.markConst(frame, name);
        }
        return frame;
    }
    /** A name the reader marked `early` is declared further down than this function reads it. Until that declaration has
     *  run, only the environment's or an earlier exec's name of that spelling is there, and JavaScript would not read it. */
    private reached(node: Node, scope: any): void {
        if (!node.early) return;
        const frame = this.frameOf(scope, node.name);
        if (!frame || frame === this.keptFrame || Object.getPrototypeOf(frame) === null) throw new NotInDialect(`'${node.name}' is used before its declaration`, { name: node.name });
    }
    private writableFrame(scope: any, target: Node): any {
        this.reached(target, scope);
        const name: string = target.name;
        const frame = this.frameOf(scope, name);
        if (!frame) throw new Denied(`'${name}' is not declared in this script — assignment never creates a binding here`, { name });
        if (Object.getPrototypeOf(frame) === null) throw new Denied(`'${name}' belongs to the page's environment and cannot be assigned to`, { name });
        if (this.isConst(frame, name)) throw new NotInDialect(`'${name}' was declared const`);
        if (frame === this.keptFrame && this.keptHome.has(name)) throw new Denied(`'${name}' is an approved exec's: declare it again, or ask`, { name });
        return frame;
    }
    *eval(node: Node, scope: any): Ev {
        this.tick();
        // The line of the statement currently executing, so a runtime throw can say WHERE. Only statements
        // carry one (parseStatement stamps them), and a nested statement overwrites it on the way in without
        // restoring on the way out — which is right: the innermost statement that was running IS the answer.
        if (node.ln !== undefined) this.line = node.ln;
        // WHERE on the line it threw: the innermost node that has an offset and was running when the throw passed
        // through it. A throw a script catches is not a failure, so the Try case clears this before its handler.
        try {
            switch (node.type) {
                case "Program": {
                    let last: unknown;
                    for (const s of node.body) {
                        const v = yield* this.eval(s, scope);
                        if (v && typeof v === "object" && RETURN in (v as object)) return (v as any)[RETURN];
                        if (s.type === "ExprStmt") last = v;
                    }
                    return last;
                }
                case "Block": {
                    const child = Object.create(scope);
                    for (const s of node.body) {
                        const v = yield* this.eval(s, child);
                        if (completed(v)) return v;   // propagate a return, a break or a continue upward
                    }
                    return undefined;
                }
                case "ExprBody": return yield* this.eval(node.expr, scope);
                case "ExprStmt": return yield* this.eval(node.expr, scope);
                // A taken branch may `return` — pass its RETURN wrapper up to the block/program loop.
                case "If": {
                    if (yield* this.eval(node.test, scope)) return yield* this.eval(node.cons, scope);
                    if (node.alt) return yield* this.eval(node.alt, scope);
                    return undefined;
                }
                case "VarDecl": {
                    const val = yield* this.eval(node.init, scope);
                    if (node.pattern) { this.bindPattern(scope, node.pattern, val, node.kind === "const"); return undefined; }
                    scope[node.name] = val;
                    if (node.kind === "const") this.markConst(scope, node.name);
                    return undefined;
                }
                case "ForOf": {
                    const over = yield* this.eval(node.iter, scope);
                    // One item a turn, so a loop that is left leaves the rest for the next walk.
                    const iterable = this.isIterator(over) ? { [Symbol.iterator]: () => ({ next: () => this.nextOf(over) }) } : this.walked("for…of", over);
                    // Must be iterable — a non-iterable throws a catchable TypeError, not a guard error. Every
                    // iterable reachable here is FINITE (arrays, NodeLists, strings, Array(n).keys()…): no
                    // generator syntax, and `Symbol` isn't in scope, so no infinite iterator can be built — the
                    // same termination property spread already relies on. The body is mediated like any code.
                    if (iterable == null || typeof (iterable as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== "function")
                        throw new TypeError("for…of over a non-iterable value");
                    // HELD for the loop's whole life, released however it ends (return, throw, a closed generator):
                    // the body may read the collection but not change it, so the iteration cannot outrun itself.
                    this.hold(iterable);
                    try {
                        for (const item of iterable as Iterable<unknown>) {
                            this.tick();
                            const child = Object.create(scope);   // fresh per-iteration binding (const semantics)
                            if (node.pattern) this.bindPattern(child, node.pattern, item, node.kind === "const");
                            else {
                                child[node.name] = item;
                                if (node.kind === "const") this.markConst(child, node.name);
                            }
                            const v = yield* this.eval(node.body, child);
                            if (v === BREAK) return undefined;
                            if (v !== CONTINUE && completed(v)) return v;   // a `return` breaks out + propagates
                        }
                    } finally { this.release(iterable); }
                    return undefined;
                }
                // `while` and `do…while`: every turn spends a step like any node (the test and the body are nodes too),
                // so STEP_BUDGET bounds the loop however the test is written. Nothing is held: the body may change what
                // the test reads, and that is what a counter is.
                case "While": {
                    while (true) {
                        this.tick();
                        if (!(yield* this.eval(node.test, scope))) return undefined;
                        const v = yield* this.eval(node.body, scope);
                        if (v === BREAK) return undefined;
                        if (v !== CONTINUE && completed(v)) return v;
                    }
                }
                case "DoWhile": {
                    while (true) {
                        this.tick();
                        const v = yield* this.eval(node.body, scope);
                        if (v === BREAK) return undefined;
                        if (v !== CONTINUE && completed(v)) return v;
                        if (!(yield* this.eval(node.test, scope))) return undefined;
                    }
                }
                // `for (init; test; update)`, bounded as `while` is. A `let` of its head is copied into a new frame before each
                // turn's test, so a function made in one turn keeps that turn's value, as in JavaScript; a copy spends a step.
                case "For": {
                    let frame = Object.create(scope);
                    for (const d of node.init) yield* this.eval(d, frame);
                    const turn = (): void => {
                        if (!node.turns.length) return;
                        const next = Object.create(scope);
                        for (const name of node.turns) { this.tick(); next[name] = frame[name]; }
                        frame = next;
                    };
                    for (turn(); ; turn(), node.update && (yield* this.eval(node.update, frame))) {
                        this.tick();
                        if (!(yield* this.eval(node.test, frame))) return undefined;
                        const v = yield* this.eval(node.body, frame);
                        if (v === BREAK) return undefined;
                        if (v !== CONTINUE && completed(v)) return v;
                    }
                }
                // The cases are tried in the order written, `default` last wherever it stands, and run forward from the one taken
                // until a `break`. A `continue` and a `return` go on outward.
                case "Switch": {
                    const value = yield* this.eval(node.value, scope), inside = Object.create(scope);
                    let at = -1;
                    for (let i = 0; i < node.cases.length && at < 0; i++) {
                        this.tick();
                        if (node.cases[i].test && this.applyBinary("===", value, yield* this.eval(node.cases[i].test, inside))) at = i;
                    }
                    if (at < 0) at = node.cases.findIndex((c: Node) => !c.test);
                    if (at >= 0) for (const c of node.cases.slice(at)) for (const s of c.body) {
                        const v = yield* this.eval(s, inside);
                        if (v === BREAK) return undefined;
                        if (completed(v)) return v;
                    }
                    return undefined;
                }
                // The nearest loop around it, or `switch` for a `break`, takes it: JavaScript has neither outside one, nor across a function.
                case "Break": return BREAK;
                case "Continue": return CONTINUE;
                case "Return": return { [RETURN]: yield* this.eval(node.arg, scope) };
                // `await X` — hand X to the driver, which awaits it (identity on a non-promise). The sync
                // driver has no way to, so an await inside a host callback (.map/.filter) falls out of dialect.
                case "Await": return yield yield* this.eval(node.arg, scope);
                case "Lit": return node.value;
                // A regex literal → a real RegExp. Pure value: no realm walk-back (its props are source/flags/
                // lastIndex — none in DENIED_PROPS is needed), and it can only be USED via allowlisted methods
                // (String.match/replace/split or RegExp.test/exec). An invalid pattern throws → falls back to approval.
                case "Regex": {
                    const risk = riskyRegex(node.pattern);
                    if (risk) throw new NotInDialect(`a regex that could backtrack without end (${risk})`);
                    let re: RegExp;
                    try { re = new RegExp(node.pattern, node.flags); } catch { throw new NotInDialect("invalid regex"); }
                    this.made.add(re);
                    return re;
                }
                case "Ident": {
                    this.reached(node, scope);
                    if (node.name in scope) return scope[node.name];
                    throw new Denied(`'${node.name}' is not available`, { name: node.name });
                }
                case "Array": {
                    const arr: unknown[] = [];
                    for (const e of node.elements) {
                        if (e.type === "Spread") { for (const v of this.spreads(yield* this.eval(e.arg, scope))) { this.tick(); arr.push(v); } }
                        else arr.push(yield* this.eval(e, scope));
                    }
                    return this.own(this.sized(arr));
                }
                case "Object": {
                    const o: Record<string, unknown> = {};
                    for (const p of node.props) {
                        if ("spread" in p) {
                            this.copyFields(yield* this.eval(p.spread, scope), o);
                        } else {
                            o[p.key] = this.inert(yield* this.eval(p.value, scope));
                        }
                    }
                    return this.own(o);
                }
                case "Arrow": {
                    const self = this;
                    // The value form: a plain function, because this is what a host method gets handed
                    // (`arr.map(fn)`) and those invoke it SYNCHRONOUSLY. A direct call goes through
                    // ourFns/callArrow instead, so only the callback case is restricted.
                    const fn = function (...args: unknown[]) {
                        // Called by a host method that COERCES what it returns (COERCES_CALLBACK): walked before the host gets it.
                        const coerced = self.coercingAt === self.depth;
                        // A callback's steps are the cell's own, not the host call's that runs it (CELL_FACTS.md, `charged`).
                        const host = self.chargeTo;
                        self.chargeTo = null;
                        let ret: unknown;
                        try { ret = runSync(self.callArrow(node, scope, args)); } finally { self.chargeTo = host; }
                        if (self.answeringAt === self.depth) self.answersOurs(ret);
                        if (coerced) self.expands(ret);
                        // `Object.groupBy` makes a key of what it answers, as `o[k]` does.
                        if (self.groupingAt === self.depth) ret = self.answered(() => self.toKey("Object.groupBy", ret));
                        const rep = self.replacing;
                        if (rep !== null && rep.depth === self.depth) ret = self.replaced(rep, ret, args[0]);
                        if (coerced && self.coercingFor === "stringify") self.writesAsData(ret, boxProtos());
                        return coerced && (self.coercingFor === "sort" || self.coercingFor === "toSorted") ? self.answered(() => self.toNumber("a sort comparator", ret)) : ret;
                    };
                    this.ourFns.set(fn, { node, scope });
                    return fn;
                }
                case "New": {
                    // The constructor is the builtin, so one the script binds (`own`, from the reader) or an earlier exec left asks.
                    const front = this.frameOf(scope, node.ctor);
                    if (node.own || front && Object.getPrototypeOf(front) !== null) throw new NotInDialect(`new ${node.ctor}(): '${node.ctor}' is a name you declared; rename it`, { name: node.ctor });
                    const ctor = SAFE_CONSTRUCTORS[node.ctor];
                    // A policy's Date is its own (policy-date.ts): the judgement's instant, never the host's clock.
                    if (node.ctor === "Date" && this.realm === "policy") return this.markStrict(newPolicyDate(yield* this.evalArgs(node.args, scope), this.clock));
                    if (!ctor) throw new Denied(`new ${node.ctor}() is not allowed — only pure builtins (Set, Map, Array, Date, RegExp, …)`, { name: node.ctor });
                    // A script-CREATED instance is owned (not an argument handed back: `new Object(o)` is `o`), so its own mutators (Set.add / Map.set/…) pass the
                    // MUTATING_METHODS gate. Mark it directly, not via own(): a Set/Map's prototype isn't
                    // Object.prototype, so own()'s isWritableTarget check would skip it. (Assignment `o[k]=v`
                    // stays restricted to plain objects/arrays — the Assign case re-checks isWritableTarget.)
                    const args = yield* this.evalArgs(node.args, scope);
                    for (const a of args) this.noteNulls(a);
                    this.allocation(node.ctor, args);
                    // A constructor that converts its argument (`new Date(o)`, `new RegExp(o)`) judges it like any other conversion.
                    const at = Object.hasOwn(CTOR_CONVERTS, node.ctor) ? CTOR_CONVERTS[node.ctor] : undefined;
                    const still = this.judged.length;
                    let inst: any;
                    try {
                        if (at !== undefined) args.forEach((a, i) => { if (at === "all" || at.includes(i)) args[i] = this.converts(`new ${node.ctor}`, a, node.ctor === "RegExp" && i === 0); });
                        if (CTOR_ITERABLES.has(node.ctor) && args.length) args[0] = this.iterates(`new ${node.ctor}`, args[0]);
                        if (node.ctor === "RegExp") this.patternArg(isRegExp(args[0]) ? String(args[0].source) : args[0]);
                        for (const a of args) if (ONE_LEVEL_CTORS.has(node.ctor)) this.shallow(a, node.ctor); else this.expands(a);
                        inst = new ctor(...args);
                    } finally { this.letGo(still); }
                    if (inst !== null && typeof inst === "object" && buildsResult("new", node.ctor, args, inst)) this.owned.add(inst as object);
                    return this.sized(inst);
                }
                case "Assign": {
                    // A BARE NAME must resolve to a binding the SCRIPT declared (setIdent holds that line): the
                    // environment's own names sit in a null-prototype frame and are refused there, an undeclared name
                    // is refused rather than created, and a `const` is refused so the dialect never computes a value
                    // real JavaScript would not.
                    if (node.target.type === "Ident") {
                        // The TARGET is checked before anything is computed. `ml += 1` would otherwise coerce the
                        // facade on its way to a refusal and report "Cannot convert object to primitive value" — a
                        // runtime error about the wrong thing, where the answer is that the name is not the script's.
                        const frame = this.writableFrame(scope, node.target);
                        // `a += f()` adds to what `a` held BEFORE `f` ran, as in JavaScript.
                        const before = node.op === "=" ? undefined : frame[node.target.name];
                        const rhs = yield* this.eval(node.value, scope);
                        const val = node.op === "=" ? rhs : this.applyBinary(node.op, before, rhs);
                        frame[node.target.name] = val;
                        return val;
                    }
                    // MEMBER: the target must be a container the SCRIPT CREATED (`owned`) with a non-denied key
                    // (guardKey). So a write can never touch a DOM node, a page array, a host object, `window`, the
                    // scope, or the realm (__proto__/constructor/prototype) — assignment stays read-only w.r.t. the page.
                    if (node.target.type !== "Member")
                        throw new NotInDialect("assignment is allowed only to a name you declared, or to a property of an object/array you built (o[k] = v)");
                    const obj: any = yield* this.eval(node.target.obj, scope);
                    const key = node.target.computed ? this.guardKey(yield* this.eval(node.target.prop, scope)) : this.guardKey(node.target.prop);
                    this.refuseWrite(obj, key);
                    // owned AND a plain object/array: a script-created Set/Map is owned (so its mutator METHODS
                    // work) but is NOT a valid `o[k]=v` target — mutate it through .add/.set, not property writes.
                    if (!this.owned.has(obj) || !isWritableTarget(obj))
                        throw new Denied("can only assign to an object or array you built — never a DOM node, a page object, or the environment");
                    this.notIterating(obj, "assign into");
                    const before = node.op === "=" ? undefined : this.prop(obj, key);
                    const rhs = yield* this.eval(node.value, scope);
                    const val = node.op === "=" ? rhs : this.applyBinary(node.op, before, rhs);
                    this.changes(obj);
                    obj[key] = this.inert(val);
                    return val;
                }
                // `n++` / `--o.count`: the same two mediated targets as an assignment, and the same refusals. Postfix
                // evaluates to the value BEFORE the change, which is why this is not parsed as `n += 1`.
                case "Update": {
                    const delta = node.op === "+" ? 1 : -1;
                    if (node.arg.type === "Ident") {
                        const frame = this.writableFrame(scope, node.arg);
                        const before = this.toNumber(node.op + node.op, frame[node.arg.name]);
                        frame[node.arg.name] = before + delta;
                        return node.prefix ? before + delta : before;
                    }
                    if (node.arg.type !== "Member") throw new NotInDialect("++ and -- apply to a name you declared or to a property of an object you built");
                    const obj: any = yield* this.eval(node.arg.obj, scope);
                    const key = node.arg.computed ? this.guardKey(yield* this.eval(node.arg.prop, scope)) : this.guardKey(node.arg.prop);
                    this.refuseWrite(obj, key);
                    if (!this.owned.has(obj) || !isWritableTarget(obj))
                        throw new Denied("can only assign to an object or array you built — never a DOM node, a page object, or the environment");
                    this.notIterating(obj, "assign into");
                    const before = this.toNumber(node.op + node.op, this.prop(obj, key));
                    this.changes(obj);
                    obj[key] = before + delta;
                    return node.prefix ? before + delta : before;
                }
                case "Unary": {
                    const a = yield* this.eval(node.arg, scope);
                    if (node.op === "-" || node.op === "+") return this.toNumber(`unary ${node.op}`, a, node.op === "-");
                    if (node.op === "~") return this.applyBinary("~", a, 0);
                    if (node.op === "!") return !a;
                    return typeof a;
                }
                case "DeleteName": {
                    // Only an earlier exec's name, and only where nothing nearer has the name: the script's own binding is
                    // the language's to keep. Nothing leaves the evaluator before the script has been answered.
                    const frame = this.frameOf(scope, node.name);
                    if (!this.keptDeletable.has(node.name) || (frame && frame !== this.keptFrame))
                        throw new NotInDialect(`delete ${node.name}: not a name an earlier exec left`, { name: node.name });
                    if (frame) delete frame[node.name];
                    this.keptDeleted.add(node.name);
                    return true;
                }
                case "Logical": {
                    const l = yield* this.eval(node.left, scope);
                    if (node.op === "&&") return l ? yield* this.eval(node.right, scope) : l;
                    if (node.op === "||") return l ? l : yield* this.eval(node.right, scope);
                    return l != null ? l : yield* this.eval(node.right, scope);   // ??
                }
                case "Binary": {
                    const l: any = yield* this.eval(node.left, scope), r: any = yield* this.eval(node.right, scope);
                    return this.applyBinary(node.op, l, r);
                }
                case "Cond": return (yield* this.eval(node.cond, scope)) ? yield* this.eval(node.cons, scope) : yield* this.eval(node.alt, scope);
                // The chain result is CONSUMED here (not another chain link) → unwrap a short-circuit to undefined.
                case "Member": { const v = yield* this.readMember(node, scope); return v === SHORT ? undefined : v; }
                case "Call": { const v = yield* this.evalCall(node, scope); return v === SHORT ? undefined : v; }
                case "Template": {
                    // Concatenate quasi[0] expr[0] quasi[1] … — String() coercion, exactly like JS.
                    let out = node.quasis[0];
                    for (let k = 0; k < node.exprs.length; k++) {
                        const part = yield* this.eval(node.exprs[k], scope), still = this.judged.length;
                        try { out = this.sized(out + String(this.coerces("a template", part)[0]) + node.quasis[k + 1]); } finally { this.letGo(still); }
                    }
                    return out;
                }
                case "Try": {
                    // A NotInDialect/Denied is a GUARD signal, not a program error — it must ALWAYS reach the
                    // driver so the survey escalates to the human gate. A user catch/finally can never swallow
                    // it (that's the whole safety property); a normal throw (a DOM op, JSON.parse, …) IS caught.
                    let result: unknown, guardErr: NotInDialect | Denied | ResourceStop | null = null, otherErr: unknown, hasOther = false;
                    try {
                        result = yield* this.eval(node.block, scope);   // undefined or a completion
                    } catch (e) {
                        if (isGuard(e)) guardErr = e;
                        else if (node.handler) {
                            const child = Object.create(scope);
                            if (node.param) child[node.param] = e;
                            this.failAt = -1;   // caught: where it threw is no longer the script's failure
                            try { result = yield* this.eval(node.handler, child); }
                            catch (e2) { if (isGuard(e2)) guardErr = e2; else { otherErr = e2; hasOther = true; } }
                        } else { otherErr = e; hasOther = true; }
                    }
                    // A resource stop runs no `finally`, whatever its kind: a stop discards the cell, so nothing of the cell
                    // runs after it (a finalizer after a size stop could otherwise loop on until the budget).
                    if (node.finalizer && !(guardErr instanceof ResourceStop)) {
                        // A throw from the finalizer is stamped where IT threw, not where the held throw did; the held
                        // position comes back only when the finalizer finishes.
                        const held = this.failAt;
                        this.failAt = -1;
                        let f: unknown;
                        try { f = yield* this.eval(node.finalizer, scope); }
                        catch (e3) {
                            // A finalizer's own throw replaces a held ERROR, as in JS, but never a held denial: that
                            // would turn an escalation into a script error. Nor does a bound the finalizer trips: a held
                            // refusal still goes to the gate. Its own refusal stands either way.
                            if (guardErr && (!isGuard(e3) || e3 instanceof ResourceStop)) { this.failAt = held; throw guardErr; }
                            throw e3;
                        }
                        this.failAt = held;
                        // A `return`, `break` or `continue` in finally overrides a normal result/throw — but NEVER a guard denial.
                        if (!guardErr && completed(f)) { if (hasOther) this.failAt = -1; return f; }
                    }
                    if (guardErr) throw guardErr;   // escalate — no try/catch/finally can paper over a denial
                    if (hasOther) throw otherErr;
                    return result;                  // undefined or a completion (propagates up the block loop)
                }
            }
            throw new NotInDialect(`node '${node.type}'`);
        } catch (e) {
            if (this.failAt < 0 && node.at !== undefined) this.failAt = node.at;
            throw e;
        }
    }

    // Evaluate call arguments, expanding spread (`f(...args)`).
    /** What `...v` walks, refused when it is an iterator that is not the script's ({@link walked}). */
    private spreads(v: unknown): Iterable<unknown> { return this.walked("a spread", v) as Iterable<unknown>; }
    private *evalArgs(args: Node[], scope: any): Ev<unknown[]> {
        const out: unknown[] = [];
        for (const a of args) {
            if (a.type === "Spread") { for (const v of this.spreads(yield* this.eval(a.arg, scope))) { this.tick(); out.push(v); } }
            else out.push(yield* this.eval(a, scope));
        }
        return out;
    }

    // Invoke one of OUR arrows: bind the params in a child scope and evaluate its body. The depth
    // guard unwinds in `finally`, which runs even when the sync driver closes the generator early.
    private *callArrow(node: Node, scope: any, args: unknown[]): Ev {
        if (++this.depth > MAX_CALL_DEPTH) { this.depth--; throw new ResourceStop("depth"); }
        try {
            const child = Object.create(scope);
            (node.params as (string | Node)[]).forEach((p, idx) => {
                if (typeof p === "string") child[p] = args[idx];
                else this.bindPattern(child, p, args[idx]);   // a destructuring param `([a,b])` / `({a,b})` — mediated
            });
            const r = yield* this.eval(node.body, child);
            return r && typeof r === "object" && RETURN in (r as object) ? (r as any)[RETURN] : r;
        } finally { this.depth--; }
    }

    /** Call one of the script's OWN functions with host-supplied arguments (a policy is called with `c`). Anything
     *  else is not a policy. */
    *callOwn(fn: unknown, args: unknown[]): Ev {
        const ours = typeof fn === "function" ? this.ourFns.get(fn as Function) : undefined;
        if (!ours) throw new NotInDialect("a policy is a function of the call: (c) => …");
        return yield* this.callArrow(ours.node, ours.scope, args);
    }

    private *evalCall(node: Node, scope: any): Ev {
        const callee = node.callee;
        // obj.method(args) — the common case. Allowlisted method names only.
        if (callee.type === "Member") {
            let obj: any = yield* this.evalChain(callee.obj, scope);
            if (obj === SHORT) return SHORT;                    // the receiver chain short-circuited → skip the call
            if (callee.optional && obj == null) return SHORT;
            const key = callee.computed ? this.guardKey(yield* this.eval(callee.prop, scope)) : this.guardKey(callee.prop);
            // The `ml` facade carries its OWN allowlist — it holds nothing but the read-only API methods,
            // so "is it on the facade" is the whole check. Their names deliberately never join
            // ALLOWED_METHODS, which is keyed by NAME across every object in scope.
            const onMl = this.ml !== null && obj === this.ml;
            // `ml.answer` is a curate-only facade with its OWN allowlist (ANSWER_METHODS), identified by identity
            // like `onMl` — so add/remove/clear/dump run on IT, and nothing else. Its methods deliberately never
            // join ALLOWED_METHODS (so `x.remove()`/`x.dump()` on a page object stay out of dialect).
            const onAnswer = this.ml !== null && obj != null && obj === (this.ml as Record<string, unknown>).answer;
            // `ml.sh` — the worker's program runner, with its OWN allowlist (SH_READONLY_METHODS: run, read), by identity too.
            const onSh = this.ml !== null && obj != null && obj === (this.ml as Record<string, unknown>).sh;
            // `ml.tasks` — a task's output, with its OWN allowlist (TASKS_READONLY_METHODS: tail), by identity too.
            const onTasks = this.ml !== null && obj != null && obj === (this.ml as Record<string, unknown>).tasks;
            // `ml.vars` — the run's kept values, with its OWN allowlist (VARS_READONLY_METHODS), by identity too. Its `set` and
            // `delete` change the script's buffer in the worker, so the rules for writing into a container do not apply.
            const onVars = this.ml !== null && obj != null && obj === (this.ml as Record<string, unknown>).vars;
            // `ml.fs` — the run's files, with its OWN allowlist (FS_READONLY_METHODS: the reads), by identity too.
            const onFs = this.ml !== null && obj != null && obj === (this.ml as Record<string, unknown>).fs;
            // `ml.view` — compiling a view, with its OWN allowlist (VIEW_READONLY_METHODS: compile), by identity too.
            const onView = this.ml !== null && obj != null && obj === (this.ml as Record<string, unknown>).view;
            // THE CURATED FACADES FIRST, where absence is a REFUSAL rather than a typo. `ml` holds only the
            // read-only API, and `ml.answer` only its four curate methods — the real `window.ml` has
            // `setModel`/`chat`/`pythonExec`, so a missing name here means "the dialect withheld it", which
            // is precisely the thing a human may want to approve. Escalate, never explain it away.
            // A STRICT facade object (the policy realm's `c.effects`) carries its own callables, put there by
            // `evalPolicy` alone, so an own function is the whole check, and a name it lacks is a refusal like any
            // other field it lacks. A strict ARRAY's methods are the array kind's, gated below as on any array.
            const onStrict = obj !== null && typeof obj === "object" && this.strict.has(obj) && !Array.isArray(obj);
            if (onStrict) this.strictRead(obj, key);
            if (onMl) {
                if (!Object.prototype.hasOwnProperty.call(this.ml, key)) this.absentMl(key);
            } else if (onStrict) {
                if (typeof obj[key] !== "function") throw new TypeError(`${key} is not a function on the call`);
            } else if (onAnswer) {
                if (!ANSWER_METHODS.has(key)) throw new NotInDialect(`method '${key}' not allowed`, { name: `ml.answer.${key}` });
            } else if (onSh) {
                if (!SH_READONLY_METHODS.has(key)) throw new NotInDialect(`ml.sh.${key} is not in the read-only dialect: it is put to the person`, { name: `ml.sh.${key}` });
            } else if (onTasks) {
                if (!TASKS_READONLY_METHODS.has(key)) throw tasksAsks(key);
            } else if (onVars) {
                if (!VARS_READONLY_METHODS.has(key)) throw new NotInDialect(`ml.vars.${key} is not in the read-only dialect: it is put to the person`, { name: `ml.vars.${key}` });
            } else if (onFs) {
                if (!FS_READONLY_METHODS.has(key)) throw fsAsks(key);
            } else if (onView) {
                if (!VIEW_READONLY_METHODS.has(key)) throw new NotInDialect(`ml.view.${key} is not in the read-only dialect: it is put to the person`, { name: `ml.view.${key}` });
            } else if (key === "next" && this.isIterator(obj)) {
                yield* this.evalArgs(node.args, scope);
                this.tick();
                const { done, value } = this.nextOf(obj);
                return this.own({ value, done: done === true });
            } else if (!methodAllowed(obj, key, this.isTokenList)) {
                // WHICH KIND OF "no" IS THIS? The distinction decides whether a human gets interrupted.
                //
                // A method that EXISTS on the receiver but is not allowed here (`input.select()`,
                // `el.click()`) is a real capability the dialect refuses — escalating is right, because
                // approving it is a decision a person can meaningfully make.
                //
                // A method that DOES NOT EXIST cannot be fixed by any approval: the approved run throws the
                // same TypeError a moment later, having spent a human interrupt on a typo. So it fails HERE,
                // as the runtime error it is — catchable in-dialect, reported to the model, no prompt.
                const missing = obj == null || typeof (obj as Record<string, unknown>)[key] !== "function";
                if (missing) throw new TypeError(obj == null
                    ? `Cannot read properties of ${String(obj)} (reading '${key}')`
                    : `${key} is not a function on this ${kindOf(obj, this.isTokenList) ?? "value"}`);
                // Say WHAT it was called on: with the gate scoped by receiver, "not allowed" without the kind
                // sends the reader looking for a missing name when the real answer is that the name is fine
                // and the receiver is wrong.
                throw new NotInDialect(`method '${key}' not allowed on ${kindOf(obj, this.isTokenList) ?? "this value"}`, { name: key });
            }
            // An in-place MUTATOR (push/sort/…) may run ONLY on a container the script itself created — never an
            // array reached off a page value. So `pageState.items.push(x)` / `.sort()` can't mutate page data.
            // The answer facade is EXEMPT: curating your own answer is the point, and its methods touch only the
            // run's answer set (no nodes/media/realm reachable through them).
            if (MUTATING_METHODS.has(key) && !onVars) this.refuseWrite(obj);
            if (MUTATING_METHODS.has(key) && !this.owned.has(obj) && !onAnswer && !onVars)
                throw new Denied(`'${key}' can only mutate an array you created, not one reached from the page`, { name: key });
            if (MUTATING_METHODS.has(key) && !onAnswer && !onVars) this.notIterating(obj, "change");
            // `x.then(cb)` where x is NOT a thenable — the shape models write over the ml reads
            // (`ml.getModel().then(m => …)`), which auto-await left a plain value. Apply the callback
            // to it: Promise.resolve(x).then(cb) semantics, without minting a promise. Driven by OUR
            // driver, so an await inside the callback still works (unlike a host-invoked one).
            if (key === "then" && typeof obj?.then !== "function") {
                const [cb] = yield* this.evalArgs(node.args, scope);
                const ours = typeof cb === "function" ? this.ourFns.get(cb as Function) : undefined;
                if (!ours) throw new NotInDialect("then() needs an inline callback");
                return yield* this.callArrow(ours.node, ours.scope, [obj]);
            }
            // A String object is called as its primitive, read by the intrinsic's slot: its own `split`, `toString` or `valueOf`, or a
            // Proxy around it, is never looked up.
            if (obj !== null && typeof obj === "object" && isStringObject(obj)) obj = String.prototype.valueOf.call(obj);
            const fn = obj?.[key];
            // The method name already passed the allowlist (above), so a non-function here is a RUNTIME
            // error — the receiver is null/undefined or the wrong type (`document.querySelector('#gone')
            // .getAttribute(x)`). Throw a real TypeError, NOT a guard NotInDialect: it's catchable by a
            // dialect try/catch (so a survey can handle a missing element in-dialect, no escalation),
            // while genuine denials (Denied / method-not-allowed NotInDialect) still bypass catch.
            if (typeof fn !== "function") throw new TypeError(`${obj == null ? String(obj) : "value"} has no callable '${key}'`);
            const args = yield* this.evalArgs(node.args, scope);
            if (onMl || onAnswer || onSh || onTasks || onVars || onFs || onView || kindOf(obj, this.isTokenList) === "console") args.forEach((a, i) => { args[i] = this.listed(a); });
            if (MUTATING_METHODS.has(key) && !onAnswer && !onVars) this.changes(obj);
            this.onlyOurFunctions(key, obj, args);
            // Found by which object it is, so a date is never found among dates.
            if (((ARRAY_SCANS.has(key) && Array.isArray(obj)) || isSet(obj) || isMap(obj)) && dateMs(args[0]) !== undefined) throw new NotInDialect(dateLookup(key));
            // An argument the call WRITES (ARG_WRITERS: `Object.assign`'s target) meets the same rule as `o[k] = v`: a
            // plain object or array the script built, not one being iterated. Without it, a survey assigned into the
            // page (`Object.assign(document.body, { innerHTML })`) and into the host's own builtins (`Math`, `JSON`,
            // `Array`), which outlive the survey and every guard here reads.
            for (const i of argWrites(obj, key)) {
                const target = args[i];
                this.refuseWrite(target);
                if (target === null || typeof target !== "object" || !this.owned.has(target) || !isWritableTarget(target))
                    throw new Denied(`${key} can only write into an object or array you built — never a DOM node, a page object, or a builtin`, { name: key });
                this.notIterating(target, "write into");
                this.changes(target);
            }
            // Before the preflight, which walks the arguments: a list `ml.table` reads as records is the script's own all
            // through, or the person is asked and nothing of it is read (docs/spec/ML_TABLE.md, "A JSON list of records").
            if (onMl && key === "table" && Array.isArray(args[0]) && !this.ownRecords(args[0]))
                throw new Denied("ml.table over a list this script did not build needs approval. Pass the fetch result, its URL or its pointer to read it without one", { name: "ml.table" });
            const kind = kindOf(obj, this.isTokenList);
            const builder = onMl ? "ml" : onAnswer ? "answer" : onSh ? "sh" : onTasks ? "tasks" : onVars ? "vars" : onFs ? "fs" : onView ? "view" : onStrict ? "effects" : kind;   // the row of BUILDS / KEEPS_MARK
            // The cell's meter (CELL_FACTS.md): from the judging of its arguments to the copy's charge every step is this call's, but a callback's.
            const row = this.meter === null ? null : this.meterRow(onMl ? `ml.${key}` : onSh ? `ml.sh.${key}` : onTasks ? `ml.tasks.${key}` : onVars ? `ml.vars.${key}` : onFs ? `ml.fs.${key}` : onView ? `ml.view.${key}` : onAnswer ? `ml.answer.${key}` : hostName(obj, key, this.isTokenList));
            if (row !== null && (onMl || onSh || onTasks || onVars || onFs || onView)) { const member = onSh ? `sh.${key}` : onTasks ? `tasks.${key}` : onVars ? `vars.${key}` : onFs ? `fs.${key}` : onView ? `view.${key}` : key; this.meter!.wire.set(member, (this.meter!.wire.get(member) ?? 0) + 1); }
            const chargedBefore = this.chargeTo;
            if (row !== null) this.chargeTo = row;
            const outer = this.foreseen;   // of a call this one runs inside (a replacer's own `JSON.stringify`)
            this.foreseen = 0;
            const still = this.judged.length;
            let out: unknown, theirs = false;   // `theirs`: a page's own code answered in the engine's place
            try {
                this.convertingArgsAreData(onMl ? "ml" : kind, key, args);
                this.regexIsOurs(kind, obj, key, args);
                this.preflight(obj, key, args, onMl ? "ml" : onAnswer ? "answer" : null);
                // A builtin reads its arguments whole (`JSON.stringify(c)`, `Object.values(c.program)`): a `null` field it
                // takes out of the call is a read of it. `Object.keys` reads names, never values.
                if (!(obj === Object && (key === "keys" || key === "getOwnPropertyNames"))) for (const a of args) this.noteNulls(a);
                // A callback handed to a host method may run WHILE that method walks its receiver (`set.forEach`,
                // `arr.sort`) or its source (`Array.from(src, fn)`), so both are held for the call: the callback can read
                // them and cannot grow them. (Array methods fix their length when they start and would halt anyway; the
                // rule is simpler kept uniform than special-cased per method.)
                const held = args.some((a) => typeof a === "function" && this.ourFns.has(a as Function))
                    ? [obj, key === "from" || key === "groupBy" ? args[0] : undefined] : [];
                for (const h of held) this.hold(h);
                const wasCoercing = this.coercingAt;
                const wasFor = this.coercingFor;
                if (COERCES_CALLBACK.has(key)) { this.coercingAt = this.depth; this.coercingFor = key; }
                const wasGrouping = this.groupingAt;
                this.groupingAt = kind === "ObjectCtor" && key === "groupBy" ? this.depth : -1;
                const wasReplacing = this.replacing;
                if ((key === "replace" || key === "replaceAll") && typeof args[1] === "function" && (typeof obj === "string" || kindOf(obj, this.isTokenList) === "string"))
                    this.replacing = { depth: this.depth, chars: String(obj).length };
                // A list of names is read by the engine, which converts an object in it by the object's own `toString`, so the
                // list is taken as it stands now: strings and numbers, and no `stack`.
                if (kind === "JSON" && key === "stringify" && Array.isArray(args[1])) {
                    const list = args[1] as unknown[], names = args[1] = Array.from({ length: list.length }, (_, i) => list[i]);
                    if (names.includes("stack")) throw new NotInDialect("JSON.stringify with `stack` in its list of names is not read here: read the fields you want and build an object of them");
                    if (names.some((n) => n !== null && (typeof n === "object" || typeof n === "function"))) throw new NotInDialect("JSON.stringify with an object in its list of names is not read here: use strings");
                }
                // What a reviver answers is put under a name.
                const revives = kind === "JSON" && key === "parse" && typeof args[1] === "function" ? args[1] as (k: string, v: unknown) => unknown : null;
                const given = kind === "JSON" && key === "stringify" && this.looped && !replaces(args[1]) ? [args[0], asIs, args[2]]
                    : revives ? [args[0], (k: string, v: unknown) => this.inert(revives(k, v))] : args;
                if (key === "stringify") this.looped = false;
                try {
                    if (kind === "string" && key === "matchAll") { const all = matchAllOf(fn, obj, given[0]); out = all.out; theirs = !all.built; }
                    else out = kind === "ObjectCtor" && key === "assign" ? this.assigned(given) : fn.apply(obj, given);
                } finally { for (const h of held) this.release(h); this.coercingAt = wasCoercing; this.coercingFor = wasFor; this.groupingAt = wasGrouping; this.replacing = wasReplacing; }
                // An Array, Set, Map or `matchAll` ITERATOR is kept with its place, and every walk of it goes by that (`taken`).
                // Only one the call MADE: `[it].at(0)` hands back an iterator somebody else holds, and a walk would use it up.
                if (out !== null && typeof out === "object" && !Array.isArray(out) && !theirs && buildsResult(builder, key, args, out)) {
                    const place = iteratorPlace(out);
                    if (place) { this.iterators.set(out, { ...place, of: obj }); this.builtIterators = true; }
                }
                // Each group is an array the call built too.
                if (kind === "ObjectCtor" && key === "groupBy") for (const g of Object.values(out as object)) { this.tick(); this.own(g); }
                // A NEW array is charged its length: what `slice`, `map` or `split` built is a copy proportional to it.
                if (Array.isArray(out) && out !== obj) this.tick(Math.floor(out.length / HOST_COPY_ELEMENTS_PER_STEP));
                if (key === "stringify" && typeof out === "string") this.wrote(out.length);
            } finally { this.letGo(still); this.foreseen = outer; if (row !== null) this.chargeTo = chargedBefore; }
            // Auto-await an ml call ONLY when it actually returns a promise (getModel/config/… round-trip),
            // so a forgotten `await` still reads the value. The SYNC ml reads (queryAll, range) return a plain
            // value — pass it straight through WITHOUT yielding, so they work inside a `.map`/`.filter` callback
            // (the sync driver can't honour a yield). Yielding those unconditionally was why `cs.map(s =>
            // ml.queryAll(s).length)` fell out of dialect.
            // The result is the script's own only when this method BUILT it (`buildsResult`, result-marks.ts), so
            // `arr.filter(…).push(x)` and the accumulator idioms work. Any other result keeps the mark it had: an
            // element `.at(0)` hands back is writable when the script built it, and is the page's when it did not.
            const done = <T>(v: T): T => { const sized = this.sized(v); return !theirs && buildsResult(builder, key, args, sized) ? this.own(sized) : sized; };
            // What `ml.vars.get` and `keys` answer is a fresh copy made for this script, so it is the script's own once it arrives.
            // It may hold more than MAX_COLLECTION elements: the read was charged by its stored size, and every later step by the list's length.
            // The promise itself is handed over, so `Promise.all(names.map((n) => ml.vars.get(n)))` works.
            // An `ml` call in flight holds the survey's waiting time still (wait-clock.ts), awaited or not.
            if (this.waiting && (onSh || onTasks || onVars || onFs || onView) && out instanceof Promise) { const answered = this.waiting.call(); void out.then(answered, answered); }
            if (onVars && out instanceof Promise) return buildsResult("vars", key, args, out) ? out.then((v) => this.own(v)) : out;
            // So is what `ml.fs` lists; its text is held to the string cap, as any call's.
            if (onFs && out instanceof Promise) {
                const read = out.then((v) => buildsResult("fs", key, args, v) ? this.own(this.sized(v)) : this.sized(v));
                read.catch(() => {});   // one the script never waits for is no error of the worker's
                return read;
            }
            // A STORED table's reads are requests too (POINTER_VALUES slice 7), awaited the same way. Inside a `.map`
            // callback there is nowhere to await, so one there falls out of dialect rather than handing back a promise.
            if (onMl || isStoredTable(obj)) {
                if (out == null || typeof (out as { then?: unknown }).then !== "function") return done(out);
                const answered = this.waiting?.call();
                try { return done(yield out); } finally { answered?.(); }
            }
            // Accommodate a common model mistake: querySelectorAll / getElementsBy* return a NodeList /
            // HTMLCollection, which have no .map/.filter, so `querySelectorAll('x').map(…)` throws (the
            // model forgets to spread). In this read-only dialect it's safe to just hand back a real
            // Array, so the survey runs instead of falling through to the manual gate.
            return done(isDomCollection(out, this.isTokenList) ? this.domArray(out as ArrayLike<unknown>) : out);
        }
        // Ident(args) — only whitelisted coercion/parse builtins.
        // Judged by VALUE: the root's own function, by identity. A script that rebinds the name (`const Number = …`) has an ordinary
        // value, which falls through to the arrow path below and is refused there unless the script wrote it.
        if (callee.type === "Ident" && !callee.early && CALLABLE_ROOTS.has(callee.name) && callee.name in scope && this.isOwnRoot(callee.name, scope[callee.name])) {
            const fn = scope[callee.name] as Function;
            const args = yield* this.evalArgs(node.args, scope);
            const row = this.meterRow(callee.name);
            const chargedBefore = this.chargeTo;
            if (row !== null) this.chargeTo = row;
            const still = this.judged.length;
            try {
                this.allocation(callee.name, args);
                const at = ROOT_CONVERTS[callee.name];
                if (at !== undefined) args.forEach((a, i) => { if (at === "all" || at.includes(i)) args[i] = this.converts(callee.name, a); });
                for (const a of args) this.expands(a);   // each coerces its argument (`String(d)` is `join` for an array)
                return this.sized(fn(...args));
            } finally { this.letGo(still); if (row !== null) this.chargeTo = chargedBefore; }
        }
        // (arrow)(args) / immediately-invoked arrow (or function expression). Driven by OUR driver
        // rather than through the sync wrapper, so an `await` inside an IIFE is honoured.
        const fn = yield* this.eval(callee, scope);
        const ours = typeof fn === "function" ? this.ourFns.get(fn as Function) : undefined;
        if (ours) return yield* this.callArrow(ours.node, ours.scope, yield* this.evalArgs(node.args, scope));
        throw new NotInDialect("call target not allowed");
    }
}

/** Run an evaluation to completion, AWAITING every yielded value. The top-level driver. A rejected
 *  awaited value (e.g. an `ml` read that throws) is thrown BACK INTO the generator via `gen.throw`, so a
 *  dialect `try { await … } catch` can catch it; uncaught, it propagates out (→ falls back to approval).
 *  `clock` bounds the time spent waiting; `stop` is the run's Stop. */
export async function runAsync(gen: Ev, clock: WaitClock, stop?: AbortSignal): Promise<unknown> {
    let sent: unknown, err: unknown, hasErr = false;
    for (;;) {
        // STOPPED, or out of waiting time: the generator is never resumed again, not thrown into. A throw into it would run
        // the script's own `finally` (the Try case runs a finalizer after a guard error), and a finalizer can await and print,
        // so a stopped survey would go on. Abandoned, nothing of it runs; the host call it was awaiting is left to settle.
        if (stop?.aborted) throw new Stopped("the run was stopped while this survey ran");
        if (clock.over) throw clock.over;
        const r = hasErr ? gen.throw(err) : gen.next(sent);
        hasErr = false;
        if (r.done) return waited(r.value, clock, stop);   // what a script returns is waited for too
        try { sent = await waited(r.value, clock, stop); }
        catch (e) { err = e; hasErr = true; }
    }
}

/** `v` awaited, or a rejection the moment `stop` aborts or the waiting time is spent, so either lands during a slow wait too. */
function waited(v: unknown, clock: WaitClock, stop?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
        let ended = false;
        const end = <T>(settle: (x: T) => void) => (x: T): void => {
            if (ended) return;
            ended = true;
            clock.done();
            stop?.removeEventListener("abort", onStop);
            settle(x);
        };
        const fail = end(reject);
        const onStop = (): void => fail(new Stopped("the run was stopped while this survey ran"));
        Promise.resolve(v).then(end(resolve), fail);
        if (ended) return;   // a page's promise can answer inside its own `then`
        stop?.addEventListener("abort", onStop, { once: true });
        clock.wait(fail);
    });
}

/** Run one SYNCHRONOUSLY — for an arrow a host method invokes (`arr.map(fn)` calls fn synchronously,
 *  so there is nowhere to await). A yield means the body tried to: close the generator (its `finally`
 *  unwinds the depth guard) and fall out of dialect, so the survey drops to the approval path. */
export function runSync(gen: Ev): unknown {
    const r = gen.next();
    if (!r.done) { gen.return(undefined); throw new NotInDialect("await is not supported inside a callback", { name: "await" }); }
    return r.value;
}
