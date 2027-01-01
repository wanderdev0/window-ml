// dynamic-tools-isolated.test.mjs — `ml.dynamicTools` from an isolated exec (docs/spec/FUNCTION_SURFACE.md, "Page and server
// tools as `ml.dynamicTools`", step 1's "Reach"): the world's member and what crosses from it, the channel's `dyn` op, and
// a whole run where the worker binds it, asks with the top-level card and sends exactly what the card showed. The wire
// member itself is ml-dynamic-wire.test.mjs; what a hostile page must not get from it is the red-team session's file.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { runOn } from "./isolated-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";

const { isolatedWrapper, isolatedMembers } = await import("../src/sw/sw-isolated-exec.ts");
const { isoServer, ISO_REFUSED, ISO_ASK_MAX } = await import("../src/sw/iso-channel.ts");
const { buildServerTools } = await import("../src/tools/builtin-tools.ts");

const QUIET = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

/**
 * Run a script in the wrapper with a channel that records each request and answers `answer`.
 * @param {string} inner the script as an async arrow's body
 * @param {object} bindings what the worker bound
 * @returns {Promise<{ out: object, asked: object[] }>}
 */
async function inWorld(inner, bindings = { reads: [], dynamicTools: true }, answer = { ok: "R" }) {
    const asked = [];
    const ctx = vm.createContext({ console: QUIET, __ask: async (req) => { asked.push(JSON.parse(JSON.stringify(req))); return answer; } });
    const out = await vm.runInContext(isolatedWrapper(`{ ${inner} }`, bindings, "N1", "", "__ask"), ctx);
    return { out: JSON.parse(JSON.stringify(out)), asked };
}
/** A returned value as the exec reports it: a string as it is, anything else as JSON. */
const parsed = (v) => { try { return JSON.parse(v); } catch { return v; } };
/** The script's returned value, as the wrapper reports it. */
const valueOf = (out) => parsed(out.v);

// --- the member: bound only when the worker bound it ---

test("ml.dynamicTools is a member of an isolated exec only when the worker bound it", () => {
    assert.ok(isolatedMembers({ reads: [], dynamicTools: true }).includes("dynamicTools"));
    assert.ok(!isolatedMembers({ reads: [] }).includes("dynamicTools"));
    assert.ok(!isolatedMembers({ reads: [], sh: true, fs: true, view: true }).includes("dynamicTools"), "no other binding brings it");
});

test("unbound, ml.dynamicTools throws the sentence naming the members the exec has, and asks the worker nothing", async () => {
    const { out, asked } = await inWorld(`try { await ml.dynamicTools.srv1.search({ q: "x" }); return "ran"; } catch (e) { return String(e.message); }`, { reads: [], sh: true });
    assert.equal(valueOf(out), `ml.dynamicTools is not available in this exec, which runs in an isolated world: it has ml.${isolatedMembers({ reads: [], sh: true }).join(", ml.")}. Do the rest in another call.`);
    assert.equal(asked.length, 0);
});

// --- what crosses: one request with the bundle, the function and the arguments as data ---

test("a call is one dyn request carrying the bundle, the function and a copy of the arguments; an id that is not a name and no arguments too", async () => {
    const { out, asked } = await inWorld(`const a = { q: "x", n: 2 };
        const r = await ml.dynamicTools.srv1.search(a);
        await ml.dynamicTools["web.tools"]["get-page"]();
        return r;`);
    assert.equal(valueOf(out), "R");
    assert.deepEqual(asked, [{ op: "dyn", args: ["srv1", "search", { q: "x", n: 2 }] }, { op: "dyn", args: ["web.tools", "get-page", {}] }]);
});

