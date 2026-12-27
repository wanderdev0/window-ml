// view-embed.test.mjs — the `| view:` embed: the grammar that names a view, the step record that is the only way a view
// is found (and only when its id is the one minted from it), the check again against the cited output, and the whole
// fallback with its one line (docs/spec/PROVENANCE_TEMPLATES.md, "Applying a compiled view", "Compile versus fallback"
// and "State").
import { test } from "node:test";
import assert from "node:assert/strict";

const { splitAnswer, tokenIdsIn, answerWithoutShown } = await import("../src/pointers/answer-tokens.ts");
const { toolToken } = await import("../src/util.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { findViewRecord, ownViews, drawViewEmbed, viewNotInSession, viewPastCap, VIEW_WHY_MAX_CHARS } = await import("../src/view/view-embed.ts");
const { VIEW_EMBEDS_PER_ANSWER } = await import("../src/view/view-node.ts");
const { withoutPageCuts, withoutPageWhy } = await import("../src/event-admission.ts");
const V = { cls: "verbatim" };   // a direct tool call's output: these rows are about the draw, not the class
const { VIEW_DOCS_EXAMPLE } = await import("../src/tools/tool-details.ts");

const RUN = "a1b2c3d4";
const HANDLE_STEP = 2, COMPILE_STEP = 3;
const H = toolToken(RUN, HANDLE_STEP);
const TPL = "({ data }) => <List>{data.hotels.map(h => <Li key={h.name}><Link href={h.url}>{h.name}</Link> {h.price}</Li>)}</List>";
const VALUE = VIEW_DOCS_EXAMPLE.value;

/** The record the run host writes for a compile at `seq`, place `n`. */
const record = (seq, n = 0, template = TPL, handle = `@tool:${H}`) => ({ view: viewId({ runHash: RUN, seq, n }, template, handle), template, handle, n });
const hex = (r) => r.view.slice("@view:".length);
const steps = (...recs) => [{ seq: HANDLE_STEP }, { seq: COMPILE_STEP, views: recs }];

// --- the grammar: which spellings of `| view:` name a view, and which stay prose ---

test("an embed of an output by its id with `| view:<id>` is one token carrying the view; the cast word forms are unchanged", () => {
    const v = hex(record(COMPILE_STEP));
    const segs = splitAnswer(`Hotels:\n\n![the hotels](@tool:${H} | view:${v})\n`);
    const tok = segs.find((s) => s.kind === "token");
    assert.equal(tok.view, v);
    assert.equal(tok.id, H);
    assert.equal(tok.embed, true);
    assert.equal(tok.fmt, undefined);
    assert.equal(splitAnswer(`![v](@tool:${H}:out|view:${v})`).find((s) => s.kind === "token")?.view, v, "the out slot and no spaces");
    assert.equal(splitAnswer(`![v](@tool:${H} | raw)`).find((s) => s.kind === "token")?.fmt, "raw");
});

test("every other spelling of `| view:` is no token: the link form, `:in`, an alias, a bad check character, case, a second cast, no id", () => {
    const v = hex(record(COMPILE_STEP));
    const badCheck = v.slice(0, 6) + (v[6] === "0" ? "1" : "0");
    const forms = [
        `[link](@tool:${H} | view:${v})`,
        `![in](@tool:${H}:in | view:${v})`,
        `![alias](@tool:exec | view:${v})`,
        `![bad](@tool:${H} | view:${badCheck})`,
        `![case](@tool:${H} | VIEW:${v})`,
        `![case](@tool:${H} | View:${v})`,
        `![two](@tool:${H} | view:${v} | raw)`,
        `![none](@tool:${H} | view:)`,
        `![lookalike](@tool:${H} | viеw:${v})`,
    ];
    for (const md of forms) {
        const segs = splitAnswer(md, (n) => n === "exec");
        assert.ok(segs.every((s) => s.kind === "prose"), `stays prose: ${md}`);
        assert.equal(tokenIdsIn(md).size, 0, `names no output: ${md}`);
    }
});

test("`| view:@view:<id>` is the same token as `| view:<id>`, an id or a name; one `@view:` at most, and every other refusal stands", () => {
    const v = hex(record(COMPILE_STEP));
    const badCheck = v.slice(0, 6) + (v[6] === "0" ? "1" : "0");
    const tok = (md) => splitAnswer(md, (n) => n === "exec").filter((s) => s.kind === "token");
    for (const ref of [v, "hotel-list"]) for (const [slot, bar] of [["", " | "], [":out", "|"]]) {
        const plain = tok(`![c](@tool:${H}${slot}${bar}view:${ref})`);
        assert.equal(plain.length, 1, "positive control");
        assert.deepEqual(tok(`![c](@tool:${H}${slot}${bar}view:@view:${ref})`), plain, `${slot}${bar}${ref}`);
    }
    assert.deepEqual([...tokenIdsIn(`![c](@tool:${H} | view:@view:${v})`)], [H], "it names its output for the dedup");
    const refused = [
        `[link](@tool:${H} | view:@view:${v})`,
        `![in](@tool:${H}:in | view:@view:${v})`,
        `![alias](@tool:exec | view:@view:${v})`,
        `![bad](@tool:${H} | view:@view:${badCheck})`,
        `![twice](@tool:${H} | view:@view:@view:${v})`,
        `![tool](@tool:${H} | view:@tool:${v})`,
        `![noview](@tool:${H} | @view:${v})`,
        `![none](@tool:${H} | view:@view:)`,
        `![case](@tool:${H} | view:@VIEW:${v})`,
        `![second](@tool:${H} | view:@view:${v} | raw)`,
        `![bare](@view:@view:${v})`,
        `![mixed](@view:${v} | view:@view:${v})`,
        "`![code](@tool:" + H + " | view:@view:" + v + ")`",
        `[see ![x](@tool:${H} | view:@view:${v}) here](https://example.com)`,
    ];
    for (const md of refused) assert.equal(tok(md).length, 0, `stays prose: ${md}`);
});

test("a view embed inside code is being explained, not drawn", () => {
    const v = hex(record(COMPILE_STEP));
    for (const md of ["`![x](@tool:" + H + " | view:" + v + ")`", "```\n![x](@tool:" + H + " | view:" + v + ")\n```"]) {
        assert.ok(splitAnswer(md).every((s) => s.kind === "prose"), md);
    }
});

// --- the grammar of the bare form `![caption](@view:<id>)`: an embed of a well-formed view id, or prose ---

test("BARE: `![caption](@view:<id>)` is one embed token carrying the view and no output id; it names no output for the dedup", () => {
    const v = hex(record(COMPILE_STEP));
    const segs = splitAnswer(`Hotels:\n\n![the hotels](@view:${v})\n`);
    const tok = segs.find((s) => s.kind === "token");
    assert.deepEqual(tok, { kind: "token", embed: true, label: "the hotels", id: "", slot: "out", view: v, bare: true });
    assert.deepEqual(segs.filter((s) => s.kind === "prose").map((s) => s.text), ["Hotels:\n\n", "\n"]);
    assert.equal(tokenIdsIn(`![x](@view:${v})`).size, 0);
    // Beside the pipe form, both are tokens, in order.
    const both = splitAnswer(`![a](@view:${v}) and ![b](@tool:${H} | view:${v})`).filter((s) => s.kind === "token");
    assert.deepEqual(both.map((t) => [t.bare ?? false, t.id, t.view]), [[true, "", v], [false, H, v]]);
    // The answer-set dedup keeps a bare embed as written.
    assert.equal(answerWithoutShown(`![a](@view:${v})`, `![b](@tool:${H})`, (id) => id), `![a](@view:${v})`);
});

test("BARE: every other spelling stays prose: the link form, a bad check character, a slot, a pipe, the mixed form, case", () => {
    const v = hex(record(COMPILE_STEP));
    const badCheck = v.slice(0, 6) + (v[6] === "0" ? "1" : "0");
    const forms = [
        `[link](@view:${v})`,
        `![bad](@view:${badCheck})`,
        `![slot](@view:${v}:out)`,
        `![pipe](@view:${v} | raw)`,
        `![mixed](@view:${v} | view:${v})`,
        `![case](@VIEW:${v})`,
        `![space](@view: ${v})`,
        `![lookalike](@viеw:${v})`,
    ];
    for (const md of forms) assert.ok(splitAnswer(md).every((s) => s.kind === "prose"), `stays prose: ${md}`);
    // Positive control: the same id in the bare form is a token.
    assert.ok(splitAnswer(`![ok](@view:${v})`).some((s) => s.kind === "token"));
});

test("BARE: inside a code span, a fence or a link's text the form is being mentioned, and stays prose", () => {
    const v = hex(record(COMPILE_STEP));
    for (const md of ["`![x](@view:" + v + ")`", "```\n![x](@view:" + v + ")\n```", `[see ![x](@view:${v}) here](https://example.com)`, `[![x](@view:${v})](https://example.com)`])
        assert.ok(splitAnswer(md).every((s) => s.kind === "prose"), md);
});

// --- two spellings read as the bare form only for a view of this session: `view:<ref>` and `@tool:<view id>` ---

const outputSteps = (...recs) => [{ seq: HANDLE_STEP, step: 1, token: H }, { seq: COMPILE_STEP, step: 2, views: recs }];
const tokensOf = (md, isView) => splitAnswer(md, undefined, undefined, isView).filter((s) => s.kind === "token");

test("OWN VIEW: `view:<name>`, `view:<id>` and `@tool:<view id>` are the bare embed of a view this session has", () => {
    const r = { ...record(COMPILE_STEP), name: "hotels" }, v = hex(r), isView = ownViews(outputSteps(r), RUN);
    for (const [md, ref] of [["![h](view:hotels)", "hotels"], [`![h](view:${v})`, v], [`![h](@tool:${v})`, v], [`![h](@tool:${v}:out)`, v]])
        assert.deepEqual(tokensOf(md, isView), [{ kind: "token", embed: true, label: "h", id: "", slot: "out", view: ref, bare: true }], md);
    // The output's own id is still the output.
    assert.deepEqual(tokensOf(`![h](@tool:${H})`, isView).map((t) => [t.id, t.view]), [[H, undefined]]);
});

test("OWN VIEW: without a view of this session by that name or id, each spelling is what it was", () => {
    const r = { ...record(COMPILE_STEP), name: "hotels" }, v = hex(r);
    const theirs = hex({ view: viewId({ runHash: "ffffffff", seq: COMPILE_STEP, n: 0 }, TPL, `@tool:${H}`) });
    const gates = { "no gate": undefined, "no views": ownViews(outputSteps(), RUN), "another run": ownViews(outputSteps(r), "ffffffff"), "compiled after the message": ownViews(outputSteps(r), RUN, 1) };
    for (const [why, isView] of Object.entries(gates)) assert.deepEqual(tokensOf("![h](view:hotels)", isView), [], why);
    const own = ownViews(outputSteps(r), RUN);
    for (const md of ["![h](view:other)", `![h](view:${theirs})`, "![h](view:)"]) assert.deepEqual(tokensOf(md, own), [], md);
    assert.deepEqual(tokensOf(`![h](@tool:${theirs})`, own).map((t) => [t.id, t.bare]), [[theirs, undefined]], "an unknown id stays an unresolved output");
    // An output that has the id is the output, whatever view has it too.
    assert.deepEqual(tokensOf(`![h](@tool:${v})`, ownViews([...outputSteps(r), { seq: 9, token: v }], RUN)).map((t) => [t.id, t.bare]), [[v, undefined]]);
});

test("OWN VIEW: only an embed with nothing after the reference: a link, `:in`, a cast, a second view, prose, code and a mention are not read so", () => {
    const r = { ...record(COMPILE_STEP), name: "hotels" }, v = hex(r), isView = ownViews(outputSteps(r), RUN);
    const forms = ["[h](view:hotels)", "![h](view:hotels:out)", "![h](view:hotels | raw)", "![h](VIEW:hotels)", "view:hotels", "(view:hotels)", "`![h](view:hotels)`", "```\n![h](view:hotels)\n```",
        "[see ![h](view:hotels) here](https://example.com)", `[h](@tool:${v})`, `![h](@tool:${v}:in)`, `![h](@tool:${v} | raw)`, `![h](@tool:${v} | view:hotels)`, "`![h](@tool:" + v + ")`"];
    for (const md of forms) assert.ok(tokensOf(md, isView).every((t) => !t.bare), md);
    assert.equal(tokenIdsIn("![h](view:hotels)").size, 0, "it names no output");
});

// --- finding the view: the step's record, and only when the id is what it mints ---

test("the view is found from a step's record when its id is the one minted from the run, the seq, the place, the template and the handle", () => {
    const r = record(COMPILE_STEP);
    assert.deepEqual(findViewRecord(steps(r), RUN, hex(r)), r);
});

test("RECOMPUTE IS THE AUTHORITY: a record whose id is not the one it mints finds nothing", () => {
    const r = record(COMPILE_STEP);
    const other = record(COMPILE_STEP, 0, "({ data }) => <Text>{data.name}</Text>");
    // The id of one compile, carried on a record holding another template: the drawn template would not be the compiled one.
    assert.equal(findViewRecord(steps({ ...other, view: r.view }), RUN, hex(r)), null);
    // The right record on another step, at another place, in another run.
    assert.equal(findViewRecord([{ seq: COMPILE_STEP + 1, views: [r] }], RUN, hex(r)), null);
    assert.equal(findViewRecord(steps({ ...r, n: 1 }), RUN, hex(r)), null);
    assert.equal(findViewRecord(steps(r), "ffffffff", hex(r)), null);
    // No seq, no record, a malformed record.
    assert.equal(findViewRecord([{ views: [r] }], RUN, hex(r)), null);
    assert.equal(findViewRecord([{ seq: COMPILE_STEP }], RUN, hex(r)), null);
    assert.equal(findViewRecord([{ seq: COMPILE_STEP, views: [{ ...r, template: 7 }] }], RUN, hex(r)), null);
});

test("an id no step recorded (a forged one, a step saved before the record existed) is not in this session", () => {
    const r = record(COMPILE_STEP);
    assert.equal(findViewRecord([{ seq: HANDLE_STEP }, { seq: COMPILE_STEP, tool: "compile_view", result: `compiled ${r.view} for @tool:${H}` }], RUN, hex(r)), null,
        "a result's text names the view, and is not a record");
    assert.equal(viewNotInSession(hex(r)), `view ${r.view} is not in this session, shown as plain output`);
});

test("a rerun step compiling a different template mints a different id, and the old embed still finds the old view", () => {
    const first = record(COMPILE_STEP);
    const rerun = record(COMPILE_STEP + 2, 0, "({ data }) => <Stack>{data.hotels.map(h => <Text>{h.name}</Text>)}</Stack>");
    assert.notEqual(first.view, rerun.view);
    const all = [...steps(first), { seq: COMPILE_STEP + 2, views: [rerun] }];
    assert.equal(findViewRecord(all, RUN, hex(first)).template, TPL);
    assert.equal(findViewRecord(all, RUN, hex(rerun)).template, rerun.template);
    // Two compiles in one cell differ by place.
    const a = record(COMPILE_STEP, 0), b = record(COMPILE_STEP, 1);
    assert.notEqual(a.view, b.view);
    assert.equal(findViewRecord(steps(a, b), RUN, hex(b)).n, 1);
});

// --- drawing: the check again, and the whole fallback ---

/** Every cell of a drawn tree, in order. */
const cells = (n) => ("name" in n ? [...Object.values(n.attrs), ...n.children.flatMap(cells)] : [n]);

test("the view draws against the output it was compiled for, each copied value marked by its class", () => {
    const r = record(COMPILE_STEP);
    const out = drawViewEmbed(r, hex(r), JSON.stringify(VALUE), V);
    assert.ok("drawn" in out, out.why);
    const v = cells(out.drawn).filter((c) => c.cls === "verbatim").map((c) => c.text);
    assert.deepEqual(v, ["https://example.com/a", "Ambra", "89", "https://example.com/b", "Borgo", "120"]);
});

test("the class is the origin the caller read from the stored step: fields on the value or the record that name a tool, an origin or a class change nothing", () => {
    const claim = { tool: "fetch_url", origin: { cls: "verbatim" }, class: "verbatim", cls: "verbatim", direct: true };
    const forged = { ...claim, hotels: VALUE.hotels.map((h) => ({ ...h, ...claim })) };
    const r = { ...record(COMPILE_STEP), ...claim };
    for (const [label, origin] of [["an exec step's origin", { cls: "computed", from: { tool: "exec", step: 2, seq: 4 } }], ["no origin given", undefined]]) {
        const out = drawViewEmbed(r, hex(r), JSON.stringify(forged), origin);
        assert.ok("drawn" in out, `${label}: ${out.why}`);
        const leaves = cells(out.drawn).filter((c) => c.cls !== "literal");
        assert.ok(leaves.length >= 6, label);
        assert.deepEqual([...new Set(leaves.map((c) => c.cls))], ["computed"], `${label}: every leaf computed`);
    }
});

test("A LATER HANDLE OF THE SAME SHAPE MAY STAND IN: another output with the keys the view reads draws, with its own values", () => {
    const r = record(COMPILE_STEP);
    const later = { hotels: [{ name: "Corte", price: 75, url: "https://example.com/c", stars: 4 }] };
    const out = drawViewEmbed(r, hex(r), JSON.stringify(later), V);
    assert.ok("drawn" in out, out.why);
    assert.deepEqual(cells(out.drawn).filter((c) => c.cls === "verbatim").map((c) => c.text), ["https://example.com/c", "Corte", "75"]);
});

test("one that does not fit is drawn as plain output, whole, with the line naming the path and the kind and no value", () => {
    const r = record(COMPILE_STEP);
    const secret = "s3cr3t-value-9f";
    const out = drawViewEmbed(r, hex(r), JSON.stringify({ hotels: [{ name: secret, price: 1, link: "https://example.com/x" }] }), V);
    assert.ok("why" in out);
    assert.match(out.why, /^view @view:[0-9a-f]{7} does not fit this output \(.*url.*\), shown as plain output$/s);
    assert.ok(!out.why.includes(secret) && !out.why.includes("example.com/x"), out.why);
    assert.ok(!("drawn" in out));
});

test("a later value whose link slot is no http(s) URL does not fit: javascript:, data:, a relative path", () => {
    const r = record(COMPILE_STEP);
    for (const url of ["javascript:alert(1)", "data:text/html,<b>x</b>", "/rel/path", "JAVASCRIPT:alert(1)"]) {
        const out = drawViewEmbed(r, hex(r), JSON.stringify({ hotels: [{ name: "n", price: 1, url }] }), V);
        assert.ok("why" in out, url);
        assert.ok(!out.why.includes(url), out.why);
    }
});

test("a saved copy that is cut or is not one JSON value is drawn as plain output", () => {
    const r = record(COMPILE_STEP);
    const whole = JSON.stringify(VALUE);
    for (const text of [whole.slice(0, whole.length - 5), `${whole}\n[stored: 1,204 more characters]`, "", undefined]) {
        const out = drawViewEmbed(r, hex(r), text, V);
        assert.equal(out.why, `this output's saved copy is not one whole JSON value, so view ${r.view} is shown as plain output`);
    }
});

test("the line quotes at most VIEW_WHY_MAX_CHARS of a check error, so a value's long hostile key names stay bounded", () => {
    const r = record(COMPILE_STEP);
    const keys = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`${"k".repeat(60)}${i}<b>`, 1]));
    const out = drawViewEmbed(r, hex(r), JSON.stringify({ hotels: [keys] }), V);
    assert.ok("why" in out);
    const quoted = out.why.slice(out.why.indexOf("(") + 1, out.why.lastIndexOf(")"));
    assert.ok(quoted.length <= VIEW_WHY_MAX_CHARS + 1, `${quoted.length}`);
});

