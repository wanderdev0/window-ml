// settings.tsx — the popup's settings view, behind the gear: the connection, the permissions and the appearance as rows that open in place, and the way to backup.

import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { SETTING_TEXT } from "../setting-text";
import { ModelPicker } from "../chat/model-picker";
import { IconBack, IconChevron, IconClose } from "../sidebar/icons";
import { SecretInput } from "../sidebar/secret-input";
import { Seg } from "../sidebar/seg";
import { Switch } from "../sidebar/switch";
import { WarnCard } from "../sidebar/settings/settings-row";
import { cursorTipOn, cursorTipPlain } from "../sidebar/ui-kit";
import { browserInfo, extensionDetailsUrl } from "../util";
import { Collapse, IconOpens, StatusLine, say } from "./common";
import { choose, edit, form, models, save, saveAndTest } from "./config";
import { hostLabelOf, localNotice, normDomain } from "./host-access";

/** A group of settings. */
export type Section = "connection" | "permissions" | "appearance";
/** The open group, one at a time. */
export const openSection = signal<Section | null>(null);   // state: ui

/** Open the chat page (the worker focuses it where it is already open), at `address` inside it, and close the popup once it did. */
export function openChat(address = ""): void {
    try {
        chrome.runtime.sendMessage({ type: "OPEN_CHAT_PAGE", payload: { address } }, (resp: { data?: boolean } | undefined) => {
            if (!chrome.runtime.lastError && resp?.data) window.close();
        });
    } catch { /* no runtime channel; the popup stays open so the click can be repeated */ }
}

/** This extension's own page in the browser, in the browser's own scheme (`brave://`, `edge://`): the wrong one is a dead link. */
const detailsUrl = (): string => {
    try { return extensionDetailsUrl(browserInfo(), chrome.runtime.id); } catch { return `chrome://extensions/?id=${chrome.runtime.id}`; }
};

/** Open that page and close the popup; when no tab opens, say the address under `at`. */
export async function openExtensionPage(at: "head" | "incognito"): Promise<void> {
    try { await chrome.tabs.create({ url: detailsUrl() }); window.close(); }
    catch (e: any) {
        say(at, "err", at === "incognito" ? "Open this address yourself and turn on “Allow in Incognito”." : "Open this address yourself.",
            { title: "Problem: the extensions page did not open", address: detailsUrl(), note: String(e?.message || e) });
    }
}

// ---- Google Sheets host access (python_exec `sheet`) ----
// The background CSV fetch needs docs.google.com host permission, which "On click" site access withholds (activeTab covers
// content scripts, not the worker's fetch). Requested with the hosts the export can redirect to, from the click's gesture.
const SHEETS_ORIGINS = ["https://docs.google.com/*", "https://accounts.google.com/*", "https://*.googleusercontent.com/*"];

/** Whether the three hosts are granted; null when the browser has no permissions API, so there is no row. */
const sheets = signal<boolean | null>(null);   // state: cache
/** The browser's own prompt is up. */
const asking = signal(false);   // state: ui
/** Whether the extension is allowed in incognito; null when the browser cannot say. */
const incognito = signal<boolean | null>(null);   // state: cache
/** The granted host patterns; null when the browser cannot list them. */
const origins = signal<string[] | null>(null);   // state: cache
const hostsOpen = signal(false);   // state: ui
const hostInput = signal("");   // state: ui

async function readSheets(): Promise<void> {
    try { sheets.value = await chrome.permissions.contains({ origins: SHEETS_ORIGINS }); }
    catch { sheets.value = null; }
}

/** Turn the Sheets grant on (the browser asks the person) or off. */
async function toggleSheets(): Promise<void> {
    if (sheets.value) {
        let why = "";
        try { await chrome.permissions.remove({ origins: SHEETS_ORIGINS }); } catch (e: any) { why = String(e?.message || e); }
        await readSheets();
        if (sheets.value) say("sheets", "err", "Remove it in the browser's Extensions manager (Site access).", { title: "Problem: Google Sheets access was not removed", ...(why ? { note: why } : {}) });
        else say("sheets", "ok", "");
        return;
    }
    asking.value = true;
    const refused = { title: "Problem: Google Sheets access was not granted" };
    const where = "You can allow it in the browser's Extensions manager (Site access → On all sites).";
    try {
        const granted = await chrome.permissions.request({ origins: SHEETS_ORIGINS });
        sheets.value = granted;
        if (granted) say("sheets", "ok", "Google Sheets access granted.");
        else say("sheets", "err", where, refused);
    } catch (e: any) { say("sheets", "err", where, { ...refused, note: String(e?.message || e) }); }
    asking.value = false;
}

