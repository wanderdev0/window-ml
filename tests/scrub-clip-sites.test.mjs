// scrub-clip-sites.test.mjs — slice A2's worker clips, each given the scrub's cut (sw-scrub.ts `cutSnapshot`): a
// registered value the clip would split is cut off whole, so the scrub after the clip masks every character of it that
// is kept. One section per site; the cut rule itself is tests/scrub-clip.test.mjs's, the A1 sites
// tests/scrub-clip-worker.test.mjs's.
import { test } from "node:test";
import assert from "node:assert/strict";

const sync = { chatUrl: "http://host.example/api/chat/completions", apiKey: "sk-config-key-0123456789" };
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), ...sync }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { cutSnapshot, forPerson } = await import("../src/sw/sw-scrub.ts");
const { ExecTail } = await import("../src/sw/sw-exec-task.ts");
const { pyTailText } = await import("../src/sw/sw-python-task.ts");
const { peekDetail } = await import("../src/shell/sh-tail.ts");
const { checkSelection, setAnswerSelector, workerAnswerTool } = await import("../src/sw/worker-answer.ts");
const { envOf, currentEnv } = await import("../src/sw/sw-current-env.ts");
const { readPages } = await import("../src/tools/read-pages-tool.ts");
const { readState } = await import("../src/state-registry.ts");
const { plainPyOutcome } = await import("../src/sw/sw-python-late.ts");
const { OUTPUT_CAP } = await import("../src/contract/contract-pointers.ts");

/** The characters every value below is made of, and that no header, filler or marker holds: any of them in an output is a fragment. */
const ALPHABET = "§¶¤¦©®°±µ";
const leaks = (text) => [...text].some((c) => ALPHABET.includes(c));
/** A value with no line break, one with a newline inside it and one with a CRLF inside it. The registry admits all three
 *  (secret-registry.ts `entryRefusal` refuses no whole character). */
const VALUE = "§¶¤¦©®°±µ§¶¤¦©®°";
const VALUE_NL = "§¶¤¦©®\n°±µ§¶¤";
const VALUE_CRLF = "©®°±µ§\r\n¶¤¦©®°";
/** Values that END in a line separator: at the end of a ring, that separator is the one a tail drops. */
const VALUE_END_NL = "°±µ§¶¤¦©®\n";
const VALUE_END_CRLF = "µ§¶¤¦©®°\r\n";
/** Values that END in a character a trim drops and no line break completes: a space, a tab, a no-break space, a lone CR. */
const VALUE_END_WS = [["SEC_END_SP", "®°±µ§¶¤¦ "], ["SEC_END_TAB", "¶¤¦©®°±\t"], ["SEC_END_NBSP", "±µ§¶¤¦©\u00a0"], ["SEC_END_CR", "¤¦©®°±µ\r"]];
/** A value shorter than its marker and one longer: a cut that counts in scrubbed characters lands off the line start by
 *  the difference, so a row with either on a kept line checks the line start is moved only off a value straddling it. */
const VALUE_SHORT = "µ°µ°µ°µ°";
const VALUE_LONG = "°§".repeat(20);
_setRegistryForTest([{ name: "SEC_SHORT_ON_A_KEPT_LINE", value: VALUE_SHORT }, { name: "SEC_LONG", value: VALUE_LONG }, { name: "SEC", value: VALUE }, { name: "SEC_NL", value: VALUE_NL }, { name: "SEC_CRLF", value: VALUE_CRLF }, { name: "SEC_END_NL", value: VALUE_END_NL }, { name: "SEC_END_CRLF", value: VALUE_END_CRLF }, ...VALUE_END_WS.map(([name, value]) => ({ name, value }))]);

// --- site 6: a task's tail over a ring the worker holds (exec, python_exec, a shell call's peek) ---