test("THE CAP'S EDGE: a check error of exactly VIEW_WHY_MAX_CHARS is quoted whole, one of VIEW_WHY_MAX_CHARS + 1 is cut there", () => {
    // `data.a` is a number, so the error names the key the template reads, as written: its length sets the error's.
    const error = (k) => `L1:22 data.a is a number; it has no key "${k}"`;
    const quotedFor = (len) => {
        const k = "k".repeat(len - error("").length);
        assert.equal(error(k).length, len);
        const template = `({ data }) => <Text>{data.a.${k}}</Text>`;
        const r = record(COMPILE_STEP, 0, template);
        const out = drawViewEmbed(r, hex(r), JSON.stringify({ a: 5 }), V);
        assert.ok("why" in out);
        return { full: error(k), quoted: out.why.slice(out.why.indexOf("(") + 1, out.why.lastIndexOf(")")) };
    };
    const at = quotedFor(VIEW_WHY_MAX_CHARS);
    assert.equal(at.quoted, at.full, "at the cap the error is whole");
    const past = quotedFor(VIEW_WHY_MAX_CHARS + 1);
    assert.equal(past.quoted, `${past.full.slice(0, VIEW_WHY_MAX_CHARS)}…`, "one past the cap it is cut at the cap");
});

test("a template this version no longer compiles is drawn as plain output", () => {
    const bad = { ...record(COMPILE_STEP, 0, "({ data }) => <Marquee>{data.name}</Marquee>") };
    const out = drawViewEmbed(bad, hex(bad), JSON.stringify({ name: "x" }), V);
    assert.equal(out.why, `view ${bad.view} does not compile in this version, shown as plain output`);
});

