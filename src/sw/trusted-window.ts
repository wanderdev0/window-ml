// trusted-window.ts — while the worker sends trusted keys or clicks to a tab, what our own UI there may not decide.

// Trusted input goes to whatever holds the focus or lies under the point, our own UI in the tab included. So a decision
// made in that UI by the KIND of input the worker is sending is not taken for the person's: while keys are sent, one made
// by a key; while a click is sent, one made by the pointer. The other kind stays the person's, so a Stop by the mouse ends
// a run that is typing. The worker decides this from its own record, at its door, before any handler.
//
// Order first: after the last event the worker sends a mark to each of our documents in the tab, and the window stays open
// until the mark is back on every route a decision travels (what was sent before it arrives before it), or the document is
// gone. Nothing here waits on a clock. A decision sent late, after its handler awaited something, is also judged by the
// time of its event, which can only refuse it: what the order refuses, no time lets through.

import { isExtensionSender } from "./sw-site-access";
import { PAGE_STARTED_TYPES, PAGE_UNGATED_TYPES } from "../page-relay";
import { activeRuns } from "./sw-runs";
import { recordRunLog } from "./sw-run-log";
import { COMMAND_READS, INPUT_MADE, inputUnconfirmed, inputUnknown, isRead, readMade } from "../trusted-window-rules";
import { type InputKind } from "../input-made";

/** A stretch of trusted input that ended: its kind, and when it began and ended (ms since the epoch). */
interface Past { kind: InputKind; from: number; to: number }

/** A mark that is not back everywhere yet: the kind it closes, and the routes it is still out on. */
interface Mark {
    kind: InputKind; shell: boolean; documents: Set<string>; ports: Set<chrome.runtime.Port>;
    /** The routes already written to the run's log as silent. */
    noted: Set<string>;
    /** The runs the tab held when the input ended: a refusal may come after they have. */
    runs: string[];
}

/** What the worker holds about one tab. */
interface TabInput {
    /** How many stretches of each kind are being sent now. */
    live: Record<InputKind, number>;
    marks: Map<string, Mark>;
    past: Past[];
    /** The end of the newest stretch dropped from `past`: an event before it is not known to be outside one. */
    floor: number;
}

/** The most ended stretches kept per tab. */
const PAST_MAX = 64;
/** How far an event's own clock may be from the worker's. */
const CLOCK_SLACK_MS = 250;

/** Stands in a mark for the tab's documents until the browser has listed them. */
const UNREAD = "?";

/** Per tab, the trusted input being sent, the marks still out, and what ended. Gone with the worker, as the sending is. */
const tabs = new Map<number, TabInput>();   // state: plumbing — the worker's own sending of input, per tab
/** The sessions ports our documents in a tab hold open, by tab. */
const ports = new Map<number, Set<chrome.runtime.Port>>();   // state: plumbing — open ports

/** The tab's record, made on first use. */
function tabInput(tabId: number): TabInput {
    let t = tabs.get(tabId);
    if (!t) tabs.set(tabId, (t = { live: { key: 0, pointer: 0 }, marks: new Map(), past: [], floor: 0 }));
    return t;
}

/** Our own documents in a tab, by the browser's record. Null when it could not be read. */
async function ownDocuments(tabId: number): Promise<Set<string> | null> {
    try {
        const all = await chrome.runtime.getContexts({ tabIds: [tabId] });
        return new Set(all.flatMap((c) => (c.documentId ? [c.documentId] : [])));
    } catch { return null; }
}

/** Drop a mark that is back on every route. */
function settle(t: TabInput, id: string): void {
    const m = t.marks.get(id);
    if (m && !m.shell && !m.documents.size && !m.ports.size) t.marks.delete(id);
}

/**
 * Send a mark out again on the routes it is not back on, and take off those that are closed: a document the browser no
 * longer lists, and the shell's when the shell itself says it holds no port, or there is no shell.
 */
