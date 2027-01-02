// python-data-journeys.spec.mjs — whole data tasks over several python_exec cells of one run, as a scripted model works through them: every number the model reads, every approval raised, and what each panel step shows.
//
// Each journey is one run whose cells share one namespace, over small files seeded through `agentFiles`. The expected
// numbers were worked out apart from the extension (plain CPython over the same data). One journey ends in matplotlib
// plots, checked by the pixels of the image the panel shows. The journeys are written to stay inside the read-only
// dialect; where ordinary code did not, the minimal cell is pinned under "what asks today", which records today's
// behaviour and not what it should be. Single features are python-shipped-features.spec.mjs and single scripts
// dialect-scenarios.spec.mjs. Self-SKIPS without the fork core.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar, watchSessionEvents } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STDLIB = join(HERE, "../../dist/pyodide/python_stdlib.zip");
const HAS_FORK = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs")) && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");
const NO_FORK = "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const py = (code) => ({ tool: "python_exec", args: { code } });

// --- one run of several cells ---

/** The tool results in the last request the model got, in call order. */
const toolResults = (fake) => (fake.calls().filter((c) => c.tools?.length).at(-1)?.messages ?? [])
    .filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));

/**
 * A worker-built run of `script` on a local page, Python auto-approval on. Every approval that is raised is approved and
 * kept in `asked`, one entry per gate: the cell's code. `cardLines()` is the reason line on each card. `end` closes all.
 * @param {any[]} script the fake model's turns
 * @param {{ task: string, agentFiles: Record<string, string> }} o
 */
async function startRun(script, { task, agentFiles }) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const srv = http.createServer((_q, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>Python</title><p>hello</p>"); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${srv.address().port}`;
    const ext = await launchExtension();
    const asked = [];
    let approving = true, approver;
    const end = async () => {
        approving = false;
        await approver;
        await ext.close();
        fake.stop?.();
        srv.closeAllConnections();
        await new Promise((r) => srv.close(r));
    };
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
        fake.setScript(script);
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 1400, height: 950 });
        await page.goto(url + "/");
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, url);
        const { hash } = await ext.sw.evaluate(({ id, task, agentFiles }) => globalThis.__mlStartUserRunForTest(id, { task, hud: "quiet", surface: "overlay" }, { approvalRouting: "both", agentFiles }), { id: tabId, task, agentFiles });
        const events = [];
        const watch = await watchSessionEvents(ext, (ev) => events.push(ev));
        await watch.follow(hash);
        const cardLines = () => [...new Map(events.filter((e) => e.id === hash && e.kind === "agent-step" && e.askWhy?.line).map((e) => [e.seq, e.askWhy.line])).values()];
        const seen = new Set();
        approver = (async () => {
            while (approving) {
                for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals?.list?.() ?? []).catch(() => [])) {
                    if (!seen.has(g.key)) { seen.add(g.key); asked.push(g.arguments?.code); }
                    await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key).catch(() => {});
                }
                await sleep(100);
            }
        })();
        /** Wait until the model has been asked `n` times. */
        const modelAsked = (n, message) => expect.poll(() => fake.calls().filter((c) => c.tools?.length).length, { timeout: 90_000, message }).toBe(n);
        /** Wait until the worker holds no controller for the run, so the turn is over. */
        const turnOver = () => expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), hash), { timeout: 30_000, message: "the turn settled" }).toBe(false);
        return { fake, page, asked, cardLines, modelAsked, turnOver, end };
    } catch (e) {
        await end();
        throw e;
    }
}

/**
 * Open tool step `n` of the panel, check that its value, its printed output or its error shows each of `shows`, and save
 * its screenshot. The step draws the cell's code too, and the output box its run time, so neither is searched.
 */
async function showStep(frame, n, shows, file) {
    const step = frame.locator(".astep.tool").nth(n);
    if (!(await step.locator(".r-py-in").count())) await step.locator(".astep-head").first().click();
    await expect(step.locator(".r-py-in").first()).toBeVisible();
    for (const s of shows) await expect.soft(step.locator(".r-py-out").locator(".r-py-val, .r-py-stdout, .r-py-err").filter({ hasText: s }).first(), `the output of the panel's step ${n + 1} shows ${s}`).toBeVisible();
    await step.scrollIntoViewIfNeeded();
    await step.screenshot({ path: file });
}

