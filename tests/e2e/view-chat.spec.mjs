// view-chat.spec.mjs — a scripted model using compiled views (docs/spec/PROVENANCE_TEMPLATES.md) in the real extension: it
// fetches data, compiles a template by tool or from a script, and embeds the view in its answer. What a person is asked,
// what the model reads back and what the chat page draws are each read where they really appear.
import { test, expect } from "./fake-log-fixture.mjs";
import { createServer } from "node:http";
import { launchExtension, configureExtension } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

test.describe.configure({ mode: "default" });

// What the model is told when a script writes its template as JSX outside a string.
const TEMPLATE_AS_STRING_NOTE = "(ml.view.compile: the unquoted JSX template was read as a string. Pass the template as a string.)";
const HOTELS = { city: "Porto", hotels: [{ name: "Ambra", price: 89, url: "https://example.com/ambra" }, { name: "Borgo", price: 120, url: "https://example.com/borgo" }] };
const LIST = "({ data }) => <List>{data.hotels.map(h => <Li><Link href={h.url}>{h.name}</Link> from {h.price}</Li>)}</List>";

let ext, fake, data, site, chat, errors;

test.beforeAll(async () => {
    fake = await startFakeLlm({ model: "fake-model" });
    const bodies = { "/start": ["text/html", "<!doctype html><title>start</title><p>start page</p>"], "/hotels.json": ["application/json", JSON.stringify(HOTELS)], "/stock.csv": ["text/csv", "fruit,qty\napples,3\npears,5\n"] };
    const srv = createServer((req, res) => {
        const hit = bodies[req.url || ""];
        res.writeHead(hit ? 200 : 404, { "content-type": hit?.[0] ?? "text/plain" });
        res.end(hit?.[1] ?? "no");
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    data = { url: `http://127.0.0.1:${srv.address().port}`, stop: () => new Promise((r) => srv.close(r)) };
    ext = await launchExtension();
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "off", autoApproveReadonly: true });
});
test.afterAll(async () => { await ext?.close(); await fake?.stop(); await data?.stop(); });

test.beforeEach(async () => {
    // The tab a run started from the chat page works on.
    site = await ext.context.newPage();
    await site.goto(`${data.url}/start`);
    chat = await ext.context.newPage();
    errors = [];
    chat.on("pageerror", (e) => errors.push(e.message));
    await chat.goto(`chrome-extension://${ext.extensionId}/chat.html`);
    await chat.locator(".chat").waitFor();
});
test.afterEach(async () => { await chat?.close(); await site?.close(); expect(errors, "no page errors").toEqual([]); });

/** The tool results in a request's conversation, in order, as the model reads them. */
const resultsIn = (req) => req.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
/** The first `@tool:` id a result names. */
const idIn = (text) => /@tool:([0-9a-z]+)/.exec(text)?.[1] ?? "no-id";
const fetchStep = (path) => ({ tool: "fetch_url", args: { url: `${data.url}${path}`, expect_ms: 5000, token: true } });

/**
 * Send `task` from the chat page (its start box, or the open session's composer) and answer it with `steps`, pressing
 * the Approve button of every card.
 * @returns {Promise<{ results: string[], asked: string[] }>} what the model read back from every call of the session,
 *   and the question of each card raised
 */
