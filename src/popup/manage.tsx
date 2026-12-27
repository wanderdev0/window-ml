// manage.tsx — the popup's Manage card: stopping every agent run, and the models resident in the server's VRAM with their unloads.

import { signal } from "@preact/signals";
import type { LoadedModel, OllamaInfo } from "../contract/contract-server";
import { fmtCtx } from "../contract/contract-config";
import { formatBytes } from "../resource/resource-model";
import { parseInfo } from "../resource/resource-capacity";
import { IconClose } from "../sidebar/icons";
import { cursorTipOn, cursorTipPlain } from "../sidebar/ui-kit";
import { StatusLine, say, send } from "./common";

/** What is loaded, or null when the server cannot say (not Ollama): the block is then not drawn. */
const loaded = signal<LoadedModel[] | null>(null);   // state: cache
/** The GPUs' total memory in bytes, or null when the server does not report it: no bar is drawn then. */
const capacity = signal<number | null>(null);   // state: cache

/** The bar's and the rows' colours, by position. */
const SWATCH = ["#818cf8", "#34d399", "#f472b6", "#fbbf24", "#60a5fa"];

/** Read what is resident (`OLLAMA_PS`); null when there is no Ollama backend to report on. */
async function readLoaded(): Promise<LoadedModel[] | null> {
    const r = await send<LoadedModel[]>("OLLAMA_PS", {});
    loaded.value = r.error !== undefined ? null : r.data ?? [];
    return loaded.value;
}

/** Read what is resident and, on a server that says, the box's GPU memory. */
export async function refreshVram(): Promise<void> {
    if (await readLoaded() === null) return;
    const r = await send<OllamaInfo | null>("OLLAMA_INFO", {});
    const total = parseInfo(r.data)?.devices.reduce((sum, d) => sum + d.totalBytes, 0) ?? 0;
    capacity.value = total > 0 ? total : null;
}

/** Unload one model, or every one with none named, and read again until it is gone. */
async function unload(model?: string): Promise<void> {
    say("manage", "busy", "Unloading models…");
    const r = await send<string[]>("OLLAMA_UNLOAD", model === undefined ? {} : { model });
    if (r.error !== undefined) say("manage", "err", `Unload failed: ${r.error}`);
    else if (!r.data?.length) say("manage", "ok", "Nothing was loaded.");
    else say("manage", "ok", `Unloaded: ${r.data.join(", ")}`);
    // Eviction is async on the server: right after the unload returns, /api/ps often still lists the model. Read a few
    // times until it is gone (or give up), so the readout reflects reality.
    const gone = (list: LoadedModel[] | null): boolean => !list?.some((m) => model === undefined || m.model === model);
    let list = await readLoaded();
    for (let i = 0; i < 4 && !gone(list); i++) {
        await new Promise((res) => setTimeout(res, 500));
        list = await readLoaded();
    }
}

/** Abort every in-flight background run and purge any saved state: the panic button for a run with no visible surface. */
async function stopAllRuns(): Promise<void> {
    say("manage", "busy", "Stopping agent runs…");
    const r = await send<{ cancelled?: number }>("CANCEL_ALL_RUNS");
    if (r.error !== undefined) { say("manage", "err", `Failed: ${r.error}`); return; }
    const n = r.data?.cancelled || 0;
    say("manage", "ok", n ? `Stopped ${n} agent run${n === 1 ? "" : "s"}.` : "No agent runs were active.");
}

/** One resident model: its colour, name, context, any spill to the host, and its size, which gives way to Unload. */
function ModelRow({ m, color }: { m: LoadedModel; color: string }) {
    const spilt = m.sizeBytes != null && m.vramBytes != null && m.sizeBytes > m.vramBytes ? m.sizeBytes - m.vramBytes : 0;
    return (
        <div class="vr-row">
            {/* The name and the rest are two items: a name that does not fit beside its chips keeps its line, whole, and the rest goes under it. */}
            <span class="vr-id">
                <span class="vr-sw" style={{ background: color }} />
                <span class="vr-name" {...cursorTipPlain(m.model)}>{m.model}</span>
            </span>
            <span class="vr-meta">
                {m.contextLength ? <span class="vr-chip">{fmtCtx(m.contextLength)} ctx</span> : null}
                {spilt ? <span class="vr-chip warn" {...cursorTipOn(`${formatBytes(spilt)} of it is in system RAM, so it runs slower`)}>{Math.round((spilt / m.sizeBytes!) * 100)}% CPU</span> : null}
                <span class="vr-end">
                    <span class="vr-size">{formatBytes(m.vramBytes)}</span>
                    <button type="button" class="icon-btn vr-x" aria-label={`Unload ${m.model}`} {...cursorTipOn("Unload")} onClick={() => void unload(m.model)}><IconClose /></button>
                </span>
            </span>
        </div>
    );
}

/** The VRAM block: how much is in use (of the box's capacity when the server says it), a bar split by model, a row each. */
function Vram() {
    const list = loaded.value;
    const total = capacity.value;
    const used = (list ?? []).reduce((sum, m) => sum + (m.vramBytes ?? 0), 0);
    const use = !list?.length ? "Nothing loaded" : total ? `${formatBytes(used)} of ${formatBytes(total)}` : `${formatBytes(used)} in use`;
    return (
        <div id="vramSection" style={{ display: list ? "block" : "none" }}>
            <div class="pm-sep" />
            <div class="vr-head">
                <b class="pm-k">VRAM</b>
                <span class="vr-use">{use}</span>
                <button type="button" id="refreshVram" class="icon-btn" aria-label="Refresh VRAM usage" {...cursorTipOn("Refresh VRAM usage")} onClick={() => void refreshVram()}>
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" /></svg>
                </button>
                {list?.length ? <button type="button" id="unload" class="pm-btn" {...cursorTipOn("Evict all loaded models from VRAM")} onClick={() => void unload()}>Free all</button> : null}
            </div>
            {total && list?.length ? (
                <div class="vr-bar" role="img" aria-label={use}>{list.map((m, i) => <span key={m.model} style={{ width: `${((m.vramBytes ?? 0) / total) * 100}%`, background: SWATCH[i % SWATCH.length] }} />)}</div>
            ) : null}
            <div class="vr-list">{(list ?? []).map((m, i) => <ModelRow key={m.model} m={m} color={SWATCH[i % SWATCH.length]} />)}</div>
        </div>
    );
}

/**
 * The card: Stop all, the VRAM block, and what the last of them did.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 */
export function ManageCard() {
    return (
        <div class="pm-card">
            <div class="pm-card-h">Manage</div>
            <div class="pm-manage-row">
                <div class="pm-hint"><b class="pm-k">Agent runs.</b> Stop every background run and clear any that would auto-resume: the panic button for a run you can't reach.</div>
                <button type="button" id="stopAllRuns" class="pm-btn" {...cursorTipOn("Abort all in-flight agent runs and clear their saved state")} onClick={() => void stopAllRuns()}>Stop all</button>
            </div>
            <Vram />
            <StatusLine at="manage" />
        </div>
    );
}
