// draft-crash.spec.mjs — the sidebar composer's drafts survive the WHOLE BROWSER being killed (SIGKILL, no graceful close)
// and launched again on the same profile directory. src/sidebar/drafts.ts keeps the box's text in the extension origin's
// localStorage (`wml-draft:<session hash>`), images in IndexedDB `ml-drafts`, and a send in flight as `wml-sending:<key>`,
// which the next load puts back in the box (`sendHeld`/`loadDraft`). The chat page's renderer-crash row is in
// chat-web.spec.mjs; this is the extension's own panel across a browser death. Real extension, fake model.
import { test, expect } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

test.describe.configure({ mode: "default" });

let fake, site;
test.beforeAll(async () => {
    fake = await startFakeLlm({ model: "fake-model" });
    site = await startPageServer({});
});
test.afterAll(async () => { fake?.stop?.(); site?.stop?.(); });

// --- helpers: launching on a given profile, finishing a run, killing exactly our browser ---

/** Launch on `dir`, configured against the fake model. */
async function launch(dir) {
    const ext = await launchExtension({ userDataDir: dir });
    await configureExtension(ext.sw, { chatUrl: fake.origin + "/api/chat/completions", apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
    return ext;
}

/** The pid of the browser process that owns profile `dir`: Chromium's `SingletonLock` is a symlink `<host>-<pid>`, and the
 *  process's command line must carry this very directory, so a stale or foreign lock is never taken for ours. */
function browserPidOf(dir) {
    const lock = fs.readlinkSync(path.join(dir, "SingletonLock"));
    const pid = Number(lock.slice(lock.lastIndexOf("-") + 1));
    expect(Number.isInteger(pid) && pid > 1, `a pid in the lock ${lock}`).toBe(true);
    const cmd = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
    expect(cmd, "the lock's pid is a browser started on THIS profile").toContain(`--user-data-dir=${dir}`);
    expect(cmd, "and it is the main browser process, not a child").not.toContain("--type=");
    return pid;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** SIGKILL the browser this test launched on `dir`, by that exact pid, and wait until the process is gone. */
async function killBrowser(dir) {
    const pid = browserPidOf(dir);
    expect(alive(pid), "the browser is running before the kill").toBe(true);
    process.kill(pid, "SIGKILL");
    await expect.poll(() => alive(pid), { timeout: 15000, message: "the killed browser process is gone" }).toBe(false);
    return pid;
}

/** Open `site` in a new tab and, with `hash`, bring that saved session back (`ml.resumeChat`); then the sidebar on it. After a
 *  browser death the sidebar lists nothing (its sessions are fed by the live page), so the session returns the way a person
 *  gets it back: by resuming it from the store. Its key, `s.hash`, is the same hash, so it is the same composer. */
async function openSession(ext, task, hash) {
    const page = await ext.context.newPage();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(site.url + "/");
    await waitForMl(page);
    // A resumed chat says nothing to the sidebar until it speaks again: one more turn, as a person continuing it would.
    if (hash) { fake.setScript([{ content: "Back." }]); await page.evaluate(async (h) => { const c = await window.ml.resumeChat(h); await c.chat("and again"); }, hash); }
    const frame = await openRunInSidebar(page, hash ? {} : { task });
    await frame.locator(".composer .cinput").waitFor({ timeout: 15000 });
    return { page, frame };
}

/** Make one finished, SAVED page chat (so the session exists, survives the browser, and has a composer), and open it in the sidebar. */
async function firstSession(ext, task) {
    fake.setScript([{ content: "Noted." }]);
    const page = await ext.context.newPage();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(site.url + "/");
    await waitForMl(page);
    const hash = await page.evaluate(async (t) => { const c = window.ml.createChat({ save: true }); await c.chat(t); return c.hash; }, task);
    const frame = await openRunInSidebar(page, { task });
    await expect.poll(() => frame.locator("body").textContent(), { timeout: 20000 }).toContain("Noted.");
    await frame.locator(".composer .cinput").waitFor({ timeout: 15000 });
    return { page, frame, hash };
}

/** What the extension origin's localStorage holds for the drafts, read from the sidebar frame (an extension page). */
const drafts = (frame) => frame.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => /^wml-(draft|sending):/.test(k))));