async function say(task, steps) {
    const before = fake.calls().length, asked = [];
    fake.setScript(steps);
    const starting = !/#\/s\//.test(chat.url());
    const box = chat.locator(starting ? ".chat-start-box textarea" : ".composer .cinput");
    await box.fill(task);
    // The start box ignores Enter until the runtime's models and target have arrived.
    if (starting) await expect(chat.getByRole("button", { name: "Start the run" })).toBeEnabled();
    await box.press("Enter");
    await expect(chat).toHaveURL(/#\/s\/local%3A/);
    const card = chat.locator(".astep-approve:not(.closing)");
    await expect.poll(async () => {
        if (await card.count()) {
            asked.push(await card.first().locator(".action-sentence").innerText());
            await card.first().getByRole("button", { name: /^Approve/ }).click();
            await expect(card).toHaveCount(0);
        }
        return fake.calls().length - before;
    }, { message: "the run reached its last scripted turn" }).toBe(steps.length);
    return { results: resultsIn(fake.calls().at(-1)), asked };
}

const answers = () => chat.locator(".answer-rendered");
const hrefs = (view) => view.locator("a.view-link").evaluateAll((a) => a.map((e) => e.getAttribute("href")));
/** A compile_view step over the newest output a result names. */
const compileStep = (template, name) => (req) => ({ tool: "compile_view", args: { template, tokens: [`@tool:${idIn(resultsIn(req).findLast((t) => /@tool:/.test(t) && !/^compiled /.test(t)))}`], name } });
const HOTEL_VALUES = ["Ambra", "89", "Borgo", "120"];
const HOTEL_LINKS = ["https://example.com/ambra", "https://example.com/borgo"];

/** One drawn view shows both hotels, their names and prices marked as copied, linked, under a line naming the output. */
async function expectHotels(view, outputId) {
    await expect(view.locator(".view-list > li")).toHaveText(["Ambra from 89", "Borgo from 120"]);
    await expect(view.locator(".view-v")).toHaveText(HOTEL_VALUES);
    await expect(view.locator(".view-c")).toHaveCount(0);
    expect(await hrefs(view)).toEqual(HOTEL_LINKS);
    await expect(view.locator(".view-frame")).toHaveText(`view of @tool:${outputId} · fetch_url · step 1`);
}

// --- a view made with the tool ---

test("compile_view: the model embeds the view by its name and by its id, each draws the fetched values, and compiling asks nobody", async () => {
    let view = "", output = "";
    const r = await say("List the hotels", [
        fetchStep("/hotels.json"),
        compileStep(LIST, "hotels"),
        (req) => {
            [, view, output] = /^compiled @view:([0-9a-z]+) for @tool:([0-9a-z]+)/.exec(resultsIn(req).at(-1)) ?? [];
            return { content: `By name:\n\n![Hotels](@view:hotels)\n\nBy id:\n\n![Hotels](@view:${view})` };
        },
    ]);
    expect(r.asked).toEqual([]);
    expect(r.results[1].split("\n").slice(0, 2)).toEqual([`compiled @view:${view} for @tool:${idIn(r.results[0])}`, "name hotels, embed it with ![caption](@view:hotels)"]);
    const views = answers().locator(".view-drawn");
    await expect(views).toHaveCount(2);
    await expectHotels(views.nth(0), output);
    await expectHotels(views.nth(1), output);
    await expect(answers().locator(".view-fallback")).toHaveCount(0);
});

// --- a view made from a script ---

test("ml.view.compile in a script, its template written as bare JSX: it compiles, the view draws, and the model is told it was read as a string", async () => {
    const r = await say("List the hotels from a script", [
        fetchStep("/hotels.json"),
        (req) => ({ tool: "exec", args: { js: `const v = await ml.view.compile(${LIST}, "@tool:${idIn(resultsIn(req).at(-1))}", { name: "hotels" });\nreturn v;` } }),
        { content: "![Hotels](@view:hotels)" },
    ]);
    // Today this script raises one exec card. A change that lets it run without asking makes this list empty.
    expect(r.asked).toEqual(["Agent wants to run the JavaScript on the page."]);

    expect(r.results[1]).toMatch(/"view":\s*"@view:[0-9a-z]+"/);
    expect(r.results[1].split(TEMPLATE_AS_STRING_NOTE), "the note, once").toHaveLength(2);
    const views = answers().locator(".view-drawn");
    await expect(views).toHaveCount(1);
    await expectHotels(views, idIn(r.results[0]));
});

// --- what a view can be drawn over ---

test("a CSV output: the view maps over its rows and draws each value as copied", async () => {
    const r = await say("Show the stock", [
        fetchStep("/stock.csv"),
        compileStep("({ data }) => <List>{data.rows.map(r => <Li>{r.fruit}: {r.qty}</Li>)}</List>", "stock"),
        { content: "![Stock](@view:stock)" },
    ]);
    expect(r.asked).toEqual([]);
    const view = answers().locator(".view-drawn");
    await expect(view.locator(".view-list > li")).toHaveText(["apples: 3", "pears: 5"]);
    await expect(view.locator(".view-v")).toHaveText(["apples", "3", "pears", "5"]);
    await expect(view.locator(".view-c")).toHaveCount(0);
});

test("a value an exec made is drawn as computed, never as copied, and its tip says the run's code made it", async () => {
    await say("Add up the prices", [
        { tool: "exec", args: { js: "return { total: 89 + 120 };", token: true } },
        compileStep("({ data }) => <Text>Total: {data.total}</Text>", "total"),
        { content: "![Total](@view:total)" },
    ]);
    const view = answers().locator(".view-drawn");
    await expect(view.locator(".view-text")).toHaveText("Total: 209");
    await expect(view.locator(".view-c")).toHaveText(["209"]);
    await expect(view.locator(".view-v")).toHaveCount(0);
    await view.locator(".view-c").hover();
    const tip = chat.locator(".view-computed-tip");
    await expect(tip).toContainText("Made by the run's code, not copied from a tool output");
    await expect(tip.locator(".view-computed-code")).toHaveText("return { total: 89 + 120 };");
});

// --- mistakes ---

test("a template naming a missing field is refused with the fields there are, records no view, and the corrected one draws", async () => {
    const first = await say("List them, with a mistake", [
        fetchStep("/hotels.json"),
        compileStep(LIST.replace("h.price", "h.cost"), "hotels"),
        { content: "![Hotels](@view:hotels)" },
    ]);
    expect(first.results[1]).toMatch(/^not compiled, 1 error\nL1:\d+ h has no key "cost"; keys: name, price, url \(in item 0 of data\.hotels\)$/);
    await expect(answers().locator(".view-fallback")).toHaveText("view @view:hotels is not in this session, shown as plain output");
    await expect(answers().locator(".view-drawn")).toHaveCount(0);

    const second = await say("Now correct it", [
        compileStep(LIST, "hotels"),
        { content: "![Hotels](@view:hotels)\n\n![Rooms](@view:rooms)" },
    ]);
    expect(second.results.at(-1)).toMatch(/^compiled @view:/);
    const later = answers().nth(1);
    await expect(later.locator(".view-drawn")).toHaveCount(1);
    await expectHotels(later.locator(".view-drawn"), idIn(first.results[0]));
    // A name no view has draws only the line saying so.
    await expect(later.locator(".view-fallback")).toHaveText("view @view:rooms is not in this session, shown as plain output");
    // The answer given before the view existed does not pick it up.
    await expect(answers().nth(0).locator(".view-drawn")).toHaveCount(0);
});

// --- a view that is kept ---

test("after the chat page is reloaded, a session's answer draws the same view", async () => {
    const r = await say("List the hotels to keep", [
        fetchStep("/hotels.json"),
        compileStep(LIST, "hotels"),
        { content: "![Hotels](@view:hotels)" },
    ]);
    const view = answers().locator(".view-drawn");
    await expectHotels(view, idIn(r.results[0]));
    const drawn = await view.innerText();
    await chat.reload();
    await expectHotels(view, idIn(r.results[0]));
    expect(await view.innerText()).toBe(drawn);
});

test("a later view under the same name draws in the later answer, and the earlier answer keeps its own", async () => {
    await say("List the hotels first", [
        fetchStep("/hotels.json"),
        compileStep(LIST, "hotels"),
        { content: "![Hotels](@view:hotels)" },
    ]);
    await say("Now only the prices", [
        compileStep("({ data }) => <List>{data.hotels.map(h => <Li>{h.price}</Li>)}</List>", "hotels"),
        { content: "![Prices](@view:hotels)" },
    ]);
    const both = async () => {
        await expect(answers().nth(0).locator(".view-v")).toHaveText(HOTEL_VALUES);
        await expect(answers().nth(1).locator(".view-v")).toHaveText(["89", "120"]);
    };
    await both();
    await chat.reload();
    await both();
});
