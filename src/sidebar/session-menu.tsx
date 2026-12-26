// session-menu.tsx — the sidebar header's one "⋮": the open session's actions (the chat page's `SessionActions`, over a ChatStore this frame leases) and the rarely opened panels.
//
// docs/spec/SESSION_SUMMARY.md, "Where it opens". The sidebar works off `sessionMap`, which has no index row and sends
// no session commands; the actions (pin, rename, look, delete, summary) are the chat page's, over a `ChatStore`. One
// list of actions is the point, so this frame opens the same store the chat page does, through `services()` (a view
// never calls `chrome.*`), and closes it when the last detail header that holds it goes.

import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { MenuItem } from "../chat/menu";
import { ChatStore } from "../chat/chat-store";
import { LocalHost } from "../chat/local-host";
import { DeleteConfirm, RenameDialog, SessionActions } from "../chat/row-menu";
import { SessionSummaryDialog, SessionTasksPill, summaryFor, summaryTab } from "../chat/session-summary";
import { taskHost } from "./step-tasks";
import { IconLog, IconMore } from "./icons";
import { bareHash, services } from "./services";
import { markReturn, view } from "./store";
import { useDismiss } from "./use-dismiss";

// state: plumbing — the frame's one leased store over the sessions port, and how many headers hold it
let lease: { store: ChatStore; host: LocalHost; holders: number } | null = null;

/** Take the frame's session store, opening its port on the first holder; null where the surface opens none. */
export function acquireSessionStore(): ChatStore | null {
    if (lease) { lease.holders++; return lease.store; }
    const connect = services().connectSessions;
    if (!connect) return null;
    const host = new LocalHost(connect);
    const store = new ChatStore(host);
    store.start();
    lease = { store, host, holders: 1 };
    // A step's status dot opens the Tasks tab of the dialog `DetailSessionMenu` mounts (step-tasks.ts).
    taskHost.value = {
        session: (hash) => {
            const bare = bareHash(hash);
            const s = [...store.index.value.values()].find((x) => x.id.hash === bare && store.isLocal(x.id.runtime));
            return s ? { background: s.background, open: () => { summaryTab.value = "tasks"; summaryFor.value = `${s.id.runtime}:${s.id.hash}`; } } : null;
        },
    };
    return store;
}

/** Give the store back; the last holder closes the port, so an idle sidebar keeps no sessions port open. */
export function releaseSessionStore(): void {
    if (!lease || --lease.holders > 0) return;
    lease.store.dispose();
    lease.host.dispose();
    lease = null;
    taskHost.value = null;
}

/** How many headers hold the leased store, and whether its port is open: for a test. */
export function sessionLease(): { holders: number } | null {
    return lease ? { holders: lease.holders } : null;
}

/** The leased store for as long as the calling component is mounted. */
function useSessionStore(): ChatStore | null {
    const [store] = useState(acquireSessionStore);
    useEffect(() => () => { if (store) releaseSessionStore(); }, []);
    return store;
}

/**
 * The tasks pill in the detail composer's tools row: this session's counts from the leased store's index row, and a click
 * opens the summary overlay on Tasks. The overlay is the one `DetailSessionMenu` mounts: it is drawn for every detail
 * view, which is every place this composer shows, so it is never mounted twice.
 * @param hash the detail view's session (bare, or `runtime:hash`)
 * @gallery none needs the worker's sessions port; the pill is `TasksPill`
 */
export function DetailTasksPill({ hash }: { hash: string }) {
    const store = useSessionStore();
    if (!store) return null;
    const bare = bareHash(hash);
    return <SessionTasksPill s={[...store.index.value.values()].find((x) => x.id.hash === bare && store.isLocal(x.id.runtime))} />;
}

/**
 * The header's ONE `⋮`, the last control in the row: the open session's rows where there are any, then the panels
 * opened too rarely to earn a header icon of their own. A panel REPLACES the view, like Settings, and `‹` returns to
 * where you were.
 * @param session the open session's rows, given what closes the menu; none on a view with no listed session
 * @gallery none opens only on a click; drawn by the sidebar's own header
 */
export function HeaderMenu({ session }: { session?: ((close: () => void) => ComponentChildren) | null }) {
    const [open, setOpen] = useState(false);
    const wrap = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        if (!open) return;
        // A pointerdown inside the wrapper is the trigger's own (its onClick toggles) or a row's (which closes).
        const onDown = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
        document.addEventListener("pointerdown", onDown);
        document.addEventListener("keydown", onKey);
        return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
    }, [open]);
    const { show, closing } = useDismiss(open);
    const close = () => setOpen(false);
    const label = session ? "Session options and panels" : "More panels";
    return (
        <span class="menuwrap head-menu" ref={wrap}>
            <button class={`tt hbtn${open ? " on" : ""}`} aria-label={label} aria-haspopup="menu" aria-expanded={open}
                onClick={() => setOpen((o) => !o)}>
                <IconMore />
                {open ? null : <span class="tt-pop" role="tooltip">{session ? "This session (summary, pin, rename, delete) and the Housekeeping log" : "More panels"}</span>}
            </button>
            {show ? (
                <div class={`chat-menu sb-head-menu${closing ? " leaving" : ""}`} role="menu" aria-label={label}>
                    {session ? <>{session(close)}<div class="menu-rule" role="separator" /></> : null}
                    <MenuItem icon={<IconLog />} label="Housekeeping log" note="what the extension decided on its own"
                        onPick={() => { close(); markReturn(); view.value = { name: "housekeeping" }; }} />
                </div>
            ) : null}
        </span>
    );
}

/**
 * The detail view's `HeaderMenu`, with what can be done to the session open in the view (the same rows as a chat-page
 * row's menu) and the dialogs those rows open. The dialogs are mounted whether or not the menu is open. The session's
 * rows are there only once the index has this session on this browser's runtime: a session the worker no longer lists
 * has nothing to act on.
 * @param hash the detail view's session (bare, or `runtime:hash`)
 * @gallery none needs the worker's sessions port; the rows are `SessionActions`, drawn in the chat page's gallery entries
 */
export function DetailSessionMenu({ hash }: { hash: string }) {
    const store = useSessionStore();
    if (!store) return <HeaderMenu />;
    const bare = bareHash(hash);
    const s = [...store.index.value.values()].find((x) => x.id.hash === bare && store.isLocal(x.id.runtime));
    const rt = s ? store.runtime(s.id.runtime) : undefined;
    return (
        <>
            <HeaderMenu session={s && rt ? (close) => <SessionActions store={store} s={s} rt={rt} title={s.title || s.task || "Session"} onPicked={close} /> : null} />
            <SessionSummaryDialog store={store} sidebar />
            <RenameDialog store={store} />
            <DeleteConfirm store={store} />
        </>
    );
}