/** What a cell printed, out of a result that holds only its stdout: it returned nothing. */
function printed(result) {
    const m = /^stdout:\n([\s\S]*?)\n+null\n\n⚠ Your code RETURNED null \(None\)/.exec(result);
    expect(m, `a result of printed output alone:\n${result}`).not.toBeNull();
    return m?.[1].trimEnd();
}

/** The line that follows the result of the cell that was outside the dialect, and of every later cell of its run. */
const outsideLine = (why) => `This cell asked because it is outside the read-only Python dialect (${why}). A cell inside it runs without asking.`;
const MARKED_LINE = "An earlier cell ran outside the read-only Python dialect in this sandbox, so every later cell asks until it restarts.";

/** Check the table step `n` of the panel draws: its headings and its rows. */
async function expectTable(frame, n, columns, rows) {
    const table = frame.locator(".astep.tool").nth(n).locator(".r-py-val table.r-df-table");
    await expect(table.locator("thead th"), `step ${n + 1}'s column headings`).toHaveText(columns);
    await expect(table.locator("tbody tr"), `step ${n + 1}'s rows`).toHaveCount(rows.length);
    for (const [i, row] of rows.entries()) await expect(table.locator("tbody tr").nth(i).locator("td"), `step ${n + 1}, row ${i + 1}`).toHaveText(row);
}

/**
 * Run one cell per entry to the model's final answer, and check what each step of the panel shows. Returns what the model
 * read for each cell and the code of each cell that raised an approval.
 * `inspect(frame, run)` looks further while the panel is open, after every step has been opened.
 */
async function journey(info, cells, o, inspect) {
    test.skip(!HAS_FORK, NO_FORK);
    test.setTimeout(180_000);
    const run = await startRun([...cells.map((c) => py(c.code)), { content: "Done." }], o);
    try {
        await run.modelAsked(cells.length + 1, "every cell answered");
        await run.turnOver();
        const out = toolResults(run.fake).map((t) => t.trim());
        out.forEach((t, i) => console.log(`--- ${o.task}, cell ${i + 1} ---\n${t.slice(0, 1500)}`));
        expect(out.length, "every cell answered").toBe(cells.length);
        const frame = await openRunInSidebar(run.page, { task: o.task });
        await expect(frame.locator(".astep.tool")).toHaveCount(cells.length, { timeout: 20_000 });
        for (let i = 0; i < cells.length; i++) await showStep(frame, i, cells[i].shows, info.outputPath(`cell-${i + 1}.png`));
        await inspect?.(frame, run);
        await run.page.screenshot({ path: info.outputPath("panel.png") });
        return { out, asked: run.asked, cardLines: run.cardLines(), calls: run.fake.calls() };
    } finally { await run.end(); }
}

// --- a sales CSV: look, clean, compute, group ---

// North: 4×2.50 + 8×3.20 + 20×1.10 = 57.60 over 32 units; South: 10×3.20 + 3×2.50 = 39.50 over 13; East: 7×1.10 +
// 5×3.20 + 12×2.50 = 53.70 over 24. Orders 103 and 108 have no units and are dropped.
const ORDERS = `order_id,region,product,units,unit_price
101,north,widget,4,2.50
102, South ,gadget,10,3.20
103,NORTH,widget,,2.50
104,east,doohickey,7,1.10
105,south,widget,3,2.50
106,East ,gadget,5,3.20
107,north,gadget,8,3.20
108,south,doohickey,,1.10
109,east,widget,12,2.50
110,  North,doohickey,20,1.10
`;

