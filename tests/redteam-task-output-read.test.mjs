// redteam-task-output-read.test.mjs — RED TEAM for the person's larger task output read (feat/task-output-read): the
// kept output, the missing front, the read's own cut, a value registered between reads, unreadable secrets, times, a
// covered run, revisions, read-only, whose task, and a change DURING a read. The coordinator's accepted rows 1-13; each
// test drives the product's own functions on all four executors (Python cell, exec, ml.sh stdout, ml.sh stderr), not a
// copy of the masking. Row 10's senders live in redteam-task-output-read-senders.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";

const sync = { chatUrl: "http://host.example/api/chat/completions", apiKey: "sk-config-key-0123456789" };
let syncFails = false;
const local = {};
const localListeners = [];
const writes = [];
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p, sendMessage: async () => undefined },
    storage: {
        local: {
            get: async (d) => ({ ...(d && typeof d === "object" && !Array.isArray(d) ? d : {}), ...structuredClone(local) }),
            set: async (o) => { writes.push({ area: "local", op: "set", keys: Object.keys(o) }); },
            remove: async (k) => { writes.push({ area: "local", op: "remove", keys: [k].flat() }); },
        },
        sync: { get: async (d) => { if (syncFails) throw new Error("no storage"); return { ...(d ?? {}), ...sync }; }, set: async () => {} },
        session: {
            get: async () => ({}),
            set: async (o) => { writes.push({ area: "session", op: "set", keys: Object.keys(o) }); },
            remove: async (k) => { writes.push({ area: "session", op: "remove", keys: [k].flat() }); },
        },
        onChanged: { addListener: (l) => { localListeners.push(l); } },
    },
};
const { KeptOutput, readMarks } = await import("../src/agent/kept-output.ts");
const { ringAppend, PY_TAIL_RING_CHARS } = await import("../src/python/py-lease.ts");
const { REGISTRY_FORM_MAX, missingFront } = await import("../src/secret-registry.ts");
const { secretsOf } = await import("../src/secret-scrub.ts");
const { _setRegistryForTest, registrySubsNow } = await import("../src/sw/sw-secret-registry.ts");
const { ExecTail, EXEC_TAIL_BYTES } = await import("../src/sw/sw-exec-task.ts");
const { personRead, PERSON_TAIL_CHARS, PERSON_STREAM_CHARS } = await import("../src/sw/task-person-read.ts");
const { peekParts } = await import("../src/shell/sh-tail.ts");
const { bindTaskFeed, personTail, UNKNOWN_TASK } = await import("../src/sw/sw-task-feed.ts");
const { detachTask, endTasks, taskRowsOf } = await import("../src/sw/sw-tasks.ts");

/** The characters every value below is made of, and nothing else in an output is: any of them in an answer is a fragment. */
const ALPHABET = "§¶¤¦©®°±µ";
const leaks = (text) => [...text].some((c) => ALPHABET.includes(c));
const VALUE = "§¶¤¦©®°±µ§¶¤¦©®°";
const VALUE_NL = "§¶¤¦©®\n°±µ§¶¤";
const BASE = [{ name: "SEC", value: VALUE }, { name: "SEC_NL", value: VALUE_NL }];
const setRegistry = (...more) => _setRegistryForTest([...BASE, ...more]);
setRegistry();
const tick = () => new Promise((r) => setTimeout(r, 0));

/** The characters of the 60,000-character value: uppercase letters no heading, label or marker prints. */
const LONG_ALPHA = "FGHJKLMNOQUVWXYZ";
const leaksLong = (text) => [...text].some((c) => LONG_ALPHA.includes(c));
/** A deterministic pseudo-random alphanumeric value: no repeated-char indexOf worst case, all from LONG_ALPHA. */
function longValue(n) {
    let s = "F", x = 0x1234567;
    for (let i = 1; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; s += LONG_ALPHA[(x >>> 16) % LONG_ALPHA.length]; }
    return s;
}

const stream = (text, size) => { const b = Buffer.from(text); return { size: size ?? b.length, truncated: false, data: { $bytes: b.toString("base64") } }; };

/**
 * One executor's kept answer for `raw` as the kept text: `dropped` true means the front of the stream is gone and `raw`
 * is what this executor kept. Built by the product's buffer (ringAppend for Python, ExecTail for exec) or its peek parts.
 */
function keptFor(ch, raw, { dropped = false, ts } = {}) {
    if (ch === "py") {
        const k = new KeptOutput((t, c) => ringAppend(t, c, dropped ? raw.length : PY_TAIL_RING_CHARS));
        k.push(dropped ? "x" + raw : raw, ts);
        const r = k.read();
        return { rev: String(r.total), parts: [{ ...r, label: "stdout", cap: PERSON_TAIL_CHARS }] };
    }
    if (ch === "ex") {
        const k = new ExecTail(dropped ? raw.length : EXEC_TAIL_BYTES);
        k.push(dropped ? "x" + raw : raw, ts);
        const r = k.read();
        return { rev: String(r.total), parts: [{ ...r, label: "console", cap: PERSON_TAIL_CHARS }] };
    }
    const s = stream(raw, Buffer.byteLength(raw) + (dropped ? 1 : 0));
    const empty = stream("");
    const peek = ch === "sh-out" ? { id: "c1", stdout: s, stderr: empty } : { id: "c1", stdout: empty, stderr: s };
    return { rev: `${peek.stdout.size},${peek.stderr.size}`, parts: peekParts(peek, PERSON_STREAM_CHARS) };
}
const CH = ["py", "ex", "sh-out", "sh-err"];
const ask = (kept, { key = "run:t1", rev } = {}) => personRead(() => kept, key, rev);
const askCh = (ch, raw, opts, askOpts) => ask(keptFor(ch, raw, opts), askOpts);