/** The `wml-draft:` key's session part, which is the key the composer saves under. */
const draftKey = async (frame) => {
    const keys = Object.keys(await drafts(frame)).filter((k) => k.startsWith("wml-draft:"));
    expect(keys.length, "exactly one draft key").toBe(1);
    return keys[0].slice("wml-draft:".length);
};

/** Whether `needle` is in the profile's committed localStorage files. Chromium flushes localStorage to disk on a delay, so
 *  "the page's localStorage holds it" is not yet "a kill keeps it"; this is the observable that it is on disk. */
function onDisk(dir, needle) {
    const d = path.join(dir, "Default", "Local Storage", "leveldb");
    try { return fs.readdirSync(d).some((f) => fs.readFileSync(path.join(d, f)).includes(Buffer.from(needle))); } catch { return false; }
}

/** The stored `ml-drafts` records, read from an extension page. */
const idbRecords = (frame) => frame.evaluate(() => new Promise((res) => {
    const r = indexedDB.open("ml-drafts");
    r.onsuccess = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains("images")) { res([]); return; }
        const g = db.transaction("images").objectStore("images").getAll();
        g.onsuccess = () => res(g.result.map((x) => ({ id: x.id, key: x.key, n: x.imgs.length })));
        g.onerror = () => res([]);
    };
    r.onerror = () => res([]);
}));

// A 1x1 PNG, as a person would paste a screenshot.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** Run `body(dir)` with a fresh profile directory, removed afterwards. `dir` is what `launchExtension` is given twice. */
async function withProfile(body) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wml-draft-crash-"));
    let ext, ext2;
    try { await body(dir, (e) => { ext = e; }, (e) => { ext2 = e; }); }
    finally {
        // The first browser was killed; its context object is dead, closing it only reaps the connection.
        await ext?.context.close().catch(() => {});
        await ext2?.close().catch(() => {});
        fs.rmSync(dir, { recursive: true, force: true });
    }
}


// --- the text of a box ---

test("a typed, unsent draft is back in the session's box after the browser is killed and launched again", async () => {
    test.setTimeout(120_000);
    await withProfile(async (dir, keep1, keep2) => {
        const task = "draft text row";
        const typed = "half a thought before sigkill 7f3a9c";
        const ext = await launch(dir); keep1(ext);
        const { frame, hash } = await firstSession(ext, task);
        await frame.locator(".composer .cinput").fill(typed);
        // The key is the session's hash: the box saves under `wml-draft:<hash>` in the extension origin's localStorage.
        await expect.poll(async () => Object.values(await drafts(frame)), { message: "localStorage holds the typed text" }).toContain(JSON.stringify(typed));
        await draftKey(frame);
        await expect.poll(() => onDisk(dir, typed), { timeout: 30000, message: "the text reached the profile's localStorage files" }).toBe(true);
        await killBrowser(dir);

        const ext2 = await launch(dir); keep2(ext2);
        const again = await openSession(ext2, task, hash);
        await expect(again.frame.locator(".composer .cinput")).toHaveValue(typed, { timeout: 15000 });
    });
});

// --- an image in the box ---

test("an attached image is back as a thumbnail after the browser is killed and launched again", async () => {
    test.setTimeout(120_000);
    await withProfile(async (dir, keep1, keep2) => {
        const task = "draft image row";
        const ext = await launch(dir); keep1(ext);
        const { frame, hash } = await firstSession(ext, task);
        await frame.locator(".composer input[type=file]").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: PNG });
        await expect(frame.locator(".composer .cthumb:not(.cthumb-load)")).toHaveCount(1, { timeout: 15000 });
        await expect.poll(async () => (await idbRecords(frame)).filter((r) => r.id.startsWith("img:")).map((r) => r.n), { timeout: 15000, message: "ml-drafts holds the image record" }).toEqual([1]);
        // IndexedDB commits when its transaction completes (the record read back above); give the OS the file write.
        await expect.poll(() => fs.readdirSync(path.join(dir, "Default", "IndexedDB")).some((n) => n.includes(ext.extensionId)), { message: "the extension's IndexedDB directory exists" }).toBe(true);
        await killBrowser(dir);

        const ext2 = await launch(dir); keep2(ext2);
        const again = await openSession(ext2, task, hash);
        await expect(again.frame.locator(".composer .cthumb:not(.cthumb-load)")).toHaveCount(1, { timeout: 15000 });
    });
});

