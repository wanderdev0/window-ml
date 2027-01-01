// popup-site.gallery.ts — a MOCKUP of the toolbar popup, redesigned, before it is built: the site as one card with two
// segmented choices and "bring a session here" (MOVE_RUN.md shape (a), as the HUD offers it), and the settings as a view
// that slides in with a back button. Interactive and animated, so the motion can be judged; nothing talks to the worker.

import { h, render as renderPreact, type ComponentChild } from "preact";
import type { GalleryEntry, MountedEntry } from "./gallery-entry";
import { ModelPicker } from "../chat/model-picker";
import type { ModelChoice } from "../session/session-host";
import { markedParts } from "../agent/security";
import { SETTING_TEXT } from "../setting-text";
import { localHostOf } from "../local-address";
import { WarnCard } from "../sidebar/settings/settings-row";
import { IconCheck, IconCopy } from "../sidebar/icons";

/** The server's models, as the chat page's picker takes them. */
const MODELS: ModelChoice[] = [
    { id: "qwen3:14b", where: "local", default: true }, { id: "gemma4:31b", where: "local" }, { id: "llama3.3:70b-instruct-q4_K_M", where: "local" },
    { id: "deepseek-v3.2", where: "cloud" }, { id: "gpt-5.1", where: "cloud" }, { id: "claude-sonnet-5-5", where: "cloud" },
];

/** One session "bring a session here" offers, as `LIST_BRINGABLE` answers. */
interface Bringable { title: string; host: string; age: string; running?: boolean }

/** One site's request that waits for an answer, as `ACCESS_REQUESTS` lists it: who asks, for what, in its own words.
 *  `fromAllowed`: it asked while it could already use window.ml, so it asks for agents only. */
interface Request { origin: string; kind: "access" | "selfApprove"; agents: boolean; reason: string; age: string; fromAllowed?: boolean }

type Access = "unknown" | "session" | "always" | "denied";
type Agents = "off" | "ask" | "always" | "denied";
type Section = "none" | "connection" | "permissions" | "appearance";
/** The line the popup says what an action did, and under which block it says it. */
interface Status {
    at: "manage" | "conn" | "sheets" | "incognito" | "host" | "perms"; kind: "ok" | "err" | "warn" | "busy"; text: string;
    /** With a title the line is drawn as a warning card; `address` gets its own line with a copy button, `note` sits under it. */
    title?: string; address?: string; note?: string;
}

/** The mockup's props: the site's state as the worker reports it, which view shows, and what is open. */
interface SiteMockProps {
    theme: "dark" | "light";
    /** Empty for a tab that can never be granted (a browser page, a local file): This site is not drawn. */
    origin: string;
    access: Access;
    /** For an origin neither allowed nor denied: hidden from it, or it may ask. */
    presence: "hidden" | "ask";
    /** Whether the person marked this origin visible, rather than "Let sites ask for access" doing it: only then is there a Hide. */
    marked: boolean;
    agents: Agents;
    selfApprove: boolean;
    bringOpen: boolean;
    sessions: Bringable[];
    view: "main" | "settings";
    section: Section;
    /** null when the server is not Ollama: the block is not drawn. */
    vram: Vram | null;
    /** The two grants the Permissions group switches: host access to Google Sheets, and the browser's incognito allowance. */
    sheets: boolean;
    incognito: boolean;
    /** Waiting for you: the sites asking, the closed side panels holding something, this tab's agent starts (origins). */
    requests: Request[];
    panels: string[];
    asks: string[];
    /** The self-approval confirmation is open over the popup (it is for the first self-approval request). */
    reviewing: boolean;
    /** The confirmation's one-second hold on Allow is already over. */
    allowReady: boolean;
    /** Whether a chat URL is set; without one the popup opens on the settings. */
    configured: boolean;
    apiFormat: "openai" | "ollama";
    vision: "" | "yes" | "no";
    debug: "off" | "overlay" | "devtools";
    hud: "progress" | "quiet";
    corner: "top-left" | "top-right" | "bottom-left" | "bottom-right";
    hudDevtools: boolean;
    /** The hosts the agent's fetch_url may read; `"all"` when the browser grants every site. */
    hosts: string[] | "all";
    hostsOpen: boolean;
    /** What is typed in the host box. */
    hostInput: string;
    status: Status | null;
}

/** A model resident on the box, as `OLLAMA_PS` reports it (sizes in GiB). */
interface Resident { model: string; ctx: number | null; vramGB: number; sizeGB: number }
/** What the VRAM row shows: the box's capacity from `OLLAMA_INFO` (null: unknown, so no bar) and what is loaded. */
interface Vram { capacityGB: number | null; models: Resident[] }

const GEMMA: Resident = { model: "gemma4:31b", ctx: 262144, vramGB: 42.85, sizeGB: 42.85 };

/** Many sessions, for the search: a few on this site (github.com), the rest elsewhere, newest first. */
const MANY: Bringable[] = (() => {
    const tasks = ["Review the open pull requests", "Summarise the issue thread", "Compare the two release notes", "Draft a reply to the reviewer",
        "Find the failing test in CI", "Extract the changelog entries", "Fill in the expense form", "Check the pricing tiers", "Translate the README",
        "List the open security advisories", "Read the paper's method section", "Collect the conference deadlines", "Track the parcel", "Book the train to Leeds"];
    const hosts = ["github.com", "docs.example.net", "shop.example.com", "ci.example.com", "arxiv.org", "mail.example.com"];
    const ages = ["2 min", "15 min", "1 h", "3 h", "1 d", "2 d", "4 d", "1 wk", "2 wk", "1 mo"];
    return Array.from({ length: 42 }, (_, i) => ({ title: tasks[i % tasks.length], host: hosts[(i * 5) % hosts.length], age: ages[Math.min(ages.length - 1, Math.floor(i / 4))], ...(i === 3 ? { running: true } : {}) }));
})();
/** The list shows a search once it holds more than this many. */
const SEARCH_FROM = 5;

const SESSIONS: Bringable[] = [
    { title: "Summarise the pricing table", host: "shop.example.com", age: "10 min" },
    { title: "Watch the build log", host: "ci.example.com", age: "1 min", running: true },
    { title: "Find the cheapest flight to Lisbon in March and compare the layovers", host: "flights.example.org", age: "1 h" },
];

const BASE: SiteMockProps = {
    theme: "dark", origin: "https://github.com", access: "always", presence: "hidden", agents: "off",
    selfApprove: false, bringOpen: false, sessions: SESSIONS, view: "main", section: "none", marked: true,
    sheets: true, incognito: false, requests: [], panels: [], asks: [], reviewing: false, allowReady: false,
    vram: { capacityGB: 48, models: [GEMMA] },
    configured: true, apiFormat: "openai", vision: "", debug: "devtools", hud: "progress", corner: "bottom-right", hudDevtools: false,
    hosts: ["raw.githubusercontent.com", "api.github.com", "docs.example.com", "arxiv.org"], hostsOpen: false, hostInput: "", status: null,
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

/** Heroicons outline, as popup.html draws its header (the puzzle and gear), plus the panel's IconChat. */
const svg = (d: string, w = 1.6) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
    puzzle: svg(`<path d="M14.25 6.087c0-.355.186-.676.401-.959.221-.29.349-.634.349-1.003 0-1.036-1.007-1.875-2.25-1.875s-2.25.84-2.25 1.875c0 .369.128.713.349 1.003.215.283.401.604.401.959v0a.64.64 0 0 1-.657.643 48.39 48.39 0 0 1-4.163-.3c.186 1.613.293 3.25.315 4.907a.656.656 0 0 1-.658.663v0c-.355 0-.676-.186-.959-.401a1.647 1.647 0 0 0-1.003-.349c-1.036 0-1.875 1.007-1.875 2.25s.84 2.25 1.875 2.25c.369 0 .713-.128 1.003-.349.283-.215.604-.401.959-.401v0c.31 0 .555.26.532.57a48.039 48.039 0 0 1-.642 5.056c1.518.19 3.058.309 4.616.354a.64.64 0 0 0 .657-.643v0c0-.355-.186-.676-.401-.959a1.647 1.647 0 0 1-.349-1.003c0-1.035 1.008-1.875 2.25-1.875 1.243 0 2.25.84 2.25 1.875 0 .369-.128.713-.349 1.003-.215.283-.401.604-.401.959v0c0 .333.277.599.61.58a48.1 48.1 0 0 0 5.427-.63 48.05 48.05 0 0 0 .582-4.717.532.532 0 0 0-.533-.57v0c-.355 0-.676.186-.959.401-.29.221-.634.349-1.003.349-1.035 0-1.875-1.007-1.875-2.25s.84-2.25 1.875-2.25c.37 0 .713.128 1.003.349.283.215.604.401.96.401v0a.656.656 0 0 0 .658-.663 48.422 48.422 0 0 0-.37-5.36c-1.886.342-3.81.574-5.766.689a.578.578 0 0 1-.61-.58v0Z"/>`),
    chat: svg(`<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>`, 1.7),
    gear: svg(`<path d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.24-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z"/><path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/>`),
    globe: svg(`<path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3c2.3 2.5 3.5 5.5 3.5 9s-1.2 6.5-3.5 9c-2.3-2.5-3.5-5.5-3.5-9S9.7 5.5 12 3Z"/>`),
    bring: svg(`<path d="M3.75 12h11.5m0 0-4.5-4.5m4.5 4.5-4.5 4.5M20.25 4.5v15"/>`),
    chevron: svg(`<path d="m8.25 4.5 7.5 7.5-7.5 7.5"/>`, 2),
    back: svg(`<path d="M15.75 19.5 8.25 12l7.5-7.5"/>`, 2),
    lock: svg(`<path d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z"/>`),
    eye: svg(`<path d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z"/><path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/>`),
    eyeOff: svg(`<path d="M3.98 8.223A10.477 10.477 0 0 0 2.036 11.68a1.012 1.012 0 0 0 0 .639C3.423 16.49 7.36 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.451 10.451 0 0 1 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639a10.522 10.522 0 0 1-4.293 5.774M6.228 6.228 3 3m3.228 3.228 3.65 3.65m7.894 7.894L21 21m-3.228-3.228-3.65-3.65m0 0a3 3 0 1 0-4.243-4.243m4.243 4.243L9.88 9.88"/>`),
    search: svg(`<path d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z"/>`),
    refresh: svg(`<path d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"/>`),
    x: svg(`<path d="M6 18 18 6M6 6l12 12"/>`, 2),
    out: svg(`<path d="M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25"/>`),
};

