// site-card.tsx — the popup's card for the tab's own site: may its page use window.ml, and may it start agents (docs/spec/SITE_ACCESS.md). Edits go through the worker (SITE_ACCESS), which is what the router's gate reads on every message.

import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { originOf, type SiteDecision, type SiteEdit, type SiteLevels } from "../site-access";
import { IconGlobe } from "../sidebar/icons";
import { Seg, type SegOption } from "../sidebar/seg";
import { cursorTipOn } from "../sidebar/ui-kit";
import { Collapse, LinkButton, send } from "./common";
import { SiteBring } from "./site-bring";

/** What the worker said last about the tab's site. */
interface Site { decision: SiteDecision; presence: string | null; marked: boolean; levels: SiteLevels | null }

/** The tab's origin, or null for a tab that can never be granted (a browser page, a local file). */
export const siteOrigin = signal<string | null>(null);   // state: ui
/** The tab the popup opened over, for its waiting start asks. */
export const siteTabId = signal<number | null>(null);   // state: ui
const site = signal<Site | null>(null);   // state: ui
/** Run after every edit: what waits may have been answered by it. */
let onEdited: () => void = () => {};   // state: plumbing
/** Set what runs after an edit. */
export const afterSiteEdit = (f: () => void): void => { onEdited = f; };

/** Read the tab's site, or edit it and read what is now so. */
async function siteAccess(edit?: SiteEdit): Promise<void> {
    const origin = siteOrigin.value;
    if (!origin) { site.value = null; return; }
    const r = await send<{ decision?: SiteDecision; levels?: SiteLevels; presence?: string; lists?: { visible?: string[] } }>("SITE_ACCESS", { origin, ...(edit ? { edit } : {}) });
    const d = r.data;
    site.value = d?.decision ? { decision: d.decision, presence: d.presence ?? null, marked: (d.lists?.visible ?? []).includes(origin), levels: d.levels ?? null } : null;
}

/** Read the tab's site again. */
export const reloadSite = (): Promise<void> => siteAccess();

/** Find the active tab and read its site. */
export async function loadSite(): Promise<void> {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        siteOrigin.value = originOf(tab?.url);
        siteTabId.value = tab?.id ?? null;
    } catch { siteOrigin.value = null; siteTabId.value = null; }
    await siteAccess();
}

/** Apply an edit for the tab's origin. */
async function editSite(edit: (origin: string) => SiteEdit): Promise<void> {
    if (!siteOrigin.value) return;
    await siteAccess(edit(siteOrigin.value));
    onEdited();
}

const DENY_TIP = "Refuse it, and stop it asking";

/** The pill beside the origin: one word for where the site stands, and its tone. */
function pill(s: Site): [string, string] {
    if (s.decision === "denied") return ["err", "Denied"];
    if (s.decision === "always") return ["ok", "Allowed"];
    if (s.decision === "session") return ["ok", "This session"];
    return s.presence === "ask" ? ["warn", "Can ask"] : ["", "Off"];
}

/** The note under the access choice: what the chosen state means, and the Off state's own answers. */
function AccessNote({ s }: { s: Site }): ComponentChildren {
    if (s.decision === "session") return "Until the browser restarts.";
    if (s.decision !== "unknown") return null;
    const deny = <LinkButton id="siteDeny" tip={DENY_TIP} onClick={() => void editSite((origin) => ({ op: "deny", origin }))}>Deny</LinkButton>;
    // Presence (docs/spec/SITE_PRESENCE.md). A site that asks because "Let sites ask for access" is on is not marked, so
    // there is nothing for Hide to undo.
    if (s.presence === "ask") return (
        <>It can see window.ml and ask you for access. {s.marked ? <><LinkButton id="siteHide" tip="The site sees nothing of window.ml again." onClick={() => void editSite((origin) => ({ op: "visible", origin, on: false }))}>Hide it</LinkButton> · </> : null}{deny}</>
    );
    return (
        <>Its calls are refused, and it sees nothing of window.ml. <LinkButton id="siteLetAsk" tip="The site sees that window.ml is here, and may ask you for access after you click on it." onClick={() => void editSite((origin) => ({ op: "visible", origin, on: true }))}>Let it ask</LinkButton> · {deny}</>
    );
}

