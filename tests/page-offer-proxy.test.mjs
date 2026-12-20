// page-offer-proxy.test.mjs — a Proxy a page offers never reaches `pageToolDescriptor`: the real path through `ml.offerTools`
// (src/ml/ml-offer.ts, the content script's holding, src/sw/page-tools-read.ts) and why the descriptor's own Proxy check is a backstop.
//
// A tool entry the page offers is copied to a plain object by the member; anything nested is posted by the page's structured clone,
// which refuses a Proxy before any trap runs. What the worker reads back crossed the message boundary as data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, offer, readTools, fullTool, gen, until, mlOf, assertRefused } from "./offer-tools-harness.mjs";

const T = { timeout: 60000 };

// --- a Proxy at the top of an entry, and inside it ---

test("a Proxy nested inside an offered tool is refused at the page's own clone, before anything is held", T, async () => {
    const w = world();
    const page = w.join(7);
    assert.ok(await until(() => typeof mlOf(page)?.offerTools === "function"));
    const name = `proxy_${gen(6)}`;
    page.pageRun(`globalThis.__p = ${JSON.stringify(fullTool(name))}; globalThis.__p.parameters = new Proxy({ type: "object", properties: {} }, {});`);
    assert.ok((await offer(page, [fullTool(`ok_${gen(6)}`)])).ok, "control: a valid offer is held first");
    const r = await offer(page, [page.context.__p]);
    assertRefused(r, /tools could not be posted\./, [name], "a Proxy in parameters");
    assert.deepEqual((await readTools(page)).tools ?? [], [], "the refused offer cleared what was held");
});

test("a Proxy as the entry itself is read through by the member into a plain object: what is held is data", T, async () => {
    const w = world();
    const page = w.join(7);
    assert.ok(await until(() => typeof mlOf(page)?.offerTools === "function"));
    const name = `proxytop_${gen(6)}`;
    page.pageRun(`globalThis.__p = new Proxy(${JSON.stringify(fullTool(name))}, {});`);
    const r = await offer(page, [page.context.__p]);
    assert.equal(r.ok, true, `the offer is made: ${r.message}`);
    const held = (await readTools(page)).tools;
    assert.deepEqual(held.map((t) => t.name), [name]);
    const { pageToolDescriptor } = await import("../src/sw/page-descriptor.ts");
    assert.match(await pageToolDescriptor(held[0]), /^[0-9a-f]{64}$/, "the held entry is plain data the descriptor takes");
});