// --- upgrade: a record an older build compiled with Image ---

test("UPGRADE: a view record an older build compiled with Image (before Image left the language) draws as plain output with the line, and loads nothing", () => {
    // The record as the build at cbb5d32e wrote it: that build admitted Image, so compile_view or ml.view.compile minted
    // this record for this template. This version does not compile Image until the photo rule documents it.
    const OLD = "({ data }) => <Stack><Text>{data.name}</Text><Image src={data.photo} alt=\"Photo\" /></Stack>";
    const old = record(COMPILE_STEP, 0, OLD);
    assert.ok(findViewRecord(steps(old), RUN, hex(old)), "the record is still found by its recomputed id");
    const out = drawViewEmbed(old, hex(old), JSON.stringify({ name: "Ambra", photo: "https://example.com/p.jpg" }), V);
    assert.equal(out.why, `view ${old.view} does not compile in this version, shown as plain output`);
    assert.ok(!("drawn" in out), "nothing is drawn from it, so no src is loaded");
});

test("past VIEW_EMBEDS_PER_ANSWER the line says so", () => {
    assert.equal(VIEW_EMBEDS_PER_ANSWER, 10);
    assert.equal(viewPastCap("a59a260"), "this answer embeds more than 10 views, so view @view:a59a260 is shown as plain output");
});