async function chase(tabId: number, id: string): Promise<void> {
    const t = tabs.get(tabId), m = t?.marks.get(id);
    if (!t || !m) return;
    const here = await ownDocuments(tabId);
    if (here && m.documents.delete(UNREAD)) m.documents = new Set(here);
    if (here) for (const d of [...m.documents]) if (!here.has(d)) m.documents.delete(d);
    if (here && !here.size) m.shell = false;
    for (const p of [...m.ports]) if (!ports.get(tabId)?.has(p)) m.ports.delete(p);
    for (const documentId of m.documents) void chrome.tabs.sendMessage(tabId, { type: "INPUT_MARK", id }, { documentId }).catch(() => { /* gone: the next chase sees it */ });
    for (const p of m.ports) { try { p.postMessage({ type: "mark", id }); } catch { m.ports.delete(p); } }
    settle(t, id);
    if (!m.shell) return;
    const said = await chrome.tabs.sendMessage(tabId, { type: "INPUT_MARK", id }, { frameId: 0 }).then((r: { port?: unknown } | undefined) => r?.port, () => false);
    if (said === false) { m.shell = false; settle(t, id); }
}

/**
 * Open the window for one stretch of trusted input, before its first event is sent.
 * @param tabId the tab it goes to
 * @param kind what is sent
 * @returns called once after the last event was answered
 */
export function openInput(tabId: number, kind: InputKind): () => void {
    const t = tabInput(tabId), from = Date.now();
    t.live[kind]++;
    return () => {
        t.past.push({ kind, from, to: Date.now() });
        if (t.past.length > PAST_MAX) t.floor = Math.max(t.floor, t.past.shift()!.to);
        // The mark is held before the stretch stops counting, so there is no moment between the two.
        const id = crypto.randomUUID(), mark: Mark = { kind, shell: true, documents: new Set([UNREAD]), ports: new Set(ports.get(tabId)), noted: new Set(), runs: [...activeRuns.get(tabId) ?? []] };
        // One mark per kind is enough: what came before the older one came before this one too, on every route.
        for (const [old, m] of t.marks) if (m.kind === kind) t.marks.delete(old);
        t.marks.set(id, mark);
        t.live[kind]--;
        void ownDocuments(tabId).then((docs) => {
            if (!docs) return;   // unread: the mark stays out, and a refusal chases it again
            mark.documents = docs;
            return chase(tabId, id);
        });
    };
}

/**
 * May the trusted input of the tab have made a decision made this way, at that time? The answer is the sentence the person
 * is given, or undefined for no. The time only ever adds a refusal: while input is sent or a mark is out it is not read.
 */
function mayBeOurs(t: TabInput, made: ReturnType<typeof readMade>, type?: string): string | undefined {
    const sent = (k: InputKind): boolean => t.live[k] > 0, out = (k: InputKind): boolean => [...t.marks.values()].some((m) => m.kind === k);
    // Of no known kind and at no known time: any input of the tab may have made it, for as long as one is remembered.
    if (!made) return sent("key") || sent("pointer") || out("key") || out("pointer") || t.past.length ? inputUnknown(type) : undefined;
    if (sent(made.by)) return INPUT_MADE;
    // Known to be inside a stretch. With a mark out any other time is refused too, and the way out differs.
    if (made.at <= t.floor || t.past.some((p) => p.kind === made.by && made.at >= p.from - CLOCK_SLACK_MS && made.at <= p.to + CLOCK_SLACK_MS)) return INPUT_MADE;
    return out(made.by) ? inputUnconfirmed(made.by) : undefined;
}

/** The routes a mark is still out on, as the run's log names them. */
const silent = (m: Mark): ("shell" | "documents-unread" | "document" | "sessions-port")[] => [...(m.shell ? ["shell" as const] : []), ...(m.documents.has(UNREAD) ? ["documents-unread" as const] : m.documents.size ? ["document" as const] : []), ...(m.ports.size ? ["sessions-port" as const] : [])];

/**
 * Ask again after the marks still out, so a route that answers late opens on its own. A route that was out when a decision
 * was refused, and is there still when the browser has been asked, is written once to the log of the runs the input was sent in.
 */
