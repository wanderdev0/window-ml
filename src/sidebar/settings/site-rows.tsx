// site-rows.tsx — the rows of "Sites that may use window.ml": each allowed site's address, how long it is allowed, whether it may start agents, and its revoke.

import { useRef } from "preact/hooks";
import { cursorTipOn, cursorTipPlain } from "../ui-kit";
import { useNarrow } from "../use-narrow";
import type { AgentLevel } from "../../site-access";

/** The agent levels a row offers, in the order the select lists them. */
const AGENT_CHOICES: [AgentLevel | "off", string][] = [["off", "Off"], ["ask", "Ask each time"], ["always", "Always"], ["denied", "Denied"]];

/** One allowed site as its row draws it: the levels in force, whether it approves its own actions, and whether that alone allows it. */
export interface SiteRowState { origin: string; use: string; agents: string; selfApprove: boolean; implied: boolean }

/**
 * The allowed sites, one row each: the address with its revoke, then "Access" and "Agents" dropdowns, on one line with
 * shared columns where there is room. A control the site's self-approval locks is replaced by a sentence saying so.
 * The address is the page's, drawn as a text node.
 * @group settings
 * @gallery every state {"rows": [{"origin": "https://a-rather-long-subdomain.example-company.org", "use": "always", "agents": "ask", "selfApprove": false, "implied": false}, {"origin": "https://example.com", "use": "session", "agents": "off", "selfApprove": false, "implied": false}, {"origin": "https://self-one.example", "use": "always", "agents": "always", "selfApprove": true, "implied": true}, {"origin": "https://self-two.example", "use": "always", "agents": "always", "selfApprove": true, "implied": false}]}
 * @param rows the sites
 * @param onScope sets how long a site is allowed
 * @param onAgents sets a site's agent level
 * @param onRevoke removes a site
 */
export function SiteRows({ rows, onScope, onAgents, onRevoke }: { rows: SiteRowState[]; onScope: (origin: string, scope: "session" | "always") => void; onAgents: (origin: string, level: AgentLevel | "off") => void; onRevoke: (origin: string) => void }) {
    return (
        <div class="perm-sites">
            <div class="perm-rows">
                {rows.map(({ origin: o, use, agents, selfApprove, implied }) => (
                    <div class="perm-row perm-site" key={o} data-origin={o}>
                        <div class="perm-top">
                            <span class="perm-host">{o}</span>
                            <button class="perm-x" aria-label={`Revoke ${o}`} {...cursorTipPlain(`Revoke ${o}`)} onClick={() => onRevoke(o)}>✕</button>
                        </div>
                        {implied
                            ? <div class="perm-locked perm-locked-both">Always allowed, and starts agents without asking, because it approves its own actions. Change that in "Sites that approve their own actions".</div>
                            : <>
                                <label class="perm-ctl perm-access">
                                    <span>Access</span>
                                    <select class="perm-scope" aria-label={`How long ${o} may use window.ml`} value={use}
                                        onChange={(e: any) => onScope(o, e.target.value === "session" ? "session" : "always")}>
                                        <option value="always">Always</option>
                                        <option value="session">This session</option>
                                    </select>
                                </label>
                                {selfApprove
                                    ? <div class="perm-locked perm-locked-agents">Starts agents without asking, because it approves its own actions. Change that in "Sites that approve their own actions".</div>
                                    : <label class="perm-ctl perm-agents" {...cursorTipOn("Whether this site's own `ml.agent` calls may start the extension's agent. Agents you start yourself are not affected.")}>
                                        <span>Agents</span>
                                        <select class="perm-agents-select" aria-label={`Whether ${o} may start agents`} value={agents}
                                            onChange={(e: any) => onAgents(o, e.target.value as AgentLevel | "off")}>
                                            {AGENT_CHOICES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                                        </select>
                                    </label>}
                              </>}
                    </div>
                ))}
            </div>
        </div>
    );
}

/** The row width below which the filter's hint is the short one and Allow sits under the field (sidebar.css `.site-add`). */
const ADD_ROW_NARROW_PX = 560;
/** The filter's whole sentence: its accessible name at every width, and its hint where the row is wide. */
const FILTER_LABEL = "Filter sites, or type one to allow (example.com)…";

/**
 * The box that filters the sites and allows a typed one, with its Allow button. The hint is shortened where the row is
 * narrow, so it is drawn whole in the field's own size.
 * @group settings
 * @gallery empty {"query": "", "canAllow": false}
 * @gallery typed {"query": "example.com", "canAllow": true}
 * @param query what the box holds
 * @param canAllow whether that names a site
 * @param onQuery takes what is typed
 * @param onAllow allows the typed site
 */
export function SiteFilter({ query, canAllow, onQuery, onAllow }: { query: string; canAllow: boolean; onQuery: (q: string) => void; onAllow: () => void }) {
    const row = useRef<HTMLDivElement>(null);
    const narrow = useNarrow(row, ADD_ROW_NARROW_PX);
    return (
        <div class="perm-add site-add" ref={row}>
            <input class="perm-input" type="text" placeholder={narrow ? "Filter or add a site…" : FILTER_LABEL} aria-label={FILTER_LABEL} value={query}
                onInput={(e: any) => onQuery(e.target.value)}
                onKeyDown={(e: any) => { if (e.key === "Enter" && canAllow) { e.preventDefault(); onAllow(); } }} />
            <button class="test-btn" disabled={!canAllow} onClick={() => { if (canAllow) onAllow(); }}>Allow</button>
        </div>
    );
}