const EASE = "cubic-bezier(.3,.7,.4,1)";
const CSS = /* css */ `
.pm { --bg:#1e1f24; --panel:#27272a; --panel-2:#3f3f46; --panel-2-hover:#52525b; --border:#3f3f46; --fg:#e4e4e7;
  --fg-dim:#a1a1aa; --fg-faint:#71717a; --accent:#6366f1; --ok:#4ade80; --ok-text:var(--ok); --err:#f87171; --warn:#fbbf24; --mark:#eab308; --busy:var(--accent);
  --card-border:rgba(255,255,255,.10); --radius:13px;
  width:340px; box-sizing:border-box; padding:14px; background:var(--bg); color:var(--fg);
  font:13px system-ui,-apple-system,sans-serif; }
.pm[data-theme=light] { --bg:#fff; --panel:#f4f4f5; --panel-2:#e4e4e7; --panel-2-hover:#d4d4d8; --border:#d4d4d8;
  --fg:#18181b; --fg-dim:#52525b; --fg-faint:#a1a1aa; --ok:#16a34a; --ok-text:color-mix(in srgb, var(--ok) 66%, #000); --err:#dc2626; --warn:#b45309; --mark:#ca8a04; --card-border:rgba(0,0,0,.09); }
.pm button { font:inherit; color:inherit; cursor:pointer; }
.pm .ic { display:inline-flex; align-items:center; justify-content:center; flex:none; line-height:0; }
.pm .ic svg { width:16px; height:16px; }
.pm-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; }
.pm-head h1 { font-size:14px; margin:0; display:flex; gap:7px; align-items:center; }
.pm-head h1::before { content:"🤖"; font-size:16px; }
.pm-icons { display:inline-flex; gap:2px; }
.icon-btn { display:inline-flex; align-items:center; justify-content:center; line-height:0; background:transparent;
  border:none; color:var(--fg-faint) !important; padding:6px; border-radius:50%; transition:background .15s, color .15s; }
.icon-btn:hover, .icon-btn[aria-expanded=true] { background:var(--panel-2); color:var(--fg) !important; }
.icon-btn svg { width:16px; height:16px; }
.pm-card { border:1px solid var(--card-border); border-radius:var(--radius); padding:11px 12px; margin-bottom:10px; }
.pm-card-h { color:var(--fg-dim); margin:0 0 8px; }
.pm-hint { font-size:11px; color:var(--fg-dim); }
.pm-k { color:var(--fg); font-weight:600; }
.pm-btn { padding:6px 12px; border:none; border-radius:6px; background:var(--panel-2); white-space:nowrap; transition:background .15s; }
.pm-btn:hover { background:var(--panel-2-hover); }
.pm-btn.primary { background:#4f46e5; color:#fff !important; }
.pm-manage-row { display:flex; gap:8px; align-items:center; }
.pm-manage-row .pm-hint { flex:1; }
.pm-sep { border-top:1px solid var(--border); margin:10px 0; }

/* waiting for you: each thing that waits, parted by a rule; a request is its line, its own words quoted, the agents tick, its answers, its age */
.wt-row { display:flex; align-items:center; gap:8px; }
.wt-row .wt-line { flex:1; min-width:0; }
/* a line too long to sit beside its button (stackRows): the button goes under it, at the left like a request's */
.wt-row.stack { flex-direction:column; align-items:flex-start; gap:10px; }
.wt-row.stack .wt-line { flex:none; align-self:stretch; }
/* a tooltip on a button at the card's left opens rightwards, or it would leave the popup */
.pm .wt-row.stack .ct-wrap, .pm .wt-actions > .tt:first-child .ct-wrap { left:0; right:auto; }
.pm .ct-wrap { white-space:normal; width:200px; left:auto; right:0; transform:translate(0, 2px); line-height:1.4; }
.pm .tt:hover .ct-wrap, .pm .tt:focus-within .ct-wrap { opacity:1; transform:none; }
.wt-line { line-height:1.45; overflow-wrap:anywhere; }
.wt-says { margin-top:6px; padding-left:8px; border-left:2px solid var(--border); color:var(--fg-dim); font-size:12px;
  font-style:italic; line-height:1.5; overflow-wrap:anywhere; }
/* A hidden character of the site's words, written out (popup.html's .ctl-mark). */
.pm .ctl-mark { color:var(--mark); outline:1px solid currentColor; outline-offset:-1px; border-radius:3px; padding:0 2px; unicode-bidi:isolate; }
.wt-check { display:flex; align-items:flex-start; gap:7px; margin-top:9px; font-size:12px; line-height:16px; cursor:pointer; }
.wt-check input { flex:none; width:13px; height:13px; margin:1.5px 0 0; accent-color:var(--accent); color-scheme:dark; }
.pm[data-theme=light] .wt-check input { color-scheme:light; }
.wt-actions { display:flex; flex-wrap:wrap; gap:6px; margin-top:10px; }
.wt-actions .pm-btn { padding:6px 8px; }
.wt-age { margin-top:7px; }

/* the self-approval confirmation: over the whole popup, so nothing else is clicked while it is open */
.pm { position:relative; }
.md-back { position:absolute; inset:0; z-index:10; display:flex; align-items:flex-start; justify-content:center; padding:48px 16px 16px; background:rgba(0,0,0,.45); }
.md-box { width:100%; box-sizing:border-box; padding:14px; border:1px solid var(--border); border-radius:var(--radius); background:var(--panel);
  overflow-wrap:anywhere; animation:st-fade .2s ease; box-shadow:0 8px 28px rgba(0,0,0,.35); }
.md-box p { margin:8px 0 0; font-size:12px; line-height:1.5; color:var(--fg-dim); }
.md-box p strong { color:var(--fg); font-weight:700; }
.md-box .wt-actions { justify-content:flex-end; margin-top:12px; }
.md-box .pm-btn { background:var(--panel-2); padding:6px 14px; }
/* the answer that gives a site a lasting power: .cstop's red text and outline and its tint, the text mixed toward --fg to stay legible on --panel */
.md-box .pm-btn.danger { padding:5px 13px; background:transparent; border:1px solid var(--err); color:color-mix(in srgb, var(--err) 80%, var(--fg)); }
.md-box .pm-btn.danger:hover:not(:disabled), .md-box .pm-btn.danger:focus-visible { background:color-mix(in srgb, var(--err) 15%, transparent); }
.pm-btn:disabled { opacity:.45; cursor:default; }
.pm button:focus-visible, .pm input:focus-visible { outline:2px solid var(--fg-dim); outline-offset:2px; }

/* what the last action did */
.pm-status { font-size:12px; line-height:1.45; white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; }
.sv-body .pm-status:empty { margin-top:-4px; }
.pm-status:not(:empty) { margin-top:8px; }
.pm-status.carded { white-space:normal; }
.pm-status .warn-card { margin:0; }
.fh-add + .pm-status:not(:empty) { margin-top:4px; }
.pm-addr { display:flex; align-items:flex-start; gap:4px; margin:4px 0; }
.pm-addr code { flex:1; min-width:0; padding:3px 6px; border-radius:5px; background:var(--bg); font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace; overflow-wrap:anywhere; user-select:all; }
.pm .pm-addr .icon-btn { padding:3px; color:var(--fg-dim) !important; }
.pm .pm-addr .icon-btn:hover { color:var(--fg) !important; }
.pm-status.ok { color:var(--ok-text); } .pm-status.err { color:var(--err); } .pm-status.busy { color:var(--fg-dim); } .pm-status.warn { color:var(--warn); }

/* the gear's dot: something in the settings still needs doing */
.pend { position:absolute; top:3px; right:3px; width:7px; height:7px; border-radius:50%; background:var(--accent); box-shadow:0 0 0 2px var(--bg); }
.pend[hidden] { display:none; }
.icon-btn { position:relative; }
.sv-row .sv-v.todo { color:var(--accent); }

/* settings fields: the hint under one, a choice of corner laid out as the screen's corners, and the fetch hosts */
.sv-body .seg button { padding:4px 6px; }
.corners { display:grid; grid-template-columns:1fr 1fr; gap:2px; padding:2px; border-radius:9px; background:var(--panel-2); border:1px solid var(--border); }
.corners button { border:none; background:transparent; border-radius:7px; padding:5px 0; font-size:12px; font-weight:600; color:var(--fg-dim) !important; transition:background .2s, color .2s; }
.corners button:hover { color:var(--fg) !important; }
.corners button[aria-checked=true] { background:var(--panel); color:var(--fg) !important; box-shadow:0 1px 3px rgba(0,0,0,.28); }
.fh { display:flex; flex-direction:column; gap:8px; padding-top:8px; }
.fh-add { display:flex; gap:6px; }
.sv-body .fh-add input { flex:1; min-width:0; }
.fh-list { display:flex; flex-wrap:wrap; gap:6px; }
.fh-chip { display:inline-flex; align-items:center; gap:2px; max-width:100%; min-width:0; padding:2px 3px 2px 10px; border-radius:999px; border:1px solid var(--border); background:var(--panel); }
.fh-host { min-width:0; overflow-wrap:anywhere; font:12px ui-monospace,SFMono-Regular,Menlo,monospace; }
.fh-x { flex:none; padding:3px !important; }
.fh-x svg { width:12px !important; height:12px !important; }

/* the VRAM block: a head (label, use of capacity, refresh, Free), a bar split by model, one row per model */
.vr-head { display:flex; align-items:center; gap:6px; }
.vr-head .vr-use { flex:1; font-size:11px; color:var(--fg-dim); font-variant-numeric:tabular-nums; }
.vr-head .icon-btn svg { width:14px; height:14px; }
.vr-bar { display:flex; height:6px; border-radius:3px; background:var(--panel-2); overflow:hidden; margin:8px 0 4px; }
.vr-bar span { height:100%; transition:width .4s ${EASE}; }
.vr-bar span + span { border-left:1px solid var(--bg); }
.vr-list { display:flex; flex-direction:column; }
.vr-row { display:flex; align-items:center; gap:7px; padding:4px 0; font-size:12px; }
.vr-sw { width:8px; height:8px; border-radius:2px; flex:none; }
.vr-name { flex:0 1 auto; font:12px ui-monospace,SFMono-Regular,Menlo,monospace; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; }
.vr-chip { font-size:10px; padding:0 5px; border-radius:999px; border:1px solid var(--border); color:var(--fg-dim); white-space:nowrap; line-height:15px; }
.vr-chip.warn { color:var(--warn); border-color:color-mix(in srgb, var(--warn) 45%, transparent); }
.vr-end { position:relative; margin-left:auto; display:inline-flex; align-items:center; justify-content:flex-end; }
.vr-size { color:var(--fg-dim); font-variant-numeric:tabular-nums; white-space:nowrap; transition:opacity .12s; }
.vr-end .tt { position:absolute; right:-3px; }
.vr-x { opacity:0; padding:3px !important; transition:opacity .12s; }
.vr-row:hover .vr-x { opacity:1; }
.vr-row:hover .vr-size { opacity:0; }
.vr-nametip { min-width:0; flex:0 1 auto; }
.vr-nametip .tt-pop { left:0; transform:translate(0, 2px); }
.vr-nametip:hover .tt-pop { transform:none; }
.vr-x svg { width:12px !important; height:12px !important; }
.vr-empty { font-size:11px; color:var(--fg-faint); padding-top:4px; }

/* A secret's text box with its eye (secret-input.tsx, sidebar.css .secret-input) */
.secret-input { position:relative; display:flex; }
.secret-input > input { flex:1; min-width:0; padding-right:34px !important; }
.secret-input > .secret-eye { position:absolute; right:4px; top:50%; transform:translateY(-50%); padding:4px; }
.secret-input > .secret-eye .tt-pop { bottom:calc(100% + 4px); }
.secret-input > .secret-eye:hover .tt-pop { opacity:1; transform:translate(-50%, 0); }
.secret-input > .secret-eye[aria-pressed=true] { color:var(--fg) !important; }

/* the chat page's model picker, as the Default model field: its pill stretched to the field's width */
.sv-model { display:flex; }
.sv-model .tp-pill { flex:1; justify-content:space-between; }

/* A switch: a track and a knob that slides; .busy while the browser's own prompt is up. */
.sw { position:relative; flex:none; width:32px; height:18px; border-radius:999px; border:none; padding:0;
  background:var(--panel-2-hover); transition:background .2s; }
.sw::after { content:""; position:absolute; top:2px; left:2px; width:14px; height:14px; border-radius:50%; background:#fff;
  box-shadow:0 1px 2px rgba(0,0,0,.35); transition:transform .22s ${EASE}; }
.sw[aria-checked=true] { background:var(--accent); }
.sw[aria-checked=true]::after { transform:translateX(14px); }
.sw.busy::after { transform:translateX(7px); animation:st-pulse .8s infinite; }
.sw:focus-visible { outline:2px solid var(--fg-dim); outline-offset:2px; }
.sv-perm .sv-out { display:inline-flex; vertical-align:-2px; margin-left:3px; color:var(--fg-faint); }
.sv-perm .sv-out svg { width:11px; height:11px; }
.sv-link-row { display:flex; align-items:center; gap:8px; width:100%; border:none; background:none; padding:0; text-align:left; }
.sv-link-row .pm-hint { flex:1; }
.sv-link-row .ic { color:var(--fg-faint); }
.sv-link-row .st-chev { transition:transform .22s ${EASE}; }
.sv-link-row[aria-expanded=true] .st-chev { transform:rotate(90deg); }
.st-bring-note { font-size:11px; color:var(--fg-faint); padding:4px 8px 0; line-height:1.4; }

/* the two views, side by side; the viewport's height follows the one showing */
.pm-viewport { overflow:hidden; margin:0 -14px; transition:height .28s ${EASE}; }
/* Slid with left, never transform: a transformed ancestor becomes the containing block of every position:fixed
   descendant, so the model picker's list (fixed, placed by the pill's rect) would land offset by the slide. */
.pm-track { position:relative; left:0; display:flex; width:200%; transition:left .28s ${EASE}; }
.pm-track[data-view=settings] { left:-100%; }
.pm-pane { flex:0 0 50%; min-width:0; box-sizing:border-box; padding:0 14px; transition:opacity .2s; }
.pm-track[data-view=settings] .pm-pane.main, .pm-track[data-view=main] .pm-pane.settings { opacity:0; pointer-events:none; }

/* collapsible: a grid row that eases between 0fr and 1fr */
.coll { display:grid; grid-template-rows:1fr; opacity:1; transition:grid-template-rows .22s ${EASE}, opacity .18s; }
.coll.shut { grid-template-rows:0fr; opacity:0; }
.coll > div { overflow:hidden; min-height:0; }

/* the site card */
.st-id { display:flex; align-items:center; gap:8px; min-width:0; }
.st-id .ic { color:var(--fg-faint); }
/* never cut short: the end of a host says whose it is */
.st-origin { flex:1; min-width:0; overflow-wrap:anywhere; font-weight:600; }
.st-origin .st-scheme { color:var(--fg-dim); font-weight:400; }
.st-pill { display:inline-flex; align-items:center; gap:5px; padding:2px 8px; border-radius:999px; font-size:11px;
  background:var(--panel); color:var(--fg-dim); white-space:nowrap; transition:color .25s; }
.st-pill i { width:6px; height:6px; border-radius:50%; background:currentColor; }
.st-pill.ok { color:var(--ok-text); } .st-pill.ok i { background:var(--ok); } .st-pill.warn { color:var(--warn); } .st-pill.err { color:var(--err); }
.st-line { display:grid; grid-template-columns:52px minmax(0,1fr); column-gap:10px; align-items:center; padding-top:10px; }
.st-label { color:var(--fg-dim); font-size:12px; }
.seg { position:relative; display:grid; grid-auto-flow:column; grid-auto-columns:1fr; padding:2px; border-radius:9px;
  background:var(--panel-2); border:1px solid var(--border); }
.seg-thumb { position:absolute; top:2px; bottom:2px; left:2px; width:calc((100% - 4px) / var(--n)); border-radius:7px;
  background:var(--panel); box-shadow:0 1px 3px rgba(0,0,0,.28); transform:translateX(calc(var(--i) * 100%));
  transition:transform .22s ${EASE}; }
.pm[data-theme=light] .seg-thumb { background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.15); }
.seg button { position:relative; border:none; background:transparent; color:var(--fg-dim) !important; font-size:12px;
  font-weight:600; padding:4px 0; border-radius:7px; transition:color .2s; }
.seg button:hover, .seg button[aria-checked=true] { color:var(--fg) !important; }
.pm:not([data-theme=light]) :is(.seg button, .corners button) { color:var(--fg) !important; }
.st-note { grid-column:2; font-size:11px; color:var(--fg-dim); line-height:1.4; }
.st-note:not(:empty) { padding-top:5px; }
.st-note.swap { animation:st-fade .25s ease; }
@keyframes st-fade { from { opacity:0; transform:translateY(-2px); } }
.st-link { color:var(--fg-dim); text-decoration:underline; text-decoration-color:var(--border); text-underline-offset:2px;
  cursor:pointer; white-space:nowrap; }
.st-link:hover { color:var(--fg); }
.st-fixed { font-size:12px; color:var(--fg-dim); line-height:1.45; }
.st-fixed .ic svg { width:13px; height:13px; }
.st-fixed .ic { vertical-align:-2px; margin-right:4px; }
.st-bring { display:flex; align-items:center; gap:8px; width:100%; margin:12px 0 0; padding:9px 0 0;
  border:none; border-top:1px solid var(--border); background:none; text-align:left; line-height:16px; }
.st-bring .st-bring-t { flex:1; }
.st-bring .st-count { font-size:11px; color:var(--fg-faint); }
.st-bring .ic { color:var(--fg-faint); }
.st-bring .st-chev { transition:transform .22s ${EASE}; }
.st-bring[aria-expanded=true] .st-chev { transform:rotate(90deg); }
.st-list { padding-top:6px; display:flex; flex-direction:column; gap:2px; }
.st-search { display:flex; align-items:center; gap:6px; margin:2px 0 4px; padding:5px 8px; border-radius:8px; background:var(--panel);
  border:1px solid var(--border); transition:border-color .15s; }
.st-search:focus-within { border-color:var(--accent); }
.st-search .ic { color:var(--fg-faint); }
.st-search .ic svg { width:14px; height:14px; }
.st-search input { flex:1; min-width:0; border:none; outline:none; background:none; color:var(--fg); font:inherit; font-size:12px; padding:0; }
.st-scroll { display:flex; flex-direction:column; gap:2px; }
.st-scroll.many { max-height:228px; overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin;
  mask-image:linear-gradient(to bottom, #000 calc(100% - 18px), transparent); }
.st-row b { color:var(--fg); font-weight:700; }
.st-row-m b { color:var(--fg-dim); }
.st-group { font-size:10px; text-transform:uppercase; letter-spacing:.06em; color:var(--fg-faint); padding:8px 8px 2px; }
.st-group:first-child { padding-top:2px; }
.st-none { font-size:12px; color:var(--fg-faint); padding:10px 8px; }
.st-all { display:flex; align-items:center; justify-content:center; gap:5px; margin-top:4px; padding:6px; border:none;
  border-radius:7px; background:none; font-size:12px; color:var(--fg-dim) !important; }
.st-all:hover { background:var(--panel); color:var(--fg) !important; }
.st-all .ic svg { width:12px; height:12px; }
.st-row { display:flex; flex-direction:column; gap:2px; padding:6px 8px; border:none; border-radius:7px; background:none;
  text-align:left; transition:background .12s; }
.st-row:hover { background:var(--panel); }
.st-row-t { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.st-row-m { display:flex; align-items:center; gap:6px; font-size:11px; color:var(--fg-faint); }
.st-row-mt { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
/* the chat list's running dot (sidebar.css .dot.pending, chat.css: three pulses, then still) */
.dot { width:7px; height:7px; border-radius:50%; background:var(--busy); animation:st-pulse 1s 3; }
@keyframes st-pulse { 50% { opacity:.3; } }
/* the panel's tooltip, not the browser's title */
.tt { position:relative; display:inline-flex; }
.tt-pop { position:absolute; left:50%; bottom:calc(100% + 6px); transform:translate(-50%, 2px); padding:3px 7px;
  border-radius:6px; background:var(--panel-2); color:var(--fg); font-size:11px; white-space:nowrap; opacity:0;
  pointer-events:none; transition:opacity .12s, transform .12s; box-shadow:0 2px 8px rgba(0,0,0,.3); }
.tt:hover .tt-pop { opacity:1; transform:translate(-50%, 0); }

/* the settings view: a back row, then one card of rows that open in place */
.sv-head { display:flex; align-items:center; gap:4px; margin:0 0 10px -6px; }
.sv-head b { font-size:13px; }
.sv-card { border:1px solid var(--card-border); border-radius:var(--radius); padding:0 12px; margin-bottom:10px; }
.sv-sec + .sv-sec { border-top:1px solid var(--border); }
.sv-row { display:flex; align-items:center; gap:8px; width:100%; padding:10px 0; border:none; background:none; text-align:left; line-height:16px; }
.sv-row .sv-t { flex:1; font-weight:600; }
.sv-row .sv-v { font-size:12px; color:var(--fg-dim); }
.sv-row .sv-v.ok { color:var(--ok-text); }
.sv-row .ic { color:var(--fg-faint); }
.sv-row .st-chev { transition:transform .22s ${EASE}; }
.sv-row[aria-expanded=true] .st-chev { transform:rotate(90deg); }
.sv-body { padding:0 0 12px; display:flex; flex-direction:column; gap:4px; }
.sv-body label { color:var(--fg-dim); font-size:12px; margin-top:4px; }
.sv-body input:not([type=checkbox]) { width:100%; box-sizing:border-box; padding:6px 8px; border:1px solid var(--border); border-radius:6px;
  background:var(--panel); color:var(--fg); font:inherit; }
.sv-actions { display:flex; gap:6px; margin-top:8px; }
.sv-perm { display:flex; align-items:center; gap:8px; }
.sv-perm .pm-hint { flex:1; }
@media (prefers-reduced-motion: reduce) { .pm * { transition:none !important; animation:none !important; } }
`;