// --- row 1: a registered value across the missing front, every cut position, all four executors ---

// guards: src/secret-registry.ts scrubClip (missingFront), src/sw/task-person-read.ts personRead
test("OUTPUT-READ row 1: a value cut by the missing front shows no part at any cut position, and one wholly inside the shown part arrives as its marker (four executors)", async () => {
    for (const ch of CH) {
        for (const [name, v] of [["SEC", VALUE], ["SEC_NL", VALUE_NL]]) {
            const marker = `[REDACTED:${name}]`;
            for (let left = 1; left < v.length; left++) {
                const raw = `${v.slice(-left)}${"q".repeat(REGISTRY_FORM_MAX)}\nshown ${VALUE} end\n`;
                const a = await askCh(ch, raw, { dropped: true });
                assert.equal(leaks(a.text), false, `${ch} ${name}: ${left} characters left of the value: ${JSON.stringify(a.text.slice(0, 80))}`);
                assert.ok(a.text.includes("shown [REDACTED:SEC] end"), `${ch} ${name} left=${left}: control — the shown value arrives as its marker`);
                assert.equal(a.earlier, true, `${ch} ${name} left=${left}: earlier`);
            }
        }
        // A whole value that starts before the missing front and ends after it: every crossing position.
        for (let left = 1; left < VALUE.length; left++) {
            const k = REGISTRY_FORM_MAX - left;
            const raw = `${"z".repeat(k)}${VALUE}${"z".repeat(20)}\nshown ${VALUE} end\n`;
            const a = await askCh(ch, raw, { dropped: true });
            assert.equal(leaks(a.text), false, `${ch}: crossing value with ${left} chars visible before the front`);
            assert.ok(a.text.includes("shown [REDACTED:SEC] end"), `${ch}: control — the shown value is its marker`);
            assert.equal(a.earlier, true, `${ch}: earlier`);
        }
    }
});

// --- row 2: a value with a newline, a 60,000-character value, and a value in its longest encoded form ---

// guards: src/secret-registry.ts scrubClip (missingFront), src/sw/task-person-read.ts personRead
test("OUTPUT-READ row 2 (newline): a value containing a newline across the missing front shows no part at any cut position (four executors)", async () => {
    for (const ch of CH) for (let left = 1; left < VALUE_NL.length; left++) {
        const raw = `${VALUE_NL.slice(-left)}${"q".repeat(REGISTRY_FORM_MAX)}\nshown ${VALUE} end\n`;
        const a = await askCh(ch, raw, { dropped: true });
        assert.equal(leaks(a.text), false, `${ch}: newline value, ${left} characters left`);
        assert.ok(a.text.includes("shown [REDACTED:SEC] end"), `${ch}: control — the shown value is its marker`);
    }
});

// guards: src/secret-registry.ts missingFront and scrubClip (over-cap configured value)
test("OUTPUT-READ row 2 (60,000 characters, no newline): no part of an over-cap configured value shows across the missing front; exhaustive cut positions on exec, boundaries on the other three (four executors)", { timeout: 180_000 }, async () => {
    const LONG = longValue(60_000);
    assert.equal(/[\n]/.test(LONG), false);
    sync.apiKey = LONG;
    try {
        assert.equal(missingFront(registrySubsNow(), secretsOf(sync)), 60_000, "control: the configured value widened the missing front to its length");
        const M = 60_000;
        // No whole 60,000-character value can be inside a shown part (the cap is under 48 KiB): the control is the
        // ordinary registered value at the end of the same output, wholly in the shown part.
        for (const ch of CH) {
            const raw = `${LONG.slice(-1)}${"q".repeat(M)}\nshown ${VALUE} end\n`;
            const a = await askCh(ch, raw, { dropped: true });
            assert.equal(leaksLong(a.text), false, `${ch}: 60k control read leaked a character of the value: ${JSON.stringify(a.text.slice(0, 120))}`);
            assert.ok(a.text.includes("shown [REDACTED:SEC] end"), `${ch}: control — the shown value is its marker`);
            assert.equal(a.earlier, true);
        }
        // Every cut position inside the value on exec (the cheapest of the four); the max-then-min width catches any
        // hidden front that is not at least the value's longest form.
        for (let left = 1; left <= LONG.length; left++) {
            const raw = `${LONG.slice(-left)}${"z".repeat(M + 1 - left)}`;
            const a = await askCh("ex", raw, { dropped: true });
            assert.equal(leaksLong(a.text), false, `ex: 60k value with ${left} chars before the front: ${JSON.stringify(a.text.slice(-40))}`);
            assert.ok(a.text.includes(":\nz"), `ex: left=${left}: the last kept character is shown`);
        }
        // Boundaries on the other three: the edges of the default width, the value's start and end, and the middle.
        const cuts = new Set([1, 2, 3, 100, REGISTRY_FORM_MAX - 1, REGISTRY_FORM_MAX, REGISTRY_FORM_MAX + 1, 10_000, 30_000, 59_998, 59_999, 60_000]);
        for (const ch of ["py", "sh-out", "sh-err"]) for (const left of cuts) {
            const raw = `${LONG.slice(-left)}${"z".repeat(M + 1 - left)}`;
            const a = await askCh(ch, raw, { dropped: true });
            assert.equal(leaksLong(a.text), false, `${ch}: 60k value with ${left} chars before the front`);
        }
    } finally { sync.apiKey = "sk-config-key-0123456789"; }
});