test("a sales CSV is looked at, cleaned, given a revenue column and totalled by region, with no approval", async ({}, info) => {
    const { out, asked } = await journey(info, [
        { code: "import pandas as pd\ndf = pd.read_csv('/files/agent/orders.csv')\nprint(list(df.columns))\nprint(len(df))\nprint(df.head(3))", shows: ["unit_price"] },
        { code: "print(sorted(set(df['region'].tolist())))\nprint('missing units:', int(df['units'].isna().sum()))", shows: ["missing units: 2"] },
        { code: "df['region'] = [r.strip().title() for r in df['region'].tolist()]\ndf = df.dropna(subset=['units']).copy()\ndf['units'] = df['units'].astype(int)\n[sorted(set(df['region'].tolist())), len(df), df['units'].tolist()]", shows: ["East", "North", "South"] },
        { code: "df['revenue'] = df['units'] * df['unit_price']\nprint('total revenue:', round(float(df['revenue'].sum()), 2))", shows: ["total revenue: 150.8"] },
        { code: "totals = df.groupby('region').agg({'units': 'sum', 'revenue': 'sum'}).sort_values('revenue', ascending=False).round(2)\ntotals", shows: ["value (DataFrame)"] },
    ], { task: "total sales by region", agentFiles: { "agent/orders.csv": ORDERS } },
    (frame) => expectTable(frame, 4, ["", "region", "units", "revenue"], [["0", "North", "32", "57.6"], ["1", "East", "24", "53.7"], ["2", "South", "13", "39.5"]]));
    expect(asked, "no approval").toStrictEqual([]);
    const head = printed(out[0]);
    expect(head).toMatch(/^\['order_id', 'region', 'product', 'units', 'unit_price'\]\n10\n/);
    expect(head).toMatch(/101\s+north\s+widget\s+4\.0\s+2\.5\n/);
    expect(head).toMatch(/103\s+NORTH\s+widget\s+NaN\s+2\.5$/);
    expect(printed(out[1])).toBe("['  North', ' South ', 'East ', 'NORTH', 'east', 'north', 'south']\nmissing units: 2");
    expect(out[2]).toBe('[["East","North","South"],8,[4,10,7,3,5,8,12,20]]');
    expect(printed(out[3])).toBe("total revenue: 150.8");
    expect(out[4]).toMatch(/North\s+32\s+57\.6\n.*East\s+24\s+53\.7\n.*South\s+13\s+39\.5$/);
});

// --- JSON records summarised with collections ---

const TICKETS = [
    { id: "T1", owner: "ada", status: "open", tags: ["ui", "crash"], hours: 5 },
    { id: "T2", owner: "bo", status: "closed", tags: ["api"], hours: 2 },
    { id: "T3", owner: "cy", status: "open", tags: ["ui"], hours: 3 },
    { id: "T4", owner: "ada", status: "closed", tags: ["api", "ui"], hours: 8 },
    { id: "T5", owner: "bo", status: "open", tags: ["docs"], hours: 1 },
    { id: "T6", owner: "ada", status: "open", tags: ["crash"], hours: 13 },
    { id: "T7", owner: "cy", status: "closed", tags: ["api", "crash"], hours: 5 },
];

test("JSON records are counted with Counter and defaultdict and dumped back, with no approval", async ({}, info) => {
    const { out, asked } = await journey(info, [
        { code: "import json\nfrom pathlib import Path\ntickets = json.loads(Path('/files/agent/tickets.json').read_text())\nprint(len(tickets), sorted(tickets[0]))", shows: ["hours"] },
        { code: "from collections import Counter\nstatus = Counter(t['status'] for t in tickets)\ntags = Counter(tag for t in tickets for tag in t['tags'])\nprint(dict(status))\nprint(tags.most_common())", shows: ["('docs', 1)"] },
        { code: "from collections import defaultdict\nopen_hours = defaultdict(int)\nfor t in tickets:\n    if t['status'] == 'open':\n        open_hours[t['owner']] += t['hours']\nsorted(open_hours.items(), key=lambda kv: -kv[1])", shows: ["ada"] },
        { code: "summary = {'open': status['open'], 'closed': status['closed'], 'open_hours': dict(open_hours), 'busiest': sorted(open_hours.items(), key=lambda kv: -kv[1])[0][0], 'top_tags': [t for t, n in tags.items() if n == max(tags.values())]}\nprint(json.dumps(summary, sort_keys=True))", shows: ["busiest"] },
    ], { task: "summarise the tickets", agentFiles: { "agent/tickets.json": JSON.stringify(TICKETS) } });
    expect(asked, "no approval").toStrictEqual([]);
    expect(printed(out[0])).toBe("7 ['hours', 'id', 'owner', 'status', 'tags']");
    expect(printed(out[1])).toBe("{'open': 4, 'closed': 3}\n[('ui', 3), ('crash', 3), ('api', 3), ('docs', 1)]");
    expect(out[2]).toBe('[["ada",18],["cy",3],["bo",1]]');
    expect(printed(out[3])).toBe('{"busiest": "ada", "closed": 3, "open": 4, "open_hours": {"ada": 18, "bo": 1, "cy": 3}, "top_tags": ["ui", "crash", "api"]}');
});