/** The pill beside the origin: one word for where the site stands. */
function pill(p: SiteMockProps): [string, string] {
    if (p.access === "denied") return ["err", "Denied"];
    if (p.access === "always") return ["ok", "Allowed"];
    if (p.access === "session") return ["ok", "This session"];
    return p.presence === "ask" ? ["warn", "Can ask"] : ["", "Off"];
}

/** The access choice's note, under the segmented control. */
function accessNote(p: SiteMockProps): string {
    if (p.access === "session") return "Until the browser restarts.";
    if (p.access === "always") return "";
    return p.presence === "ask"
        ? `It can see window.ml and ask you for access. ${p.marked ? `<a class="st-link" data-act="hide">Hide it</a> · ` : ""}<a class="st-link" data-act="deny">Deny</a>`
        : `Its calls are refused, and it sees nothing of window.ml. <a class="st-link" data-act="letask">Let it ask</a> · <a class="st-link" data-act="deny">Deny</a>`;
}

const AGENT_NOTE: Record<Agents, string> = { off: "", ask: "Each start asks you first.", always: "Starts agents without asking.", denied: "" };
const ACCESS_OPTS: [string, Access][] = [["Off", "unknown"], ["Session", "session"], ["Always", "always"]];
const AGENT_OPTS: [string, Agents][] = [["Off", "off"], ["Ask", "ask"], ["Always", "always"]];

