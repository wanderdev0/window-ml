// pause-site-export.test.mjs — `site` is for the sidebar step card only: it is not in either export, the export schema, or the
// event list a page's agent run reports (src/ml/ml-agent-run.ts), and no model reads it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { exportedAsks } from "../src/sidebar/export/export-json.ts";

const SITE = { line: 2, col: 4, endLine: 2, endCol: 9 };
const ask = (state) => ({ id: "a1", kind: "sh", facts: { argv: ["ls"] }, state, raisedAt: 1, site: SITE });

test("the JSON export's asks carry no site, waiting or answered, and keep what they carried", () => {
    const [waiting, done] = exportedAsks([ask("pending"), { ...ask("allowed"), answeredAt: 5 }]);
    assert.equal("site" in waiting, false);
    assert.equal("site" in done, false);
    assert.deepEqual([done.id, done.state, done.answeredAt, done.raisedAt], ["a1", "allowed", 5, 1]);
});

test("the export schema and the page-run event list do not name site", () => {
    assert.doesNotMatch(fs.readFileSync(new URL("../docs/spec/export.schema.json", import.meta.url), "utf8"), /"site"/);
    assert.doesNotMatch(fs.readFileSync(new URL("../src/ml/ml-agent-run.ts", import.meta.url), "utf8"), /\bsite\??:/);
});