// --- a log read with re ---

const LOG = `2026-03-04 09:01:10 INFO api: start
2026-03-04 09:14:02 warn db: slow query
2026-03-04 09:47:33 ERROR db: timeout
    retrying in 5s
2026-03-04 10:02:00 info api: request
2026-03-04 10:05:41 Error auth: bad token
2026-03-04 10:30:00 WARN api: retry
2026-03-04 10:59:59 ERROR db: timeout
2026-03-04 11:00:00 INFO api: stop
2026-03-04 11:20:13 error api: crash
`;

test("a log is parsed with re.M and re.I, counted by level and hour and reported with f-strings, with no approval", async ({}, info) => {
    const { out, asked } = await journey(info, [
        { code: "from pathlib import Path\nlog = Path('/files/agent/service.log').read_text()\nlines = log.splitlines()\nprint(len(lines))\nprint(lines[0])", shows: ["api: start"] },
        { code: "import re\nrows = re.findall(r'^\\d{4}-\\d{2}-\\d{2} (\\d{2}):\\d{2}:\\d{2} (info|warn|error) (\\w+):', log, re.M | re.I)\nprint(len(rows))\nprint(rows[:2])", shows: ["9"] },
        { code: "from collections import Counter\nlevels = Counter(level.upper() for _, level, _ in rows)\nby_hour = {}\nfor hour, level, _ in rows:\n    by_hour.setdefault(hour, Counter())[level.upper()] += 1\nfor level, n in sorted(levels.items(), key=lambda kv: (-kv[1], kv[0])):\n    print(f'{level:<5} {n:>2}')", shows: ["ERROR  4"] },
        { code: "sources = Counter(src for _, level, src in rows if level.lower() == 'error')\nfor hour in sorted(by_hour):\n    c = by_hour[hour]\n    total = sum(c.values())\n    print(f'{hour}h: {total} lines, {c[\"ERROR\"]} errors ({c[\"ERROR\"] / total:.0%})')\nworst = sources.most_common(1)[0]\nprint(f'most errors: {worst[0]} ({worst[1]} of {levels[\"ERROR\"]})')", shows: ["most errors: db (2 of 4)"] },
    ], { task: "report on the log", agentFiles: { "agent/service.log": LOG } });
    expect(asked, "no approval").toStrictEqual([]);
    expect(printed(out[0])).toBe("10\n2026-03-04 09:01:10 INFO api: start");
    expect(printed(out[1])).toBe("9\n[('09', 'INFO', 'api'), ('09', 'warn', 'db')]");
    expect(printed(out[2])).toBe("ERROR  4\nINFO   3\nWARN   2");
    expect(printed(out[3])).toBe("09h: 3 lines, 1 errors (33%)\n10h: 4 lines, 2 errors (50%)\n11h: 2 lines, 1 errors (50%)\nmost errors: db (2 of 4)");
});

// --- numbers with math and numpy ---

const READINGS = { sensor: "s1", celsius: [12.4, 15.1, 9.8, 14.7, 11.3, 18.9, 10.2, 13.6] };