test("a second dot reaches nothing, arguments that are not one object are refused, and the member is read-only; none asks the worker", async () => {
    const { out, asked } = await inWorld(`const r = [];
        r.push(typeof ml.dynamicTools.srv1.search.x);
        for (const f of [() => ml.dynamicTools.srv1.search.x(), () => ml.dynamicTools.srv1.search("q"), () => ml.dynamicTools.srv1.search([1]), () => ml.dynamicTools.srv1.search(null)]) {
            try { await f(); r.push("ran"); } catch (e) { r.push(e.name); }
        }
        try { await ml.dynamicTools.srv1.search("q"); } catch (e) { r.push(e.message); }
        ml.dynamicTools.x = 1; ml.dynamicTools.srv1.y = 1;
        r.push(typeof ml.dynamicTools.x === "object", typeof ml.dynamicTools.srv1.y);
        r.push(typeof ml.dynamicTools.then, typeof ml.dynamicTools.srv1.then);
        return r;`);
    assert.deepEqual(valueOf(out), ["undefined", "TypeError", "TypeError", "TypeError", "TypeError", "ml.dynamicTools.srv1.search takes its arguments as one object", true, "function", "undefined", "undefined"]);
    assert.equal(asked.length, 0);
});

// --- the channel's dyn op ---

test("the dyn op passes exactly a bundle string, a function string and one plain object to deps.dyn, and refuses every other shape without calling it", async () => {
    const got = [];
    const serve = isoServer("r1", [], { deref: () => undefined, holders: async () => null, columns: async () => ({ rowCount: 0, columns: {} }), dyn: async (a) => { got.push(a); return { ok: "R" }; } });
    assert.deepEqual(await serve({ op: "dyn", args: ["srv1", "search", { q: "x" }] }), { ok: "R" });
    for (const args of [undefined, [], ["srv1", "search"], ["srv1", "search", {}, 1], [1, "search", {}], ["srv1", 2, {}], ["srv1", "search", null], ["srv1", "search", [1]], ["srv1", "search", "q"]])
        assert.deepEqual(await serve({ op: "dyn", args }), { error: ISO_REFUSED.malformed }, JSON.stringify(args));
    assert.deepEqual(got, [["srv1", "search", { q: "x" }]]);
});

test("without deps.dyn the op is answered as any request the worker does not answer, naming no member; a throwing call answers its message", async () => {
    const base = { deref: () => undefined, holders: async () => null, columns: async () => ({ rowCount: 0, columns: {} }) };
    assert.deepEqual(await isoServer("r1", [], base)({ op: "dyn", args: ["srv1", "search", {}] }), { error: ISO_REFUSED.malformed });
    assert.ok(!Object.values(ISO_REFUSED).some((t) => t.includes("dynamicTools")), "no channel sentence names the member");
    assert.deepEqual(await isoServer("r1", [], { ...base, dyn: async () => { throw new Error("boom"); } })({ op: "dyn", args: ["srv1", "search", {}] }), { error: "boom" });
});

test("HALTING: dyn requests spend the pointer reads' budget; past it each is refused without calling deps.dyn", async () => {
    let calls = 0;
    const serve = isoServer("r1", [], { deref: () => undefined, holders: async () => null, columns: async () => ({ rowCount: 0, columns: {} }), dyn: async () => { calls++; return { ok: "R" }; } });
    for (let i = 0; i < ISO_ASK_MAX; i++) await serve({ op: "dyn", args: ["srv1", "search", {}] });
    assert.deepEqual(await serve({ op: "dyn", args: ["srv1", "search", {}] }), { error: ISO_REFUSED.budget });
    assert.equal(calls, ISO_ASK_MAX);
});

// --- a whole run: the worker binds it with the switch on, asks with the top-level card, and sends what the card showed ---

