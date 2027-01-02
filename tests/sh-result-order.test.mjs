// sh-result-order.test.mjs — an `ml.sh.run` result as a script returns it: every fact before the two streams, so exec's cap
// on what the model reads cuts output (which has a pointer) and leaves the facts whole, on the approved exec's route and in
// the read-only survey. The facts are read off the type, so one added without a place above the streams fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runOn } from "./isolated-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";

await import("./stub-css.mjs");
const ts = createRequire(import.meta.url)("@ts-morph/common").ts;
const { OUTPUT_CAP } = await import("../src/contract/contract-pointers.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");

const T = { timeout: 60000 };
const CAP = OUTPUT_CAP.exec.default;
const LONG = { out: "o".repeat(3000), err: "e".repeat(3000) };
const STREAMS = ["stdout", "stderr"];

/** The property names of an exported interface of src/shell/sh-call.ts, in order. */
function fieldsOf(name) {
    const file = "src/shell/sh-call.ts";
    const src = ts.createSourceFile(file, readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
    const decl = src.statements.find((s) => ts.isInterfaceDeclaration(s) && s.name.text === name);
    return decl.members.map((m) => m.name.getText(src));
}
const FACTS = fieldsOf("ShResult").filter((f) => !STREAMS.includes(f));

/** The calls that, between them, carry every fact: one the person let run and the host killed, one that changed a
 *  protected name with more files held unreadable than the answer lists, one sent with an envelope, and one with the
 *  temporary grant. */
const CALLS = {
    killed: { argv: ["python3", "x.py"], host: { done: () => ({ ...LONG, code: 0, killed: "oom", peakFootprint: 140 << 20, memoryBound: 128 << 20, cpuMs: 1520, envelope: { write: "none", exec: "program-only" } }) } },
    asked: { argv: ["ls"], host: { landlockAbi: null, done: () => ({ ...LONG, code: 0 }) } },
    changed: { argv: ["ls"], host: { hiddenSecrets: Array.from({ length: 17 }, (_, i) => `/w/${i}`), done: () => ({ ...LONG, code: 0, protectedChanged: [{ root: "/w", name: ".envrc", change: "created" }], protectedChangedTruncated: true }) } },
    granted: { argv: ["git", "worktree", "prune"], host: { landlockAbi: null, grants: ["git-worktree"], done: (_id, spawn) => (spawn?.argv?.includes("--version") ? { out: "git version 2.54.0\n", err: "", code: 0 }
        : { ...LONG, code: 0, grant: { kind: "git-worktree", entry: null, folder: null, unexpected: ["other"] } }) } },
};

/** One `return await ml.sh.run(argv)`, every ask allowed: the model's text without its notes, and the step's render value. */
async function plainReturn(route, { argv, host }) {
    const h = fakeNativeHost(host);
    const answered = new Set();
    let value;
    const r = await runOn(route, [() => (route === "readonly" ? `(async () => { return await ml.sh.run(${JSON.stringify(argv)}); })()` : `return await ml.sh.run(${JSON.stringify(argv)})`)], {
        fetches: [], onNative: h.onNative, configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] },
        onStep: async (bg, ev) => {
            for (const a of ev.asks ?? []) {
                if (a.state !== "pending" || answered.has(a.id)) continue;
                answered.add(a.id);
                void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: true } });
            }
            if (ev.tool === "exec" && ev.renderOut?.value !== undefined) value = ev.renderOut.value;
        },
    });
    return { text: String(r.results[0]).split("\n\n(Ran in an isolated world")[0].replace(/^value: /, ""), value, log: r.log };
}

// --- the facts come whole, on both routes ---

for (const route of ["userScripts", "readonly"]) {
    test(`${route}: with long stdout and stderr, the first ${CAP} characters of a returned ml.sh.run result hold every fact of the type whole`, T, async () => {
        const seen = new Set();
        for (const [name, call] of Object.entries(CALLS)) {
            const { text, value, log } = await plainReturn(route, call);
            if (route === "readonly") assert.ok(log.some((x) => x.kind === "readonly-worker"), "answered by the survey, not an approved exec");
            const whole = JSON.parse(value);
            assert.deepEqual(Object.keys(whole).slice(-2), STREAMS, `${name}: the streams come last`);
            const cut = text.slice(0, CAP);
            for (const [k, v] of Object.entries(whole)) {
                if (STREAMS.includes(k)) continue;
                assert.ok(cut.includes(`${JSON.stringify(k)}:${JSON.stringify(v)}`), `${name}: ${k} is whole in the model's copy: ${cut}`);
                seen.add(k);
            }
            for (const s of STREAMS) {
                assert.equal(Object.keys(whole[s]).at(-1), "text", `${name}: a stream's text is its last field`);
                assert.equal("sha256" in whole[s], false, `${name}: the host's hash stays in the worker`);
            }
        }
        assert.deepEqual([...seen].sort(), [...FACTS].sort(), "every fact of ShResult was carried by one of the calls and read");
    });
}

// --- the two routes cut one result alike ---

test("the same long ml.sh.run result is cut at the same character on an approved exec's two mechanisms and in the survey", T, async () => {
    const call = { argv: ["ls"], host: { done: () => ({ ...LONG, code: 0 }) } };
    // What differs between two runs of one call: its duration and the ids of its streams. Each is put back at one width.
    const same = (s) => s.replace(/"durationMs":\d+/, '"durationMs":0').replace(/@tool:[0-9a-f]{7}/g, "@tool:0000000");
    let first;
    for (const route of ["userScripts", "cdp", "readonly"]) {
        const { text, value, log } = await plainReturn(route, call);
        assert.equal(log.some((x) => x.kind === "readonly-worker"), route === "readonly", `${route}: the route the call took`);
        const m = /^([\s\S]*?)… \[first (\d+) of (\d+) chars\](?:\n|$)/.exec(text);   // the loop's own notes may follow
        assert.ok(m, `${route}: cut, with the note: ${text.slice(-80)}`);
        assert.deepEqual([m[1].length, Number(m[2]), Number(m[3])], [CAP, CAP, value.length], route);
        assert.equal(m[1], value.slice(0, CAP), `${route}: the model's copy is the start of the panel's`);
        const whole = JSON.parse(value);
        assert.deepEqual([whole.stdout.text, whole.stderr.text], [LONG.out, LONG.err], `${route}: the panel's copy is whole`);
        first ??= same(value);
        assert.equal(same(value), first, `${route}: the same value as the first route's`);
    }
});

// --- the upgrade: a result saved in the old order ---

test("a step saved with the old order (streams first, sha256 on each) exports as it was saved", () => {
    const stream = (text) => ({ token: "@tool:abc1234", size: text.length, truncated: false, sha256: "f".repeat(64), text, complete: true });
    const old = JSON.stringify({ code: 0, signal: null, ok: true, timedOut: false, cancelled: false, durationMs: 3, ran: "host-sandbox", stdout: stream("out\n"), stderr: stream(""), envelope: null, protectedChanged: null, approvedBy: "person" });
    const session = { hash: "abc12345", model: "m", tag: "session", kind: "agent", createdTs: 1, lastTs: 2, status: "done", config: { system: "s", tools: [] }, turns: [], task: "t",
        steps: [{ step: 1, seq: 1, tool: "exec", arguments: { js: "return await ml.sh.run(['ls'])" }, result: old, renderOut: { type: "exec-out", value: old } }] };
    assert.ok(serializeSession(session).md.includes(old), "the Markdown export carries it");
    assert.equal(JSON.parse(JSON.stringify(sessionToJson(session))).session.steps[0].result, old, "the JSON export carries it");
});
