// backup-inventory.ts — every storage key the extension uses, classified as backed up or never, with the reason.

/**
 * The decision, written down once. A settings backup holds exactly what `classify` says "yes" to (and the API key when
 * the backup is encrypted); everything else is left out on purpose and the reason is here. `tests/backup-inventory.test.mjs`
 * scans `src/` and fails on a storage key nobody classified, so a new preference forces the question "does this belong in
 * a backup?" at the commit that adds it, and on an entry here that no source names any more. The design is
 * `docs/dev/backup.md`, "Backup and restore".
 *
 * Pure data and one lookup: no `chrome`, so the worker, a page and Node all read it.
 */
import { DEFAULT_CONFIG } from "../contract/contract-config";

/** Where a key lives: the three `chrome.storage` areas, and `web` for an extension page's own `localStorage`. */
export type StorageArea = "sync" | "local" | "session" | "web";

/** What a backup does with a key. `if-encrypted` is the API key: in a backup only when the file is encrypted (or the person ticked the box). */
export type BackupClass = "yes" | "never" | "if-encrypted";

/** What kind of thing a key holds, for the restore preview and for the reasons below. */
export type KeyGroup =
    | "config" | "policies" | "manifests" | "sites" | "ui"
    | "run-state" | "log" | "cache" | "grant" | "pairing" | "chat" | "page-local";

/** One classified key, or a family of keys sharing a prefix. */
export interface InventoryEntry {
    /** the exact key, or the prefix when `prefix` is set */
    key: string;
    /** a family: `ml_session_<hash>` is one entry, `ml_session_` */
    prefix?: true;
    /** the areas it is written to; a backup reads the `local` and `sync` ones only */
    areas: StorageArea[];
    backup: BackupClass;
    group: KeyGroup;
    /** how a restore treats it: `merge` leaves a key the backup lacks alone, `replace` makes the stored value the backup's (a list is the backup's list) */
    mode?: "merge" | "replace";
    /** one line: why it is, or is not, in a backup */
    why: string;
}

const local = (key: string, group: KeyGroup, why: string, backup: BackupClass = "never", extra: Partial<InventoryEntry> = {}): InventoryEntry =>
    ({ key, areas: ["local"], backup, group, why, ...extra });
const session = (key: string, group: KeyGroup, why: string, extra: Partial<InventoryEntry> = {}): InventoryEntry =>
    ({ key, areas: ["session"], backup: "never", group, why, ...extra });
const web = (key: string, why: string): InventoryEntry => ({ key, areas: ["web"], backup: "never", group: "page-local", why });
const ui = (key: string, why: string): InventoryEntry => local(key, "ui", why, "yes", { mode: "merge" });