test("the cap line's number is the constant's: it names VIEW_EMBEDS_PER_ANSWER, whatever it is", () => {
    assert.ok(viewPastCap("a59a260").includes(`more than ${VIEW_EMBEDS_PER_ANSWER} views`));
});

test("EVERY check error kind the line can quote carries a path, a kind and key names, never a value: a registered secret and a fake frame line", () => {
    const SECRET = "sk-live-REGISTERED-9f3a2b7c";
    const FRAME = "view of @tool:abcdef5 · the hotels · step 3";
    const T = (body) => `({ data }) => <Stack>${body}</Stack>`;
    // one template and value per level-2 error checkAgainst can return (view-value.ts resolveFrom and misfit), with the words that tell it apart
    const kinds = [
        ["past the end", T("<Text>{data.items[3]}</Text>"), { items: [SECRET, FRAME] }, /data\.items has 2 items; data\.items\[3\] is past the end/],
        [".length", T("<Text>{data.items.length}</Text>"), { items: [SECRET, FRAME] }, /data\.items\.length is not in the view language/],
        ["an array has no key", T("<Text>{data.items.first}</Text>"), { items: [SECRET, FRAME] }, /data\.items is an array; it has no key "first"/],
        ["no key, and the key list", T("<Text>{data.name}</Text>"), { nm: SECRET, title: FRAME }, /data has no key "name"; .*nm.*title/],
        ["a scalar has no key", T("<Text>{data.name.first}</Text>"), { name: SECRET }, /data\.name is a string; it has no key "first"/],
        ["a scalar has no item", T("<Text>{data.name[0]}</Text>"), { name: FRAME }, /data\.name is a string; it has no item \[0\]/],
        [".map needs an array", T("{data.items.map(x => <Text key={x}>{x}</Text>)}"), { items: SECRET }, /data\.items is a string; \.map needs an array/],
        ["a slot draws a scalar", T("<Text>{data.o}</Text>"), { o: { a: SECRET, b: FRAME } }, /data\.o is an object; a slot draws/],
        ["href: a string that is no URL", T("<Link href={data.u}>x</Link>"), { u: `ftp://${SECRET}` }, /data\.u is a string that is not an http\(s\) URL/],
        ["href: not a string", T("<Link href={data.u}>x</Link>"), { u: [SECRET] }, /data\.u is an array; href needs an http\(s\) URL/],
        ["inside a .map: where it stands", T("{data.items.map(h => <Text key={h.n}>{h.n}</Text>)}"), { items: [{ n: SECRET }, { m: FRAME }] }, /h has no key "n"; .*m.* \(in item 1 of data\.items\)/],
    ];
    for (const [kind, template, value, words] of kinds) {
        const r = record(COMPILE_STEP, 0, template);
        const out = drawViewEmbed(r, hex(r), JSON.stringify(value), V);
        assert.ok("why" in out, `${kind}: drew`);
        assert.match(out.why, /^view @view:[0-9a-f]{7} does not fit this output \(.*\), shown as plain output$/s, kind);
        assert.match(out.why, words, `${kind}: ${out.why}`);
        for (const v of [SECRET, FRAME, "REGISTERED", "view of", "·"]) assert.ok(!out.why.includes(v), `${kind} carries ${v}: ${out.why}`);
    }
});

