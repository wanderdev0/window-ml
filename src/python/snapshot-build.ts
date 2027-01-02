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