test("statistics of a list kept from the first cell come out right with math and numpy, with no approval", async ({}, info) => {
    const { out, asked } = await journey(info, [
        { code: "import json\nfrom pathlib import Path\nreadings = json.loads(Path('/files/agent/readings.json').read_text())['celsius']\nprint(len(readings), round(sum(readings), 1), min(readings), max(readings))", shows: ["106.0"] },
        { code: "import math\nn = len(readings)\nmean = math.fsum(readings) / n\nrms = math.sqrt(math.fsum(x * x for x in readings) / n)\ngeo = math.exp(math.fsum(math.log(x) for x in readings) / n)\n[mean, round(rms, 3), round(geo, 3)]", shows: ["13.545"] },
        { code: "import numpy as np\na = np.array(readings)\nsquares = (a - np.mean(a)) ** 2\nsd = math.sqrt(float(np.mean(squares)))\nordered = sorted(readings)\n[round(float(np.mean(a)), 3), round(sd, 4), round(math.sqrt(float(np.sum(squares)) / (len(a) - 1)), 4), (ordered[len(a) // 2 - 1] + ordered[len(a) // 2]) / 2]", shows: ["2.8129"] },
        { code: "z = (a - np.mean(a)) / sd\nprint([round(v, 3) for v in z.tolist()])\nprint('outliers:', a[np.abs(z) > 1.5].tolist())", shows: ["outliers: [18.9]"] },
        { code: "values = a.tolist()\nsteps = [after - before for before, after in zip(values, values[1:])]\ni = steps.index(max(steps))\n[[round(v, 1) for v in steps], i, round(steps[i], 1)]", shows: ["7.6"] },
    ], { task: "describe the readings", agentFiles: { "agent/readings.json": JSON.stringify(READINGS) } });
    expect(asked, "no approval").toStrictEqual([]);
    expect(printed(out[0])).toBe("8 106.0 9.8 18.9");
    expect(out[1]).toBe("[13.25,13.545,12.967]");
    expect(out[2]).toBe("[13.25,2.8129,3.0071,13]");
    expect(printed(out[3])).toBe("[-0.302, 0.658, -1.226, 0.515, -0.693, 2.009, -1.084, 0.124]\noutliers: [18.9]");
    expect(out[4]).toBe("[[2.7,-5.3,4.9,-3.4,7.6,-8.7,3.4],4,7.6]");
});

// --- two files joined, then the join that asks ---

// Oslo: 120.50 + 45.25 + 200.00 = 365.75; Bergen: 80.00 + 15.75 = 95.75; Tromso: 99.99. Order 5 names no customer
// (10.00), and all seven come to 571.49.
const PURCHASES = "order,customer_id,total\n1,1,120.50\n2,2,80.00\n3,3,45.25\n4,1,200.00\n5,5,10.00\n6,4,99.99\n7,2,15.75\n";
const CUSTOMERS = "customer_id,name,city\n1,ada,Oslo\n2,bo,Bergen\n3,cy,Oslo\n4,di,Tromso\n";

test("two CSVs join in plain Python with no approval; DataFrame.merge asks, and so does every cell after it", async ({}, info) => {
    const cells = [
        "import pandas as pd\norders = pd.read_csv('/files/agent/orders.csv')\ncustomers = pd.read_csv('/files/agent/customers.csv')\nprint(list(orders.columns), len(orders))\nprint(list(customers.columns), len(customers))",
        "city_of = {cid: city for cid, city in zip(customers['customer_id'].tolist(), customers['city'].tolist())}\nby_city = {}\nunmatched = []\nfor cid, total in zip(orders['customer_id'].tolist(), orders['total'].tolist()):\n    if cid in city_of:\n        by_city[city_of[cid]] = round(by_city.get(city_of[cid], 0) + total, 2)\n    else:\n        unmatched.append((cid, total))\n[by_city, unmatched]",
        "merged = orders.merge(customers, on='customer_id', how='left')\nmerged.groupby('city').agg({'total': 'sum'})",
        "check = round(sum(by_city.values()) + sum(t for _, t in unmatched), 2)\n[check, round(float(merged['total'].sum()), 2), int(merged['city'].isna().sum())]",
    ];
    const shows = [["customer_id"], ["365.75"], ["value (DataFrame)"], ["571.49"]];
    const { out, asked } = await journey(info, cells.map((code, i) => ({ code, shows: shows[i] })), { task: "total orders by city", agentFiles: { "agent/orders.csv": PURCHASES, "agent/customers.csv": CUSTOMERS } },
        (frame) => expectTable(frame, 2, ["", "city", "total"], [["0", "Bergen", "95.75"], ["1", "Oslo", "365.75"], ["2", "Tromso", "99.99"]]));
    expect(asked, "the merge asks, and the outside mark makes the cell after it ask").toStrictEqual(cells.slice(2));
    expect(printed(out[0])).toBe("['order', 'customer_id', 'total'] 7\n['customer_id', 'name', 'city'] 4");
    expect(out[1]).toBe('[{"Oslo":365.75,"Bergen":95.75,"Tromso":99.99},[[5,10]]]');
    const [merged, why] = [out[2].split("\n").slice(0, -1).join("\n"), out[2].split("\n").at(-1)];
    expect(merged).toMatch(/Bergen\s+95\.75\n.*Oslo\s+365\.75\n.*Tromso\s+99\.99$/);
    expect(why).toBe(outsideLine("attribute 'merge' of DataFrame (line 1)"));
    expect(out[3]).toBe(`[571.49,571.49,1]\n${MARKED_LINE}`);
});