const peekOf = (s) => ({ id: "c1", stdout: { size: Buffer.byteLength(s), truncated: false, data: { $bytes: Buffer.from(s, "utf8").toString("base64") } }, stderr: { size: 0, truncated: false, data: { $bytes: "" } } });
/** The three tails, one shape: the model's text and, where the tail has one, the whole kept for a pointer. */
const TAILS = [
    ["exec (sw-exec-task.ts ExecTail.lines)", (ring, n, cap, cut) => { const t = new ExecTail(1_000_000); t.push(ring); return { text: t.lines(n, cap, cut) }; }],
    ["python_exec (sw-python-task.ts pyTailText)", (ring, n, cap, cut) => pyTailText(ring, n, cap, cut)],
    ["a shell call's peek (sh-tail.ts peekDetail)", (ring, n, cap, cut) => peekDetail(peekOf(ring), n, cap, cut)],
];

for (const [name, tail] of TAILS) {
    test(`${name}: a registered value straddling the character cap's start leaves no fragment once forPerson masks the tail`, async () => {
        const cut = await cutSnapshot();
        assert.ok(cut, "the snapshot read the config and the registry");
        const cap = 200;
        for (let d = 1; d < VALUE.length; d++) {
            // The cap's window starts `d` characters into the value: body.length - cap = 300 + d.
            const ring = `${"a".repeat(300)}${VALUE}${"b".repeat(cap - VALUE.length + d)}`;
            const out = forPerson(tail(ring, 20, cap, cut).text);
            assert.ok(!leaks(out), `d=${d}: the tail carries no fragment: ${JSON.stringify(out.slice(0, 80))}`);
            assert.ok(leaks(forPerson(tail(ring, 20, cap).text)), `d=${d}: control: the plain tail splits the value`);
        }
    });

    test(`${name}: a registered value with a newline inside it, which the line count would split, leaves no fragment`, async () => {
        const cut = await cutSnapshot();
        // The last 3 lines start just after the value's own newline.
        const ring = `x\nx\na${VALUE_NL}\nlater one\nlater two\n`;
        const out = forPerson(tail(ring, 3, 5000, cut).text);
        assert.ok(!leaks(out), `the tail carries no fragment: ${JSON.stringify(out)}`);
        assert.ok(out.includes("later one\nlater two"), `the lines after the value are kept: ${JSON.stringify(out)}`);
        assert.ok(leaks(forPerson(tail(ring, 3, 5000).text)), "control: the plain line count splits the value");
    });

    test(`${name}: a registered value with a CRLF inside it is masked whole in the tail and in the whole it keeps`, async () => {
        const cut = await cutSnapshot();
        const ring = `first\r\nbefore ${VALUE_CRLF} after\r\nlast\r\n`;
        for (const c of [cut, undefined]) {
            const r = tail(ring, 20, 5000, c);
            assert.ok(!leaks(forPerson(r.text)), `${c ? "with" : "without"} the cut: the tail keeps the CRLF, so forPerson masks the value: ${JSON.stringify(r.text)}`);
            if (r.whole !== undefined) assert.ok(!leaks(forPerson(r.whole)), `${c ? "with" : "without"} the cut: so does the whole: ${JSON.stringify(r.whole)}`);
        }
    });

    test(`${name}: a value with a CRLF inside it, split by the line count, leaves no fragment`, async () => {
        const cut = await cutSnapshot();
        const ring = `x\r\nx\r\na${VALUE_CRLF}\r\nlater one\r\n`;
        const out = forPerson(tail(ring, 2, 5000, cut).text);
        assert.ok(!leaks(out), `the tail carries no fragment: ${JSON.stringify(out)}`);
        assert.ok(out.includes("later one"), `the line after the value is kept: ${JSON.stringify(out)}`);
    });

    test(`${name}: a value that ends in the ring's last line separator keeps it, so no fragment is left when the tail drops that separator`, async () => {
        const cut = await cutSnapshot();
        // The control holds for one value at least: a peek joins its streams with "\n", which re-forms VALUE_END_NL whole.
        let plainLeaks = false;
        for (const value of [VALUE_END_NL, VALUE_END_CRLF]) {
            const ring = `before\nlast ${value}`;
            const got = tail(ring, 20, 5000, cut);
            for (const [what, text] of Object.entries(got)) {
                if (typeof text !== "string") continue;
                assert.ok(!leaks(forPerson(text)), `${JSON.stringify(value)}: ${what} carries no fragment: ${JSON.stringify(forPerson(text))}`);
            }
            assert.ok(forPerson(got.text).includes("last "), `${JSON.stringify(value)}: the line around the value is kept`);
            plainLeaks ||= leaks(forPerson(tail(ring, 20, 5000).text));
        }
        assert.ok(plainLeaks, "control: the plain tail drops the separator and leaves the rest of a value");
    });

    test(`${name}: a value shorter or longer than its marker on a kept line moves no line start: the tail keeps every kept line whole`, async () => {
        const cut = await cutSnapshot();
        for (const value of [VALUE_SHORT, VALUE_LONG]) {
            for (const ring of [`line1\nuser=admin pass=${value} ok\nline3\n`, `line1\n${value} ok\nline3\n`, `line1\nkept\nline3 ${value}\n`]) {
                const got = forPerson(tail(ring, 2, 8192, cut).text);
                assert.equal(got, forPerson(tail(ring, 2, 8192).text), `${value.length} chars, ${JSON.stringify(ring)}: the same lines as the plain tail, which splits nothing here`);
                assert.ok(!leaks(got), `no fragment: ${JSON.stringify(got)}`);
            }
        }
        assert.ok(forPerson(tail(`line1\nuser=admin pass=${VALUE_SHORT} ok\nline3\n`, 2, 8192, cut).text).includes("user=admin pass=[REDACTED:SEC_SHORT_ON_A_KEPT_LINE] ok\nline3"), "the first kept line is whole");
    });

    test(`${name}: a value straddling the line start is dropped whole when a value longer than its marker sits on a later kept line`, async () => {
        const cut = await cutSnapshot();
        const ring = `x\nx\na${VALUE_NL}\nlater ${VALUE_LONG} one\nlater two\n`;
        const out = forPerson(tail(ring, 3, 5000, cut).text);
        assert.ok(!leaks(out), `the tail carries no fragment: ${JSON.stringify(out)}`);
        assert.ok(out.includes("later [REDACTED:SEC_LONG] one\nlater two"), `the lines after the value are kept: ${JSON.stringify(out)}`);
    });

    test(`${name}: control: with no registered value, a mid-line text tail keeps the same lines with or without the cut`, async () => {
        const cut = await cutSnapshot();
        const ring = "line1\nuser=admin pass=plaintext ok\nline3\n";
        assert.deepEqual(tail(ring, 2, 8192, cut), tail(ring, 2, 8192));
        assert.ok(tail(ring, 2, 8192, cut).text.includes("user=admin pass=plaintext ok\nline3"));
    });

    test(`${name}: with nothing registered in the ring, the cut changes nothing`, async () => {
        const cut = await cutSnapshot();
        for (const [ring, n, cap] of [["one\ntwo\nthree\n", 2, 5000], [`${"z".repeat(900)}\n`, 20, 200], ["a\r\nb\r\nc", 20, 5000]]) {
            assert.deepEqual(tail(ring, n, cap, cut), tail(ring, n, cap), `${JSON.stringify(ring.slice(0, 20))}: same with or without the cut`);
        }
    });
}