const HT = { timeout: 60000 };
const TOOLS_URL = "http://host/api/v1/tools/";
/** A bundle's execute endpoint. */
const execUrl = (id) => `http://host/api/v1/tools/id/${id}/execute`;
const SPECS = [{ id: "srv1", name: "Search", meta: { description: "" }, specs: [{ name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" }, n: { type: "number" } } } }] }];
/** The exec's answer: its returned value, the isolated-world note after it dropped. */
const answerOf = (text) => parsed(String(text).split("\n\n(Ran in an isolated world")[0]);

/**
 * A run given srv1, whose model calls exec with `js` in an isolated world, with the person answering each nested ask
 * `decide(ask)` (true, false, or null to leave it). `js` a list: one isolated exec each, with the
 * switch set to `flips[i]` just before the i-th, as the person's approved `change_setting` would set it; {@link END} in it
 * ends the turn there, `onEnd(bg, hash)` runs, and the person's follow-up turn takes the rest.
 * @returns the exec's result text (a list for a list), the asks seen, and every execute request's body
 */
async function isoRun(js, { functionSurface = true, decide = () => true, result = "R", onBg, flips = [], onEnd, tap, specs = SPECS } = {}) {
    const asked = [];
    const scripts = Array.isArray(js) ? js.map((x) => (x === END ? { end: true } : { name: "exec", script: () => x, world: "isolated" })) : [{ name: "exec", args: { js, world: "isolated" } }];
    const r = await runOn("userScripts", scripts, {
        ...(onEnd ? { onEnd } : {}),
        between: (i, { bg }) => { tap?.(i, bg); if (typeof flips[i] === "boolean") bg.setSync({ functionSurface: flips[i] }); },
        fetches: [],
        bodies: { [TOOLS_URL]: JSON.stringify(specs), ...Object.fromEntries(specs.map((b) => [execUrl(b.id), JSON.stringify({ tool_id: b.id, name: "search", result })])) },
        types: { [TOOLS_URL]: "application/json", ...Object.fromEntries(specs.map((b) => [execUrl(b.id), "application/json"])) },
        configExtra: { commanderServerTools: specs.map((b) => b.id), functionSurface },
        ...(onBg ? { onBg } : {}),
        onStep: async (bg, ev) => {
            for (const a of ev.asks ?? []) {
                if (a.state !== "pending" || asked.some((x) => x.id === a.id)) continue;
                asked.push(a);
                const d = await decide(a, bg);
                if (d !== null) void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: d } });
            }
        },
    });
    const urls = new Set(specs.map((b) => execUrl(b.id)));
    const sent = r.bg.calls.filter((c) => urls.has(c.url)).map((c) => c.body);
    return { text: Array.isArray(js) ? r.results : r.results[0], asked, sent };
}

test("HOST: switch on, an isolated exec's call asks once with the top-level card, sends exactly its arguments, and gets the tool's text", HT, async () => {
    const { text, asked, sent } = await isoRun(`return await ml.dynamicTools.srv1.search({ q: "cats", n: 3 });`);
    assert.equal(answerOf(text), "R", text);
    assert.equal(asked.length, 1);
    const top = buildServerTools({}, [{ id: "srv1", name: "Search", description: "", functions: SPECS[0].specs }], ["srv1"], [])[0].render({}, { q: "cats", n: 3 });
    assert.equal(asked[0].kind, "server");
    assert.equal(JSON.stringify(asked[0].facts.card), JSON.stringify(top), "the top-level call's card, byte for byte (the worker's realm made it)");
    assert.equal(JSON.stringify(sent), JSON.stringify([{ name: "search", arguments: { q: "cats", n: 3 }, stream: true }]));
    assert.match(text, /ml has only [^)]*ml\.dynamicTools/, "the note names the member the exec was given");
});

test("HOST: declined, the script's call rejects with Denied and nothing is sent", HT, async () => {
    const { text, asked, sent } = await isoRun(`try { await ml.dynamicTools.srv1.search({ q: "x" }); return "ran"; } catch (e) { return [e.code, /declined/.test(e.message)]; }`, { decide: () => false });
    assert.deepEqual(answerOf(text), ["Denied", true], text);
    assert.equal(asked.length, 1);
    assert.equal(sent.length, 0);
});

