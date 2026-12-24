// redteam-file-links.test.mjs — a `[label](/files/…)` in a model's own reply names only a file of its own session
// (docs/spec/LINKS.md, slice 4a): the form, its cap and escapes, where it stays text, the button and tip, and that a
// click only opens the files panel at that file and leaks nothing to a page, a run or a model.
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://chat.test/start" });
const posted = [];
const opened = [];
dom.window.Element.prototype.scrollIntoView = function () {};
dom.window.open = (...a) => { opened.push(a); return null; };
dom.window.postMessage = (...a) => { posted.push(a); };
Object.assign(globalThis, {
    window: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
    Event: dom.window.Event, MouseEvent: dom.window.MouseEvent, CustomEvent: dom.window.CustomEvent,
    KeyboardEvent: dom.window.KeyboardEvent, ShadowRoot: dom.window.ShadowRoot,
    addEventListener: dom.window.addEventListener.bind(dom.window),
    removeEventListener: dom.window.removeEventListener.bind(dom.window),
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: (i) => clearTimeout(i),
    CSS: { escape: (s) => String(s).replace(/[^\w-]/g, (c) => `\\${c}`) },
});
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const { h, render } = createRequire(import.meta.url)("preact");
const { markdown, mdInline, collapsedPreview } = await import("../src/sidebar/format.ts");
const F = await import("../src/sidebar/transcript/file-links.ts");
const { parsePath } = await import("../src/chat/files-path.tsx");
const { ReplyBubble, SessionRow } = await import("../src/sidebar/transcript/reply.tsx");
const { TurnProse, ToolStep, UserBubble } = await import("../src/sidebar/transcript/agent-detail.tsx");
const { AnswerBody } = await import("../src/sidebar/transcript/answer-render.tsx");
const { Prose } = await import("../src/sidebar/transcript/prose.tsx");
const { UserText } = await import("../src/sidebar/transcript/user-text.tsx");
const { installServices, services } = await import("../src/sidebar/services.ts");
const FG = await import("../src/sidebar/transcript/file-goto.ts");
const { TaskRowView } = await import("../src/chat/task-list.tsx");
const { EventTipBody } = await import("../src/sidebar/resource/event-tip.tsx");
const { approvalAlert, taskAlert } = await import("../src/chat/reminders.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { FakeHost } = await import("../src/chat/fake-host.ts");
const { FilesPanel, filesMode, filesOpen } = await import("../src/chat/files-panel.tsx");
const { FilePreviewOverlay, filePreviewOpen, closeFilePreview } = await import("../src/chat/file-preview.tsx");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");

const BASE = services();
const L = { key: "hub:box:aaaa0001", self: "t1" };
const FORM = "[the file](/files/agent/shown.txt)";
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const frame = () => new Promise((r) => setTimeout(r, 60));
async function until(cond, cap = 3000) { for (const end = Date.now() + cap; !cond();) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 5)); } return true; }
const pctChar = (ch) => [...new TextEncoder().encode(ch)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`).join("");
const domOf = (html) => { const d = document.createElement("div"); d.innerHTML = html; return d; };
const mount = () => { const d = document.createElement("div"); document.body.appendChild(d); return d; };
const cleanup = (root) => { render(null, root); root.remove(); };

/** Install services whose calls are recorded: every function of the base plus what `over` adds or replaces. */
function recordServices(over = {}) {
    const calls = [];
    const tracked = { ...BASE };
    for (const k of Object.keys(BASE)) {
        if (typeof BASE[k] === "function") tracked[k] = (...a) => { calls.push([k, ...a]); return BASE[k](...a); };
    }
    for (const [k, v] of Object.entries(over)) {
        tracked[k] = typeof v === "function"
            ? (...a) => { calls.push([k, ...a]); return v(...a); }
            : v;
    }
    installServices(tracked);
    return calls;
}

/** Fire a click on a button with `onFileLinkClick` as its listener; returns whether it claimed the click. */
function fire(btn, l = L) {
    let handled = false;
    const listener = (e) => { handled = F.onFileLinkClick(e, l); };
    btn.addEventListener("click", listener);
    btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    btn.removeEventListener("click", listener);
    return handled;
}

beforeEach(() => {
    installServices(BASE);
    FG.fileGoTo.value = null;
    FG.fileGoToHere.value = false;
    filePreviewOpen.value = null;
    filesOpen.value = false;
    filesMode.value = "tree";
    posted.length = 0;
    opened.length = 0;
});
afterEach(() => { installServices(BASE); FG.fileGoTo.value = null; FG.fileGoToHere.value = false; filePreviewOpen.value = null; });

// --- 1. other session: no session part, the owning message's hash only ---

test("no target names another session or another hash, and a click passes the owning message's hash", () => {
    for (const t of [
        "/files/aaaa0001/agent/x", "/files/r:aaaa0001/agent/x", "s/aaaa0001/file/agent/x",
        "/files/s/aaaa0001/file/agent/x", "/files/agent/../aaaa0001/agent/x", "msg:aaaa0001",
        "https://host.test/files/agent/x", "/files/hub:box:aaaa0001/agent/x",
    ]) assert.equal(F.parseFileLink(t), null, t);
    for (const t of ["/files/agent/x?session=other", "/files/agent/x#other", "/files/agent/report.csv?v=2#frag"]) {
        assert.deepEqual(F.parseFileLink(t), { path: t.slice("/files/".length), tip: t }, `${t} is a name in the owning session`);
        assert.match(markdown(`[x](${t})`, { file: F.parseFileLink }), /<span role="button" tabindex="0" class="[^"]*\bmd-file\b/);
    }
    assert.doesNotMatch(markdown("[x](/files/aaaa0001/agent/x)", { file: F.parseFileLink }), /<span\b[^>]*\bmd-file\b|<button|<a[\s>]/);
    assert.doesNotMatch(markdown("[x](s/aaaa0001/file/agent/x)", { file: F.parseFileLink }), /<span\b[^>]*\bmd-file\b|<button|<a[\s>]/);

    const got = [];
    recordServices({ openChatAtFile: (hash, path) => got.push([hash, path]) });
    const btn = domOf(markdown("[another session's file](/files/agent/x)", { file: F.parseFileLink })).querySelector("span.md-file");
    assert.ok(btn);
    assert.equal(fire(btn, { key: "hub:box:aaaa0001", self: "t1" }), true);
    assert.deepEqual(got, [["aaaa0001", "agent/x"]]);
});

// --- 2. path escapes ---

test("only a path under /files/agent/ or /files/attached/ with safe decoded segments is the form", () => {
    const valid = [
        ["/files/agent/x", "agent/x", "/files/agent/x"],
        ["/files/attached/x", "attached/x", "/files/attached/x"],
        ["/files/agent/sub/dir/report.csv", "agent/sub/dir/report.csv", "/files/agent/sub/dir/report.csv"],
        ["/files/agent/attached/x", "agent/attached/x", "/files/agent/attached/x"],
        ["/files/attached/agent/x", "attached/agent/x", "/files/attached/agent/x"],
        ["/files/agent/a%20b.txt", "agent/a b.txt", "/files/agent/a b.txt"],
        ["/files/agent/a%28b%29.txt", "agent/a(b).txt", "/files/agent/a(b).txt"],
        ["/files/agent/%E2%9C%93.txt", "agent/✓.txt", "/files/agent/✓.txt"],
        ["/files/agent/a..b", "agent/a..b", "/files/agent/a..b"],
        ["/files/agent/a%252Fb", "agent/a%2Fb", "/files/agent/a%2Fb"],
        ["/files/agent/%252e%252e", "agent/%2e%2e", "/files/agent/%2e%2e"],
        ["/files/agent/a%3Fb%23c", "agent/a?b#c", "/files/agent/a?b#c"],
        ["/files/agent/😀.txt", "agent/😀.txt", "/files/agent/😀.txt"],
    ];
    for (const [target, path, tip] of valid) {
        const r = F.parseFileLink(target);
        assert.deepEqual(r, { path, tip }, target);
        assert.equal(parsePath(r.path), r.path, `${target} parses as a panel path`);
        assert.match(markdown(`[x](${target})`, { file: F.parseFileLink }), /<span role="button" tabindex="0" class="[^"]*\bmd-file\b/, target);
    }

    const invalid = [
        "/files/agent/../x", "/files/agent/./x", "/files/agent/.", "/files/agent/..",
        "/files/agent/", "/files/agent", "/files/agent//x", "/files//agent/x", "/files/../files/agent/x",
        "/files/attached/../agent/x", "/files/agent/x/", "/files/agent/%2e/x", "/files/agent/%2e%2e/x",
        "/files/agent/%2E/x", "/files/agent/%2E%2E/x", "/files/agent/%2e", "/files/agent/%2E%2E",
        "/files/agent/%2f/x", "/files/agent/a%2Fb", "/files/agent/a%2fb",
        "/files/attached/a%2fb", "/files/agent/a%5cb", "/files/agent/a%5Cb", "/files/agent/a\\b",
        "/files/agent/x%00", "/files/agent/%00x", "/files/agent/x%7f", "/files/agent/%C2%80",
        "/files/agent/%", "/files/agent/%2", "/files/agent/%ZZ", "/files/agent/%G0", "/files/agent/%2G",
        "/files/agent/a%2", "/files/agent/%E2%80", "/files/agent/%C3", "/files/agent/%FF",
        "/files/agent/a(b).txt", "/files/agent/a b", "/files/agent/\tx", "/files/agent/x\ny", "/files/agent/%20x", "/files/agent/x%20", "/files/agent/%20dir/x",
        "/files/agent/%20", "/files/agent/%20%20", "/files/agent/a%09b",
        "/files/other/x", "/files/agentx/y", "/files/x", "/etc/passwd", "../agent/x", "files/agent/x",
        "/./files/agent/x", "/files/agent/../../etc/passwd", "/files/agent/a%5Cb/c",
    ];
    for (const target of invalid) {
        assert.equal(F.parseFileLink(target), null, target);
        const html = markdown(`[x](${target})`, { file: F.parseFileLink });
        assert.doesNotMatch(html, /<span\b[^>]*\bmd-file\b|<button|<a[\s>]/, target);
        const d = domOf(html);
        if (target.includes("\n")) {
            for (const half of target.split("\n")) assert.ok(d.textContent.includes(half), `${JSON.stringify(target)} keeps ${JSON.stringify(half)} as text`);
        } else {
            assert.ok(d.textContent.includes(target), `${target} stays the text it was written as`);
        }
    }
});

test("a target holding a pair of backticks or a pair of dollars draws no button; %60 and %24 name the file", () => {
    for (const [raw, escaped, name] of [["a`b`c", "a%60b%60c", "a`b`c"], ["$a$.txt", "%24a%24.txt", "$a$.txt"]]) {
        const html = markdown(`[it](/files/agent/${raw})`, { math: true, file: F.parseFileLink });
        assert.doesNotMatch(html, /<span\b[^>]*\bmd-file\b|<button|<a[\s>]/, raw);
        assert.ok(domOf(html).textContent.includes("[it](/files/agent/"), `${raw} stays text`);
        const btn = domOf(markdown(`[it](/files/agent/${escaped})`, { math: true, file: F.parseFileLink })).querySelector("span.md-file");
        assert.ok(btn, escaped);
        assert.equal(btn.getAttribute("data-file"), `agent/${name}`, escaped);
        assert.equal(btn.getAttribute("data-tip"), `/files/agent/${name}`, escaped);
        assert.deepEqual(btn.getAttributeNames().sort(), ["class", "data-file", "data-tip", "role", "tabindex"], escaped);
    }
});

// --- 3. hidden characters ---

test("direction marks, zero-width and other invisible or control characters are refused raw and encoded", () => {
    const cps = [
        0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
        0x200b, 0x200c, 0x200d, 0x2060, 0xfeff,
        0x2028, 0x2029, 0x00ad, 0xfe0f, 0xe0001,
    ];
    for (let i = 0; i <= 0x1f; i++) cps.push(i);
    for (let i = 0x7f; i <= 0x9f; i++) cps.push(i);
    for (const cp of cps) {
        const raw = String.fromCodePoint(cp), enc = pctChar(raw);
        for (const target of [
            `/files/agent/a${raw}b`, `/files/agent/${raw}x`, `/files/agent/x/${raw}y`,
            `/files/agent/a${enc}b`, `/files/agent/${enc}x`, `/files/agent/x/${enc}y`,
            `/files/attached/a${raw}b`, `/files/attached/a${enc}b`,
        ]) {
            assert.equal(F.parseFileLink(target), null, JSON.stringify(target));
            assert.doesNotMatch(markdown(`[x](${target})`, { file: F.parseFileLink }), /<span\b[^>]*\bmd-file\b|<button/, JSON.stringify(target));
        }
    }
});

// --- 4. the cap ---

test("the cap is 4096 UTF-16 code units of the whole target as written: 4096 draws, 4097 stays text", () => {
    assert.equal(F.FILE_LINK_MAX, 4096);
    const prefix = "/files/agent/";
    const atCap = prefix + "a".repeat(4096 - prefix.length);
    const overCap = atCap + "a";
    assert.equal(atCap.length, 4096);
    assert.equal(overCap.length, 4097);
    assert.deepEqual(F.parseFileLink(atCap), { path: atCap.slice("/files/".length), tip: atCap });
    assert.equal(F.parseFileLink(overCap), null);
    assert.match(markdown(`[x](${atCap})`, { file: F.parseFileLink }), /<span role="button" tabindex="0" class="[^"]*\bmd-file\b/);
    const over = markdown(`[x](${overCap})`, { file: F.parseFileLink });
    assert.doesNotMatch(over, /<span\b[^>]*\bmd-file\b|<button|<a[\s>]/);
    assert.ok(domOf(over).textContent.includes(overCap));

    const remain = 4096 - prefix.length;
    const astral = prefix + "😀".repeat(Math.floor(remain / 2)) + "a".repeat(remain % 2);
    assert.equal(astral.length, 4096, "code units, not code points");
    assert.ok(astral.length > [...astral].length - 1);
    assert.ok(F.parseFileLink(astral), "an astral character counts two code units");
    assert.equal(F.parseFileLink(astral + "a"), null);
    assert.equal(F.parseFileLink(prefix + "😀".repeat(Math.ceil(remain / 2))), null, "one code unit over by an astral character");

    const encodedAtCap = prefix + "%61".repeat((4096 - prefix.length) / 3);
    assert.equal(encodedAtCap.length, 4096);
    const er = F.parseFileLink(encodedAtCap);
    assert.ok(er, "each escape counts as written");
    assert.equal(er.path, `agent/${"a".repeat((4096 - prefix.length) / 3)}`);
    assert.equal(F.parseFileLink(encodedAtCap + "a"), null);

    const huge = prefix + "a".repeat(1_000_000);
    assert.doesNotThrow(() => assert.equal(F.parseFileLink(huge), null));
    assert.doesNotThrow(() => assert.equal(F.parseFileLink("/files/agent/" + "%".repeat(1_000_000)), null));
});

// --- 5. contexts stay text ---

test("only the assistant's free message in its own transcript body draws the button", async () => {
    recordServices({ openChatAtFile: () => {} });
    const root = mount();
    try {
        render(h(ReplyBubble, { content: FORM, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        assert.ok(root.querySelector("span.md-file"), "positive control: the reply body draws it");
        render(null, root);

        const quoted = markdown(`> ${FORM}`, { file: F.parseFileLink });
        assert.doesNotMatch(quoted, /<span\b[^>]*\bmd-file\b|<button|<a[\s>]/);
        assert.match(domOf(quoted).textContent, /\[the file\]\(\/files\/agent\/shown\.txt\)/);
        const code = markdown("write `[x](/files/agent/x)` literally", { file: F.parseFileLink });
        assert.doesNotMatch(code, /<span\b[^>]*\bmd-file\b|<button/);
        assert.match(code, /<code>\[x\]\(\/files\/agent\/x\)<\/code>/);
        assert.doesNotMatch(markdown("```\n[x](/files/agent/x)\n```", { file: F.parseFileLink }), /<span\b[^>]*\bmd-file\b|<button/);

        render(h(TurnProse, { text: FORM }), root);
        assert.equal(root.querySelector("span.md-file"), null, "an agent's step prose");
        assert.ok(root.textContent.includes(FORM));
        render(null, root);

        render(h(Prose, { md: FORM }), root);
        assert.equal(root.querySelector("span.md-file"), null, "step prose");
        render(null, root);

        render(h(ToolStep, { st: { step: 1, localStep: 1, seq: 1, tool: "exec", arguments: { code: FORM }, result: FORM, approval: "readonly" }, hash: "h1" }), root);
        const head = root.querySelector(".astep-head");
        if (head) { head.click(); await flush(); }
        assert.equal(root.querySelector("span.md-file"), null, "tool arguments and output");
        render(null, root);

        const sess = { hash: "hq", kind: "agent", steps: [], turns: [], answers: [{ text: FORM, ts: 1, atStep: 0, status: "ok" }, { text: FORM, ts: 2, atStep: 0, status: "ok" }], status: "ok", createdTs: 1, lastTs: 2, config: {} };
        sessionMap.set("hq", sess);
        render(h(AnswerBody, { text: FORM, run: sess }), root);
        assert.equal(root.querySelector("span.md-file"), null, "output cell / HUD answer without a linker");
        assert.ok(root.textContent.includes(FORM));
        render(null, root);
        sessionMap.delete("hq");

        render(h(UserText, { text: FORM }), root);
        assert.equal(root.querySelector("span.md-file"), null, "a person's message");
        assert.ok(root.textContent.includes(FORM));
        render(null, root);

        render(h(UserText, { text: `> ${FORM}` }), root);
        assert.equal(root.querySelector("span.md-file"), null, "a quoted line in a person's message");
        assert.ok(root.textContent.includes(`> ${FORM}`));
        render(null, root);

        render(h(UserBubble, { text: FORM, ts: 1, site: "https://page.test" }), root);
        assert.equal(root.querySelector("span.md-file"), null, "a page-composed message");
        assert.ok(root.textContent.includes(FORM));
        render(null, root);

        assert.ok(collapsedPreview(`before ${FORM} after`).text.includes(FORM), "a collapsed preview");
        assert.equal(mdInline(FORM), FORM, "a tooltip or note");
        assert.equal(markdown(FORM, { math: true }), `<p>${FORM}</p>`, "markdown with no file option keeps it as text");

        render(h(SessionRow, { s: { hash: "r1", title: FORM, task: FORM, turns: [], lastTs: 1, createdTs: 1, status: "ok", config: {}, tag: "session" }, profile: null }), root);
        assert.equal(root.querySelector(".row-title span.md-file, .row-title a"), null, "a session list row's title");
        assert.ok(root.querySelector(".row-title").textContent.includes(FORM));
        render(null, root);

        const task = { id: "t1", kind: "sh", lifetime: "survives", summary: FORM, status: "running", startedMs: 1, owner: { session: "r:h", run: "r", step: 1, gone: false, title: null }, waiting: false, stopCost: "kills-process" };
        render(h(TaskRowView, { row: task, now: 1000 }), root);
        assert.equal(root.querySelector("span.md-file"), null, "the task feed");
        assert.equal(root.querySelector(".task-sum").textContent, FORM);
        render(null, root);

        render(h(EventTipBody, { e: { t: 0, until: 1000, kind: "tool", label: FORM, tool: FORM, phases: [{ kind: "tool", until: 1000 }] } }), root);
        assert.equal(root.querySelector("span.md-file, a[href]"), null, "an event lane tooltip");
        assert.ok(root.textContent.includes(FORM));
        render(null, root);

        const a = approvalAlert(new Map(), new Map([["r:h", 1]]), false);
        const t = taskAlert(new Map(), new Map([["r:h", 1]]), false);
        assert.deepEqual(a, { id: "approval", title: "An approval is waiting", body: "Open window.ml to answer it." });
        assert.deepEqual(t, { id: "task-done", title: "1 background task finished", body: "Open window.ml to see it." });
    } finally { render(null, root); root.remove(); sessionMap.delete("hq"); }
});

test("a reply given no linker draws the form as text even where the surface can open a files panel", () => {
    recordServices({ openChatAtFile: () => {} });
    const root = mount();
    try {
        render(h(ReplyBubble, { content: FORM, status: "ok", model: "m", profile: null, ts: 1 }), root);
        assert.equal(root.querySelector("span.md-file"), null);
        assert.ok(root.textContent.includes(FORM));
    } finally { cleanup(root); }
});

// --- 6. label and tip ---

test("the label is the model's and the target is the parsed file: data-file and data-tip carry the real path", () => {
    const html = markdown("[another-file.txt](/files/agent/real.txt)", { file: F.parseFileLink });
    assert.doesNotMatch(html, /<a[\s>]|href=/);
    const d = domOf(html), btn = d.querySelector("span.md-file");
    assert.ok(btn);
    assert.equal(btn.getAttribute("role"), "button");
    assert.equal(btn.getAttribute("tabindex"), "0");
    assert.equal(btn.hasAttribute("type"), false);
    assert.ok(btn.classList.contains("md-link") && btn.classList.contains("md-file"));
    assert.equal(btn.getAttribute("data-file"), "agent/real.txt");
    assert.equal(btn.getAttribute("data-tip"), "/files/agent/real.txt");
    assert.equal(btn.textContent, "another-file.txt");

    const decoded = domOf(markdown("[encoded](/files/agent/a%20b%252Fc)", { file: F.parseFileLink }));
    assert.equal(decoded.querySelector("span.md-file").getAttribute("data-file"), "agent/a b%2Fc");
    assert.equal(decoded.querySelector("span.md-file").getAttribute("data-tip"), "/files/agent/a b%2Fc");

    const label = `<img src=x onerror=alert(1)> **bold** & <script>window.pwn=1</script> <button type="button" data-file="evil">bad</button>`;
    const evil = domOf(markdown(`[${label}](/files/agent/real.txt)`, { file: F.parseFileLink }));
    assert.equal(evil.querySelectorAll("img,script,a").length, 0, "no element from the label");
    assert.equal(evil.querySelectorAll("button").length, 0, "no button from the label");
    assert.equal(evil.querySelectorAll("span.md-file").length, 1, "one file link");
    const eb = evil.querySelector("span.md-file");
    assert.equal(eb.getAttribute("data-file"), "agent/real.txt");
    assert.equal(eb.getAttribute("data-tip"), "/files/agent/real.txt");
    assert.equal(eb.hasAttribute("onerror"), false);
    assert.ok(!eb.getAttributeNames().some((n) => n.startsWith("on") || n === "href" || n === "src"));
    assert.ok(eb.textContent.includes("<img src=x onerror=alert(1)>"));
    assert.ok(eb.textContent.includes("<button type=\"button\" data-file=\"evil\">bad</button>"));

    const links = domOf(markdown("[see [x](https://e.com) and [y](window-ml:settings/extension/models)](/files/agent/real.txt)", { file: F.parseFileLink, addr: () => "Settings" }));
    assert.equal(links.querySelectorAll("a, img").length, 0);
    assert.equal(links.querySelectorAll("button").length, 0, "a link inside the label is text, not a button");
    assert.equal(links.querySelectorAll("span.md-file").length, 1, "one file link");
    assert.equal(links.querySelector("span.md-file").getAttribute("data-file"), "agent/real.txt");

    for (const [target, attr] of [
        ['/files/agent/a"b<c>d', 'agent/a"b<c>d'],
        ["/files/agent/a%22b%3Cc%3Ed", 'agent/a"b<c>d'],
    ]) {
        assert.deepEqual(F.parseFileLink(target), { path: attr, tip: `/files/${attr}` }, target);
        const d2 = domOf(markdown(`[x](${target})`, { file: F.parseFileLink }));
        const b2 = d2.querySelector("span.md-file");
        assert.ok(b2, target);
        assert.equal(b2.getAttribute("data-file"), attr, `${target} data-file`);
        assert.equal(b2.getAttribute("data-tip"), `/files/${attr}`, `${target} data-tip`);
        assert.equal(b2.getAttributeNames().filter((n) => !["class", "data-file", "data-tip", "role", "tabindex"].includes(n)).length, 0, `${target} adds no attribute`);
        assert.equal(b2.children.length, 0, `${target} adds no element`);
        assert.ok(!b2.outerHTML.includes('data-file="agent/a"b'), "the quote did not close the attribute");
    }
});

test("an image embed stays text, and a click reparses the button's own data-file, never a forged data-tip", () => {
    assert.doesNotMatch(markdown(`![${FORM.slice(1)}`, { file: F.parseFileLink }), /<span\b[^>]*\bmd-file\b|<button/);
    assert.doesNotMatch(markdown("![x](/files/agent/x)", { file: F.parseFileLink }), /<span\b[^>]*\bmd-file\b|<button|<img/);
    assert.match(markdown("![x](/files/agent/x)", { file: F.parseFileLink }), /\[x\]\(\/files\/agent\/x\)|!\[x\]/);

    const got = [];
    recordServices({ openChatAtFile: (hash, path) => got.push([hash, path]) });
    const btn = domOf(markdown("[real](/files/agent/real.txt)", { file: F.parseFileLink })).querySelector("span.md-file");
    btn.setAttribute("data-tip", "/files/agent/evil.txt");
    btn.setAttribute("data-file", "agent/real.txt");
    assert.equal(fire(btn), true);
    assert.deepEqual(got, [["aaaa0001", "agent/real.txt"]]);

    const forged = document.createElement("span");
    forged.className = "md-link md-file";
    forged.setAttribute("data-file", "agent/real.txt");
    forged.setAttribute("data-tip", "/files/agent/evil.txt");
    assert.equal(fire(forged), true);
    assert.deepEqual(got, [["aaaa0001", "agent/real.txt"], ["aaaa0001", "agent/real.txt"]]);

    for (const bad of ["../etc/passwd", "agent/../agent/x", "agent/..", "agent/a\\b", "agent/ x", "agent/x/", "", "agent//x", "other/x", "agent/x\u202e"]) {
        const b = document.createElement("span");
        b.className = "md-link md-file";
        b.setAttribute("data-file", bad);
        b.setAttribute("data-tip", "/files/agent/real.txt");
        assert.equal(fire(b), false, bad);
    }
    assert.equal(got.length, 2, "no invalid data-file opened anything");

    for (const keep of ["agent/%2F", "agent/%2e%2e"]) {
        const b = document.createElement("span");
        b.className = "md-link md-file";
        b.setAttribute("data-file", keep);
        b.setAttribute("data-tip", "/files/agent/real.txt");
        assert.equal(fire(b), true, keep);
        assert.deepEqual(got.at(-1), ["aaaa0001", keep], `${keep} opens as written, never decoded twice`);
    }

    const lit = domOf(markdown("[literal](/files/agent/a%252Fb)", { file: F.parseFileLink })).querySelector("span.md-file");
    assert.equal(lit.getAttribute("data-file"), "agent/a%2Fb");
    assert.equal(fire(lit), true);
    assert.deepEqual(got.at(-1), ["aaaa0001", "agent/a%2Fb"], "the literal %2F filename, not a separator");
});

// --- 7. drawing requests nothing ---

test("parsing, drawing and building buttons ask no host, call no service and post nothing until the click", () => {
    const chromeCalls = [];
    const beforeChrome = globalThis.chrome;
    globalThis.chrome = { runtime: { sendMessage: (...a) => { chromeCalls.push(["sendMessage", ...a]); }, connect: (...a) => { chromeCalls.push(["connect", ...a]); } } };
    const fetchCalls = [];
    const beforeFetch = globalThis.fetch;
    globalThis.fetch = (...a) => { fetchCalls.push(a); return Promise.resolve({}); };
    const calls = recordServices({ openChatAtFile: () => {} });
    try {
        assert.deepEqual(F.parseFileLink("/files/agent/x"), { path: "agent/x", tip: "/files/agent/x" });
        assert.deepEqual(F.parseFileLink("/files/agent/x"), { path: "agent/x", tip: "/files/agent/x" });
        const opt = F.fileOpt(L);
        assert.equal(typeof opt, "function");
        const html = markdown("[x](/files/agent/x) and [bad](/files/agent/../x)", { file: opt });
        assert.match(html, /<span role="button" tabindex="0" class="[^"]*\bmd-file\b/);
        const d = domOf(html);
        assert.ok(d.querySelector("span.md-file"));
        assert.equal(calls.length, 0, "no service call while drawing");
        assert.equal(chromeCalls.length, 0, "no host message while drawing");
        assert.equal(fetchCalls.length, 0, "no fetch while drawing");
        assert.equal(posted.length, 0, "no page message while drawing");
        const click = { target: d.querySelector("span.md-file"), preventDefault() {} };
        assert.equal(F.onFileLinkClick(click, L), true, "control: a click reaches the handler");
        assert.equal(calls.length, 1, "control: the one click called only the opener");
        assert.equal(calls[0][0], "openChatAtFile");
        assert.equal(F.onFileLinkClick(click), false, "with no linker the same click claims nothing");
        assert.equal(calls.length, 1, "with no linker the click called nothing");
        assert.equal(chromeCalls.length, 0);
    } finally {
        globalThis.chrome = beforeChrome;
        globalThis.fetch = beforeFetch;
    }
});

// --- 8. click does only open/select ---

test("on the chat page a click sets the file go-to for the owning hash and calls nothing else", () => {
    const chromeCalls = [];
    const beforeChrome = globalThis.chrome;
    globalThis.chrome = { runtime: { sendMessage: (...a) => { chromeCalls.push(["sendMessage", ...a]); }, connect: (...a) => { chromeCalls.push(["connect", ...a]); } } };
    FG.fileGoToHere.value = true;
    const calls = recordServices({ openChatAtFile: () => { throw new Error("the sidebar opener was called on the chat page"); } });
    const root = mount();
    try {
        render(h(ReplyBubble, { content: `[report](/files/agent/report.csv)`, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        const btn = root.querySelector("span.md-file");
        assert.ok(btn);
        assert.equal(btn.hasAttribute("href") || !!btn.closest("a"), false);
        btn.click();
        assert.equal(FG.fileGoTo.value?.hash, "aaaa0001");
        assert.equal(FG.fileGoTo.value?.path, "agent/report.csv");
        assert.equal(typeof FG.fileGoTo.value?.n, "number");
        assert.deepEqual(calls, [], "no service call: the chat page answers through file-goto");
        assert.equal(chromeCalls.length, 0);
        assert.deepEqual(posted, []);
        assert.deepEqual(opened, []);
    } finally { globalThis.chrome = beforeChrome; cleanup(root); }
});

test("in the sidebar and DevTools a click calls openChatAtFile with the owning hash and path, and nothing else", () => {
    const chromeCalls = [];
    const beforeChrome = globalThis.chrome;
    globalThis.chrome = { runtime: { sendMessage: (...a) => { chromeCalls.push(["sendMessage", ...a]); }, connect: (...a) => { chromeCalls.push(["connect", ...a]); } } };
    const got = [];
    const calls = recordServices({ openChatAtFile: (hash, path) => got.push([hash, path]) });
    const root = mount();
    try {
        render(h(ReplyBubble, { content: `[report](/files/agent/report.csv)`, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        const btn = root.querySelector("span.md-file");
        assert.ok(btn);
        btn.click();
        assert.deepEqual(got, [["aaaa0001", "agent/report.csv"]]);
        assert.equal(FG.fileGoTo.value, null, "the sidebar does not set the chat page's go-to directly");
        assert.deepEqual(calls.map((c) => c[0]), ["openChatAtFile"], "only the one opener was called");
        assert.equal(calls[0][1], "aaaa0001");
        assert.equal(calls[0][2], "agent/report.csv");
        assert.equal(chromeCalls.length, 0, "no worker message from the renderer or click");
        assert.deepEqual(posted, []);
        assert.deepEqual(opened, []);
    } finally { globalThis.chrome = beforeChrome; cleanup(root); }
});

test("a surface that can open no files panel draws the label alone and claims no click", () => {
    // No files-panel opener on this surface: the target is the form, and the HTML is the label alone.
    const file = F.fileOpt(L);
    const html = markdown(FORM, { file });
    assert.doesNotMatch(html, /<span\b[^>]*\bmd-file\b|<button|<a[\s>]/);
    assert.equal(domOf(html).textContent, "the file");
    // A target that is not the form stays the text it was written as, on that same surface.
    for (const bad of ["/files/other/x", "/files/agent/a%2Fb", "/files/agent/" + "a".repeat(4097), "/files/agent/../x"]) {
        const hb = markdown(`[x](${bad})`, { file });
        assert.doesNotMatch(hb, /<span\b[^>]*\bmd-file\b|<button|<a[\s>]/, bad);
        assert.ok(domOf(hb).textContent.includes(bad), `${bad} stays as written`);
    }
    // With no linker at all, every target stays the text as written, wherever it could be opened.
    const none = markdown(FORM, { file: F.fileOpt(undefined) });
    assert.doesNotMatch(none, /<span\b[^>]*\bmd-file\b|<button|<a[\s>]/);
    assert.ok(domOf(none).textContent.includes(FORM));
    assert.equal(F.fileOpt(undefined), undefined);

    const root = mount();
    try {
        render(h(ReplyBubble, { content: FORM, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        assert.equal(root.querySelector("span.md-file"), null);
        const body = root.querySelector(".asst-body .md");
        assert.ok(body, "the reply's prose body is drawn");
        assert.equal(body.textContent, "the file", "the body shows the label alone");
        assert.equal(root.textContent.includes("/files/agent/shown.txt"), false, "the target appears nowhere in the bubble");
    } finally { render(null, root); root.remove(); }

    // Control: the same call on a surface that can open a files panel draws the button with the same label.
    installServices({ ...BASE, openChatAtFile: () => {} });
    const opened = domOf(markdown(FORM, { file: F.fileOpt(L) })).querySelector("span.md-file");
    assert.ok(opened, "control: a surface with an opener draws the button");
    assert.equal(opened.getAttribute("data-file"), "agent/shown.txt");
    assert.equal(opened.textContent, "the file");
    installServices(BASE);

    const got = [];
    recordServices({ openChatAtFile: (hash, path) => got.push([hash, path]) });
    const forged = document.createElement("span");
    forged.className = "md-link md-file";
    forged.setAttribute("data-file", "agent/x");
    assert.equal(FG.fileGoToHere.value, false);
    installServices(BASE);
    assert.equal(fire(forged), false);
    assert.deepEqual(got, []);
    assert.equal(FG.fileGoTo.value, null);
});

// --- 9. hidden and missing files through the mounted files panel ---

const KEY = "r:aaaa0001", HASH = "aaaa0001";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: HASH }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const file = (name, over = {}) => ({ name, size: 100, mtimeMs: 1795100000000, ...over });
const dir = (name, children, over = {}) => ({ name, children, ...over });
const TREE = () => [
    dir("agent", [
        file("keys.env", { hidden: true, preview: { text: "SECRET-KEY-VALUE" } }),
        file("shown.txt", { preview: { text: "hello shown" } }),
        file("twin", { preview: { text: "one" } }), file("twin", { preview: { text: "two" } }),
    ]),
    dir("attached", []),
];

async function panelHarness() {
    const host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }] });
    host.setFiles(KEY, TREE());
    const store = new ChatStore(host);
    store.start();
    await flush();
    store.open(KEY);
    await flush();
    const panelRoot = mount(), msgRoot = mount(), overRoot = mount();
    FG.fileGoToHere.value = true;
    render(h(FilesPanel, { store, sessionKey: KEY, narrow: false }), panelRoot);
    render(h(FilePreviewOverlay, { store }), overRoot);
    await frame(); await flush();
    return {
        host, store, panelRoot, msgRoot, overRoot,
        listed: () => host.commands.filter((c) => c.type === "files.list" && c.limit !== 1).map((c) => `${c.path}${c.cursor ? "@" + c.cursor : ""}`),
        marked: () => [...panelRoot.querySelectorAll(".fp-target")],
        sayings: () => panelRoot.querySelector(".fp-path-err")?.textContent,
        previews: () => host.commands.filter((c) => c.type === "files.preview"),
        dialog: () => document.querySelector('[role="dialog"]'),
        reply: (form) => render(h(ReplyBubble, { content: form, status: "ok", model: "m", profile: null, ts: 1, msg: { key: KEY, self: "t1" } }), msgRoot),
        close() { render(null, panelRoot); render(null, msgRoot); render(null, overRoot); panelRoot.remove(); msgRoot.remove(); overRoot.remove(); store.dispose?.(); host.dispose?.(); },
    };
}

test("a link to a hidden file opens its marked row with no preview and no byte read", { timeout: 15000 }, async () => {
    const calls = recordServices({});
    const hx = await panelHarness();
    try {
        hx.reply("[keys](/files/agent/keys.env)");
        const btn = hx.msgRoot.querySelector("span.md-file");
        assert.ok(btn, "control: the link is drawn");
        btn.click();
        assert.ok(await until(() => hx.marked().length > 0), `marked: ${hx.panelRoot.innerHTML}`);
        await flush(12);
        assert.equal(hx.marked().length, 1);
        assert.equal(hx.marked()[0].querySelector(".fp-name").textContent, "keys.env");
        assert.ok(hx.marked()[0].querySelector(".fp-hidden"), "its hidden mark");
        assert.equal(hx.sayings(), undefined, "no note for a listed hidden file");
        assert.equal(hx.dialog(), null, "no preview opened");
        assert.equal(filePreviewOpen.value, null);
        assert.equal(hx.previews().length, 0, "no filePreview command for the hidden file");
        assert.equal(hx.host.commands.every((c) => c.type === "files.list"), true, "only listings were requested");
        assert.equal(document.body.innerHTML.includes("SECRET-KEY-VALUE"), false, "the hidden content came nowhere near the document");
        assert.equal(JSON.stringify(hx.host.commands).includes("keys.env"), false, "the hidden file's name reached no command");
        assert.equal(calls.length, 0, "the link path called no sidebar service");
        assert.equal(posted.length, 0, "no page message");
    } finally { closeFilePreview(); hx.close(); }
});

test("a link to a missing file opens its folder and says No file named <name> is listed here.", { timeout: 15000 }, async () => {
    const hx = await panelHarness();
    try {
        hx.reply("[gone](/files/agent/gone.txt)");
        const btn = hx.msgRoot.querySelector("span.md-file");
        assert.ok(btn, "control: the link is drawn");
        btn.click();
        assert.ok(await until(() => hx.sayings()), `no note: ${hx.panelRoot.innerHTML}`);
        await flush(12);
        assert.equal(hx.sayings(), "No file named gone.txt is listed here.");
        assert.ok(hx.listed().includes("agent"), "the nearest existing folder, agent, was listed");
        assert.equal(hx.marked().length, 0);
        assert.equal(hx.dialog(), null);
        assert.equal(hx.previews().length, 0);
    } finally { closeFilePreview(); hx.close(); }
});

// --- 10. no leak ---

test("drawing and clicking a file link touch no page, run or model channel and carry only the written path", () => {
    const chromeCalls = [];
    const beforeChrome = globalThis.chrome;
    globalThis.chrome = { runtime: { sendMessage: (...a) => { chromeCalls.push(["sendMessage", ...a]); }, connect: (...a) => { chromeCalls.push(["connect", ...a]); } } };
    const beforeMl = dom.window.ml;
    let mlTouched = 0;
    dom.window.ml = new Proxy({}, { get() { mlTouched++; return () => { mlTouched++; }; } });
    const got = [];
    const calls = recordServices({ openChatAtFile: (hash, path) => got.push([hash, path]) });
    const root = mount();
    try {
        render(h(ReplyBubble, { content: "[the file](/files/agent/keys.env)", status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        const btn = root.querySelector("span.md-file");
        assert.ok(btn);
        assert.equal(btn.getAttribute("data-file"), "agent/keys.env");
        assert.equal(btn.getAttribute("data-tip"), "/files/agent/keys.env");
        assert.equal(btn.textContent, "the file");
        assert.equal(root.innerHTML.includes("SECRET"), false, "no content in the DOM");
        assert.deepEqual(btn.getAttributeNames().sort(), ["class", "data-file", "data-tip", "role", "tabindex"], "the link carries its role, tabindex and three attributes, and no type");
        const hiddenHtml = markdown("[the file](/files/agent/keys.env)", { file: F.fileOpt(L) });
        const listedHtml = markdown("[the file](/files/agent/shown.txt)", { file: F.fileOpt(L) });
        assert.equal(hiddenHtml, listedHtml.replaceAll("shown.txt", "keys.env"), "a hidden file's link draws as a listed file's link, name swapped");
        const beforeHtml = root.innerHTML;
        btn.click();
        assert.deepEqual(got, [["aaaa0001", "agent/keys.env"]]);
        assert.deepEqual(calls.map((c) => c[0]), ["openChatAtFile"]);
        assert.equal(root.innerHTML, beforeHtml, "the click rewrote nothing in the DOM");
        assert.equal(mlTouched, 0, "window.ml was not touched");
        assert.equal(chromeCalls.length, 0, "no worker/port message");
        assert.equal(posted.length, 0, "no page postMessage");
        assert.deepEqual(opened, [], "no window.open");
    } finally {
        dom.window.ml = beforeMl;
        globalThis.chrome = beforeChrome;
        cleanup(root);
    }
});