/** A segmented choice with a sliding thumb; `name` says which state it sets. */
function seg(name: string, opts: [string, string][], value: string): string {
    const i = Math.max(0, opts.findIndex(([, v]) => v === value));
    return `<div class="seg" role="radiogroup" data-seg="${name}" style="--n:${opts.length};--i:${i}"><span class="seg-thumb"></span>${
        opts.map(([l, v]) => `<button role="radio" data-v="${v}" aria-checked="${v === value}">${l}</button>`).join("")}</div>`;
}

const allowedOf = (p: SiteMockProps) => p.access === "always" || p.access === "session";

/** The access line: the choice, or a denied site's one sentence. */
function accessLine(p: SiteMockProps): string {
    if (p.access === "denied") return `<div class="st-line"><span class="st-label">Access</span><span class="st-fixed">Refused, and it can't ask again. <a class="st-link" data-act="undeny">Stop denying</a></span></div>`;
    return `<div class="st-line"><span class="st-label">Access</span>${seg("access", ACCESS_OPTS, p.access)}<span class="st-note" data-note="access">${accessNote(p)}</span></div>`;
}

/** The agents line, inside a collapsible that is shut while the site may not use window.ml. */
function agentsLine(p: SiteMockProps): string {
    let inner: string;
    if (p.selfApprove) inner = `<span class="st-fixed"><span class="ic">${ICON.lock}</span>Approves its own actions. Set in DevTools Settings → Permissions.</span>`;
    else if (p.agents === "denied") inner = `<span class="st-fixed">Denied: it can't ask. <a class="st-link" data-act="agents-undeny">Stop denying</a></span>`;
    else inner = `${seg("agents", AGENT_OPTS, p.agents)}<span class="st-note" data-note="agents">${AGENT_NOTE[p.agents]}</span>`;
    return `<div class="coll${allowedOf(p) ? "" : " shut"}" data-coll="agents"><div><div class="st-line"><span class="st-label">Agents</span>${inner}</div></div></div>`;
}

/** Text with the query's matches in bold, escaped. */
function marked(text: string, q: string): string {
    if (!q) return esc(text);
    const i = text.toLowerCase().indexOf(q.toLowerCase());
    return i < 0 ? esc(text) : `${esc(text.slice(0, i))}<b>${esc(text.slice(i, i + q.length))}</b>${esc(text.slice(i + q.length))}`;
}

/** The rows, grouped: this site's sessions first, then the rest, each filtered by the query over title and host. */
function bringRows(p: SiteMockProps, q: string): string {
    const site = (() => { try { return new URL(p.origin).host; } catch { return ""; } })();
    const hit = (s: Bringable) => !q || `${s.title} ${s.host}`.toLowerCase().includes(q.toLowerCase());
    const row = (s: Bringable) => `<button class="st-row" role="option"><span class="st-row-t">${marked(s.title, q)}</span><span class="st-row-m">${
        s.running ? `<span class="tt"><span class="dot" aria-label="Running"></span><span class="tt-pop" role="tooltip">Running: it moves here when its current step ends</span></span>` : ""}<span class="st-row-mt">${marked(s.host, q)} · ${esc(s.age)} ago</span></span></button>`;
    const here = p.sessions.filter((s) => s.host === site && hit(s));
    const rest = p.sessions.filter((s) => s.host !== site && hit(s));
    if (!here.length && !rest.length) return `<div class="st-none">No session matches “${esc(q)}”.</div>`;
    const grouped = p.sessions.length > SEARCH_FROM && here.length;
    return `${grouped ? `<div class="st-group">On this site</div>` : ""}${here.map(row).join("")}${grouped && rest.length ? `<div class="st-group">Recent</div>` : ""}${rest.map(row).join("")}`;
}

function bringList(p: SiteMockProps): string {
    if (!p.sessions.length) return `<div class="st-list"><span class="pm-hint" style="padding:6px 8px">No other session to bring here.</span></div>`;
    const many = p.sessions.length > SEARCH_FROM;
    return `<div class="st-list">${many ? `<div class="st-search"><span class="ic">${ICON.search}</span><input type="search" data-bring-q placeholder="Search ${p.sessions.length} sessions" aria-label="Search sessions"></div>` : ""}
<div class="st-scroll${many ? " many" : ""}" role="listbox" data-bring-rows>${bringRows(p, "")}</div>
${many ? `<button class="st-all"><span>All sessions</span><span class="ic">${ICON.out}</span></button>` : ""}</div>`;
}