type Access = "unknown" | "session" | "always";
type Agents = "off" | "ask" | "always";

/** The access line: the choice, or a denied site's one sentence. */
function AccessLine({ s }: { s: Site }) {
    if (s.decision === "denied") return (
        <div class="st-line"><span class="st-label">Access</span><span class="st-fixed">Refused, and it can't ask again. <LinkButton id="siteUndeny" onClick={() => void editSite((origin) => ({ op: "undeny", origin }))}>Stop denying</LinkButton></span></div>
    );
    const options: SegOption<Access>[] = [
        { value: "unknown", label: "Off" },
        { value: "session", label: "Session", tip: cursorTipOn("Allow until browser restarts") },
        { value: "always", label: "Always" },
    ];
    // Off takes every grant away, agents and self-approval included.
    const choose = (v: Access): void => { void editSite((origin) => v === "unknown" ? { op: "revoke", origin } : { op: "allow", origin, scope: v }); };
    return (
        <div class="st-line">
            <span class="st-label">Access</span>
            <Seg grants name="access" label="Access" options={options} value={s.decision as Access} onChange={choose} />
            <span class="st-note" data-note="access"><AccessNote s={s} /></span>
        </div>
    );
}

const AGENT_NOTE: Record<Agents, string> = { off: "", ask: "Each start asks you first.", always: "Starts agents without asking." };

/** The agents line's content: the choice, or the line for a level set elsewhere. */
function AgentsLine({ levels }: { levels: SiteLevels }) {
    const set = (level: Agents): void => { void editSite((origin) => ({ op: "agents", origin, level })); };
    let inner: ComponentChildren;
    if (levels.selfApprove) inner = <span class="st-fixed">Approves its own actions. Set in DevTools Settings → Permissions.</span>;
    else if (levels.agents === "denied") inner = <span class="st-fixed">Denied: it can't ask. <LinkButton id="siteAgentsUndeny" onClick={() => set("off")}>Stop denying</LinkButton></span>;
    else inner = (
        <>
            <Seg grants name="agents" label="Agents" options={[{ value: "off", label: "Off" }, { value: "ask", label: "Ask" }, { value: "always", label: "Always" }]} value={levels.agents as Agents} onChange={set} />
            <span class="st-note" data-note="agents">{AGENT_NOTE[levels.agents as Agents]}</span>
        </>
    );
    return <div class="st-line"><span class="st-label">Agents</span>{inner}</div>;
}

/**
 * The card; absent on a tab that can never be granted.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 */
export function SiteCard() {
    const origin = siteOrigin.value;
    const s = site.value;
    if (!origin || !s) return null;
    const [tone, word] = pill(s);
    const at = origin.indexOf("//");
    const allowed = s.decision === "always" || s.decision === "session";
    return (
        <div id="siteAccess" class="pm-card st">
            <div class="st-id">
                <span class="ic"><IconGlobe /></span>
                {/* The origin as the browser reports it, never a title the page set; never cut short, since the end of a host says whose it is. */}
                <span id="siteOrigin" class="st-origin"><span class="st-scheme">{origin.slice(0, at + 2)}</span>{origin.slice(at + 2)}</span>
                <span id="siteState" class={`st-pill ${tone}`}><i />{word}</span>
            </div>
            <AccessLine s={s} />
            <Collapse id="siteAgents" open={allowed && !!s.levels}>{allowed && s.levels ? <AgentsLine levels={s.levels} /> : null}</Collapse>
            <SiteBring site={origin} allowed={allowed} reload={loadSite} />
        </div>
    );
}
