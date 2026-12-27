// config.ts — the popup's copy of the stored settings: loading them, the theme on <html>, what saves at once and what waits for Save, the server's model list and Save & Test.

import { signal } from "@preact/signals";
import type { MlConfig, Theme } from "../contract/contract-config";
import { DEFAULT_CONFIG } from "../contract/contract-config";
import { generatesText } from "../contract/contract-server";
import { say, send, status } from "./common";

/** The settings the popup shows, as stored. */
export type PopupConfig = Pick<MlConfig, "chatUrl" | "apiKey" | "model" | "apiFormat" | "defaultModelVision" | "theme" | "debugMode" | "agentHud" | "cardCorner" | "agentHudInDevtools">;

/** What the controls show now. The connection fields are held here until Save; the rest is written as it changes. */
export const form = signal<PopupConfig>({ ...DEFAULT_CONFIG });   // state: ui
/** The chat models the server lists. */
export const models = signal<string[]>([]);   // state: cache

/** Which keys Save writes, and which are written the moment they change. */
let saved: readonly (keyof PopupConfig)[] = [];   // state: fixed
let live: readonly (keyof PopupConfig)[] = [];   // state: fixed

const themeMedia = window.matchMedia("(prefers-color-scheme: dark)");
/** Set the theme on <html>: the stored choice, or the system's under "auto". */
function applyTheme(pref: Theme): void {
    document.documentElement.dataset.theme = pref === "light" || pref === "dark" ? pref : themeMedia.matches ? "dark" : "light";
}

/** Set fields, applying a theme among them. */
export function edit(patch: Partial<PopupConfig>): void {
    form.value = { ...form.value, ...patch };
    if (patch.theme !== undefined) applyTheme(patch.theme);
}

/** Set one field and write it to storage at once (appearance: no Save needed). */
export function choose<K extends keyof PopupConfig>(key: K, value: PopupConfig[K]): void {
    edit({ [key]: value } as Partial<PopupConfig>);
    void chrome.storage.sync.set({ [key]: value });
}

/**
 * Read the stored settings and keep them current while the popup is open.
 * @param fields the keys Save writes
 * @param atOnce the keys written as they change
 * @returns the stored settings
 */
export async function loadConfig(fields: readonly (keyof PopupConfig)[], atOnce: readonly (keyof PopupConfig)[]): Promise<PopupConfig> {
    saved = fields; live = atOnce;
    themeMedia.addEventListener("change", () => { if ((form.value.theme || "auto") === "auto") applyTheme("auto"); });
    // Reflect changes made elsewhere while the popup is open (ml.setModel(), DevTools Settings).
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "sync") return;
        const patch: Record<string, unknown> = {};
        for (const key of [...saved, ...live]) if (changes[key]?.newValue !== undefined) patch[key] = changes[key].newValue;
        edit(patch as Partial<PopupConfig>);
    });
    const config = await chrome.storage.sync.get(DEFAULT_CONFIG) as MlConfig;
    const patch: Record<string, unknown> = {};
    for (const key of [...saved, ...live]) patch[key] = config[key];
    edit(patch as Partial<PopupConfig>);
    return form.value;
}

/** The fields Save writes, their text trimmed. */
function fieldsToSave(): Record<string, unknown> {
    return Object.fromEntries(saved.map((key) => { const v = form.value[key]; return [key, typeof v === "string" ? v.trim() : v]; }));
}

/** Write the Save fields. */
export async function save(): Promise<void> {
    await chrome.storage.sync.set(fieldsToSave());
    say("conn", "ok", "Saved.");
}

/** Write the Save fields, then send a test prompt through the worker and say what came back. */
export async function saveAndTest(): Promise<void> {
    await chrome.storage.sync.set(fieldsToSave());
    say("conn", "busy", "Saved. Testing chat endpoint…");
    const r = await send<string>("FETCH_LLM", { messages: [{ role: "user", content: "Reply with exactly: OK" }] });
    if (r.error !== undefined) say("conn", "err", r.error, { title: "Problem: the connection test failed" });
    else say("conn", "ok", `Test OK — extracted response:\n${r.data}`);
}

/** Ask the worker for the server's models, with the fields' URL and key, so the list loads before Save. */
export async function loadModels(): Promise<void> {
    const chatUrl = form.value.chatUrl.trim(), apiKey = form.value.apiKey.trim();
    say("conn", "busy", "Loading models…");
    const loading = status.value;
    // `kinds: true` also reports capabilities so EMBEDDING models stay out of the list: choosing one fails at request
    // time with nothing to explain why.
    const r = await send<string[]>("LIST_MODELS", { chatUrl, apiKey, kinds: true }) as { data?: string[]; error?: string; kinds?: Record<string, string[] | null> };
    if (r.error !== undefined) { say("conn", "err", `Failed to load models: ${r.error}`); return; }
    // Requires `completion` rather than excluding `embedding`: an embedding model can advertise other capabilities too.
    // Unknown passes, so a model we could not interrogate is never hidden.
    const kinds = r.kinds ?? {};
    const list = (r.data ?? []).filter((m) => generatesText(kinds[m] ?? null));
    models.value = list;
    if (!form.value.model && list.length) edit({ model: list[0] });
    if (status.value === loading) status.value = null;
}
