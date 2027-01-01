// popup.ts — the toolbar popup's entry: which settings it edits, what it reads as it opens, and the app drawn into popup.html. Talks to background.ts via chrome.runtime for privileged work; the views are src/popup/.

// The popup is a QUICK LAUNCHER: what waits for the person, stop and free, this site, and behind the gear the connection
// (the bare minimum to work), the grants and the appearance. Everything else — OCR/utility/grounding/model filter/
// auto-approve — lives in the DevTools Settings.

import { h, render } from "preact";
import { Popup, view } from "./popup/app";
import { loadConfig, loadModels, type PopupConfig } from "./popup/config";
import { refreshVram } from "./popup/manage";
import { loadPermissions, openSection } from "./popup/settings";
import { loadBring } from "./popup/site-bring";
import { afterSiteEdit, loadSite, siteOrigin } from "./popup/site-card";
import { loadWaiting, reloadRequests } from "./popup/waiting";

/** What Save and Save & Test write. */
const FIELDS: (keyof PopupConfig)[] = ["chatUrl", "apiKey", "model", "apiFormat", "defaultModelVision", "theme", "debugMode"];
/** The Agent HUD's preferences, each written as it changes (mirrored from DevTools Settings → Appearance). */
const AT_ONCE: (keyof PopupConfig)[] = ["agentHud", "cardCorner", "agentHudInDevtools"];

/** Draw the popup, then read what it shows. */
async function open(): Promise<void> {
    const config = await loadConfig(FIELDS, AT_ONCE);
    // With no connection yet there is nothing else to do, so the settings open on it.
    if (!config.chatUrl.trim()) { view.value = "settings"; openSection.value = "connection"; }
    render(h(Popup, null), document.getElementById("app")!);
    void loadModels();
}

// An edit of this site may answer what was waiting.
afterSiteEdit(() => { void reloadRequests(); });
void open();
void refreshVram();
loadPermissions();
// The sessions are asked for once, so the row has its count; a tab with no site has no card to draw it in.
void loadSite().then(() => { if (siteOrigin.value) void loadBring(); return loadWaiting(); });