test("HOST: switch off, the same exec gets today's sentence for a member it lacks, its note does not name the member, and there is no card and nothing sent", HT, async () => {
    const { text, asked, sent } = await isoRun(`try { await ml.dynamicTools.srv1.search({ q: "x" }); return "ran"; } catch (e) { return e.message; }`, { functionSurface: false });
    assert.equal(answerOf(text), `ml.dynamicTools is not available in this exec, which runs in an isolated world: it has ml.${isolatedMembers({ reads: [] }).join(", ml.")}. Do the rest in another call.`, text);
    assert.doesNotMatch(text, /dynamicTools,|dynamicTools\)/, "the note lists only what it has");
    assert.equal(asked.length, 0);
    assert.equal(sent.length, 0);
});

// --- the switch as the run was assembled: turning it on never adds the member to a run already built (coordinator, 2026-12-18) ---

/** In {@link isoRun}'s list: the turn ends here. */
const END = Symbol("end");
const TRY = `try { await ml.dynamicTools.srv1.search({ q: "x" }); return "ran"; } catch (e) { return e.message; }`;
/** The off sentence an isolated exec gets for the member. */
const ISO_OFF = () => `ml.dynamicTools is not available in this exec, which runs in an isolated world: it has ml.${isolatedMembers({ reads: [] }).join(", ml.")}. Do the rest in another call.`;

test("HOST: a run built with the switch off, then switched on (the person approved change_setting): the exec still gets the off sentence, with no card and nothing sent", HT, async () => {
    const { text, asked, sent } = await isoRun([TRY], { functionSurface: false, flips: [true] });
    assert.equal(answerOf(text[0]), ISO_OFF(), text[0]);
    assert.equal(asked.length, 0);
    assert.equal(sent.length, 0);
});

test("HOST: a run built with the switch on: off, its next exec gets the off sentence with no card; on again, the exec after asks and runs", HT, async () => {
    const { text, asked, sent } = await isoRun([TRY, TRY], { flips: [false, true] });
    assert.equal(answerOf(text[0]), ISO_OFF(), text[0]);
    assert.equal(answerOf(text[1]), "ran", text[1]);
    assert.equal(asked.length, 1, "one card, for the exec after the switch came back on");
    assert.equal(sent.length, 1);
});

test("HOST: after a worker restart a resumed run keeps the value it was assembled with: built on, its exec still has the member; built off with the switch on now, still the off sentence", HT, async () => {
    // The claim: a resume rebuilds the run's payload from the stored one, so the restart neither drops nor adds the member.
    // The worker stops with the run's snapshot stored as it was while its first turn ran (a settled turn drops it, so it
    // is put back), then a new worker restores it and the person's next message resumes it.
    const restarted = () => {
        let snap;
        const tap = (i, bg) => { if (i === 0) snap = structuredClone(Object.entries(bg.localStore).find(([k]) => k.startsWith("ml_bgrun_"))); };
        const onEnd = async (bg, hash) => {
            assert.equal(snap?.[0], `ml_bgrun_${hash}`, "the run's snapshot was stored while it ran");
            for (let i = 0; i < 4000 && bg.localStore[snap[0]]; i++) await new Promise((r) => setTimeout(r, 0));
            bg.localStore[snap[0]] = { ...snap[1], ts: Date.now() };
            bg.setSync({ functionSurface: true });
            await bg.context.__mlEvictForTest();
        };
        return { tap, onEnd };
    };
    const on = await isoRun(["return 0;", END, TRY], restarted());
    assert.equal(answerOf(on.text.at(-1)), "ran", on.text.at(-1));
    assert.equal(on.sent.length, 1);
    const off = await isoRun(["return 0;", END, TRY], { functionSurface: false, ...restarted() });
    assert.equal(answerOf(off.text.at(-1)), ISO_OFF(), off.text.at(-1));
    assert.equal(off.asked.length, 0);
    assert.equal(off.sent.length, 0);
});

/** The seven page-survey tools the switch takes out of the offer (tool-registry.ts `dropsFromOffer`). */
const SURVEY = ["findByText", "interactives", "describeElement", "ancestors", "countMatches", "sampleText", "pageInfo"];
/**
 * The tool names each model request of a two-turn run offered: built with the switch at `built`, flipped to `!built`
 * before the first turn's exec, then the person's follow-up starts the second turn.
 */
