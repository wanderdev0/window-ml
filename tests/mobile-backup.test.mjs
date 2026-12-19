// mobile-backup.test.mjs — the phone app keeps drafts out of the OS's backups (docs/spec/DRAFTS.md, "OS backups"):
// mobile/scripts/check-backup.mjs fails when app.json stops excluding AsyncStorage from iCloud, drops expo-secure-store,
// or the backup rules that plugin ships start including anything but `sharedpref`. The pure checks take file contents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { checkAppJson, checkBackupRules, checkDataExtractionRules } from "../mobile/scripts/check-backup.mjs";

const rel = (p) => new URL(`../mobile/${p}`, import.meta.url);
const XML = "node_modules/expo-secure-store/android/src/main/res/xml/";
const appJson = JSON.parse(readFileSync(rel("app.json"), "utf8"));
const asText = (mut) => { const c = structuredClone(appJson); mut(c.expo); return JSON.stringify(c); };

const BACKUP = `<full-backup-content><include domain="sharedpref" path="."/><exclude domain="sharedpref" path="SecureStore"/></full-backup-content>`;
const EXTRACT = (cloud, transfer) => `<data-extraction-rules>${cloud}${transfer}</data-extraction-rules>`;
const CLOUD = `<cloud-backup><include domain="sharedpref" path="."/></cloud-backup>`;
const TRANSFER = `<device-transfer><include domain="sharedpref" path="."/></device-transfer>`;

// --- app.json ---

test("the real app.json excludes AsyncStorage from iCloud explicitly and lists expo-secure-store", () => {
    assert.deepEqual(checkAppJson(readFileSync(rel("app.json"), "utf8")), []);
    assert.equal(appJson.expo.ios.infoPlist.RCTAsyncStorageExcludeFromBackup, true);
});

test("app.json fails when the exclusion key is missing, false, or its infoPlist is gone", () => {
    for (const mut of [
        (e) => { delete e.ios.infoPlist.RCTAsyncStorageExcludeFromBackup; },
        (e) => { e.ios.infoPlist.RCTAsyncStorageExcludeFromBackup = false; },
        (e) => { e.ios.infoPlist.RCTAsyncStorageExcludeFromBackup = "true"; },
        (e) => { delete e.ios.infoPlist; },
    ]) assert.match(checkAppJson(asText(mut)).join("\n"), /RCTAsyncStorageExcludeFromBackup/);
});

test("app.json fails when expo-secure-store is not among the plugins (bare or with options)", () => {
    const without = asText((e) => { e.plugins = e.plugins.filter((p) => (Array.isArray(p) ? p[0] : p) !== "expo-secure-store"); });
    assert.match(checkAppJson(without).join("\n"), /expo-secure-store/);
    assert.deepEqual(checkAppJson(asText((e) => { e.plugins = [["expo-secure-store", {}], ...e.plugins.filter((p) => p !== "expo-secure-store")]; })), []);
    assert.match(checkAppJson("{not json").join("\n"), /not JSON/);
});

// --- the rules expo-secure-store ships ---

test("backup rules: sharedpref-only passes; another domain, or no element, fails", () => {
    assert.deepEqual(checkBackupRules(BACKUP), []);
    for (const domain of ["database", "file", "root", "external"]) {
        assert.match(checkBackupRules(BACKUP.replace("</full-backup-content>", `<include domain="${domain}" path="."/></full-backup-content>`)).join("\n"), /more than sharedpref/, domain);
    }
    assert.match(checkBackupRules(BACKUP.replace('<include domain="sharedpref" path="."/>', '<include path="."/>')).join("\n"), /more than sharedpref/, "an include with no domain");
    assert.match(checkBackupRules("<other/>").join("\n"), /no <full-backup-content>/);
});

test("data-extraction rules: both cloud-backup and device-transfer are checked, and both must be there", () => {
    assert.deepEqual(checkDataExtractionRules(EXTRACT(CLOUD, TRANSFER)), []);
    const bad = (t) => t.replace("</", '<include domain="database" path="."/></');
    assert.match(checkDataExtractionRules(EXTRACT(bad(CLOUD), TRANSFER)).join("\n"), /cloud-backup.*database/);
    assert.match(checkDataExtractionRules(EXTRACT(CLOUD, bad(TRANSFER).replace("database", "file"))).join("\n"), /device-transfer.*file/);
    assert.match(checkDataExtractionRules(EXTRACT(CLOUD, "")).join("\n"), /no <device-transfer>/);
    assert.match(checkDataExtractionRules(EXTRACT("", TRANSFER)).join("\n"), /no <cloud-backup>/);
});

test("a second cloud-backup, device-transfer or full-backup-content element is read too, not only the first", () => {
    const bad = (t) => t.replace("</", '<include domain="database" path="."/></');
    assert.match(checkDataExtractionRules(EXTRACT(CLOUD + bad(CLOUD), TRANSFER)).join("\n"), /cloud-backup.*database/);
    assert.match(checkDataExtractionRules(EXTRACT(CLOUD, TRANSFER + bad(TRANSFER))).join("\n"), /device-transfer.*database/);
    assert.match(checkBackupRules(BACKUP + bad(BACKUP)).join("\n"), /database/);
});

// --- the shipped files ---

const installed = existsSync(rel(XML + "secure_store_backup_rules.xml"));
test(installed ? "the installed expo-secure-store's backup and data-extraction rules include only sharedpref" : "SKIPPED: mobile/node_modules/expo-secure-store is not installed (run npm ci in mobile/); the shipped XML was NOT checked", { skip: !installed }, () => {
    assert.deepEqual(checkBackupRules(readFileSync(rel(XML + "secure_store_backup_rules.xml"), "utf8")), []);
    assert.deepEqual(checkDataExtractionRules(readFileSync(rel(XML + "secure_store_data_extraction_rules.xml"), "utf8")), []);
});
