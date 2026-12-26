// js-scope.ts — the source our wrapper puts around an exec so its top-level names outlive it in the run's isolated world.

// docs/spec/ONE_EXECUTOR.md section 9, "How". The model's source is never rewritten: a table of accessors to its own
// top-level names stands before it, and `with (scope)` around it only when it uses or deletes a kept name. A kept name is
// therefore the script's own variable, shared by an earlier function and a later script. The scope lives in the isolated
// world, which is one per run (`wml-<runId>`) and out of the page's reach, behind a key the worker holds: a script reads a
// kept name by its name, where the parse sees it and the card lists it, not by looking through `globalThis`. That holds
// for a script as people write one; code made to defeat it (one that replaces the world's built-ins) is approved code.
// Pure: strings in, strings out.

import type { ScriptNames } from "./js-names";
import { COPY_ALL_MAX, COPY_MAX, COPY_RUN_MAX, type NameCopy } from "../readonly-exec/name-copy";

/** How one exec takes part in the run's names. */
export interface NamesCall {
    /** What the script declares, uses and deletes (js-names.ts). */
    names: ScriptNames;
    /** Whether it runs inside the run's scope: it uses or deletes a kept name. */
    scoped: boolean;
    /** The run's key to its scope (`NamesRecord.key`). */
    key: string;
    /** How many names the scope may hold after it. */
    max: number;
    /** Names read-only execs left that it uses: each becomes a variable of the scope before it runs. */
    give?: { name: string; copy: NameCopy; isConst: boolean }[];
    /** Names a read-only exec has replaced or deleted since: the scope's old ones go first. */
    drop?: string[];
}

/** What a script's end reports about the run's names in its world. */
export interface NamesReport {
    /** The names this script left, or left again. */
    kept: string[];
    /** Names it declared and the scope had no room for. */
    full: string[];
    /** Every name the scope holds now: one the worker's record has and this lacks was deleted. */
    held: string[];
    /** A copy of each name the scope holds that has one, this script's first: what read-only execs read. */
    copies?: [name: string, copy: NameCopy][];
}

/** The identifiers of ours in reach of the model's source, made unguessable by the call's nonce so that no name of the
 *  script's can stand in front of them. */
const ids = (n: string) => ({ names: `__mlNames_${n}`, scope: `__mlScope_${n}`, keep: `__mlKeep_${n}`, value: `__mlValue_${n}` });

/** A key's two halves: the name of the world's property, which a script can list, and the word that opens it, which it cannot. */
const halves = (key: string) => ({ prop: JSON.stringify(`__mlNames_${key.slice(0, key.length >> 1)}`), word: JSON.stringify(key.slice(key.length >> 1)) });

/** The expression for what the world holds of the run's names; undefined in a world that holds none. */
const opened = (key: string): string => { const { prop, word } = halves(key); return `globalThis[${prop}]?.(${word})`; };

/** Whether an exec needs any of this: one that declares nothing to keep and uses no kept name runs as it always has. */
export const takesPart = (c: NamesCall | undefined): c is NamesCall => !!c && (c.scoped || c.names.declared.length > 0);

/**
 * The statements the wrapper opens with: the world's scope, made on first use, and this call's `keep` and `end`.
 * `end` is also reached from outside by the nonce (`endNamesCode`), for a script that was terminated.
 * @param n the call's nonce
 * @param c the call
 */
export function namesPrelude(n: string, c: Pick<NamesCall, "key" | "max" | "give" | "drop">): string {
    const { max, give = [], drop = [] } = c;
    const id = ids(n), key = JSON.stringify(n), { prop, word } = halves(c.key);
    return `if (!Object.hasOwn(globalThis, ${prop})) Object.defineProperty(globalThis, ${prop}, { value: ((word, names) => (w) => (w === word ? names : undefined))(${word}, (() => {
        const scope = Object.create(null), open = new Map();
        // A name the script never reached is still in its dead zone: reading it throws, and it is dropped.
        const reached = (get) => { try { get(); return true; } catch { return false; } };
        const end = (n) => {
            const call = open.get(n);
            if (!call) return undefined;
            open.delete(n);
            const kept = [], full = [];
            for (const [name, get, set] of call.table) {
                if (!reached(get)) continue;
                if (!(name in scope) && Object.keys(scope).length >= call.max) { full.push(name); continue; }
                Object.defineProperty(scope, name, { configurable: true, enumerable: true, get, set });
                kept.push(name);
            }
            const held = Object.keys(scope), copies = [];
            // Taken now and never later: of two that hold one object, what a later script changed in it is copied at ITS end.
            let work = ${COPY_ALL_MAX}, room = ${COPY_RUN_MAX};
            for (const name of new Set([...kept, ...held])) {
                const most = Math.min(${COPY_MAX}, work, room);
                if (most <= 0) break;
                const c = call.take(scope[name], most);
                work -= c.chars;
                if (c.copy) { room -= c.chars; copies.push([name, c.copy]); }
            }
            return { kept, full, held, copies };
        };
        return { scope, open, end };
    })()) });
    const ${id.names} = ${opened(c.key)};
    for (const name of ${JSON.stringify(drop)}) delete ${id.names}.scope[name];
    for (const [name, copy, fixed] of ${JSON.stringify(give.map((g) => [g.name, g.copy, g.isConst]))}) {
        if (name in ${id.names}.scope) continue;   // a script still running was given it: one variable, shared
        let v = __mlIsoKit.buildCopy(copy);
        Object.defineProperty(${id.names}.scope, name, { configurable: true, enumerable: true, get: () => v, set: (x) => { if (fixed) throw new TypeError("Assignment to constant variable."); v = x; } });
    }
    ${id.names}.open.set(${key}, { table: [], max: ${max}, take: __mlIsoKit.takeCopy });
    const ${id.scope} = ${id.names}.scope, ${id.keep} = (table) => { const c = ${id.names}.open.get(${key}); if (c) c.table = table; };`;
}

/** The expression that ends a call's names from outside: what a terminated script had set is kept, and reported.
 *  Undefined when the script ended them itself, or the world is new. */
export const endNamesCode = (n: string, key: string): string => `${opened(key)}?.end(${JSON.stringify(n)})`;

/** The expression in the wrapper that ends its own call's names. */
export const endOwnNames = (n: string): string => `${ids(n).names}.end(${JSON.stringify(n)})`;

/** The expression that empties a run's scope (the idle release). A script still open keeps its own names until it ends. */
export const clearNamesCode = (key: string): string => `(() => { const s = ${opened(key)}?.scope; if (s) for (const k of Object.keys(s)) delete s[k]; })()`;

/**
 * The body of the wrapper's function for a script that takes part.
 * @param source the script as it runs: an expression, or statements whose last expression is returned
 * @param c the call
 * @param n its nonce
 */
export function namesBody(source: string, c: NamesCall, n: string): string {
    const id = ids(n);
    // Pairs, not an object literal: `__proto__` is a name like another here.
    const table = c.names.declared.map(({ name }) => `[${JSON.stringify(name)}, () => ${name}, (${id.value}) => { ${name} = ${id.value}; }]`);
    const own = c.names.form === "expression"
        ? `async () => (${source}\n)`
        // Statements of ours in front would turn "use strict" into a plain string, so it is said again before them.
        : `async () => { ${c.names.strict ? `"use strict"; ` : ""}${table.length ? `${id.keep}([${table.join(", ")}]); ` : ""}${source}\n}`;
    const run = `return await (${own})();`;
    return c.scoped ? `{ with (${id.scope}) { ${run} } }` : `{ ${run} }`;
}