// --- a send in flight ---

test("a send that never got its confirmation comes back in the box once, not twice, after a kill", async () => {
    test.setTimeout(120_000);
    await withProfile(async (dir, keep1, keep2) => {
        const task = "draft sending row";
        const sent = "message in flight at sigkill 2b81d4";
        const ext = await launch(dir); keep1(ext);
        const { frame, hash } = await firstSession(ext, task);
        // The extension's sidebar answers a send at once (`sendToSession` posts to the host and resolves), so the held
        // record lives only a microtask. To stand where a page killed mid-send stands, the frame swallows the one write
        // that would clear it. Everything before that is the product's own: the click, `sendHeld`'s write of
        // `wml-sending:<key>`, the box emptying.
        await frame.evaluate(() => {
            const remove = Storage.prototype.removeItem;
            Storage.prototype.removeItem = function (k) { if (String(k).startsWith("wml-sending:")) return; return remove.call(this, k); };
        });
        await frame.locator(".composer .cinput").fill(sent);
        await expect.poll(async () => Object.values(await drafts(frame)), { message: "the text is saved as a draft first" }).toContain(JSON.stringify(sent));
        await frame.locator(".composer .csend").click();
        await expect(frame.locator(".composer .cinput")).toHaveValue("");
        await expect.poll(async () => Object.entries(await drafts(frame)).find(([k]) => k.startsWith("wml-sending:"))?.[1] ?? "", { message: "the send is held in localStorage" }).toContain(sent);
        expect(Object.keys(await drafts(frame)).filter((k) => k.startsWith("wml-draft:")), "the box's own draft is empty").toEqual([]);
        await expect.poll(() => onDisk(dir, "wml-sending:"), { timeout: 30000, message: "the held send reached the profile's localStorage files" }).toBe(true);
        await killBrowser(dir);

        const ext2 = await launch(dir); keep2(ext2);
        const again = await openSession(ext2, task, hash);
        await expect(again.frame.locator(".composer .cinput")).toHaveValue(sent, { timeout: 15000 });
        // Once: the box holds the text a single time (toHaveValue is exact), and the held record was moved into it, not left to come again.
        await expect.poll(async () => Object.keys(await drafts(again.frame)).filter((k) => k.startsWith("wml-sending:")), { message: "no held send is left behind" }).toEqual([]);
        expect(Object.values(await drafts(again.frame)), "the saved draft is the text once").toEqual([JSON.stringify(sent)]);
    });
});

// --- the kill really was a kill ---

test("the control: the killed browser process is gone, and state that must not survive a restart did not", async () => {
    test.setTimeout(120_000);
    await withProfile(async (dir, keep1, keep2) => {
        const task = "draft control row";
        const ext = await launch(dir); keep1(ext);
        const { frame, hash } = await firstSession(ext, task);
        await frame.evaluate(() => {
            sessionStorage.setItem("wml-test-control", "only-this-process");
            localStorage.setItem("wml-test-persist", "on-disk");
        });
        await expect.poll(() => onDisk(dir, "wml-test-persist"), { timeout: 30000, message: "the control's localStorage value reached disk" }).toBe(true);
        const pid = await killBrowser(dir);
        expect(alive(pid), "the browser process is gone before the relaunch").toBe(false);

        const dir2 = dir;
        const ext2 = await launch(dir2); keep2(ext2);
        expect(browserPidOf(dir2), "the relaunch is a different process").not.toBe(pid);
        const again = await openSession(ext2, task, hash);
        const seen = await again.frame.evaluate(() => ({ session: sessionStorage.getItem("wml-test-control"), local: localStorage.getItem("wml-test-persist") }));
        expect(seen.session, "sessionStorage does not survive a restart").toBeNull();
        expect(seen.local, "localStorage does").toBe("on-disk");
    });
});
