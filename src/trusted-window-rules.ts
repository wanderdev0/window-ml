// trusted-window-rules.ts — how a decision in our own UI was made, and which messages of that UI are no decision.

// Shared by the UI, which says how a message came about, and the worker, which reads it while it sends trusted input to
// the tab (sw/trusted-window.ts, docs/dev/site-access.md, "Where a trusted click or type lands").

/** What made a decision: a key, or the pointer. */
export type InputKind = "key" | "pointer";

/** How a message of our UI came about: the kind of the event it answers, and that event's time (ms since the epoch). */
export interface Made { by: InputKind; at: number }

/**
 * The kind of the event a decision answers. A click a key made (Enter or Space on a button) is a key's: the browser gives
 * it no press count.
 * @param e the event, as the DOM hands it over
 * @returns the kind, or null for an event no person's input made
 */
export function madeByEvent(e: { type: string; detail?: unknown; isTrusted?: boolean }): InputKind | null {
    if (e.isTrusted === false) return null;
    if (/^key/.test(e.type)) return "key";
    if (e.type === "click") return Number(e.detail) > 0 ? "pointer" : "key";
    return /^(pointer|mouse|touch|aux|dbl|context|wheel|drag|drop)/.test(e.type) ? "pointer" : null;
}

/** The `made` of a message as the worker reads it: null when it is missing or not of that shape, which is refused in either window. */
export function readMade(v: unknown): Made | null {
    const m = v as Partial<Made> | null | undefined;
    return m && typeof m === "object" && (m.by === "key" || m.by === "pointer") && typeof m.at === "number" && Number.isFinite(m.at) ? { by: m.by, at: m.at } : null;
}

/** What a card says when its answer was dropped because the agent's own keys or click may have made it. */
export const INPUT_MADE = "Not taken: the agent was typing or clicking in this tab. Try again.";

/**
 * What is said when a decision was dropped because its message did not say what made it. The worker keeps the input of a
 * tab in mind until the tab is closed, the browser gives it a new id, or the worker stops, so neither a second try nor a
 * reload helps there; a place outside the tab does. The chat page answers a run's card, takes a message and draws the same
 * settings. It has no start card, which belongs to the page's own tab.
 * @param type the message's type
 */
export const inputUnknown = (type?: unknown): string => type === "SET_START_APPROVAL"
    ? "Not taken: the extension cannot tell whether this came from you or the agent. Open this page in a new tab and start the run there."
    : "Not taken: the extension cannot tell whether this came from you or the agent. Use the chat page instead.";

/**
 * What a card says when the agent has stopped sending, and its answer was dropped because a part of the tab has not said
 * yet that it is through with that input. A second try the same way may be refused again, so it names what is not.
 * @param kind what the agent had sent
 */
export const inputUnconfirmed = (kind: InputKind): string => kind === "key"
    ? "Not taken: this tab has not confirmed that the agent has finished typing. Use the mouse, or reload the tab."
    : "Not taken: this tab has not confirmed that the agent has finished clicking. Use the keyboard, or reload the tab.";

type Payload = Record<string, unknown>;
const always = (): boolean => true;
const without = (...keys: string[]) => (p: Payload): boolean => keys.every((k) => p[k] === undefined || p[k] === false);

/**
 * The messages our UI in a tab sends that decide nothing, each with when that holds of its payload. Every other type is
 * a decision: a new one that is not named here is refused while trusted input is sent, until it says how it was made.
 */
export const READS: Readonly<Record<string, (payload: Payload) => boolean>> = Object.freeze({
    GET_CONFIG: always, GET_INVOCATION: always, GET_SESSION: always, HUD_DRAFT_KEY: always,
    LIST_MODELS: always, LIST_SERVER_TOOLS: always, LIST_BRINGABLE: always, MODEL_CAPS: always, OLLAMA_PS: always, OLLAMA_INFO: always,
    SESSION_TITLE: always, SESSION_STORAGE_STATS: always, STORAGE_HISTORY: always, PRICE_CALLS: always, FETCH_SHEET_TITLE: always, SCAN_TURN: always,
    TASK_LIST: always, TASK_TAIL: always, DUMP_JOBS: always, DUMP_RUN_STATE: always,
    DUMP_RUN_LOG: without("clear"), DUMP_HOUSEKEEPING: without("clear"),
    SITE_ACCESS: without("edit", "dismissUpgradeNotice"), ACCESS_REQUESTS: without("decision"),
    POLICIES: without("op"), MANIFESTS: without("op"), LIBRARIES: without("op"), SECRET_REGISTRY: without("op"),
    SHELL_STATUS: without("refresh", "probe"), ARCHIVE_FOLDER: (p) => p.action === "state",
    // A text to the configured model and its answer: titles and glosses are asked for by no event. It costs tokens. With
    // `toolIds` the server runs a tool.
    FETCH_LLM: without("toolIds"), EMBED: always,
    ML_HL_REMOTE: always, GET_PRINT_DOC: always, CLOSE_PRINT_TAB: always,
    USER_PYTHON_PREWARM: always,   // starts the sandbox, runs nothing
});

/** What the shell and the content script send on their own, for no one's input: the page's own events, and the tab's plumbing. */
export const PLUMBING: ReadonlySet<string> = new Set(["ADOPT_RUN", "CONTENT_READY", "PAGE_SCRIPT_MISSING", "RUN_READOPTED", "VALUE_COLUMNS", "PAGE_TOOL_STREAM",
    "ML_DEBUG_RESET", "SHELL_LISTENING", "INPUT_BACK"]);

/** Commands of the sessions port that decide nothing. */
export const COMMAND_READS: ReadonlySet<string> = new Set(["session.backfill", "files.list", "files.preview", "files.read", "files.thumbnail", "tab.screenshot"]);

/** Does this message of our UI decide nothing, so it may pass while trusted input is sent? */
export function isRead(message: { type?: unknown; payload?: unknown }): boolean {
    const type = String(message.type);
    if (PLUMBING.has(type)) return true;
    const read = Object.hasOwn(READS, type) ? READS[type] : undefined;
    return !!read?.(message.payload && typeof message.payload === "object" ? message.payload as Payload : {});
}