/** Every key outside `chrome.storage.sync`'s config. The config's own keys are `DEFAULT_CONFIG`'s, classified by `classify`. */
export const INVENTORY: readonly InventoryEntry[] = [
    // --- backed up ---
    local("ml_policies_global", "policies", "the person's own rules for calls they allow or refuse", "yes", { mode: "replace" }),
    local("ml_site_always", "sites", "the sites approved to use window.ml", "yes", { mode: "replace" }),
    local("ml_site_denied", "sites", "the sites refused window.ml", "yes", { mode: "replace" }),
    { key: "ml_site_agents", areas: ["local", "session"], backup: "yes", group: "sites", mode: "replace", why: "each site's agent level; the local half (the session half goes with the browser session)" },
    local("ml_site_selfapprove", "sites", "the sites trusted to answer their own approval prompts", "yes", { mode: "replace" }),
    local("ml_site_visible", "sites", "the sites marked to see window.ml and ask for access before they may use it", "yes", { mode: "replace" }),
    local("ml_site_schema", "sites", "which layout the site lists are stored in: tells a restore which upgrade an old backup needs", "yes", { mode: "replace" }),
    ui("ml_debug_fontscale", "the panel's font scale"),
    ui("ml_vision_choices", "which cloud models the person said see images, as the Commander's eye toggle remembers them"),
    ui("ml_debug_codewrap", "code blocks wrap or scroll"),
    ui("ml_debug_codelines", "code block line numbers"),
    ui("ml_debug_focus", "the panel's focus mode"),
    ui("ml_debug_stats_tokens", "run stats bar: token counts"),
    ui("ml_debug_stats_tps", "run stats bar: tokens per second"),
    ui("ml_debug_outts", "per-line timestamps on streamed output"),
    ui("ml_debug_outmax", "the height of a tool output cell"),
    ui("ml_debug_width", "the panel's width"),
    ui("ml_card_width", "the corner card's dragged width"),
    ui("ml_code_theme", "the code colour theme"),
    ui("ml_code_theme_vscode", "an uploaded VS Code theme"),
    ui("ml_code_theme_ui", "whether the uploaded theme colours the whole panel"),
    ui("ml_bench_open", "the bench drawer is open"),
    ui("ml_bench_dock", "the bench drawer's dock"),
    ui("ml_bench_h", "the bench drawer's height"),
    ui("ml_bench_split", "the bench editor's share"),
    ui("ml_vram_h", "the VRAM chart's height"),
    ui("ml_vram_palette", "which palette names the models"),
    ui("ml_res_window_pref", "the window the resource chart opens at"),
    ui("ml_res_sections", "which resource-panel sections are shown"),
    ui("ml_res_snapdot", "snap the crosshair to a datapoint"),
    ui("ml_res_timegrid", "draw the time grid"),
    ui("ml_res_laneh", "the event lane's height"),
    ui("ml_res_layout", "the resource panel's layout"),
    ui("ml_lane_hidden", "event lane kinds the person hid"),
    ui("ml_lane_scope", "the event lane's scope"),
    ui("ml_res_predict", "show the VRAM predictor's figures"),
    ui("ml_runlog_zoom", "the execution log's zoom"),
    ui("ml_runlog_colour", "the execution log's colouring"),
    ui("ml_runstate_folded", "which run-state sections are folded"),

    // --- never: the person's registered secrets ---
    local("ml_secret_registry", "config", "the values the person registered as secret (SECRET_HANDLES.md, \"The scrub as built\"): a secret is never written to a backup, an export or an archive-folder file", "never"),
    local("ml_fake_key", "config", "the key the stand-ins for secrets in /files bytes are derived under (SECRET_HANDLES.md, rulings 100 and 101): one per profile, so a backup carrying it would let another profile's fakes restore into this one's files", "never"),
    session("ml_turn_exempt_key", "config", "the key \"send as is\" tokens are made with (SECRET_HANDLES.md, \"Per value\"): a backup carrying it would let a token outlive the browser session it was made for"),

    // --- never: sessions and what a run leaves behind ---
    local("ml_session_", "chat", "a chat's resumable record, per chat: the session's archive row carries the same history (backup.md, \"Resuming a restored chat\")", "never", { prefix: true }),
    local("ml_file_deletes", "run-state", "attached files whose delete is not finished here (FILE_MANAGE.md, \"The order of a delete\"): the backup reads each session with the delete already applied, and the stored bytes it names are this machine's", "never"),
    local("ml_bgrun_", "run-state", "a live run's resumable snapshot; a restored machine has no run to resume", "never", { prefix: true }),
    session("ml_answer:", "run-state", "a run's answer set, memory-lifetime", { prefix: true }),
    session("ml_session_folder:", "run-state", "an unsaved session's own folder under a workspace's window-ml-files/ (FILE_ATTACHMENTS.md, \"One folder per session\"), memory-lifetime: a saved session's is on its row", { prefix: true }),
    session("ml_tasks:", "run-state", "a run's detached tasks (ids, timings, parked result text), memory-lifetime", { prefix: true }),
    session("ml_bench_stop_grace_ms", "run-state", "a TEST's lengthened bench Stop grace (offscreen.ts BENCH_GRACE_KEY): not a setting, written only by an e2e, so a backup must not carry it to another machine"),
    session("ml_release_due:", "run-state", "when a run whose tab closed is released (`{ due, closedAt }`), memory-lifetime", { prefix: true }),
    session("ml_files_lost:", "run-state", "a run's writes discarded unsaved that its model has not yet been told of (FILE_ATTACHMENTS.md, \"A worker evicted mid-file\"), memory-lifetime: the session's stored note keeps the record", { prefix: true }),
    session("ml_js_names:", "run-state", "the names a run's JavaScript execs left, without values; the values live in a page of this browser", { prefix: true }),
    session("ml_js_copies:", "run-state", "copies of those names' plain data, for the run's read-only execs, memory-lifetime", { prefix: true }),
    session("ml_js_copy_sizes", "run-state", "the bytes each run's copies take, for the bound on them all"),
    session("ml_task_chain:", "run-state", "how many turns finished tasks started in a row for a run, memory-lifetime", { prefix: true }),
    local("ml_run_models", "run-state", "the model a run was switched to"),
    local("ml_handed_to_worker", "run-state", "runs handed from a page to the worker"),
    session("ml_pagebuilt", "run-state", "which tab and site built a page's session; tab ids, meaningless in another browser"),
    session("ml_pinned_tabs", "run-state", "tab ids, meaningless in another browser"),
    session("ml_sessions_browser_seen", "run-state", "only that a worker has started in this browser session, which tells an eviction from a restart; meaningless in another browser"),
    session("ml_browser_token", "run-state", "a random token naming this browser session, stamped on a live run's snapshot so a tab id from another session is void; meaningless in another browser"),
    session("ml_row_tabs", "run-state", "which tab each session row came to name in this browser session (a hash and a tab id); tab ids, meaningless in another browser"),
    session("ml_pkginstalls", "run-state", "the Python packages each run installed; dies with the run's namespace, and the wheels themselves are in the mirror"),
    session("ml_setting_declined", "run-state", "the guarded settings each run's person declined, which that run does not ask again; meaningless outside the run"),
    session("ml_card_dismissed", "run-state", "the runs whose page card the person closed, so it stays closed across navigation; run hashes, meaningless in another browser"),
    session("ml_send_dedupe", "run-state", "each sender's idempotency keys of the last fifteen minutes with their first answers (send-dedupe.ts); a retry window, meaningless in another browser"),
    session("ml_py_bridged", "run-state", "runs whose Python cell reached the browser's JavaScript, for their later cells' cards; dies with the namespace"),
    local("ml_energy_", "run-state", "a session's local-model energy per stretch (sw-energy.ts): measured on this machine's stream, and not carried with a session to another", "never", { prefix: true }),
    session("ml_files_listed", "cache", "a fingerprint of each listed session's hiding rules, for the files-changed hint; rebuilt by the next listing"),
    local("ml_power_seen", "cache", "which servers' event streams reported power, learned again from the next stream"),
    local("ml_policies_run", "policies", "run policies belong to one session and go with it when it is archived or restored"),
    local("ml_policies_archived", "policies", "what an archived session lost, told once"),
    local("ml_policies_lapsed", "policies", "why a call asks; text only, never an input to a decision"),

    // --- never: grants that last one browser session ---
    session("ml_site_session", "grant", "sites allowed for this browser session only"),
    session("ml_start_approved", "grant", "agent starts allowed on a card, this browser session"),
    session("ml_run_sites", "grant", "the site that started a run whose tab closed, this browser session; approves nothing"),
    session("ml_ends_withheld", "grant", "runs whose page was refused an answer, so the worker alone tells their ends, this browser session; grants nothing"),
    session("ml_start_denials", "grant", "declined starts, this browser session"),
    session("ml_agent_opened", "grant", "tabs an agent opened, this browser session"),
    local("ml_site_upgrade_notice", "sites", "a one-time notice about a migration on this machine"),
    local("ml_site_requests", "sites", "sites asking for access, each waiting at most 7 days: a restore would bring back requests the person never saw ask"),

    // --- never: logs, history and caches ---
    session("ml_run_log", "log", "the execution log ring"),
    session("ml_hk_log", "log", "the housekeeping log ring"),
    session("ml_hk_seen", "log", "which housekeeping records the person saw"),
    local("ml_hub_log", "log", "the hub connection log"),
    local("ml_hub_alive", "log", "a heartbeat"),
    local("ml_storage_history", "log", "the storage report's history"),
    local("ml_load_records", "log", "model load records for the predictor"),
    local("ml_files_sweep_at", "cache", "when the sweep of unheld files last started (FILE_ATTACHMENTS.md, \"The sweep of unheld files\"): another machine sweeps its own files on its own day"),
    local("ml_res_window", "cache", "the resource chart's live window; the preference is ml_res_window_pref"),
    local("ml_res_seen_cards", "cache", "which resource cards were shown"),
    local("ml_bench_env", "cache", "the sandbox's versions, learned on first use"),
    local("ml_runstate_console", "log", "the run-state console's input history"),

    // --- never: unsure, left out until someone asks ---
    local("ml_runstate_watches", "ui", "watches name paths in particular runs, which do not exist on another machine"),
    local("ml_runstate_shared", "ui", "which watches the model may read: a consent, so it is not carried silently"),
    local("ml_runstate_watch_notes", "ui", "notes on those watches"),
    local("ml_manifests_global", "manifests", "a stored manifest's pin names a file on this machine, and an unpinned one would describe another machine's program unchecked"),
    local("ml_manifests_workspace", "manifests", "keyed by a workspace root's realpath on this machine; the same reason as ml_manifests_global"),
    local("ml_libraries_global", "manifests", "a tier 3 Python library is the person's approval of a file read on this machine; restored elsewhere it would admit an import nobody approved there"),
    local("ml_libraries_restart_owed", "run-state", "a restart this browser's Python sandboxes still owe a removed library; another machine's sandboxes never loaded it"),
    local("ml_synthetic_traffic", "run-state", "marks this browser's requests as synthetic (a bench switch); restoring it would relabel real use"),
    local("ml_stream_end_seen", "cache", "which (endpoint, model) pairs have ended a streamed answer with its end marker; relearned from the next whole answer, and another machine's servers may differ", "never"),
    local("ml_wants_reasoning", "cache", "which (endpoint, model) pairs answered 400 until the assistant's thinking was passed back; relearned on the first refusal, and another machine's servers may differ", "never"),

    // --- never: not chrome.storage at all ---
    web("ml_dev_hub_url", "the development pairing page's own localStorage"),
    web("ml_set_collapsed", "an extension page's localStorage (collapsed settings sections): the worker cannot read it"),
    web("ml_bench_code", "an extension page's localStorage (the bench editor's text)"),
    web("ml_bench_timeout", "an extension page's localStorage"),
    web("ml_bench_times", "an extension page's localStorage"),
];

