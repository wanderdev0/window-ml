// score.mjs — one JSON line per saved run: did each answer show the views it was asked for, and what each compile attempt said.
//   cd <the arm's checkout, built> && node --import tsx <this file> <label prefix, e.g. viewab4-next>
// It resolves and draws every embed with the ARM'S OWN code, so it runs from the checkout that made the runs.
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const root = process.cwd(), imp = (p) => import(pathToFileURL(`${root}/src/${p}`));
const { splitAnswer, resolveTokenStep } = await imp("pointers/answer-tokens.ts");
const { findViewRecord, drawViewEmbed } = await imp("view/view-embed.ts");
const { viewSource } = await imp("sidebar/transcript/answer-render.tsx");
const pre = process.argv[2], dir = `${root}/tests/e2e/artifacts`;

/** What a failed attempt's text says, by the sentence that names the fault. One attempt can hold several. */
const KINDS = [
    ["template not quoted", /JSX is not JavaScript here/],
    ["tag outside the language", /is not in the view language; (write|the components)/],
    ["attribute the tag does not take", /a view controls arrangement|takes no attribute/],
    ["data passed, not a handle", /takes a handle, never the data itself/],
    ["not one @tool: handle", /tokens\[0\] must be one/],
    ["template passed as a function", /takes the template as a string, not a function/],
    ["ternary", /a ternary is not in the view language/],
    ["table rows or headers", /<Table> (starts with|holds)|iteration stands in|a \.map in a <Table>/],
    ["handle holds text", /holds text, not JSON/],
    ["page's own world", /page's own world/],
    ["wrong data shape", /data is an (object|array)|has no key/],
];

/** The export drops three fields the draw reads beside a result; they are taken from the raw step events. */
function withEvents(steps, file) {
    const raw = JSON.parse(fs.readFileSync(file)), by = new Map();
    for (const e0 of Array.isArray(raw) ? raw : raw.events) { const e = e0.event ?? e0; if (e.tool && e.seq != null && !e.pending) by.set(e.seq, e); }
    return steps.map((x) => {
        const { viewCopy, viewCopyChars, madeBy } = by.get(x.seq) ?? {};
        return { ...x, ...(viewCopy !== undefined && { viewCopy }), ...(viewCopyChars !== undefined && { viewCopyChars }), ...(madeBy && { madeBy }) };
    });
}

/** Why an answer that did not show its views missed, read from the answer's text and the session's own views. */
function missed(text, views, right) {
    if (right) return null;
    if (!views.length) return "no view was ever compiled";
    const ids = views.map((v) => v.view.replace("@view:", "")), names = views.map((v) => v.name).filter(Boolean);
    if (names.some((n) => text.includes(`](view:${n})`))) return "embedded as view:<name>";
    if (ids.some((id) => text.includes(`](@tool:${id}`))) return "embedded as @tool:<the view's id>";
    return "an embed that is not a link to a view";
}

for (const d of fs.readdirSync(dir).filter((x) => x.startsWith(`${pre}-`) && fs.existsSync(`${dir}/${x}/run.json`)).sort()) {
    const s = JSON.parse(fs.readFileSync(`${dir}/${d}/run.json`)).session;
    const [, model, task, n] = d.slice(pre.length).match(/^-(.*)-(one|two)-(\d+)$/);
    const hash = s.hash.slice(s.hash.lastIndexOf(":") + 1), steps = withEvents(s.steps.filter((x) => x.tool), `${dir}/${d}/events.json`);
    const turns = [[]];
    for (const m of s.messages) {
        if (m.role === "user") { if (m.atStep) turns.push([]); } // a user message at step 0 is the first task
        else turns.at(-1).push(m);
    }
    const views = steps.flatMap((x) => x.views ?? []);
    const answers = (task === "one" ? [1] : [2, 1]).map((want, i) => {
        const m = turns[i]?.filter((x) => x.role === "assistant").at(-1);
        if (!m) return { want, embeds: 0, drawn: 0, right: false, missed: "no answer" };
        const embeds = splitAnswer(m.text ?? "").filter((x) => x.kind === "token" && x.embed && x.view), drawn = [];
        for (const g of embeds) {
            const rec = findViewRecord(steps, hash, g.view, m.atStep);
            const st = rec && resolveTokenStep(g.bare ? rec.handle.replace("@tool:", "") : g.id, steps);
            if (st && st.madeBy !== "page" && drawViewEmbed(rec, g.view, viewSource(st)).drawn) drawn.push(rec.view);
        }
        const right = embeds.length === want && drawn.length === want && new Set(drawn).size === want;
        return { want, embeds: embeds.length, drawn: drawn.length, right, missed: missed(m.text ?? "", views, right) };
    });
    // An attempt is a step that RUNS a compile; reading its documentation is not one. It worked when the step holds a view record.
    const attempts = steps.filter((x) => x.tool === "compile_view" || (x.tool === "exec" && /view\.compile/.test(JSON.stringify(x.arguments ?? ""))))
        .map((x) => {
            const text = typeof x.result === "string" ? x.result : JSON.stringify(x.result ?? "");
            if (x.views?.length) return { compiled: true, faults: [] };
            const faults = KINDS.filter(([, re]) => re.test(text)).map(([k]) => k);
            return { compiled: false, faults: faults.length ? faults : [/error|threw|not compiled|not awaited/i.test(text) ? "another error" : "no error in the result"] };
        });
    // The plan's own count: any step naming ml.view.compile, a documentation lookup included.
    const at = steps.findIndex((x) => x.views?.length);
    const planned = steps.filter((x, i) => (at < 0 || i < at) && (x.tool === "compile_view" || /ml\.view\.compile/.test(JSON.stringify(x.arguments ?? "")))).length;
    console.log(JSON.stringify({ model, task, repeat: +n, right: answers.every((a) => a.right), answers, attempts, planned, seed: s.config?.sampling?.seed,
        status: s.outcome.status, turns: s.outcome.turnsRun, hitCap: !!s.outcome.hitCap }));
}