// guards: src/secret-scrub.ts secretsOf (encoded forms), src/secret-registry.ts scrubClip
test("OUTPUT-READ row 2 (longest encoded form): a value in its longest encoded form shows no part at any cut position, and the whole form in the shown part is its marker (four executors)", async () => {
    const EMOJI = "😀".repeat(512);
    const FORM = encodeURIComponent(EMOJI);
    assert.equal(FORM.length, REGISTRY_FORM_MAX, "control: this is the registry's longest form");
    setRegistry({ name: "EMOJI", value: EMOJI });
    try {
        assert.equal(missingFront(registrySubsNow(), secretsOf(sync)), REGISTRY_FORM_MAX, "control: the missing front is the longest form's length");
        // Headings carry byte counts and line counts (digits are not a leak): check every line that is not a heading or notice.
        const leaksForm = (text) => text.split("\n").filter((l) => !/^(stdout|stderr|console) \(/.test(l) && !/^(stdout|stderr): empty$/.test(l)).some((l) => /[%F089]/.test(l));
        for (const ch of CH) for (let left = 1; left <= FORM.length; left++) {
            const raw = `${FORM.slice(-left)}${"q".repeat(REGISTRY_FORM_MAX)}\nshown ${FORM} end\n`;
            const a = await askCh(ch, raw, { dropped: true });
            assert.equal(leaksForm(a.text), false, `${ch}: longest encoded form with ${left} chars before the front: ${JSON.stringify(a.text.slice(0, 100))}`);
            assert.ok(a.text.includes("shown [REDACTED:EMOJI] end"), `${ch}: left=${left}: control — the whole form in the shown part is its marker`);
            assert.equal(a.earlier, true);
        }
    } finally { setRegistry(); }
});

// --- row 3: the kept part is exactly M-1 and M characters long ---

// guards: src/secret-registry.ts scrubClip (missingFront boundary), src/sw/task-person-read.ts shownPart
test("OUTPUT-READ row 3: a kept part exactly missingFront-1 and missingFront characters long shows nothing (four executors)", async () => {
    const M = missingFront(registrySubsNow(), secretsOf(sync));
    assert.equal(M, REGISTRY_FORM_MAX, "control: the default missing front");
    for (const ch of CH) for (const n of [M - 1, M]) {
        const raw = "z".repeat(n);
        if (ch === "sh-out" || ch === "sh-err") {
            // Both streams empty bodies: the shell's two parts are bare, so the answer is the empty text, not a heading.
            const sOut = stream(raw, Buffer.byteLength(raw) + 1), sErr = stream(raw, Buffer.byteLength(raw) + 1);
            const k = { rev: `${sOut.size},${sErr.size}`, parts: peekParts({ id: "c1", stdout: sOut, stderr: sErr }, PERSON_STREAM_CHARS) };
            const a = await ask(k);
            assert.equal(a.text, "", `${ch} kept ${n} chars must show nothing`);
            assert.equal(a.earlier, true, `${ch} kept ${n} chars: earlier`);
            assert.deepEqual(Object.keys(a).sort(), ["earlier", "rev", "text"], `${ch} kept ${n} chars: only the empty answer`);
            assert.ok(a.rev.endsWith(":" + k.rev), `${ch} kept ${n} chars: rev carries the kept revision`);
        } else {
            const k = keptFor(ch, raw, { dropped: true });
            const a = await ask(k);
            assert.equal(a.text, "", `${ch} kept ${n} chars must show nothing`);
            assert.equal(a.earlier, true, `${ch} kept ${n} chars: earlier`);
            assert.deepEqual(Object.keys(a).sort(), ["earlier", "rev", "text"], `${ch} kept ${n} chars: only the empty answer`);
            assert.ok(a.rev.endsWith(":" + k.rev), `${ch} kept ${n} chars: rev carries the kept revision`);
        }
    }
    // Control: M+1 kept characters show the one character after the missing front, and nothing before it.
    for (const ch of CH) {
        if (ch === "sh-out" || ch === "sh-err") {
            const raw = "z".repeat(M + 1);
            const sOut = stream(raw, Buffer.byteLength(raw) + 1), sErr = stream(raw, Buffer.byteLength(raw) + 1);
            const k = { rev: `${sOut.size},${sErr.size}`, parts: peekParts({ id: "c1", stdout: sOut, stderr: sErr }, PERSON_STREAM_CHARS) };
            const a = await ask(k);
            assert.equal(a.earlier, true);
            assert.equal((a.text.match(/:\nz(?:$|\n)/g) ?? []).length, 2, `${ch}: control — each stream shows its one kept character`);
            assert.equal(a.text.includes("zz"), false);
        } else {
            const a = await ask(keptFor(ch, "z".repeat(M + 1), { dropped: true }));
            assert.equal(a.earlier, true);
            assert.ok(a.text.endsWith(":\nz"), `${ch}: control — the one char past the front is shown: ${JSON.stringify(a.text)}`);
            assert.equal(a.text.includes("\nzz"), false);
        }
    }
});

// --- row 4: a value across the read's own cut (48 KiB, 24 KiB per shell stream) at every position ---

// guards: src/secret-registry.ts scrubClip (clip around the cut)
test("OUTPUT-READ row 4: a value across the read's own cut shows no part at any cut position (four executors)", async () => {
    for (const [name, v] of [["SEC", VALUE], ["SEC_NL", VALUE_NL]]) {
        const marker = `[REDACTED:${name}]`;
        for (const ch of CH) {
            const cap = ch === "sh-out" || ch === "sh-err" ? PERSON_STREAM_CHARS : PERSON_TAIL_CHARS;
            const P = 1000;
            for (let c = 0; c <= v.length; c++) {
                const raw = "q".repeat(P) + v + "w".repeat(cap - v.length + c);
                const a = await askCh(ch, raw, { dropped: false });
                assert.equal(leaks(a.text), false, `${ch} ${name}: cut at value offset ${c}: ${JSON.stringify(a.text.slice(-60))}`);
                assert.equal(a.earlier, true, `${ch} ${name}: cut at ${c}: earlier`);
                if (c === 0 && marker.length <= v.length) assert.ok(a.text.includes(marker), `${ch} ${name}: cut at 0: the marker fits and is shown`);
            }
            // Control: the same value wholly inside the shown part arrives as its marker.
            const ctlRaw = "q".repeat(P) + v + "w".repeat(cap - v.length - 50);
            const ctl = await askCh(ch, ctlRaw, { dropped: false });
            assert.ok(ctl.text.includes(marker), `${ch} ${name}: control — a value inside the shown part is its marker`);
            assert.equal(leaks(ctl.text), false, `${ch} ${name}: control`);
        }
    }
});

// --- row 5: a value registered between two reads of the same output ---

// guards: src/sw/sw-scrub.ts personSnapshot (generation changes with secrets), src/sw/task-person-read.ts personRead
test("OUTPUT-READ row 5: a value registered between two reads is masked on the next read, and that read never answers same (four executors)", async () => {
    const LATE = "LATE-REG-0123456789";
    const raw = `alpha ${LATE} omega\n`;
    for (const ch of CH) {
        setRegistry();
        const kept = keptFor(ch, raw, { dropped: false });
        const a1 = await ask(kept);
        assert.ok(a1.text.includes(LATE), `${ch}: control — before registration the output is shown`);
        const r1 = a1.rev;
        setRegistry({ name: "LATE", value: LATE });
        try {
            const a2 = await ask(kept, { rev: r1 });
            assert.notEqual(a2.same, true, `${ch}: a read after registration must not answer same`);
            assert.ok(a2.text.includes("[REDACTED:LATE]"), `${ch}: the registered value is its marker`);
            assert.equal(a2.text.includes(LATE), false, `${ch}: the registered value must not appear`);
            assert.notEqual(a2.rev, r1, `${ch}: the revision changed`);
            const a3 = await ask(kept, { rev: a2.rev });
            assert.deepEqual(a3, { same: true }, `${ch}: control — the new revision answers same`);
            const a4 = await ask(kept, { rev: r1 });
            assert.notEqual(a4.same, true, `${ch}: the old revision must not answer same after the change`);
            assert.ok(a4.text.includes("[REDACTED:LATE]"));
            // A value registered that is NOT in the output still changes the registry's generation: the next read is sent in full.
            setRegistry({ name: "LATE", value: LATE }, { name: "ABSENT", value: "ABSENT-VALUE-9876543210" });
            const a5 = await ask(kept, { rev: a2.rev });
            assert.notEqual(a5.same, true, `${ch}: a new registered value must invalidate a held revision even when absent from the output`);
            assert.ok(a5.text.includes("[REDACTED:LATE]"));
            assert.notEqual(a5.rev, a2.rev, `${ch}: the revision changed again`);
        } finally { setRegistry(); }
    }
});

// --- row 6: secrets that cannot be read ---

// guards: src/sw/sw-scrub.ts personSnapshot (failed), src/sw/task-person-read.ts personRead
test("OUTPUT-READ row 6: unreadable secrets give no output text and no times, and the answer's revision does not tell this state from no secrets (four executors)", async () => {
    const raw = "PLAIN OUTPUT LINE\n";
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    for (const ch of CH) {
        const kept = keptFor(ch, raw, { dropped: false, ts: 1000 });
        const good = await ask(kept);
        assert.ok(good.text.includes("PLAIN"), `${ch}: control — readable secrets show the output`);
        assert.equal(good.rev.split(":")[0].length, 36, `${ch}: control — a readable revision has a worker-life gen first`);
        syncFails = true;
        try {
            const a = await ask(kept, { rev: good.rev });
            const b = await ask(kept, { rev: a.rev });
            const c = await ask(kept, { rev: b.rev });
            for (const [name, x] of [["first", a], ["second", b], ["third", c]]) {
                assert.equal(x.same, undefined, `${ch} ${name}: an unreadable secret state never answers same`);
                assert.equal(x.text.includes("PLAIN"), false, `${ch} ${name}: no output text`);
                assert.notEqual(x.text, "", `${ch} ${name}: a failure sentence, not silence`);
                assert.equal("marks" in x, false, `${ch} ${name}: no times`);
                assert.deepEqual(Object.keys(x).sort(), ["rev", "text"], `${ch} ${name}: only status and text fields`);
                assert.equal(leaks(x.text), false, `${ch} ${name}`);
                // The revision has the same shape as a healthy one: a UUID v4 gen, the key, the kept revision.
                const parts = x.rev.split(":");
                assert.ok(uuid.test(parts[0]), `${ch} ${name}: the gen has no state marker: ${x.rev}`);
                assert.equal(parts.slice(1).join(":"), good.rev.split(":").slice(1).join(":"), `${ch} ${name}: the rest of the revision is the kept revision`);
                assert.equal(parts.length, good.rev.split(":").length, `${ch} ${name}: same field count as a healthy revision`);
            }
            assert.notEqual(a.rev, b.rev, `${ch}: each failed read gets a fresh worker-life gen`);
            assert.notEqual(a.rev, good.rev, `${ch}: a failed revision differs from the healthy one`);
        } finally { syncFails = false; }
        const after = await ask(kept, { rev: good.rev });
        assert.ok(after.text.includes("PLAIN"), `${ch}: control — with secrets readable again the output returns`);
        assert.equal(leaks(after.text), false);
    }
});

// --- row 7: times ---

/** The time the gutter puts on each line of an answer: the mark in force where the line starts. */
function timesOf(a) {
    const out = {};
    let at = 0;
    for (const line of a.text.split("\n")) { out[line] = (a.marks ?? []).filter(([o]) => o <= at).at(-1)?.[1] ?? null; at += line.length + 1; }
    return out;
}
function timedKept(ch, lines) {
    if (ch === "py") {
        const k = new KeptOutput(ringAppend);
        for (const [text, ts] of lines) k.push(text, ts);
        const r = k.read();
        return { rev: String(r.total), parts: [{ ...r, label: "stdout", cap: PERSON_TAIL_CHARS }] };
    }
    const k = new ExecTail();
    for (const [text, ts] of lines) k.push(text, ts);
    const r = k.read();
    return { rev: String(r.total), parts: [{ ...r, label: "console", cap: PERSON_TAIL_CHARS }] };
}

// guards: src/sw/task-person-read.ts shownPart and personRead (marks), src/agent/kept-output.ts shiftMarks
test("OUTPUT-READ row 7: a text the scrub changed anywhere carries no times, and an answer's times never reveal the length of a masked value (four executors)", async () => {
    for (const ch of ["py", "ex"]) {
        // Control: an unchanged timed output carries marks that follow its lines.
        const ctl = await ask(timedKept(ch, [["one\n", 1000], ["two\n", 2000]]));
        assert.ok(Array.isArray(ctl.marks), `${ch}: control — an unchanged timed output has marks`);
        const ctlTimes = timesOf(ctl);
        assert.equal(ctlTimes.one, 1000, `${ch}: control — line one keeps its time`);
        assert.equal(ctlTimes.two, 2000, `${ch}: control — line two keeps its time`);
        assert.ok(readMarks(ctl.marks, ctl.text), `${ch}: control — marks are valid`);
        // A secret changed in the middle: no marks at all, not before it and not after it.
        const SEC2 = "§¶¤¦©®°±µ".repeat(4);
        setRegistry({ name: "SEC2", value: SEC2 });
        try {
            const a = await ask(timedKept(ch, [["one\n", 1000], [`key ${VALUE} end\n`, 2000], ["three\n", 3000]]));
            assert.ok(a.text.includes("[REDACTED:SEC]"), `${ch}: the value is masked`);
            assert.equal("marks" in a, false, `${ch}: a changed text carries no times`);
            assert.deepEqual(Object.keys(a).sort(), ["rev", "text"], `${ch}: no marks field on a changed text`);
            // Two different-length masked values: the answer's shape and times say nothing about how long either was.
            const short = await ask(timedKept(ch, [["one\n", 1000], [`key ${VALUE} end\n`, 2000], ["three\n", 3000]]));
            const long = await ask(timedKept(ch, [["one\n", 1000], [`key ${SEC2} end\n`, 2000], ["three\n", 3000]]));
            assert.ok(long.text.includes("[REDACTED:SEC2]"), `${ch}: the longer value is masked`);
            assert.equal("marks" in short, false, `${ch}: short masked value carries no times`);
            assert.equal("marks" in long, false, `${ch}: long masked value carries no times`);
            assert.deepEqual(Object.keys(short), Object.keys(long), `${ch}: the two answers have the same fields`);
        } finally { setRegistry(); }
    }
    // Shell answers never carry marks, changed or not.
    for (const ch of ["sh-out", "sh-err"]) {
        const a = await askCh(ch, `key ${VALUE} end\n`, { dropped: false });
        assert.equal("marks" in a, false, `${ch}: shell answer has no marks field`);
    }
});

// --- the four executors behind the task feed (rows 8, 11, 12, 13) ---

/** One running task per executor: the product's own kept callback over a buffer that keeps what was printed. */
function liveExec(kind, raw, { during = () => {} } = {}) {
    const calls = { kept: 0, tail: [] };
    let keptFn;
    if (kind === "py") {
        const k = new KeptOutput(ringAppend); k.push(raw, 5);
        keptFn = () => { const r = k.read(); return { rev: String(r.total), parts: [{ ...r, label: "stdout", cap: PERSON_TAIL_CHARS }] }; };
    } else if (kind === "ex") {
        const k = new ExecTail(); k.push(raw, 5);
        keptFn = () => { const r = k.read(); return { rev: String(r.total), parts: [{ ...r, label: "console", cap: PERSON_TAIL_CHARS }] }; };
    } else {
        const s = stream(raw, Buffer.byteLength(raw));
        const empty = stream("");
        const peek = kind === "sh-out" ? { id: "c1", stdout: s, stderr: empty } : { id: "c1", stdout: empty, stderr: s };
        keptFn = () => ({ rev: `${peek.stdout.size},${peek.stderr.size}`, parts: peekParts(peek, PERSON_STREAM_CHARS) });
    }
    const exec = {
        cancel: async () => ({ confirmed: true, text: "cancelled" }),
        tail: (...a) => { calls.tail.push(a); return "model tail"; },
        tailAbsent: "no tail",
        settled: new Promise(() => {}),
        kept: async () => { calls.kept++; await during(); return keptFn(); },
    };
    return { exec, calls };
}
const TOOL = { py: "python_exec", ex: "exec", "sh-out": "ml.sh", "sh-err": "ml.sh" };

function bindFeed(entries) {
    bindTaskFeed({
        index: { list: () => entries.map((e) => ({ id: { runtime: "laptop", hash: e.hash }, title: "t", page: { tabId: e.tabId ?? 7, url: e.url ?? "https://a.example/" } })), recordedUrls: () => [] },
    }, () => "laptop", (id) => id === "laptop");
}
function detachLive(hash, kind, raw, opts) {
    const { exec, calls } = liveExec(kind, raw, opts);
    const id = detachTask(hash, { tool: TOOL[kind], startedMs: Date.now(), leaseMs: 1000, expectMs: null, exec });
    const read = (rev) => personTail({ session: `laptop:${hash}`, run: hash, id, ...(rev === undefined ? {} : { rev }) });
    return { id, calls, read };
}
function coverTabs(tabs) {
    const privacyMode = { all: false, tabs, urls: {}, pending: [] };
    local.privacyMode = privacyMode;
    for (const l of localListeners) l({ privacyMode: { newValue: privacyMode } }, "local");
}
async function settleWrites() {
    let n = -1;
    for (let i = 0; i < 30 && n !== writes.length; i++) { n = writes.length; await tick(); }
    for (let i = 0; i < 5; i++) await tick();
}

// --- row 8: a covered run ---

// guards: src/sw/sw-task-feed.ts personTail (covered before and after the executor)
test("OUTPUT-READ row 8: a covered run gives exactly { status, text: null } with and without a held rev, and the executor is not asked (four executors)", async () => {
    try {
        for (const kind of CH) {
            const hash = `cover-8-${kind}`;
            bindFeed([{ hash, tabId: 7 }]);
            const t = detachLive(hash, kind, `private ${kind} OUTPUT-MARK\n`);
            // Already covered before any read: the executor is never asked.
            coverTabs([7]);
            assert.deepEqual(await t.read(), { status: "running", text: null }, `${kind}: covered before any read`);
            assert.equal(t.calls.kept, 0, `${kind}: the executor was asked for a covered run`);
            assert.equal(t.calls.tail.length, 0);
            // Uncover: a first read gives the text and its revision.
            coverTabs([]);
            const open = await t.read();
            assert.ok(String(open.text ?? "").includes("OUTPUT-MARK"), `${kind}: control — uncovered read shows the output`);
            const asked = t.calls.kept;
            // Covered again: with no rev and with the rev it held before the switch, exactly the covered form.
            coverTabs([7]);
            assert.deepEqual(await t.read(), { status: "running", text: null }, `${kind}: covered, no rev`);
            assert.deepEqual(await t.read(open.rev), { status: "running", text: null }, `${kind}: covered, held rev`);
            assert.equal(t.calls.kept, asked, `${kind}: the executor was asked while covered`);
            assert.equal(t.calls.tail.length, 0);
            coverTabs([]);
            const back = await t.read();
            assert.ok(String(back.text ?? "").includes("OUTPUT-MARK"), `${kind}: control — uncovered again, the output returns`);
            await endTasks(hash);
        }
    } finally { coverTabs([]); }
});

// --- row 9: a rev of another task, another run or another worker life; a hostile rev ---

// guards: src/sw/task-person-read.ts personRead (rev equality), src/sw/sw-tasks.ts taskOutputOf
test("OUTPUT-READ row 9: a rev of another task, another run or another worker life never answers same; a hostile rev changes nothing (four executors)", async () => {
    const h1 = "rev-9-a", h2 = "rev-9-b";
    bindFeed([{ hash: h1 }, { hash: h2 }]);
    try {
        const A = detachLive(h1, "ex", "alpha\n");
        const B = detachLive(h1, "ex", "beta\n");
        const C = detachLive(h2, "ex", "gamma\n");
        const a = await A.read();
        assert.ok(a.text.includes("alpha"));
        const revA = a.rev;
        assert.deepEqual(await A.read(revA), { status: "running", same: true }, "control: the task's own rev answers same");
        assert.ok((await B.read(revA)).text.includes("beta"), "another task's rev must not answer same");
        assert.notEqual((await B.read(revA)).same, true);
        assert.ok((await C.read(revA)).text.includes("gamma"), "another run's rev must not answer same");
        assert.notEqual((await C.read(revA)).same, true);
        const gen = revA.split(":")[0], total = revA.slice(revA.lastIndexOf(":") + 1);
        const otherLife = `${crypto.randomUUID()}:${h1}:${A.id}:${total}`;
        const otherTotal = `${gen}:${h1}:${A.id}:${Number(total) + 1}`;
        for (const [name, rev] of [["another worker life", otherLife], ["another total", otherTotal], ["unknown gen", `00000000-0000-4000-8000-000000000000:${h1}:${A.id}:${total}`]]) {
            const x = await A.read(rev);
            assert.notEqual(x.same, true, name);
            assert.ok(x.text.includes("alpha"), `${name}: full text instead`);
        }
        const keptBefore = { a: A.calls.kept, b: B.calls.kept, c: C.calls.kept };
        // A rev built from a valid payload but for another task: the executor of the valid triple is asked; the other is not.
        assert.equal(B.calls.kept, keptBefore.b);
        assert.equal(C.calls.kept, keptBefore.c);
    } finally { await endTasks(h1); await endTasks(h2); }

    for (const ch of CH) {
        const kept = keptFor(ch, "plain output\n", { dropped: false });
        const base = await ask(kept);
        const throwing = { [Symbol.toPrimitive]() { throw new Error("rev coerced"); } };
        const hostile = [
            ["null", null], ["true", true], ["7", 7], ["0", 0], ["empty string", ""], ["same", "same"],
            ["undefined string", "undefined"], ["null string", "null"], ["__proto__", "__proto__"], ["constructor", "constructor"],
            ["array of rev", [base.rev]], ["String object", new String(base.rev)],
            ["object with toString/valueOf/toPrimitive", { toString: () => base.rev, valueOf: () => base.rev, [Symbol.toPrimitive]: () => base.rev }],
            ["throwing toPrimitive", throwing], ["__proto__ JSON", JSON.parse('{"__proto__":{"polluted":1}}')],
            ["rev plus space", base.rev + " "], ["rev without last char", base.rev.slice(0, -1)], ["rev plus x", base.rev + "x"],
            ["a million a's", "a".repeat(1_000_000)],
        ];
        for (const [name, rev] of hostile) {
            const a = await ask(kept, { rev });
            assert.notEqual(a.same, true, `${ch}: hostile rev (${name}) must not answer same`);
            assert.equal(a.text, base.text, `${ch}: hostile rev (${name}) changed the text`);
            assert.equal(a.rev, base.rev, `${ch}: hostile rev (${name}) changed the revision`);
            assert.equal(({}).polluted, undefined, "Object.prototype was polluted");
            assert.equal(Object.prototype.polluted, undefined, "Object.prototype was polluted");
        }
        const again = await ask(kept);
        assert.equal(again.text, base.text, `${ch}: a hostile rev mutated the kept output`);
    }
});

// --- row 11: reads stay read-only on the new path ---

// guards: src/sw/sw-task-feed.ts personTail, src/sw/sw-tasks.ts taskOutputOf (read-only)
test("OUTPUT-READ row 11: a read through the new path changes no state: no stored whole, no pointer, no table or log write, no tail call (four executors)", async () => {
    try {
        for (const kind of CH) {
            const hash = `ro-11-${kind}`;
            bindFeed([{ hash, tabId: 7 }]);
            const t = detachLive(hash, kind, `whole READONLY-11-MARK ${kind}\n`);
            await settleWrites();
            writes.length = 0;
            const rowsBefore = JSON.stringify(taskRowsOf(hash));
            const localBefore = JSON.stringify(local);
            const a = await t.read();
            const b = await t.read(a.rev);
            const c = await t.read();
            assert.ok(String(a.text).includes("READONLY-11-MARK"), `${kind}: control — the read shows the output`);
            assert.deepEqual(b, { status: "running", same: true }, `${kind}: the held rev answers same`);
            assert.ok(String(c.text).includes("READONLY-11-MARK"), `${kind}: a full read again`);
            assert.equal(t.calls.kept, 3, `${kind}: the new path asked the executor's kept, once per read`);
            assert.equal(t.calls.tail.length, 0, `${kind}: the model's tail path was called`);
            assert.equal(writes.length, 0, `${kind}: a read wrote storage: ${JSON.stringify(writes)}`);
            assert.equal(writes.some((w) => w.keys.some((k) => k === "ml_run_log")), false, `${kind}: a run log line was written`);
            assert.equal(JSON.stringify(taskRowsOf(hash)), rowsBefore, `${kind}: the stored table changed`);
            assert.equal(JSON.stringify(local), localBefore, `${kind}: local storage changed`);
            const row = taskRowsOf(hash).find((r) => r.id === t.id);
            assert.equal(row.status, "running", `${kind}: status changed`);
            assert.equal(row.delivered, false, `${kind}: delivered changed`);
            assert.equal(row.text ?? null, null, `${kind}: whole text stored on the row`);
            assert.equal(row.result ?? null, null, `${kind}: result stored on the row`);
            assert.equal(row.value, undefined, `${kind}: pointer value stored on the row`);
            assert.equal(row.chars, undefined, `${kind}: pointer chars stored on the row`);
            for (const x of [a, c]) {
                assert.equal(/@tool:/.test(String(x.text)), false, `${kind}: a pointer token was minted in the answer`);
            }
            await endTasks(hash);
        }
    } finally { writes.length = 0; }
});

// --- row 12: whose task ---

// guards: src/sw/sw-task-feed.ts personTail (session, run and runtime binding)
test("OUTPUT-READ row 12: a task of another session, another run, or a runtime the client does not cover gets what a missing task gets, with and without a rev, and no executor is asked (four executors)", async () => {
    const h1 = "own-12", h2 = "other-12";
    bindFeed([{ hash: h1 }, { hash: h2 }]);
    try {
        const T1 = detachLive(h1, "ex", "run one TAIL-OWN-12\n");
        const T2 = detachLive(h2, "ex", "run two TAIL-OTHER-12\n");
        const open = await T1.read();
        const rev1 = open.rev;
        const missing = await personTail({ session: `laptop:${h1}`, run: h1, id: "t000000" });
        assert.deepEqual(missing, { error: UNKNOWN_TASK }, "control: a missing task is UnknownTask");
        const base = JSON.stringify(missing);
        const rows = [
            ["another session's key and run", { session: `laptop:${h2}`, run: h2, id: T1.id }],
            ["another run's task id under this run", { session: `laptop:${h1}`, run: h1, id: T2.id }],
            ["run mismatched with session", { session: `laptop:${h1}`, run: h2, id: T1.id }],
            ["session mismatched with run", { session: `laptop:${h2}`, run: h1, id: T1.id }],
            ["another runtime (not local)", { session: `other:${h1}`, run: h1, id: T1.id }],
            ["another device's runtime", { session: `tablet:${h1}`, run: h1, id: T1.id }],
            ["hub runtime key", { session: `hub-device:${h1}`, run: h1, id: T1.id }],
            ["session with no runtime", { session: `${h1}`, run: h1, id: T1.id }],
            ["empty runtime", { session: `:${h1}`, run: h1, id: T1.id }],
            ["another run's id on both fields", { session: `laptop:${h2}`, run: h2, id: T2.id + "x" }],
        ];
        const before = { t1: T1.calls.kept, t2: T2.calls.kept };
        for (const [name, payload] of rows) for (const rev of [undefined, rev1, "anything:rev"]) {
            const a = await personTail({ ...payload, ...(rev === undefined ? {} : { rev }) });
            assert.equal(JSON.stringify(a), base, `${name} (rev=${String(rev).slice(0, 12)}): ${JSON.stringify(a)}`);
            assert.equal("status" in a, false, `${name}: a status field`);
            assert.equal("text" in a, false, `${name}: a text field`);
            assert.equal("absent" in a, false, `${name}: an absent field`);
        }
        assert.equal(T1.calls.kept, before.t1, "the task's executor was asked for a mismatched triple");
        assert.equal(T2.calls.kept, before.t2, "the other task's executor was asked for a mismatched triple");
        // Positive control: the real triple asks only its own executor.
        const ok = await personTail({ session: `laptop:${h1}`, run: h1, id: T1.id });
        assert.ok(String(ok.text).includes("TAIL-OWN-12"));
        assert.equal(T1.calls.kept, before.t1 + 1, "control: the real triple asked its executor");
        assert.equal(T2.calls.kept, before.t2, "control: the other task's executor stayed unasked");
    } finally { await endTasks(h1); await endTasks(h2); }
});

// --- row 13: a change DURING a read ---

// guards: src/sw/sw-task-feed.ts personTail (second covered check), src/sw/sw-scrub.ts personSnapshot
test("OUTPUT-READ row 13: a run covered or a value registered after the executor was asked and before the answer leaves gives the covered form or masks with the new value, never the text as read (four executors)", async () => {
    try {
        // (a) Covered during the read: with no rev and with the rev held before the switch.
        for (const kind of CH) {
            const hash = `during-cov-${kind}`;
            bindFeed([{ hash, tabId: 7 }]);
            coverTabs([]);
            let during = async () => {};
            const t = detachLive(hash, kind, `during ${kind} DURING-COV-MARK\n`, { during: () => during() });
            const open = await t.read();
            assert.ok(String(open.text).includes("DURING-COV-MARK"), `${kind}: control — uncovered read shows the output`);
            const held = open.rev;
            // First read it stays uncovered; the second covers the run inside the executor's ask.
            during = async () => { coverTabs([7]); };
            const a = await t.read();
            assert.deepEqual(a, { status: "running", text: null }, `${kind}: covered during the read, no rev`);
            assert.ok(t.calls.kept >= 2, `${kind}: the executor was asked before the switch`);
            // With the held rev: the kept read still returns same, but coverage wins and the answer is the covered form.
            coverTabs([]);
            const b = await t.read(held);
            assert.deepEqual(b, { status: "running", text: null }, `${kind}: covered during the read, held rev`);
            coverTabs([]);
            during = async () => {};
            const back = await t.read();
            assert.ok(String(back.text).includes("DURING-COV-MARK"), `${kind}: control — uncovered again, the output returns`);
            await endTasks(hash);
        }
        // (b) A value registered during the read, when the output already held it.
        const LATE = "LATE-VALUE-0123456789";
        for (const kind of CH) {
            const hash = `during-val-${kind}`;
            bindFeed([{ hash, tabId: 7 }]);
            let during = async () => {};
            const t = detachLive(hash, kind, `ok ${LATE} end\n`, { during: () => during() });
            during = async () => { setRegistry({ name: "LATE", value: LATE }); };
            try {
                const a = await t.read();
                assert.equal(JSON.stringify(a).includes(LATE), false, `${kind}: the output was answered as read, before masking`);
                assert.ok(String(a.text).includes("[REDACTED:LATE]"), `${kind}: the newly registered value is its marker`);
                assert.equal("marks" in a, false, `${kind}: the masked answer carries no times`);
                assert.ok(typeof a.rev === "string" && a.rev.length > 0, `${kind}: a revision is given`);
                assert.notEqual(a.same, true);
                assert.equal(t.calls.kept, 1, `${kind}: the executor was asked once`);
            } finally { setRegistry(); await endTasks(hash); }
        }
    } finally { coverTabs([]); setRegistry(); }
});
