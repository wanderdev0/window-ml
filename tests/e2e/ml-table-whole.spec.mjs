// ml-table-whole.spec.mjs — ml.table gives code the WHOLE table or refuses, never a part of it, from Python and from exec.

import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { launchExtension, configureExtension, waitForMl, approveGates } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

// One browser and one server for every row; each row is its own run.
test.describe.configure({ mode: "default" });

/** What a refusal has to say to count: an unrelated failure (a denied gate, a timeout, a boot error, a URL that is not
 *  in the fetch cache) is not one. TEMPORARY: the final refusal sentence replaces this pattern. */
const NOT_READ_WHOLE = /not read whole/i;

const SMALL = 50, LONG = 12_340, WIDE = 250, CSV_ROWS = 200_100, FAT_ROWS = 100_000;
const range = (n) => Array.from({ length: n }, (_, i) => i);
const tr = (cells, tag = "td") => `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
const table = (id, head, rows) => `<table id="${id}"><thead>${tr(head, "th")}</thead><tbody>${rows.map((r) => tr(r)).join("")}</tbody></table>`;
const HTML = `<!doctype html><title>Tables</title>
${table("small", ["id", "v"], range(SMALL).map((i) => [i, i % 7]))}
${table("long", ["id", "v"], range(LONG).map((i) => [i, i % 7]))}
${table("wide", range(WIDE).map((i) => "c" + i), range(3).map((r) => range(WIDE).map((i) => i + r)))}`;
const CSV = {
    "/rows.csv": ["id,v", ...range(CSV_ROWS).map((i) => `${i},${i % 7}`)].join("\n"),
    // About 10 MB.
    "/fat.csv": ["id,v,text", ...range(FAT_ROWS).map((i) => `${i},${i % 7},${"x".repeat(90)}`)].join("\n"),
};

let srv, fake, ext, url, stops = [];

test.beforeAll(async () => {
    srv = http.createServer((q, r) => {
        const csv = CSV[q.url];
        r.writeHead(200, { "content-type": csv ? "text/csv" : "text/html" });
        r.end(csv ?? HTML);
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${srv.address().port}/`;
    fake = await startFakeLlm({ model: "fake-model" });
    ext = await launchExtension();
    stops = ["python_exec", "exec", "fetch_url"].map((tool) => approveGates(ext, tool));
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
});

test.afterAll(async () => {
    for (const stop of stops) stop();
    await ext?.close();
    fake?.stop?.();
    srv?.close();
});

/** Run the scripted tool calls as one run on a fresh page, and give back what the model read from the last one. */
async function lastResult(steps) {
    const page = await ext.context.newPage();
    try {
        await page.goto(url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, url);
        const before = fake.calls().length;
        fake.setScript([...steps, { content: "done" }]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "read the table", hud: "quiet", surface: "overlay", maxSteps: 10 }, { approvalRouting: "both" }), tabId);
        await expect.poll(() => fake.calls().length - before, { message: "the run finishes", timeout: 90_000 }).toBeGreaterThanOrEqual(steps.length + 1);
        const results = (fake.calls().slice(before).filter((c) => c.tools?.length).at(-1)?.messages ?? [])
            .filter((m) => m.role === "tool")
            .map((m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content));
        expect(results.length, "one result per tool call").toBe(steps.length);
        return results.at(-1);
    } finally {
        await page.close();
    }
}

/** A python_exec call that reads `source` and prints the frame's size and, of its last row, the first two values and the last (`-` for the CSV's text column). */
const python = (source) => ({
    tool: "python_exec",
    args: { code: `df = ml.table(${JSON.stringify(source)})\nprint("SHAPE", df.shape[0], df.shape[1], "LAST", int(df.iloc[-1, 0]), int(df.iloc[-1, 1]), "END", int(df.iloc[-1, -1]) if df.columns[-1] != "text" else "-")` },
});

/** An exec call that reads `selector` and returns the table's size and the ends of its last row. */
const javascript = (selector) => ({
    tool: "exec",
    args: { js: `const t = await ml.table(${JSON.stringify(selector)}); const last = t.rows[t.rows.length - 1]; return "SHAPE " + t.rows.length + " " + t.columns.length + " LAST " + Number(last[0]) + " " + Number(last[1]) + " END " + Number(last[last.length - 1]);` },
});

/** The line both calls print for a table read whole. */
const whole = (rows, cols, last0, last1, end) => `SHAPE ${rows} ${cols} LAST ${last0} ${last1} END ${end}`;

/** The size line in a result, or the whole result when it has none, so a failure shows the cut count. */
const sizeLine = (result) => result.match(/SHAPE \d+ \d+ LAST \S+ \S+ END [\d-]+/)?.[0] ?? result;

function expectWhole(result, line) {
    expect(sizeLine(result)).toBe(line);
}

/** The only two outcomes: the whole table, or no table and an error that says it was not read whole. */
function expectWholeOrRefused(result, line) {
    const got = sizeLine(result);
    if (got === result && NOT_READ_WHOLE.test(result)) return;
    expect(got).toBe(line);
}

/** fetch_url of a CSV, then python_exec reading it by its URL. */
const fetchedCsv = (path) => [
    { tool: "fetch_url", args: { url: url + path } },
    python(url + path),
];

// --- controls: a small table is read whole, so a red row below is red for the cut and not for the harness ---

test("python_exec reads a 50-row page table whole", async () => {
    test.setTimeout(120_000);
    expectWhole(await lastResult([python("#small")]), whole(SMALL, 2, SMALL - 1, (SMALL - 1) % 7, (SMALL - 1) % 7));
});

test("exec reads a 50-row page table whole", async () => {
    test.setTimeout(120_000);
    expectWhole(await lastResult([javascript("#small")]), whole(SMALL, 2, SMALL - 1, (SMALL - 1) % 7, (SMALL - 1) % 7));
});

// --- Python: a large table arrives whole or not at all ---

test("python_exec reads every row of a 12,340-row page table", async () => {
    test.setTimeout(120_000);
    expectWhole(await lastResult([python("#long")]), whole(LONG, 2, LONG - 1, (LONG - 1) % 7, (LONG - 1) % 7));
});

test("python_exec reads every column of a 250-column page table", async () => {
    test.setTimeout(120_000);
    expectWhole(await lastResult([python("#wide")]), whole(3, WIDE, 2, 3, WIDE - 1 + 2));
});

test("python_exec reads a fetched CSV of 200,100 rows whole, or is refused it", async () => {
    test.setTimeout(150_000);
    expectWholeOrRefused(await lastResult(fetchedCsv("rows.csv")), whole(CSV_ROWS, 2, CSV_ROWS - 1, (CSV_ROWS - 1) % 7, (CSV_ROWS - 1) % 7));
});

test("python_exec reads a fetched 10 MB CSV of 100,000 rows whole, or is refused it", async () => {
    test.setTimeout(150_000);
    expectWholeOrRefused(await lastResult(fetchedCsv("fat.csv")), whole(FAT_ROWS, 3, FAT_ROWS - 1, (FAT_ROWS - 1) % 7, "-"));
});

// --- JavaScript: the same through exec ---

test("exec reads every row of a 12,340-row page table", async () => {
    test.setTimeout(120_000);
    expectWhole(await lastResult([javascript("#long")]), whole(LONG, 2, LONG - 1, (LONG - 1) % 7, (LONG - 1) % 7));
});

test("exec reads every column of a 250-column page table", async () => {
    test.setTimeout(120_000);
    expectWhole(await lastResult([javascript("#wide")]), whole(3, WIDE, 2, 3, WIDE - 1 + 2));
});