/** Read the three permission rows. */
export function loadPermissions(): void {
    void readSheets();
    try {
        // Callback-style; a missing API (very old builds) or one that throws leaves the row out.
        chrome.extension?.isAllowedIncognitoAccess?.((a: boolean) => { incognito.value = !!a; });
    } catch { incognito.value = null; }
    void readHosts();
}

// ---- per-site host access (agent fetch_url) ----
// "On click" site access withholds the worker's fetch for third-party hosts. The approval card grants a host when a fetch
// to a new site is approved; this is where the grants are seen, added and revoked.
async function readHosts(): Promise<void> {
    try {
        const all = await chrome.permissions.getAll();
        origins.value = (all.origins || []).filter((o) => !SHEETS_ORIGINS.includes(o));   // Sheets has its own row above
    } catch { origins.value = null; }
}

const LOCAL_TITLE = "Warning: a local address";

/** While a host is typed: the warning Add would answer with, when the host it would ask for is not a public address. */
function TypedHostWarning() {
    const host = normDomain(hostInput.value);
    const notice = host ? localNotice(host) : null;
    return notice ? <div class="pm-status carded" role="status" data-local-preview><WarnCard tone="amber" title={LOCAL_TITLE}><span class="pm-msg">{notice}</span></WarnCard></div> : null;
}

/** Ask the browser for the typed host. */
async function addHost(): Promise<void> {
    const host = normDomain(hostInput.value);
    if (!host) { say("host", "err", "Enter a valid hostname, e.g. raw.githubusercontent.com"); return; }
    try {
        const granted = await chrome.permissions.request({ origins: [`https://${host}/*`] });
        const notice = granted ? localNotice(host) : null;
        if (notice) say("perms", "warn", notice, { title: LOCAL_TITLE });
        else say(granted ? "perms" : "host", granted ? "ok" : "err", granted ? `Granted ${host}.` : "Not granted.");
        if (granted) hostInput.value = "";
        await readHosts();
    } catch (e: any) { say("host", "err", `Couldn't request access: ${e?.message || e}.`); }
}

/** Revoke a granted pattern, and leave focus in the box. */
async function revokeHost(origin: string): Promise<void> {
    try { await chrome.permissions.remove({ origins: [origin] }); } catch { /* the list is read again and still shows it */ }
    say("perms", "ok", "");
    await readHosts();
    document.getElementById("hostDomain")?.focus({ preventScroll: true });
}

/** The granted hosts as chips, or the line that stands in for them. */
function HostList({ list }: { list: string[] }) {
    if (list.includes("<all_urls>")) return <div class="pm-hint">Access to <b class="pm-k">all sites</b> is granted (browser Site access → “On all sites”), so every fetch is allowed.</div>;
    if (!list.length) return <div class="pm-hint">No sites granted yet — the agent asks the first time it fetches each new one.</div>;
    return (
        <div class="fh-list">{list.map((origin) => (
            <span key={origin} class="fh-chip">
                <span class="fh-host">{hostLabelOf(origin)}</span>
                <button type="button" class="icon-btn fh-x" aria-label={`Revoke ${hostLabelOf(origin)}`} {...cursorTipPlain(`Revoke ${hostLabelOf(origin)}`)} onClick={() => void revokeHost(origin)}><IconClose /></button>
            </span>
        ))}</div>
    );
}

/** The fetch hosts' one-line count, on the row that opens them. */
function hostsSay(list: string[]): string {
    if (list.includes("<all_urls>")) return "Every site: the browser grants them all.";
    return list.length ? `${list.length} ${list.length === 1 ? "site" : "sites"} the agent's fetch_url may read.` : "No site granted yet.";
}