/**
 * Stores that are not `chrome.storage`, so they are not keys to classify, with what a backup does with each. Listed so a
 * reader asking "does the backup have my hub pairing?" finds the answer, and a test holds each name to a source.
 */
export const OTHER_STORES: readonly { name: string; backup: "yes" | "never"; why: string }[] = [
    { name: "ml-saved-sessions", backup: "yes", why: "the live session store: every session goes into the backup file" },
    { name: "ml-hub-keyring", backup: "never", why: "the hub pairing and its private keys: pairing is redone on a new machine" },
    { name: "ml-values", backup: "never", why: "fetched tables a run holds; refetchable" },
    { name: "ml-archive-folder", backup: "never", why: "a handle to a folder on this machine" },
    { name: "ml-secret-vault", backup: "never", why: "the key stored secrets are encrypted under, non-extractable: neither they nor their key is ever in a backup" },
    { name: "ml-backup-keyring", backup: "never", why: "the backup data key, non-extractable; the backup file carries its wrapped copies instead" },
    { name: "ml-python-snapshot", backup: "never", why: "the key saved Python states are verified under, non-extractable, and their age marks: a saved state is a rebuildable cache and is never in a backup" },
    { name: "ml-agent-files", backup: "never", why: "a session's run-made files under /files/agent/, which no backup file carries today; a cell's before copies in it are scratch, dropped when the cell ends, and never carried" },
];

