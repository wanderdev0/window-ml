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
        assert.equal(root.querySelector(".md-file"), null, "an agent's step prose");
        assert.ok(root.textContent.includes(FORM));
        render(null, root);

        render(h(Prose, { md: FORM }), root);
        assert.equal(root.querySelector(".md-file"), null, "step prose");
        render(null, root);

        render(h(ToolStep, { st: { step: 1, localStep: 1, seq: 1, tool: "exec", arguments: { code: FORM }, result: FORM, approval: "readonly" }, hash: "h1" }), root);
        const head = root.querySelector(".astep-head");
        if (head) { head.click(); await flush(); }
        assert.equal(root.querySelector(".md-file"), null, "tool arguments and output");
        render(null, root);

        const sess = { hash: "hq", kind: "agent", steps: [], turns: [], answers: [{ text: FORM, ts: 1, atStep: 0, status: "ok" }, { text: FORM, ts: 2, atStep: 0, status: "ok" }], status: "ok", createdTs: 1, lastTs: 2, config: {} };
        sessionMap.set("hq", sess);
        render(h(AnswerBody, { text: FORM, run: sess }), root);
        assert.equal(root.querySelector(".md-file"), null, "output cell / HUD answer without a linker");
        assert.ok(root.textContent.includes(FORM));
        render(null, root);
        sessionMap.delete("hq");

        render(h(UserText, { text: FORM }), root);
        assert.equal(root.querySelector(".md-file"), null, "a person's message");
        assert.ok(root.textContent.includes(FORM));
        render(null, root);

        render(h(UserText, { text: `> ${FORM}` }), root);
        assert.equal(root.querySelector(".md-file"), null, "a quoted line in a person's message");
        assert.ok(root.textContent.includes(`> ${FORM}`));
        render(null, root);

        render(h(UserBubble, { text: FORM, ts: 1, site: "https://page.test" }), root);
        assert.equal(root.querySelector(".md-file"), null, "a page-composed message");
        assert.ok(root.textContent.includes(FORM));
        render(null, root);

        assert.ok(collapsedPreview(`before ${FORM} after`).text.includes(FORM), "a collapsed preview");
        assert.equal(mdInline(FORM), FORM, "a tooltip or note");
        assert.equal(markdown(FORM, { math: true }), `<p>${FORM}</p>`, "markdown with no file option keeps it as text");

        render(h(SessionRow, { s: { hash: "r1", title: FORM, task: FORM, turns: [], lastTs: 1, createdTs: 1, status: "ok", config: {}, tag: "session" }, profile: null }), root);
        assert.equal(root.querySelector(".row-title .md-file, .row-title a"), null, "a session list row's title");
        assert.ok(root.querySelector(".row-title").textContent.includes(FORM));
        render(null, root);

        const task = { id: "t1", kind: "sh", lifetime: "survives", summary: FORM, status: "running", startedMs: 1, owner: { session: "r:h", run: "r", step: 1, gone: false, title: null }, waiting: false, stopCost: "kills-process" };
        render(h(TaskRowView, { row: task, now: 1000 }), root);
        assert.equal(root.querySelector(".md-file"), null, "the task feed");
        assert.equal(root.querySelector(".task-sum").textContent, FORM);
        render(null, root);

        render(h(EventTipBody, { e: { t: 0, until: 1000, kind: "tool", label: FORM, tool: FORM, phases: [{ kind: "tool", until: 1000 }] } }), root);
        assert.equal(root.querySelector(".md-file, a[href]"), null, "an event lane tooltip");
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
        assert.equal(root.querySelector(".md-file"), null);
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
        assert.equal(root.querySelector(".md-file"), null);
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

// --- 11. keyboard on the span drawn as a button ---

/** Dispatch one keyboard event on `el` and return it (bubbles, cancelable, so defaultPrevented is meaningful). */
const keyEvent = (el, type, key, init = {}) => {
    const e = new dom.window.KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(e);
    return e;
};