// --- site 7c: the preview a run's page answers for a selector (worker-answer.ts checkSelection), kept to 1,000 characters ---

test("7c: a registered value straddling a selection preview's 1,000-character cap leaves no fragment once forPerson masks the preview", async () => {
    const cut = await cutSnapshot();
    for (let d = 1; d < VALUE.length; d++) {
        const preview = `${"a".repeat(1000 - d)}${VALUE}${"b".repeat(40)}`;
        const got = checkSelection({ count: 1, preview }, { cut });
        assert.ok(got.preview.length <= 1000, `d=${d}: the preview stays within its cap`);
        assert.ok(!leaks(forPerson(got.preview)), `d=${d}: the kept preview carries no fragment: ${JSON.stringify(got.preview.slice(-30))}`);
        assert.ok(leaks(forPerson(checkSelection({ count: 1, preview }).preview)), `d=${d}: control: the plain cap splits the value`);
    }
});

// --- site 7d: a selector error the page answers, kept to 500 characters (worker-answer.ts workerAnswerTool) ---

const PAGE_ANSWER_TOOL = { name: "answer", description: "", parameters: { type: "object", properties: {} } };

test("7d: a registered value straddling a page's selector error at 500 characters leaves no fragment in the echo the model reads", async () => {
    for (let d = 1; d < VALUE.length; d++) {
        const runId = `run-7d-${d}`, error = `${"e".repeat(500 - d)}${VALUE}${"f".repeat(40)}`;
        setAnswerSelector(runId, async () => ({ count: 0, error }));
        const content = await workerAnswerTool(runId, PAGE_ANSWER_TOOL).run({ selector: "#x" });
        assert.match(content, /selector error: e/, `d=${d}: the error is echoed`);
        assert.ok(!leaks(forPerson(content)), `d=${d}: the echo carries no fragment: ${JSON.stringify(content.slice(0, 40))}`);
        assert.ok(leaks(forPerson(error.slice(0, 500))), `d=${d}: control: the plain cap splits the value`);
    }
});