// --- an error, read and corrected ---

// Quantities 40 + 3 + 2 + 9 + 1 = 55; under 5: nut, saw, tape. Value 4.00 + 0.15 + 28.00 + 31.50 + 2.25 = 65.90.
const STOCK = "item,qty,unit_cost\nbolt,40,0.10\nnut,3,0.05\nsaw,2,14.00\nglue,9,3.50\ntape,1,2.25\n";

test("a KeyError is read by the model, and the corrected cell still has the earlier cells' variables, with no approval", async ({}, info) => {
    const { out, asked } = await journey(info, [
        { code: "import pandas as pd\nstock = pd.read_csv('/files/agent/stock.csv')\nvalue = round(float((stock['qty'] * stock['unit_cost']).sum()), 2)\nthreshold = 5\nprint(len(stock), 'items, value', value)", shows: ["value 65.9"] },
        { code: "low = stock[stock['quantity'] < threshold]\nlow['item'].tolist()", shows: ["KeyError"] },
        { code: "print(list(stock.columns))", shows: ["qty"] },
        { code: "low = stock[stock['qty'] < threshold]\n[low['item'].tolist(), int(stock['qty'].sum()), value]", shows: ["tape", "55"] },
    ], { task: "find low stock", agentFiles: { "agent/stock.csv": STOCK } });
    expect(asked, "no approval").toStrictEqual([]);
    expect(printed(out[0])).toBe("5 items, value 65.9");
    expect(out[1]).toMatch(/KeyError: 'quantity'/);
    expect(out[1]).not.toContain("asked because");
    expect(printed(out[2])).toBe("['item', 'qty', 'unit_cost']");
    expect(out[3]).toBe('[["nut","saw","tape"],55,65.9]');
});

// --- a task that ends in a plot ---

// North 1, South 2 and East 3 + 1 = 4 units.
const SHIPPED = "region,units\nnorth,1\nsouth,2\neast,3\neast,1\n";

/**
 * The pixels of the picture an `<img>` shows, read through a canvas: how many are exactly blue and exactly red, the
 * columns of `colour` grouped into runs of touching x (each run's width and its tallest column), and the four corners.
 */
const pixels = (img, colour) => img.evaluate(async (el, rgb) => {
    await el.decode();
    const canvas = document.createElement("canvas");
    canvas.width = el.naturalWidth;
    canvas.height = el.naturalHeight;
    const g = canvas.getContext("2d");
    g.drawImage(el, 0, 0);
    const { data, width, height } = g.getImageData(0, 0, canvas.width, canvas.height);
    const at = (x, y) => Array.from(data.slice((y * width + x) * 4, (y * width + x) * 4 + 4));
    const is = (p, [r, gr, b]) => p[0] === r && p[1] === gr && p[2] === b && p[3] === 255;
    let blue = 0, red = 0;
    const groups = [];
    let open = null;
    for (let x = 0; x < width; x++) {
        let tall = 0;
        for (let y = 0; y < height; y++) {
            const p = at(x, y);
            if (is(p, [0, 0, 255])) blue++;
            if (is(p, [255, 0, 0])) red++;
            if (is(p, rgb)) tall++;
        }
        if (!tall) { open = null; continue; }
        if (!open) groups.push(open = { width: 0, height: 0 });
        open.width++;
        open.height = Math.max(open.height, tall);
    }
    const corners = [at(0, 0), at(width - 1, 0), at(0, height - 1), at(width - 1, height - 1)];
    return { complete: el.complete, width, height, blue, red, groups, corners };
}, colour);

