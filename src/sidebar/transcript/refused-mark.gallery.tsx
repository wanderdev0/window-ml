// refused-mark.gallery.tsx — a step whose code the read-only dialect refused, with the refused code marked: a span, several lines, a line alone.

import { h, render } from "preact";
import type { GalleryEntry, MountedEntry } from "../../gallery/gallery-entry";
import type { AgentStep } from "../store";
import type { RefusedAt } from "../../contract";
import { sessionMap } from "../store";
import { ToolStep } from "./agent-detail";

const KEY = "laptop:6a110002";
const PY = "import os\nrows = load(\"fares.csv\")\nfor name in rows.file:\n    os.remove(name)\nlen(rows)";
const MANY = "rows = load(\"fares.csv\")\nresult = subprocess.run(\n    [\"sort\", \"fares.csv\"],\n    check=True)\nlen(rows)";
const JS = "const rows = [...document.querySelectorAll(\"tr\")];\nwindow.total = rows.length;\nreturn rows.length;";

interface Case { tool: string; code: string; at?: RefusedAt; what: string; settled?: boolean }
const CASES: Record<string, Case> = {
    "expression": { tool: "python_exec", code: PY, at: { line: 4, col: 4, endLine: 4, endCol: 13 }, what: "os.remove (line 4)" },
    "several lines": { tool: "python_exec", code: MANY, at: { line: 2, col: 9, endLine: 4, endCol: 15 }, what: "subprocess.run (line 2)" },
    "line alone": { tool: "exec", code: JS, at: { line: 2 }, what: "a write to window (line 2)" },
    "settled": { tool: "python_exec", code: PY, at: { line: 4, col: 4, endLine: 4, endCol: 13 }, what: "os.remove (line 4)", settled: true },
    "no place": { tool: "python_exec", code: PY, what: "too many steps" },
};

/** The step as the transcript draws it, one variant per way the refused code is marked. */
export const gallery: GalleryEntry[] = [{
    id: "refused-mark",
    title: "The refused code of a step",
    summary: "Where the read-only dialect refused a call's code: drawn as a paused call is, with a box around the expression, or the line alone when only its number is known. An answered step has no mark.",
    groups: ["approval"],
    props: { variant: "expression" },
    variants: Object.fromEntries(Object.keys(CASES).map((v) => [v, { variant: v }])),
    mount(el, props): MountedEntry {
        const draw = (p: unknown) => {
            const c = CASES[(p as { variant?: string })?.variant ?? "expression"] ?? CASES.expression;
            const python = c.tool === "python_exec";
            const line = `Outside the read-only ${python ? "Python " : ""}dialect: ${c.what}`;
            const st = {
                step: 1, seq: 1, ts: 1800000000000, tool: c.tool, arguments: python ? { code: c.code } : { js: c.code },
                renderIn: python ? { type: "python-in", mode: "script", code: c.code } : { type: "code", text: c.code, lang: "javascript", format: true },
                askWhy: { line, detail: line, cause: "outside-dialect", ...(c.at ? { at: c.at } : {}) },
                ...(c.settled ? { result: "3", toolMs: 40, approval: "user" } : { pending: true, awaitingApproval: true }),
            } as unknown as AgentStep;
            render(null, el);
            sessionMap.set(KEY, { hash: KEY, kind: "agent", status: c.settled ? "ok" : "pending", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {} as never, turns: [], steps: [st] });
            render(<ToolStep st={st} hash={KEY} />, el);
        };
        draw(props);
        return { update: draw, destroy: () => { render(null, el); sessionMap.delete(KEY); } };
    },
}];