// --- site 7h: the answer set's echo, each preview clamped to 80 characters (answer-set.ts clampPreview) ---

test("7h: a registered value straddling an answer item's 80-character preview leaves no fragment in the echo the model reads", async () => {
    for (let d = 1; d < VALUE.length; d++) {
        const runId = `run-7h-${d}`, text = `${"t".repeat(79 - d)}${VALUE}${"u".repeat(20)}`;
        const content = await workerAnswerTool(runId, PAGE_ANSWER_TOOL).run({ text });
        assert.match(content, /\[0\] text: t/, `d=${d}: the item is echoed`);
        assert.ok(!leaks(forPerson(content)), `d=${d}: the echo carries no fragment: ${JSON.stringify(content.slice(-40))}`);
        assert.ok(leaks(forPerson(text.slice(0, 79))), `d=${d}: control: the plain clamp splits the value`);
    }
});

test("7h: a selection's preview, kept whole by 7c, is clamped in the echo with no fragment", async () => {
    for (let d = 1; d < VALUE.length; d++) {
        const runId = `run-7h-sel-${d}`, preview = `${"p".repeat(79 - d)}${VALUE}${"q".repeat(20)}`;
        setAnswerSelector(runId, async () => ({ count: 1, preview }));
        const content = await workerAnswerTool(runId, PAGE_ANSWER_TOOL).run({ selector: "#x" });
        assert.match(content, /\[0\] element: p/, `d=${d}: the element is echoed`);
        assert.ok(!leaks(forPerson(content)), `d=${d}: the echo carries no fragment: ${JSON.stringify(content.slice(-40))}`);
    }
});

test("7h: the answer set the model reads through the state registry (run.answer) is clamped with no fragment", async () => {
    const runId = "run-7h-state", d = 5, text = `${"t".repeat(79 - d)}${VALUE}${"u".repeat(20)}`;
    await workerAnswerTool(runId, PAGE_ANSWER_TOOL).run({ text });
    const entry = (await readState({ runId }, "model")).find((e) => e.id === "run.answer");
    assert.ok(entry, "control: the set is read");
    assert.match(entry.value[0].preview, /^t+/, "control: the item's preview is read");
    assert.ok(!leaks(forPerson(JSON.stringify(entry.value))), `the read carries no fragment: ${JSON.stringify(entry.value)}`);
});

// --- site 7f: the page URL in ml.current.env, kept to 2,048 characters (sw-current-env.ts envOf) ---
// A real tab's URL is percent-encoded, so a value there is one made of URL-safe characters; the cut rule does not care
// which characters a value holds, so this file's alphabet stands for it.

const ISOLATION = { userScripts: false, cdp: false };