const SWATCH = ["#818cf8", "#34d399", "#f472b6", "#fbbf24", "#60a5fa"];
const gib = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} GiB`;
const ctxK = (n: number) => n >= 1024 ? `${Math.round(n / 1024)}K ctx` : `${n} ctx`;

/** The VRAM block: what is loaded, by model, against the box's capacity when the server says it. */
function vramBlock(v: Vram | null): string {
    if (!v) return "";
    const used = v.models.reduce((a, m) => a + m.vramGB, 0);
    const use = !v.models.length ? "Nothing loaded" : v.capacityGB ? `${gib(used)} of ${gib(v.capacityGB)}` : `${gib(used)} in use`;
    const bar = v.capacityGB && v.models.length ? `<div class="vr-bar" role="img" aria-label="${use}">${v.models.map((m, i) => `<span style="width:${(m.vramGB / v.capacityGB!) * 100}%;background:${SWATCH[i % SWATCH.length]}"></span>`).join("")}</div>` : "";
    const rows = v.models.map((m, i) => {
        const cpu = m.sizeGB > m.vramGB ? Math.round((1 - m.vramGB / m.sizeGB) * 100) : 0;
        return `<div class="vr-row"><span class="vr-sw" style="background:${SWATCH[i % SWATCH.length]}"></span><span class="tt vr-nametip"><span class="vr-name">${esc(m.model)}</span><span class="tt-pop" role="tooltip">${esc(m.model)}</span></span>${
            m.ctx ? `<span class="vr-chip">${ctxK(m.ctx)}</span>` : ""}${cpu ? `<span class="tt"><span class="vr-chip warn">${cpu}% CPU</span><span class="tt-pop" role="tooltip">${gib(m.sizeGB - m.vramGB)} of it is in system RAM, so it runs slower</span></span>` : ""}<span class="vr-end"><span class="vr-size">${gib(m.vramGB)}</span><span class="tt"><button class="icon-btn vr-x" aria-label="Unload ${esc(m.model)}">${ICON.x}</button><span class="tt-pop" role="tooltip">Unload</span></span></span></div>`;
    }).join("");
    return `<div class="vr-head"><b class="pm-k">VRAM</b><span class="vr-use">${use}</span><span class="tt"><button class="icon-btn" aria-label="Refresh">${ICON.refresh}</button><span class="tt-pop" role="tooltip">Refresh</span></span>${v.models.length ? `<button class="pm-btn" data-do="free">Free all</button>` : ""}</div>${bar}<div class="vr-list">${rows}</div>`;
}

/** A site's words as a quote: only ever text, each hidden character of them a marker of its own, from the same function
 *  as the real popup's. */
function says(reason: string): string {
    if (!reason) return "";
    const words = markedParts(reason, "prose", false).map((m) => m.mark ? `<span class="ctl-mark">${esc(m.text)}</span>` : esc(m.text)).join("");
    return `<div class="wt-says">The site says: “${words}”</div>`;
}

/** Whether a request's origin may use window.ml now: the tab's own site by its state here, another by when it asked. */
const requesterAllowed = (p: SiteMockProps, r: Request) => r.origin === p.origin ? allowedOf(p) : r.fromAllowed === true;

/** The real popup's worker rule (`settleByLists`, site-requests.ts): whether what was decided elsewhere already answers
 *  this request. Only the tab's own site changes under the mockup's hands. */
function settled(p: SiteMockProps, r: Request): boolean {
    if (r.origin !== p.origin) return false;
    const allowed = allowedOf(p);
    return p.access === "denied"
        || (r.kind === "access" && allowed && (!r.agents || p.agents !== "off"))
        || (r.kind === "access" && r.fromAllowed === true && !allowed)
        || (r.kind === "selfApprove" && (p.selfApprove || !allowed));
}

/** A button with the panel's tooltip, wrapped to fit the popup. */
const tipped = (label: string, tip: string, attrs: string) => `<span class="tt"><button class="pm-btn" ${attrs}>${label}</button><span class="tt-pop ct-wrap" role="tooltip">${tip}</span></span>`;

const DENY_TIP = "Refuse it, and stop it asking. Undo in DevTools Settings → Permissions.";

/** One site asking: its line, its words, and the answers its kind and standing allow. */
function requestItem(p: SiteMockProps, r: Request, i: number): string {
    const allowed = requesterAllowed(p, r);
    const line = r.kind === "selfApprove" ? "asks to approve its own actions." : allowed ? "asks to start agents." : r.agents ? "asks to use window.ml and to start agents." : "asks to use window.ml.";
    const deny = tipped("Deny", DENY_TIP, `data-req="${i}" data-wait="deny"`);
    const buttons = r.kind === "selfApprove" ? `<button class="pm-btn" data-req="${i}" data-wait="review">Review…</button>`
        : allowed ? `<button class="pm-btn" data-req="${i}" data-wait="agents">Let it start agents</button>${deny}`
        : `<button class="pm-btn" data-req="${i}" data-wait="session">Allow until browser restarts</button><button class="pm-btn" data-req="${i}" data-wait="always">Always allow</button>${deny}`;
    return `<div class="wt-item"><div class="wt-line"><b class="pm-k">${esc(r.origin)}</b> ${line}</div>${says(r.reason)}
    ${r.kind === "access" && r.agents && !allowed ? `<label class="wt-check"><input type="checkbox" data-wait-agents="${i}"><span>Let it start agents too. Each start asks you.</span></label>` : ""}
    <div class="wt-actions">${buttons}</div>
    <div class="pm-hint wt-age">${esc(r.age)}</div></div>`;
}

/** The Waiting for you card: the sites asking, then the closed side panels, then this tab's agent starts; nothing when
 *  nothing waits. */
function waitingCard(p: SiteMockProps): string {
    const items = [
        ...p.requests.map((r, i) => requestItem(p, r, i)),
        ...p.panels.map((origin, i) => `<div class="wt-item wt-row"><div class="wt-line">window.ml is waiting for you in the side panel of <b class="pm-k">${esc(origin)}</b>.</div>${
            tipped("Open panel", "Open window.ml's side panel on that tab", `data-panel="${i}"`)}</div>`),
        ...p.asks.map((origin, i) => `<div class="wt-item wt-row"><div class="wt-line">An agent start from <b class="pm-k">${esc(origin)}</b> is waiting on this tab.</div>${
            tipped("Show", "Open the card: on the page, or in the side panel on a site that can't use window.ml", `data-show="${i}"`)}</div>`),
    ];
    return items.length ? `<div class="pm-card"><div class="pm-card-h">Waiting for you</div>${items.join(`<div class="pm-sep"></div>`)}</div>` : "";
}

/** The self-approval confirmation for one request: never one click from the card, and Allow is disabled for the first second. */
function reviewDialog(r: Request): string {
    return `<div class="md-back"><div class="md-box" role="dialog" aria-modal="true" aria-labelledby="md-title" aria-describedby="md-what">
    <strong id="md-title">${esc(r.origin)} wants to approve its own actions.</strong>
    <p id="md-what">If you allow this, the site can <strong>run code</strong>, <strong>click and type</strong> on your behalf, run Python with <strong>network access</strong>, fetch pages using <strong>your logins</strong>, and reach addresses on <strong>your machine and local network</strong>, <strong>without asking</strong> you each time. Only allow this for a site you control or fully trust.</p>
    ${says(r.reason)}
    <div class="wt-actions"><button class="pm-btn" data-md="deny">Deny</button><button class="pm-btn danger" data-md="allow" disabled>Allow</button></div>
  </div></div>`;
}

/** A Preact node as markup, for this mockup's string templates. */
function markup(node: ComponentChild): string {
    const box = document.createElement("div");
    renderPreact(node, box);
    const html = box.innerHTML;
    renderPreact(null, box);
    return html;
}

const statusClass = (s: Status | null) => `pm-status ${!s ? "" : s.title ? "carded" : s.kind}`;

/** What a status slot holds: one line of text, or DevTools Settings' `WarnCard` when it has a title. */
function statusInner(s: Status): string {
    if (!s.title) return esc(s.text);
    const address = s.address ? h("div", { class: "pm-addr" }, h("code", null, s.address),
        h("button", { type: "button", class: "icon-btn", "data-copy": s.address, "aria-label": "Copy the address" }, h(IconCopy, null))) : null;
    return markup(h(WarnCard, { tone: s.kind === "err" ? "red" : "amber", title: s.title, note: s.note, children: [s.text, address] }));
}

/** A status line under a block, empty until an action says something. */
const statusLine = (p: SiteMockProps, at: Status["at"]) => {
    const s = p.status?.at === at ? p.status : null;
    return `<div class="${statusClass(s)}" data-status="${at}" role="status">${s ? statusInner(s) : ""}</div>`;
};

/** The tab's own site: access, agents, and bringing a session here. */
function siteCard(p: SiteMockProps): string {
    if (!p.origin) return "";
    const u = (() => { try { return new URL(p.origin); } catch { return null; } })();
    const origin = u ? `<span class="st-scheme">${esc(u.protocol)}//</span>${esc(u.host)}` : esc(p.origin);
    const [pc, pt] = pill(p);
    return `<div class="pm-card st">
    <div class="st-id"><span class="ic">${ICON.globe}</span><span class="st-origin">${origin}</span><span class="st-pill ${pc}" data-pill><i></i><span>${pt}</span></span></div>
    <div data-access>${accessLine(p)}</div>
    ${agentsLine(p)}
    <button class="st-bring" data-act="bring" aria-expanded="${p.bringOpen}"><span class="ic">${ICON.bring}</span><span class="st-bring-t">Bring a session here</span><span class="st-count">${p.sessions.length || ""}</span><span class="ic st-chev">${ICON.chevron}</span></button>
    <div class="coll${p.bringOpen ? "" : " shut"}" data-coll="bring"><div>${bringList(p)}${allowedOf(p) ? "" : `<div class="st-bring-note">A session you bring here may work on this page. The site itself still can't use window.ml.</div>`}</div></div>
  </div>`;
}

function mainPane(p: SiteMockProps): string {
    return `<div data-waiting>${waitingCard(p)}</div>
  <div class="pm-card"><div class="pm-card-h">Manage</div>
    <div class="pm-manage-row"><div class="pm-hint"><b class="pm-k">Agent runs.</b> Stop every background run and clear any that would auto-resume: the panic button for a run you can't reach.</div><button class="pm-btn" data-do="stop">Stop all</button></div>
    ${p.vram ? `<div class="pm-sep"></div>${vramBlock(p.vram)}` : ""}
    ${statusLine(p, "manage")}
  </div>
  ${siteCard(p)}`;
}

/** One settings row and its body, open when it is the open section. */
function section(p: SiteMockProps, key: Section, title: string, value: string, tone: "" | "ok" | "todo", body: string): string {
    const open = p.section === key;
    return `<div class="sv-sec"><button class="sv-row" data-sec="${key}" aria-expanded="${open}"><span class="sv-t">${title}</span><span class="sv-v ${tone}">${value}</span><span class="ic st-chev">${ICON.chevron}</span></button>
<div class="coll${open ? "" : " shut"}"><div><div class="sv-body">${body}</div></div></div></div>`;
}

/** A switch for one grant. */
const sw = (name: string, on: boolean, label: string) => `<button class="sw" role="switch" data-sw="${name}" aria-checked="${on}" aria-label="${label}"></button>`;

/** Incognito's line: the browser alone changes it, so the line says where, and the switch opens that page. */
const incogHint = (on: boolean) => `<b class="pm-k">Incognito rendering.</b> ${on
    ? "On: a rendered fetch can load a page privately."
    : "Lets a rendered fetch load a page privately."} Set in the browser's extension page<span class="sv-out">${ICON.out}</span>`;

/** A typed host as the real popup reads it (popup.ts `normDomain`): the bare hostname, or null. Unlike it, a dotless
 *  name such as localhost is taken, which tests/popup.test.mjs marks as the bug the redesign flips. */
