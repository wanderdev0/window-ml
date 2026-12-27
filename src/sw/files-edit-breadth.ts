// files-edit-breadth.ts — which attached files a proposed `files-edit` rule can cover, read from its code: never fewer than it can delete.

// docs/spec/FILE_MANAGE.md, "The `files-edit` consumer". A card is answered now and the delete comes later, so a count made
// by running the rule would miss what it covers once a fact has moved. This walks the code with three answers instead:
// true, false, and MAY HOLD. A read of a fact that moves (`now`, `referenced`, `lastRead`), a fact nobody knows now, and
// every form this walk does not model are "may hold" on both sides of a `!`. So a file is left out only when the code says
// false whatever those are.

import { tokenize } from "../readonly-exec/tokenizer";
import { Parser, type Node } from "../readonly-exec/parser";
import { clockIs, instantCompare } from "../readonly-exec/policy-time";
import type { FilesEditFacts } from "./sw-policies";

/** One attached file as a proposal's breadth reads it. */
export interface FilesEditFile {
    id: string;
    /** its name as the model is shown it */
    name: string;
    /** a hiding rule covers it: never counted and never named */
    hidden?: boolean;
    facts: FilesEditFacts;
}

/** What a rule can cover of the files attached now. */
export interface FilesEditBreadth { total: number; count: number; names: string[] }

/** What an expression answers: a value known now, or only whether it is true (`undefined`: it may be either). */
type Said = { v: unknown } | { holds: boolean | undefined };

const MAY: Said = { holds: undefined };
/** Facts another call, a read or time changes after the card is answered. */
const MOVES: ReadonlySet<string> = new Set(["now", "referenced", "lastRead"]);
const holds = (s: Said): boolean | undefined => ("v" in s ? !!s.v : s.holds);
const same = (a: unknown, b: unknown): boolean => typeof a === typeof b && (typeof a === "number" || typeof a === "string");

/** Walk one expression. `known`: the facts to read, a missing or null one being unknown; `now`: the instant to compare the time with, when one is asked about. */
function say(n: Node, c: string, known: Readonly<Record<string, unknown>>, lists: ReadonlyMap<string, unknown>, now?: string): Said {
    const at = (x: Node): Said => say(x, c, known, lists, now);
    switch (n.type) {
        case "Lit": return { v: n.value };
        case "Ident": return n.name !== c && lists.has(n.name) ? { v: lists.get(n.name) } : MAY;
        case "Array": {
            const vs = n.elements.map((e: Node) => (e.type === "Lit" ? { v: e.value } : MAY)) as Said[];
            return vs.every((v) => "v" in v) ? { v: vs.map((v) => (v as { v: unknown }).v) } : MAY;
        }
        case "Member": {
            if (n.computed || n.optional || n.obj.type !== "Ident" || n.obj.name !== c || MOVES.has(n.prop)) return MAY;
            const v = Object.hasOwn(known, n.prop) ? known[n.prop] : undefined;
            return v === null || v === undefined ? MAY : { v };
        }
        case "Unary": {
            if (n.op !== "!") return MAY;
            const h = holds(at(n.arg));
            return h === undefined ? MAY : { v: !h };
        }
        case "Cond": {
            const t = holds(at(n.cond));
            if (t !== undefined) return at(t ? n.cons : n.alt);
            const a = holds(at(n.cons)), b = holds(at(n.alt));
            return a === b ? { holds: a } : MAY;
        }
        case "Logical": case "Binary": {
            const clock = now === undefined ? undefined : instantCompare(n, c);
            if (clock) return { v: clockIs(now!, clock.cmp, clock.at) };
            const a = at(n.left), b = at(n.right);
            if (n.op === "&&" || n.op === "||") {
                const ends = n.op === "||", h = holds(a);
                if (h === ends) return a;
                if (h !== undefined) return b;
                // The left may be either: the whole is settled only when the right would settle it the same way.
                return holds(b) === ends ? { holds: ends } : MAY;
            }
            if (!("v" in a) || !("v" in b)) return MAY;
            if (n.op === "===" || n.op === "!==") return Array.isArray(a.v) || Array.isArray(b.v) ? MAY : { v: (a.v === b.v) === (n.op === "===") };
            if (!same(a.v, b.v)) return MAY;
            const x = a.v as number, y = b.v as number;
            return n.op === "<" ? { v: x < y } : n.op === "<=" ? { v: x <= y } : n.op === ">" ? { v: x > y } : n.op === ">=" ? { v: x >= y } : MAY;
        }
        case "Call": {
            if (n.optional || n.callee.type !== "Member" || n.callee.computed || n.callee.optional || n.args.length !== 1) return MAY;
            const o = at(n.callee.obj), arg = at(n.args[0]), m = n.callee.prop;
            if (!("v" in o) || !("v" in arg)) return MAY;
            if (Array.isArray(o.v)) return m === "includes" ? { v: o.v.includes(arg.v) } : MAY;
            if (typeof o.v !== "string" || typeof arg.v !== "string") return MAY;
            return m === "startsWith" ? { v: o.v.startsWith(arg.v) } : m === "endsWith" ? { v: o.v.endsWith(arg.v) } : m === "includes" ? { v: o.v.includes(arg.v) } : MAY;
        }
        default: return MAY;
    }
}

/** Whether a rule may hold over `known`: false only when its code says so whatever the rest is. A source of another shape than `(c) => <expression>`, under const literals, may. */
function mayHold(source: string, known: Readonly<Record<string, unknown>>, now?: string): boolean {
    try {
        const body = new Parser(tokenize(source)).parseProgram().body as Node[], lists = new Map<string, unknown>();
        const last = body.at(-1);
        if (last?.type !== "ExprStmt" || last.expr.type !== "Arrow" || last.expr.body.type !== "ExprBody" || last.expr.params.length !== 1 || typeof last.expr.params[0] !== "string") return true;
        for (const s of body.slice(0, -1)) {
            if (s.type !== "VarDecl" || s.kind !== "const" || !s.name) return true;
            const v = say(s.init, "", {}, new Map());
            if ("v" in v) lists.set(s.name, v.v); else lists.delete(s.name);
        }
        return holds(say(last.expr.body.expr, last.expr.params[0], known, lists, now)) !== false;
    } catch { return true; }
}

/** Whether a rule can hold for any delete at all, whatever the file; with `now`, at that instant. */
export const coversDelete = (source: string, now?: string): boolean => mayHold(source, { op: "delete" }, now);

/**
 * What a rule can cover of a session's attached files. The count may be too high and never too low.
 * @param rule the proposal
 * @param files the attached files; a hidden one is left out of every figure
 * @returns how many files there are, how many the rule can cover, and their names
 */
export function measureFilesEditBreadth(rule: { source: string }, files: readonly FilesEditFile[]): FilesEditBreadth {
    const shown = files.filter((f) => !f.hidden), hit = shown.filter((f) => mayHold(rule.source, f.facts));
    return { total: shown.length, count: hit.length, names: hit.map((f) => f.name) };
}