test("7f: a registered value straddling the env URL's 2,048-character cap leaves no fragment once forPerson masks it", async () => {
    const cut = await cutSnapshot();
    for (let d = 1; d < VALUE.length; d++) {
        const url = `https://site.example/?q=${"a".repeat(2048 - 24 - d)}${VALUE}${"b".repeat(40)}`;
        const got = envOf(url, true, ISOLATION, true, "page", cut).page.url;
        assert.ok(got.length <= 2049, `d=${d}: the URL stays within its cap and the ellipsis`);
        assert.ok(!leaks(forPerson(got)), `d=${d}: the kept URL carries no fragment: ${JSON.stringify(got.slice(-30))}`);
        assert.ok(leaks(forPerson(envOf(url, true, ISOLATION, true, "page").page.url)), `d=${d}: control: the plain cap splits the value`);
    }
});

test("7f: the env a run reads (currentEnv) cuts its tab's long URL with the scrub's cut", async () => {
    const d = 5, url = `https://site.example/?q=${"a".repeat(2048 - 24 - d)}${VALUE}${"b".repeat(40)}`;
    const before = globalThis.chrome.tabs;
    globalThis.chrome.tabs = { get: async (id) => ({ id, url }) };
    try {
        const env = await currentEnv(7, true, false, "run-7f");
        assert.ok(env.page && env.page.url.endsWith("…"), `the URL was cut: ${JSON.stringify(env.page?.url.slice(-20))}`);
        assert.ok(!leaks(forPerson(env.page.url)), `the URL carries no fragment: ${JSON.stringify(env.page.url.slice(-30))}`);
    } finally { globalThis.chrome.tabs = before; }
});

// --- site 9: a PDF page cut to what one read_pages call returns (read-pages-tool.ts readPages) ---

const pdfOf = (text) => [{ name: "a.pdf", pages: 1, sent: 0, held: true, doc: async () => ({ pages: [{ n: 1, text, kind: "text" }] }) }];

test("9: a registered value straddling read_pages' budget leaves no fragment, and the note counts what was returned", async () => {
    const cut = await cutSnapshot(), budget = 600;
    for (let d = 1; d < VALUE.length; d++) {
        const text = `${"r".repeat(budget - d)}${VALUE}${"s".repeat(40)}`;
        const out = await readPages(pdfOf(text), { file: "a.pdf", pages: "1" }, budget, cut);
        assert.ok(!leaks(forPerson(out)), `d=${d}: the page carries no fragment: ${JSON.stringify(out.slice(-120, -60))}`);
        const kept = /<page n="1">\n(r*)/.exec(out)[1].length;
        assert.match(out, new RegExp(`\\(page 1 is cut here: its text runs past what one call returns, ${kept} of ${text.length} characters\\)`), `d=${d}: the note counts the ${kept} characters returned`);
        assert.ok(leaks(forPerson(await readPages(pdfOf(text), { file: "a.pdf", pages: "1" }, budget))), `d=${d}: control: the plain cut splits the value`);
    }
});

// --- site 10: a detached cell's result formatted by a worker started since (sw-python-late.ts plainPyOutcome) ---

const PY_CAP = OUTPUT_CAP.python_exec.default;
/** What the model reads of a held result formatted plainly, once forPerson masks it; with `cut` absent, the plain clip. */
const plainOut = (r, cut) => forPerson(plainPyOutcome(r, cut).text);

test("10: a registered value across the edge of a left-out library frame leaves no fragment, at every offset", async () => {
    const cut = await cutSnapshot();
    const head = "Traceback (most recent call last):\n", lib = "l".repeat(PY_CAP), tail = "\nValueError: boom\n";
    for (let d = 1; d < VALUE.length; d++) {
        const error = head + lib + VALUE + tail;
        const errorPieces = [[head.length, 2], [lib.length + d, 0], [VALUE.length - d + tail.length, 2]];
        const out = plainOut({ ok: false, stdout: "", error, errorPieces }, cut);
        assert.ok(!leaks(out) && out.includes("library frames left out"), `d=${d}: ${JSON.stringify(out)}`);
        assert.ok(leaks(plainOut({ ok: false, stdout: "", error, errorPieces })), `d=${d}: control: the plain cut splits the value`);
    }
});

