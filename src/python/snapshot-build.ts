// snapshot-build.ts — what a saved Python state is bound to beside its own bytes: the files the sandbox boots from, and the browser it ran in.

import type { BrowserRow, BuildRow } from "./snapshot-host";

/** The file `build.mjs` writes beside the bundles: the sha256 of every file of ours the sandbox starts from. */
export const PYTHON_BUILD_FILE = "python-build.json";

/** The build's own list, or a throw when it cannot be read: an image is never bound to, or matched with, an unknown build. */
export async function readBuildRow(get: () => Promise<unknown>): Promise<BuildRow> {
    const row = await get();
    const entries = row && typeof row === "object" && !Array.isArray(row) ? Object.entries(row) : [];
    if (!entries.length || entries.some(([, v]) => typeof v !== "string" || !v)) throw new Error("the build's file list could not be read");
    return row as BuildRow;
}

/** What `navigator.userAgentData` gives, as far as it is read here. */
export interface AgentData { getHighEntropyValues(hints: string[]): Promise<{ architecture?: unknown; platform?: unknown; platformVersion?: unknown; fullVersionList?: unknown }> }

/** The browser and the machine, or null when the browser left any of it out. The version is the entry branded `Chromium`. */
export async function readBrowserRow(data: AgentData | undefined): Promise<BrowserRow | null> {
    try {
        const v = await data?.getHighEntropyValues(["architecture", "platform", "fullVersionList"]);
        const list = Array.isArray(v?.fullVersionList) ? v.fullVersionList as { brand?: unknown; version?: unknown }[] : [];
        const version = list.find((b) => b?.brand === "Chromium")?.version, os = v?.platform, arch = v?.architecture;
        return [version, os, arch].every((x) => typeof x === "string" && x !== "") ? { version, os, arch } as BrowserRow : null;
    } catch { return null; }
}

/** Is a row an image was written with the one here now: the same names, each with the same value, and not empty. */
export const sameRow = (a: unknown, b: Readonly<Record<string, string>>): boolean => {
    if (!a || typeof a !== "object") return false;
    const r = a as Record<string, unknown>, keys = Object.keys(b);
    return keys.length > 0 && Object.keys(r).length === keys.length && keys.every((k) => typeof b[k] === "string" && b[k] !== "" && r[k] === b[k]);
};

/**
 * The cheap check, with no boot and no key: why an image cannot be used here, or null when nothing in its record says so.
 * It reads the record alone and trusts nothing in it: an image that passes is still checked whole at its restore.
 * @param record the record's bytes, or null when the file could not be taken apart
 * @param browser the browser here, or null when it could not be read, and then it is not compared
 */
export function staleState(record: Uint8Array | null, build: BuildRow, browser: BrowserRow | null): "unreadable" | "build-changed" | "browser" | null {
    let r: { v?: unknown; build?: unknown; browser?: unknown } | null = null;
    try { r = record && JSON.parse(new TextDecoder().decode(record)); } catch { /* unreadable */ }
    if (!r || typeof r !== "object" || r.v !== 1) return "unreadable";
    if (!sameRow(r.build, build)) return "build-changed";
    return browser && !sameRow(r.browser, browser) ? "browser" : null;
}
