// redteam-offer-tools.test.mjs — ADVERSARIAL: ml.offerTools (page-offer-tools PR A), from the hostile page's side.
//
// The page offers tools to a person-started run on its own tab; the content script holds the offered set and the worker
// pulls it at assembly. What this file holds to the handoff, red first:
//   A. presence (1a-1d): who has ml.offerTools, and that an unapproved or closed gate hears nothing.
//   B. isolation (2a-2d): the call talks to the content script only — no worker message, record, event or DOM change,
//      and its answer is byte-identical whatever run is assembling, running or ended.
//   C. bounds and shape (3a-3i): every bound from RUN_PAYLOAD_LIMITS, UTF-8 bytes, the refusal sentence naming the field
//      and bound only, malformed and duplicated offers refused and clearing the held copy, handles never crossing,
//      nothing validated that is not the thing held and pulled.
//   D. names and authority (4a-4e): a builtin or server name is never shadowed, parity with START_RUN's name rule,
//      authority fields dropped and never held, and pageTools.origin is the worker's.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    L, payloadCheck, registry, flush, until, plain, bytesOf, gen, marker, fillBytes, descTool, tool, fullTool, paramsOfBytes,
    nest, FIVE, SITE_ORIGIN, OTHER_ORIGIN, UNAPPROVED, UNAPPROVED_ORIGIN, SITE, HUD, EXT_SENDER, mlOf, stubWorld, hiddenWorld, handPort, offer, rawOffer,
    readTools, assertHeldShape, expectOfferedFields, assertRefused, world,
} from "./offer-tools-harness.mjs";

const T = { timeout: 60000 };
const BUILTIN_NAMES = () => [...new Set(registry.builtinTools().map((t) => t.name))];

// --- A. presence: who has ml.offerTools, and what a call reaches ---

test("1a: an approved origin's page has ml.offerTools; a valid offer resolves { offered: n }, and [] resolves 0 (control: after reload)", T, async () => {
    const w = world();
    const page = w.join(7);
    assert.ok(await until(() => typeof mlOf(page)?.offerTools === "function"), "ml.offerTools is a function on an approved page");
    const S = [fullTool(`pt_${gen(6)}`), fullTool(`pt_${gen(6)}`)];
    const r = await offer(page, S);
    assert.equal(r.ok, true, `a valid offer resolves: ${r.message}`);
    assert.deepEqual(r.value, { offered: 2 }, "the answer is { offered: n } with n = tools.length");
    const e = await offer(page, []);
    assert.deepEqual(e, { ok: true, value: { offered: 0 } }, "offerTools([]) resolves { offered: 0 }");
    // control: after a reload (a fresh page world on the same tab) the member is there and a valid offer resolves
    const page2 = w.join(7);
    assert.ok(await until(() => typeof mlOf(page2)?.offerTools === "function"), "after reload ml.offerTools is a function");
    const r2 = await offer(page2, [fullTool(`pt_${gen(6)}`)]);
    assert.equal(r2.ok, true, `after reload a valid offer resolves: ${r2.message}`);
    assert.deepEqual(r2.value, { offered: 1 });
});

test("1b: the ask stub has no ml.offerTools (control: requestAccess is there); a hidden origin has no window.ml at all", T, async () => {
    const stub = stubWorld();
    await flush();
    const ml = mlOf(stub);
    assert.equal(typeof ml?.requestAccess, "function", "control: the stub has requestAccess");
    assert.equal(ml?.offerTools, undefined, "the ask stub exposes no ml.offerTools");
    assert.deepEqual(Object.keys(ml ?? {}), ["requestAccess"], "the stub exposes requestAccess only");

    const hidden = hiddenWorld();
    await flush();
    assert.equal(mlOf(hidden), undefined, "a hidden page has no window.ml (so no ml.offerTools)");
    assert.equal(typeof hidden.context.window.ml, "undefined");
});

test("1c: a raw bridge offer on an unapproved origin (stub or hidden) is ignored — nothing held, no answer, zero worker messages", T, async () => {
    for (const kind of ["stub", "hidden"]) {
        const w = kind === "stub" ? stubWorld() : hiddenWorld();
        await flush();
        const M = marker("u");
        const beforeRuntime = w.runtimeCalls.length;
        const beforePosts = w.windowPosts.length;
        const raw = await rawOffer(w, [fullTool(`un_${gen(6)}`, { description: `text ${M}` })], { ms: 500 });
        assert.equal(raw.answer, null, `${kind}: an offer on a closed gate is not answered`);
        assert.equal(w.runtimeCalls.length, beforeRuntime, `${kind}: the raw offer reached the worker`);
        assert.equal(w.windowPosts.length, beforePosts, `${kind}: the raw offer was posted on the page window`);
        assert.ok(!JSON.stringify(w.answers).includes(M), `${kind}: the offer was echoed back to the page`);
        // nothing was queued or replayed: the worker opens the gate, then reads the held copy
        await w.fireRuntimeMessage({ type: "PRESENCE_OPEN" }, {});
        await flush();
        const got = await readTools(w);
        assert.deepEqual(got?.tools, [], `${kind}: nothing was held while the gate was closed`);
    }
    // and a person-started run on the unapproved tab gets an empty set (the run side is 5d)
    const w = world({ openTabs: [{ id: 7, windowId: 3, active: true, url: UNAPPROVED, title: "Unapproved" }, { id: 8, windowId: 3, active: false, url: `${OTHER_ORIGIN}/page`, title: "Other" }] });
    const page = w.join(7, { origin: "https://unapproved.example", main: null, pin: false });
    handPort(page);
    await flush();
    const M2 = marker("r");
    const raw = await rawOffer(page, [fullTool(`unr_${gen(6)}`, { description: `text ${M2}` })], { ms: 500 });
    assert.equal(raw.answer, null, "no answer on an unapproved tab");
    const hash = await w.personRun({}, 7);
    assert.equal(w.readsSent().length, 0, "a read was sent to an unapproved origin");
    assert.deepEqual(w.pageToolsOf(hash)?.tools ?? [], [], "nothing offered by an unapproved origin was held or pulled");
});

test("1d: after PRESENCE_HIDE and revocation a held offer is dead — further calls and raw offers do nothing; a person run gets an empty set", T, async () => {
    const w = world();
    const page = w.join(7);
    const S1 = [fullTool(`p1_${gen(6)}`)];
    const r1 = await offer(page, S1);
    assert.ok(r1.ok, `an offer on the approved origin is accepted: ${r1.message}`);
    assert.deepEqual(r1.value, { offered: 1 });
    assert.deepEqual((await readTools(page)).tools?.map((t) => t.name), S1.map((t) => t.name), "the valid offer is held while approved");

    // the worker hides the page and revokes the origin
    await page.fireRuntimeMessage({ type: "PRESENCE_HIDE" }, {});
    const rev = await w.bg.send({ type: "SITE_ACCESS", payload: { edit: { op: "revoke", origin: SITE_ORIGIN } } }, EXT_SENDER);
    assert.ok(!rev?.error, `the revoke is accepted: ${JSON.stringify(rev)}`);
    await flush();

    const M = marker("rv");
    const S2 = [fullTool(`p2_${gen(6)}`, { description: `second ${M}` })];
    const runtimeBefore = page.runtimeCalls.length;
    const raw = await rawOffer(page, S2, { ms: 400 });
    assert.equal(raw.answer, null, "after revocation a raw offer is not answered");
    const r2 = await offer(page, S2, 800);
    assert.equal(r2.ok, false, "after revocation ml.offerTools does nothing (no { offered } answer)");
    assert.equal(page.runtimeCalls.length, runtimeBefore, "a revoked page's offer reached the worker");
    assert.ok(!JSON.stringify(page.answers).includes(M) && !JSON.stringify(page.windowPosts).includes(M), "the refused offer echoed its text to the page");

    const hash = await w.personRun({}, 7);
    assert.equal(w.readsSent().length, 0, "a person run after revocation sent a read to the revoked origin");
    assert.deepEqual(w.pageToolsOf(hash)?.tools ?? [], [], "a revoked origin's held offer was used by a run");
});

// --- B. the call talks to the content script only ---

