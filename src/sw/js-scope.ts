// js-scope.ts — the source our wrapper puts around an exec so its top-level names outlive it in the run's isolated world.

// docs/spec/ONE_EXECUTOR.md section 9, "How". The model's source is never rewritten: a table of accessors to its own
// top-level names stands before it, and `with (scope)` around it only when it uses or deletes a kept name. A kept name is
// therefore the script's own variable, shared by an earlier function and a later script. The scope lives on the isolated
// world's global, which is one per run (`wml-<runId>`) and out of the page's reach. Pure: strings in, strings out.

import type { ScriptNames } from "./js-names";

/** How one exec takes part in the run's names. */
export interface NamesCall {
    /** What the script declares, uses and deletes (js-names.ts). */
    names: ScriptNames;
    /** Whether it runs inside the run's scope: it uses or deletes a kept name. */
    scoped: boolean;
    /** How many names the scope may hold after it. */
    max: number;
}

/** What a script's end reports about the run's names in its world. */
export interface NamesReport {
    /** The names this script left, or left again. */
    kept: string[];
    /** Names it declared and the scope had no room for. */
    full: string[];
    /** Every name the scope holds now: one the worker's record has and this lacks was deleted. */
    held: string[];
}

/** The identifiers of ours in reach of the model's source, made unguessable by the call's nonce so that no name of the
 *  script's can stand in front of them. */
const ids = (n: string) => ({ scope: `__mlScope_${n}`, keep: `__mlKeep_${n}`, value: `__mlValue_${n}` });

/** Whether an exec needs any of this: one that declares nothing to keep and uses no kept name runs as it always has. */
export const takesPart = (c: NamesCall | undefined): c is NamesCall => !!c && (c.scoped || c.names.declared.length > 0);

/**
 * The statements the wrapper opens with: the world's scope, made on first use, and this call's `keep` and `end`.
 * `end` is also reached from outside by the nonce (`endNamesCode`), for a script that was terminated.
 * @param n the call's nonce
 * @param max how many names the scope may hold
 */
export function namesPrelude(n: string, max: number): string {
    const id = ids(n), key = JSON.stringify(n);
    return `const __names = (globalThis.__mlNames ??= (() => {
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
            return { kept, full, held: Object.keys(scope) };
        };
        return { scope, open, end };
    })());
    __names.open.set(${key}, { table: [], max: ${max} });
    const ${id.scope} = __names.scope, ${id.keep} = (table) => { const c = __names.open.get(${key}); if (c) c.table = table; };`;
}

/** The expression that ends a call's names from outside: what a terminated script had set is kept, and reported.
 *  Undefined when the script ended them itself, or the world is new. */
export const endNamesCode = (n: string): string => `globalThis.__mlNames?.end(${JSON.stringify(n)})`;

/** The expression that empties a run's scope (the idle release). A script still open keeps its own names until it ends. */
export const clearNamesCode = `(() => { const s = globalThis.__mlNames?.scope; if (s) for (const k of Object.keys(s)) delete s[k]; })()`;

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