function normHost(input: string): string | null {
    let s = input.trim().toLowerCase();
    if (!s) return null;
    try { if (/^[a-z]+:\/\//.test(s)) s = new URL(s).hostname; } catch { /* bare host */ }
    s = s.replace(/^\/+/, "").split("/")[0].split(/[?#:]/)[0];
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(s) ? s : null;
}

/** The notice for a granted host that is not a public address, by the approval card's own classifier; null for a public one. */
function localNotice(host: string): string | null {
    const local = localHostOf(`http://${host}`);
    return local ? `This reaches your machine or local network: ${local} is not a public address.` : null;
}

const LOCAL_TITLE = "Warning: a local address";

/** The fetch hosts' one-line count, on the row that opens them. */
const hostsSay = (p: SiteMockProps) => p.hosts === "all" ? "Every site: the browser grants them all."
    : p.hosts.length ? `${p.hosts.length} ${p.hosts.length === 1 ? "site" : "sites"} the agent's fetch_url may read.` : "No site granted yet.";

/** The granted hosts as chips, or the line that stands in for them. */
function hostList(p: SiteMockProps): string {
    if (p.hosts === "all") return `<div class="pm-hint">Access to <b class="pm-k">all sites</b> is granted (browser Site access → “On all sites”), so every fetch is allowed.</div>`;
    if (!p.hosts.length) return `<div class="pm-hint">No sites granted yet — the agent asks the first time it fetches each new one.</div>`;
    return `<div class="fh-list">${p.hosts.map((host, i) => `<span class="fh-chip"><span class="fh-host">${esc(host)}</span><button class="icon-btn fh-x" data-revoke="${i}" aria-label="Revoke ${esc(host)}">${ICON.x}</button></span>`).join("")}</div>`;
}

/** The corner the agent card anchors to, laid out as the four corners of the screen. */
const corners = (value: string) => `<div class="corners" role="radiogroup" aria-label="${SETTING_TEXT.cardCorner!.name}">${
    ([["Top left", "top-left"], ["Top right", "top-right"], ["Bottom left", "bottom-left"], ["Bottom right", "bottom-right"]] as const)
        .map(([l, val]) => `<button role="radio" data-corner="${val}" aria-checked="${val === value}">${l}</button>`).join("")}</div>`;

function settingsPane(p: SiteMockProps): string {
    const conn = `<label>${SETTING_TEXT.chatUrl!.name}</label><input aria-label="${SETTING_TEXT.chatUrl!.name}" value="${p.configured ? "http://localhost:3000/api/chat/completions" : ""}" placeholder="http://localhost:3000/api/chat/completions">
<div class="pm-hint">OpenWebUI: /api/chat/completions · Ollama passthrough: /ollama/api/chat</div>
<label>${SETTING_TEXT.apiKey!.name}</label><span class="secret-input"><input type="password" aria-label="${SETTING_TEXT.apiKey!.name}" value="${p.configured ? "sk-0000000000" : ""}" placeholder="sk-..." data-secret><button type="button" class="icon-btn secret-eye" data-act="eye" aria-label="Show what is typed" aria-pressed="false"><span class="tt-pop" role="tooltip">Show or hide what is typed</span>${ICON.eye}</button></span>
<div class="pm-hint">OpenWebUI → Settings → Account → API keys (skip for a keyless local server)</div>
<label>${SETTING_TEXT.apiFormat!.name}</label>${seg("apiFormat", [["OpenAI", "openai"], ["Ollama native", "ollama"]], p.apiFormat)}
<div class="pm-hint">${SETTING_TEXT.apiFormat!.tip}</div>
<label>${SETTING_TEXT.model!.name}</label><div class="sv-model" data-model-picker></div>
<label>${SETTING_TEXT.defaultModelVision!.name}</label>${seg("vision", [["Auto-detect", ""], ["Yes", "yes"], ["No", "no"]], p.vision)}
<div class="pm-hint">For a cloud model the extension can't probe (e.g. GPT-4o). Ollama models are auto-detected, so this is ignored for them.</div>
<div class="sv-actions"><button class="pm-btn primary" data-do="test">Save &amp; Test</button><button class="pm-btn" data-do="save">Save</button></div>${statusLine(p, "conn")}`;
    const perms = `<div class="sv-perm"><div class="pm-hint"><b class="pm-k">Google Sheets.</b> Lets python_exec load a sheet as a DataFrame.</div>${
        sw("sheets", p.sheets, "Google Sheets access")}</div>${statusLine(p, "sheets")}
<div class="pm-sep"></div><div class="sv-perm"><div class="pm-hint" data-incog-hint>${incogHint(p.incognito)}</div>${sw("incognito", p.incognito, "Incognito rendering")}</div>${statusLine(p, "incognito")}
<div class="pm-sep"></div><button class="sv-link-row" data-act="hosts" aria-expanded="${p.hostsOpen}"><span class="pm-hint"><b class="pm-k">Site access (agent fetches).</b> <span data-hosts-say>${hostsSay(p)}</span></span><span class="ic st-chev">${ICON.chevron}</span></button>
<div class="coll${p.hostsOpen ? "" : " shut"}" data-coll="hosts"><div><div class="fh">
<div class="pm-hint">Approving a fetch grants that host. Add or revoke them here; independent of the browser's “On all sites” setting.</div>
<div class="fh-add"><input data-host-input aria-label="Hostname to add" placeholder="Type a hostname to add…" value="${esc(p.hostInput)}"><button class="pm-btn" data-do="addhost">Add</button></div>${statusLine(p, "host")}
<div data-hosts>${hostList(p)}</div></div></div></div>${statusLine(p, "perms")}`;
    const look = `<label>${SETTING_TEXT.theme!.name}</label>${seg("theme", [["Auto", "auto"], ["Dark", "dark"], ["Light", "light"]], p.theme)}
<label>${SETTING_TEXT.debugMode!.name}</label>${seg("debug", [["Off", "off"], ["Sidebar", "overlay"], ["DevTools", "devtools"]], p.debug)}
<div class="pm-hint">Where the ml-call debug log renders: a slide-out on every page, or the “window.ml” tab in DevTools.</div>
<label>Agent HUD</label>
${seg("hud", [["Progress", "progress"], ["Quiet", "quiet"]], p.hud)}
<div class="pm-hint"><b class="pm-k">Progress</b> shows a small pill in the corner while an agent runs. <b class="pm-k">Quiet</b> hides it; an approval or the answer still shows.</div>
<label>${SETTING_TEXT.cardCorner!.name}</label>${corners(p.corner)}
<div class="sv-perm" style="margin-top:8px"><div class="pm-hint">${SETTING_TEXT.agentHudInDevtools!.name}</div>${sw("hudDevtools", p.hudDevtools, SETTING_TEXT.agentHudInDevtools!.name)}</div>`;
    return `<div class="sv-head"><button class="icon-btn" data-act="back" aria-label="Back">${ICON.back}</button><b>Settings</b></div>
<div class="sv-card">
${section(p, "connection", "Connection", p.configured ? "✓ localhost:3000" : "① Set up your connection", p.configured ? "ok" : "todo", conn)}
${section(p, "permissions", "Permissions", "", "", perms)}
${section(p, "appearance", "Appearance", p.theme === "light" ? "Light" : "Dark", "", look)}
<div class="sv-sec"><button class="sv-row"><span class="sv-t">Backup and restore</span><span class="sv-v">chat page</span><span class="ic">${ICON.out}</span></button></div>
</div>`;
}

function render(p: SiteMockProps): string {
    return `<div class="pm" data-theme="${p.theme}">
  <div class="pm-head"><h1>window.ml</h1><span class="pm-icons">
    <button class="icon-btn" aria-label="Open this extension's page in the browser">${ICON.puzzle}</button>
    <button class="icon-btn" aria-label="Open all sessions and chats">${ICON.chat}</button>
    <button class="icon-btn" data-act="gear" aria-label="Settings" aria-expanded="${p.view === "settings"}">${ICON.gear}<span class="pend"${p.configured ? " hidden" : ""}></span></button></span></div>
  <div class="pm-viewport"><div class="pm-track" data-view="${p.view}">
    <div class="pm-pane main">${mainPane(p)}</div>
    <div class="pm-pane settings">${settingsPane(p)}</div>
  </div></div>
  <div data-modal></div>
</div>`;
}

const v = (o: Partial<SiteMockProps>): SiteMockProps => ({ ...BASE, ...o });

const AGE = "Asked 3 minutes ago · expires in 7 days";
const NOTES = "https://notes.example.com";
const ASKING: Request = { origin: NOTES, kind: "access", agents: true, reason: "Summarise the notes on this page and file them by project.", age: AGE };
/** A reason carrying a right-to-left override and a zero width space. */
const HIDDEN: Request = { ...ASKING, reason: "Summarise the notes\u202E on this page and file them by pro\u200Bject." };
/** A site that may already use window.ml, asking for agents. */
const AGENT_ASK: Request = { origin: "https://github.com", kind: "access", agents: true, reason: "Triage the open issues in the background.", age: AGE, fromAllowed: true };
const SELF_ASK: Request = { origin: "https://github.com", kind: "selfApprove", agents: false, reason: "My own tool: it shows its own approval step.", age: AGE, fromAllowed: true };
/** Names long enough to test the 340px width. */
const LONG = "https://a-very-long-subdomain-name.quarterly-planning.research-tools.example.com";
/** A site that may not use window.ml yet, with a request waiting. */
const waits = (request: Request, o: Partial<SiteMockProps> = {}) => v({ origin: request.origin, access: "unknown", presence: "ask", requests: [request], ...o });
const settings = (section: Section, o: Partial<SiteMockProps> = {}) => v({ view: "settings", section, ...o });
const hostsOpen = (o: Partial<SiteMockProps> = {}) => settings("permissions", { hostsOpen: true, ...o });

/** The popup redesign mockup as a gallery entry: every access and agent state, the bring list, the settings view, light. */
export const gallery: GalleryEntry[] = [{
    id: "popup-site-mock",
    title: "Popup: This site and Settings (mockup)",
    summary: "A redesign of the toolbar popup: the site as one card with access and agents as segmented choices and bring a session here; settings as a view that slides in.",
    groups: ["popup", "mockup"],
    props: BASE,
    variants: {
        "allowed, agents off": v({}),
        "allowed, agents ask": v({ agents: "ask" }),
        "this session, agents always": v({ access: "session", agents: "always" }),
        "self-approving": v({ selfApprove: true }),
        "agents denied": v({ agents: "denied" }),
        "off, hidden": v({ access: "unknown" }),
        "off, can ask": v({ access: "unknown", presence: "ask" }),
        "denied": v({ access: "denied" }),
        "bring list open": v({ agents: "ask", bringOpen: true }),
        "bring list empty": v({ bringOpen: true, sessions: [] }),
        "settings": v({ view: "settings" }),
        "settings, connection open": v({ view: "settings", section: "connection" }),
        "settings, appearance open": v({ view: "settings", section: "appearance" }),
        "settings, permissions open": v({ view: "settings", section: "permissions" }),
        "settings, permissions, incognito on": v({ view: "settings", section: "permissions", incognito: true }),
        "settings, permissions, nothing granted": v({ view: "settings", section: "permissions", sheets: false }),
        "bring list, many sessions": v({ agents: "ask", bringOpen: true, sessions: MANY }),
        "off, bring list open": v({ access: "unknown", bringOpen: true }),
        "vram: two models, one partly on CPU": v({ vram: { capacityGB: 48, models: [{ model: "qwen3:14b", ctx: 40960, vramGB: 11.2, sizeGB: 11.2 }, { model: "llama3.3:70b-instruct-q4_K_M", ctx: 8192, vramGB: 30.1, sizeGB: 42.5 }] } }),
        "vram: capacity unknown": v({ vram: { capacityGB: null, models: [GEMMA] } }),
        "vram: nothing loaded": v({ vram: { capacityGB: 48, models: [] } }),
        "light, bring open": v({ theme: "light", agents: "ask", bringOpen: true }),
        "light, settings": v({ theme: "light", view: "settings", section: "permissions" }),
        "waiting request": waits(ASKING),
        "waiting request, hidden characters": waits(HIDDEN),
        "light, waiting request": waits(ASKING, { theme: "light" }),
        "light, waiting request, hidden characters": waits(HIDDEN, { theme: "light" }),
        "waiting request, no agents asked": waits({ ...ASKING, agents: false }),
        "waiting: an agent start on this tab": v({ agents: "ask", asks: ["https://github.com"] }),
        "waiting: a closed side panel": v({ panels: ["https://shop.example.com"] }),
        "waiting: allowed site asks for agents": v({ requests: [AGENT_ASK] }),
        "waiting: self-approval asked": v({ requests: [SELF_ASK] }),
        "self-approval review": v({ requests: [SELF_ASK], reviewing: true }),
        "self-approval review, Allow active": v({ requests: [SELF_ASK], reviewing: true, allowReady: true }),
        "waiting: everything, long names": v({ origin: LONG, access: "unknown", presence: "ask",
            requests: [{ ...ASKING, origin: LONG }], panels: [LONG], asks: [LONG] }),
        "self-approval review, long name": v({ origin: LONG, requests: [{ ...SELF_ASK, origin: LONG, reason: HIDDEN.reason }], reviewing: true }),
        "off, can ask because every site may": v({ access: "unknown", presence: "ask", marked: false }),
        "a browser page: no site": v({ origin: "" }),
        "not configured yet": settings("connection", { configured: false, vram: null }),
        "vram: server is not Ollama": v({ vram: null }),
        "stopped runs": v({ status: { at: "manage", kind: "ok", text: "Stopped 2 agent runs." } }),
        "settings, connection, test failed": settings("connection", { apiFormat: "ollama", vision: "yes", status: { at: "conn", kind: "err", title: "Problem: the connection test failed", text: "Test failed: HTTP 401 from the server" } }),
        "settings, appearance, HUD changed": settings("appearance", { hud: "quiet", corner: "top-left", hudDevtools: true }),
        "settings, fetch sites": hostsOpen(),
        "settings, fetch sites, none": hostsOpen({ hosts: [] }),
        "settings, fetch sites, all granted": hostsOpen({ hosts: "all" }),
        "settings, fetch sites, long names": hostsOpen({ hosts: ["a-very-long-subdomain-name.quarterly-planning.research-tools.example.com", "example.net", "localhost"] }),
        "settings, fetch sites, invalid entry": hostsOpen({ hostInput: "exa mple.com", status: { at: "host", kind: "err", text: "Enter a valid hostname, e.g. raw.githubusercontent.com" } }),
        "settings, fetch sites, localhost added": hostsOpen({ hosts: ["example.net", "localhost"], status: { at: "perms", kind: "warn", title: LOCAL_TITLE, text: localNotice("localhost")! } }),
        "settings, permissions, Sheets refused": settings("permissions", { sheets: false, status: { at: "sheets", kind: "err", title: "Problem: Google Sheets access was not granted", text: "You can allow it in the browser's Extensions manager (Site access → On all sites)." } }),
        "settings, permissions, extensions page did not open": settings("permissions", { status: { at: "incognito", kind: "err", title: "Problem: the extensions page did not open",
            text: "Open this address yourself and turn on “Allow in Incognito”.", address: "chrome://extensions/?id=abcdefghijklmnopabcdefghijklmnop", note: "No current window" } }),
    },
    notes: [
        "A mockup: HTML in the popup's tokens and icons, nothing wired. CLICK it: every choice, the bring row, the gear, Back and the settings rows work, so the motion can be judged.",
        "- Access is one choice of three (Off, Session, Always), so Revoke is choosing Off. Deny, Let it ask and Hide are the Off state's own links; Denied replaces the choice with a line and Stop denying.",
        "- Agents shows only while access is on, and folds away when it goes Off. Self-approval and a denied level are set elsewhere, so they read as a line, not a choice.",
        "- Bring a session here is the HUD's list (card-bring.tsx, MOVE_RUN.md shape (a)); a running session carries the chat list's dot, its meaning in the panel's tooltip. From the popup the worker must take the destination as the popup's active tab, since a popup has no `sender.tab`.",
        "- Default model is the chat page's own ModelPicker (model-picker.tsx), mounted live: the same pill, filter, pins and local/cloud marks. Its Default row means the backend's default. For the popup it needs a row that takes a typed id, for a cloud model the server does not list, as DevTools Settings' combobox allows.",
        "- Password fields use SecretInput's eye.",
        "- Permissions are switches (`role=switch`), a primitive the build adds to ui-kit. Google Sheets: on asks the browser (`chrome.permissions.request`), the knob waiting mid-track while its prompt is up; off removes the grant. Incognito: the browser alone changes it, so the switch shows `isAllowedIncognitoAccess()` and a click opens the extension's page (↗); the popup re-reads it when it opens.",
        "- Many sessions: past five the list gets a search (title and host, matches in bold, focused when the list opens), groups this site's sessions above Recent, scrolls inside a five-row area, and ends with All sessions ↗ (the chat page). The worker sends every bringable session today, uncapped; past a few hundred the query should go to the worker instead.",
        "- On a site that may not use window.ml, the bring list says what bringing a session means there: the move itself is the consent the run needs for that origin (MOVE_RUN.md step 4), so nothing more is asked.",
        "- Waiting for you is the first card, above Manage, and only while something waits: the sites asking (the origin and what it asks, its own words as a quote with each hidden character written out as a marker by `markedParts`, an unticked agents box when it asks for agents, the answers and its age), then each closed side panel with Open panel, then this tab's agent starts with Show. A site already allowed that asks for agents gets Let it start agents and Deny. In the real popup Show and Open panel close the popup; here the row goes.",
        "- Self-approval is never one click: its request has only Review…, which opens the confirmation (Allow disabled for the first second). Escape closes it and leaves the request waiting, which the real popup does not do; focus starts on Deny, the rest of the popup is inert, and focus returns to Review….",
        "- A decision made in the site card settles a waiting request of the same site, by the worker's rule (`settleByLists`): denying removes it, allowing removes it unless it also asked for agents and they are still off (it then offers Let it start agents), and turning access off removes an allowed site's request. The real popup stores this at once but draws the old row until it is reopened or clicked.",
        "- Every control of today's popup is here: the gear's dot and ① Set up your connection with no chat URL, the status line under the block whose button was pressed, the connection fields with their hints, API format and vision, the Agent HUD, card corner (drawn as the screen's four corners) and HUD alongside DevTools, and the fetch sites, added and revoked in place. A dotless host such as localhost is accepted, which today's popup refuses by mistake. A refused Sheets grant and an extensions page that did not open say so right under their rows. Adding a host that is not a public address (`local-address.ts`) grants it and says it reaches your machine or local network. This site is not drawn on a page that can never be granted, VRAM not on a server that is not Ollama.",
        "- Not drawn: the Sheets and incognito rows leaving when the browser lacks their API, the model list's “N model(s) loaded” line (the picker stands in for it), today's `title` tooltips on the header icons, Stop all and Free, and arrow-key movement inside the segmented and corner radio groups, which the build adds.",
        "- A label comes from the Settings panel's own table (`setting-text.ts`) where the setting has one.",
        "- Settings is a second view that slides over the first, with Back; its groups are rows of one card that open in place, rather than separate boxes appended above Manage.",
        "- VRAM: one row per resident model (name, context, size; an Unload in the size's place on hover: `OLLAMA_UNLOAD` already takes one model), a bar split by model against the box's capacity when `OLLAMA_INFO` reports it (no bar when it does not: unknown is never drawn as a guess), and a `% CPU` chip when part of a model sits in system RAM.",
        "- Motion: the thumb slides (220 ms), collapsibles ease their height, the views slide (280 ms) with the height following. All of it is off under prefers-reduced-motion.",
    ].join("\n"),
    mount(el: HTMLElement, props: unknown): MountedEntry {
        const style = document.createElement("style");
        style.textContent = CSS;
        const host = document.createElement("div");
        el.append(style, host);
        let p: SiteMockProps = { ...BASE, ...(props as Partial<SiteMockProps>) };
        const q = <T extends Element = HTMLElement>(s: string) => host.querySelector<T & HTMLElement>(s)!;
        /** Put a waiting row's button under its text when the text would take more than three lines beside it. Each row
         *  is measured on its own, in the side-by-side layout. */
        const stackRows = () => host.querySelectorAll<HTMLElement>(".wt-row").forEach((row) => {
            row.classList.remove("stack");
            const line = row.querySelector<HTMLElement>(".wt-line")!;
            row.classList.toggle("stack", Math.round(line.offsetHeight / parseFloat(getComputedStyle(line).lineHeight)) > 3);
        });
        /** Fit the viewport to the pane that shows, so the height eases between views. */
        const fit = () => {
            stackRows();
            const pane = q(`.pm-pane.${p.view}`);
            q(".pm-viewport").style.height = `${pane.offsetHeight}px`;
        };
        let model = "";
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const later = (fn: () => void, ms: number) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
        const stopTimers = () => { timers.forEach(clearTimeout); timers.clear(); };
        /** The chat page's ModelPicker, mounted live into the Default model field. */
        const mountPicker = () => {
            const slot = host.querySelector<HTMLElement>("[data-model-picker]");
            if (slot) renderPreact(h(ModelPicker, { models: p.configured ? MODELS : [], value: model, onChange: (id: string) => { model = id; mountPicker(); } }), slot);
        };
        /** Say what an action did, under the block it belongs to. */
        const say = (at: Status["at"], kind: Status["kind"], text: string, title?: string) => {
            const status: Status = { at, kind, text, title };
            p = { ...p, status };
            host.querySelectorAll<HTMLElement>("[data-status]").forEach((n) => {
                const mine = n.dataset.status === at && text ? status : null;
                n.className = statusClass(mine);
                n.innerHTML = mine ? statusInner(mine) : "";
            });
        };
        /** Redraw Waiting for you, keeping the agents boxes the person ticked. */
        const drawWaiting = () => {
            const ticked = [...host.querySelectorAll<HTMLInputElement>("[data-wait-agents]:checked")].map((n) => p.requests[Number(n.dataset.waitAgents)]);
            p = { ...p, requests: p.requests.filter((r) => !settled(p, r)) };
            q("[data-waiting]").innerHTML = waitingCard(p);
            stackRows();
            ticked.forEach((r) => { const box = host.querySelector<HTMLInputElement>(`[data-wait-agents="${p.requests.indexOf(r)}"]`); if (box) box.checked = true; });
        };
        /** The agents line's content only, so its collapsible stays in place and eases. */
        const drawAgents = () => {
            const next = document.createElement("div");
            next.innerHTML = agentsLine(p);
            q('[data-coll="agents"] > div').innerHTML = next.querySelector('[data-coll="agents"] > div')!.innerHTML;
        };
        /** Turning access off takes every grant with it, agents and self-approval included, as Revoke does. */
        const setAccess = (access: Access) => {
            const revoked = allowedOf(p) && access === "unknown";
            p = { ...p, access, ...(revoked ? { agents: "off" as const, selfApprove: false } : {}) };
            if (!host.querySelector("[data-pill]")) return;
            if (revoked) drawAgents();
            if (allowedOf(p)) host.querySelector(".st-bring-note")?.remove();
            patchSite();
        };
        /** The dialog of the first self-approval request, and what opened it, to give focus back to. */
        let opener: HTMLElement | null = null;
        let reviewed: Request | null = null;
        const behind = (inert: boolean) => host.querySelectorAll<HTMLElement>(".pm-head, .pm-viewport").forEach((n) => { n.inert = inert; });
        const openReview = (r: Request, from: HTMLElement | null) => {
            opener = from; reviewed = r; p = { ...p, reviewing: true };
            q("[data-modal]").innerHTML = reviewDialog(r);
            behind(true);
            q('[data-md="deny"]').focus({ preventScroll: true });
            const allow = q<HTMLButtonElement>('[data-md="allow"]');
            if (p.allowReady) allow.disabled = false;
            else later(() => { allow.disabled = false; }, 1000);
        };
        const closeReview = () => {
            p = { ...p, reviewing: false, allowReady: false }; reviewed = null;
            q("[data-modal]").innerHTML = "";
            behind(false);
            (opener?.isConnected ? opener : q('[data-act="gear"]')).focus({ preventScroll: true });
        };
        const draw = () => {
            stopTimers();
            host.innerHTML = render(p); mountPicker(); fit();
            const self = p.requests.find((r) => r.kind === "selfApprove");
            if (p.reviewing && self) openReview(self, host.querySelector<HTMLElement>('[data-wait="review"]'));
        };
        /** Change state in place, so the transitions play rather than the DOM being replaced. */
        const patchSite = () => {
            const [pc, pt] = pill(p);
            const pillEl = q("[data-pill]");
            pillEl.className = `st-pill ${pc}`;
            pillEl.querySelector("span")!.textContent = pt;
            const note = host.querySelector<HTMLElement>('[data-note="access"]');
            if (note) { note.innerHTML = accessNote(p); note.classList.remove("swap"); void note.offsetWidth; note.classList.add("swap"); }
            q('[data-coll="agents"]').classList.toggle("shut", !allowedOf(p));
        };
        const setSeg = (segEl: HTMLElement, value: string) => {
            const btns = [...segEl.querySelectorAll<HTMLElement>("button")];
            btns.forEach((b, i) => { b.setAttribute("aria-checked", String(b.dataset.v === value)); if (b.dataset.v === value) segEl.style.setProperty("--i", String(i)); });
        };
        const redrawHosts = () => { q("[data-hosts]").innerHTML = hostList(p); q("[data-hosts-say]").textContent = hostsSay(p); };
        const addHost = () => {
            const input = q<HTMLInputElement>("[data-host-input]");
            const name = normHost(input.value);
            if (!name) { say("host", "err", "Enter a valid hostname, e.g. raw.githubusercontent.com"); return; }
            if (p.hosts !== "all" && !p.hosts.includes(name)) p = { ...p, hosts: [...p.hosts, name] };
            input.value = ""; p = { ...p, hostInput: "" };
            redrawHosts();
            const notice = localNotice(name);
            say("perms", notice ? "warn" : "ok", notice ?? `Granted ${name}.`, notice ? LOCAL_TITLE : undefined);
        };
        /** What a button that asks the worker would report. */
        const run = (what: string) => {
            if (what === "addhost") addHost();
            if (what === "save") say("conn", "ok", "Saved.");
            if (what === "test") { say("conn", "busy", "Saved. Testing chat endpoint…"); later(() => say("conn", "ok", "Test OK — extracted response:\nOK"), 900); }
            if (what === "stop") say("manage", "ok", "No agent runs were active.");
            if (what === "free" && p.vram) {
                const names = p.vram.models.map((m) => m.model).join(", ");
                p = { ...p, vram: { ...p.vram, models: [] } };
                q(".pm-pane.main").innerHTML = mainPane(p);
                say("manage", "ok", `Unloaded: ${names}`);
            }
        };
        const answerRequest = (el: HTMLElement) => {
            const i = Number(el.dataset.req), r = p.requests[i], answer = el.dataset.wait!;
            if (answer === "review") { openReview(r, el); return; }
            const ticked = host.querySelector<HTMLInputElement>(`[data-wait-agents="${i}"]`)?.checked === true;
            const allowed = requesterAllowed(p, r);
            const here = r.origin === p.origin;
            p = { ...p, requests: p.requests.filter((x) => x !== r) };
            if (here) {
                if (answer === "deny") p = allowed ? { ...p, agents: "denied" } : { ...p, access: "denied" };
                else if (answer === "agents") p = { ...p, agents: "ask" };
                else p = { ...p, access: answer as Access, agents: ticked ? "ask" : p.agents };
                q("[data-access]").innerHTML = accessLine(p);
                drawAgents();
                if (allowedOf(p)) host.querySelector(".st-bring-note")?.remove();
                patchSite();
            }
            drawWaiting();
            fit();
        };
        const onClick = (e: Event) => {
            const t = e.target as HTMLElement;
            const md = t.closest<HTMLElement>("[data-md]")?.dataset.md;
            if (md) {
                const r = reviewed;
                p = { ...p, requests: p.requests.filter((x) => x !== r), ...(md === "allow" && r?.origin === p.origin ? { selfApprove: true } : {}) };
                drawWaiting(); if (p.origin) drawAgents();
                closeReview();
                return;
            }
            const segBtn = t.closest<HTMLElement>(".seg button");
            if (segBtn) {
                const segEl = segBtn.closest<HTMLElement>(".seg")!;
                const val = segBtn.dataset.v!;
                setSeg(segEl, val);
                const which = segEl.dataset.seg;
                if (which === "access") { setAccess(val as Access); drawWaiting(); }
                if (which === "agents") {
                    p = { ...p, agents: val as Agents };
                    const n = q('[data-note="agents"]'); n.textContent = AGENT_NOTE[p.agents]; n.classList.remove("swap"); void n.offsetWidth; n.classList.add("swap");
                    drawWaiting();
                }
                if (which === "theme") { p = { ...p, theme: val === "light" ? "light" : "dark" }; q(".pm").dataset.theme = p.theme; }
                if (which === "apiFormat") p = { ...p, apiFormat: val as SiteMockProps["apiFormat"] };
                if (which === "vision") p = { ...p, vision: val as SiteMockProps["vision"] };
                if (which === "debug") p = { ...p, debug: val as SiteMockProps["debug"] };
                if (which === "hud") p = { ...p, hud: val as SiteMockProps["hud"] };
                return;
            }
            const corner = t.closest<HTMLElement>("[data-corner]");
            if (corner) {
                p = { ...p, corner: corner.dataset.corner as SiteMockProps["corner"] };
                host.querySelectorAll<HTMLElement>("[data-corner]").forEach((b) => b.setAttribute("aria-checked", String(b === corner)));
                return;
            }
            const swEl = t.closest<HTMLElement>("[data-sw]");
            if (swEl) {
                if (swEl.dataset.sw === "sheets") {
                    // Turning ON asks the browser (chrome.permissions.request): the knob waits mid-track while its prompt is up.
                    if (p.sheets) { p = { ...p, sheets: false }; swEl.setAttribute("aria-checked", "false"); say("sheets", "ok", ""); }
                    else { swEl.classList.add("busy"); later(() => { swEl.classList.remove("busy"); p = { ...p, sheets: true }; swEl.setAttribute("aria-checked", "true"); say("sheets", "ok", "Google Sheets access granted."); }, 900); }
                } else if (swEl.dataset.sw === "hudDevtools") {
                    p = { ...p, hudDevtools: !p.hudDevtools };
                    swEl.setAttribute("aria-checked", String(p.hudDevtools));
                } else {
                    // Only the browser's extension page changes it; the mockup flips it as if the person did so there and came back.
                    p = { ...p, incognito: !p.incognito };
                    swEl.setAttribute("aria-checked", String(p.incognito));
                    q("[data-incog-hint]").innerHTML = incogHint(p.incognito);
                }
                return;
            }
            const sec = t.closest<HTMLElement>("[data-sec]");
            if (sec) {
                const key = sec.dataset.sec as Section;
                p = { ...p, section: p.section === key ? "none" : key };
                host.querySelectorAll<HTMLElement>("[data-sec]").forEach((r) => {
                    const open = r.dataset.sec === p.section;
                    r.setAttribute("aria-expanded", String(open));
                    r.nextElementSibling!.classList.toggle("shut", !open);
                });
                later(fit, 0); later(fit, 240);
                return;
            }
            const req = t.closest<HTMLElement>("[data-req]");
            if (req) { answerRequest(req); return; }
            const gone = t.closest<HTMLElement>("[data-panel], [data-show]");
            if (gone) {
                p = gone.dataset.panel != null
                    ? { ...p, panels: p.panels.filter((_, i) => i !== Number(gone.dataset.panel)) }
                    : { ...p, asks: p.asks.filter((_, i) => i !== Number(gone.dataset.show)) };
                drawWaiting(); fit();
                return;
            }
            const revoke = t.closest<HTMLElement>("[data-revoke]");
            if (revoke && p.hosts !== "all") {
                p = { ...p, hosts: p.hosts.filter((_, i) => i !== Number(revoke.dataset.revoke)) };
                redrawHosts();
                say("perms", "ok", "");
                q("[data-host-input]").focus({ preventScroll: true });
                return;
            }
            const copy = t.closest<HTMLElement>("[data-copy]");
            if (copy) {
                void navigator.clipboard.writeText(copy.dataset.copy!).then(() => { copy.setAttribute("aria-label", "Copied"); copy.innerHTML = markup(h(IconCheck, null)); });
                return;
            }
            const what = t.closest<HTMLElement>("[data-do]")?.dataset.do;
            if (what) { run(what); return; }
            const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
            if (!act) return;
            if (act === "eye") {
                const btn = q('[data-act="eye"]'), input = q<HTMLInputElement>("[data-secret]");
                const shown = input.type === "password";
                input.type = shown ? "text" : "password";
                btn.setAttribute("aria-pressed", String(shown));
                btn.setAttribute("aria-label", `${shown ? "Hide" : "Show"} what is typed`);
                btn.querySelector("svg")!.outerHTML = shown ? ICON.eyeOff : ICON.eye;
                return;
            }
            if (act === "hosts") {
                p = { ...p, hostsOpen: !p.hostsOpen };
                q('[data-act="hosts"]').setAttribute("aria-expanded", String(p.hostsOpen));
                q('[data-coll="hosts"]').classList.toggle("shut", !p.hostsOpen);
                later(fit, 0); later(fit, 240);
            } else if (act === "bring") {
                p = { ...p, bringOpen: !p.bringOpen };
                q('[data-act="bring"]').setAttribute("aria-expanded", String(p.bringOpen));
                q('[data-coll="bring"]').classList.toggle("shut", !p.bringOpen);
                if (p.bringOpen) host.querySelector<HTMLInputElement>("[data-bring-q]")?.focus({ preventScroll: true });
                later(fit, 0); later(fit, 240);
            } else if (act === "gear" || act === "back") {
                p = { ...p, view: act === "back" || p.view === "settings" ? "main" : "settings" };
                q(".pm-track").dataset.view = p.view;
                q('[data-act="gear"]').setAttribute("aria-expanded", String(p.view === "settings"));
                fit();
            } else {
                // A structural change (deny, stop denying, presence): redraw, as the real popup would on the worker's answer.
                if (act === "deny") p = { ...p, access: "denied" };
                if (act === "undeny") p = { ...p, access: "unknown", presence: "hidden" };
                if (act === "letask") p = { ...p, presence: "ask", marked: true };
                if (act === "hide") p = { ...p, presence: "hidden" };
                if (act === "agents-undeny") { p = { ...p, agents: "off" }; drawAgents(); }
                q("[data-access]").innerHTML = accessLine(p);
                patchSite();
                drawWaiting();
                fit();
            }
        };
        const onKey = (e: KeyboardEvent) => {
            // Escape closes the confirmation and decides nothing: the request stays waiting.
            if (e.key === "Escape" && p.reviewing) { e.preventDefault(); e.stopPropagation(); closeReview(); return; }
            if (e.key === "Enter" && (e.target as HTMLElement).matches("[data-host-input]")) { e.preventDefault(); addHost(); }
        };
        const onInput = (e: Event) => {
            const t = e.target as HTMLInputElement;
            if (!t.matches("[data-bring-q]")) return;
            q("[data-bring-rows]").innerHTML = bringRows(p, t.value.trim());
        };
        host.addEventListener("click", onClick);
        host.addEventListener("input", onInput);
        host.addEventListener("keydown", onKey);
        draw();
        // The collapsibles change height after a transition; keep the viewport fitted to the pane.
        const ro = new ResizeObserver(fit);
        host.querySelectorAll(".pm-pane").forEach((n) => ro.observe(n));
        return {
            update: (next: unknown) => {
                p = { ...BASE, ...(next as Partial<SiteMockProps>) }; draw();
                ro.disconnect(); host.querySelectorAll(".pm-pane").forEach((n) => ro.observe(n));
            },
            destroy: () => {
                stopTimers(); host.removeEventListener("keydown", onKey);
                const slot = host.querySelector<HTMLElement>("[data-model-picker]"); if (slot) renderPreact(null, slot); ro.disconnect(); host.removeEventListener("click", onClick); host.removeEventListener("input", onInput); style.remove(); host.remove(); },
        };
    },
}];