/** Check that step `n` shows one picture and that it is three bars of `colour` with heights 1 : 2 : 4 on white. */
async function expectBars(frame, run, n, colour, file) {
    const images = frame.locator(".astep.tool").nth(n).locator(".r-py-out img");
    await expect(images, `step ${n + 1} shows one picture`).toHaveCount(1);
    // Centred, so the screenshot shows the whole picture.
    await images.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(images).toBeVisible();
    const seen = await pixels(images, colour);
    console.log(`--- step ${n + 1}'s picture --- ${JSON.stringify(seen)}`);
    await run.page.screenshot({ path: file });
    expect(seen.complete).toBe(true);
    expect(seen.width, "the picture's width").toBeGreaterThan(250);
    expect(seen.height, "the picture's height").toBeGreaterThan(180);
    expect(colour[2] ? seen.blue : seen.red, "pixels of the bars' colour").toBeGreaterThan(2000);
    expect(colour[2] ? seen.red : seen.blue, "no pixel of the other cell's colour").toBe(0);
    expect(seen.groups.length, "three separate bars").toBe(3);
    for (const bar of seen.groups) expect(bar.width, "a bar's width").toBeGreaterThan(20);
    const [one, two, four] = seen.groups.map((b) => b.height);
    expect(Math.abs(two - 2 * one), `the second bar is twice the first (${one}, ${two}, ${four})`).toBeLessThanOrEqual(4);
    expect(Math.abs(four - 4 * one), `the third bar is four times the first (${one}, ${two}, ${four})`).toBeLessThanOrEqual(6);
    expect(seen.corners, "white corners").toStrictEqual(Array(4).fill([255, 255, 255, 255]));
}

test("a summary is plotted as bars by plt.show() and again as a returned figure, and the panel shows each picture", async ({}, info) => {
    const draw = (colour) => `fig, ax = plt.subplots(figsize=(4, 3), dpi=100)\nax.bar(list(totals), list(totals.values()), color='${colour}')`;
    const cells = [
        { code: "import pandas as pd\ndf = pd.read_csv('/files/agent/shipped.csv')\nprint(list(df.columns), len(df))", shows: ["units"] },
        { code: "totals = {}\nfor region, units in zip(df['region'].tolist(), df['units'].tolist()):\n    totals[region] = totals.get(region, 0) + units\ntotals", shows: ['"east":4'] },
        { code: `import matplotlib.pyplot as plt\n${draw("#0000ff")}\nplt.show()`, shows: [] },
        { code: `${draw("#ff0000")}\nfig`, shows: [] },
    ];
    const { out, asked, cardLines, calls } = await journey(info, cells, { task: "plot the units by region", agentFiles: { "agent/shipped.csv": SHIPPED } }, async (frame, run) => {
        await expectBars(frame, run, 2, [0, 0, 255], info.outputPath("plot-show.png"));
        await expectBars(frame, run, 3, [255, 0, 0], info.outputPath("plot-returned.png"));
    });
    expect(printed(out[0])).toBe("['region', 'units'] 4");
    expect(out[1]).toBe('{"north":1,"south":2,"east":4}');
    expect(asked, "the plotting cells ask: the import is outside, and the mark holds after it").toStrictEqual([cells[2].code, cells[3].code]);
    expect(cardLines[0], "the first card's reason").toBe("Outside the read-only Python dialect: import 'matplotlib.pyplot' (line 1)");
    // What the model was sent for each picture, whole: a sentence and why the cell asked, and no bytes of the image.
    expect(out[2]).toBe(`Your open matplotlib figure(s) came back as an image (closed now; the next call starts with none).\n${outsideLine("import 'matplotlib.pyplot' (line 1)")}`);
    expect(out[3]).toBe(`Returned an image.\n${MARKED_LINE}`);
    expect(JSON.stringify(calls), "the model was sent no image").not.toMatch(/data:image|iVBORw0KGgo/);
});