// --- admission: only the worker's run host writes the record ---

test("a page's step event loses its `views`, on the worker's admission and the in-page shell's", () => {
    const r = record(COMPILE_STEP);
    const ev = { kind: "agent-step", step: 3, seq: COMPILE_STEP, tool: "exec", result: "ok", views: [r] };
    assert.equal("views" in withoutPageWhy(ev), false);
    assert.equal("views" in withoutPageCuts(ev), false);
    assert.equal(withoutPageCuts(ev).result, "ok");
    assert.deepEqual(ev.views, [r], "the event itself is untouched");
});

// --- the export: the JSON export carries the record as saved ---

test("the JSON export carries a step's views as recorded, and no `views` key on a step that compiled none", async () => {
    await import("./stub-css.mjs");
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const r = record(COMPILE_STEP);
    const base = { hash: RUN, model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "done", config: { system: "s", tools: [] }, turns: [], task: "t" };
    const step = { step: 1, seq: COMPILE_STEP, tool: "compile_view", arguments: { template: TPL, tokens: [`@tool:${H}`] }, result: `compiled ${r.view} for @tool:${H}`, approval: "readonly" };
    const out = sessionToJson({ ...base, steps: [{ ...step, views: [r] }] });
    assert.deepEqual(JSON.parse(JSON.stringify(out)).session.steps[0].views, [r]);
    assert.doesNotMatch(JSON.stringify(sessionToJson({ ...base, steps: [step] })), /"views"/);
});