/** The config's one secret: in a backup only when it is encrypted, or the person ticked the box. */
const API_KEY = "apiKey";

/** Every key of `chrome.storage.sync` a backup carries: `DEFAULT_CONFIG`'s. */
export const CONFIG_KEYS: readonly string[] = Object.keys(DEFAULT_CONFIG);

const configEntry = (key: string): InventoryEntry => key === API_KEY
    ? { key, areas: ["sync"], backup: "if-encrypted", group: "config", mode: "merge", why: "a credential: in a backup only when the file is encrypted, or the person asked for it in a plain one" }
    : { key, areas: ["sync"], backup: "yes", group: "config", mode: "merge", why: "a setting of the extension (DEFAULT_CONFIG)" };

/**
 * What the inventory says about a key in an area, or null when nobody classified it.
 * @param area the storage area the key was found in
 * @param key the key
 */
export function classify(area: StorageArea, key: string): InventoryEntry | null {
    if (area === "sync" && Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, key)) return configEntry(key);
    for (const e of INVENTORY) {
        if (!e.areas.includes(area)) continue;
        if (e.prefix ? key.startsWith(e.key) : key === e.key) return e;
    }
    return null;
}

/** Counts by class, for the docs and the report: how many entries are backed up, conditional or never. */
export function inventoryCounts(): Record<BackupClass, number> {
    const n: Record<BackupClass, number> = { yes: 0, never: 0, "if-encrypted": 0 };
    for (const k of CONFIG_KEYS) n[configEntry(k).backup]++;
    for (const e of INVENTORY) n[e.backup]++;
    return n;
}