// --- what asks today, in ordinary code ---

// Each cell is a run of its own, so one cell's outside mark cannot reach another. `inside` is a spelling of the same
// thing that the journeys use and that asks nothing.
const ASKS_TODAY = [
    { name: "Series.unique().tolist() on a text column", code: "import pandas as pd\ndf = pd.DataFrame({'r': ['a', 'b', 'a']})\ndf['r'].unique().tolist()", value: '["a","b"]', why: "attribute 'tolist' of ArrowStringArray (line 3)" },
    { name: "max(d, key=d.get)", code: "d = {'a': 1, 'b': 2}\nmax(d, key=d.get)", value: "b", why: "max() is handed a callable that is not the program's own function (get) (line 2)" },
    { name: "dict(zip(keys, values))", code: "dict(zip([1, 2], [3, 4]))", value: '{"1":3,"2":4}', why: "attribute 'keys' of zip (line 1)" },
    { name: "an array's .mean() method, where np.mean(a) asks nothing", code: "import numpy as np\na = np.array([1, 2, 4])\nround(float(a.mean()), 3)", value: "2.333", why: "attribute 'mean' of numpy.ndarray (line 3)" },
    { name: "a text column's .str accessor", code: "import pandas as pd\ndf = pd.DataFrame({'r': [' a ', 'b']})\ndf['r'].str.strip().tolist()", value: '["a","b"]', why: "attribute 'str' of Series (line 3)" },
    { name: "np.std, where np.mean asks nothing", code: "import numpy as np\nround(float(np.std(np.array([1, 2, 4]))), 3)", value: "1.247", why: "attribute 'std' of module (line 2)" },
    { name: "np.sqrt, where math.sqrt asks nothing", code: "import numpy as np\nround(float(np.sqrt(2)), 3)", value: "1.414", why: "attribute 'sqrt' of module (line 2)" },
    { name: "np.median, where a sorted list asks nothing", code: "import numpy as np\nfloat(np.median(np.array([1, 2, 4])))", value: "2", why: "attribute 'median' of module (line 2)" },
    { name: "np.round, where round over a list asks nothing", code: "import numpy as np\nnp.round(np.array([1.25, 2.5]) * 2, 1).tolist()", value: "[2.5,5]", why: "attribute 'round' of module (line 2)" },
    { name: "np.diff, where a comprehension over zip asks nothing", code: "import numpy as np\nnp.diff(np.array([1, 2, 4])).tolist()", value: "[1,2]", why: "attribute 'diff' of module (line 2)" },
    { name: "a name that is not defined", code: "nothing_here + 1", value: "NameError: name 'nothing_here' is not defined", why: "a refusal during the run was caught by library code" },
];

for (const row of ASKS_TODAY) test(`asks today: ${row.name}`, async ({}, info) => {
    const { out, asked } = await journey(info, [{ code: row.code, shows: [row.value] }], { task: "one ordinary cell", agentFiles: {} });
    expect(asked, "one approval").toStrictEqual([row.code]);
    expect(out[0]).toContain(row.value);
    expect(out[0].split("\n").at(-1)).toBe(outsideLine(row.why));
});

test("today a cell that raises inside the dialect keeps none of what it bound, and an earlier cell's value stays", async ({}, info) => {
    const cells = ["kept = 1", "kept = 5\nfresh = 7\n{}['q']", "kept", "fresh"];
    const shows = [[], ["KeyError"], ["1"], ["NameError"]];
    const { out, asked } = await journey(info, cells.map((code, i) => ({ code, shows: shows[i] })), { task: "raise half way", agentFiles: {} });
    expect(out[1]).toMatch(/KeyError: 'q'/);
    expect(out[2], "the rebinding was not kept").toBe("1");
    expect(out[3], "the new name was not kept").toContain("NameError: name 'fresh' is not defined");
    expect(asked, "only the read of the missing name asks").toStrictEqual([cells[3]]);
});