async function offersAcrossFlip(built) {
    const r = await runOn("userScripts", [{ name: "exec", script: () => "return 1;", world: "isolated" }, { end: true }, { name: "exec", script: () => "return 2;", world: "isolated" }], {
        fetches: [], configExtra: { functionSurface: built, autoApproveReadonly: true },
        between: (i, { bg }) => { if (i === 0) bg.setSync({ functionSurface: !built }); },
    });
    return r.bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => (c.body.tools ?? []).map((t) => t.function?.name ?? t.name));
}

test("HOST: the top-level offer is the one the run was assembled with: a flip of the switch mid-run changes no later request's tools, the next turn's included", HT, async () => {
    for (const built of [false, true]) {
        const offers = await offersAcrossFlip(built);
        assert.ok(offers.length >= 3, `both turns reached the model (${offers.length} requests)`);
        for (const o of offers) assert.deepEqual(o, offers[0], `built ${built}: every request offers what the first did`);
        for (const n of SURVEY) assert.equal(offers[0].includes(n), !built, `built ${built}: ${n} ${built ? "left" : "stays in"} the offer`);
    }
});

test("HOST: the switch turned off while an exec's first call is asked: its second call gets the off sentence, with no card and nothing sent", HT, async () => {
    const js = `const out = []; for (const q of ["a", "b"]) { try { out.push(await ml.dynamicTools.srv1.search({ q })); } catch (e) { out.push(e.message); } } return out;`;
    // The person turns the setting off while the first call's card is up, then allows that card.
    const { text, asked, sent } = await isoRun(js, { decide: (_a, bg) => { bg.setSync({ functionSurface: false }); return true; } });
    assert.deepEqual(answerOf(text), ["R", ISO_OFF()], text);
    assert.equal(asked.length, 1, "no card for the call made after the switch went off");
    assert.equal(JSON.stringify(sent), JSON.stringify([{ name: "search", arguments: { q: "a" }, stream: true }]), "only the first call was sent");
});

test("HOST: a 10,000-character bundle id asks by subscript; an id sharing its first 64 characters is Denied, with no card and nothing sent", HT, async () => {
    const LONG = `b${"x".repeat(9_999)}`;
    const NEAR = `${LONG.slice(0, 64)}y`;
    const specs = [{ ...SPECS[0], id: LONG }];
    const js = `const out = []; for (const id of [${JSON.stringify(NEAR)}, ${JSON.stringify(LONG)}]) { try { out.push(await ml.dynamicTools[id].search({ q: id.length })); } catch (e) { out.push([e.code, e.message]); } } return out;`;
    const { text, asked, sent } = await isoRun(js, { specs });
    const v = answerOf(text);
    assert.equal(LONG.length, 10_000);
    assert.deepEqual(v[0], ["Denied", `ml.dynamicTools: ${JSON.stringify(`${LONG.slice(0, 64)}.search`)} is not one of this run's tools`], text);
    assert.equal(v[1], "R", text);
    assert.equal(asked.length, 1, "one card, for the exact id");
    assert.equal(asked[0].facts.bundle, LONG, "the card names the whole id");
    assert.equal(JSON.stringify(sent), JSON.stringify([{ name: "search", arguments: { q: 10_000 }, stream: true }]), "only the exact id's call was sent");
});

test("HOST: the \"@page\" set is empty on a functionSurface run until the site-tool build: a call answers \"not one of this run's tools\", with no card and nothing sent", HT, async () => {
    const js = `try { await ml.dynamicTools["@page"].search({ q: "x" }); return "ran"; } catch (e) { return [e.code, e.message]; }`;
    const { text, asked, sent } = await isoRun(js);
    assert.deepEqual(answerOf(text), ["Denied", `ml.dynamicTools: ${JSON.stringify("@page.search")} is not one of this run's tools`], text);
    assert.equal(asked.length, 0, "no card");
    assert.equal(sent.length, 0, "nothing sent");
});