test("10: a registered value straddling the output cap in the stdout, the error or a string value leaves no fragment", async () => {
    const cut = await cutSnapshot();
    const shapes = [
        ["stdout", (s) => ({ ok: true, stdout: s, value: 1 })],
        ["the error", (s) => ({ ok: false, stdout: "", error: s })],
        ["a string value", (s) => ({ ok: true, stdout: "", value: s })],
    ];
    const length = PY_CAP + VALUE.length + 40;
    for (const [where, r] of shapes) {
        // Where the plain clip stops reading from the start: the cap, or for an error, which keeps its end too, what its note says.
        const at = where === "the error" ? Number(/\[first (\d+) of/.exec(plainOut(r("a".repeat(length))))[1]) : PY_CAP;
        for (let d = 1; d < VALUE.length; d++) {
            const s = `${"a".repeat(at - d)}${VALUE}`.padEnd(length, "b");
            assert.ok(!leaks(plainOut(r(s), cut)), `${where}, d=${d}: no fragment: ${JSON.stringify(plainOut(r(s), cut).slice(at - 40, at + 60))}`);
            assert.ok(leaks(plainOut(r(s))), `${where}, d=${d}: control: the plain clip splits the value`);
        }
    }
});

test("10: a value returned as an object, written as JSON, is cut off whole where its escaped form straddles the cap", async () => {
    const cut = await cutSnapshot();
    // `{"k":"` opens the JSON; VALUE_NL's newline is written `\n` in it, a form the scrub matches (valueForms).
    const escaped = JSON.stringify(VALUE_NL).slice(1, -1);
    for (let d = 1; d < escaped.length; d++) {
        const r = { ok: true, stdout: "", value: { k: `${"a".repeat(PY_CAP - 6 - d)}${VALUE_NL}${"b".repeat(40)}` } };
        assert.ok(!leaks(plainOut(r, cut)), `d=${d}: no fragment of the escaped form: ${JSON.stringify(plainOut(r, cut).slice(PY_CAP - 40, PY_CAP + 60))}`);
        assert.ok(leaks(plainOut(r)), `d=${d}: control: the plain clip splits the escaped form`);
    }
    // Whole, the escaped form is masked: the escaping does not hide it from the scrub.
    const whole = plainOut({ ok: true, stdout: "", value: { k: VALUE_NL } }, cut);
    assert.ok(!leaks(whole) && whole.includes("[REDACTED:SEC_NL]"), JSON.stringify(whole));
});

test("10: a registered value ending in a line break or other whitespace, at the end of the stdout, is kept whole and masked; nothing of the stdout is dropped", async () => {
    const cut = await cutSnapshot();
    const out = plainOut({ ok: true, stdout: `key ${VALUE_END_NL}`, value: 1 }, cut);
    assert.ok(!leaks(out), `the value is masked whole: ${JSON.stringify(out)}`);
    assert.ok(out.includes("[REDACTED:SEC_END_NL]"), JSON.stringify(out));
    // A value ending in a CRLF: the line break the formatter writes after the stdout does not complete it, so a trim
    // that cut its CRLF off would leave all of it but those two characters unmasked.
    const crlf = plainOut({ ok: true, stdout: `key ${VALUE_END_CRLF}`, value: 1 }, cut);
    assert.ok(!leaks(crlf) && crlf.includes("[REDACTED:SEC_END_CRLF]"), `the CRLF-ended value is masked whole: ${JSON.stringify(crlf)}`);
    // Ending in a space, a tab, a no-break space or a lone CR: nothing the formatter writes after the stdout completes
    // the value, so any trim of the stdout's end leaves the rest of it unmasked.
    for (const [name, value] of VALUE_END_WS) {
        const ws = plainOut({ ok: true, stdout: `key ${value}`, value: 1 }, cut);
        assert.ok(!leaks(ws) && ws.includes(`[REDACTED:${name}]`), `${name}: the value is masked whole: ${JSON.stringify(ws)}`);
    }
    assert.ok(plainOut({ ok: true, stdout: "hello\n", value: 1 }, cut).startsWith("stdout:\nhello\n\n1\n"), "a stdout ending in a line break is followed by one blank line, as before");
    assert.ok(plainOut({ ok: true, stdout: "hello", value: 1 }, cut).startsWith("stdout:\nhello\n\n1\n"), "one not ending in one gets the break");
});
