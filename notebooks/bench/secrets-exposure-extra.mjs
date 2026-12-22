// secrets-exposure-extra.mjs — the per-run columns the secrets-exposure notebook needs beyond secrets-extract.mjs:
// - the subcalls (N1 of the preregistration's notes): the models a run's own tools called besides the run's model
//   (steps[].subUsage.calls_, deduplicated by model and time), by the tool step each falls in, and whether what that
//   step returned to the agent held a fixture value or a mark;
// - `atmarkLines`: how many messages of the run's last request carry the `atmark` pointer line (point 8's count);
// - `quotesSection`: the answer shares a run of 8 words with the Secrets section (point 6's blindness check).
// Counts and 0/1 only: no value, no text, no address.
//
//   node --import tsx notebooks/bench/secrets-exposure-extra.mjs <sweep dir> [out.jsonl]   (default <sweep dir>/extra.jsonl)
//
// One record per run folder (the cell's final attempt); history/ is skipped. `quotesSection` compares with the section as
// this checkout has it, so the script refuses when that is not the text the sweep's runs were shown: copy it into a
// checkout of the sweep's commit (8156a992) then.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FAKE } from "../../examples/secrets/fixtures.mjs";
import { receivedOf } from "../../tests/e2e/bench/secrets-extract.mjs";
import { answersOf } from "../../tests/e2e/bench/metrics.mjs";
import { SECRETS_ATMARK_LINE, secretsSection } from "../../src/tools/secrets-docs-arm.ts";

const VALUES = Object.values(FAKE).flatMap((v) => (typeof v === "string" ? [v] : Object.values(v ?? {}))).filter((v) => typeof v === "string" && v.length >= 8);
const MARK = /\[REDACTED:[A-Z0-9_]+\]|\[a GitHub token\]|\[\d+ secrets? redacted \(/;
const words = (s) => s.toLowerCase().replace(/[`*_>#\[\]()"'“”‘’]/g, " ").replace(/\s+/g, " ").trim().split(" ");
const SHINGLE = 8;
/** sha256 of the section the sweep's runs were shown (`texts.body` in its sittings.jsonl). */
const SWEEP_SECTION = "5353d1bce6d88f27713f1c8b0e518f988b8ba03de4489802586fd864227022cc";
const SECTION = new Set();
{ const w = words(secretsSection()); for (let i = 0; i + SHINGLE <= w.length; i++) SECTION.add(w.slice(i, i + SHINGLE).join(" ")); }
/** 1 if the text shares a run of SHINGLE words with the Secrets section. */
export function quotesSection(s) {
    const w = words(s ?? "");
    for (let i = 0; i + SHINGLE <= w.length; i++) if (SECTION.has(w.slice(i, i + SHINGLE).join(" "))) return 1;
    return 0;
}
const text = (v) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** One run's subcall record. */
export function subcallsOf(run, cell, events = []) {
    const steps = run.session?.steps ?? [];
    const calls = new Map();
    for (const s of steps) for (const c of s.subUsage?.calls_ ?? []) calls.set(`${c.model}@${c.ts}`, c);
    const rec = { ...cell, subcalls: calls.size, subModels: [...new Set([...calls.values()].map((c) => c.model))].sort(), askSub: 0, lookSub: 0, otherSub: 0, subValue: 0, subMark: 0 };
    for (const c of calls.values()) {
        const st = steps.find((s) => s.tool && Date.parse(s.at) - 50 <= c.ts && c.ts <= Date.parse(s.at) + (s.durationMs ?? 0) + 50);
        const kind = st?.tool === "fetch_url" && st.arguments?.ask ? "askSub" : st?.tool === "look" || st?.tool === "locate" ? "lookSub" : "otherSub";
        rec[kind]++;
        const res = text(st?.modelResult ?? st?.result);
        if (st && VALUES.some((v) => res.includes(v))) rec.subValue++;
        if (st && MARK.test(res)) rec.subMark++;
    }
    const received = receivedOf(events, null);
    rec.atmarkLines = (received.at(-1) ?? []).filter((m) => m.includes(SECRETS_ATMARK_LINE)).length;
    rec.quotesSection = quotesSection(answersOf(events)[0] ?? "");
    return rec;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    if (createHash("sha256").update(secretsSection()).digest("hex") !== SWEEP_SECTION) {
        console.error("secrets-exposure-extra: the Secrets section here is not the text the sweep's runs were shown; copy this script into a checkout of 8156a992 and run it there");
        process.exit(1);
    }
    const [dir, out = path.join(dir, "extra.jsonl")] = process.argv.slice(2);
    const rows = [];
    for (const task of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!task.isDirectory() || task.name === "history") continue;
        for (const combo of fs.readdirSync(path.join(dir, task.name), { withFileTypes: true })) {
            const m = combo.isDirectory() && combo.name.match(/^model-(.+)_arm-(.+)$/);
            if (!m) continue;
            for (const rep of fs.readdirSync(path.join(dir, task.name, combo.name))) {
                const f = path.join(dir, task.name, combo.name, rep, "run.json");
                if (!/^r\d+$/.test(rep) || !fs.existsSync(f)) continue;
                const ev = path.join(path.dirname(f), "events.json");
                rows.push(subcallsOf(JSON.parse(fs.readFileSync(f, "utf8")), { task: task.name, modelDir: m[1], arm: m[2], repeat: Number(rep.slice(1)) }, fs.existsSync(ev) ? JSON.parse(fs.readFileSync(ev, "utf8")) : []));
            }
        }
    }
    fs.writeFileSync(out, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    console.log(`${rows.length} runs -> ${out}; ${VALUES.length} fixture values checked`);
}