test("Enter and Space on the focused file span open the file once each, exactly as a click, and no other key opens anything", () => {
    const got = [];
    recordServices({ openChatAtFile: (hash, path) => got.push([hash, path]) });
    const root = mount();
    try {
        render(h(ReplyBubble, { content: `[report](/files/agent/report.csv)`, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        const btn = root.querySelector("span.md-file");
        assert.ok(btn, "the reply draws the file link");
        assert.equal(btn.getAttribute("role"), "button");
        assert.equal(btn.getAttribute("tabindex"), "0");
        assert.equal(btn.hasAttribute("type"), false);
        btn.focus();
        assert.equal(document.activeElement, btn, "the span is the focused element");

        // -- control: the click on the same element --
        btn.click();
        assert.deepEqual(got, [["aaaa0001", "agent/report.csv"]], "control: the click opens the file once");
        got.length = 0;

        // docs/spec/LINKS.md rule 4: Enter and Space do what a click does; Enter as the key goes down, Space as it comes up (the sentence ml-fs adds); a key held down acts once.
        // -- Enter: keydown opens once, exactly as the click; keyup opens nothing --
        const enterDown = keyEvent(btn, "keydown", "Enter");
        assert.equal(enterDown.defaultPrevented, true, "Enter keydown's default is prevented");
        assert.deepEqual(got, [["aaaa0001", "agent/report.csv"]], "Enter opens the file once with the click's opener and argument");
        got.length = 0;
        keyEvent(btn, "keyup", "Enter");
        assert.deepEqual(got, [], "Enter keyup opens nothing");
        // a held Enter's repeats open nothing more
        const enterRepeat = keyEvent(btn, "keydown", "Enter", { repeat: true });
        assert.equal(enterRepeat.defaultPrevented, true, "a repeated Enter keydown is still claimed");
        assert.deepEqual(got, [], "a repeated Enter opens nothing");

        // -- Space: keydown opens nothing, keyup opens once, a second keyup opens nothing --
        const spaceDown = keyEvent(btn, "keydown", " ");
        assert.equal(spaceDown.defaultPrevented, true, "Space keydown's default is prevented");
        assert.deepEqual(got, [], "Space keydown opens nothing");
        keyEvent(btn, "keyup", " ");
        assert.deepEqual(got, [["aaaa0001", "agent/report.csv"]], "Space opens the file once with the click's opener and argument");
        got.length = 0;
        keyEvent(btn, "keyup", " ");
        assert.deepEqual(got, [], "a second Space keyup opens nothing");

        // -- every other key opens nothing and is not claimed --
        for (const k of ["Tab", "Escape", "a", "ArrowDown", "ArrowUp", "Backspace"]) {
            for (const type of ["keydown", "keyup"]) {
                const e = keyEvent(btn, type, k);
                assert.equal(e.defaultPrevented, false, `${type} ${JSON.stringify(k)} is not claimed`);
            }
            assert.deepEqual(got, [], `${JSON.stringify(k)} opens nothing`);
        }

        // -- the element still answers a click and Space after all of that --
        btn.click();
        assert.deepEqual(got, [["aaaa0001", "agent/report.csv"]], "the click still opens once");
        got.length = 0;
        keyEvent(btn, "keydown", " ");
        keyEvent(btn, "keyup", " ");
        assert.deepEqual(got, [["aaaa0001", "agent/report.csv"]], "Space still opens once after the other keys");
    } finally { cleanup(root); }

    FG.fileGoTo.value = null;
    FG.fileGoToHere.value = true;
    const calls = recordServices({ openChatAtFile: () => { throw new Error("the sidebar opener was called on the chat page"); } });
    const root2 = mount();
    try {
        render(h(ReplyBubble, { content: `[report](/files/agent/report.csv)`, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root2);
        const btn = root2.querySelector("span.md-file");
        btn.focus();
        assert.equal(document.activeElement, btn, "chat page: the span is the focused element");
        btn.click();
        assert.equal(FG.fileGoTo.value?.hash, "aaaa0001");
        assert.equal(FG.fileGoTo.value?.path, "agent/report.csv");
        FG.fileGoTo.value = null;
        keyEvent(btn, "keydown", "Enter");
        assert.equal(FG.fileGoTo.value?.hash, "aaaa0001", "chat page: Enter sets the same go-to as the click");
        assert.equal(FG.fileGoTo.value?.path, "agent/report.csv");
        FG.fileGoTo.value = null;
        keyEvent(btn, "keydown", " ");
        assert.equal(FG.fileGoTo.value, null, "chat page: Space keydown sets no go-to");
        keyEvent(btn, "keyup", " ");
        assert.equal(FG.fileGoTo.value?.hash, "aaaa0001", "chat page: Space sets the same go-to as the click");
        assert.equal(FG.fileGoTo.value?.path, "agent/report.csv");
        assert.deepEqual(calls, [], "chat page: no service opener called by click, Enter or Space");
    } finally { FG.fileGoToHere.value = false; cleanup(root2); }
});

// --- 12. a nested link inside a label draws no second link ---

test("a span or link form inside a label draws no second link and no nested role=button", () => {
    const forged = `<span role="button" tabindex="0" class="md-link md-file" data-file="agent/evil.txt">evil</span>`;
    // control: the label text alone, and a plain link, each draw what they should
    assert.equal(domOf(markdown(forged, { file: F.parseFileLink })).querySelectorAll(".md-file, [role='button'], [tabindex], [data-file]").length, 0, "control: the forged span outside a link draws no element");
    const plain = domOf(markdown("[real](/files/agent/real.txt)", { file: F.parseFileLink }));
    assert.equal(plain.querySelectorAll(".md-file").length, 1, "control: a plain file link draws one");
    assert.equal(plain.querySelectorAll(".md-file [role='button'], .md-file button, .md-file a").length, 0, "control: a plain label has no nested link");

    // a forged span (or raw HTML) written inside a file link's label stays text in that one link
    const d1 = domOf(markdown(`[${forged}](/files/agent/real.txt)`, { file: F.parseFileLink }));
    assert.equal(d1.querySelectorAll(".md-file").length, 1, "the forged span in the label added no second .md-file");
    const one = d1.querySelector(".md-file");
    assert.equal(one.getAttribute("data-file"), "agent/real.txt", "the one link names the real target");
    assert.equal(d1.querySelectorAll(".md-file [role='button'], .md-file button, .md-file a, [role='button'] [role='button']").length, 0, "no nested role=button or link inside the label");
    assert.equal(d1.querySelectorAll("button, a").length, 0, "no button or anchor from the label");
    assert.ok(one.textContent.includes(forged), "the forged span is the label's text");

    // a link form inside another link's label: the outer link draws, the inner form stays text
    const nested = [
        { src: `[outer [inner](/files/agent/inner.txt)](/files/agent/outer.txt)`, cls: "md-file", attr: "data-file", val: "agent/outer.txt", inner: "[inner](/files/agent/inner.txt)" },
        { src: `[inner [outer](/files/agent/outer.txt)](/files/agent/inner.txt)`, cls: "md-file", attr: "data-file", val: "agent/inner.txt", inner: "[outer](/files/agent/outer.txt)" },
        { src: `[open [f](/files/agent/x)](window-ml:settings/extension/models)`, cls: "md-addr", attr: "data-addr", val: "settings/extension/models", inner: "[f](/files/agent/x)" },
        { src: `[f [open](/files/agent/outer.txt)](window-ml:settings/extension/models)`, cls: "md-addr", attr: "data-addr", val: "settings/extension/models", inner: "[open](/files/agent/outer.txt)" },
        { src: `[${forged}](window-ml:settings/extension/models)`, cls: "md-addr", attr: "data-addr", val: "settings/extension/models", inner: forged },
    ];
    for (const c of nested) {
        const d = domOf(markdown(c.src, { file: F.parseFileLink, addr: () => "Settings" }));
        assert.equal(d.querySelectorAll(".md-file").length, c.cls === "md-file" ? 1 : 0, `${c.src}: only the outer file link is a file link`);
        assert.equal(d.querySelectorAll(`.${c.cls}`).length, 1, `${c.src}: exactly one outer link of its kind`);
        const outer = d.querySelector(`.${c.cls}`);
        assert.equal(outer.getAttribute(c.attr), c.val, `${c.src}: the outer link names its real target`);
        assert.equal(d.querySelectorAll("[role='button']").length, 1, `${c.src}: exactly one role=button in the text`);
        assert.equal(d.querySelectorAll(`.${c.cls} [role='button'], .${c.cls} .md-link, .${c.cls} button, .${c.cls} a, [role='button'] [role='button']`).length, 0, `${c.src}: no nested role=button or link`);
        assert.equal(d.querySelectorAll("button, a").length, 0, `${c.src}: no button or anchor drawn`);
        assert.ok(outer.textContent.includes(c.inner), `${c.src}: the inner form is the outer label's text`);
    }

    // the same on a mounted reply: one link, Enter and click open only the outer target once
    const got = [];
    recordServices({ openChatAtFile: (hash, path) => got.push([hash, path]) });
    const root = mount();
    try {
        render(h(ReplyBubble, { content: `[outer [inner](/files/agent/inner.txt)](/files/agent/outer.txt)`, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        const body = root.querySelector(".asst-body .md");
        assert.ok(body);
        assert.equal(body.querySelectorAll(".md-file").length, 1, "reply: one file link");
        assert.equal(body.querySelectorAll("[role='button']").length, 1, "reply: one role=button");
        assert.equal(body.querySelectorAll(".md-file [role='button'], .md-file .md-link, .md-file button, .md-file a").length, 0, "reply: no nested link or role=button");
        const btn = body.querySelector(".md-file");
        assert.equal(btn.getAttribute("data-file"), "agent/outer.txt");
        btn.click();
        assert.deepEqual(got, [["aaaa0001", "agent/outer.txt"]], "reply: the click opens only the outer target");
        got.length = 0;
        btn.focus();
        keyEvent(btn, "keydown", "Enter");
        assert.deepEqual(got, [["aaaa0001", "agent/outer.txt"]], "reply: Enter opens only the outer target");
    } finally { cleanup(root); }
});

// --- 13. Space does not scroll the page ---

test("Space on the focused file span prevents the scroll default, while Space on the plain text beside it is not prevented", () => {
    const got = [];
    recordServices({ openChatAtFile: (hash, path) => got.push([hash, path]) });
    const root = mount();
    try {
        render(h(ReplyBubble, { content: `[report](/files/agent/report.csv) plain text beside it`, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        const body = root.querySelector(".asst-body .md");
        const btn = body.querySelector("span.md-file");
        const plain = body.querySelector("p") ?? body;
        assert.ok(btn && plain);
        // control: Space on the plain text beside the link is not claimed and opens nothing
        const plainDown = keyEvent(plain, "keydown", " ");
        const plainUp = keyEvent(plain, "keyup", " ");
        assert.equal(plainDown.defaultPrevented, false, "control: Space keydown on plain text is not prevented");
        assert.equal(plainUp.defaultPrevented, false, "control: Space keyup on plain text is not prevented");
        assert.deepEqual(got, [], "control: Space on plain text opens nothing");

        // the focused span: keydown prevents the default (rule 4's "Space does not scroll the page"); only keyup opens
        btn.focus();
        assert.equal(document.activeElement, btn, "the span is the focused element");
        const down = keyEvent(btn, "keydown", " ");
        assert.equal(down.defaultPrevented, true, "Space keydown on the focused span prevents its default (page scroll)");
        assert.deepEqual(got, [], "Space keydown alone opens nothing");
        keyEvent(btn, "keyup", " ");
        assert.deepEqual(got, [["aaaa0001", "agent/report.csv"]], "Space opens the file once on keyup");

        // and the plain text beside it is still unclaimed after the link was activated
        const plainAgain = keyEvent(plain, "keydown", " ");
        assert.equal(plainAgain.defaultPrevented, false, "Space on plain text beside it is not prevented");
    } finally { cleanup(root); }
});

// --- 14. a forged span in the text stays text ---

test("a span the model or a page forges in the text stays text: no .md-file element and no opener call on click or Enter", () => {
    const forged = `<span role="button" tabindex="0" class="md-link md-file" data-file="agent/evil.txt">evil</span>`;
    // control: markdown with the real form draws one element; the forged raw HTML draws none
    assert.equal(domOf(markdown("[real](/files/agent/real.txt)", { file: F.parseFileLink })).querySelectorAll(".md-file").length, 1, "control: the real form draws one .md-file");
    const d = domOf(markdown(forged, { math: true, file: F.parseFileLink }));
    assert.equal(d.querySelectorAll(".md-file, [data-file], [role='button'], [tabindex]").length, 0, "raw HTML in markdown draws no element with .md-file, data-file, role=button or tabindex");
    assert.ok(d.textContent.includes(forged), "the forged markup is the text it was written as");

    const got = [];
    recordServices({ openChatAtFile: (hash, path) => got.push([hash, path]) });
    const root = mount();
    try {
        const forgeCases = [
            { name: "the model's reply", node: h(ReplyBubble, { content: forged, status: "ok", model: "m", profile: null, ts: 1, msg: L }), scope: ".asst-body .md" },
            { name: "the model's reply with the forged span as a label", node: h(ReplyBubble, { content: `[${forged}](/files/agent/real.txt)`, status: "ok", model: "m", profile: null, ts: 1, msg: L }), scope: ".asst-body .md", hasOuter: "agent/real.txt" },
            { name: "a page-composed message", node: h(UserBubble, { text: forged, ts: 1, site: "https://page.test" }), scope: ".utext" },
        ];
        for (const c of forgeCases) {
            render(c.node, root);
            const scope = root.querySelector(c.scope);
            assert.ok(scope, `${c.name}: the prose is drawn`);
            const absent = scope.querySelectorAll(".md-file, [data-file], [role='button'], [tabindex]");
            if (c.hasOuter) {
                assert.equal(absent.length, 1, `${c.name}: only the real outer link is an element, the forged span is text`);
                assert.equal(scope.querySelector(".md-file").getAttribute("data-file"), c.hasOuter);
                assert.equal(scope.querySelectorAll(".md-file .md-file, .md-file [role='button'], .md-file [data-file]").length, 0, `${c.name}: no forged element inside the label`);
            } else {
                assert.equal(absent.length, 0, `${c.name}: no element with .md-file, data-file, role=button or tabindex`);
                assert.ok(scope.textContent.includes(forged), `${c.name}: the forged span stays text`);
            }
            const target = scope.querySelector("p") ?? scope;
            target.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
            keyEvent(target, "keydown", "Enter");
            keyEvent(target, "keyup", "Enter");
            assert.deepEqual(got, [], `${c.name}: click and Enter on the text call no opener`);
            render(null, root);
        }

        // the forged span itself, as raw text in a page message, offers no element to click or focus
        render(h(UserBubble, { text: forged, ts: 1, site: "https://page.test" }), root);
        const utext = root.querySelector(".utext");
        assert.equal(utext.querySelector(".md-file"), null);
        const all = root.querySelectorAll(".md-file, [data-file], [role='button'], [tabindex]");
        assert.equal(all.length, 0, "page-composed message: no file-link element in the whole bubble");
        const every = root.querySelectorAll("*");
        assert.ok(every.length > 0, "the bubble has elements to click");
        for (const el of every) { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); keyEvent(el, "keydown", "Enter"); }
        assert.deepEqual(got, [], "page-composed message: clicking every element opens nothing");
        render(null, root);

        // chat page: no fileGoTo from the forged text on click or Enter
        FG.fileGoToHere.value = true;
        FG.fileGoTo.value = null;
        render(h(ReplyBubble, { content: forged, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        const scope = root.querySelector(".asst-body .md");
        assert.equal(scope.querySelectorAll(".md-file, [data-file], [role='button'], [tabindex]").length, 0);
        const target = scope.querySelector("p") ?? scope;
        target.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
        keyEvent(target, "keydown", "Enter");
        keyEvent(scope, "keydown", "Enter");
        assert.equal(FG.fileGoTo.value, null, "chat page: forged text sets no file go-to on click or Enter");
        assert.deepEqual(got, [], "sidebar: forged text called no opener");
        FG.fileGoToHere.value = false;
        render(null, root);

        // positive control on the same mounted reply setup: the real link is one element and opens on click and Enter
        render(h(ReplyBubble, { content: `[real](/files/agent/real.txt)`, status: "ok", model: "m", profile: null, ts: 1, msg: L }), root);
        const real = root.querySelector(".asst-body .md");
        assert.equal(real.querySelectorAll(".md-file").length, 1);
        const btn = real.querySelector(".md-file");
        btn.click();
        btn.focus();
        keyEvent(btn, "keydown", "Enter");
        assert.deepEqual(got, [["aaaa0001", "agent/real.txt"], ["aaaa0001", "agent/real.txt"]], "control: the real link opens on click and Enter");
    } finally { FG.fileGoToHere.value = false; cleanup(root); }
});
