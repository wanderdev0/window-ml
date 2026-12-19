// check-backup.mjs — PINS WHAT THE OS BACKS UP OF THE PHONE APP: drafts live in AsyncStorage, which stays out of iCloud and
// Android Auto Backup only while three things hold (docs/spec/DRAFTS.md, "OS backups"): app.json sets the iOS key
// RCTAsyncStorageExcludeFromBackup to true, expo-secure-store's config plugin is in app.json (it installs the Android
// backup rules), and the rules it ships include nothing but `sharedpref`. Exits non-zero, saying which, when one breaks.
// Run: node mobile/scripts/check-backup.mjs (CI runs it in `mobile-bundle`, after the mobile `npm ci`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const XML_DIR = "../node_modules/expo-secure-store/android/src/main/res/xml/";

/** Problems with app.json's text: the iOS exclusion key must be true and expo-secure-store must be a plugin. */
export function checkAppJson(text) {
    let cfg;
    try { cfg = JSON.parse(text); } catch (e) { return [`app.json is not JSON: ${e.message}`]; }
    const expo = cfg?.expo ?? {};
    const problems = [];
    if (expo.ios?.infoPlist?.RCTAsyncStorageExcludeFromBackup !== true) problems.push("app.json: expo.ios.infoPlist.RCTAsyncStorageExcludeFromBackup must be true");
    const plugins = Array.isArray(expo.plugins) ? expo.plugins : [];
    if (!plugins.some((p) => (Array.isArray(p) ? p[0] : p) === "expo-secure-store")) problems.push('app.json: expo.plugins must include "expo-secure-store"');
    return problems;
}

/** The inner text of EVERY such element, joined, or null when there is none: a second element must not hide an include. */
function section(xml, tag) {
    const all = [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
    return all.length ? all.join("\n") : null;
}

/** Every `<include>` in `body` that does not name domain="sharedpref" (an include with no domain counts as one). */
function foreignIncludes(body) {
    return [...body.matchAll(/<include\b[^>]*>/g)].map((m) => m[0]).filter((t) => !/\bdomain\s*=\s*"sharedpref"/.test(t));
}

/** Problems with the Android full-backup-content rules (Android 11 and lower). */
export function checkBackupRules(xml) {
    const body = section(xml, "full-backup-content");
    if (body === null) return ["secure_store_backup_rules.xml: no <full-backup-content> element"];
    return foreignIncludes(body).map((t) => `secure_store_backup_rules.xml: ${t} includes more than sharedpref`);
}

/** Problems with the Android data-extraction rules (Android 12 and higher): both cloud-backup and device-transfer. */
export function checkDataExtractionRules(xml) {
    const problems = [];
    for (const tag of ["cloud-backup", "device-transfer"]) {
        const body = section(xml, tag);
        if (body === null) { problems.push(`secure_store_data_extraction_rules.xml: no <${tag}> element`); continue; }
        for (const t of foreignIncludes(body)) problems.push(`secure_store_data_extraction_rules.xml (${tag}): ${t} includes more than sharedpref`);
    }
    return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const problems = [
        ...checkAppJson(readFileSync(here("../app.json"), "utf8")),
        ...checkBackupRules(readFileSync(here(XML_DIR + "secure_store_backup_rules.xml"), "utf8")),
        ...checkDataExtractionRules(readFileSync(here(XML_DIR + "secure_store_data_extraction_rules.xml"), "utf8")),
    ];
    if (problems.length) {
        console.error("check-backup: the OS backup pins do not hold:\n" + problems.map((p) => "  " + p).join("\n"));
        process.exit(1);
    }
    console.log("check-backup: ok");
}