/** The Permissions group. A row whose browser API is missing is not drawn. */
function Permissions() {
    const s = sheets.value, inc = incognito.value, list = origins.value;
    const rows: ComponentChildren[] = [];
    if (s !== null) rows.push(
        <div id="sheetsSection" key="sheets">
            <div class="sv-perm">
                <div id="sheetsHint" class="pm-hint"><b class="pm-k">Google Sheets.</b> Lets python_exec load a sheet as a DataFrame.</div>
                <span {...cursorTipOn("Grant host access to Google Sheets (docs.google.com)")}>
                    <Switch data-grant="sheets" aria-label="Google Sheets access" checked={s} busy={asking.value} disabled={asking.value} onClick={(e) => { e.preventDefault(); void toggleSheets(); }} />
                </span>
            </div>
            <StatusLine at="sheets" />
        </div>);
    if (inc !== null) rows.push(
        <div id="incognitoSection" key="incognito">
            <div class="sv-perm">
                <div id="incognitoHint" class="pm-hint"><b class="pm-k">Incognito rendering.</b> {inc ? "On: a rendered fetch can load a page privately." : "Lets a rendered fetch load a page privately."} Set in the browser's extension page<span class="sv-out"><IconOpens /></span></div>
                {/* The browser alone changes it: the switch shows what it says, and a click opens the page that has it. */}
                <span {...cursorTipOn("Open the browser's extension settings to allow Incognito")}>
                    <Switch data-grant="incognito" aria-label="Incognito rendering" checked={inc} onClick={(e) => { e.preventDefault(); void openExtensionPage("incognito"); }} />
                </span>
            </div>
            <StatusLine at="incognito" />
        </div>);
    if (list !== null) rows.push(
        <div id="hostSection" key="hosts">
            <button type="button" id="hostRow" class="sv-link-row" aria-expanded={hostsOpen.value} onClick={() => { hostsOpen.value = !hostsOpen.value; }}>
                <span class="pm-hint"><b class="pm-k">Site access (agent fetches).</b> <span id="hostsSay">{hostsSay(list)}</span></span>
                <span class="ic st-chev"><IconChevron /></span>
            </button>
            <Collapse open={hostsOpen.value}>
                <div class="fh">
                    <div class="pm-hint">Approving a fetch grants that host. Add or revoke them here; independent of the browser's “On all sites” setting.</div>
                    <div class="fh-add">
                        <input id="hostDomain" type="text" aria-label="Hostname to add" placeholder="Type a hostname to add…" value={hostInput.value}
                            onInput={(e) => { hostInput.value = e.currentTarget.value; }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addHost(); } }} />
                        <button type="button" id="hostAdd" class="pm-btn" onClick={() => void addHost()}>Add</button>
                    </div>
                    <TypedHostWarning />
                    <StatusLine at="host" />
                    <div id="hostList"><HostList list={list} /></div>
                </div>
            </Collapse>
        </div>);
    return <>{rows.flatMap((r, i) => i ? [<div class="pm-sep" key={`sep${i}`} />, r] : [r])}<StatusLine at="perms" /></>;
}

/** The connection fields, held until Save. */
function Connection() {
    const f = form.value;
    return (
        <>
            <label for="chatUrl">{SETTING_TEXT.chatUrl!.name}</label>
            <input id="chatUrl" type="text" placeholder="http://localhost:3000/api/chat/completions" value={f.chatUrl} onInput={(e) => edit({ chatUrl: e.currentTarget.value })} />
            <div class="pm-hint">OpenWebUI: /api/chat/completions · Ollama passthrough: /ollama/api/chat</div>
            <label for="apiKey">{SETTING_TEXT.apiKey!.name}</label>
            <SecretInput id="apiKey" placeholder="sk-..." value={f.apiKey} onInput={(e) => edit({ apiKey: e.currentTarget.value })} />
            <div class="pm-hint">OpenWebUI → Settings → Account → API keys (skip for a keyless local server)</div>
            <label>{SETTING_TEXT.apiFormat!.name}</label>
            <Seg name="apiFormat" label={SETTING_TEXT.apiFormat!.name} options={[{ value: "openai", label: "OpenAI" }, { value: "ollama", label: "Ollama native" }]} value={f.apiFormat} onChange={(v) => edit({ apiFormat: v })} />
            <div class="pm-hint">{SETTING_TEXT.apiFormat!.tip}</div>
            <label>{SETTING_TEXT.model!.name}</label>
            <div id="model" class="sv-model" data-value={f.model}>
                <ModelPicker models={models.value.map((id) => ({ id }))} value={f.model} onChange={(id) => edit({ model: id.trim() })} custom defaultLabel="The server's default" />
            </div>
            <label>{SETTING_TEXT.defaultModelVision!.name}</label>
            <Seg name="vision" label={SETTING_TEXT.defaultModelVision!.name} options={[{ value: "", label: "Auto-detect" }, { value: "yes", label: "Yes" }, { value: "no", label: "No" }]} value={f.defaultModelVision} onChange={(v) => edit({ defaultModelVision: v })} />
            <div class="pm-hint">For a cloud model the extension can't probe (e.g. GPT-4o). Ollama models are auto-detected, so this is ignored for them.</div>
            <div class="sv-actions">
                <button type="button" id="test" class="pm-btn primary" {...cursorTipOn("Saves, then sends a test prompt")} onClick={() => void saveAndTest()}>Save &amp; Test</button>
                <button type="button" id="save" class="pm-btn" {...cursorTipOn("Save without testing")} onClick={() => void save()}>Save</button>
            </div>
            <StatusLine at="conn" />
        </>
    );
}