function askAgain(tabId: number, t: TabInput): void {
    for (const [id, m] of t.marks) {
        const before = silent(m);
        void chase(tabId, id).then(() => {
            if (t.marks.get(id) !== m) return;
            for (const route of silent(m)) if (before.includes(route) && !m.noted.has(route)) {
                m.noted.add(route);
                for (const run of m.runs) recordRunLog(run, { level: "warn", subsystem: "input", kind: "mark-unanswered", reason: route, detail: { sent: m.kind, tab: tabId } });
            }
        });
    }
}

/** Why a decision made this way is not taken in this tab, or undefined when it is. */
function whyNot(tabId: number, t: TabInput, made: unknown, type?: string): string | undefined {
    const why = mayBeOurs(t, readMade(made), type);
    if (why) askAgain(tabId, t);
    return why;
}

/**
 * Is this message a decision of our UI in a tab that the trusted input being sent there may have made? Asked at the
 * worker's door, before any handler. What a page sends on its own is not our UI's and is not judged here.
 * @param message the message
 * @param sender the browser's facts about who sent it
 * @returns what the person is told when it is not taken, or undefined when it goes on to its handler
 */
export function inputMadeDecision(message: { type?: unknown; payload?: unknown; made?: unknown }, sender: chrome.runtime.MessageSender): string | undefined {
    const tabId = sender.tab?.id, t = tabId == null ? undefined : tabs.get(tabId);
    if (tabId == null || !t) return undefined;
    const type = String(message?.type);
    if (!isExtensionSender(sender) && (PAGE_STARTED_TYPES.has(type) || PAGE_UNGATED_TYPES.has(type))) return undefined;
    if (isRead(message)) return undefined;
    return whyNot(tabId, t, message.made, type);
}

/** The same of a command on the sessions port, which our UI in a tab holds too. */
export function inputMadeCommand(command: { cmd?: unknown; made?: unknown }, sender: chrome.runtime.MessageSender | undefined): string | undefined {
    const tabId = sender?.tab?.id, t = tabId == null ? undefined : tabs.get(tabId);
    if (tabId == null || !t || COMMAND_READS.has(String(command?.cmd))) return undefined;
    return whyNot(tabId, t, command.made);
}

/**
 * A mark came back by message.
 * @param message its id and the route it names
 * @param sender who sent it: the document's own answer counts for that document, the shell's for the port it holds
 */
export function inputMarkBack(message: { id?: unknown }, sender: chrome.runtime.MessageSender): void {
    const t = sender.tab?.id == null ? undefined : tabs.get(sender.tab.id), m = t?.marks.get(String(message.id));
    if (!t || !m) return;
    if (isExtensionSender(sender)) { if (sender.documentId) m.documents.delete(sender.documentId); }
    else if (sender.frameId === 0) m.shell = false;
    settle(t, String(message.id));
}

/** Hold a sessions port one of our documents in a tab opened: a mark is out on it until it answers there, or closes. */
export function holdSessionsPort(port: chrome.runtime.Port): void {
    const tabId = port.sender?.tab?.id;
    if (tabId == null) return;
    let held = ports.get(tabId);
    if (!held) ports.set(tabId, (held = new Set()));
    held.add(port);
    port.onDisconnect.addListener(() => {
        held.delete(port);
        if (!held.size && ports.get(tabId) === held) ports.delete(tabId);
        for (const [id, m] of tabs.get(tabId)?.marks ?? []) { m.ports.delete(port); settle(tabs.get(tabId)!, id); }
    });
}

/** A mark came back on a sessions port. */
export function inputMarkBackOn(port: chrome.runtime.Port, id: unknown): void {
    const t = port.sender?.tab?.id == null ? undefined : tabs.get(port.sender.tab.id), m = t?.marks.get(String(id));
    if (!t || !m) return;
    m.ports.delete(port);
    settle(t, String(id));
}

/** Forget a tab: it was closed, or the browser gave what it shows a new id, under which nothing has been sent yet. */
export function dropTabInput(tabId: number): void { tabs.delete(tabId); ports.delete(tabId); }