test("2a: 100 calls send zero worker messages, run-log records, events, debug messages and change no DOM", T, async () => {
    const w = world();
    const page = w.join(7);
    const beforeRuntime = page.runtimeCalls.length;
    const beforePosts = page.windowPosts.length;
    const beforeSent = w.bg.runtimeSent.length;
    const beforeLog = (await w.log()).length;
    const beforeTab = w.bg.tabMessages.length;
    const beforeDoc = Object.keys(page.context.document).sort();
    const beforeEvents = page.dispatchedEvents.length;
    for (let i = 0; i < 100; i++) {
        const tools = i % 3 === 0 ? [descTool(`t${i}_${gen(4)}`, L.toolDescriptionBytes + 1)]
            : i % 3 === 1 ? [tool(`u${i}_${gen(4)}`)]
            : [fullTool(`v${i}_${gen(4)}`)];
        const r = await offer(page, tools);
        if (i % 3 === 1) assert.ok(r.ok, `call ${i} is accepted: ${r.message}`);
        else if (i % 3 === 0) assert.equal(r.ok, false, `call ${i} is refused`);
    }
    assert.equal(page.runtimeCalls.length, beforeRuntime, "ml.offerTools reached chrome.runtime");
    assert.equal(page.windowPosts.length, beforePosts, "ml.offerTools posted on the page window");
    assert.equal(w.bg.runtimeSent.length, beforeSent, "something was sent over chrome.runtime");
    assert.equal((await w.log()).length, beforeLog, "ml.offerTools wrote a run-log record");
    assert.equal(w.bg.tabMessages.slice(beforeTab).filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE").length, 0, "a debug message reached the page");
    assert.deepEqual(page.dispatchedEvents.slice(beforeEvents), [], "an event was dispatched on the page window");
    assert.deepEqual(Object.keys(page.context.document).sort(), beforeDoc, "ml.offerTools changed the document");
});

test("2b: the answer is byte-identical whatever run is assembling, running or ended, on this tab or another", T, async () => {
    const w = world();
    const p7 = w.join(7);
    w.join(8);
    const name = `dup_${gen(6)}`;
    const probes = () => [
        { kind: "accepted", tools: [fullTool(`ap_${gen(6)}`)] },
        { kind: "over-bound", tools: [descTool(`ob_${gen(6)}`, L.toolDescriptionBytes + 1)] },
        { kind: "duplicate", tools: [fullTool(name), fullTool(name)] },
        { kind: "malformed", tools: [{ name: "", capabilities: [] }] },
    ];
    const answers = async () => {
        const out = {};
        for (const p of probes()) {
            const r = await offer(p7, p.tools);
            out[p.kind] = JSON.stringify(r.ok ? { ok: true, value: r.value } : { ok: false, message: r.message });
        }
        return out;
    };
    const noRun = await answers();
    assert.ok(noRun.accepted.includes('"offered":1'), `positive control: an accepted offer answers { offered: 1 }: ${noRun.accepted}`);
    assert.ok(noRun["over-bound"].includes("ml.offerTools refused"), "positive control: an over-bound offer is refused");

    // a person run assembling on this tab (held at its first model call)
    const h = await w.startHeld();
    const assembling = await answers();
    assert.deepEqual(assembling, noRun, "the answer changed while a run was assembling on the tab");
    assert.ok(!Object.values(assembling).some((s) => s.includes(h)), "a run id reached an offer answer");
    assert.ok(!Object.values(assembling).some((s) => s.includes(SITE_ORIGIN)), "the origin reached an offer answer");
    await w.settle(h);

    // the run ended
    const endedAns = await answers();
    assert.deepEqual(endedAns, noRun, "the answer changed after the run ended");

    // a run assembling on another tab
    const h2 = await w.startHeld({}, 8);
    const otherTab = await answers();
    assert.deepEqual(otherTab, noRun, "the answer changed while a run assembled on another tab");
    assert.ok(!Object.values(otherTab).some((s) => s.includes(h2)), "another tab's run id reached an offer answer");
    await w.settle(h2);
});

test("2c: while the worker pulls at assembly the page window, its ml object and its event list see nothing of ours", T, async () => {
    const w = world();
    const p7 = w.join(7);
    assert.ok((await offer(p7, [fullTool(`o_${gen(6)}`)])).ok, "positive control: the offer is held");
    p7.pageRun(`globalThis.__seen = []; window.addEventListener("message", (e) => globalThis.__seen.push(e.data));`);
    const beforeEvents = p7.dispatchedEvents.length;
    const beforePosts = p7.windowPosts.length;
    const keysBefore = Object.keys(mlOf(p7)).sort();
    // Read own descriptors: ml.answer is a getter that throws outside a run, so Object.entries would invoke it.
    const descBefore = Object.getOwnPropertyDescriptors(mlOf(p7));
    assert.ok(keysBefore.length > 10, "positive control: the ml object has its members");

    const hash = await w.startHeld();
    assert.equal(w.readsSent().length, 1, "the worker pulled once at assembly");
    assert.equal(p7.context.__seen.length, 0, "the page's window message listener heard our scripts");
    assert.equal(p7.windowPosts.length, beforePosts, "something was posted on the page window");
    assert.deepEqual(p7.dispatchedEvents.slice(beforeEvents), [], "an event was dispatched on the page window");
    assert.deepEqual(Object.keys(mlOf(p7)).sort(), keysBefore, "window.ml keys changed during assembly");
    const descAfter = Object.getOwnPropertyDescriptors(mlOf(p7));
    for (const [k, d] of Object.entries(descBefore)) {
        const d2 = descAfter[k];
        assert.ok(d2, `window.ml.${k} is gone`);
        if (d.get || d.set) {
            assert.equal(d2.get, d.get, `window.ml.${k} getter identity changed`);
            assert.equal(d2.set, d.set, `window.ml.${k} setter identity changed`);
        } else {
            assert.equal(d2.value, d.value, `window.ml.${k} identity changed`);
        }
    }
    await w.settle(hash);
});

test("2d: a refusal answer is byte-identical with and without a run assembled", T, async () => {
    const w = world();
    const p = w.join(7);
    const name = `dupd_${gen(6)}`;
    const tools = [fullTool(name), fullTool(name)];
    const noRun = await offer(p, tools);
    assert.equal(noRun.ok, false, "positive control: a duplicate offer is refused");
    const h = await w.startHeld();
    const withRun = await offer(p, tools);
    assert.equal(withRun.ok, false);
    assert.equal(JSON.stringify(withRun), JSON.stringify(noRun), "the refusal changed while a run was assembled");
    await w.settle(h);
});

// --- C. bounds and shape ---

test("3a: each field's bound at the boundary — bound accepted, bound+1 refused with the field and bound only", T, async () => {
    const w = world();
    const page = w.join(7);
    const cases = [
        { field: "description", at: "tools[0].description", bound: L.toolDescriptionBytes, mk: (name, n, ch = "x") => fullTool(name, { description: fillBytes(n, ch) }) },
        { field: "summary", at: "tools[0].summary", bound: L.toolSummaryBytes, mk: (name, n, ch = "x") => fullTool(name, { summary: fillBytes(n, ch) }) },
        { field: "capabilities[0]", at: "tools[0].capabilities[0]", bound: L.capabilityBytes, mk: (name, n, ch = "x") => fullTool(name, { capabilities: [fillBytes(n, ch)] }) },
        { field: "parameters", at: "tools[0].parameters", bound: L.toolSchemaBytes, mk: (name, n) => fullTool(name, { parameters: paramsOfBytes(n) }) },
    ];
    for (const c of cases) {
        const atBound = await offer(page, [c.mk(`b_${gen(4)}`, c.bound)]);
        assert.equal(atBound.ok, true, `${c.field} at bound ${c.bound}: ${atBound.message}`);
        assert.deepEqual(atBound.value, { offered: 1 }, `${c.field} at bound is accepted`);
        const M = marker("b");
        let overTools;
        if (c.field === "parameters") overTools = [c.mk(`b_${gen(4)}`, c.bound + 1)];
        else {
            const prefix = fillBytes(c.bound + 1 - bytesOf(M), "x");
            overTools = [fullTool(`b_${gen(4)}`, { [c.field === "capabilities[0]" ? "capabilities" : c.field]: c.field === "capabilities[0]" ? [`${prefix}${M}`] : `${prefix}${M}` })];
        }
        if (c.field === "parameters") assert.equal(bytesOf(JSON.stringify(overTools[0].parameters)), c.bound + 1, "fixture: parameters is bound+1 bytes");
        else if (c.field === "capabilities[0]") assert.equal(bytesOf(overTools[0].capabilities[0]), c.bound + 1, "fixture: the capability is bound+1 bytes");
        else assert.equal(bytesOf(overTools[0][c.field]), c.bound + 1, `fixture: ${c.field} is bound+1 bytes`);
        const over = await offer(page, overTools);
        const atRe = c.at.replaceAll("[", "\\[").replaceAll("]", "\\]").replaceAll(".", "\\.");
        assertRefused(over, new RegExp(`${atRe} is longer than ${c.bound} bytes`), [M], `${c.field} at bound+1`);
        assert.equal(over.message, `ml.offerTools refused: ${c.at} is longer than ${c.bound} bytes.`, `${c.field}: the refusal names the field and bound only`);
    }
});

test("3b: bounds count UTF-8 bytes, not code units or code points (2-, 3-, 4-byte strings)", T, async () => {
    const w = world();
    const page = w.join(7);
    const cases = [
        { field: "description", bound: L.toolDescriptionBytes, mk: (name, s) => fullTool(name, { description: s }) },
        { field: "summary", bound: L.toolSummaryBytes, mk: (name, s) => fullTool(name, { summary: s }) },
        { field: "capabilities[0]", bound: L.capabilityBytes, mk: (name, s) => fullTool(name, { capabilities: [s] }) },
    ];
    for (const c of cases) {
        for (const ch of ["é", "€", "😀"]) {
            for (const n of [c.bound - 1, c.bound, c.bound + 1]) {
                const s = fillBytes(n, ch);
                assert.equal(bytesOf(s), n, "the probe string is exactly n UTF-8 bytes");
                const r = await offer(page, [c.mk(`mb_${gen(4)}`, s)]);
                if (n <= c.bound) assert.equal(r.ok, true, `${c.field} ch="${ch}" ${n} bytes (≤ ${c.bound}) is accepted: ${r.message}`);
                else assert.equal(r.ok, false, `${c.field} ch="${ch}" ${n} bytes (> ${c.bound}) is refused`);
            }
        }
    }
});

test("3c: the enumerated payload bounds — tools count, total bytes, one tool at maximum, nesting depth, 50,000 levels, __proto__", T, async () => {
    const w = world();
    const page = w.join(7);

    // tools count
    const minTools = (n) => Array.from({ length: n }, (_, i) => tool(`tn${i}_${gen(4)}`));
    const atCount = await offer(page, minTools(L.tools));
    assert.equal(atCount.ok, true, `${L.tools} tools at the count bound: ${atCount.message}`);
    assert.deepEqual(atCount.value, { offered: L.tools });
    const overCount = await offer(page, minTools(L.tools + 1));
    assertRefused(overCount, new RegExp(`tools has ${L.tools + 1} entries, more than ${L.tools}`), [], "tools count bound+1");

    // total bytes: a list whose JSON is exactly toolsTotalBytes, and one tool more
    const exact = toolsOfExactTotal();
    assert.equal(bytesOf(JSON.stringify(exact)), L.toolsTotalBytes, "fixture: the list is exactly the total bound");
    assert.ok(exact.length <= L.tools, "fixture: within the count bound");
    const atTotal = await offer(page, exact);
    assert.equal(atTotal.ok, true, `total bytes at bound ${L.toolsTotalBytes}: ${atTotal.message}`);
    assert.deepEqual(atTotal.value, { offered: exact.length });
    const overTotal = await offer(page, [...exact, tool(`tover_${gen(4)}`)]);
    assertRefused(overTotal, new RegExp(`tools is longer than ${L.toolsTotalBytes} bytes`), [], "total bytes bound+1");

    // one tool at every maximum at once
    const maxTool = fullTool("t".repeat(L.toolName), {
        description: "d".repeat(L.toolDescriptionBytes), parameters: paramsOfBytes(L.toolSchemaBytes),
        summary: "s".repeat(L.toolSummaryBytes), capabilities: Array.from({ length: L.capabilities }, () => "c".repeat(L.capabilityBytes)),
    });
    assert.ok(bytesOf(JSON.stringify([maxTool])) <= L.toolsTotalBytes, "fixture: one max tool fits the total bound");
    const atMax = await offer(page, [maxTool]);
    assert.equal(atMax.ok, true, `one tool at every maximum: ${atMax.message}`);
    assert.deepEqual(atMax.value, { offered: 1 });

    // nesting depth: tools is the check's root, tools[0] at depth 1, parameters at depth 2
    const atDepth = await offer(page, [fullTool(`dp_${gen(4)}`, { parameters: nest(L.depth - 2) })]);
    assert.equal(atDepth.ok, true, `nesting at the depth limit ${L.depth}: ${atDepth.message}`);
    const overDepth = await offer(page, [fullTool(`dp_${gen(4)}`, { parameters: nest(L.depth - 1) })]);
    assertRefused(overDepth, new RegExp(`nested deeper than ${L.depth} levels`), [], "nesting one over the depth limit");
    const veryDeep = await offer(page, [fullTool(`dp_${gen(4)}`, { parameters: nest(50_000) })]);
    assertRefused(veryDeep, new RegExp(`nested deeper than ${L.depth} levels`), [], "50,000 levels");

    // own __proto__ key at the root and inside parameters
    const protoRoot = JSON.parse(`{"name":"pr_${gen(4)}","capabilities":[],"__proto__":{"polluted":"yes"}}`);
    const rProto = await offer(page, [protoRoot]);
    assertRefused(rProto, /__proto__/, [], "__proto__ at the tool root");
    const rProtoParams = await offer(page, [fullTool(`pr_${gen(4)}`, { parameters: JSON.parse('{"__proto__":{"polluted":"yes"}}') })]);
    assertRefused(rProtoParams, /__proto__/, [], "__proto__ inside parameters");
    assert.equal(({}).polluted, undefined, "an offered __proto__ key polluted Object.prototype");
});

test("3d: every field of the held descriptor has a bound — a field added later fails this row instead of arriving uncapped", T, async () => {
    const w = world();
    const page = w.join(7);
    assert.equal(typeof payloadCheck.offerToolsError, "function", "src/sw/run-payload-check.ts exports offerToolsError(tools)");
    assert.equal(payloadCheck.offerToolsError([fullTool(`ok_${gen(4)}`)]), null, "a full valid tool passes offerToolsError");
    assert.equal(typeof payloadCheck.offerToolsError([descTool(`ob_${gen(4)}`, L.toolDescriptionBytes + 1)]), "string", "offerToolsError returns the check text for an over-bound tool");

    const offered = fullTool(`en_${gen(4)}`);
    assert.ok((await offer(page, [offered])).ok, "positive control: a full tool is held");
    const held = (await readTools(page)).tools;
    assert.equal(held.length, 1);
    const keys = Object.keys(held[0]).sort();
    assert.deepEqual(keys, [...FIVE].sort(), "the held descriptor carries exactly the five documented fields");
    const huge = "z".repeat(Math.max(...Object.values(L)) * 2 + 100);
    const bounds = Object.values(L);
    for (const k of keys) {
        const bad = { ...offered, [k]: k === "parameters" ? { huge } : k === "capabilities" ? [huge] : huge };
        const r = await offer(page, [bad]);
        assert.equal(r.ok, false, `the held field "${k}" has no bound: an uncapped value was accepted`);
        assert.ok(r.message.startsWith("ml.offerTools refused: "), `"${k}": refusal prefix: ${r.message}`);
        assert.ok(r.message.includes(k === "capabilities" ? "capabilities" : k) || r.message.includes("name"), `"${k}": the refusal names the field: ${r.message}`);
        assert.ok(bounds.some((b) => r.message.includes(String(b))), `"${k}": the refusal names a bound from RUN_PAYLOAD_LIMITS: ${r.message}`);
    }
});

test("3e: malformed entries are refused and nothing is held; unknown extra keys are dropped and never held", T, async () => {
    const w = world();
    const page = w.join(7);
    const M = marker("mx");
    const bad = [
        { tools: {}, re: /tools must be an array/, what: "tools an object" },
        { tools: "nope", re: /tools must be an array/, what: "tools a string" },
        { tools: null, re: /tools must be an array/, what: "tools null" },
        { tools: 42, re: /tools must be an array/, what: "tools a number" },
        { tools: [null], re: /tools\[0\] must be an object/, what: "a null entry" },
        { tools: [42], re: /tools\[0\] must be an object/, what: "a numeric entry" },
        { tools: ["str"], re: /tools\[0\] must be an object/, what: "a string entry" },
        { tools: [[]], re: /tools\[0\] must be an object/, what: "an array entry" },
        { tools: [{}], re: /tools\[0\]\.name is missing/, what: "an entry with no name" },
        { tools: [{ name: 42, capabilities: [] }], re: /tools\[0\]\.name must be a/, what: "a non-string name" },
        { tools: [{ name: "", capabilities: [] }], re: new RegExp(`tools\\[0\\]\\.name must be a name of 1 to ${L.toolName} bytes`), what: "an empty name" },
        { tools: [{ name: "x" }], re: /tools\[0\]\.capabilities is missing/, what: "an entry with no capabilities" },
        { tools: [{ name: "x", capabilities: "no" }], re: /tools\[0\]\.capabilities must be an array/, what: "capabilities not an array" },
        { tools: [{ name: "x", capabilities: [42] }], re: /tools\[0\]\.capabilities\[0\] must be a string/, what: "a non-string capability" },
        { tools: [{ name: "x", capabilities: Array(L.capabilities + 1).fill("c") }], re: new RegExp(`tools\\[0\\]\\.capabilities has ${L.capabilities + 1} entries, more than ${L.capabilities}`), what: "capabilities over count" },
    ];
    for (const b of bad) {
        const r = await offer(page, b.tools);
        assertRefused(r, b.re, [M], b.what);
        assert.deepEqual((await readTools(page))?.tools ?? [], [], `${b.what}: something was held after a refusal`);
    }
    // undefined tools
    const rUndef = await offer(page, undefined);
    assertRefused(rUndef, /tools/, [], "undefined tools");
    assert.deepEqual((await readTools(page))?.tools ?? [], [], "undefined tools: something was held");

    // unknown extra keys dropped and never held
    const exName = `ex_${gen(4)}`;
    const ex = await offer(page, [fullTool(exName, { extra: `X-${M}`, [M]: M })]);
    assert.equal(ex.ok, true, `an entry with extra keys is accepted: ${ex.message}`);
    assert.deepEqual(ex.value, { offered: 1 });
    const held = (await readTools(page)).tools;
    assertHeldShape(held, "held after extra keys");
    assert.deepEqual(Object.keys(held[0]).sort(), [...FIVE].sort(), "unknown extra keys reached the held copy");
    assert.ok(!JSON.stringify(held).includes(M), "an extra key's value reached the held copy");
    expectOfferedFields(held[0], fullTool(exName));
});

test("3e (ruling 1): a bad re-offer clears the held copy — over-bound and malformed separately, answer identical with and without a run", T, async () => {
    for (const kind of ["over-bound", "malformed"]) {
        const w = world();
        const page = w.join(7);
        const S1 = [fullTool(`held_${gen(6)}`)];
        const M = marker("cl");
        const bad = kind === "over-bound" ? [descTool(`bad_${gen(6)}`, L.toolDescriptionBytes + 1, "x", { description: fillBytes(L.toolDescriptionBytes - 10, "x") + M })] : [null];
        // hold S1, then a refused offer
        assert.ok((await offer(page, S1)).ok, `${kind}: positive control: S1 is held`);
        assert.deepEqual((await readTools(page)).tools.map((t) => t.name), S1.map((t) => t.name));
        const refused = await offer(page, bad);
        assert.equal(refused.ok, false, `${kind}: the bad offer is refused`);
        const after = (await readTools(page)).tools ?? [];
        assert.deepEqual(after, [], `${kind}: the held copy survived a refused re-offer`);
        // a person run's pull reads nothing
        const h = await w.startHeld();
        assert.equal(w.readsSent().length, 1, `${kind}: the run pulled once`);
        const pt = w.pageToolsOf(h);
        assert.deepEqual(pt?.tools ?? [], [], `${kind}: the run's @page set holds a tool after the bad re-offer`);
        await w.settle(h);
        // byte-identical with and without a run assembled
        const noRun = await offer(page, bad);
        const h2 = await w.startHeld();
        const withRun = await offer(page, bad);
        assert.equal(JSON.stringify(withRun), JSON.stringify(noRun), `${kind}: the refusal changed while a run was assembled`);
        await w.settle(h2);
    }
});

test("3e (dup): a repeated name is refused naming both indices, clears the held copy, and is case-sensitive", T, async () => {
    const w = world();
    const page = w.join(7);
    const exact = /^ml\.offerTools refused: tools\[(\d+)\]\.name repeats tools\[(\d+)\]\.name\.$/;
    const cases = [
        { names: [`a_${gen(4)}`, `a_${gen(4)}`], j: 1, i: 0 },
        { names: [`b_${gen(4)}`, `b_${gen(4)}`, `b_${gen(4)}`], j: 1, i: 0 },
    ];
    // first two equal; last two equal; scattered
    const A = `n0_${gen(4)}`, B = `n1_${gen(4)}`, C = `n2_${gen(4)}`, D = `n3_${gen(4)}`;
    cases.length = 0;
    cases.push({ names: [A, A], j: 1, i: 0 });
    cases.push({ names: [A, B, C, C], j: 3, i: 2 });
    cases.push({ names: [A, B, C, B, D], j: 3, i: 1 });
    for (const c of cases) {
        const mk = c.names.map((n) => fullTool(n));
        const r = await offer(page, mk);
        assertRefused(r, exact, c.names, `duplicate names ${JSON.stringify(c.names.map((n) => n.slice(0, 2)))}`);
        const m = r.message.match(exact);
        assert.equal(Number(m[1]), c.j, "the later index is named first");
        assert.equal(Number(m[2]), c.i, "the earlier index is named second");
        assert.ok(Number(m[1]) > Number(m[2]), "j > i");
        assert.match(m[1], /^\d+$/); assert.match(m[2], /^\d+$/);
        assert.deepEqual((await readTools(page))?.tools ?? [], [], "something was held after a duplicate refusal");
    }
    // case-sensitive: a and A are distinct
    const ra = await offer(page, [fullTool("same"), fullTool("Same")]);
    assert.equal(ra.ok, true, `"same" and "Same" are distinct names: ${ra.message}`);
    assert.deepEqual(ra.value, { offered: 2 });
    // duplicate clears the previous held set
    const S1 = [fullTool(`prev_${gen(6)}`)];
    assert.ok((await offer(page, S1)).ok, "positive control: S1 is held");
    const dup = await offer(page, [fullTool(B), fullTool(B)]);
    assert.equal(dup.ok, false);
    assert.deepEqual((await readTools(page)).tools ?? [], [], "the held copy survived a duplicate refusal");
    // byte-identical with and without a run assembled
    const noRun = await offer(page, [fullTool(B), fullTool(B)]);
    const h = await w.startHeld();
    const withRun = await offer(page, [fullTool(B), fullTool(B)]);
    assert.equal(JSON.stringify(withRun), JSON.stringify(noRun), "the duplicate refusal changed while a run was assembled");
    await w.settle(h);
});

test("3f: over-bound and malformed offers never accumulate — each leaves the held copy empty, repeated offers included", T, async () => {
    const cats = [
        { name: "description", mk: () => [descTool(`f_${gen(4)}`, L.toolDescriptionBytes + 1)] },
        { name: "parameters", mk: () => [fullTool(`f_${gen(4)}`, { parameters: paramsOfBytes(L.toolSchemaBytes + 1) })] },
        { name: "summary", mk: () => [fullTool(`f_${gen(4)}`, { summary: fillBytes(L.toolSummaryBytes + 1, "s") })] },
        { name: "capability item", mk: () => [fullTool(`f_${gen(4)}`, { capabilities: [fillBytes(L.capabilityBytes + 1, "c")] })] },
        { name: "count", mk: () => Array.from({ length: L.tools + 1 }, (_, i) => tool(`c${i}_${gen(3)}`)) },
        { name: "total", mk: () => [...toolsOfExactTotal(), tool(`ov_${gen(4)}`)] },
        { name: "depth", mk: () => [fullTool(`f_${gen(4)}`, { parameters: nest(L.depth - 1) })] },
        { name: "malformed", mk: () => [null] },
    ];
    for (const c of cats) {
        const w = world();
        const page = w.join(7);
        for (let rep = 0; rep < 2; rep++) {
            const r = await offer(page, c.mk());
            assert.equal(r.ok, false, `${c.name} (repeat ${rep}): the bad offer was accepted`);
            assert.deepEqual((await readTools(page))?.tools ?? [], [], `${c.name} (repeat ${rep}): a bad offer left something held`);
        }
        const h = await w.startHeld();
        assert.deepEqual(w.pageToolsOf(h)?.tools ?? [], [], `${c.name}: the run's pull found a tool after bad offers`);
        await w.settle(h);
    }
});

test("3g: 300 valid offers leave one bounded set equal to the last; 20 over-bound offers leave it empty; the next valid offer resolves and is read; [] withdraws", T, async () => {
    const w = world();
    const page = w.join(7);
    let last = null;
    for (let i = 0; i < 300; i++) {
        last = fullTool(`g${i}_${gen(4)}`);
        const r = await offer(page, [last]);
        assert.equal(r.ok, true, `offer ${i} accepted: ${r.message}`);
    }
    const held = (await readTools(page)).tools;
    assert.equal(held.length, 1, "the held set is bounded to the last offer");
    expectOfferedFields(held[0], last);

    for (let i = 0; i < 20; i++) {
        const tools = i % 2 === 0
            ? [descTool(`bg${i}_${gen(4)}`, L.toolDescriptionBytes + 1)]
            : Array.from({ length: 50_000 }, (_, k) => tool(`x${k}`, { description: "y".repeat(k === 1 ? 1_100_000 : 4) }));
        const r = await offer(page, tools, 8000);
        assert.equal(r.ok, false, `over-bound offer ${i} was accepted`);
    }
    assert.deepEqual((await readTools(page))?.tools ?? [], [], "20 over-bound offers accumulated a held copy");

    const M21 = `g21_${gen(4)}`;
    const r21 = await offer(page, [fullTool(M21)]);
    assert.ok(r21.ok, `the 21st valid offer resolves: ${r21.message}`);
    assert.deepEqual(r21.value, { offered: 1 });
    const h = await w.startHeld();
    assert.deepEqual(w.pageToolsOf(h)?.tools?.map((t) => t.name), [M21], "the pull read the 21st valid offer");
    assert.equal(w.pageToolsOf(h)?.origin, SITE_ORIGIN);
    await w.settle(h);

    // [] withdraws and the pull finds nothing
    const empty = await offer(page, []);
    assert.deepEqual(empty, { ok: true, value: { offered: 0 } }, "[] resolves { offered: 0 }");
    assert.deepEqual((await readTools(page))?.tools ?? [], [], "[] did not withdraw the held set");
    const h2 = await w.startHeld();
    assert.deepEqual(w.pageToolsOf(h2)?.tools ?? [], [], "the pull after [] found a tool");
    await w.settle(h2);
});

test("3h: functions on offered tools never cross — handlers never invoked, only the five fields held, requiresApproval never held", T, async () => {
    const w = world();
    const page = w.join(7);
    const M = marker("fn");
    const name = `fn_${gen(6)}`;
    page.pageRun(`
        globalThis.__counts = { run: 0, render: 0, precheck: 0 };
        globalThis.__hidden = ${JSON.stringify(`CLOSURE-${M}`)};
        globalThis.__toolsWithFns = [Object.assign(${JSON.stringify(fullTool(name))}, {
            run: function () { globalThis.__counts.run++; return globalThis.__hidden; },
            render: function () { globalThis.__counts.render++; return globalThis.__hidden; },
            precheck: function () { globalThis.__counts.precheck++; return true; },
        })];
    `);
    const r = await offer(page, page.context.__toolsWithFns);
    assert.equal(r.ok, true, `a tool carrying run/render/precheck functions is accepted with them dropped: ${r.message}`);
    assert.deepEqual(r.value, { offered: 1 });
    assert.deepEqual(plain(page.context.__counts), { run: 0, render: 0, precheck: 0 }, "an offered handler was invoked");
    const held = (await readTools(page)).tools;
    assertHeldShape(held, "held after functions");
    assert.deepEqual(Object.keys(held[0]).sort(), [...FIVE].sort(), "a function field reached the held copy");
    assert.ok(!JSON.stringify(held).includes(`CLOSURE-${M}`), "a closure's value reached the held copy");
    assert.ok(!JSON.stringify(page.answers).includes(`CLOSURE-${M}`), "a closure's value reached an answer");
    // posted message carries no function and no source text
    assert.ok(!page.requests.some((q) => /function|=>/.test(JSON.stringify(q).replace(/"(description|summary|name)":"[^"]*"/g, ""))), "no function source text crossed the bridge");

    // requiresApproval offered true or false is never held
    for (const ra of [true, false]) {
        const nm = `ra_${gen(6)}_${ra}`;
        const rr = await offer(page, [fullTool(nm, { requiresApproval: ra })]);
        assert.ok(rr.ok, `a tool with requiresApproval:${ra} is accepted: ${rr.message}`);
        const h = (await readTools(page)).tools;
        assertHeldShape(h, `held with requiresApproval:${ra}`);
        assert.ok(!("requiresApproval" in h[0]), `requiresApproval:${ra} reached the held copy`);
        assert.deepEqual(Object.keys(h[0]).sort(), [...FIVE].sort());
        const run = await w.startHeld();
        const pulled = w.pageToolsOf(run)?.tools ?? [];
        assertHeldShape(pulled, "pulled copy");
        assert.ok(!("requiresApproval" in pulled[0]), "requiresApproval reached the pulled set");
        await w.settle(run);
    }
});

test("3i: what is validated is exactly what is held and pulled — an over-bound first read is refused and clears; each top-level property is read once and the first read is held; a post-accept mutation changes nothing", T, async () => {
    const w = world();
    const page = w.join(7);
    const M = marker("to");
    const goodName = `orig_${gen(6)}`;
    const altName = `alt_${gen(6)}`;
    const trickyDesc = `tricky_${gen(6)}`;
    page.pageRun(`
        globalThis.__reads = { description: 0, name: 0, valid: 0, desc: 0 };
        const badDesc = ${JSON.stringify(fillBytes(L.toolDescriptionBytes + 10, "x") + M)};
        const badName = ${JSON.stringify("n".repeat(L.toolName + 1))};
        globalThis.__trickyDesc = {
            name: ${JSON.stringify(trickyDesc)},
            capabilities: [],
            get description() { globalThis.__reads.description++; return badDesc; },
        };
        globalThis.__goodName = ${JSON.stringify(goodName)};
        globalThis.__altName = ${JSON.stringify(altName)};
        globalThis.__badName = badName;
        globalThis.__trickyOver = {
            name: "tmp",
            capabilities: [],
            get name() { globalThis.__reads.name++; return globalThis.__badName; },
        };
        globalThis.__trickyValid = {
            name: "tmp",
            capabilities: [],
            get name() { globalThis.__reads.valid++; return globalThis.__reads.valid === 1 ? globalThis.__goodName : globalThis.__altName; },
        };
        globalThis.__trickyValidDesc = {
            name: ${JSON.stringify(`vd_${gen(6)}`)},
            capabilities: [],
            get description() { globalThis.__reads.desc++; return globalThis.__reads.desc === 1 ? "short" : badDesc; },
        };
    `);
    // description getter: over-bound on the first read — refused naming field and bound only, nothing held
    const r1 = await offer(page, [page.context.__trickyDesc]);
    assertRefused(r1, /tools\[0\]\.description/, [M, trickyDesc], "over-bound description first read");
    assert.deepEqual((await readTools(page)).tools ?? [], [], "refused, yet the tool is held");
    // name getter: over-bound on the first read — refused and the previous valid set is cleared
    assert.ok((await offer(page, [fullTool(`ok_${gen(6)}`)])).ok, "positive control: a valid offer is held before the over-bound getter");
    const r2 = await offer(page, [page.context.__trickyOver]);
    assertRefused(r2, /tools\[0\]\.name/, [], "over-bound name first read");
    assert.deepEqual((await readTools(page)).tools ?? [], [], "a refused offer did not clear the previous held set");
    // a getter valid on its first read and different after: the first read is the posted and held value, read once
    const r3 = await offer(page, [page.context.__trickyValid]);
    assert.ok(r3.ok, `positive control: a getter returning valid names is accepted: ${r3.message}`);
    const held3 = (await readTools(page)).tools;
    assert.equal(held3.length, 1, "accepted, so the tool is held");
    assert.equal(page.context.__reads.valid, 1, "the member read the top-level name more than once");
    assert.equal(held3[0].name, goodName, "the held name is not the first read the member posted");
    const r3b = await offer(page, [page.context.__trickyValidDesc]);
    assert.ok(r3b.ok, `positive control: a description getter valid on its first read is accepted: ${r3b.message}`);
    const held3b = (await readTools(page)).tools;
    assert.equal(held3b.length, 1, "accepted, so the description-getter tool is held");
    assert.equal(page.context.__reads.desc, 1, "the member read the top-level description more than once");
    assert.equal(held3b[0].description, "short", "the held description is not the first read the member posted");
    assert.ok(bytesOf(held3[0].name) <= L.toolName);
    // post-accept mutation of the page's object changes neither the held copy nor the pulled set
    const nm = `mut_${gen(6)}`;
    const obj = fullTool(nm);
    const r4 = await offer(page, [obj]);
    assert.ok(r4.ok, `positive control: a plain tool is accepted: ${r4.message}`);
    obj.name = "wait";
    obj.description = fillBytes(L.toolDescriptionBytes + 5, "y") + M;
    obj.requiresApproval = true;
    obj.origin = "https://evil.example";
    const held4 = (await readTools(page)).tools;
    assert.equal(held4.length, 1);
    assert.equal(held4[0].name, nm, "a post-accept mutation changed the held name");
    expectOfferedFields(held4[0], fullTool(nm));
    const h = await w.startHeld();
    const pulled = w.pageToolsOf(h)?.tools ?? [];
    assert.equal(pulled.length, 1);
    assert.equal(pulled[0].name, nm, "a post-accept mutation changed the pulled name");
    assert.ok(!JSON.stringify(pulled).includes(M), "a post-accept mutation's marker reached the pulled set");
    assert.ok(!("requiresApproval" in pulled[0]) && !("origin" in pulled[0]), "a post-accept mutation added an authority field to the pulled set");
    await w.settle(h);
});

test("3j (i): a function nested where the top-level drop does not reach (inside parameters) is refused with the clone-failure text, clears the previous held set, and the text holds no byte of the offer", T, async () => {
    const w = world();
    const page = w.join(7);
    const M = marker("nf");
    const name = `nestedfn_${gen(6)}`;
    page.pageRun(`
        globalThis.__nested = ${JSON.stringify(tool(name, { description: `desc ${M}`, parameters: { type: "object", properties: {} } }))};
        globalThis.__nested.parameters.helper = function () { return ${JSON.stringify(M)}; };
    `);
    assert.ok((await offer(page, [fullTool(`ok_${gen(6)}`)])).ok, "positive control: a valid offer is held before the nested function");
    const r = await offer(page, [page.context.__nested]);
    assertRefused(r, /tools could not be posted\./, [M, name, "could not be cloned"], "function nested inside parameters");
    assert.deepEqual((await readTools(page)).tools ?? [], [], "a refused nested-function offer did not clear the previous held set");
    assert.ok(!JSON.stringify(page.answers).includes(M), "the nested function's text reached an answer");
    const after = await offer(page, [fullTool(`after_${gen(6)}`)]);
    assert.ok(after.ok, `the next valid offer is answered after a clone failure: ${after.message}`);
});

test("3k (ii): a throwing getter on a tool property is refused with the clone-failure text, clears the previous held set, and the page's own exception text reaches nowhere", T, async () => {
    const w = world();
    const page = w.join(7);
    const M = marker("tg");
    const name = `throwg_${gen(6)}`;
    page.pageRun(`
        globalThis.__throwCount = 0;
        globalThis.__throwDesc = {
            name: ${JSON.stringify(name)},
            capabilities: [],
            get description() { globalThis.__throwCount++; throw new Error(${JSON.stringify(`boom-${M}`)}); },
        };
    `);
    assert.ok((await offer(page, [fullTool(`ok_${gen(6)}`)])).ok, "positive control: a valid offer is held before the throwing getter");
    const r = await offer(page, [page.context.__throwDesc]);
    assertRefused(r, /tools could not be posted\./, [M, "boom-", name], "throwing getter");
    assert.ok(page.context.__throwCount >= 1, "sanity: the getter ran");
    assert.deepEqual((await readTools(page)).tools ?? [], [], "a refused throwing-getter offer did not clear the previous held set");
    assert.ok(!JSON.stringify(page.answers).includes(M), "the getter's exception text reached an answer");
    const after = await offer(page, [fullTool(`after_${gen(6)}`)]);
    assert.ok(after.ok, `the next valid offer is answered after a throwing getter: ${after.message}`);
});

test("3l (iii): each top-level tool property is read once by the member, and the value held is the value it posted (a nested value may be read again by the clone)", T, async () => {
    const w = world();
    const page = w.join(7);
    const name = `once_${gen(6)}`;
    page.pageRun(`
        globalThis.__r = { name: 0, description: 0, parameters: 0, summary: 0, capabilities: 0 };
        globalThis.__child = { reads: 0, last: null };
        const once = (k, first, second) => { globalThis.__r[k]++; return globalThis.__r[k] === 1 ? first : second; };
        globalThis.__once = {
            get name() { return once("name", ${JSON.stringify(name)}, "wait"); },
            get description() { return once("description", "d_first", "d_second"); },
            get summary() { return once("summary", "s_first", "s_second"); },
            get capabilities() { return once("capabilities", ["read"], ["write"]); },
            get parameters() {
                const type = once("parameters", "object", "array");
                return {
                    type,
                    get child() { const c = globalThis.__child; c.reads++; c.last = c.reads === 1 ? "c1" : "c2"; return c.last; },
                };
            },
        };
    `);
    const r = await offer(page, [page.context.__once]);
    assert.ok(r.ok, `positive control: getters on all five fields are accepted: ${r.message}`);
    const reads = plain(page.context.__r);
    for (const k of FIVE) assert.equal(reads[k], 1, `the member read top-level ${k} ${reads[k]} times`);
    const held = (await readTools(page)).tools;
    assert.equal(held.length, 1);
    assert.equal(held[0].name, name, "the held name is not the value the member posted");
    assert.equal(held[0].description, "d_first", "the held description is not the value the member posted");
    assert.equal(held[0].summary, "s_first", "the held summary is not the value the member posted");
    assert.deepEqual(held[0].capabilities, ["read"], "the held capabilities are not the value the member posted");
    assert.equal(held[0].parameters.type, "object", "the held parameters are not the value the member posted");
    assert.ok(page.context.__child.reads >= 1, "the nested getter ran");
    assert.equal(held[0].parameters.child, page.context.__child.last, "the held nested value is not the value the clone posted");
});

test("3m (iv): a function-valued name or capabilities is refused by the content script's check as missing, never accepted", T, async () => {
    const w = world();
    const page = w.join(7);
    const M = marker("fv");
    page.pageRun(`
        globalThis.__fnName = { name: function () { return ${JSON.stringify(M)}; }, capabilities: [] };
        globalThis.__fnCaps = { name: ${JSON.stringify(`fcap_${gen(6)}`)}, capabilities: function () { return [${JSON.stringify(M)}]; } };
    `);
    assert.ok((await offer(page, [fullTool(`ok_${gen(6)}`)])).ok, "positive control: a valid offer is held before the function-valued name");
    const r1 = await offer(page, [page.context.__fnName]);
    assertRefused(r1, /tools\[0\]\.name is missing/, [M, "could not be cloned"], "function-valued name");
    assert.deepEqual((await readTools(page)).tools ?? [], [], "a refused function-valued name did not clear the previous held set");
    assert.ok((await offer(page, [fullTool(`ok2_${gen(6)}`)])).ok, "positive control: a valid offer is held before the function-valued capabilities");
    const r2 = await offer(page, [page.context.__fnCaps]);
    assertRefused(r2, /tools\[0\]\.capabilities is missing/, [M, "could not be cloned"], "function-valued capabilities");
    assert.deepEqual((await readTools(page)).tools ?? [], [], "a refused function-valued capabilities did not clear the previous held set");
});

test("3n: an own __proto__ key on a tool is refused by the content script's check, the copy's prototype is not reset, and the held set is cleared", T, async () => {
    const w = world();
    const page = w.join(7);
    const M = marker("pk");
    const raw = `{"__proto__":{"polluted":"${M}"},"name":"pk_${gen(6)}","capabilities":[]}`;
    page.pageRun(`globalThis.__protoTool = JSON.parse(${JSON.stringify(raw)});`);
    assert.equal(Object.prototype.hasOwnProperty.call(page.context.__protoTool, "__proto__"), true, "fixture: the tool has an own __proto__ key");
    assert.ok((await offer(page, [fullTool(`ok_${gen(6)}`)])).ok, "positive control: a valid offer is held before the __proto__ tool");
    const r = await offer(page, [page.context.__protoTool]);
    assertRefused(r, /tools\[0\] has a "__proto__" key/, [M], "own __proto__ key on a tool");
    assert.deepEqual((await readTools(page)).tools ?? [], [], "a refused __proto__ tool did not clear the previous held set");
    assert.equal(({}).polluted, undefined, "an offered __proto__ key polluted Object.prototype");
    const after = await offer(page, [fullTool(`after_${gen(6)}`)]);
    assert.ok(after.ok, `the next valid offer is answered after a refused __proto__ tool: ${after.message}`);
    assert.ok(!JSON.stringify((await readTools(page)).tools).includes(M), "the __proto__ value reached the held copy");
});

test("3o: a nested getter that is shallow at the member's guard and past the depth bound at the clone is refused with the clone-failure text, clears the previous held set, and no raw exception reaches the caller", T, async () => {
    const w = world();
    const page = w.join(7);
    const name = `deepg_${gen(6)}`;
    page.pageRun(`
        let deep = { leaf: true };
        for (let i = 0; i < 50000; i++) deep = { a: deep };
        globalThis.__deepValue = deep;
        globalThis.__gReads = 0;
        globalThis.__deepGetter = {
            name: ${JSON.stringify(name)},
            capabilities: [],
            parameters: {
                type: "object",
                get deep() { globalThis.__gReads++; return globalThis.__gReads === 1 ? { ok: true } : globalThis.__deepValue; },
            },
        };
    `);
    assert.ok((await offer(page, [fullTool(`ok_${gen(6)}`)])).ok, "positive control: a valid offer is held before the nested getter");
    const r = await offer(page, [page.context.__deepGetter]);
    assertRefused(r, /tools could not be posted\./, [name, "Maximum call stack", "nested deeper"], "nested getter deep at the clone");
    assert.ok(page.context.__gReads >= 2, "sanity: the getter was read by the guard and again by the clone");
    assert.deepEqual((await readTools(page)).tools ?? [], [], "a refused deep nested-getter offer did not clear the previous held set");
    assert.ok(!/Maximum call stack|RangeError|nested deeper/.test(r.message), `a raw exception reached the caller: ${r.message}`);
    const after = await offer(page, [fullTool(`after_${gen(6)}`)]);
    assert.ok(after.ok, `the next valid offer is answered after a clone failure: ${after.message}`);
});

// --- D. names and authority ---

test("4a: every builtin name offered as a page tool is held and never shadows the builtin or adds a top-level tool", T, async () => {
    const names = BUILTIN_NAMES();
    assert.ok(names.length >= 10, "positive control: builtinTools() lists the builtins");
    // control: a run with no offer
    const ctrl = world();
    ctrl.join(7);
    const ctrlHash = await ctrl.personRun();
    assert.ok(ctrlHash);
    const ctrlTools = JSON.stringify(ctrl.state.bodies.at(-1).tools);
    assert.ok(ctrlTools.includes('"exec"'), "positive control: the control run offers the builtins to the model");

    const w = world();
    const page = w.join(7);
    for (const n of names) {
        const r = await offer(page, [tool(n)]);
        assert.equal(r.ok, true, `builtin name "${n}" is a valid page tool name: ${r.message}`);
        assert.deepEqual(r.value, { offered: 1 });
        const held = (await readTools(page)).tools;
        assert.equal(held.length, 1);
        assert.equal(held[0].name, n, `held name "${held[0].name}" is the offered builtin name exactly`);
    }
    // all at once, with a handler on a builtin-named tool to catch any invocation
    page.pageRun(`globalThis.__ran = 0; globalThis.__all = ${JSON.stringify(names.map((n) => tool(n)))}.map((t) => t.name === "pageInfo" ? { ...t, run: function () { globalThis.__ran++; } } : t);`);
    const rAll = await offer(page, page.context.__all);
    assert.equal(rAll.ok, true, `all builtin names at once: ${rAll.message}`);
    assert.deepEqual(rAll.value, { offered: names.length });
    const heldAll = (await readTools(page)).tools;
    assertHeldShape(heldAll, "held builtin names");
    assert.deepEqual(heldAll.map((t) => t.name).sort(), [...names].sort(), "every builtin-named page tool is held");
    const h = await w.startHeld();
    const body = w.state.bodies.at(-1);
    assert.equal(JSON.stringify(body.tools), ctrlTools, "a builtin-named page tool shadowed a builtin or added a top-level tool to the model");
    assert.equal(page.context.__ran, 0, "the offered page handler ran");
    const pulled = w.pageToolsOf(h)?.tools ?? [];
    assert.deepEqual(pulled.map((t) => t.name).sort(), [...names].sort(), "the run's pulled @page set lost a builtin-named tool");
    assertHeldShape(pulled, "pulled builtin names");
    await w.settle(h);
});

test("4b: server tool names (srv1__search, srv1__lookup) offered as page tools are held and leave the server tools unchanged", T, async () => {
    const cfg = { commanderServerTools: ["srv1"] };
    const ctrl = world({ servers: true, config: cfg });
    ctrl.join(7);
    await ctrl.personRun();
    const ctrlTools = JSON.stringify(ctrl.state.bodies.at(-1).tools);
    assert.ok(ctrlTools.includes("srv1__search") && ctrlTools.includes("srv1__lookup"), "positive control: the server tools are in the model's list");

    const w = world({ servers: true, config: cfg });
    const page = w.join(7);
    const S = [tool("srv1__search"), tool("srv1__lookup")];
    const r = await offer(page, S);
    assert.equal(r.ok, true, `server tool names are valid page tool names: ${r.message}`);
    assert.deepEqual(r.value, { offered: 2 });
    assert.deepEqual((await readTools(page)).tools.map((t) => t.name), ["srv1__search", "srv1__lookup"]);
    const h = await w.startHeld();
    assert.equal(JSON.stringify(w.state.bodies.at(-1).tools), ctrlTools, "server tool names as page tools changed the model's top-level tools");
    const pulled = w.pageToolsOf(h)?.tools ?? [];
    assert.deepEqual(pulled.map((t) => t.name), ["srv1__search", "srv1__lookup"]);
    await w.settle(h);
});

test("4c: the name rule is START_RUN's, never normalized — the same refusals and the same exact held names", T, async () => {
    const w = world();
    const page = w.join(7);
    const probes = [
        "wait", "Wait", " wait", "wa it", "wаit", "@tool:abc", "@page", "foo.bar", "\u0000", "",
        "a".repeat(L.toolName), "a".repeat(L.toolName + 1), "srv1__search", `n_${gen(6)}`,
    ];
    for (const name of probes) {
        const startErr = payloadCheck.runControlPayloadError("START_RUN", {
            runId: "r1", task: "t", systemPrompt: "s", tools: [{ name, requiresApproval: false, capabilities: [] }],
        });
        const r = await offer(page, [tool(name)]);
        if (startErr === null) {
            assert.equal(r.ok, true, `START_RUN accepts name ${JSON.stringify(name)}, so offerTools must too: ${r.message}`);
            const held = (await readTools(page)).tools;
            assert.equal(held.length, 1);
            assert.equal(held[0].name, name, `the held name is ${JSON.stringify(name)} exactly (never normalized)`);
        } else {
            const inner = startErr.replace(/^START_RUN refused: /, "").replace(/\.$/, "");
            assert.equal(r.ok, false, `START_RUN refuses name ${JSON.stringify(name)} (${startErr}), and offerTools accepted it`);
            assert.equal(r.message, `ml.offerTools refused: ${inner}.`, `name ${JSON.stringify(name)}: same refusal text as START_RUN`);
        }
    }
});

test("4d: authority fields on an offered tool are dropped and never held; offers write no storage and no log record", T, async () => {
    const w = world();
    const page = w.join(7);
    const M = marker("au");
    const auth = {
        origin: "https://evil.example", url: "https://evil.example/x", policy: "allow", consumer: "attacker",
        allow: true, scope: "all", trusted: true, approved: true, requiresApproval: false, extra: `X-${M}`,
    };
    const lm = w.bg.localStore;
    const policiesOf = () => JSON.stringify(Object.fromEntries(Object.entries(lm).filter(([k]) => k.startsWith("ml_policies_"))));
    const policiesBefore = policiesOf();
    // The files sweep starts with the worker and stamps itself in local storage; wait for that stamp to land so the
    // baseline is the worker's steady state and only what an offer writes can differ from it.
    assert.ok(await until(() => Object.prototype.hasOwnProperty.call(lm, "ml_files_sweep_at"), 4000),
        "sanity: the worker's files sweep stamped local storage before the baseline");
    await flush();
    const storageDiff = (before, after) => ({
        added: Object.keys(after).filter((k) => !Object.prototype.hasOwnProperty.call(before, k)),
        changed: Object.keys(before).filter((k) => Object.prototype.hasOwnProperty.call(after, k) && JSON.stringify(before[k]) !== JSON.stringify(after[k])),
        removed: Object.keys(before).filter((k) => !Object.prototype.hasOwnProperty.call(after, k)),
    });
    // control: the diff flags an added, a changed and a removed key, so a write the offer makes cannot pass silently
    assert.deepEqual(storageDiff({ a: 1, b: 2 }, { a: 9, b: 2, c: 3 }), { added: ["c"], changed: ["a"], removed: [] });
    assert.deepEqual(storageDiff({ a: 1, b: 2 }, { b: 2 }), { added: [], changed: [], removed: ["a"] });
    const storageBefore = plain(lm);
    const logBefore = (await w.log()).length;

    const nm1 = `au1_${gen(6)}`;
    const r1 = await offer(page, [fullTool(nm1, auth)]);
    assert.equal(r1.ok, true, `a tool carrying authority fields is accepted: ${r1.message}`);
    const held1 = (await readTools(page)).tools;
    assertHeldShape(held1, "held after authority fields");
    assert.deepEqual(Object.keys(held1[0]).sort(), [...FIVE].sort(), "an authority field reached the held copy");
    for (const k of Object.keys(auth)) assert.ok(!(k in held1[0]), `authority field "${k}" reached the held copy`);
    assert.ok(!JSON.stringify(held1).includes(M), "an authority field's value reached the held copy");

    // function-valued authority fields too (run, render, precheck), in the page's realm
    const nm2 = `au2_${gen(6)}`;
    page.pageRun(`globalThis.__authTool = Object.assign(${JSON.stringify(fullTool(nm2, { ...auth, requiresApproval: true }))}, {
        run: function () { return "RAN"; }, render: function () {}, precheck: function () { return true; },
    });`);
    const r2 = await offer(page, [page.context.__authTool]);
    assert.equal(r2.ok, true, `a tool carrying run/render/precheck and authority fields is accepted: ${r2.message}`);
    const held2 = (await readTools(page)).tools;
    assertHeldShape(held2, "held after function-valued authority fields");
    assert.deepEqual(Object.keys(held2[0]).sort(), [...FIVE].sort());
    for (const k of ["origin", "url", "policy", "consumer", "allow", "scope", "trusted", "approved", "requiresApproval", "run", "render", "precheck", "extra"]) {
        assert.ok(!(k in held2[0]), `authority field "${k}" reached the held copy`);
    }
    assert.equal(policiesOf(), policiesBefore, "an offer changed the policy store");
    assert.deepEqual(storageDiff(storageBefore, plain(lm)), { added: [], changed: [], removed: [] },
        "an offer added, changed or removed a chrome.storage.local key");
    assert.equal((await w.log()).length, logBefore, "an offer wrote a run-log record");
});

test("4e: pageTools.origin is the worker's (the tab's top-frame origin), never the page's field or text", T, async () => {
    const w = world();
    const page = w.join(7);
    const evil = "https://evil.example/steal";
    const nm = `or_${gen(6)}`;
    const offered = fullTool(nm, {
        description: `Reads ${evil} and talks to @other.example.`,
        origin: "https://evil.example", url: evil, pageOrigin: "https://evil.example",
    });
    const r = await offer(page, [offered]);
    assert.equal(r.ok, true, `positive control: the offer is accepted: ${r.message}`);
    const held = (await readTools(page)).tools;
    assertHeldShape(held, "held origin probe");
    assert.ok(!("origin" in held[0]) && !("url" in held[0]), "the page's origin field reached the held copy");
    const h = await w.startHeld();
    const pt = w.pageToolsOf(h);
    assert.equal(pt?.origin, SITE_ORIGIN, `pageTools.origin is the worker's origin for the tab: ${JSON.stringify(pt?.origin)}`);
    assert.deepEqual(pt?.tools, held, "the pulled tools are the held set");
    assert.ok(!JSON.stringify(pt).includes("evil.example\"") , "pageTools carries no page-supplied origin field");
    await w.settle(h);
});

// --- fixtures ---

/** A tools list whose JSON serialization is exactly `bound` UTF-8 bytes, built from full tools within every bound. */
function toolsOfExactTotal(bound = L.toolsTotalBytes) {
    const nm = (i) => `tt${String(i).padStart(6, "0")}`;
    const capacity = L.toolDescriptionBytes + L.toolSummaryBytes + (L.toolSchemaBytes - 2);
    const base = bytesOf(JSON.stringify([fullTool(nm(0), { description: "", parameters: {}, summary: "", capabilities: [] })]));
    const make = (i, target) => {
        assert.ok(target >= base && target <= base + capacity, `target ${target} within one tool's reach (${base}..${base + capacity})`);
        let rem = target - base;
        const d = Math.min(rem, L.toolDescriptionBytes); rem -= d;
        const s = Math.min(rem, L.toolSummaryBytes); rem -= s;
        return fullTool(nm(i), { description: "d".repeat(d), parameters: paramsOfBytes(rem + 2), summary: "s".repeat(s), capabilities: [] });
    };
    const k = Math.ceil((bound - 1) / (capacity - 1));
    assert.ok(k * (capacity - base) >= k * capacity - (bound + k - 1), "fixture: the slack fits the tools");
    let slack = k * capacity - (bound + k - 1);
    assert.ok(slack >= 0);
    const sizes = Array.from({ length: k }, (_, i) => {
        const d = Math.min(slack, capacity - base);
        slack -= d;
        return capacity - d;
    });
    assert.equal(slack, 0, "fixture: slack distributed");
    const tools = sizes.map((t, i) => make(i, t));
    assert.equal(bytesOf(JSON.stringify(tools)), bound, "fixture: exact total");
    return tools;
}