test("the JSON export of an exec step whose view draws from its Out copy keeps the result the model read, the cut", async () => {
    await import("./stub-css.mjs");
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { clipOut } = await import("../src/dom/dom.ts");
    const value = JSON.stringify({ hotels: Array.from({ length: 12 }, (_, i) => ({ name: `Hotel ${i}`, price: i, url: `https://example.com/${i}` })) });
    const cut = clipOut(value, 500);
    const r = record(COMPILE_STEP);
    const base = { hash: RUN, model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "done", config: { system: "s", tools: [] }, turns: [], task: "t" };
    const steps = [{ step: 1, seq: HANDLE_STEP, tool: "exec", token: H, result: cut, renderOut: { type: "exec-out", value, valueSeen: 500 } }, { step: 2, seq: COMPILE_STEP, tool: "compile_view", result: "compiled", views: [r] }];
    const out = JSON.parse(JSON.stringify(sessionToJson({ ...base, steps, answer: `![h](@view:${hex(r)})` })));
    assert.ok(value.length > 500 && cut.length < value.length);
    assert.equal(out.session.steps[0].result, cut, "the model's copy, unchanged");
});

test("a fetch_url step carrying viewCopy exports its header-prefixed `result` byte for byte in both exports, and neither writes the view copy", async () => {
    await import("./stub-css.mjs");
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const body = JSON.stringify(VALUE, null, 2);
    const result = `Fetched https://data.example/hotels.json — HTTP 200, type: json.\n\n${body}`;
    const r = record(COMPILE_STEP);
    const base = { hash: RUN, model: "m", tag: "session", kind: "agent", createdTs: 1, lastTs: 2, status: "done", config: { system: "s", tools: [] }, turns: [], task: "t" };
    const steps = [{ step: 1, seq: HANDLE_STEP, tool: "fetch_url", token: H, result, textKind: "json", viewCopy: body }, { step: 2, seq: COMPILE_STEP, tool: "compile_view", result: "compiled", views: [r] }];
    const json = JSON.parse(JSON.stringify(sessionToJson({ ...base, steps, answer: `![h](@tool:${H} | view:${hex(r)})` })));
    assert.equal(json.session.steps[0].result, result, "run.json: the result as the model read it");
    assert.equal("viewCopy" in json.session.steps[0], false, "run.json does not carry the view copy");
    assert.equal("viewCopyChars" in json.session.steps[0], false);
    const { md } = serializeSession({ ...base, steps, summary: `![h](@tool:${H} | view:${hex(r)})` });
    assert.ok(md.includes("Fetched https://data.example/hotels.json — HTTP 200, type: json."), "the Markdown export keeps the head of the result");
    assert.ok(md.includes(body.split("\n").slice(0, 3).join("\n")), "…and the body");
});