test("HOST: a registered value in the tool's answer reaches the script as the session's fake", HT, async () => {
    const SECRET = "orchid-lantern-meridian-4471";
    const { text } = await isoRun(`const r = await ml.dynamicTools.srv1.search({ q: "x" }); return { raw: r.includes(${JSON.stringify(SECRET.slice(0, 10))} + ${JSON.stringify(SECRET.slice(10))}), fake: /^pass=RDCT[A-Za-z0-9]+$/.test(r) };`, {
        result: `pass=${SECRET}`, onBg: (bg) => bg.setLocal({ ml_secret_registry: [{ name: "GH", value: SECRET }] }),
    });
    assert.deepEqual(answerOf(text), { raw: false, fake: true }, text);
});

// --- an exec's lease clock stands still from a call's arrival to its answer ---

/**
 * Run `js` in an isolated exec whose lease is 150 ms. From the script's start each settings read takes 600 ms, and the
 * person answers each card after 600 ms.
 * @returns the exec's result text, how many reads were held, and the step asks seen
 */
async function leasedRun(js, extra = {}) {
    const asked = [];
    let started = false, held = 0;
    const slow = (f) => new Promise((r) => setTimeout(r, 600)).then(f);
    const r = await runOn("userScripts", [{ name: "exec", args: { js, world: "isolated", expect_ms: 150 } }], {
        ticks: 12_000,
        fetches: [],
        bodies: { [TOOLS_URL]: JSON.stringify(SPECS), [execUrl("srv1")]: JSON.stringify({ tool_id: "srv1", name: "search", result: "R" }) },
        types: { [TOOLS_URL]: "application/json", [execUrl("srv1")]: "application/json" },
        configExtra: { commanderServerTools: ["srv1"], functionSurface: true },
        onExecute: () => { started = true; },
        onBg: (bg) => {
            const sync = bg.context.chrome.storage.sync, get = sync.get;
            sync.get = (...a) => {
                if (!started) return get.apply(sync, a);
                held++;
                const cb = typeof a.at(-1) === "function" ? a.pop() : null;
                const p = slow(() => get.apply(sync, a));
                if (cb) { void p.then(cb); return undefined; }
                return p;
            };
        },
        onStep: (bg, ev) => {
            for (const a of ev.asks ?? []) {
                if (a.state !== "pending" || asked.some((x) => x.id === a.id)) continue;
                asked.push(a);
                void slow(() => bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: true } }));
            }
        },
        ...extra,
    });
    return { text: r.results[0], held, asked };
}

test("HOST: an ml.dynamicTools call whose settings read and card each outlast the exec's lease: the exec stays attached, the card is the step's, and the answer is the step's result", HT, async () => {
    const { text, held, asked } = await leasedRun(`return await ml.dynamicTools.srv1.search({ q: "x" });`);
    assert.ok(held > 0, "control: a settings read was held past the lease");
    assert.equal(answerOf(text), "R", text);
    assert.equal(asked.length, 1, "one card, on the step");
});

test("HOST: an ml.sh call whose settings reads and card each outlast the exec's lease: the exec stays attached, the card is the step's, and the answer is the step's result", HT, async () => {
    const host = fakeNativeHost({ done: () => ({ out: "built\n", err: "", code: 0 }) });
    const { text, held, asked } = await leasedRun(`return (await ml.sh.run(["make", "all"])).code;`, { onNative: host.onNative, configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] } });
    assert.ok(held > 0, "control: a settings read was held past the lease");
    assert.equal(answerOf(text), 0, text);
    assert.equal(asked.length, 1, "one card, on the step");
});

test("HOST: the same exec waiting on its own code past the lease is detached, its call's answer not awaited: the lease is in force", HT, async () => {
    const { text } = await leasedRun(`await ml.tasks.wait("t000000").catch(() => {}); await new Promise(() => {});`);
    assert.match(String(text), /^Detached: exec detached as task t[0-9a-f]{6}/, text);
});