/** The appearance choices, each saved as it is made. */
function Appearance() {
    const f = form.value;
    return (
        <>
            <label>{SETTING_TEXT.theme!.name}</label>
            <Seg name="theme" label={SETTING_TEXT.theme!.name} options={[{ value: "auto", label: "Auto" }, { value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} value={f.theme} onChange={(v) => choose("theme", v)} />
            <label>{SETTING_TEXT.debugMode!.name}</label>
            <Seg name="debugMode" label={SETTING_TEXT.debugMode!.name} options={[{ value: "off", label: "Off" }, { value: "overlay", label: "Sidebar" }, { value: "devtools", label: "DevTools" }]} value={f.debugMode} onChange={(v) => choose("debugMode", v)} />
            <div class="pm-hint">Where the ml-call debug log renders: a slide-out on every page, or the “window.ml” tab in DevTools.</div>
            <label>Agent HUD</label>
            <Seg name="agentHud" label="Agent HUD" options={[{ value: "progress", label: "Progress" }, { value: "quiet", label: "Quiet" }]} value={f.agentHud} onChange={(v) => choose("agentHud", v)} />
            <div class="pm-hint"><b class="pm-k">Progress</b> shows a small pill in the corner while an agent runs. <b class="pm-k">Quiet</b> hides it; an approval or the answer still shows.</div>
            <label>{SETTING_TEXT.cardCorner!.name}</label>
            {/* Laid out as the four corners of the screen. */}
            <Seg name="cardCorner" cls="corners" label={SETTING_TEXT.cardCorner!.name} options={[{ value: "top-left", label: "Top left" }, { value: "top-right", label: "Top right" }, { value: "bottom-left", label: "Bottom left" }, { value: "bottom-right", label: "Bottom right" }]} value={f.cardCorner} onChange={(v) => choose("cardCorner", v)} />
            <label class="sv-perm">
                <span class="pm-hint">{SETTING_TEXT.agentHudInDevtools!.name}</span>
                <Switch data-setting="agentHudInDevtools" aria-label={SETTING_TEXT.agentHudInDevtools!.name} checked={f.agentHudInDevtools} onChange={(e) => choose("agentHudInDevtools", e.currentTarget.checked)} />
            </label>
        </>
    );
}

/** One group: its row, naming what is chosen, and its body. */
function Group({ id, row, title, value, tone, children }: { id: Section; row?: string; title: string; value: string; tone?: "ok" | "todo"; children: ComponentChildren }) {
    const open = openSection.value === id;
    return (
        <div class="sv-sec">
            <button type="button" id={row} class="sv-row" data-sec={id} aria-expanded={open} onClick={() => { openSection.value = open ? null : id; }}>
                <span class="sv-t">{title}</span><span class={`sv-v${tone ? ` ${tone}` : ""}`}>{value}</span><span class="ic st-chev"><IconChevron /></span>
            </button>
            <Collapse id={`sec-${id}`} open={open}><div class="sv-body">{children}</div></Collapse>
        </div>
    );
}

/** What the Connection row says: a call to set it up, or the host that is wired up. */
function connectionSays(url: string): { value: string; tone: "ok" | "todo" } {
    if (!url) return { value: "① Set up your connection", tone: "todo" };
    let host = url;
    try { host = new URL(url).host || url; } catch { /* keep the raw string */ }
    return { value: `✓ ${host}`, tone: "ok" };
}

/**
 * The settings view.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 */
export function Settings({ onBack }: { onBack: () => void }) {
    const conn = connectionSays(form.value.chatUrl.trim());
    const theme = { dark: "Dark", light: "Light", auto: "Auto" }[form.value.theme] ?? "Auto";
    return (
        <>
            <div class="sv-head"><button type="button" id="configBack" class="icon-btn" aria-label="Back" {...cursorTipOn("Back")} onClick={onBack}><IconBack /></button><b>Settings</b></div>
            <div class="sv-card">
                <Group id="connection" row="connStatus" title="Connection" value={conn.value} tone={conn.tone}><Connection /></Group>
                <Group id="permissions" title="Permissions" value=""><Permissions /></Group>
                <Group id="appearance" title="Appearance" value={theme}><Appearance /></Group>
                <div class="sv-sec">
                    {/* Backup and restore live in the chat page's Settings → Extension: a popup closes when a file chooser takes focus. */}
                    <button type="button" id="openBackup" class="sv-row" {...cursorTipOn("Back up or restore your sessions and settings.")} onClick={() => openChat("settings/extension/backup")}>
                        <span class="sv-t">Backup and restore</span><span class="sv-v">chat page</span><span class="ic"><IconOpens /></span>
                    </button>
                </div>
            </div>
        </>
    );
}
