// fetch-corpus.mjs — downloads the public-domain photographs named in corpus.json (Wikimedia Commons featured pictures
// whose licence reads "Public domain") into the gitignored corpus cache, each checked against its pinned hashes.
//
// Run with `node notebooks/thumbs/fetch-corpus.mjs`. Each file lands in its own directory,
// `tests/e2e/artifacts/thumb-corpus/<sha256>/img.jpg`, and is never executed or parsed here. A first run with
// `--pin` writes the sha256 of each file whose sha1 matches Commons' into corpus.json; every later run refuses a file
// whose sha256 differs.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, "..", "..", "tests", "e2e", "artifacts", "thumb-corpus");
const CORPUS = join(HERE, "corpus.json");
/** A generic client name: Wikimedia asks automated clients for one. */
const UA = "thumb-measure-script/0.1 (research)";
const pin = process.argv.includes("--pin");
/** The wait between two downloads: Commons answers 429 to a quick run of them. */
const PAUSE_MS = 5_000;

/**
 * The hex digest of `bytes` under `alg`.
 * @param {string} alg
 * @param {Uint8Array} bytes
 */
const hash = (alg, bytes) => createHash(alg).update(bytes).digest("hex");

const corpus = JSON.parse(readFileSync(CORPUS, "utf8"));
mkdirSync(CACHE, { recursive: true });
for (const e of corpus) {
    if (e.sha256 && existsSync(join(CACHE, e.sha256, "img.jpg"))) { console.log(`${e.id}: cached`); continue; }
    let res;
    for (let i = 0; ; i++) {
        res = await fetch(e.url, { headers: { "user-agent": UA } });
        if (res.status !== 429 || i >= 5) break;
        const wait = Math.max(Number(res.headers.get("retry-after")) || 0, 30) * 1000;   // as Commons asks, at least 30 s
        console.log(`${e.id}: 429, waiting ${wait / 1000} s`);
        await new Promise((r) => setTimeout(r, wait));
    }
    if (!res.ok) throw new Error(`${e.id}: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (hash("sha1", bytes) !== e.sha1) throw new Error(`${e.id}: sha1 differs from Commons'`);
    const sha256 = hash("sha256", bytes);
    if (e.sha256 && e.sha256 !== sha256) throw new Error(`${e.id}: sha256 differs from the pin`);
    if (!e.sha256 && !pin) throw new Error(`${e.id}: no sha256 pinned; run once with --pin`);
    e.sha256 = sha256;
    const tmp = mkdtempSync(join(CACHE, ".dl-"));
    writeFileSync(join(tmp, "img.jpg"), bytes);
    rmSync(join(CACHE, sha256), { recursive: true, force: true });
    renameSync(tmp, join(CACHE, sha256));
    if (pin) writeFileSync(CORPUS, JSON.stringify(corpus, null, 1) + "\n");   // kept per file, so a refusal loses none
    console.log(`${e.id}: ${bytes.length} bytes`);
    await new Promise((r) => setTimeout(r, PAUSE_MS));
}