test("the Markdown export draws a bare `@view:` embed as the output its record names, and says so for an id the run did not mint", async () => {
    await import("./stub-css.mjs");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const r = record(COMPILE_STEP);
    const forged = toolToken("forged", 3);
    const base = { hash: RUN, model: "m", tag: "session", kind: "agent", createdTs: 1, lastTs: 2, status: "done", config: { system: "s", tools: [] }, turns: [], task: "t" };
    const steps = [{ step: 1, seq: HANDLE_STEP, tool: "fetch_url", token: H, result: JSON.stringify(VALUE) }, { step: 2, seq: COMPILE_STEP, tool: "compile_view", result: "compiled", views: [r] }];
    const { md } = serializeSession({ ...base, steps, summary: `Here:\n\n![h](@view:${hex(r)})\n\n![f](@view:${forged})` });
    assert.match(md, /Ambra/, "the record's output is exported");
    assert.ok(md.includes(`⟨${viewNotInSession(forged)}⟩`), "the forged id is named as not in this session");
    assert.ok(!md.includes("⟨unresolved @tool:⟩"), "no empty unresolved citation");
    // The other two spellings of a view of this session export the same.
    const named = [steps[0], { ...steps[1], views: [{ ...r, name: "hotels" }] }];
    for (const ref of ["view:hotels", `@tool:${hex(r)}`]) {
        const out = serializeSession({ ...base, steps: named, summary: `Here:\n\n![h](${ref})` }).md;
        assert.match(out.slice(out.indexOf("Here:")), /Ambra/, ref);
        assert.ok(!out.includes("⟨unresolved"), ref);
        // The Result section under the answer reads them too.
        const under = serializeSession({ ...base, steps: named, summary: "Done.", answer: `![h](${ref})` }).md;
        assert.match(under.split(/^#+ Result$/m)[1] ?? "", /Ambra/, `Result: ${ref}`);
    }
    // A session keyed `runtime:hash`: the record is found under the run's own hash, the part after the last colon.
    const prefixed = serializeSession({ ...base, hash: `local:${RUN}`, steps, summary: `Here:\n\n![h](@view:${hex(r)})` }).md;
    assert.match(prefixed, /Ambra/, "the record's output is exported under a prefixed session key");
    assert.ok(!prefixed.includes("is not in this session"));
});
